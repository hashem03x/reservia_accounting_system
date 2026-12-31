const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// The account of a payroll adjustment (31 Dec 2026): chosen per adjustment, else the HR > ERP link mapping
// (G&A on the production chart). Local database only.
const DB_URI = process.env.TEST_DB_URI || 'mongodb://127.0.0.1:27017/reversia_test_hr_adj_account?replicaSet=testset';
if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(DB_URI)) throw new Error('Refusing to run against a non-local database.');

let ChartOfAccount, ExpenseCategory, JournalEntry, Expense, User, M, core, svc, pay;

before(async () => {
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  process.env.HR_PAY_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  ChartOfAccount = require('../../models/accounting/chartOfAccountModel');
  ExpenseCategory = require('../../models/expense/expenseCategoryModel');
  JournalEntry = require('../../models/accounting/journalEntryModel');
  Expense = require('../../models/expense/expenseModel');
  User = require('../../models/userModel');
  M = require('../../models/hr/hrModels');
  core = require('../../services/hr/hrCore');
  svc = require('../../services/hr/hrService');
  pay = require('../../services/hr/hrPayrollService');
  await Promise.all([ChartOfAccount.init(), ExpenseCategory.init(), JournalEntry.init(), Expense.init(), User.init()]);
});
after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});
beforeEach(async () => {
  const names = (await mongoose.connection.db.listCollections().toArray()).map(c => c.name);
  await Promise.all(names.map(n => mongoose.connection.collection(n).deleteMany({})));
});

const r2 = n => Math.round((n + Number.EPSILON) * 100) / 100;

/** The production chart: every payroll expense line on G&A, an open month with the example team. */
async function openMonth() {
  const accounts = await ChartOfAccount.create([
    { code: '31000013', name: 'Social Insurance Authority', type: 'liability' }, { code: '31000015', name: 'Salaries Payable', type: 'liability' },
    { code: '31000016', name: 'Payroll Taxes payable', type: 'liability' }, { code: '31000019', name: 'Martyrs and Victims fund', type: 'liability' },
    { code: '40000001', name: 'Operating Expenses', type: 'expense' }, { code: '40000003', name: 'G&A Expenses (General & Administrative)', type: 'expense' },
    { code: '40000009', name: 'Old Expenses', type: 'expense', isActive: false }, { code: '50000002', name: 'Labour Wages', type: 'cogs' }, { code: '11000002', name: 'NBE- EGP', type: 'asset' },
  ]);
  const a = Object.fromEntries(accounts.map(x => [x.code, String(x._id)]));
  const [sal, allow] = await ExpenseCategory.create([{ name: 'Salaries and wages' }, { name: 'Allowances' }]);
  const md = await User.create({ name: 'Mona MD', email: `mona.${Date.now()}.${Math.random()}@reservia.test`, password: 'x', type: 'online', systemMemberships: [{ system: 'HR', role: 'md', isActive: true }] });
  const ctx = { user: md, role: 'md' };
  const month = core.todayCairo().slice(0, 7);
  await svc.loadExampleTeam(ctx);
  await M.HrAdjustment.deleteMany({});
  const ga = { account: a['40000003'] };
  await core.saveSettings({ gl: {
    sal: { ...ga, category: String(sal._id) }, allow: { ...ga, category: String(allow._id) }, ot: ga, site: ga, reimb: ga, insEr: ga,
    insPay: { account: a['31000013'] }, taxPay: { account: a['31000016'] }, martyrsPay: { account: a['31000019'] }, net: { account: a['31000015'] },
  } }, month, { ...ctx, role: 'finance' });
  const [e1, e2] = (await pay.payRows(month)).rows.map(r => r.id);
  const adjust = (body, empId = e1, who = ctx) => svc.addAdjustment(empId, month, { label: 'Test', type: 'ded', amount: 100, ...body }, who);
  const post = async () => {
    await M.HrPayrollRun.updateOne({ month }, { $set: { status: 'approved', version: 1 } }, { upsert: true });
    return pay.postToErp(month, { postDate: '2026-12-31' }, ctx);
  };
  return { a, ctx, month, e1, e2, adjust, post, allowCategory: String(allow._id), salCategory: String(sal._id) };
}
const entryLines = async () => {
  const all = await JournalEntry.find({}).lean();
  assert.equal(all.length, 1);
  const { lines } = all[0];
  assert.equal(r2(lines.reduce((t, l) => t + l.debit, 0)), r2(lines.reduce((t, l) => t + l.credit, 0)), 'balanced');
  return lines.map(l => ({ account: String(l.account._id || l.account), debit: l.debit, credit: l.credit, category: l.expenseCategory && String(l.expenseCategory._id || l.expenseCategory) }));
};
const on = (lines, account) => lines.filter(l => l.account === account);
const bodyOf = j => j.lines.map(({ key, debit, credit, memo, account }) => ({ key, debit, credit, memo, account }));

test('no account chosen: G&A as before, nothing new stored on the adjustment, the payroll row or the journal', async () => {
  const { a, adjust, post, month, ctx } = await openMonth();
  await adjust({ amount: 250 });
  await adjust({ type: 'add', amount: 400, account: '' });
  const docs = await M.HrAdjustment.find({}).lean();
  assert.ok(docs.every(d => d.account === undefined), 'nothing stored: the mapping decides');
  const j = await pay.journal(month, ctx);
  assert.ok(j.lines.every(l => !l.accountId));
  assert.ok(!(await pay.payRows(month)).rows.some(r => 'adjAccounts' in r));
  assert.equal((await post()).ok, true);
  const lines = await entryLines();
  assert.ok(on(lines, a['40000003']).some(l => l.credit === 250));
  assert.equal(on(lines, a['50000002']).length + on(lines, a['40000001']).length, 0);
});

test('each adjustment keeps its own account; pay, tax, net and the liabilities do not move', async () => {
  const { a, adjust, post, month, ctx, e1, e2, allowCategory, salCategory } = await openMonth();
  const specs = [[{ amount: 250.25 }, e1], [{ amount: 100 }, e1], [{ amount: 70 }, e2], [{ type: 'add', amount: 400.1, taxable: true }, e1], [{ type: 'add', amount: 60, taxable: false }, e2]];
  const docs = [];
  for (const [body, who] of specs) docs.push(await adjust(body, who));
  const plainRows = (await pay.payRows(month)).rows;
  const plain = await pay.journal(month, ctx);

  const chosen = [a['50000002'], a['40000001'], a['50000002'], a['40000001'], null];
  for (const [i, account] of chosen.entries()) await svc.updateAdjustment(String(docs[i]._id), { account }, ctx);
  const { rows } = await pay.payRows(month);
  assert.deepEqual(rows.map(({ adjAccounts, ...r }) => r), plainRows, 'payroll figures are the same');
  const j = await pay.journal(month, ctx);
  const total = (lines, key) => r2(lines.filter(l => l.key === key).reduce((t, l) => t + l.debit - l.credit, 0));
  for (const key of ['sal', 'allow', 'ot', 'site', 'reimb', 'insEr', 'insPay', 'taxPay', 'martyrsPay', 'net']) assert.equal(total(j.lines, key), total(plain.lines, key), key);
  assert.equal(j.lines.find(l => l.accountId === a['50000002']).account, '50000002 Labour Wages');

  const erp = await post();
  assert.equal(erp.ok, true, erp.error);
  const lines = await entryLines();
  assert.deepEqual(on(lines, a['50000002']), [{ account: a['50000002'], debit: 0, credit: 320.25, category: salCategory }], 'deductions credit the chosen account');
  assert.deepEqual(on(lines, a['40000001']).sort((x, y) => x.credit - y.credit), [
    { account: a['40000001'], debit: 400.1, credit: 0, category: allowCategory }, { account: a['40000001'], debit: 0, credit: 100, category: salCategory },
  ], 'an addition debits it');
  const owed = await Expense.collection.find({ payrollMonth: month }).toArray();
  for (const x of owed) assert.equal(x.amount, r2(-total(plain.lines, x.payrollKey)), x.payrollKey);
});

test('edit: the account stays unless it is changed; it can go back to the default; audited; a closed month is refused', async () => {
  const { a, adjust, ctx, month } = await openMonth();
  const doc = await adjust({ account: a['50000002'] });
  const id = String(doc._id);
  const read = () => M.HrAdjustment.findById(id).lean();
  await svc.updateAdjustment(id, { amount: 175, label: 'Advance' }, ctx);
  let now = await read();
  assert.deepEqual([now.amount, now.label, now.type, String(now.account), String(now.employee), now.month], [175, 'Advance', 'ded', a['50000002'], String(doc.employee), month]);
  assert.equal((await pay.state(month, ctx)).adjustments[0].account, a['50000002']);
  // An account disabled after it was chosen does not block other edits.
  await ChartOfAccount.updateOne({ _id: a['50000002'] }, { $set: { isActive: false } });
  await svc.updateAdjustment(id, { amount: 180, account: a['50000002'] }, ctx);
  await svc.updateAdjustment(id, { account: null }, ctx);
  now = await read();
  assert.deepEqual([now.amount, now.account], [180, undefined]);
  assert.equal(await M.HrAudit.countDocuments({ table: 'adjustments', rowId: id, action: 'update' }), 3);
  await M.HrPayrollRun.updateOne({ month }, { $set: { status: 'closed' } }, { upsert: true });
  await assert.rejects(svc.updateAdjustment(id, { amount: 1 }, ctx), /closed/);
});

test('an account that is missing, inactive or a mapped payable is refused, and so is a role without the right', async () => {
  const { a, adjust, ctx } = await openMonth();
  const bad = [['not-an-id', /does not exist/], [String(new mongoose.Types.ObjectId()), /does not exist/], [{ $ne: null }, /does not exist/], [a['40000009'], /inactive/], [a['31000015'], /liability/]];
  for (const [account, message] of bad) await assert.rejects(adjust({ account }), e => e.statusCode === 400 && message.test(e.message), String(account));
  const doc = await adjust({});
  await assert.rejects(svc.updateAdjustment(String(doc._id), { account: a['31000015'] }, ctx), /liability/);
  await assert.rejects(adjust({ account: a['50000002'], amount: 10.005 }), /two decimals/);
  for (const role of ['finance', 'manager', 'employee']) {
    await assert.rejects(adjust({ account: a['50000002'] }, undefined, { ...ctx, role }), e => e.statusCode === 403);
    await assert.rejects(svc.updateAdjustment(String(doc._id), { amount: 5 }, { ...ctx, role }), e => e.statusCode === 403);
  }
  assert.equal(await M.HrAdjustment.countDocuments({}), 1);
});

test('a chosen account disabled before posting stops the posting - never replaced by G&A', async () => {
  const { a, adjust, post } = await openMonth();
  await adjust({ account: a['50000002'] });
  await ChartOfAccount.updateOne({ _id: a['50000002'] }, { $set: { isActive: false } });
  const failed = await post();
  assert.equal(failed.ok, false);
  assert.match(failed.error, /50000002 Labour Wages.*inactive.*Nothing was posted/);
  assert.equal(await JournalEntry.countDocuments({}), 0);
  assert.equal(await Expense.countDocuments({}), 0);
  await ChartOfAccount.updateOne({ _id: a['50000002'] }, { $set: { isActive: true } });
  assert.equal((await post()).ok, true);
});

test('history: a closed month without accounts gives the same journal and keeps its frozen rows; a new close keeps the chosen account', async () => {
  const { a, adjust, month, ctx } = await openMonth();
  const doc = await adjust({ amount: 90 });
  const run = await M.HrPayrollRun.findOneAndUpdate({ month }, { $set: { status: 'approved' } }, { upsert: true, new: true });
  await pay.close(month, {}, ctx);
  const closed = await M.HrPayrollRun.findById(run._id).lean();
  const before = bodyOf(await pay.journal(month, ctx));
  // An account stored on the record later does not reach a closed month: its rows are frozen.
  await M.HrAdjustment.updateOne({ _id: doc._id }, { $set: { account: a['50000002'] } });
  assert.deepEqual(bodyOf(await pay.journal(month, ctx)), before);
  assert.equal((await M.HrPayrollRun.findById(run._id).lean()).rowsBox, closed.rowsBox);

  await pay.reopen(month, { note: 'choose account' }, ctx);
  await M.HrPayrollRun.updateOne({ month }, { $set: { status: 'approved' } });
  await pay.close(month, {}, ctx);
  await M.HrAdjustment.deleteMany({});
  const j = await pay.journal(month, ctx);
  assert.deepEqual(j.lines.filter(l => l.accountId).map(l => [l.accountId, l.credit]), [[a['50000002'], 90]]);
});

/** One account of each type that was refused before, the liability one not used by the mapping. */
async function otherAccounts() {
  const made = await ChartOfAccount.create([
    { code: '11000050', name: 'Employee Advances', type: 'asset' }, { code: '31000050', name: 'Employee Loans Held', type: 'liability' },
    { code: '20000050', name: 'Retained Earnings', type: 'equity' }, { code: '60000050', name: 'Other Income', type: 'revenue' },
  ]);
  return made.map(x => String(x._id));
}
const nothingPosted = async () => {
  assert.equal(await JournalEntry.countDocuments({}), 0);
  assert.equal(await Expense.countDocuments({}), 0);
};

test('asset, liability, equity and revenue accounts: saved, reread, posted on that account without a category; posting twice adds nothing', async () => {
  const { a, adjust, post, month, ctx, e1, e2, allowCategory, salCategory } = await openMonth();
  const [asset, liability, equity, revenue] = await otherAccounts();
  const specs = [
    [{ amount: 11.11 }, e1, asset], [{ type: 'add', amount: 22.22 }, e1, liability], [{ amount: 33.33 }, e2, equity], [{ type: 'add', amount: 44.44 }, e2, revenue],
    [{ amount: 55 }, e1, a['50000002']], [{ type: 'add', amount: 66 }, e1, a['40000001']],
  ];
  const docs = [];
  for (const [body, who] of specs) docs.push(await adjust(body, who));
  const plainRows = (await pay.payRows(month)).rows;
  const plain = await pay.journal(month, ctx);
  await M.HrAdjustment.deleteMany({});
  for (const [body, who, account] of specs) {
    const doc = await adjust({ ...body, account }, who);
    assert.equal(String((await M.HrAdjustment.findById(doc._id).lean()).account), account);
  }
  assert.deepEqual((await pay.payRows(month)).rows.map(({ adjAccounts, ...r }) => r), plainRows, 'payroll figures are the same');
  const j = await pay.journal(month, ctx);
  for (const id of [asset, liability, equity, revenue]) assert.equal(j.lines.find(l => l.accountId === id).category, '');
  assert.equal(j.lines.find(l => l.accountId === a['50000002']).category, 'Salaries and wages');

  const erp = await post();
  assert.equal(erp.ok, true, erp.error);
  const lines = await entryLines();
  const one = (account, debit, credit, category) => assert.deepEqual(on(lines, account), [{ account, debit, credit, category }]);
  one(asset, 0, 11.11, undefined);
  one(liability, 22.22, 0, undefined);
  one(equity, 0, 33.33, undefined);
  one(revenue, 44.44, 0, undefined);
  one(a['50000002'], 0, 55, salCategory);
  one(a['40000001'], 66, 0, allowCategory);
  const owed = await Expense.collection.find({ payrollMonth: month }).toArray();
  for (const x of owed) assert.equal(x.amount, r2(-plain.lines.filter(l => l.key === x.payrollKey).reduce((t, l) => t + l.debit - l.credit, 0)), x.payrollKey);
  assert.ok(owed.length);

  await assert.rejects(post(), e => e.statusCode === 409);
  assert.equal(await JournalEntry.countDocuments({}), 1);
  assert.equal(await Expense.countDocuments({}), owed.length);
});

test('a parent by parentAccount is refused at save and at posting; a group label is not a parent', async () => {
  const { a, adjust, post } = await openMonth();
  const [asset, liability] = await otherAccounts();
  await ChartOfAccount.create({ code: '11000051', name: 'Advance of Mona', type: 'asset', parentAccount: asset, isActive: false });
  await assert.rejects(adjust({ account: asset }), e => e.statusCode === 400 && /11000050 Employee Advances is a parent account/.test(e.message));
  await ChartOfAccount.create({ code: '11000052', name: 'Grouped', type: 'asset', parentGroupNameEn: 'Employee Loans Held' });
  await adjust({ account: liability });
  await adjust({ account: a['50000002'] });
  await ChartOfAccount.create({ code: '50000003', name: 'Site Labour', type: 'cogs', parentAccount: a['50000002'] });
  const failed = await post();
  assert.equal(failed.ok, false);
  assert.match(failed.error, /50000002 Labour Wages is a parent account.*Nothing was posted/);
  assert.doesNotMatch(failed.error, /Employee Loans Held/);
  await nothingPosted();
});

test('the mapped payroll liabilities are refused at save, and at posting when mapped afterwards', async () => {
  const { a, adjust, post, month, ctx } = await openMonth();
  for (const code of ['31000013', '31000016', '31000019', '31000015']) {
    await assert.rejects(adjust({ account: a[code] }), e => e.statusCode === 400 && e.message.includes(code) && /liability account on HR > ERP link/.test(e.message), code);
  }
  const [, liability] = await otherAccounts();
  await adjust({ account: liability });
  await core.saveSettings({ gl: { taxPay: { account: liability } } }, month, { ...ctx, role: 'finance' });
  const failed = await post();
  assert.equal(failed.ok, false);
  assert.match(failed.error, /31000050 Employee Loans Held is the "Income tax payable".*Nothing was posted/);
  await nothingPosted();
});

test('customer and vendor control accounts are refused', async () => {
  const { adjust } = await openMonth();
  const codes = require('../../utils/accountingConstants').AutomaticJournalAccountCodes;
  for (const [key, type, party] of [['accountsReceivableProjects', 'asset', 'customer'], ['customerAdvancesPayable', 'liability', 'customer'], ['suppliers', 'liability', 'vendor'], ['advanceToSuppliers', 'asset', 'vendor']]) {
    const acc = await ChartOfAccount.create({ code: codes[key], name: key, type });
    await assert.rejects(adjust({ account: String(acc._id) }), e => e.statusCode === 400 && e.message.includes(codes[key]) && e.message.includes(`${party} control account`), key);
  }
  assert.equal(await M.HrAdjustment.countDocuments({}), 0);
});

test('options: every account in code order with its reason; the mapping options are unchanged', async () => {
  const { a, ctx, month } = await openMonth();
  await otherAccounts();
  const { options } = await pay.erpMapping(month, ctx);
  const list = options.adjustmentAccounts;
  const codes = list.map(x => x.code);
  assert.deepEqual(codes, [...codes].sort());
  assert.equal(list.length, await ChartOfAccount.countDocuments({}));
  assert.deepEqual(Object.keys(list[0]).sort(), ['code', 'error', 'id', 'isActive', 'name', 'nameAr', 'type']);
  const error = code => list.find(x => x.code === code).error;
  for (const code of ['11000002', '11000050', '31000050', '20000050', '60000050', '40000003', '50000002']) assert.equal(error(code), null, code);
  assert.match(error('40000009'), /inactive/);
  assert.match(error('31000015'), /Net salaries payable/);
  assert.equal(list.find(x => x.id === a['40000009']).isActive, false);
  assert.ok(options.accounts.every(x => ['expense', 'cogs', 'liability'].includes(x.type) && !('error' in x)));
});

test('an inactive expense category blocks the posting only when a line will carry it', async () => {
  const { a, month, allowCategory } = await openMonth();
  const [asset] = await otherAccounts();
  const ACC = require('../../services/accounting/hrPayrollAccountingService');
  const { gl } = await require('../../services/hr/hrGlMapping').getGlobalGl();
  await ExpenseCategory.updateOne({ _id: allowCategory }, { $set: { isActive: false } });
  const send = accountId => ACC.postHrPayrollJournal(month, { lines: [{ key: 'allow', accountId, debit: 500, credit: 0 }, { key: 'net', debit: 0, credit: 500 }] }, { gl, postDate: '2026-12-31' });
  await assert.rejects(send(a['40000001']), /Allowances.*inactive.*Nothing was posted/);
  await nothingPosted();
  await send(asset);
  assert.deepEqual(on(await entryLines(), asset), [{ account: asset, debit: 500, credit: 0, category: undefined }]);
});
