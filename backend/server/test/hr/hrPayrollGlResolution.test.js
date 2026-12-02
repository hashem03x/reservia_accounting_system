const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// HR payroll -> ERP account mapping as database references (services/hr/hrGlMapping.js): the
// production failure "required Chart of Accounts account "5100" was not found" (2 Dec 2026) came
// from free-text mappings whose prototype codes were never accounts of the platform's chart. These
// tests seed the production chart's payroll-relevant accounts and Expense Categories verbatim,
// plus the exact production text mapping, and cover migration, validation, the dropdown endpoint
// and posting.
//
// Local database only: refuses any non-localhost URI (backend .env points at production).

const DB_URI = process.env.TEST_DB_URI || 'mongodb://127.0.0.1:27017/reversia_test_hr_gl_mapping?replicaSet=testset';
if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(DB_URI)) throw new Error(`Refusing to run against a non-local database: ${DB_URI}`);

let ChartOfAccount, ExpenseCategory, JournalEntry, User, M, hrCore, hrService, hrPayrollService, GL, acct, migrateHrGlMapping;

before(async () => {
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  ChartOfAccount = require('../../models/accounting/chartOfAccountModel');
  ExpenseCategory = require('../../models/expense/expenseCategoryModel');
  JournalEntry = require('../../models/accounting/journalEntryModel');
  User = require('../../models/userModel');
  process.env.HR_PAY_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  M = require('../../models/hr/hrModels');
  hrCore = require('../../services/hr/hrCore');
  hrService = require('../../services/hr/hrService');
  hrPayrollService = require('../../services/hr/hrPayrollService');
  GL = require('../../services/hr/hrGlMapping');
  acct = require('../../services/accounting/hrPayrollAccountingService');
  ({ migrateHrGlMapping } = require('../../scripts/migrateHrGlMapping'));
  await Promise.all([ChartOfAccount.init(), ExpenseCategory.init(), JournalEntry.init(), User.init()]);
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  const names = (await mongoose.connection.db.listCollections().toArray()).map(c => c.name);
  await Promise.all(names.map(n => mongoose.connection.collection(n).deleteMany({})));
});

/** The exact Nov 2026 production mapping (hrsettings, effectiveMonth 2026-11, latest version). */
const PROD_TEXT_GL = {
  sal: '5100 Salaries and wages', allow: '5110 Allowances', ot: '5120 Overtime', site: '5130 Site and travel allowances',
  reimb: '5140 Travel reimbursements', insEr: '5150 Social insurance, employer', insPay: '2310 Social insurance payable',
  taxPay: '2320 Payroll Taxes payable', net: '2330 Salaries payable', martyrsPay: '2340 Martyrs and Victims fund',
};

/** Production Chart of Accounts rows relevant to payroll and the production Expense Categories (verbatim). */
async function seedProduction() {
  const accounts = await ChartOfAccount.create([
    { code: '31000011', name: 'Income Taxes Payable', type: 'liability' },
    { code: '31000013', name: 'Social Insurance Authority', type: 'liability' },
    { code: '31000015', name: 'Salaries Payable', type: 'liability' },
    { code: '31000016', name: 'Payroll Taxes payable', type: 'liability' },
    { code: '31000019', name: 'Martyrs and Victims fund', type: 'liability' },
    { code: '40000001', name: 'Operating Expenses', type: 'expense' },
    { code: '40000003', name: 'G&A Expenses (General & Administrative)', type: 'expense' },
    { code: '50000002', name: 'Labour Wages', type: 'cogs' },
    { code: '11000002', name: 'NBE- EGP', type: 'asset' },
    { code: '10000009', name: 'PUC – Labour Wages (Long‑term)', type: 'asset', isActive: false },
  ]);
  const categories = await ExpenseCategory.create([
    { name: 'Salaries and wages', nameAr: 'الأجور والمرتبات' }, { name: 'Allowances', nameAr: 'بدلات' },
    { name: 'Overtime', nameAr: 'الوقت الأضافي' }, { name: 'Social insurance', nameAr: 'تأمينات أجتماعية' },
    { name: 'Misc' },
  ]);
  const a = Object.fromEntries(accounts.map(x => [x.code, String(x._id)]));
  const c = Object.fromEntries(categories.map(x => [x.name, String(x._id)]));
  return { a, c };
}

/** A complete ID mapping on the production records: expenses on G&A with their categories, liabilities on their payables. */
function productionGl({ a, c }) {
  const ga = a['40000003'];
  return {
    sal: { account: ga, category: c['Salaries and wages'] }, allow: { account: ga, category: c.Allowances },
    ot: { account: ga, category: c.Overtime }, site: { account: ga, category: c.Allowances },
    reimb: { account: ga, category: c.Misc }, insEr: { account: ga, category: c['Social insurance'] },
    insPay: { account: a['31000013'], category: null }, taxPay: { account: a['31000016'], category: null },
    net: { account: a['31000015'], category: null }, martyrsPay: { account: a['31000019'], category: null },
  };
}

async function mdUser() {
  return User.create({ name: 'Mona MD', email: `mona.${Date.now()}.${Math.random()}@reservia.test`, password: 'x', type: 'online', systemMemberships: [{ system: 'HR', role: 'md', isActive: true }] });
}

async function approvedMonth() {
  const md = await mdUser();
  const ctx = { user: md, role: 'md' };
  const month = hrCore.todayCairo().slice(0, 7);
  await hrService.loadExampleTeam(ctx);
  await M.HrPayrollRun.create({ month, status: 'approved', version: 1, log: [] });
  return { ctx, month };
}

const finance = ctx => ({ ...ctx, role: 'finance' });

/* ---------- migration of the existing text mapping ---------- */

test('migration: the production text mapping converts to references where the real records exist; the rest is kept and reported, nothing created', async () => {
  const { a, c } = await seedProduction();
  const before = [await ChartOfAccount.countDocuments(), await ExpenseCategory.countDocuments()];
  const { gl, report } = await GL.convertLegacyGl(PROD_TEXT_GL);
  const by = Object.fromEntries(report.map(r => [r.key, r]));
  assert.equal(report.length, 10);
  // Liabilities whose text names a real account resolve to it (the prototype code is not in the chart).
  assert.deepEqual([gl.taxPay.account, gl.net.account, gl.martyrsPay.account], [a['31000016'], a['31000015'], a['31000019']]);
  // Expense texts that name real Expense Categories get the category (an account still has to be chosen).
  assert.equal(gl.sal.category, c['Salaries and wages']);
  assert.equal(gl.allow.category, c.Allowances);
  assert.equal(gl.ot.category, c.Overtime);
  for (const k of ['sal', 'allow', 'ot', 'site', 'reimb', 'insEr', 'insPay']) {
    assert.equal(gl[k].account, null, k);
    assert.equal(gl[k].legacy, PROD_TEXT_GL[k], `${k} keeps its text`);
    assert.equal(by[k].resolved, false);
  }
  assert.match(by.sal.notes.join(' '), /no expense\/cogs account with code 5100 or named "Salaries and wages"/);
  assert.deepEqual([await ChartOfAccount.countDocuments(), await ExpenseCategory.countDocuments()], before, 'no account or category is created');
});

test('migration: an existing "5100 Salaries and wages" text resolves by code when account 5100 exists; a wrong-type code is refused', async () => {
  const [sal, pay] = await ChartOfAccount.create([
    { code: '5100', name: 'Salaries and wages', type: 'expense' },
    { code: '2330', name: 'Salaries payable', type: 'liability' },
  ]);
  const { gl, report } = await GL.convertLegacyGl({ sal: '5100 Salaries and wages', net: '2330 Salaries payable', insPay: '5100 Salaries and wages' });
  assert.equal(gl.sal.account, String(sal._id));
  assert.equal(gl.net.account, String(pay._id));
  assert.equal(gl.insPay.account, null, 'an expense account is never accepted for a liability key');
  assert.match(report.find(r => r.key === 'insPay').notes.join(' '), /is a expense account, not liability/);
  assert.equal(GL.parseLegacy('Salaries and wages').code, '', 'a name-only text is never read as the code "Salaries"');
});

test('migration script: dry run writes nothing; apply stores a new settings version with references and is idempotent', async () => {
  const { a } = await seedProduction();
  await M.HrSettings.create({ effectiveMonth: '2026-11', values: { martyrsFundPct: 0.05, gl: PROD_TEXT_GL }, byName: 'Hashem' });
  const quiet = () => {};
  const dry = await migrateHrGlMapping({ dryRun: true, connect: false, log: quiet });
  assert.deepEqual(dry.migrated, ['2026-11']);
  assert.equal(dry.unresolved.length, 7);
  assert.equal(await M.HrSettings.countDocuments(), 1, 'dry run wrote nothing');

  const applied = await migrateHrGlMapping({ dryRun: false, connect: false, log: quiet });
  assert.deepEqual(applied.migrated, ['2026-11']);
  assert.equal(await M.HrSettings.countDocuments(), 2, 'a new version, the old one kept');
  const { values } = await hrCore.settingsFor('2026-11');
  assert.equal(values.martyrsFundPct, 0.05, 'other settings carried over');
  assert.equal(values.gl.net.account, a['31000015']);
  assert.equal(values.gl.sal.legacy, '5100 Salaries and wages', 'unresolved text preserved');
  assert.ok(await M.HrAudit.findOne({ note: 'migrateHrGlMapping' }));

  const again = await migrateHrGlMapping({ dryRun: false, connect: false, log: quiet });
  assert.deepEqual(again.migrated, []);
  assert.equal(await M.HrSettings.countDocuments(), 2, 'second run changes nothing');
});

/* ---------- saving (HR > ERP link) ---------- */

test('saving: references are validated against the live records; text, unknown ids, wrong types, inactive records are refused', async () => {
  const { a, c } = await seedProduction();
  const ctx = finance({ user: await mdUser() });
  const month = '2026-12';
  const save = gl => hrCore.saveSettings({ gl }, month, ctx);
  await assert.rejects(() => save({ sal: '5100 Salaries and wages' }), /select an account from the Chart of Accounts/);
  await assert.rejects(() => save({ sal: { account: new mongoose.Types.ObjectId().toString() } }), /the selected account does not exist/);
  await assert.rejects(() => save({ sal: { account: 'nope' } }), /invalid account id/);
  await assert.rejects(() => save({ sal: { account: a['31000015'] } }), /is a liability account; this mapping needs expense or cogs/);
  await assert.rejects(() => save({ net: { account: a['40000003'] } }), /is a expense account; this mapping needs liability/);
  await assert.rejects(() => save({ sal: { account: a['11000002'] } }), /is a asset account/);
  await assert.rejects(() => save({ sal: { account: a['10000009'] } }), /is inactive/);
  await ExpenseCategory.updateOne({ name: 'Misc' }, { isActive: false });
  await assert.rejects(() => save({ reimb: { account: a['40000003'], category: c.Misc } }), /expense category "Misc" is inactive/);
  await assert.rejects(() => save({ bogus: { account: a['40000003'] } }), /Unknown GL mapping: bogus/);

  // A cogs account is eligible for an expense key; a liability key ignores any category.
  await save({ sal: { account: a['50000002'], category: c['Salaries and wages'] }, net: { account: a['31000015'], category: c.Allowances } });
  const gl = (await hrCore.settingsFor(month)).values.gl;
  assert.deepEqual(gl.sal, { account: a['50000002'], category: c['Salaries and wages'] });
  assert.deepEqual(gl.net, { account: a['31000015'], category: null });
  assert.deepEqual(gl.ot, { account: null, category: null }, 'unpatched keys stay unmapped');

  // A partial patch keeps every other key (persisted, as a page refresh reads it back).
  await save({ ot: { account: a['40000003'], category: c.Overtime } });
  const gl2 = (await hrCore.settingsFor(month)).values.gl;
  assert.deepEqual(gl2.sal, gl.sal);
  assert.deepEqual(gl2.ot, { account: a['40000003'], category: c.Overtime });
  // 2 Dec 2026: the mapping is GLOBAL - one record, never a month Settings version.
  assert.equal(await M.HrSettings.countDocuments({}), 0, 'no month version is written for the mapping');
  assert.equal(await M.HrErpConfig.countDocuments({}), 1, 'one global mapping record');
  assert.deepEqual((await hrCore.settingsFor('2020-01')).values.gl.ot, gl2.ot, 'every month, earlier ones included, reads the same mapping');
});

test('saving keeps an entry that was valid when chosen even if its record is disabled later; describe flags it', async () => {
  const { a, c } = await seedProduction();
  const ctx = finance({ user: await mdUser() });
  await hrCore.saveSettings({ gl: productionGl({ a, c }) }, '2026-12', ctx);
  await ChartOfAccount.updateOne({ code: '31000013' }, { isActive: false });
  await ExpenseCategory.updateOne({ name: 'Overtime' }, { isActive: false });
  // Saving another key still works (the disabled ones are unchanged).
  await hrCore.saveSettings({ gl: { allow: { account: a['40000001'], category: c.Allowances } } }, '2026-12', ctx);
  await ChartOfAccount.deleteOne({ code: '31000016' });
  const d = Object.fromEntries((await GL.describeGl((await hrCore.settingsFor('2026-12')).values.gl)).map(x => [x.key, x]));
  assert.match(d.insPay.accountError, /Account 31000013 Social Insurance Authority is inactive/);
  assert.match(d.ot.categoryError, /Expense category "Overtime" is inactive/);
  assert.match(d.taxPay.accountError, /no longer exists/);
  assert.equal(d.taxPay.account.missing, true);
  assert.equal(d.allow.account.code, '40000001');
  assert.equal(d.sal.accountError, null);
});

/* ---------- the dropdown endpoint ---------- */

test('erpMapping: options come from the live Chart of Accounts and Expense Categories; legacy months open pre-converted; saved selections come back', async () => {
  const { a, c } = await seedProduction();
  const md = await mdUser();
  const ctx = { user: md, role: 'md' };
  await M.HrSettings.create({ effectiveMonth: '2026-11', values: { gl: PROD_TEXT_GL } });

  const r = await hrPayrollService.erpMapping('2026-11', ctx);
  const codes = r.options.accounts.map(x => x.code);
  assert.deepEqual(codes, ['31000011', '31000013', '31000015', '31000016', '31000019', '40000001', '40000003', '50000002'], 'expense/cogs/liability accounts only, sorted by code');
  assert.ok(!codes.includes('11000002'), 'no asset accounts');
  assert.deepEqual(r.options.categories.map(x => x.name), ['Allowances', 'Misc', 'Overtime', 'Salaries and wages', 'Social insurance']);
  assert.equal(r.legacy, true);
  assert.equal(r.conversion.length, 10);
  const m = Object.fromEntries(r.mapping.map(x => [x.key, x]));
  assert.equal(m.net.account.code, '31000015');
  assert.equal(m.sal.category.name, 'Salaries and wages');
  assert.match(m.sal.accountError, /Still the old text mapping "5100 Salaries and wages"/);
  assert.deepEqual(r.groups.map(g => g.id), ['salary', 'allowances', 'travel', 'employer', 'deductions', 'payable']);
  assert.equal(await M.HrSettings.countDocuments(), 1, 'opening the page stores nothing');

  await hrCore.saveSettings({ gl: productionGl({ a, c }) }, '2026-11', finance(ctx));
  const r2 = await hrPayrollService.erpMapping('2026-11', ctx);
  assert.equal(r2.legacy, false);
  assert.ok(r2.mapping.every(x => !x.accountError && !x.categoryError && !x.legacy), 'all 10 mappings resolve');
  assert.equal(r2.mapping.find(x => x.key === 'insEr').category.name, 'Social insurance');

  await assert.rejects(() => hrPayrollService.erpMapping('2026-11', { user: md, role: 'employee' }));
});

/* ---------- posting ---------- */

test('Post to ERP on the production chart: correct accounts and categories, balanced, linked to the month, idempotent on retry', async () => {
  const recs = await seedProduction();
  const { ctx, month } = await approvedMonth();
  const gl = productionGl(recs);
  await hrCore.saveSettings({ gl }, month, finance(ctx));

  const payload = await hrPayrollService.journal(month, ctx);
  assert.ok(payload.lines.every(l => GL.GL_KEYS.includes(l.key)));
  assert.equal(payload.lines.find(l => l.key === 'net').account, '31000015 Salaries Payable', 'journal shows the real account');
  assert.equal(payload.lines.find(l => l.key === 'sal').category, 'Salaries and wages');
  const csv = await hrPayrollService.journalCsv(month, ctx);
  assert.deepEqual(csv[0], ['Company', 'Period', 'Account', 'Expense category', 'Debit', 'Credit', 'Memo']);

  const erp = await hrPayrollService.postToErp(month, { postDate: '2026-11-30' }, ctx);
  assert.equal(erp.ok, true, erp.error);
  const entries = await JournalEntry.find({ sourceType: 'HR_PAYROLL' }).lean();
  assert.equal(entries.length, 1);
  const je = entries[0];
  assert.equal(String(je.entryNumber), erp.reference, 'the month is linked to the generated entry');
  assert.equal((await M.HrPayrollRun.findOne({ month }).lean()).erp.reference, String(je.entryNumber));
  assert.equal(je.status, 'posted');

  // Line by line: the account and Expense Category of the line's own mapping key, the payload's amounts.
  assert.equal(je.lines.length, payload.lines.length);
  payload.lines.forEach((pl, i) => {
    const line = je.lines[i];
    assert.equal(String(line.account._id || line.account), gl[pl.key].account, `${pl.memo} account`);
    assert.equal(line.expenseCategory ? String(line.expenseCategory) : null, gl[pl.key].category, `${pl.memo} category`);
    assert.equal(line.debit, pl.debit, pl.memo);
    assert.equal(line.credit, pl.credit, pl.memo);
  });
  const sideOf = (key, side) => je.lines.filter((l, i) => payload.lines[i].key === key).reduce((s, l) => s + l[side], 0);
  assert.ok(sideOf('sal', 'debit') > 0, 'salaries debited');
  assert.ok(sideOf('insEr', 'debit') > 0, 'employer insurance debited');
  for (const k of ['allow', 'ot', 'site', 'reimb', 'insEr']) assert.equal(sideOf(k, 'credit'), 0, `${k} never credited`);
  for (const k of ['insPay', 'taxPay', 'martyrsPay', 'net']) assert.equal(sideOf(k, 'debit'), 0, `${k} never debited`);
  assert.ok(sideOf('insPay', 'credit') > 0 && sideOf('net', 'credit') > 0 && sideOf('martyrsPay', 'credit') > 0);
  const dr = je.lines.reduce((s, l) => s + l.debit, 0);
  const cr = je.lines.reduce((s, l) => s + l.credit, 0);
  assert.equal(Math.round(dr * 100), Math.round(cr * 100), 'debits equal credits');
  assert.equal(je.totalDebit, je.totalCredit);

  // Retry: refused with the entry number; the engine itself never duplicates.
  await assert.rejects(() => hrPayrollService.postToErp(month, { postDate: '2026-11-30' }, ctx), new RegExp(`Month already posted to ERP \\(journal entry #${je.entryNumber}`));
  const again = await acct.postHrPayrollJournal(month, payload, { gl, postDate: '2026-11-30' });
  assert.equal(String(again.entry._id), String(je._id));
  assert.equal(await JournalEntry.countDocuments({ sourceType: 'HR_PAYROLL' }), 1, 'no duplicate entry');
  // Payroll figures untouched by posting.
  assert.deepEqual((await hrPayrollService.journal(month, ctx)).lines, payload.lines);
});

test('Post to ERP with the unconverted text mapping fails cleanly, naming every key; nothing posted', async () => {
  await seedProduction();
  const { ctx, month } = await approvedMonth();
  await M.HrSettings.create({ effectiveMonth: month, values: { gl: PROD_TEXT_GL } });
  const erp = await hrPayrollService.postToErp(month, { postDate: '2026-11-30' }, ctx);
  assert.equal(erp.ok, false);
  assert.match(erp.error, /Still the old text mapping, select the Chart of Accounts account for: sal "5100 Salaries and wages", allow "5110 Allowances", .*net "2330 Salaries payable"\./);
  assert.match(erp.error, /Nothing was posted/);
  assert.equal(await JournalEntry.countDocuments({}), 0);
});

test('a deleted or disabled mapped record blocks the post by key; fixing the mapping then posts exactly once', async () => {
  const recs = await seedProduction();
  const { ctx, month } = await approvedMonth();
  await hrCore.saveSettings({ gl: productionGl(recs) }, month, finance(ctx));
  await ChartOfAccount.deleteOne({ code: '31000013' });
  await ExpenseCategory.updateOne({ name: 'Overtime' }, { isActive: false });
  const failed = await hrPayrollService.postToErp(month, { postDate: '2026-11-30' }, ctx);
  assert.equal(failed.ok, false);
  assert.match(failed.error, /insPay \(Social insurance payable \(employee and employer\)\): The selected account no longer exists/);
  assert.match(failed.error, /ot \(Overtime\): Expense category "Overtime" is inactive/);
  assert.equal(await JournalEntry.countDocuments({}), 0);

  const [sia] = await ChartOfAccount.create([{ code: '31000099', name: 'Social Insurance Authority (new)', type: 'liability' }]);
  await hrCore.saveSettings({ gl: { insPay: { account: String(sia._id) }, ot: { account: recs.a['40000003'], category: null } } }, month, finance(ctx));
  const ok = await hrPayrollService.postToErp(month, { postDate: '2026-11-30' }, ctx);
  assert.equal(ok.ok, true, ok.error);
  assert.equal((await M.HrPayrollRun.findOne({ month }).lean()).erp.attempts, 2);
  assert.equal(await JournalEntry.countDocuments({ sourceType: 'HR_PAYROLL' }), 1);
});

test('an unmapped key blocks only when the month has a line for it', async () => {
  const recs = await seedProduction();
  const { ctx, month } = await approvedMonth();
  const gl = productionGl(recs);
  const payload = await hrPayrollService.journal(month, ctx);
  const usedKeys = new Set(payload.lines.map(l => l.key));
  const unusedKey = GL.GL_KEYS.find(k => !usedKeys.has(k));
  const usedKey = 'sal';
  await hrCore.saveSettings({ gl: { ...gl, [usedKey]: { account: null, category: null }, ...(unusedKey ? { [unusedKey]: { account: null, category: null } } : {}) } }, month, finance(ctx));
  const erp = await hrPayrollService.postToErp(month, { postDate: '2026-11-30' }, ctx);
  assert.equal(erp.ok, false);
  assert.match(erp.error, /sal \(Salaries and wages\): No account selected\./);
  if (unusedKey) assert.doesNotMatch(erp.error, new RegExp(`\\b${unusedKey} \\(`), 'a key with no line this month is not required');
});

test('a rejected (unbalanced) post leaves no entry; the balanced retry posts once and repeats return it', async () => {
  const recs = await seedProduction();
  const gl = productionGl(recs);
  const unbalanced = { lines: [
    { key: 'sal', debit: 100, credit: 0, memo: 'Basic salaries' },
    { key: 'net', debit: 0, credit: 99, memo: 'Net salaries payable' },
  ] };
  await assert.rejects(() => acct.postHrPayrollJournal('2026-11', unbalanced, { gl, postDate: '2026-11-30' }), /not balanced/);
  assert.equal(await JournalEntry.countDocuments({}), 0);
  assert.equal(await mongoose.connection.db.collection('expenses').countDocuments({}), 0, 'no expense either (one transaction)');
  const balanced = { lines: [unbalanced.lines[0], { ...unbalanced.lines[1], credit: 100 }] };
  const je = await acct.postHrPayrollJournal('2026-11', balanced, { gl, postDate: '2026-11-30' });
  const again = await acct.postHrPayrollJournal('2026-11', balanced, { gl, postDate: '2026-11-30' });
  assert.equal(String(again.entry._id), String(je.entry._id));
  assert.equal(await JournalEntry.countDocuments({}), 1);
  assert.equal(await mongoose.connection.db.collection('expenses').countDocuments({}), 1, 'its one liability expense, not duplicated');
});
