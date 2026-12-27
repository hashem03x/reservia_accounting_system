const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// The 2026-12 payroll rules (30-day part month, site allowance taxed) through the real HR services on
// a local database: the month view, register, payslip PDF and ERP journal; settings saved for a month
// against the dated defaults; and a month closed before the change, which only reopening recalculates.
// Figures are hand-worked in partMonthAndSiteTax.test.js. Local database only.

const DB_URI = process.env.TEST_DB_URI || 'mongodb://127.0.0.1:27017/reversia_test_hr_part_month_site?replicaSet=testset';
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

const r2 = n => Math.round(n * 100) / 100;
const near = (actual, expected, label) => assert.ok(typeof actual === 'number' && Math.abs(actual - expected) < 0.01, `${label}: expected ${expected}, got ${actual}`);
const isPdf = buf => Buffer.isBuffer(buf) && buf.subarray(0, 5).toString() === '%PDF-' && buf.length > 500;
const wage = { status: 'Active', type: 'Permanent', dept: 'Admin', city: 'Cairo', basic: 29200, transport: 4000, incentive: 4000 };

/** JOIN joins on 20 Dec; TRIP is employed all along and visits Aswan (3 days) and Cairo on a Friday. */
async function seed({ joiner = true } = {}) {
  const user = await User.create({ name: 'Mona MD', email: `md.${Date.now()}.${Math.random()}@reservia.test`, password: 'x', type: 'online', systemMemberships: [{ system: 'HR', role: 'md', isActive: true }] });
  const ctx = { user, role: 'md' };
  const join = joiner ? await hrService.createEmployee({ ...wage, code: 'EMP-01', name: 'Join Twentieth', hire: '2026-12-20' }, ctx) : null;
  const trip = await hrService.createEmployee({ ...wage, code: 'EMP-02', name: 'Trip Taker', hire: '2025-01-01' }, ctx);
  await visit(trip, '2026-12-22', 'Aswan', 3, ctx);
  await visit(trip, '2026-12-25', 'Cairo', 1, ctx);
  return { ctx, join, trip };
}
const visit = (e, date, city, days, ctx) => hrService.saveVisit(null, { empId: String(e._id), date, city, days, status: 'Done' }, ctx);

const rowsOf = async month => Object.fromEntries((await pay.payRows(month)).rows.map(r => [r.code, r]));
const csvOf = async (month, ctx) => {
  const [head, ...lines] = await pay.registerCsv(month, ctx);
  return Object.fromEntries(lines.map(l => [l[0], Object.fromEntries(head.map((h, i) => [h, l[i]]))]));
};
async function closeMonth(month, ctx) {
  await pay.submit(month, { override: true, note: 'test data, blank days' }, ctx);
  await pay.approve(month, { note: 'one person in the test' }, ctx);
  await pay.close(month, {}, ctx);
}

test('month view, register and payslips use the new rules from December and the old ones in November', async () => {
  const { ctx, join, trip } = await seed();
  await visit(trip, '2026-11-24', 'Aswan', 3, ctx);
  await visit(trip, '2026-11-27', 'Cairo', 1, ctx);

  const s = await pay.state('2026-12', ctx);
  assert.deepEqual([s.cfg.skipDay31, s.cfg.siteTaxable, s.cfg.perDiemTaxable], [true, true, false]);
  const by = Object.fromEntries(s.payroll.rows.map(r => [r.code, r]));
  assert.deepEqual([by['EMP-01'].payDays, by['EMP-01'].partMonth], [11, true]);
  near(by['EMP-01'].fixed, 13640, 'joiner fixed');
  // Annualized by days with the 20,000 exemption; hand-worked in partMonthAndSiteTax.test.js.
  near(by['EMP-01'].tax, 2485.69, 'joiner tax');
  near(by['EMP-01'].net, 11147.49, 'joiner net');
  assert.deepEqual([by['EMP-02'].payDays, by['EMP-02'].partMonth], [30, false]);
  near(by['EMP-02'].siteTaxed, 6200, 'taxed site');
  near(by['EMP-02'].site, 6950, 'site paid');
  near(by['EMP-02'].tax, 7869.79, 'tax with site');

  const csv = await csvOf('2026-12', ctx);
  near(csv['EMP-01']['Fixed pay'], 13640, 'CSV fixed');
  near(csv['EMP-01']['Income tax'], 2485.69, 'CSV tax');
  near(csv['EMP-02']['Site allowances'], 6950, 'CSV site');
  near(csv['EMP-02']['Income tax'], 7869.79, 'CSV tax with site');

  const nov = await pay.state('2026-11', ctx);
  assert.deepEqual([nov.cfg.skipDay31, nov.cfg.siteTaxable, nov.cfg.perDiemTaxable], [false, false, true]);
  assert.deepEqual(nov.payroll.rows.map(r => r.code), ['EMP-02']);
  near(nov.payroll.rows[0].site, 6950, 'November site paid');
  near(nov.payroll.rows[0].tax, 6736.46, 'November site not taxed');

  for (const e of [join, trip]) assert.ok(isPdf((await pay.payslipPdf('2026-12', String(e._id), ctx)).buffer), `payslip ${e.code}`);
  assert.ok(isPdf((await pay.registerPdf('2026-12', ctx)).buffer), 'register PDF');
});

test('a setting saved for a month overrides the dated default from that month on, not before', async () => {
  const { ctx, trip } = await seed({ joiner: false });
  await visit(trip, '2027-01-12', 'Aswan', 1, ctx);
  await visit(trip, '2027-02-09', 'Aswan', 1, ctx);

  // An unrelated save stores only what was changed: the dated defaults are never written as choices.
  await C.saveSettings({ grace: 20 }, '2026-12', ctx);
  const first = (await M.HrSettings.findOne({ effectiveMonth: '2026-12' }).lean()).values;
  assert.deepEqual(Object.keys(first), ['grace']);
  near((await rowsOf('2026-12'))['EMP-02'].tax, 7869.79, 'still taxed after an unrelated save');
  // 37,200 + 1,240 taxable in January at the 2027 rates (11.5% of 19,300): (38,440 - 2,219.50) x 12 -
  // 20,000 = 414,646 -> 414,640; 78,410 / 12.
  near((await rowsOf('2027-01'))['EMP-02'].tax, 6534.17, 'January taxed by default');

  await C.saveSettings({ siteTaxable: false }, '2027-01', ctx);
  const saved = (await M.HrSettings.findOne({ effectiveMonth: '2027-01' }).lean()).values;
  assert.deepEqual(Object.keys(saved).sort(), ['grace', 'siteTaxable']);
  near((await rowsOf('2026-12'))['EMP-02'].tax, 7869.79, 'December unchanged');
  for (const month of ['2027-01', '2027-02']) {
    const r = (await rowsOf(month))['EMP-02'];
    near(r.siteTaxed, 0, `${month} site taxed`);
    // (37,200 - 2,219.50) x 12 - 20,000 -> 399,760: 74,696 / 12.
    near(r.tax, 6224.67, `${month} tax`);
    const s = await pay.state(month, ctx);
    assert.deepEqual([s.cfg.siteTaxable, s.cfg.skipDay31, s.cfg.perDiemTaxable], [false, true, false], month);
  }
});

test('a month closed before the change keeps its frozen rows; only reopening recalculates it', async () => {
  const { ctx, trip, join } = await seed();
  // Close December as the old code did (31st paid, site pay untaxed, prorated method, no exemption), then
  // take away the settings used to imitate it and the row fields that did not exist then.
  const incomeTax = { ...P.DEFAULTS.incomeTax, limitInclusive: false };
  await C.saveSettings({ skipDay31: false, siteTaxable: false, perDiemTaxable: true, taxMethod: 'prorated', incomeTax }, '2026-12', ctx);
  await closeMonth('2026-12', ctx);
  await M.HrSettings.deleteMany({});
  const run = await M.HrPayrollRun.findOne({ month: '2026-12' });
  const old = box.open(run.rowsBox, []).map(r => {
    const { payDays, partMonth, siteAllow, sitePd, siteTaxed, taxTrace, ...row } = r;
    const { components, ...trace } = taxTrace;
    return { ...row, taxTrace: trace };
  });
  run.rowsBox = box.seal(old);
  await run.save();

  const frozen = async label => {
    const by = await rowsOf('2026-12');
    assert.equal(by['EMP-01'].payDays, undefined, label);
    near(by['EMP-01'].fixed, 14880, `${label}: 12/30 as closed`);
    near(by['EMP-02'].tax, 6736.46, `${label}: site untaxed as closed`);
  };
  await frozen('after the change');
  const slip = (await pay.payslipPdf('2026-12', String(trip._id), ctx)).buffer;
  const stored = await M.HrPayslipFile.findOne({ employee: trip._id, month: '2026-12' }).lean();
  assert.deepEqual(slip, Buffer.from(stored.pdf.buffer || stored.pdf), 'the stored payslip is served');

  // Saving a setting does not reach into the closed month either.
  await C.saveSettings({ siteTaxable: true }, '2026-12', ctx);
  await frozen('after a settings save');

  // Every reader takes rows without the new fields.
  const s = await pay.state('2026-12', ctx);
  assert.equal(s.payroll.frozen, true);
  near((await csvOf('2026-12', ctx))['EMP-01']['Fixed pay'], 14880, 'CSV of the frozen month');
  assert.ok(isPdf((await pay.registerPdf('2026-12', ctx)).buffer), 'register PDF');
  for (const r of old) assert.ok(isPdf(await hrPdf.payslip(r, '2026-12', { cfg: P.config({}, '2026-12'), status: 'closed', emp: {}, extras: {} })), `payslip from an old row ${r.code}`);
  near((await pay.journal('2026-12', ctx)).lines.filter(l => l.key === 'taxPay').reduce((t, l) => t + l.credit, 0), old.reduce((t, r) => t + r.tax, 0), 'journal from frozen rows');

  await pay.reopen('2026-12', { note: 'apply the new rules' }, ctx);
  const by = await rowsOf('2026-12');
  assert.equal(by['EMP-01'].payDays, 11);
  near(by['EMP-01'].fixed, 13640, 'recalculated joiner');
  near(by['EMP-02'].tax, 7869.79, 'recalculated site tax');
  assert.ok(isPdf((await pay.payslipPdf('2026-12', String(join._id), ctx)).buffer));
});

test('the ERP journal balances for a month with a part-month employee and taxed site pay', async () => {
  const { ctx } = await seed();
  const check = async label => {
    const { rows } = await pay.payRows('2026-12');
    const { lines } = await pay.journal('2026-12', ctx);
    const sum = (list, k) => r2(list.reduce((t, l) => t + (l[k] || 0), 0));
    assert.equal(sum(lines, 'debit'), sum(lines, 'credit'), `${label}: balanced`);
    const of = (key, side) => sum(lines.filter(l => l.key === key), side);
    near(of('site', 'debit'), 6950, `${label}: site`);
    // 10,355.49 open; the closed rows are each rounded first (10,355.48).
    assert.ok(Math.abs(of('taxPay', 'credit') - 10355.485) < 0.011, `${label}: tax 2,485.69 + 7,869.79`);
    near(of('sal', 'debit'), 39906.67, `${label}: basic 10,706.67 + 29,200`);
    assert.ok(Math.abs(of('net', 'credit') - sum(rows, 'net')) < 0.05, `${label}: net payable ${of('net', 'credit')} = sum of nets ${sum(rows, 'net')}`);
    // Cent-level rounding differs between the open and the closed rows.
    assert.ok(Math.abs(of('net', 'credit') - 45568.62) < 0.025, `${label}: net 11,147.49 + 34,421.13, got ${of('net', 'credit')}`);
  };
  await check('open month');
  await closeMonth('2026-12', ctx);
  await check('closed month');
});
