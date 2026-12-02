const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// Owner insurance (HR.pdf) through the real HR services on a local database: the employee record's
// Employee / Owner / None category (saved, validated, kept in step with the old tickbox), the new
// Settings (rate, optional owner limits, deductible switch), the migration (ticked -> Employee,
// unticked -> None, EMP-01 Ahmed A. Fattah -> Owner, idempotent, nothing else touched) and the payroll
// outputs (state rows, register CSV columns, payslip label). Local database only.

const DB_URI = process.env.TEST_DB_URI || 'mongodb://127.0.0.1:27017/reversia_test_hr_owner_insurance?replicaSet=testset';
if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(DB_URI)) throw new Error(`Refusing to run against a non-local database: ${DB_URI}`);
process.env.HR_PAY_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');

let User, M, C, hrService, hrPayrollService, hrPdf, migrate;

before(async () => {
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  M = require('../../models/hr/hrModels');
  C = require('../../services/hr/hrCore');
  hrService = require('../../services/hr/hrService');
  hrPayrollService = require('../../services/hr/hrPayrollService');
  hrPdf = require('../../services/hr/hrPdf');
  ({ migrateHrInsuranceCategory: migrate } = require('../../scripts/migrateHrInsuranceCategory'));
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

async function mdCtx() {
  const user = await User.create({ name: 'Mona MD', email: `md.${Date.now()}.${Math.random()}@reservia.test`, password: 'x', type: 'online', systemMemberships: [{ system: 'HR', role: 'md', isActive: true }] });
  return { user, role: 'md' };
}
const base = { status: 'Active', type: 'Permanent', dept: 'Admin', hire: '2025-01-01', city: 'Cairo' };

test('employee record: Employee / Owner / None saved and validated; the old tickbox kept in step; a legacy tickbox alone still works', async () => {
  const ctx = await mdCtx();
  const owner = await hrService.createEmployee({ ...base, code: 'EMP-01', name: 'Ahmed A. Fattah', basic: 40000, insBase: 40000, insCategory: 'owner' }, ctx);
  const doc = await M.HrEmployee.findById(owner._id).lean();
  assert.equal(doc.insCategory, 'owner');
  assert.equal(doc.insured, true);
  await assert.rejects(() => hrService.createEmployee({ ...base, code: 'EMP-07', name: 'Bad', insCategory: 'director' }, ctx), /Employee, Owner or None/);
  const none = await hrService.createEmployee({ ...base, code: 'EMP-02', name: 'Ahmed Moubarek', basic: 92000, insCategory: 'none' }, ctx);
  assert.equal((await M.HrEmployee.findById(none._id).lean()).insured, false);
  const legacy = await hrService.createEmployee({ ...base, code: 'EMP-08', name: 'Legacy form', basic: 5000, insured: false }, ctx);
  assert.equal((await M.HrEmployee.findById(legacy._id).lean()).insCategory, 'none');
  await hrService.updateEmployee(String(none._id), { insCategory: 'employee' }, ctx);
  const updated = await M.HrEmployee.findById(none._id).lean();
  assert.deepEqual([updated.insCategory, updated.insured], ['employee', true]);
  assert.ok(await M.HrAudit.exists({ table: 'employees', rowId: String(none._id), action: 'update' }), 'the change is audited');
});

test('settings: owner rate (0-100), optional owner min / max (blank = no limit), deductible switch - and the payroll uses them', async () => {
  const ctx = await mdCtx();
  const month = C.todayCairo().slice(0, 7);
  await assert.rejects(() => C.saveSettings({ ownerInsRate: 120 }, month, ctx), /Owner insurance rate/);
  await C.saveSettings({ ownerInsRate: 25, ownerInsMin: '', ownerInsMax: 30000, ownerInsTaxDeductible: true }, month, ctx);
  let { values } = await C.settingsFor(month);
  assert.deepEqual([values.ownerInsRate, values.ownerInsMin, values.ownerInsMax, values.ownerInsTaxDeductible], [25, null, 30000, true]);
  await C.saveSettings({ ownerInsMax: null }, month, ctx);
  ({ values } = await C.settingsFor(month));
  assert.equal(values.ownerInsMax, null, 'cleared back to no limit');
  assert.equal(require('../../services/hr/payrollEngine').config(values).insMax, 16700, 'employee ceiling untouched');
});

test('migration: ticked -> Employee, unticked -> None, EMP-01 Ahmed A. Fattah -> Owner; dry run writes nothing; idempotent; pay data untouched', async () => {
  const col = mongoose.connection.db.collection('hremployees');
  await col.insertMany([
    { code: 'EMP-01', name: 'Ahmed A. Fattah', insured: true, payBox: 'sealed-1' },
    { code: 'EMP-02', name: 'Ahmed Moubarek', insured: false, payBox: 'sealed-2' },
    { code: 'EMP-03', name: 'Mohamed Abdou', insured: false, payBox: 'sealed-3' },
    { code: 'EMP-04', name: 'Staff Member', payBox: 'sealed-4' },
  ]);
  const quiet = () => {};
  const dry = await migrate({ dryRun: true, connect: false, log: quiet });
  assert.deepEqual([dry.toOwner.length, dry.toNone.length, dry.toEmployee.length], [1, 2, 1]);
  assert.equal(await col.countDocuments({ insCategory: { $exists: true } }), 0, 'dry run wrote nothing');
  await migrate({ dryRun: false, connect: false, log: quiet });
  const by = Object.fromEntries((await col.find({}).toArray()).map(e => [e.code, e]));
  assert.deepEqual([by['EMP-01'].insCategory, by['EMP-02'].insCategory, by['EMP-03'].insCategory, by['EMP-04'].insCategory], ['owner', 'none', 'none', 'employee']);
  assert.deepEqual([by['EMP-01'].payBox, by['EMP-02'].payBox], ['sealed-1', 'sealed-2'], 'pay data untouched');
  assert.equal(await mongoose.connection.db.collection('hraudits').countDocuments({ note: /migrateHrInsuranceCategory/ }), 4);
  const again = await migrate({ dryRun: false, connect: false, log: quiet });
  assert.deepEqual([again.toOwner.length, again.toNone.length, again.toEmployee.length], [0, 0, 0], 'second run changes nothing');
});

test('migration refuses to make the wrong person Owner: EMP-01 must be Ahmed A. Fattah', async () => {
  const col = mongoose.connection.db.collection('hremployees');
  await col.insertOne({ code: 'EMP-01', name: 'Someone Else', insured: true });
  const r = await migrate({ dryRun: false, connect: false, log: () => {} });
  assert.match(r.ownerSkipped, /not Ahmed A\. Fattah/);
  assert.equal((await col.findOne({ code: 'EMP-01' })).insCategory, 'employee');
});

test('payroll outputs: state rows carry the category and owner insurance; register CSV has its own Owner insurance column; the payslip PDF renders for an owner', async () => {
  const ctx = await mdCtx();
  const month = C.todayCairo().slice(0, 7);
  const hire = `${month}-01`;
  await hrService.createEmployee({ ...base, hire, code: 'EMP-01', name: 'Ahmed A. Fattah', basic: 40000, insBase: 40000, insCategory: 'owner' }, ctx);
  await hrService.createEmployee({ ...base, hire, code: 'EMP-02', name: 'Ahmed Moubarek', basic: 92000, insCategory: 'none' }, ctx);
  await hrService.createEmployee({ ...base, hire, code: 'EMP-05', name: 'Staff Employee', basic: 10000, insCategory: 'employee' }, ctx);
  const { rows } = await hrPayrollService.payRows(month);
  const by = Object.fromEntries(rows.map(r => [r.code, r]));
  assert.equal(by['EMP-01'].insCategory, 'owner');
  assert.ok(by['EMP-01'].insOwner > 0 && by['EMP-01'].insEmp === 0 && by['EMP-01'].insEr === 0);
  assert.equal(by['EMP-02'].insOwner + by['EMP-02'].insEmp + by['EMP-02'].insEr, 0);
  assert.ok(by['EMP-05'].insEmp > 0 && by['EMP-05'].insOwner === 0);
  const csv = await hrPayrollService.registerCsv(month, ctx);
  const head = csv[0];
  const col = name => head.indexOf(name);
  assert.ok(col('Insurance category') >= 0 && col('Employee insurance') >= 0 && col('Owner insurance') >= 0);
  const owner = csv.find(r => r[0] === 'EMP-01');
  assert.equal(owner[col('Insurance category')], 'Owner');
  assert.equal(owner[col('Employee insurance')], 0, 'never shown as employee insurance');
  assert.equal(owner[col('Owner insurance')], Math.round(by['EMP-01'].insOwner * 100) / 100);
  const staff = csv.find(r => r[0] === 'EMP-05');
  assert.equal(staff[col('Owner insurance')], 0);
  // Payslip renders for an owner (its "Owner insurance" line: services/hr/hrPdf.js#payslip).
  const { values } = await C.settingsFor(month);
  const buf = await hrPdf.payslip(by['EMP-01'], month, { cfg: require('../../services/hr/payrollEngine').config(values), status: 'draft', emp: {}, extras: {} });
  assert.ok(Buffer.isBuffer(buf) && buf.length > 500);
});
