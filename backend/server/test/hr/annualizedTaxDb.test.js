const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// The annualized-by-days salary tax (from 2026-12) through the real HR services: month view, register,
// payslip, close; settings saved before the rule existed; and choices made after it. Local database only.

const DB_URI = process.env.TEST_DB_URI || 'mongodb://127.0.0.1:27019/reversia_test_hr_annualized_tax?replicaSet=testset';
if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(DB_URI)) throw new Error(`Refusing to run against a non-local database: ${DB_URI}`);
process.env.HR_PAY_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');

let User, M, C, P, box, hrService, pay, hrPdf;

before(async () => {
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  M = require('../../models/hr/hrModels');
  C = require('../../services/hr/hrCore');
  P = require('../../services/hr/payrollEngine');
  box = require('../../services/hr/hrCrypto');
  hrService = require('../../services/hr/hrService');
  pay = require('../../services/hr/hrPayrollService');
  hrPdf = require('../../services/hr/hrPdf');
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

const near = (actual, want, label) => assert.ok(typeof actual === 'number' && Math.abs(actual - want) < 0.01, `${label}: expected ${want}, got ${actual}`);
const isPdf = buf => Buffer.isBuffer(buf) && buf.subarray(0, 5).toString() === '%PDF-' && buf.length > 500;
const wage = { status: 'Active', type: 'Permanent', dept: 'Admin', city: 'Cairo', basic: 29200, transport: 4000, incentive: 4000 };

async function seed() {
  const user = await User.create({ name: 'Mona MD', email: `md.${Date.now()}.${Math.random()}@reservia.test`, password: 'x', type: 'online', systemMemberships: [{ system: 'HR', role: 'md', isActive: true }] });
  const ctx = { user, role: 'md' };
  const join = await hrService.createEmployee({ ...wage, code: 'EMP-01', name: 'Join Twentieth', hire: '2026-12-20' }, ctx);
  const stay = await hrService.createEmployee({ ...wage, code: 'EMP-02', name: 'Stays On', hire: '2025-01-01' }, ctx);
  return { ctx, join, stay };
}
const rowsOf = async month => Object.fromEntries((await pay.payRows(month)).rows.map(r => [r.code, r]));
const rulesOf = async month => {
  const c = P.config((await C.settingsFor(month)).values, month);
  return [c.taxMethod, c.incomeTax.personalExemptionAnnual || 0, c.incomeTax.limitInclusive === true, c.siteTaxable];
};

// Joined 20 Dec: 13,640 and insurance 673.5667 in 11 days -> 446,400 - 22,044 - 20,000 = 404,356 ->
// 404,350; tax 74,750 + 4,350 x 25% = 75,837.50; / 12 x 11/30 = 2,317.2569.
const JOIN = { tax: 2317.2569, net: 10642.3564 };
// Full month: the same annual figures, a whole month: 75,837.50 / 12.
const STAY = { tax: 6319.7917, net: 29024.6083 };

test('month view, register, payslip and the closed rows all carry the same figures', async () => {
  const { ctx, join } = await seed();
  const s = await pay.state('2026-12', ctx);
  assert.deepEqual([s.cfg.taxMethod, s.cfg.incomeTax.personalExemptionAnnual, s.cfg.incomeTax.limitInclusive], ['annualizedDays', 20000, true]);
  const preview = Object.fromEntries(s.payroll.rows.map(r => [r.code, r]));
  near(preview['EMP-01'].tax, JOIN.tax, 'joiner tax');
  near(preview['EMP-01'].net, JOIN.net, 'joiner net');
  near(preview['EMP-02'].tax, STAY.tax, 'full month tax');
  near(preview['EMP-02'].net, STAY.net, 'full month net');
  const t = preview['EMP-01'].taxTrace;
  assert.deepEqual([t.method, t.workedDays, t.annualGross, t.annualInsurance, t.roundedAnnualIncome], ['annualizedDays', 11, 446400, 22044, 404350]);

  const [head, ...lines] = await pay.registerCsv('2026-12', ctx);
  near(lines.find(l => l[0] === 'EMP-01')[head.indexOf('Income tax')], JOIN.tax, 'register tax');
  assert.ok(isPdf((await pay.registerPdf('2026-12', ctx)).buffer));
  assert.ok(isPdf((await pay.payslipPdf('2026-12', String(join._id), ctx)).buffer));
  const steps = Object.fromEntries(hrPdf.taxStepRows(t).map(r => [r[0], r[1]]));
  assert.deepEqual([steps['Days paid (of 30)'], steps['Annual gross'], steps['Personal exemption'], steps['Income tax for the period']], ['11', '446,400.00', '20,000.00', '2,317.26']);

  await pay.submit('2026-12', { override: true, note: 'test data, blank days' }, ctx);
  await pay.approve('2026-12', { note: 'one person in the test' }, ctx);
  await pay.close('2026-12', {}, ctx);
  const frozen = box.open((await M.HrPayrollRun.findOne({ month: '2026-12' }).lean()).rowsBox, []);
  for (const r of frozen) {
    for (const k of ['tax', 'net', 'fixed', 'insEmp']) near(r[k], preview[r.code][k], `${r.code} ${k}`);
    assert.deepEqual(r.taxTrace, JSON.parse(JSON.stringify(preview[r.code].taxTrace)), `${r.code} trace`);
  }
});

// A version written before the rule existed: every value copied, no `chosen`.
const oldVersion = month =>
  M.HrSettings.create({ effectiveMonth: month, values: { taxMethod: 'prorated', siteTaxable: false, perDiemTaxable: true, skipDay31: false, incomeTax: { ...P.DEFAULTS.incomeTax, personalExemptionAnnual: 0 } } });

test('settings saved before the rule do not block December, and November keeps them', async () => {
  const { ctx } = await seed();
  await oldVersion('2026-10');
  assert.deepEqual(await rulesOf('2026-12'), ['annualizedDays', 20000, true, true]);
  assert.deepEqual(await rulesOf('2026-11'), ['prorated', 0, false, false]);
  near((await rowsOf('2026-12'))['EMP-01'].tax, JOIN.tax, 'December joiner');
  const nov = await rowsOf('2026-11');
  assert.deepEqual(Object.keys(nov), ['EMP-02']);
  // (37,200 - 1,837) x 12 = 424,350; 80,837.50 / 12.
  near(nov['EMP-02'].tax, 6736.4583, 'November');
  assert.equal(nov['EMP-02'].taxTrace.method, 'prorated');

  // The same for a version effective December itself, and for an unrelated save on top of it.
  await oldVersion('2026-12');
  await C.saveSettings({ grace: 20 }, '2027-01', ctx);
  assert.deepEqual(await rulesOf('2026-12'), ['annualizedDays', 20000, true, true]);
  assert.deepEqual(await rulesOf('2027-01'), ['annualizedDays', 20000, true, true]);
  // Sending back what is already in force is not a choice.
  await C.saveSettings({ taxMethod: 'annualizedDays', incomeTax: P.config({}, '2027-01').incomeTax }, '2027-01', ctx);
  assert.deepEqual((await M.HrSettings.findOne().sort({ createdAt: -1 }).lean()).chosen, []);
});

test('a choice made after the rule wins, is carried forward, and can be changed back', async () => {
  const { ctx } = await seed();
  await oldVersion('2026-10');
  await C.saveSettings({ taxMethod: 'prorated' }, '2026-12', ctx);
  assert.deepEqual(await rulesOf('2026-12'), ['prorated', 20000, true, true]);
  // (13,640 - 673.5667) x 12 = 155,597.2 - 20,000 -> 135,590; 16,868 / 12.
  near((await rowsOf('2026-12'))['EMP-01'].tax, 1405.6667, 'prorated by choice');

  await C.saveSettings({ grace: 20 }, '2027-01', ctx);
  assert.equal((await rulesOf('2027-02'))[0], 'prorated', 'carried');

  await C.saveSettings({ taxMethod: 'annualizedDays', incomeTax: { ...P.config({}, '2026-12').incomeTax, personalExemptionAnnual: 0 } }, '2026-12', ctx);
  assert.deepEqual(await rulesOf('2026-12'), ['annualizedDays', 0, true, true]);
  // 424,350 with no exemption: 80,837.50 / 12 x 11/30.
  near((await rowsOf('2026-12'))['EMP-01'].tax, 2470.0347, 'exemption off by choice');

  // A bracket edit that does not mention the dated keys keeps the chosen exemption.
  const { personalExemptionAnnual, limitInclusive, ...brackets } = P.config({}, '2026-12').incomeTax;
  await C.saveSettings({ incomeTax: brackets }, '2026-12', ctx);
  assert.equal((await rulesOf('2026-12'))[1], 0);
});

test('a value chosen for a month before the rule is not a choice against it', async () => {
  const { ctx } = await seed();
  await C.saveSettings({ siteTaxable: true }, '2026-11', ctx);
  await C.saveSettings({ siteTaxable: false }, '2026-11', ctx);
  assert.equal((await rulesOf('2026-11'))[3], false);
  assert.equal((await rulesOf('2026-12'))[3], true);
});

test('exemption eligibility is stored on the employee, shown to pay roles only, and used', async () => {
  const { ctx, join, stay } = await seed();
  assert.equal(join.taxExemption, 'standard');
  const changed = await hrService.updateEmployee(String(join._id), { taxExemption: 'disability' }, ctx);
  assert.equal(changed.taxExemption, 'disability');
  await hrService.updateEmployee(String(stay._id), { taxExemption: 'none' }, ctx);
  const by = await rowsOf('2026-12');
  assert.equal(by['EMP-01'].taxTrace.personalExemptionApplied, 30000);
  // 424,356 - 30,000 -> 394,350: 29,750 + 194,350 x 22.5% = 73,478.75 / 12 x 11/30.
  near(by['EMP-01'].tax, 2245.1840, 'disability');
  // 424,350: 80,837.50 / 12.
  near(by['EMP-02'].tax, 6736.4583, 'none');
  const doc = await M.HrEmployee.findById(join._id).lean();
  assert.equal(C.shapeEmployee(doc, 'line_manager').taxExemption, undefined);
  await assert.rejects(hrService.updateEmployee(String(join._id), { taxExemption: 'other' }, ctx), /Tax exemption/);
});

test('the new setting values validate', () => {
  const clean = C.validateSettings({ taxMethod: 'annualizedDays', incomeTax: { ...P.config({}, '2026-12').incomeTax, disabilityUpliftPct: 60 } });
  assert.deepEqual([clean.taxMethod, clean.incomeTax.limitInclusive, clean.incomeTax.disabilityUpliftPct], ['annualizedDays', true, 60]);
  assert.throws(() => C.validateSettings({ taxMethod: 'x' }), /annualizedDays/);
});
