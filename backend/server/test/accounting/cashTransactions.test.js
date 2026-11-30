const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// Cash module (30 Nov 2026): the list shows every posted cash / bank movement from the ledger - a
// manual Journal Entry, any expense (not only vendor expenses), payments - with the account it moved
// through as the payment method. Local MongoDB only.

const DB_URI = process.env.TEST_DB_URI || 'mongodb://127.0.0.1:27017/reversia_test_cash_transactions?replicaSet=testset';
const { AutomaticJournalAccountCodes: C } = require('../../utils/accountingConstants');

let ChartOfAccount, JournalEntry, Vendor, Warehouse, Payment, FixedAsset;
let listCashTransactions, postAutomaticJournalEntry, createFixedAsset, recordFixedAssetPayment;
let accounts, vendor, warehouse;
let transactionsSupported = true;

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
  ({ listCashTransactions } = require('../../services/cash/cashTransactionService'));
  ({ postAutomaticJournalEntry } = require('../../services/accounting/accountingEventService'));
  ({ createFixedAsset } = require('../../services/fixedAssets/fixedAssetService'));
  ({ recordFixedAssetPayment } = require('../../services/fixedAssets/fixedAssetPaymentService'));
  await Promise.all([ChartOfAccount.init(), JournalEntry.init(), Vendor.init(), FixedAsset.init()]);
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
  bank: { code: '11000001', name: 'Bank Misr', type: 'asset', parentGroupNameEn: 'Cash & Cash Equivalents' },
  safe: { code: '11000002', name: 'Head Office Cash', type: 'asset', state: 'cash' },
  rent: { code: '61000001', name: 'Office Rent', type: 'expense', parentGroupNameEn: 'Operating Expenses' },
  salaries: { code: '61000002', name: 'Salaries', type: 'expense', parentGroupNameEn: 'Operating Expenses' },
  vehicles: { code: '12000001', name: 'Vehicles', type: 'asset', parentGroupNameEn: 'Property, Plant & Equipment' },
  accDep: { code: '12000099', name: 'Accumulated Depreciation – Fixed Assets', type: 'asset', parentGroupNameEn: 'Property, Plant & Equipment' },
  depExpense: { code: '62000001', name: 'Depreciation & Amortization', type: 'expense', parentGroupNameEn: 'Operating Expenses' },
  suppliers: { code: C.suppliers, name: 'Suppliers', type: 'liability' },
  inputVat: { code: C.inputVat, name: 'Input VAT', type: 'asset' },
};

beforeEach(async () => {
  await Promise.all([ChartOfAccount, JournalEntry, Vendor, Warehouse, Payment, FixedAsset].map(M => M.deleteMany({})));
  accounts = {};
  for (const [k, d] of Object.entries(CHART)) accounts[k] = await ChartOfAccount.create(d);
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

test('Cash: a manual journal entry, a non-vendor expense paid from cash and a vendor payment all appear, each with the account it moved through', async t => {
  if (!transactionsSupported) return t.skip('needs a replica set (transactions)');
  // a "manual" journal entry (no source document): rent paid from the bank
  await inTx(session => postAutomaticJournalEntry({ date: new Date('2026-11-10'), description: 'November office rent', lines: [{ account: accounts.rent._id, debit: 25000, credit: 0 }, { account: accounts.bank._id, debit: 0, credit: 25000 }], session }));
  // a salary (non-vendor) expense paid from the head-office cash
  await inTx(session => postAutomaticJournalEntry({ accountingAction: 'EXPENSE_PAYMENT_RECORDED', sourceType: 'EXPENSE', sourceId: new mongoose.Types.ObjectId(), date: new Date('2026-11-12'), description: 'Salary - driver', lines: [{ account: accounts.salaries._id, debit: 8000, credit: 0 }, { account: accounts.safe._id, debit: 0, credit: 8000 }], session }));
  // a vendor payment (Payment document) from the bank
  const asset = await inTx(session => createFixedAsset({ name: 'Truck', vendor: vendor._id, assetAccountId: accounts.vehicles._id, accumulatedAccountId: accounts.accDep._id, depreciationAccountId: accounts.depExpense._id, acquisitionDate: new Date('2026-11-01'), price: 100000, usefulLifeMonths: 50, vatPercentage: 0 }, null, session));
  await inTx(session => recordFixedAssetPayment(asset._id, { amount: 40000, paymentAccount: accounts.bank._id, warehouseId: warehouse._id, date: '2026-11-15', requestKey: `k-${Date.now()}` }, null, session));
  // a draft journal entry never counts as cash moved
  await JournalEntry.collection.insertOne({ status: 'draft', date: new Date('2026-11-16'), description: 'draft', lines: [{ account: accounts.bank._id, debit: 0, credit: 999 }, { account: accounts.rent._id, debit: 999, credit: 0 }] });

  const res = await listCashTransactions({ limit: 50 });
  assert.equal(res.total, 3);
  const [pay, salary, rent] = res.rows;
  assert.equal(pay.amount, 40000);
  assert.equal(pay.direction, 'out');
  assert.equal(pay.paymentAccount.name, 'Bank Misr', 'payment method shown');
  assert.equal(pay.category, 'Fixed asset payment');
  assert.equal(pay.warehouse, 'Head Office');
  assert.equal(salary.paymentAccount.name, 'Head Office Cash');
  assert.equal(salary.source, 'Expense');
  assert.equal(salary.amount, 8000);
  assert.equal(rent.source, 'Journal entry');
  assert.equal(rent.description, 'November office rent');
  assert.equal(rent.paymentAccount.code, '11000001');
  assert.deepEqual(res.totals, { inflow: 0, outflow: 73000, net: -73000 });
  // filters
  assert.equal((await listCashTransactions({ account: String(accounts.safe._id) })).total, 1);
  assert.equal((await listCashTransactions({ from: '2026-11-11', to: '2026-11-12' })).total, 1);
  assert.equal((await listCashTransactions({ direction: 'in' })).total, 0);
});
