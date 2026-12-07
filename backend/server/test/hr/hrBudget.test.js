const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');

// HR Salary & Budget Overhaul (6 Dec 2026, Part 2) - company and department salary budgets, over the
// REAL HTTP routes with a real MongoDB, mirroring hrPortal.test.js's harness exactly. Proves: budget
// versioning never mutates a saved budget in place; actual cost figures reconcile EXACTLY with
// payrollEngine.calcPay's own `cost` field (no second calculation); role gates (set vs. view);
// validation. Self-skips without TEST_DB_URI.

const DB_URI = process.env.TEST_DB_URI;
const RUN = !!DB_URI;
const maybeTest = RUN ? test : test.skip;
process.env.HR_PAY_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');

const ApiError = require('../../utils/apiError');
const authPath = require.resolve('../../controller/user/authController');
require.cache[authPath] = {
  id: authPath, filename: authPath, loaded: true,
  exports: {
    protect: async (req, res, next) => {
      const id = req.header('x-test-user');
      if (!id) return next(new ApiError('You are not logged in.', 401));
      req.user = await mongoose.model('User').findById(id);
      return req.user ? next() : next(new ApiError('Unknown user.', 401));
    },
  },
};

let User, M, C;
let server, baseUrl;
let seq = 0;

before(async () => {
  if (!RUN) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  M = require('../../models/hr/hrModels');
  C = require('../../services/hr/hrCore');
  await Promise.all([User.init(), ...Object.values(M).map(m => m.init())]);
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/v1/hr', require('../../routes/hr/hrRoute'));
  app.use(require('../../middleware/errorMiddleware'));
  server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (!RUN) return;
  await new Promise(r => server.close(r));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  if (!RUN) return;
  const names = (await mongoose.connection.db.listCollections().toArray()).map(c => c.name);
  await Promise.all(names.map(n => mongoose.connection.collection(n).deleteMany({})));
});

function mkUser(name, role) {
  seq++;
  return User.create({ name, email: `${name.toLowerCase().replace(/\s+/g, '.')}.${seq}@reservia.test`, password: 'x', role: 'operator', type: 'online', systemMemberships: role ? [{ system: 'HR', role, isActive: true }] : [] });
}

async function api(method, url, { user, body } = {}) {
  const res = await fetch(`${baseUrl}/api/v1/hr${url}`, { method, headers: { 'Content-Type': 'application/json', ...(user ? { 'x-test-user': String(user._id) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, body: json, text };
}

async function team() {
  const md = await mkUser('Mona MD', 'md');
  const hr = await mkUser('Hala HR', 'hr');
  const fin = await mkUser('Fady Finance', 'finance');
  return { md, hr, fin };
}

const today = () => C.todayCairo();
const thisMonth = () => today().slice(0, 7);
const thisYear = () => Number(today().slice(0, 4));

/**
 * One Sales employee, fully recorded for the current month (mirrors hrPortal.test.js#recordedMonth).
 * Hired on the FIRST day of the CURRENT month (not Jan 1) deliberately - so earlier months of this
 * year have NO presence for them at all (empsIn excludes a date before `hire`), and exactly one
 * month of real actual cost exists to reconcile against - a blank-but-employed earlier month would
 * otherwise also show as a full month's pay ("blank days are paid in full"), multiplying the figure
 * by however many months have elapsed this year instead of the single month this test checks.
 */
async function recordedEmployee(hr, { basic = 20000, transport = 1000, dept = 'Sales' } = {}) {
  const e = (await api('POST', '/employees', { user: hr, body: { name: 'Budget Test Person', hire: `${thisMonth()}-01`, dept, status: 'Active', basic, transport, email: `budget.${++seq}@example.invalid` } })).body.data;
  const fill = await api('POST', `/attendance/${e._id}/${thisMonth()}/fill`, { user: hr });
  assert.equal(fill.status, 200, fill.text);
  return e;
}

maybeTest('setBudget: MD and HR can set; Finance can view but not set; a reason is required', async () => {
  const { md, hr, fin } = await team();
  const noReason = await api('POST', '/budgets', { user: md, body: { scope: 'company', year: thisYear(), annualAmount: 1000000 } });
  assert.equal(noReason.status, 400, noReason.text);
  const asFin = await api('POST', '/budgets', { user: fin, body: { scope: 'company', year: thisYear(), annualAmount: 1000000, note: 'Approved by the board' } });
  assert.equal(asFin.status, 403, 'Finance cannot set a budget');
  const asHr = await api('POST', '/budgets', { user: hr, body: { scope: 'company', year: thisYear(), annualAmount: 1000000, note: 'Approved by the board' } });
  assert.equal(asHr.status, 200, asHr.text);
  const asMd = await api('GET', `/budgets/company?year=${thisYear()}`, { user: md });
  assert.equal(asMd.status, 200);
  assert.equal(asMd.body.data.budget.annualAmount, 1000000);
  const asFinView = await api('GET', `/budgets/company?year=${thisYear()}`, { user: fin });
  assert.equal(asFinView.status, 200, 'Finance CAN view');
});

maybeTest('budget versioning: a correction never mutates the saved budget in place - the old one is deactivated, never edited, and both are kept in history', async () => {
  const { md } = await team();
  const first = await api('POST', '/budgets', { user: md, body: { scope: 'department', department: 'Sales', year: thisYear(), annualAmount: 500000, note: 'Initial Sales budget' } });
  assert.equal(first.status, 200, first.text);
  const firstId = first.body.data._id;
  const second = await api('POST', '/budgets', { user: md, body: { scope: 'department', department: 'Sales', year: thisYear(), annualAmount: 600000, note: 'Revised upward after headcount plan' } });
  assert.equal(second.status, 200, second.text);
  assert.equal(second.body.data.supersedes, firstId, 'the new version points back at the old one');

  const history = await api('GET', `/budgets/history?scope=department&department=Sales&year=${thisYear()}`, { user: md });
  assert.equal(history.body.data.length, 2);
  const old = history.body.data.find(d => d._id === firstId);
  assert.equal(old.isActive, false, 'the old version is deactivated, never deleted');
  assert.equal(old.annualAmount, 500000, 'the old version\'s own amount was never mutated');
  const current = history.body.data.find(d => d._id === second.body.data._id);
  assert.equal(current.isActive, true);

  const active = await api('GET', `/budgets/departments/Sales?year=${thisYear()}`, { user: md });
  assert.equal(active.body.data.budget.annualAmount, 600000, 'the active budget is always the latest version');
});

maybeTest('actual payroll cost reconciles EXACTLY with calcPay\'s own `cost` field - no second calculation', async () => {
  const { hr, md } = await team();
  const e = await recordedEmployee(hr, { basic: 20000, transport: 1000, dept: 'Sales' });

  // The authoritative figure, computed directly with the SAME engine the Payroll page uses.
  const L = await C.loadMonth(thisMonth());
  const direct = L.engine.calcPay(L.engine.empById(String(e._id)), thisMonth());

  const dept = await api('GET', `/budgets/departments/Sales?year=${thisYear()}`, { user: md });
  assert.equal(dept.status, 200, dept.text);
  const thisMonthRow = dept.body.data.monthly.find(m => m.month === thisMonth());
  assert.ok(thisMonthRow, 'the current month is included in the year-to-date breakdown');
  assert.ok(Math.abs(thisMonthRow.actualCost - direct.cost) < 0.01, `budget actualCost ${thisMonthRow.actualCost} must equal calcPay's cost ${direct.cost}`);
  assert.equal(thisMonthRow.headcount, 1);

  const company = await api('GET', `/budgets/company?year=${thisYear()}`, { user: md });
  const companyRow = company.body.data.monthly.find(m => m.month === thisMonth());
  assert.ok(Math.abs(companyRow.actualCost - direct.cost) < 0.01, 'the company total for this month includes this employee\'s exact cost (only employee this month)');

  const impact = await api('GET', `/budgets/employees/${e._id}?month=${thisMonth()}`, { user: md });
  assert.equal(impact.status, 200, impact.text);
  assert.ok(Math.abs(impact.body.data.totalEmploymentCost - direct.cost) < 0.01);
  assert.ok(Math.abs(impact.body.data.grossSalary - direct.gross) < 0.01);
  assert.ok(Math.abs(impact.body.data.employerInsurance - direct.insEr) < 0.01);
  assert.ok(Math.abs(impact.body.data.annualBudgetImpact - direct.cost * 12) < 0.01);
});

maybeTest('budget utilization and remaining budget are computed against the real actual cost, not invented', async () => {
  const { hr, md } = await team();
  const e = await recordedEmployee(hr, { basic: 20000, transport: 1000, dept: 'Finance' });
  const L = await C.loadMonth(thisMonth());
  const direct = L.engine.calcPay(L.engine.empById(String(e._id)), thisMonth());

  await api('POST', '/budgets', { user: md, body: { scope: 'department', department: 'Finance', year: thisYear(), annualAmount: direct.cost * 12, note: 'Exactly 12x this month, to make the math checkable by hand' } });
  const dept = await api('GET', `/budgets/departments/Finance?year=${thisYear()}&uptoMonth=${thisMonth()}`, { user: md });
  assert.ok(Math.abs(dept.body.data.actualAnnualCostSoFar - direct.cost) < 0.01, 'only one month has actually happened so far');
  assert.ok(Math.abs(dept.body.data.remainingBudget - (direct.cost * 12 - direct.cost)) < 0.01);
  assert.ok(Math.abs(dept.body.data.utilizationPct - direct.cost / (direct.cost * 12)) < 1e-6);
  assert.ok(Math.abs(dept.body.data.forecastYearEndCost - direct.cost * 12) < 0.01, 'a 1-month run rate x 12 reproduces the exact annual figure here by construction');
});

maybeTest('a department budget with no company-wide or department budget ever set reports null, never a guessed number', async () => {
  const { md } = await team();
  const dept = await api('GET', `/budgets/departments/Marketing?year=${thisYear()}`, { user: md });
  assert.equal(dept.body.data.budget, null);
  assert.equal(dept.body.data.remainingBudget, null);
  assert.equal(dept.body.data.utilizationPct, null);
  assert.equal(dept.body.data.vacantPositions, null, 'no approved-headcount model exists - never invented');
});

maybeTest('validation: unknown department, bad scope, non-numeric year and negative amount are all refused', async () => {
  const { md } = await team();
  assert.equal((await api('POST', '/budgets', { user: md, body: { scope: 'department', department: 'NotADept', year: thisYear(), annualAmount: 1, note: 'x' } })).status, 400);
  assert.equal((await api('POST', '/budgets', { user: md, body: { scope: 'company', department: 'Sales', year: thisYear(), annualAmount: 1, note: 'x' } })).status, 400, 'company scope cannot carry a department');
  assert.equal((await api('POST', '/budgets', { user: md, body: { scope: 'nonsense', year: thisYear(), annualAmount: 1, note: 'x' } })).status, 400);
  assert.equal((await api('POST', '/budgets', { user: md, body: { scope: 'company', year: 'abcd', annualAmount: 1, note: 'x' } })).status, 400);
  assert.equal((await api('POST', '/budgets', { user: md, body: { scope: 'company', year: thisYear(), annualAmount: -5, note: 'x' } })).status, 400);
  assert.equal((await api('GET', `/budgets/departments/NotADept?year=${thisYear()}`, { user: md })).status, 400);
});

maybeTest('allDepartmentsSummary lists every real department, even those with no employees and no budget', async () => {
  const { md } = await team();
  const all = await api('GET', `/budgets/departments?year=${thisYear()}`, { user: md });
  assert.equal(all.status, 200, all.text);
  const P = require('../../services/hr/payrollEngine');
  assert.deepEqual(all.body.data.departments.map(d => d.department).sort(), [...P.DEPTS].sort());
});
