const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// Expenses by Category: charges included, salary / liability still not; category (one, several,
// "none") and connected expense account filters in the query, so every figure follows them.

const DB_URI = process.env.TEST_DB_URI || 'mongodb://127.0.0.1:27017/reversia_test_expense_category_filters';
const { AutomaticJournalAccountCodes: C } = require('../../utils/accountingConstants');

let run, options, getReport, createExpense;
let A, travel, office, vendor, otherVendor;
const userId = new mongoose.Types.ObjectId();
const RANGE = { from: '2026-04-01', to: '2026-04-30' };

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

before(async () => {
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  require('../../models/inventory/warehouseModel');
  const Payment = require('../../models/vendor/paymentModel');
  const Expense = require('../../models/expense/expenseModel');
  const ChartOfAccount = require('../../models/accounting/chartOfAccountModel');
  const JournalEntry = require('../../models/accounting/journalEntryModel');
  const Vendor = require('../../models/vendor/vendor');
  require('../../models/userModel');
  require('../../models/project/projectModel');
  ({ createExpense } = require('../../services/expenses/expenseService'));
  const { createCategory } = require('../../services/expenses/expenseCategoryService');
  ({ categoryAccountOptions: options } = require('../../services/reports/expenseCategoryReports'));
  ({ getReport } = require('../../controller/reports/accountingReportsController'));
  const { REPORTS_BY_KEY } = require('../../services/reports/reportRegistry');
  run = query => REPORTS_BY_KEY.get('expenses-by-category').run({ ...RANGE, ...query });
  await Promise.all([Expense, Payment, ChartOfAccount, JournalEntry, Vendor].map(M => M.init()));

  const make = (code, name, type, extra = {}) => ChartOfAccount.create({ code, name, type, ...extra });
  A = {
    rent: await make('61000001', 'Office Rent', 'expense'),
    fuel: await make('61000002', 'Fuel', 'expense'),
    fees: await make('61000003', 'Bank Fees', 'expense'),
    pay: await make('61000004', 'Salaries Expense', 'expense'),
    cash: await make('11000001', 'Bank Misr', 'asset', { parentGroupNameEn: 'Cash & Cash Equivalents' }),
    suppliers: await make(C.suppliers, 'Suppliers', 'liability'),
    inputVat: await make(C.inputVat, 'Input VAT', 'asset'),
    salariesPayable: await make('SAL-PAY-1', 'Salaries Payable', 'liability'),
    accrued: await make('LIAB-1', 'Accrued Expenses', 'liability'),
  };
  vendor = await Vendor.create({ name: 'Landlord', contact: { phone: '01000000001' } });
  otherVendor = await Vendor.create({ name: 'Station', contact: { phone: '01000000002' } });
  travel = await createCategory({ name: 'Travel', nameAr: 'سفر' }, userId);
  office = await createCategory({ name: 'Office' }, userId);

  const add = input => inTx(s => createExpense(input, userId, s));
  await add({ vendor: vendor._id, expenseAccount: A.rent._id, amount: 1000, vatPercentage: 14, date: '2026-04-01', category: office._id });
  await add({ vendor: otherVendor._id, expenseAccount: A.fuel._id, amount: 200, date: '2026-04-02', category: travel._id });
  await add({ expenseType: 'charges', expenseAccount: A.fees._id, cashAccount: A.cash._id, amount: 50, date: '2026-04-03', category: office._id });
  await add({ vendor: vendor._id, expenseAccount: A.rent._id, amount: 300, date: '2026-04-04' }); // no category
  await add({ vendor: vendor._id, expenseAccount: A.fuel._id, amount: 70, date: '2026-05-05', category: travel._id }); // outside April
  await add({ expenseType: 'salary', expenseAccount: A.pay._id, amount: 5000, date: '2026-04-05', category: office._id });
  await add({ expenseType: 'liability', liabilityAccount: A.accrued._id, expenseAccount: A.pay._id, amount: 900, date: '2026-04-06', category: office._id });
  // A file from before the account was retired: the account still has history, so it stays selectable.
  await ChartOfAccount.updateOne({ _id: A.fuel._id }, { $set: { isActive: false } });
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

const value = (report, key) => report.summary.find(s => s.key === key).value;
const amounts = report => report.sections[1].rows.map(r => r.amount);
const assertConsistent = (report, expected) => {
  assert.deepEqual(amounts(report), expected);
  const total = expected.reduce((s, n) => s + n, 0);
  assert.equal(value(report, 'amount'), total);
  assert.equal(value(report, 'count'), expected.length);
  assert.equal(report.sections[0].totals.amount, total);
  assert.ok(Math.abs(report.sections[0].rows.reduce((s, r) => s + (r.share || 0), 0) - (expected.length ? 100 : 0)) < 0.1);
  assert.ok(report.checks.every(c => c.ok), JSON.stringify(report.checks));
};

test('no filter: vendor expenses as before plus charges; salary and liability stay out', async () => {
  const report = await run({});
  assertConsistent(report, [1000, 200, 50, 300]);
  assert.deepEqual([value(report, 'vat'), value(report, 'total'), value(report, 'paid'), value(report, 'outstanding')], [140, 1690, 50, 1640]);
  assert.ok(report.notes[0].en.includes('Salary and liability expenses are not included'));
  assert.ok(report.notes[0].ar.includes('الرواتب'));
});

test('one category, several (comma separated or repeated keys) and "none"', async () => {
  assertConsistent(await run({ category: String(travel._id) }), [200]);
  assertConsistent(await run({ category: `${travel._id},${office._id}` }), [1000, 200, 50]);
  assertConsistent(await run({ category: [String(travel._id), 'none'] }), [200, 300]);
  assertConsistent(await run({ category: 'none' }), [300]);
});

test('connected expense account, alone and combined with category, dates and supplier', async () => {
  assertConsistent(await run({ account: String(A.rent._id) }), [1000, 300]);
  assertConsistent(await run({ account: `${A.rent._id},${A.fees._id}` }), [1000, 50, 300]);
  assertConsistent(await run({ account: String(A.rent._id), category: String(office._id) }), [1000]);
  assertConsistent(await run({ account: String(A.fuel._id), category: String(office._id) }), []);
  assertConsistent(await run({ account: String(A.fuel._id), to: '2026-05-31' }), [200, 70]);
  assertConsistent(await run({ category: `${office._id},${travel._id}`, vendor: String(vendor._id) }), [1000]);
  // Charges have no supplier.
  assertConsistent(await run({ account: String(A.fees._id), vendor: String(vendor._id) }), []);
});

test('pagination and totals follow the filters', async () => {
  const res = await new Promise((resolve, reject) => {
    const response = { status() { return this; }, json: resolve };
    getReport({ params: { key: 'expenses-by-category' }, query: { ...RANGE, category: String(office._id), pageSize: '1', page: '2' } }, response, reject);
  });
  const section = res.data.sections[1];
  assert.deepEqual(section.pagination, { page: 2, pageSize: 1, totalRows: 2, totalPages: 2 });
  assert.deepEqual(section.rows.map(r => r.amount), [50]);
  assert.equal(section.totals.amount, 1050);
});

test('account options are the accounts the report uses, narrowed by category, inactive ones included', async () => {
  const codes = async query => (await options(query)).map(a => a.code);
  assert.deepEqual(await codes({}), ['61000001', '61000002', '61000003']); // never the salary / liability account
  assert.deepEqual(await codes({ category: String(office._id) }), ['61000001', '61000003']);
  assert.deepEqual(await codes({ category: 'none' }), ['61000001']);
  const [fuel] = await options({ category: String(travel._id) });
  assert.deepEqual([fuel.code, fuel.isActive], ['61000002', false]);
});

test('invalid ids are refused with 400', async () => {
  for (const query of [{ category: 'abc' }, { category: `${office._id},abc` }, { account: 'abc' }]) {
    await assert.rejects(() => run(query), err => err.statusCode === 400, JSON.stringify(query));
  }
  await assert.rejects(() => options({ category: 'abc' }), err => err.statusCode === 400);
});
