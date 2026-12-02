const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// HR payroll -> ERP posting, 2 Dec 2026 fix (services/accounting/hrPayrollAccountingService.js,
// services/hr/hrPayrollService.js#postToErp, services/hr/hrPayrollErpRepair.js):
//   - the Journal Entry is dated with the chosen POST DATE (never today), the payroll month kept apart;
//   - each liability line (social insurance, income tax, Martyrs Fund, net salaries) is also one
//     liability-type ERP Expense linked to the entry, posting nothing of its own, payable later;
//   - one posting per payroll month - also under concurrent requests and after a reopen;
//   - the account mapping is global (every month reads the same one);
//   - an already-posted month is repaired IN PLACE (same entry), idempotently.
// Local database only.

const DB_URI = process.env.TEST_DB_URI || 'mongodb://127.0.0.1:27017/reversia_test_hr_erp_posting?replicaSet=testset';
if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(DB_URI)) throw new Error(`Refusing to run against a non-local database: ${DB_URI}`);

let ChartOfAccount, ExpenseCategory, JournalEntry, Expense, Warehouse, User, AuditLog, M, hrCore, hrService, pay, GL, ACC, repair, migrateGlobal, addExpensePayment, postAutomaticJournalEntry;

before(async () => {
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  process.env.HR_PAY_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  ChartOfAccount = require('../../models/accounting/chartOfAccountModel');
  ExpenseCategory = require('../../models/expense/expenseCategoryModel');
  JournalEntry = require('../../models/accounting/journalEntryModel');
  Expense = require('../../models/expense/expenseModel');
  Warehouse = require('../../models/inventory/warehouseModel');
  require('../../models/vendor/paymentModel');
  User = require('../../models/userModel');
  AuditLog = require('../../models/system/auditLogModel');
  M = require('../../models/hr/hrModels');
  hrCore = require('../../services/hr/hrCore');
  hrService = require('../../services/hr/hrService');
  pay = require('../../services/hr/hrPayrollService');
  GL = require('../../services/hr/hrGlMapping');
  ACC = require('../../services/accounting/hrPayrollAccountingService');
  repair = require('../../services/hr/hrPayrollErpRepair');
  ({ migrateHrErpMappingGlobal: migrateGlobal } = require('../../scripts/migrateHrErpMappingGlobal'));
  ({ addExpensePayment } = require('../../services/expenses/expenseService'));
  ({ postAutomaticJournalEntry } = require('../../services/accounting/accountingEventService'));
  await Promise.all([ChartOfAccount, ExpenseCategory, JournalEntry, Expense, Warehouse, User, AuditLog, mongoose.model('Payment'), ...Object.values(M)].map(m => m.init()));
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

/** The production chart's payroll accounts and categories, and a cash account. */
async function seed() {
  const accounts = await ChartOfAccount.create([
    { code: '31000013', name: 'Social Insurance Authority', type: 'liability' },
    { code: '31000015', name: 'Salaries Payable', type: 'liability' },
    { code: '31000016', name: 'Payroll Taxes payable', type: 'liability' },
    { code: '31000019', name: 'Martyrs and Victims fund', type: 'liability' },
    { code: '40000003', name: 'G&A Expenses (General & Administrative)', type: 'expense' },
    { code: '11000002', name: 'NBE- EGP', type: 'asset', parentGroupNameEn: 'Cash & Cash Equivalents' },
  ]);
  const cats = await ExpenseCategory.create([{ name: 'Salaries and wages' }, { name: 'Allowances' }, { name: 'Overtime' }, { name: 'Social insurance' }, { name: 'Travel reimbursements' }]);
  const a = Object.fromEntries(accounts.map(x => [x.code, String(x._id)]));
  const c = Object.fromEntries(cats.map(x => [x.name, String(x._id)]));
  const ga = a['40000003'];
  const gl = {
    sal: { account: ga, category: c['Salaries and wages'] }, allow: { account: ga, category: c.Allowances }, ot: { account: ga, category: c.Overtime },
    site: { account: ga, category: c['Travel reimbursements'] }, reimb: { account: ga, category: c['Travel reimbursements'] }, insEr: { account: ga, category: c['Social insurance'] },
    insPay: { account: a['31000013'] }, taxPay: { account: a['31000016'] }, martyrsPay: { account: a['31000019'] }, net: { account: a['31000015'] },
  };
  return { a, c, gl };
}

async function approvedMonth({ withGl = true } = {}) {
  const s = await seed();
  const md = await User.create({ name: 'Mona MD', email: `mona.${Date.now()}.${Math.random()}@reservia.test`, password: 'x', type: 'online', systemMemberships: [{ system: 'HR', role: 'md', isActive: true }] });
  const ctx = { user: md, role: 'md' };
  const month = hrCore.todayCairo().slice(0, 7);
  await hrService.loadExampleTeam(ctx);
  await M.HrPayrollRun.create({ month, status: 'approved', version: 1, log: [] });
  if (withGl) await hrCore.saveSettings({ gl: s.gl }, month, { ...ctx, role: 'finance' });
  return { ...s, ctx, month };
}

const sumBy = (lines, side) => r2(lines.reduce((t, l) => t + (l[side] || 0), 0));

test('post date: "YYYY-MM-DD" is the accounting date (UTC midnight, same day in Cairo); required; impossible dates refused', () => {
  assert.equal(ACC.parsePostDate('2026-11-30').toISOString(), '2026-11-30T00:00:00.000Z');
  assert.equal(new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(ACC.parsePostDate('2026-11-30')), '2026-11-30', 'no day shift in Cairo');
  assert.equal(ACC.parsePostDate('2026-02-28').toISOString().slice(0, 10), '2026-02-28');
  for (const bad of [undefined, '', '30/11/2026', '2026-02-30', '2026-13-01', 'today']) assert.throws(() => ACC.parsePostDate(bad), /post date|not a valid date/, String(bad));
});

test('Test A - new posting: entry dated with the post date; four liabilities credited; one liability expense per liability line, linked, no extra entry; balanced', async () => {
  const { a, c, ctx, month } = await approvedMonth();
  const payload = await pay.journal(month, ctx);
  const erp = await pay.postToErp(month, { postDate: '2026-11-30' }, ctx);
  assert.equal(erp.ok, true, erp.error);
  assert.equal(erp.postDate, '2026-11-30');

  const entries = await JournalEntry.find({}).lean();
  assert.equal(entries.length, 1, 'ONE journal entry in the whole ledger - the expenses post nothing');
  const je = entries[0];
  assert.equal(je.date.toISOString(), '2026-11-30T00:00:00.000Z', 'the chosen post date, not today');
  assert.equal(je.description, `HR Payroll - ${month}`, 'the payroll month is kept apart from the accounting date');
  assert.equal(sumBy(je.lines, 'debit'), sumBy(je.lines, 'credit'), 'balanced');

  const run = await M.HrPayrollRun.findOne({ month }).lean();
  assert.deepEqual([run.erp.ok, run.erp.reference, run.erp.postDate, String(run.erp.journalEntry)], [true, String(je.entryNumber), '2026-11-30', String(je._id)]);

  // The four liability categories, each on its mapped account, credit side, the payroll amounts.
  const credited = acc => r2(je.lines.filter(l => String(l.account._id || l.account) === acc).reduce((t, l) => t + l.credit - l.debit, 0));
  const lineSum = key => r2(payload.lines.filter(l => l.key === key).reduce((t, l) => t + l.credit - l.debit, 0));
  const rows = (await pay.payRows(month)).rows;
  const tot = f => r2(rows.reduce((t, r) => t + (r[f] || 0), 0));
  assert.equal(credited(a['31000013']), r2(tot('insEmp') + tot('insEr') + tot('insOwner')), 'social insurance payable = employee + employer (+ owner)');
  assert.equal(credited(a['31000016']), tot('tax'), 'income tax payable = tax withheld');
  assert.equal(credited(a['31000019']), tot('martyrsAmt'), 'Martyrs Fund payable = levy withheld');
  assert.equal(credited(a['31000015']), lineSum('net'), 'net salaries payable');
  assert.ok(Math.abs(credited(a['31000015']) - tot('net')) < 0.05, 'net = sum of employee nets (within rounding)');

  // Expenses: one liability expense per liability line, same amounts, linked, dated, unpaid.
  const ex = await Expense.collection.find({}).sort({ payrollKey: 1 }).toArray();
  assert.deepEqual(ex.map(x => x.payrollKey).sort(), ['insPay', 'martyrsPay', 'net', 'taxPay']);
  for (const x of ex) {
    assert.equal(x.expenseType, 'liability');
    assert.equal(String(x.journalEntry), String(je._id));
    assert.equal(x.date.toISOString(), '2026-11-30T00:00:00.000Z');
    assert.equal(x.payrollMonth, month);
    assert.equal(x.amount, credited(String(x.liabilityAccount)), `${x.payrollKey} amount = its credit line`);
    assert.deepEqual([x.totalAmount, x.paidAmount, x.paymentStatus, x.vatAmount], [x.amount, 0, 'unpaid', 0]);
    assert.equal(String(x.expenseAccount), a['40000003']);
  }
  assert.equal(String(ex.find(x => x.payrollKey === 'insPay').category), c['Social insurance']);
  assert.equal(String(ex.find(x => x.payrollKey === 'net').category), c['Salaries and wages']);
  assert.equal(r2(ex.reduce((t, x) => t + x.amount, 0)), sumBy(je.lines.filter(l => l.debit > 0), 'debit') - r2(je.lines.filter(l => l.credit > 0 && ![a['31000013'], a['31000015'], a['31000016'], a['31000019']].includes(String(l.account._id || l.account))).reduce((t, l) => t + l.credit, 0)), 'expenses = debits - non-liability credits');
  assert.deepEqual(run.erp.expenses.map(String).sort(), ex.map(x => String(x._id)).sort());

  // Paying the net salaries expense settles Salaries Payable (Dr 31000015 / Cr cash) - the normal liability flow.
  const net = ex.find(x => x.payrollKey === 'net');
  const wh = await Warehouse.create({ name: 'Head Office', location: 'Cairo', balance: 1e7 });
  const s = await mongoose.startSession();
  await s.withTransaction(() => addExpensePayment(net._id, { amount: net.amount, paymentAccount: a['11000002'], warehouseId: wh._id, date: '2026-12-05' }, ctx.user._id, s));
  await s.endSession();
  const payJe = await JournalEntry.findOne({ accountingAction: 'EXPENSE_PAYMENT_RECORDED' }).lean();
  assert.equal(String(payJe.lines[0].account._id || payJe.lines[0].account), a['31000015']);
  assert.equal(payJe.lines[0].debit, net.amount);
  assert.equal((await Expense.findById(net._id).lean()).paymentStatus, 'paid');
});

test('post date is required: nothing is written without it', async () => {
  const { ctx, month } = await approvedMonth();
  await assert.rejects(() => pay.postToErp(month, {}, ctx), /Choose the post date/);
  await assert.rejects(() => pay.postToErp(month, { postDate: '2026-02-30' }, ctx), /not a valid date/);
  assert.equal(await JournalEntry.countDocuments({}), 0);
  assert.equal(await Expense.countDocuments({}), 0);
  const erp = (await M.HrPayrollRun.findOne({ month }).lean()).erp || {};
  assert.deepEqual([erp.ok, erp.postDate, erp.reference, (erp.expenses || []).length], [undefined, undefined, undefined, 0], 'run not marked posted');
});

test('Test B - one posting per month: a repeat, simultaneous requests, and a post after reopen+close are all refused; no extra record', async () => {
  const { ctx, month } = await approvedMonth();
  // Simultaneous requests: exactly one succeeds.
  const results = await Promise.allSettled([1, 2, 3].map(() => pay.postToErp(month, { postDate: '2026-11-30' }, ctx)));
  const ok = results.filter(r => r.status === 'fulfilled' && r.value.ok);
  assert.equal(ok.length, 1, JSON.stringify(results.map(r => r.status === 'fulfilled' ? r.value : r.reason.message)));
  for (const r of results.filter(x => x !== ok[0])) {
    assert.equal(r.status, 'rejected');
    assert.match(r.reason.message, /Month already posted to ERP/);
    assert.equal(r.reason.statusCode, 409);
  }
  const counts = async () => [await JournalEntry.countDocuments({}), await Expense.countDocuments({})];
  const after1 = await counts();
  assert.equal(after1[0], 1);

  // A direct repeat (as an API retry would) - refused with the entry number and date.
  const je = await JournalEntry.findOne({}).lean();
  await assert.rejects(() => pay.postToErp(month, { postDate: '2026-12-01' }, ctx), new RegExp(`Month already posted to ERP \\(journal entry #${je.entryNumber}, dated 2026-11-30\\)`));

  // Close, reopen, close again (a new payroll version) - still one posting per month.
  await M.HrPayrollRun.updateOne({ month }, { $set: { status: 'closed', version: 2 } });
  await assert.rejects(() => pay.postToErp(month, { postDate: '2026-11-30' }, ctx), /Month already posted to ERP/);
  assert.deepEqual(await counts(), after1, 'no additional records');

  // A run that lost its flag (entry exists) is re-linked and still refused.
  await M.HrPayrollRun.updateOne({ month }, { $unset: { erp: 1 } });
  await assert.rejects(() => pay.postToErp(month, { postDate: '2026-11-30' }, ctx), /Month already posted to ERP/);
  assert.equal((await M.HrPayrollRun.findOne({ month }).lean()).erp.reference, String(je.entryNumber));
  assert.deepEqual(await counts(), after1);
});

test('a failed post (mapping) writes nothing and is recorded; it never overwrites a successful posting', async () => {
  const { a, ctx, month } = await approvedMonth();
  await ChartOfAccount.updateOne({ _id: a['31000016'] }, { isActive: false });
  const failed = await pay.postToErp(month, { postDate: '2026-11-30' }, ctx);
  assert.equal(failed.ok, false);
  assert.match(failed.error, /taxPay/);
  assert.deepEqual([await JournalEntry.countDocuments({}), await Expense.countDocuments({})], [0, 0]);
  await ChartOfAccount.updateOne({ _id: a['31000016'] }, { isActive: true });
  const ok = await pay.postToErp(month, { postDate: '2026-11-30' }, ctx);
  assert.equal(ok.ok, true, ok.error);
  assert.equal((await M.HrPayrollRun.findOne({ month }).lean()).erp.attempts, 2);
});

test('close: "post automatically" posts with the post date chosen at closing; without one the month closes unposted', async () => {
  const { ctx, month } = await approvedMonth();
  await hrCore.saveSettings({ erpAuto: true }, month, ctx);
  const r = await pay.close(month, {}, ctx);
  assert.equal(r.erp.ok, false);
  assert.match(r.erp.error, /no post date was chosen/);
  assert.equal(await JournalEntry.countDocuments({}), 0);
  await M.HrPayrollRun.updateOne({ month }, { $set: { status: 'approved' } });
  const r2x = await pay.close(month, { postDate: '2026-11-30' }, ctx);
  assert.equal(r2x.erp.ok, true, r2x.erp.error);
  assert.equal((await JournalEntry.findOne({}).lean()).date.toISOString(), '2026-11-30T00:00:00.000Z');
});

test('global mapping: saved once, the same for every month (earlier ones included); other settings never reset it; the old month mapping is picked up; migration', async () => {
  const { gl, ctx } = await seed().then(async s => ({ ...s, ctx: { user: await User.create({ name: 'F', email: `f.${Date.now()}@x.test`, password: 'x', type: 'online' }), role: 'finance' } }));
  // Before any global record: the most recently saved month mapping is used (nothing reset).
  await M.HrSettings.create({ effectiveMonth: '2026-12', values: { gl: { ...gl, ot: { account: gl.sal.account, category: null } } }, byName: 'old' });
  await M.HrSettings.create({ effectiveMonth: '2026-11', values: { gl, martyrsFundPct: 0.05 }, byName: 'latest' });
  for (const m of ['2026-10', '2026-11', '2026-12', '2027-01']) assert.deepEqual((await hrCore.settingsFor(m)).values.gl.ot, GL.normalizeGl(gl).ot, `${m} uses the latest saved mapping`);
  // Migration: dry run writes nothing, apply copies the latest, again does nothing.
  const quiet = () => {};
  assert.equal((await migrateGlobal({ dryRun: true, connect: false, log: quiet })).created, false);
  assert.equal(await M.HrErpConfig.countDocuments(), 0);
  assert.equal((await migrateGlobal({ dryRun: false, connect: false, log: quiet })).created, true);
  assert.equal((await migrateGlobal({ dryRun: false, connect: false, log: quiet })).existing, true);
  assert.equal(await M.HrSettings.countDocuments(), 2, 'month settings untouched');
  // Save while looking at December: November and every other month see it.
  await hrCore.saveSettings({ gl: { ot: { account: gl.sal.account, category: gl.ot.category } } }, '2026-12', { ...ctx, role: 'finance' });
  for (const m of ['2025-01', '2026-11', '2026-12', '2030-06']) assert.equal((await hrCore.settingsFor(m)).values.gl.ot.category, gl.ot.category, m);
  // Saving an unrelated month setting keeps the mapping and stores none in the month version.
  await hrCore.saveSettings({ martyrsFundPct: 0.06 }, '2026-12', { ...ctx, role: 'md' });
  const latest = await M.HrSettings.findOne({}).sort({ createdAt: -1 }).lean();
  assert.equal(latest.values.gl, undefined);
  assert.equal((await hrCore.settingsFor('2026-12')).values.gl.ot.category, gl.ot.category);
  assert.equal((await hrCore.settingsFor('2026-12')).values.martyrsFundPct, 0.06);
  // The mapping endpoint is the same whatever month is open.
  const md = { user: ctx.user, role: 'md' };
  const [m11, m12] = await Promise.all([pay.erpMapping('2026-11', md), pay.erpMapping('2026-12', md)]);
  assert.deepEqual(m11.mapping, m12.mapping);
  assert.equal(m11.global, true);
  // PUT /hr/erp/mapping (saveErpMapping) - global as well; an employee may not.
  await pay.saveErpMapping({ gl: { site: { account: gl.sal.account, category: null } } }, md);
  assert.equal((await hrCore.settingsFor('2026-01')).values.gl.site.category, null);
  await assert.rejects(() => pay.saveErpMapping({ gl: {} }, { user: ctx.user, role: 'employee' }));
  assert.ok(await M.HrAudit.exists({ table: 'erp_mapping', action: 'update' }));
});

/** An "old" posting as production has it: entry dated the day it was posted, no expenses, run flagged posted. */
async function oldStylePosting() {
  const s = await approvedMonth();
  const payload = await pay.journal(s.month, s.ctx);
  const mapping = new Map((await GL.describeGl((await hrCore.settingsFor(s.month)).values.gl)).map(d => [d.key, d]));
  const entry = await postAutomaticJournalEntry({
    accountingAction: 'HR_PAYROLL_POST', sourceType: 'HR_PAYROLL', sourceId: ACC.sourceIdOf(s.month), date: new Date('2026-12-02T12:04:18.018Z'), description: `HR Payroll - ${s.month}`,
    lines: payload.lines.map(l => ({ account: new mongoose.Types.ObjectId(mapping.get(l.key).account.id), debit: l.debit, credit: l.credit, ...(mapping.get(l.key).category ? { expenseCategory: new mongoose.Types.ObjectId(mapping.get(l.key).category.id) } : {}) })),
  });
  await M.HrPayrollRun.updateOne({ month: s.month }, { $set: { status: 'closed', erp: { at: new Date(), ok: true, reference: String(entry.entryNumber), error: '', attempts: 6, version: 1 } } });
  return { ...s, entry };
}

test('Test D - repair of an already-posted month: dry run writes nothing; apply keeps the SAME entry (lines untouched), re-dates it, creates the liability expenses; idempotent', async () => {
  const { month, entry } = await oldStylePosting();
  const snapshot = await JournalEntry.collection.findOne({ _id: entry._id });
  const dry = await repair.repairPayrollPosting(month, { postDate: '2026-11-30', dryRun: true });
  assert.equal(dry.journalEntry.number, entry.entryNumber);
  assert.equal(dry.journalEntry.redate, true);
  assert.deepEqual(dry.expensesToCreate.map(x => x.key).sort(), ['insPay', 'martyrsPay', 'net', 'taxPay']);
  assert.equal(await Expense.countDocuments({}), 0, 'dry run wrote nothing');
  assert.equal((await JournalEntry.collection.findOne({ _id: entry._id })).date.toISOString(), '2026-12-02T12:04:18.018Z');

  const res = await repair.repairPayrollPosting(month, { postDate: '2026-11-30', dryRun: false });
  assert.equal(res.verification.ok, true, JSON.stringify(res.verification));
  const after = await JournalEntry.collection.findOne({ _id: entry._id });
  assert.equal(after.entryNumber, snapshot.entryNumber);
  assert.deepEqual(after.lines, snapshot.lines, 'lines and amounts unchanged');
  assert.equal(after.date.toISOString(), '2026-11-30T00:00:00.000Z');
  assert.equal(await JournalEntry.countDocuments({}), 1, 'no second entry');
  const ex = await Expense.collection.find({}).toArray();
  assert.equal(ex.length, 4);
  assert.ok(ex.every(x => String(x.journalEntry) === String(entry._id) && x.date.toISOString() === '2026-11-30T00:00:00.000Z'));
  assert.equal(r2(ex.reduce((t, x) => t + x.amount, 0)), res.verification.liabilitiesTotal);
  const run = await M.HrPayrollRun.findOne({ month }).lean();
  assert.deepEqual([run.erp.postDate, String(run.erp.journalEntry), run.erp.expenses.length, run.erp.reference], ['2026-11-30', String(entry._id), 4, String(entry.entryNumber)]);
  assert.ok(await M.HrAudit.exists({ action: 'erp-repair' }));
  assert.equal(await AuditLog.countDocuments({ action: /payrollRepair/ }), 5, 're-date + 4 expenses audited');

  // Again: nothing changes.
  const again = await repair.repairPayrollPosting(month, { postDate: '2026-11-30', dryRun: false });
  assert.equal(again.expensesToCreate.length, 0);
  assert.equal(again.journalEntry.redate, false);
  assert.equal(await Expense.countDocuments({}), 4);
  assert.equal(await M.HrAudit.countDocuments({ action: 'erp-repair' }), 1);
  // And a new post for the month is refused.
  await assert.rejects(() => pay.postToErp(month, { postDate: '2026-11-30' }, { user: null, role: 'md' }), /Month already posted to ERP/);
});

test('repair refuses (and changes nothing) on an inconsistent month: no posting, two entries, an expense that disagrees', async () => {
  const { month, entry, ctx } = await oldStylePosting();
  await assert.rejects(() => repair.repairPayrollPosting('2019-01', { postDate: '2026-11-30', dryRun: false }), /no payroll run/);
  await Expense.collection.insertOne({ expenseType: 'liability', amount: 1, payrollMonth: month, payrollKey: 'net', journalEntry: entry._id });
  await assert.rejects(() => repair.repairPayrollPosting(month, { postDate: '2026-11-30', dryRun: false }), /already exists with 1/);
  assert.equal((await JournalEntry.collection.findOne({ _id: entry._id })).date.toISOString(), '2026-12-02T12:04:18.018Z', 'not re-dated (one transaction)');
  await Expense.collection.deleteMany({});
  await JournalEntry.collection.insertOne({ ...(await JournalEntry.collection.findOne({ _id: entry._id })), _id: new mongoose.Types.ObjectId(), entryNumber: 999999, sourceId: new mongoose.Types.ObjectId() });
  await assert.rejects(() => repair.repairPayrollPosting(month, { postDate: '2026-11-30', dryRun: true }), /Expected exactly one payroll journal entry .* found 2/);
  assert.equal(await Expense.countDocuments({}), 0);
  void ctx;
});
