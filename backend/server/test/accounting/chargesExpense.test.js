const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { validationResult } = require('express-validator');

// Charges expenses: money already paid from a Cash & Cash Equivalent account. Exactly one entry
// (Dr expense / Cr cash), born paid with nothing owed - no liability line, Payment or second entry.

const DB_URI = process.env.TEST_DB_URI || 'mongodb://127.0.0.1:27017/reversia_test_charges';
const { AutomaticJournalAccountCodes: C } = require('../../utils/accountingConstants');

let Expense, ChartOfAccount, JournalEntry, Vendor, Warehouse, Payment;
let createExpense, addExpensePayment, updateExpense, createExpenseValidator, reverseJournalEntry, getExpenses, getExpenseById;
let closePeriod, R, missingRequired, MODULES;
let vendor, warehouse;
let A;
const userId = new mongoose.Types.ObjectId();

before(async () => {
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  Warehouse = require('../../models/inventory/warehouseModel');
  Payment = require('../../models/vendor/paymentModel');
  Expense = require('../../models/expense/expenseModel');
  ChartOfAccount = require('../../models/accounting/chartOfAccountModel');
  JournalEntry = require('../../models/accounting/journalEntryModel');
  Vendor = require('../../models/vendor/vendor');
  require('../../models/userModel');
  require('../../models/project/projectModel');
  ({ createExpense, addExpensePayment, updateExpense } = require('../../services/expenses/expenseService'));
  ({ createExpenseValidator } = require('../../utils/validators/expenseValidator'));
  ({ reverseJournalEntry } = require('../../controller/accounting/journalEntryController'));
  ({ getExpenses, getExpenseById } = require('../../controller/expenseController'));
  ({ closePeriod } = require('../../services/accounting/accountingPeriodService'));
  ({ missingRequired, MODULES } = require('../../services/workflow/workflowModules'));
  const { REPORTS_BY_KEY } = require('../../services/reports/reportRegistry');
  R = key => REPORTS_BY_KEY.get(key).run;
  const AccountingPeriod = require('../../models/accounting/accountingPeriodModel');
  await Promise.all([Expense, Payment, ChartOfAccount, JournalEntry, Vendor, AccountingPeriod].map(M => M.init()));
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  await Promise.all([Expense, ChartOfAccount, JournalEntry, Vendor, Warehouse, Payment].map(M => M.deleteMany({})));
  await mongoose.connection.collection('accountingperiods').deleteMany({});
  const make = (code, name, type, extra = {}) => ChartOfAccount.create({ code, name, type, ...extra });
  const cashGroup = { parentGroupNameEn: 'Cash & Cash Equivalents' };
  A = {
    rent: await make('61000001', 'Office Rent', 'expense'),
    cash: await make('11000001', 'Bank Misr', 'asset', cashGroup),
    petty: await make('11000002', 'Petty Cash', 'asset', { state: 'cash' }),
    oldBank: await make('11000003', 'Closed Bank', 'asset', { ...cashGroup, isActive: false }),
    inventory: await make(C.materialsInventory, 'Materials Inventory', 'asset'),
    suppliers: await make(C.suppliers, 'Suppliers', 'liability'),
    inputVat: await make(C.inputVat, 'Input VAT', 'asset'),
    salariesPayable: await make('SAL-PAY-1', 'Salaries Payable', 'liability'),
    accrued: await make('LIAB-1', 'Accrued Expenses', 'liability'),
  };
  vendor = await Vendor.create({ name: 'Landlord', contact: { phone: '01000000001' } });
  warehouse = await Warehouse.create({ name: 'Head Office', location: 'Cairo', balance: 50000 });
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

function callHandler(handler, req) {
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(body) {
        resolve({ status: this.statusCode, body });
      },
    };
    Promise.resolve(handler({ headers: {}, query: {}, body: {}, params: {}, user: { _id: userId }, ...req }, res, err => (err ? reject(err) : resolve({ status: res.statusCode })))).catch(reject);
  });
}

async function validate(body) {
  const req = { body: JSON.parse(JSON.stringify(body)), params: {}, query: {} };
  for (const chain of createExpenseValidator) if (typeof chain.run === 'function') await chain.run(req);
  return validationResult(req).array().map(e => e.msg);
}

const charges = (extra = {}) => ({ expenseType: 'charges', expenseAccount: String(A.rent._id), cashAccount: String(A.cash._id), amount: 750.5, date: '2026-03-10', reference: 'CH-1', ...extra });
const create = (extra = {}) => inTx(s => createExpense(charges(extra), userId, s));
const codeOf = id => Object.values(A).find(a => String(a._id) === String(id?._id || id))?.code;
const linesOf = entry => entry.lines.map(l => [codeOf(l.account), l.debit, l.credit]);
const stored = id => Expense.findById(id);
const nothingWritten = async () => assert.deepEqual([await Expense.countDocuments(), await JournalEntry.countDocuments(), await Payment.countDocuments()], [0, 0, 0]);

test('a charges expense is born paid with one balanced two-line entry: Dr expense / Cr cash, and nothing else', async () => {
  const expense = await stored((await create())._id);
  assert.deepEqual(
    [expense.expenseType, expense.paymentStatus, expense.amount, expense.totalAmount, expense.paidAmount, expense.remainingAmount],
    ['charges', 'paid', 750.5, 750.5, 750.5, 0]
  );
  assert.equal(expense.cashAccount.code, '11000001');
  assert.equal(expense.vendor, undefined);
  assert.equal(expense.liabilityAccount, null);
  assert.equal(expense.payments.length, 0);

  const entries = await JournalEntry.find();
  assert.equal(entries.length, 1);
  const [entry] = entries;
  assert.equal(String(entry._id), String(expense.journalEntry));
  assert.deepEqual([entry.accountingAction, entry.sourceType, entry.status, entry.module], ['EXPENSE_RECORDED', 'EXPENSE', 'posted', 'Expense']);
  assert.deepEqual(linesOf(entry), [['61000001', 750.5, 0], ['11000001', 0, 750.5]]);
  assert.ok(entry.lines.every(l => l.partyNumber == null && !l.partyType));
  assert.equal(await Payment.countDocuments(), 0);
  assert.equal((await Warehouse.findById(warehouse._id)).balance, 50000);
  assert.equal((await Vendor.findById(vendor._id)).balance, 0);
});

test('a cash account classified by state (not by group) is accepted too', async () => {
  const expense = await create({ cashAccount: String(A.petty._id) });
  assert.deepEqual(linesOf(await JournalEntry.findById((await stored(expense._id)).journalEntry)), [['61000001', 750.5, 0], ['11000002', 0, 750.5]]);
});

test('invalid cash accounts are refused by the validator and the service, and nothing is written', async () => {
  const bad = { liability: A.accrued._id, expense: A.rent._id, nonCashAsset: A.inventory._id, inactive: A.oldBank._id, missing: undefined, unknown: new mongoose.Types.ObjectId() };
  for (const [label, id] of Object.entries(bad)) {
    const body = charges({ cashAccount: id && String(id) });
    assert.ok((await validate(body)).some(m => /Cash|cash/.test(m)), `validator: ${label}`);
    await assert.rejects(() => inTx(s => createExpense(body, userId, s)), /Cash or Cash Equivalent/, `service: ${label}`);
  }
  assert.deepEqual(await validate(charges()), []);
  await nothingWritten();
});

test('VAT, withholding tax, a liability account, a vendor or a payment on charges are refused', async () => {
  const cases = [
    [{ vatPercentage: 14 }, /VAT/],
    [{ withholdingTaxPercentage: 3 }, /Withholding/],
    [{ withholdingTaxCode: 'WHT3' }, /Withholding/],
    [{ liabilityAccount: String(A.accrued._id) }, /liability account/],
    [{ vendor: String(vendor._id) }, /no vendor/],
    [{ payment: { paymentAccount: String(A.cash._id), warehouseId: String(warehouse._id) } }, /separate payment/],
  ];
  for (const [extra, message] of cases) {
    assert.ok((await validate(charges(extra))).some(m => message.test(m)), JSON.stringify(extra));
    await assert.rejects(() => inTx(s => createExpense(charges(extra), userId, s)), message);
  }
  assert.deepEqual(await validate(charges({ vatPercentage: 0, withholdingTaxPercentage: 0 })), []);
  await nothingWritten();
});

test('a later payment is refused and editing changes only free text, never posting again', async () => {
  const { _id } = await create();
  await assert.rejects(() => inTx(s => addExpensePayment(_id, { amount: 1, paymentAccount: A.cash._id, warehouseId: warehouse._id }, userId, s)), /takes no payment/);
  await inTx(s => updateExpense(_id, { notes: 'edited', reference: 'CH-2', amount: 9999, cashAccount: A.petty._id }, s));
  const expense = await stored(_id);
  assert.deepEqual([expense.notes, expense.reference, expense.amount, expense.cashAccount.code, expense.paymentStatus, expense.remainingAmount], ['edited', 'CH-2', 750.5, '11000001', 'paid', 0]);
  assert.equal(await JournalEntry.countDocuments(), 1);
  assert.equal(await Payment.countDocuments(), 0);
});

test('the general ledger and trial balance show the charge', async () => {
  await create();
  const range = { from: '2026-03-01', to: '2026-03-31' };
  const trial = await R('trial-balance')(range);
  const rows = Object.fromEntries(trial.sections[0].rows.map(r => [r.code, [r.periodDebit, r.periodCredit]]));
  assert.deepEqual(rows, { '11000001': [0, 750.5], 61000001: [750.5, 0] });
  assert.ok(trial.checks.every(c => c.ok));
  const ledger = await R('general-ledger')(range);
  const detail = ledger.sections.flatMap(s => s.rows).filter(r => r.entryNumber != null);
  assert.deepEqual(detail.map(r => [r.debit, r.credit]).sort(), [[0, 750.5], [750.5, 0]]);
});

test('reversing the entry nets the ledger to zero, drops it from the report totals and flags it; it can not be paid', async () => {
  const { _id } = await create();
  const { journalEntry } = await stored(_id);
  const res = await callHandler(reverseJournalEntry, { params: { id: String(journalEntry._id || journalEntry) }, body: { reversalDate: new Date('2026-03-20') } });
  assert.equal(res.status, 201);

  const trial = await R('trial-balance')({ from: '2026-03-01', to: '2026-03-31' });
  assert.ok(trial.sections[0].rows.every(r => r.closingDebit === 0 && r.closingCredit === 0));
  const report = await R('expenses-by-category')({ from: '2026-03-01', to: '2026-03-31' });
  assert.equal(report.summary.find(s => s.key === 'amount').value, 0);
  assert.equal(report.sections[1].rows[0].status, 'Reversed - not counted');

  const list = await callHandler(getExpenses, {});
  assert.equal(list.body.data[0].entryReversed, true);
  const one = await callHandler(getExpenseById, { params: { id: String(_id) } });
  assert.equal(one.body.data.journalEntry.status, 'reversed');
  await assert.rejects(() => inTx(s => addExpensePayment(_id, { amount: 1, paymentAccount: A.cash._id, warehouseId: warehouse._id }, userId, s)), /takes no payment/);
  assert.equal(await JournalEntry.countDocuments(), 2);
});

test('a closed accounting period refuses a charge and leaves nothing behind', async () => {
  await closePeriod('2026-02', userId);
  await assert.rejects(() => create({ date: '2026-02-10' }), /closed/i);
  await nothingWritten();
});

test('a workflow stage requiring a payment method does not block charges, which carry their own cash account', async () => {
  const stage = { requiredFields: ['payment.paymentAccount'] };
  assert.deepEqual(missingRequired('expense', stage, charges(), 0), []);
  assert.equal(missingRequired('expense', stage, { expenseType: 'vendor' }, 0).length, 1);
  const described = await MODULES.expense.describe(charges());
  assert.equal(described.summary.amount, 750.5);
  assert.equal(described.summary.partyName, '11000001 - Bank Misr');
  assert.ok(!described.fields.some(f => f.key === 'vendor'));
  assert.equal(described.fields.find(f => f.key === 'cashAccount').value, '11000001 - Bank Misr');
  // The amount already includes any VAT, so approvers never see it labelled 'before VAT'.
  assert.deepEqual(described.fields.filter(f => ['amount', 'vat', 'total'].includes(f.key)).map(f => [f.key, f.value]), [['total', 750.5]]);
});

test('vendor, salary and liability expenses keep their entry lines and unpaid status', async () => {
  const base = { expenseAccount: A.rent._id, amount: 1000, date: '2026-03-10' };
  const cases = [
    [{ vendor: vendor._id, vatPercentage: 14 }, [['61000001', 1000, 0], [C.inputVat, 140, 0], [C.suppliers, 0, 1140]], 1140],
    [{ expenseType: 'salary' }, [['61000001', 1000, 0], ['SAL-PAY-1', 0, 1000]], 1000],
    [{ expenseType: 'liability', liabilityAccount: A.accrued._id }, [['61000001', 1000, 0], ['LIAB-1', 0, 1000]], 1000],
  ];
  for (const [extra, lines, total] of cases) {
    const expense = await stored((await inTx(s => createExpense({ ...base, ...extra }, userId, s)))._id);
    assert.deepEqual(linesOf(await JournalEntry.findById(expense.journalEntry)), lines);
    assert.deepEqual([expense.paymentStatus, expense.paidAmount, expense.remainingAmount, expense.cashAccount], ['unpaid', 0, total, undefined]);
  }
});
