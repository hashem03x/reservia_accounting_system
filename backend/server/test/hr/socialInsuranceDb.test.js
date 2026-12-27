const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// Social insurance through the real HR services: stored settings, employee records, the month view,
// register, report, journal and a closed month. Figures are worked in socialInsurance.test.js.
// Local database only.

const DB_URI = process.env.TEST_DB_URI || 'mongodb://127.0.0.1:27019/reversia_test_hr_social_insurance?replicaSet=testset';
if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(DB_URI)) throw new Error(`Refusing to run against a non-local database: ${DB_URI}`);
process.env.HR_PAY_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');

let User, M, C, P, hrService, pay, report;

before(async () => {
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  M = require('../../models/hr/hrModels');
  C = require('../../services/hr/hrCore');
  P = require('../../services/hr/payrollEngine');
  hrService = require('../../services/hr/hrService');
  pay = require('../../services/hr/hrPayrollService');
  report = require('../../services/hr/hrEmployeeReportService');
  await Promise.all([User.init(), ...Object.values(M).map(m => m.init())]);
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  const names = (await mongoose.connection.db.listCollections().toArray()).map(c => c.name);
  await Promise.all(names.map(n => mongoose.connection.collection(n).deleteMany({})));
});

const near = (actual, expected, label) => assert.ok(typeof actual === 'number' && Math.abs(actual - expected) < 0.01, `${label}: expected ${expected}, got ${actual}`);

async function seed() {
  const user = await User.create({ name: 'Mona MD', email: `md.${Date.now()}.${Math.random()}@reservia.test`, password: 'x', type: 'online', systemMemberships: [{ system: 'HR', role: 'md', isActive: true }] });
  const ctx = { user, role: 'md' };
  const add = (code, name, over) => hrService.createEmployee({ status: 'Active', type: 'Permanent', dept: 'Admin', city: 'Cairo', hire: '2025-01-01', basic: 10000, code, name, ...over }, ctx);
  const emps = {
    a: await add('EMP-01', 'Ten Thousand', {}),
    b: await add('EMP-02', 'Above Ceiling', { basic: 40000 }),
    c: await add('EMP-03', 'With Reason', { insCategory: 'none', insNote: 'Seconded' }),
    d: await add('EMP-04', 'No Reason', { insCategory: 'none' }),
    e: await add('EMP-05', 'Joined Late', { basic: 37200, hire: '2026-12-20' }),
  };
  return { ctx, emps };
}
const rowsOf = async month => Object.fromEntries((await pay.payRows(month)).rows.map(r => [r.code, r]));
const figuresOf = async month => {
  const c = P.config((await C.settingsFor(month)).values, month);
  return [c.insEmp, c.insEr, c.insMin, c.insMax];
};
const stored = (effectiveMonth, values) => M.HrSettings.create({ effectiveMonth, values });

test('settings stored before the rules cannot switch insurance off; November keeps them', async () => {
  const { ctx } = await seed();
  await stored('2026-10', { insEmp: 0, insMax: 0 });
  assert.deepEqual(await figuresOf('2026-12'), [11, 18.75, 2700, 16700]);
  assert.deepEqual(await figuresOf('2027-01'), [11.5, 19.25, 3200, 19300]);
  near((await rowsOf('2026-12'))['EMP-02'].insEmp, 1837, 'December');
  near((await rowsOf('2027-01'))['EMP-02'].insEmp, 2219.5, 'January');
  assert.equal((await rowsOf('2026-11'))['EMP-02'].insStatus, 'misconfigured');
  assert.ok((await pay.state('2026-11', ctx)).payroll.issues.some(i => i.level === 'warn' && i.text.includes('cannot be calculated') && i.text.includes('Above Ceiling')));
  // The old zeros do not block saving something else.
  await C.saveSettings({ grace: 20 }, '2026-11', ctx);
  await C.saveSettings({ grace: 25 }, '2026-12', ctx);
});

test('a zero rate or limit, or a minimum above the maximum, is refused', async () => {
  const { ctx } = await seed();
  for (const [patch, message] of [
    [{ insEmp: 0 }, /Employee insurance rate must be more than 0/],
    [{ insEr: 0 }, /Employer insurance rate/],
    [{ insMin: 0 }, /Minimum insured wage/],
    [{ insMax: 0 }, /Maximum insured wage/],
    [{ insMin: 20000 }, /cannot be above the maximum/],
    [{ insMax: 2000 }, /cannot be above the maximum/],
    [{ insPartMonth: 'half' }, /statutory, prorate or full/],
  ]) {
    await assert.rejects(C.saveSettings(patch, '2026-12', ctx), message, JSON.stringify(patch));
  }
});

test('a figure chosen under one rule stands until the next rule, then can be chosen again', async () => {
  const { ctx } = await seed();
  await C.saveSettings({ insMax: 15000 }, '2026-12', ctx);
  assert.equal((await figuresOf('2026-12'))[3], 15000);
  assert.equal((await figuresOf('2027-01'))[3], 19300);
  // Carried into a later version by an unrelated save, it still does not block the 2027 figure.
  await C.saveSettings({ grace: 20 }, '2027-01', ctx);
  assert.equal((await figuresOf('2027-02'))[3], 19300);
  await C.saveSettings({ insMax: 18000 }, '2027-01', ctx);
  assert.equal((await figuresOf('2027-02'))[3], 18000);
  assert.equal((await figuresOf('2026-12'))[3], 15000);
  assert.deepEqual((await M.HrSettings.findOne().sort({ createdAt: -1 }).lean()).chosen.sort(), ['insMax', 'insMax@2027-01']);
});

test('insured wages by month, start date and reason are saved, checked and used', async () => {
  const { ctx, emps } = await seed();
  const id = String(emps.a._id);
  const saved = await hrService.updateEmployee(id, { insWages: [{ from: '2027-02', base: 6000 }, { from: '2026-12', base: '5000' }] }, ctx);
  assert.deepEqual(saved.insWages, [{ from: '2026-12', base: 5000 }, { from: '2027-02', base: 6000 }]);
  near((await rowsOf('2026-12'))['EMP-01'].insEmp, 550, 'December');
  near((await rowsOf('2027-02'))['EMP-01'].insEmp, 690, 'February');
  const doc = await M.HrEmployee.findById(id).lean();
  assert.ok(!JSON.stringify(doc).includes('2027-02'), 'the dated wages are encrypted with the pay');
  assert.equal(doc.contractHistory.length, 1);
  assert.equal(C.shapeEmployee(doc, 'line_manager').insWages, undefined);
  await assert.rejects(hrService.updateEmployee(id, { insWages: [{ from: '2027', base: 1 }] }, ctx), /YYYY-MM/);
  await assert.rejects(hrService.updateEmployee(id, { insWages: [{ from: '2027-01', base: 0 }] }, ctx), /Insured wage/);
  await assert.rejects(hrService.updateEmployee(id, { insWages: [{ from: '2027-01', base: 1000 }, { from: '2027-01', base: 2000 }] }, ctx), /same month/);
  await assert.rejects(hrService.updateEmployee(id, { insStart: '1 Dec' }, ctx), /insStart/);
  await hrService.updateEmployee(id, { insStart: '2026-12-15' }, ctx);
  assert.equal((await rowsOf('2026-12'))['EMP-01'].insStatus, 'notDue');
});

test('month view, checks, register and report; the closed month never changes', async () => {
  const { ctx, emps } = await seed();
  const s = await pay.state('2026-12', ctx);
  assert.deepEqual(s.payroll.rows.map(r => r.insStatus), ['due', 'due', 'notInsured', 'review', 'notDue']);
  const warn = s.payroll.issues.find(i => i.text.startsWith('No social insurance'));
  assert.equal(warn.level, 'warn');
  assert.ok(warn.text.includes('No Reason') && !warn.text.includes('With Reason'));

  const [head, ...lines] = await pay.registerCsv('2026-12', ctx);
  assert.deepEqual(lines.map(l => l[head.indexOf('Insurance status')]), ['Due', 'Due', 'Not insured', 'Check setup', 'Not due (joined mid-month)']);
  const journal = await pay.journal('2026-12', ctx);
  near(journal.lines.find(l => l.key === 'insPay').credit, 7943.25, 'payable');

  await pay.submit('2026-12', { override: true, note: 'test data, blank days' }, ctx);
  await pay.approve('2026-12', { note: 'one person in the test' }, ctx);
  await pay.close('2026-12', {}, ctx);
  const frozen = await rowsOf('2026-12');
  const rep = await report.employeeReport({ from: '2026-12', to: '2026-12' }, ctx);
  near(rep.totals.insEmp, 2937, 'report total, from the closed rows');
  near(rep.totals.insEr, 5006.25, 'report employer total');
  assert.equal(rep.employees.find(e => e.code === 'EMP-04').months[0].insStatus, 'review');
  await hrService.updateEmployee(String(emps.a._id), { insWages: [{ from: '2026-12', base: 5000 }] }, ctx);
  await C.saveSettings({ insEmp: 12 }, '2026-12', ctx);
  assert.deepEqual(await rowsOf('2026-12'), frozen);
  near(frozen['EMP-01'].insEmp, 1100, 'as closed');
});
