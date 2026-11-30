const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// Withholding Tax (30 Nov 2026): tax configuration (multiple WHT rates, liability account, permissions),
// vendor WHT defaults, and Fixed Asset acquisitions with WHT - cost unchanged, VAT unchanged, WHT a
// liability, vendor owed cost + VAT - WHT, payments limited to that (no double deduction), and the
// acquisition reversal reversing the WHT liability. Local MongoDB only (replica set for transactions).

const DB_URI = process.env.TEST_DB_URI || 'mongodb://127.0.0.1:27017/reversia_test_withholding_tax?replicaSet=testset';
const { AutomaticJournalAccountCodes: C } = require('../../utils/accountingConstants');

let FixedAsset, ChartOfAccount, JournalEntry, Vendor, Warehouse, Payment, Tax, AuditLog;
let createFixedAsset, recordFixedAssetPayment, reverseJournalEntry, getTrialBalance, taxService;
let transactionsSupported = true;
let vendor, warehouse, accounts;
let keySeq = 0;

before(async () => {
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  Warehouse = require('../../models/inventory/warehouseModel');
  Payment = require('../../models/vendor/paymentModel');
  require('../../models/sales/salesOrderModel');
  require('../../models/equity/shareholderModel');
  require('../../models/project/projectModel');
  require('../../models/userModel');
  FixedAsset = require('../../models/fixedAssets');
  ChartOfAccount = require('../../models/accounting/chartOfAccountModel');
  JournalEntry = require('../../models/accounting/journalEntryModel');
  Vendor = require('../../models/vendor/vendor');
  Tax = require('../../models/accounting/taxModel');
  AuditLog = require('../../models/system/auditLogModel');
  ({ createFixedAsset } = require('../../services/fixedAssets/fixedAssetService'));
  ({ recordFixedAssetPayment } = require('../../services/fixedAssets/fixedAssetPaymentService'));
  ({ reverseJournalEntry } = require('../../controller/accounting/journalEntryController'));
  ({ getTrialBalance } = require('../../services/accounting/generalLedgerService'));
  taxService = require('../../services/accounting/taxService');
  await Promise.all([FixedAsset.init(), ChartOfAccount.init(), JournalEntry.init(), Vendor.init(), Tax.init()]);
  const probe = await mongoose.startSession();
  try {
    await probe.withTransaction(async () => {
      await mongoose.connection.collection('__txn_probe').insertOne({ ok: 1 }, { session: probe });
    });
  } catch {
    transactionsSupported = false;
  } finally {
    probe.endSession();
  }
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

const CHART = {
  vehicles: { code: '12000001', name: 'Vehicles', type: 'asset', parentGroupNameEn: 'Property, Plant & Equipment' },
  accDep: { code: '12000099', name: 'Accumulated Depreciation – Fixed Assets', type: 'asset', parentGroupNameEn: 'Property, Plant & Equipment' },
  depExpense: { code: '62000001', name: 'Depreciation & Amortization', type: 'expense', parentGroupNameEn: 'Operating Expenses' },
  cash: { code: '11000001', name: 'Bank Misr', type: 'asset', parentGroupNameEn: 'Cash & Cash Equivalents' },
  suppliers: { code: C.suppliers, name: 'Suppliers', type: 'liability' },
  inputVat: { code: C.inputVat, name: 'Input VAT', type: 'asset' },
  whtPayable: { code: C.withholdingTaxPayable, name: 'Withholding Taxes Payable', type: 'liability' },
  whtOther: { code: '31000099', name: 'WHT Payable - Professional Services', type: 'liability' },
};

const admin = { _id: new mongoose.Types.ObjectId(), name: 'Finance Admin', email: 'fin@reservia.test', role: 'admin', systemMemberships: [] };
const md = { _id: new mongoose.Types.ObjectId(), name: 'Ahmed MD', email: 'md@reservia.test', role: 'operator', systemMemberships: [{ system: 'COMMERCIAL', role: 'md', isActive: true }] };
const clerk = { _id: new mongoose.Types.ObjectId(), name: 'Clerk', email: 'clerk@reservia.test', role: 'operator', systemMemberships: [{ system: 'ERP', role: 'operator', isActive: true }] };

beforeEach(async () => {
  await Promise.all([FixedAsset, ChartOfAccount, JournalEntry, Vendor, Warehouse, Payment, Tax].map(M => M.deleteMany({})));
  accounts = {};
  for (const [key, data] of Object.entries(CHART)) accounts[key] = await ChartOfAccount.create(data);
  vendor = await Vendor.create({ name: 'Auto Dealer', contact: { phone: `010${Date.now()}`.slice(0, 11) } });
  warehouse = await Warehouse.create({ name: 'Head Office', location: 'Cairo', balance: 500000 });
});

async function inTx(work) {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } finally {
    session.endSession();
  }
}
const VEHICLE = (overrides = {}) => ({
  name: 'Delivery Truck', vendor: vendor._id, assetAccountId: accounts.vehicles._id, accumulatedAccountId: accounts.accDep._id, depreciationAccountId: accounts.depExpense._id,
  acquisitionDate: new Date('2026-01-15'), price: 100000, usefulLifeMonths: 50, vatPercentage: 14, ...overrides,
});
const create = data => inTx(session => createFixedAsset(data, null, session));
const pay = (asset, amount) => inTx(session => recordFixedAssetPayment(asset._id, { amount, paymentAccount: accounts.cash._id, warehouseId: warehouse._id, date: '2026-02-01', requestKey: `key-${++keySeq}-${Date.now()}` }, null, session));
const vendorBalance = async () => (await Vendor.findById(vendor._id).lean()).balance;
async function tb(account) {
  const row = (await getTrialBalance()).find(r => String(r.account._id) === String(account._id));
  return row ? Math.round((row.debit - row.credit) * 100) / 100 : 0;
}
async function reverse(entryId) {
  let status;
  let error = null;
  await reverseJournalEntry({ params: { id: String(entryId) }, body: { reversalDate: new Date('2026-03-01') }, user: { _id: admin._id } }, { status: s => ((status = s), { json: () => null }) }, err => (error = err));
  if (error) throw error;
  return status;
}

// ------------------------------------------------------------------ tax configuration

test('Taxes: the earlier 1/3/5% rates are the starting configuration; several WHT rates can be added; only an accounting admin / the MD manage them; changes audited', async () => {
  const list = await taxService.listTaxes({ type: 'WHT' });
  assert.deepEqual(list.map(t => t.code), ['WHT-1', 'WHT-3', 'WHT-5']);
  assert.ok(list.every(t => t.liabilityAccountCode === C.withholdingTaxPayable));
  await assert.rejects(() => taxService.createTax({ type: 'WHT', name: 'x', code: 'WHT-2', ratePct: 2 }, clerk), /accounting administrator or the MD/);
  const t = await taxService.createTax({ type: 'WHT', name: 'Professional services 10%', code: 'wht-10', ratePct: 10, appliesTo: ['purchase', 'fixed_asset'], liabilityAccountCode: '31000099' }, admin);
  assert.equal(t.code, 'WHT-10');
  await taxService.createTax({ type: 'WHT', name: 'Supplies 0.5%', code: 'WHT-0.5', ratePct: 0.5 }, md);
  await assert.rejects(() => taxService.createTax({ type: 'WHT', name: 'dup', code: 'WHT-10', ratePct: 10 }, admin), /already exists/);
  await assert.rejects(() => taxService.createTax({ type: 'WHT', name: 'bad', code: 'WHT-X', ratePct: 140 }, admin), /between 0 and 100/);
  await assert.rejects(() => taxService.createTax({ type: 'WHT', name: 'bad acct', code: 'WHT-Y', ratePct: 1, liabilityAccountCode: '99999999' }, admin), /not in the Chart of Accounts/);
  const upd = await taxService.updateTax(t._id, { active: false, code: 'HACK' }, admin);
  assert.equal(upd.active, false);
  assert.equal(upd.code, 'WHT-10', 'the code is never changed');
  const audit = await AuditLog.find({ entity: 'Tax' }).sort({ at: 1 }).lean();
  assert.deepEqual(audit.map(a => a.action), ['tax.create', 'tax.create', 'tax.update']);
  assert.equal(audit[2].before.active, true);
  assert.equal(audit[2].after.active, false);
  assert.equal(audit[0].userLogin, 'fin@reservia.test');
});

test('resolveWht: a configured rate by code or percentage, the vendor default when none is chosen, nothing for a vendor not subject to WHT; inactive / unknown rates refused', async () => {
  await taxService.ensureDefaults();
  assert.equal((await taxService.resolveWht({ code: 'WHT-3' })).ratePct, 3);
  assert.equal((await taxService.resolveWht({ percentage: 5 })).code, 'WHT-5');
  assert.equal((await taxService.resolveWht({ percentage: 0 })).ratePct, 0);
  await assert.rejects(() => taxService.resolveWht({ percentage: 2 }), /not a configured, active withholding tax rate/);
  await Tax.updateOne({ code: 'WHT-1' }, { $set: { active: false } });
  await assert.rejects(() => taxService.resolveWht({ code: 'WHT-1' }), /not an active WHT rate/);
  const subject = { whtApplicable: true, whtTaxCode: 'WHT-3' };
  assert.deepEqual(await taxService.resolveWht({ vendor: subject }), { code: 'WHT-3', ratePct: 3, accountCode: C.withholdingTaxPayable, source: 'vendor' });
  assert.equal((await taxService.resolveWht({ vendor: { whtApplicable: false, whtTaxCode: 'WHT-3' } })).ratePct, 0, 'never applied to a vendor not subject to it');
  assert.equal((await taxService.resolveWht({ vendor: subject, percentage: 0 })).ratePct, 0, 'an explicit 0 overrides the default');
});

// ------------------------------------------------------------------ fixed assets

test('Fixed asset 100,000 + VAT 14,000 with WHT 3,000: asset cost 100,000, Input VAT 14,000, vendor owed 111,000, WHT Payable 3,000, balanced; no expense inflation', async t => {
  if (!transactionsSupported) return t.skip('needs a replica set (transactions)');
  const asset = await create(VEHICLE({ withholdingTaxCode: 'WHT-3' }));
  const a = await FixedAsset.findById(asset._id).lean();
  assert.equal(a.price, 100000, 'acquisition cost unchanged by WHT');
  assert.equal(a.bookValue, 100000);
  assert.equal(a.vatAmount, 14000);
  assert.equal(a.withholdingTaxAmount, 3000);
  assert.equal(a.grossAmount, 114000);
  assert.equal(a.totalAmount, 111000, 'net payable to the vendor');
  assert.equal(await vendorBalance(), 111000);
  const je = await JournalEntry.findById(a.acquisitionJournalEntry).lean();
  const sum = side => je.lines.reduce((s, l) => s + (l[side] || 0), 0);
  assert.equal(sum('debit'), sum('credit'), 'the entry balances');
  assert.equal(await tb(accounts.vehicles), 100000);
  assert.equal(await tb(accounts.inputVat), 14000);
  assert.equal(await tb(accounts.suppliers), -111000);
  assert.equal(await tb(accounts.whtPayable), -3000);
  assert.equal(await tb(accounts.depExpense), 0, 'no expense posted');
});

test('Fixed asset: the vendor default WHT applies when none is chosen; a vendor not subject to WHT gets none; a rate with its own liability account posts there; overrides audited', async t => {
  if (!transactionsSupported) return t.skip('needs a replica set (transactions)');
  await taxService.ensureDefaults();
  await Vendor.updateOne({ _id: vendor._id }, { $set: { whtApplicable: true, whtTaxCode: 'WHT-5' } });
  const a1 = await create(VEHICLE());
  assert.equal((await FixedAsset.findById(a1._id).lean()).withholdingTaxAmount, 5000);
  const a2 = await create(VEHICLE({ name: 'Van', withholdingTaxPercentage: 0 }));
  assert.equal((await FixedAsset.findById(a2._id).lean()).withholdingTaxAmount, 0);
  assert.ok(await AuditLog.findOne({ entity: 'FixedAsset', entityId: String(a2._id), action: 'tax.wht.override' }).lean(), 'override audited');
  await Vendor.updateOne({ _id: vendor._id }, { $set: { whtApplicable: false } });
  const a3 = await create(VEHICLE({ name: 'Car' }));
  assert.equal((await FixedAsset.findById(a3._id).lean()).withholdingTaxAmount, 0);
  await taxService.createTax({ type: 'WHT', name: 'Services 10%', code: 'WHT-10', ratePct: 10, liabilityAccountCode: '31000099' }, admin);
  await create(VEHICLE({ name: 'Crane', withholdingTaxCode: 'WHT-10' }));
  assert.equal(await tb(accounts.whtOther), -10000, 'posted to the rate\'s own liability account');
  assert.ok(await AuditLog.findOne({ entity: 'FixedAsset', action: 'fixedAsset.acquisition', 'after.withholdingTaxAmount': 10000 }).lean());
});

test('Fixed asset payments: outstanding is the net payable, partial payments work, WHT is never deducted twice, the liability stays until settled', async t => {
  if (!transactionsSupported) return t.skip('needs a replica set (transactions)');
  const asset = await create(VEHICLE({ withholdingTaxCode: 'WHT-3' }));
  await pay(asset, 50000);
  await assert.rejects(() => pay(asset, 61000.01), /exceeds the outstanding amount \(61000\)/);
  await pay(asset, 61000);
  await assert.rejects(() => pay(asset, 1), /fully paid/);
  assert.equal(await vendorBalance(), 0);
  assert.equal(await tb(accounts.suppliers), 0);
  assert.equal(await tb(accounts.whtPayable), -3000, 'WHT stays owed to the Tax Authority');
  assert.equal(await tb(accounts.cash), -111000, 'cash paid = net payable');
});

test('Fixed asset reversal: the acquisition reversal reverses the WHT liability too; no orphan balance, no duplicate entry', async t => {
  if (!transactionsSupported) return t.skip('needs a replica set (transactions)');
  const asset = await create(VEHICLE({ withholdingTaxCode: 'WHT-3' }));
  assert.equal(await reverse(asset.acquisitionJournalEntry), 201);
  assert.equal(await tb(accounts.whtPayable), 0);
  assert.equal(await tb(accounts.suppliers), 0);
  assert.equal(await tb(accounts.vehicles), 0);
  assert.equal(await tb(accounts.inputVat), 0);
  assert.equal(await vendorBalance(), 0);
  assert.equal((await FixedAsset.findById(asset._id).lean()).status, 'reversed');
  await assert.rejects(() => reverse(asset.acquisitionJournalEntry), /already|reversed/i);
  assert.equal(await tb(accounts.whtPayable), 0, 'still zero after a duplicate attempt');
});

// ------------------------------------------------------------------ Expenses (1 Dec 2026)

test('Expense WHT: a vendor expense deducts WHT from what the vendor is owed - expense and VAT unchanged, WHT a liability, payments settle the net', async t => {
  if (!transactionsSupported) return t.skip('needs a replica set (transactions)');
  const Expense = require('../../models/expense/expenseModel');
  const { createExpense, addExpensePayment } = require('../../services/expenses/expenseService');
  const rent = await ChartOfAccount.create({ code: '61000001', name: 'Consulting Fees', type: 'expense', parentGroupNameEn: 'Operating Expenses' });
  await taxService.ensureDefaults();
  // a rate seeded before expenses had WHT ('purchase' only) is usable for an expense
  await Tax.updateOne({ code: 'WHT-3' }, { $set: { appliesTo: ['purchase'] } });

  const exp = await inTx(session => createExpense({ vendor: vendor._id, expenseAccount: rent._id, amount: 10000, vatPercentage: 14, date: '2026-02-10', reference: 'INV-77', withholdingTaxCode: 'WHT-3' }, admin._id, session));
  const saved = await Expense.findById(exp._id).lean();
  assert.equal(saved.amount, 10000);
  assert.equal(saved.vatAmount, 1400);
  assert.equal(saved.grossAmount, 11400);
  assert.equal(saved.withholdingTaxCode, 'WHT-3');
  assert.equal(saved.withholdingTaxAmount, 300, '3% of the amount before VAT');
  assert.equal(saved.totalAmount, 11100, 'the vendor is owed amount + VAT - WHT');
  assert.equal(await vendorBalance(), 11100);
  assert.equal(await tb(rent), 10000, 'the expense is never increased (or reduced) by WHT');
  assert.equal(await tb(accounts.inputVat), 1400);
  assert.equal(await tb(accounts.whtPayable), -300, 'WHT is a liability');
  assert.equal(await tb(accounts.suppliers), -11100);

  // paying more than the net is refused; the net settles it in full (no double deduction)
  await assert.rejects(() => inTx(session => addExpensePayment(exp._id, { amount: 11400, paymentAccount: accounts.cash._id, warehouseId: warehouse._id, date: '2026-02-20' }, admin._id, session)), /exceeds the remaining amount/);
  await inTx(session => addExpensePayment(exp._id, { amount: 11100, paymentAccount: accounts.cash._id, warehouseId: warehouse._id, date: '2026-02-20' }, admin._id, session));
  assert.equal((await Expense.findById(exp._id).lean()).paymentStatus, 'paid');
  assert.equal(await tb(accounts.suppliers), 0);
  assert.equal(await tb(accounts.whtPayable), -300, 'the WHT stays owed to the Tax Authority');
  assert.ok(await AuditLog.exists({ entity: 'Expense', action: 'expense.withholdingTax' }));
  assert.ok(await AuditLog.exists({ entity: 'Expense', action: 'tax.wht.override' }), 'a rate other than the vendor default is audited');
});

test('Expense WHT: the vendor default applies when none is chosen; 0% clears it; salary / liability expenses refuse WHT; inactive rates refused', async t => {
  if (!transactionsSupported) return t.skip('needs a replica set (transactions)');
  const Expense = require('../../models/expense/expenseModel');
  const { createExpense } = require('../../services/expenses/expenseService');
  const fees = await ChartOfAccount.create({ code: '61000002', name: 'Maintenance', type: 'expense', parentGroupNameEn: 'Operating Expenses' });
  await taxService.ensureDefaults();
  await Vendor.updateOne({ _id: vendor._id }, { $set: { whtApplicable: true, whtTaxCode: 'WHT-1' } });

  const byDefault = await inTx(session => createExpense({ vendor: vendor._id, expenseAccount: fees._id, amount: 5000, vatPercentage: 0, date: '2026-02-10' }, admin._id, session));
  const d = await Expense.findById(byDefault._id).lean();
  assert.equal(d.withholdingTaxCode, 'WHT-1');
  assert.equal(d.withholdingTaxAmount, 50);
  assert.equal(d.totalAmount, 4950);

  const cleared = await inTx(session => createExpense({ vendor: vendor._id, expenseAccount: fees._id, amount: 5000, vatPercentage: 0, date: '2026-02-11', withholdingTaxPercentage: 0 }, admin._id, session));
  const c = await Expense.findById(cleared._id).lean();
  assert.equal(c.withholdingTaxAmount, 0);
  assert.equal(c.totalAmount, 5000);

  await Tax.updateOne({ code: 'WHT-5' }, { $set: { active: false } });
  await assert.rejects(() => inTx(session => createExpense({ vendor: vendor._id, expenseAccount: fees._id, amount: 100, vatPercentage: 0, withholdingTaxCode: 'WHT-5' }, admin._id, session)), /not an active WHT rate/);
  const accrued = await ChartOfAccount.create({ code: '32000001', name: 'Accrued Expenses', type: 'liability' });
  await assert.rejects(() => inTx(session => createExpense({ expenseType: 'liability', liabilityAccount: accrued._id, expenseAccount: fees._id, amount: 100, vatPercentage: 0, withholdingTaxCode: 'WHT-1' }, admin._id, session)), /vendor expenses only/);
});
