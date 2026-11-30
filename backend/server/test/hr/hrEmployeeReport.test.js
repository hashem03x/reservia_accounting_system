const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// HR Employee payroll report (1 Dec 2026): per-employee payroll history (closed months from the
// frozen register; open months only on request), filters, totals and the CSV. LOCAL MongoDB only -
// any other TEST_DB_URI is refused, so this can never touch the real database.

const DB_URI = process.env.TEST_DB_URI || '';
const LOCAL = /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(DB_URI);
const maybeTest = LOCAL ? test : test.skip;

let User, M, hrCore, hrService, hrPayrollService, report, box, P;
let md, finance, employeeUser;

before(async () => {
  if (!LOCAL) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  process.env.HR_PAY_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  User = require('../../models/userModel');
  M = require('../../models/hr/hrModels');
  hrCore = require('../../services/hr/hrCore');
  hrService = require('../../services/hr/hrService');
  hrPayrollService = require('../../services/hr/hrPayrollService');
  report = require('../../services/hr/hrEmployeeReportService');
  box = require('../../services/hr/hrCrypto');
  P = require('../../services/hr/payrollEngine');
  await User.init();
  md = await User.create({ name: 'Mona MD', email: `mona.${Date.now()}@reservia.test`, password: 'x', type: 'online', systemMemberships: [{ system: 'HR', role: 'md', isActive: true }] });
  finance = await User.create({ name: 'Fady Finance', email: `fady.${Date.now()}@reservia.test`, password: 'x', type: 'online', systemMemberships: [{ system: 'HR', role: 'finance', isActive: true }] });
  employeeUser = await User.create({ name: 'Eman Employee', email: `eman.${Date.now()}@reservia.test`, password: 'x', type: 'online', systemMemberships: [{ system: 'HR', role: 'employee', isActive: true }] });
  await hrService.loadExampleTeam({ user: md, role: 'md' });
});

after(async () => {
  if (!LOCAL) return;
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

/** Closes a month the way close() stores it: the payroll rows frozen (sealed) on the run. */
async function closeMonth(month) {
  const { rows } = await hrPayrollService.payRows(month);
  await M.HrPayrollRun.create({ month, status: 'closed', version: 1, log: [], rowsBox: box.seal(rows), closedAt: new Date() });
  return rows;
}

maybeTest('Employee report: closed months from the frozen register, newest first, with per-employee and overall totals', async () => {
  const thisMonth = hrCore.todayCairo().slice(0, 7);
  const m1 = P.mAdd(thisMonth, -2);
  const m2 = P.mAdd(thisMonth, -1);
  const rows1 = await closeMonth(m1);
  const rows2 = await closeMonth(m2);
  assert.ok(rows1.length > 0 && rows2.length > 0);

  const rep = await report.employeeReport({ from: m1, to: thisMonth }, { user: md, role: 'md' });
  assert.deepEqual(rep.months.map(m => m.month), [m1, m2], 'only closed months unless open ones are asked for');
  const someone = rep.employees.find(e => e.months.length === 2);
  assert.ok(someone, 'an employee paid in both months');
  assert.deepEqual(someone.months.map(l => l.month), [m2, m1], 'newest first');
  assert.ok(someone.months.every(l => l.frozen && l.status === 'closed'));
  const frozen = rows2.find(r => String(r.id) === someone.id);
  assert.equal(someone.months[0].net, frozen.net, 'exactly what the closed register paid');
  assert.equal(someone.totals.net, P.r2(someone.months[0].net + someone.months[1].net));
  const allNet = P.r2(rows1.concat(rows2).reduce((s, r) => s + r.net, 0));
  assert.ok(Math.abs(rep.totals.net - allNet) < 0.02, `${rep.totals.net} vs ${allNet}`);

  // open months only on request, flagged as a live calculation
  const withOpen = await report.employeeReport({ from: m1, to: thisMonth, includeOpen: '1' }, { user: finance, role: 'finance' });
  assert.ok(withOpen.months.some(m => m.month === thisMonth && !m.frozen));
});

maybeTest('Employee report: search, department, one employee and status filters; pay roles only; CSV for MD/HR with totals', async () => {
  const thisMonth = hrCore.todayCairo().slice(0, 7);
  const from = P.mAdd(thisMonth, -2);
  const all = await report.employeeReport({ from }, { user: md, role: 'md' });
  const target = all.employees[0];

  const byName = await report.employeeReport({ from, q: target.name.slice(0, 4).toLowerCase() }, { user: md, role: 'md' });
  assert.ok(byName.employees.some(e => e.id === target.id));
  assert.ok(byName.employees.every(e => e.name.toLowerCase().includes(target.name.slice(0, 4).toLowerCase()) || String(e.code).toLowerCase().includes(target.name.slice(0, 4).toLowerCase())));
  const byCode = await report.employeeReport({ from, q: target.code }, { user: md, role: 'md' });
  assert.ok(byCode.employees.some(e => e.id === target.id));
  const byDept = await report.employeeReport({ from, dept: target.dept }, { user: md, role: 'md' });
  assert.ok(byDept.employees.length >= 1 && byDept.employees.every(e => e.dept === target.dept));
  const one = await report.employeeReport({ from, employee: target.id }, { user: md, role: 'md' });
  assert.deepEqual(one.employees.map(e => e.id), [target.id]);
  assert.equal(one.totals.net, target.totals.net);

  await assert.rejects(() => report.employeeReport({ from }, { user: employeeUser, role: 'employee' }), /cannot|not allowed|role/i);
  await assert.rejects(() => report.employeeReport({ from: '2026-13' }, { user: md, role: 'md' }), /YYYY-MM/);
  await assert.rejects(() => report.employeeReport({ from: thisMonth, to: from }, { user: md, role: 'md' }), /must not be after/);

  const csv = await report.employeeReportCsv({ from, employee: target.id }, { user: md, role: 'md' });
  assert.equal(csv.rows[0][0], 'Code');
  assert.ok(csv.rows[0].includes('Net payout') && csv.rows[0].includes('Martyrs Fund'));
  const totalRow = csv.rows.find(r => String(r[5]).startsWith('TOTAL'));
  assert.ok(totalRow, 'a total row per employee');
  assert.equal(totalRow[csv.rows[0].indexOf('Net payout')], target.totals.net);
  assert.equal(csv.rows[csv.rows.length - 1][1], 'ALL EMPLOYEES');
  await assert.rejects(() => report.employeeReportCsv({ from }, { user: finance, role: 'finance' }), /cannot|not allowed|role/i);
});
