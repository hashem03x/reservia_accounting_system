const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// Reversing a fixed asset's ACQUISITION entry (Journal Entries -> Reverse,
// journalEntryController.js#reverseJournalEntry -> fixedAssetService.js#applyAcquisitionReversal):
// the asset is kept but taken off the books in the module too (status 'reversed', Book Value 0,
// vendor balance), in the same transaction as the mirror entry; refused while depreciation or
// payments posted against the asset are live; never twice; and the register / balance sheet /
// trial balance agree. Plus the dry-run-first audit of acquisitions reversed before this existed.
// Figures by hand: a vehicle of 100,000 + 14% VAT = 114,000 owed; 50 months -> 2,000 a month.

const DB_URI = process.env.TEST_DB_URI_FA_REVERSAL || 'mongodb://127.0.0.1:27017/reversia_test_fixed_asset_reversal';

const { AutomaticJournalAccountCodes: C } = require('../../utils/accountingConstants');

let FixedAsset, ChartOfAccount, JournalEntry, Vendor, Warehouse, Payment;
let createFixedAsset, updateFixedAsset, runDepreciation, recordFixedAssetPayment, reverseJournalEntry, mirrorReverseEntry;
let getTrialBalance, runReport, netBookValueAsOf, auditAcquisitionReversals, repairAcquisitionReversals;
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
  ({ createFixedAsset, updateFixedAsset, runDepreciation } = require('../../services/fixedAssets/fixedAssetService'));
  ({ recordFixedAssetPayment } = require('../../services/fixedAssets/fixedAssetPaymentService'));
  ({ reverseJournalEntry } = require('../../controller/accounting/journalEntryController'));
  ({ mirrorReverseEntry } = require('../../services/accounting/journalReversalCore'));
  ({ getTrialBalance } = require('../../services/accounting/generalLedgerService'));
  ({ runReport } = require('../../controller/reports/accountingReportsController'));
  ({ netBookValueAsOf } = require('../../services/fixedAssets/depreciationLedgerService'));
  ({ auditAcquisitionReversals, repairAcquisitionReversals } = require('../../services/fixedAssets/acquisitionReversalAuditService'));
  await Promise.all([FixedAsset.init(), ChartOfAccount.init(), JournalEntry.init(), Vendor.init()]);

  const probe = await mongoose.startSession();
  try {
    await probe.withTransaction(async () => {
      await mongoose.connection.collection('__txn_probe').insertOne({ ok: 1 }, { session: probe });
    });
  } catch (err) {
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
  software: { code: '13000001', name: 'Software Licenses', type: 'asset', parentGroupNameEn: 'Intangible Assets' },
  accAmort: { code: '13000099', name: 'Accumulated Amortization - Intangible Assets', type: 'asset', parentGroupNameEn: 'Intangible Assets' },
  depExpense: { code: '62000001', name: 'Depreciation & Amortization', type: 'expense', parentGroupNameEn: 'Operating Expenses' },
  cash: { code: '11000001', name: 'Bank Misr', type: 'asset', parentGroupNameEn: 'Cash & Cash Equivalents' },
  suppliers: { code: C.suppliers, name: 'Suppliers', type: 'liability' },
  inputVat: { code: C.inputVat, name: 'Input VAT', type: 'asset' },
};

beforeEach(async () => {
  await Promise.all([FixedAsset, ChartOfAccount, JournalEntry, Vendor, Warehouse, Payment].map(M => M.deleteMany({})));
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
  name: 'Delivery Truck',
  vendor: vendor._id,
  assetAccountId: accounts.vehicles._id,
  accumulatedAccountId: accounts.accDep._id,
  depreciationAccountId: accounts.depExpense._id,
  acquisitionDate: new Date('2026-01-15'),
  price: 100000,
  usefulLifeMonths: 50,
  vatPercentage: 14,
  ...overrides,
});
const SOFTWARE = (overrides = {}) => VEHICLE({ name: 'ERP License', assetAccountId: accounts.software._id, accumulatedAccountId: accounts.accAmort._id, price: 36000, usefulLifeMonths: 36, vatPercentage: 0, ...overrides });
const create = data => inTx(session => createFixedAsset(data, null, session));
const depreciate = period => inTx(session => runDepreciation({ period, userId: null }, session));
const pay = (asset, data = {}) =>
  inTx(session => recordFixedAssetPayment(asset._id, { paymentAccount: accounts.cash._id, warehouseId: warehouse._id, date: '2026-02-01', requestKey: `key-${++keySeq}-${Date.now()}`, ...data }, null, session));
const vendorBalance = async () => (await Vendor.findById(vendor._id).lean()).balance;
const fresh = asset => FixedAsset.findById(asset._id).lean();
const userId = new mongoose.Types.ObjectId();

async function reverse(entryId, reversalDate = '2026-03-01') {
  let status;
  let error = null;
  await reverseJournalEntry({ params: { id: String(entryId) }, body: { reversalDate: new Date(reversalDate) }, user: { _id: userId } }, { status: s => ((status = s), { json: () => null }) }, err => (error = err));
  if (error) throw error;
  return status;
}
async function tbBalance(account) {
  const row = (await getTrialBalance()).find(r => String(r.account._id) === String(account._id));
  return row ? Math.round((row.debit - row.credit) * 100) / 100 : 0;
}
const registerRows = async (asOf, extra = {}) => (await runReport('fixed-asset-register', { asOf, ...extra })).sections[0].rows;

// ------------------------------------------------------------------ 1. acquisition reversal

test('acquisition reversal: mirror entry posted, asset kept as "reversed" at Book Value 0 with links, vendor balance restored, ledger nets to zero', async t => {
  if (!transactionsSupported) return t.skip('needs a replica set (transactions)');
  const asset = await create(VEHICLE());
  assert.equal(await vendorBalance(), 114000);
  assert.equal(await tbBalance(accounts.vehicles), 100000);

  assert.equal(await reverse(asset.acquisitionJournalEntry, '2026-03-01'), 201);

  const original = await JournalEntry.findById(asset.acquisitionJournalEntry).lean();
  const reversal = await JournalEntry.findOne({ reversalOfEntry: original._id }).lean();
  assert.equal(original.status, 'reversed');
  assert.equal(String(original.reversedByEntry), String(reversal._id));
  // Mirror: every line swapped.
  assert.deepEqual(
    reversal.lines.map(l => [String(l.account), l.debit, l.credit]),
    original.lines.map(l => [String(l.account), l.credit, l.debit])
  );

  const stored = await fresh(asset);
  assert.equal(stored.status, 'reversed');
  assert.equal(stored.statusBeforeReversal, 'active');
  assert.equal(stored.bookValue, 0);
  assert.equal(stored.price, 100000, 'the cost stays on the record (history)');
  assert.equal(String(stored.acquisitionJournalEntry), String(original._id));
  assert.equal(String(stored.acquisitionReversedByEntry), String(reversal._id));
  assert.equal(new Date(stored.acquisitionReversedOn).toISOString().slice(0, 10), '2026-03-01');
  assert.equal(String(stored.acquisitionReversedBy), String(userId));
  assert.ok(stored.acquisitionReversedAt);
  assert.equal(await FixedAsset.countDocuments({}), 1, 'nothing deleted');

  assert.equal(await vendorBalance(), 0);
  assert.equal(await tbBalance(accounts.vehicles), 0);
  assert.equal(await tbBalance(accounts.inputVat), 0);
  assert.equal(await tbBalance(accounts.suppliers), 0);
  const tb = await getTrialBalance();
  const round = n => Math.round(n * 100) / 100;
  assert.equal(round(tb.reduce((s, r) => s + r.debit, 0)), round(tb.reduce((s, r) => s + r.credit, 0)), 'trial balance still balances');
});

test('reports: register, balance sheet NBV and status filter treat the asset as on the books until the reversal date only', async t => {
  if (!transactionsSupported) return t.skip('needs a replica set (transactions)');
  const asset = await create(VEHICLE());
  const kept = await create(SOFTWARE());
  await reverse(asset.acquisitionJournalEntry, '2026-03-01');

  // Before the reversal date: on the books, with the status it had then.
  const before = await registerRows('2026-02-15');
  const truckBefore = before.find(r => r.name === 'Delivery Truck');
  assert.equal(truckBefore.cost, 100000);
  assert.equal(truckBefore.netBookValue, 100000);
  assert.equal(truckBefore.status, 'active');
  assert.equal(await netBookValueAsOf(new Date('2026-02-15')), 136000);

  // From the reversal date: left out of the register, its totals and the balance sheet.
  const afterRows = await registerRows('2026-03-31');
  assert.deepEqual(afterRows.map(r => r.name), ['ERP License']);
  const report = await runReport('fixed-asset-register', { asOf: '2026-03-31' });
  assert.equal(report.sections[0].totals.cost, 36000);
  assert.equal(report.sections[0].totals.netBookValue, 36000);
  assert.ok(report.checks.every(c => c.ok !== false), 'register = ledger checks still pass');
  assert.equal(await netBookValueAsOf(new Date('2026-03-31')), 36000);

  // Listed on its own, at 0, when filtering on "reversed".
  const reversedRows = await registerRows('2026-03-31', { assetStatus: 'reversed' });
  assert.equal(reversedRows.length, 1);
  assert.equal(reversedRows[0].status, 'reversed');
  assert.equal(reversedRows[0].cost, 0);
  assert.equal(reversedRows[0].netBookValue, 0);
  assert.match(reversedRows[0].acquisitionEntry, /reversed by/);

  // The "active" filter as of a date before the reversal still finds it.
  assert.deepEqual((await registerRows('2026-02-15', { assetStatus: 'active' })).map(r => r.name).sort(), ['Delivery Truck', 'ERP License']);
  assert.ok((await fresh(kept)).status === 'active');
});

// ------------------------------------------------------------------ 2. depreciation

test('acquisition reversal is refused while depreciation is live - nothing changes - and allowed once it is reversed', async t => {
  if (!transactionsSupported) return t.skip('needs a replica set (transactions)');
  const asset = await create(VEHICLE());
  await depreciate('2026-01');
  await depreciate('2026-02');
  const deps = await JournalEntry.find({ accountingAction: 'FIXED_ASSET_DEPRECIATION' }).sort({ entryNumber: 1 }).lean();
  assert.equal(deps.length, 2);
  const entriesBefore = await JournalEntry.countDocuments({});

  await assert.rejects(() => reverse(asset.acquisitionJournalEntry), err => {
    assert.match(err.message, /2 posted depreciation entries/);
    assert.match(err.message, new RegExp(`#${deps[0].entryNumber} for 2026-01`));
    assert.match(err.message, new RegExp(`#${deps[1].entryNumber} for 2026-02`));
    return true;
  });
  // Rolled back entirely: no reversal entry, original still posted, asset and vendor untouched.
  assert.equal(await JournalEntry.countDocuments({}), entriesBefore);
  assert.equal((await JournalEntry.findById(asset.acquisitionJournalEntry).lean()).status, 'posted');
  const unchanged = await fresh(asset);
  assert.equal(unchanged.status, 'active');
  assert.equal(unchanged.bookValue, 96000);
  assert.equal(await vendorBalance(), 114000);

  // Reverse the depreciation (newest first), then the acquisition.
  await reverse(deps[1]._id, '2026-03-01');
  await reverse(deps[0]._id, '2026-03-01');
  const afterDep = await fresh(asset);
  assert.equal(afterDep.bookValue, 100000);
  assert.equal(afterDep.accumulatedDepreciation, 0);
  assert.equal(await reverse(asset.acquisitionJournalEntry, '2026-03-02'), 201);

  const stored = await fresh(asset);
  assert.equal(stored.status, 'reversed');
  assert.equal(stored.bookValue, 0);
  assert.equal(stored.accumulatedDepreciation, 0);
  assert.equal(stored.depreciations.length, 2, 'depreciation history kept');
  assert.ok(stored.depreciations.every(d => d.reversed));
  assert.equal(await tbBalance(accounts.accDep), 0, 'accumulated depreciation nets to zero');
  assert.equal(await tbBalance(accounts.depExpense), 0);
  assert.equal(await tbBalance(accounts.vehicles), 0);
  assert.equal(await vendorBalance(), 0);
  assert.ok((await runReport('fixed-asset-register', { asOf: '2026-03-31' })).checks.every(c => c.ok !== false));
});

test('a reversed asset is never depreciated again, and its status cannot be set back by hand (name/notes still editable)', async t => {
  if (!transactionsSupported) return t.skip('needs a replica set (transactions)');
  const asset = await create(VEHICLE());
  await reverse(asset.acquisitionJournalEntry, '2026-01-20');

  const run = await depreciate('2026-02');
  assert.equal(run.processed.length, 0);
  assert.deepEqual(run.skipped.map(s => s.reason), ['Acquisition reversed - not on the books']);
  assert.equal(run.missingEarlierMonths.length, 0, 'no "missing month" warnings for it');
  assert.equal(await JournalEntry.countDocuments({ accountingAction: 'FIXED_ASSET_DEPRECIATION' }), 0);

  for (const status of ['active', 'under_maintenance', 'disposed']) {
    await assert.rejects(() => inTx(session => updateFixedAsset(asset._id, { status }, session)), /acquisition of this asset was reversed/);
  }
  await inTx(session => updateFixedAsset(asset._id, { name: 'Truck (cancelled order)', notes: 'returned to dealer', status: 'reversed' }, session));
  const stored = await fresh(asset);
  assert.equal(stored.name, 'Truck (cancelled order)');
  assert.equal(stored.status, 'reversed');
});

// ------------------------------------------------------------------ 3. payments

test('acquisition reversal is refused while a vendor payment is posted; after the payment is reversed it goes through and the vendor balance ends at 0', async t => {
  if (!transactionsSupported) return t.skip('needs a replica set (transactions)');
  const asset = await create(VEHICLE());
  await pay(asset, { amount: 14000 });
  assert.equal(await vendorBalance(), 100000);
  const paymentEntry = (await fresh(asset)).payments[0].journalEntry;
  const { entryNumber } = await JournalEntry.findById(paymentEntry).lean();

  await assert.rejects(() => reverse(asset.acquisitionJournalEntry), new RegExp(`1 posted payment to the vendor \\(#${entryNumber}\\)`));
  assert.equal((await fresh(asset)).status, 'active');
  assert.equal(await vendorBalance(), 100000);

  await reverse(paymentEntry, '2026-03-01');
  assert.equal(await vendorBalance(), 114000);
  await reverse(asset.acquisitionJournalEntry, '2026-03-01');
  assert.equal(await vendorBalance(), 0);
  assert.equal(await tbBalance(accounts.suppliers), 0);
  assert.equal(await tbBalance(accounts.cash), 0);
  await assert.rejects(() => pay(asset, { amount: 100 }), /has been reversed/);
});

// ------------------------------------------------------------------ 4. multiple assets

test('multiple assets: reversing one acquisition leaves the others alone; an entry linked to two assets reverses both and the vendor once', async t => {
  if (!transactionsSupported) return t.skip('needs a replica set (transactions)');
  const truck = await create(VEHICLE());
  const license = await create(SOFTWARE());
  assert.equal(await vendorBalance(), 150000);
  await reverse(truck.acquisitionJournalEntry, '2026-03-01');
  assert.equal((await fresh(truck)).status, 'reversed');
  const other = await fresh(license);
  assert.equal(other.status, 'active');
  assert.equal(other.bookValue, 36000);
  assert.equal(await vendorBalance(), 36000);
  const run = await depreciate('2026-03');
  assert.deepEqual(run.processed.map(p => p.name), ['ERP License']);

  // One entry carrying two asset records (imported/split data): both reversed, vendor reduced once by the entry.
  const van = await create(VEHICLE({ name: 'Van', price: 50000, vatPercentage: 0 }));
  const split = await FixedAsset.create({ name: 'Van (part 2)', vendor: vendor._id, price: 0, bookValue: 0, totalAmount: 0, acquisitionJournalEntry: van.acquisitionJournalEntry });
  assert.equal(await vendorBalance(), 86000);
  await reverse(van.acquisitionJournalEntry, '2026-03-01');
  assert.equal((await fresh(van)).status, 'reversed');
  assert.equal((await fresh(split)).status, 'reversed');
  assert.equal(await vendorBalance(), 36000, 'reduced by the entry (50,000) once');
});

// ------------------------------------------------------------------ 5. duplicate / concurrent / failure

test('double reversal is refused and nothing is applied twice', async t => {
  if (!transactionsSupported) return t.skip('needs a replica set (transactions)');
  const asset = await create(VEHICLE());
  await reverse(asset.acquisitionJournalEntry);
  // The controller's existing pre-check (status no longer 'posted').
  await assert.rejects(() => reverse(asset.acquisitionJournalEntry), /Only posted journal entries can be reversed|already been reversed/);
  const reversal = await JournalEntry.findOne({ reversalOfEntry: asset.acquisitionJournalEntry }).lean();
  await assert.rejects(() => reverse(reversal._id), /reversal entry cannot itself be reversed/);
  assert.equal(await JournalEntry.countDocuments({ reversalOfEntry: asset.acquisitionJournalEntry }), 1);
  assert.equal(await vendorBalance(), 0);
  // Calling the module hook again (e.g. a retry) is a no-op.
  const { applyAcquisitionReversal } = require('../../services/fixedAssets/fixedAssetService');
  const original = await JournalEntry.findById(asset.acquisitionJournalEntry);
  assert.deepEqual(await inTx(session => applyAcquisitionReversal(original, reversal, {}, session)), []);
  assert.equal(await vendorBalance(), 0);
});

test('concurrent reversals of the same acquisition: exactly one wins, the module is updated once', async t => {
  if (!transactionsSupported) return t.skip('needs a replica set (transactions)');
  const asset = await create(VEHICLE());
  const results = await Promise.allSettled([reverse(asset.acquisitionJournalEntry), reverse(asset.acquisitionJournalEntry), reverse(asset.acquisitionJournalEntry)]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  results.filter(r => r.status === 'rejected').forEach(r => assert.match(r.reason.message, /already been reversed|Part of this entry was already reversed/));
  assert.equal(await JournalEntry.countDocuments({ reversalOfEntry: asset.acquisitionJournalEntry }), 1);
  assert.equal(await vendorBalance(), 0);
  assert.equal((await fresh(asset)).status, 'reversed');
});

test('a failure while updating the module rolls the whole reversal back (no mirror entry, original still posted)', async t => {
  if (!transactionsSupported) return t.skip('needs a replica set (transactions)');
  const asset = await create(VEHICLE());
  const entriesBefore = await JournalEntry.countDocuments({});
  t.mock.method(Vendor, 'updateOne', async () => {
    throw new Error('simulated vendor write failure');
  });
  await assert.rejects(() => reverse(asset.acquisitionJournalEntry), /simulated vendor write failure/);
  t.mock.restoreAll();

  assert.equal(await JournalEntry.countDocuments({}), entriesBefore);
  const original = await JournalEntry.findById(asset.acquisitionJournalEntry).lean();
  assert.equal(original.status, 'posted');
  assert.equal(original.reversedByEntry, null);
  const stored = await fresh(asset);
  assert.equal(stored.status, 'active');
  assert.equal(stored.bookValue, 100000);
  assert.equal(stored.acquisitionReversedByEntry, null);
  assert.equal(await vendorBalance(), 114000);
  // And it can be reversed normally afterwards.
  assert.equal(await reverse(asset.acquisitionJournalEntry), 201);
  assert.equal(await vendorBalance(), 0);
});

// ------------------------------------------------------------------ 6. other reversals unaffected

test('depreciation reversal keeps working as before (month given back, can be run again)', async t => {
  if (!transactionsSupported) return t.skip('needs a replica set (transactions)');
  const asset = await create(VEHICLE());
  await depreciate('2026-01');
  const dep = await JournalEntry.findOne({ accountingAction: 'FIXED_ASSET_DEPRECIATION' }).lean();
  await reverse(dep._id, '2026-02-01');
  const stored = await fresh(asset);
  assert.equal(stored.status, 'active');
  assert.equal(stored.bookValue, 100000);
  assert.equal((await depreciate('2026-01')).processed.length, 1);
  assert.equal((await fresh(asset)).bookValue, 98000);
  assert.equal(await vendorBalance(), 114000, 'depreciation never touches the vendor');
});

// ------------------------------------------------------------------ 7. historical data audit (dry-run first)

// Reverses an entry the way it was done before the module followed acquisition reversals:
// the mirror entry only.
const legacyReverse = (entryId, date) => inTx(session => mirrorReverseEntry({ entryId, date: new Date(date), userId: null, session }));

test('audit: finds acquisitions reversed before the fix, changes nothing by itself, repairs only the safe ones, idempotent', async t => {
  if (!transactionsSupported) return t.skip('needs a replica set (transactions)');
  const stale = await create(SOFTWARE({ name: 'Stale' }));
  const live = await create(VEHICLE({ name: 'Live' }));
  await depreciate('2026-01');
  // a) depreciation and acquisition both reversed in the ledger only (stale depreciation record)
  //    -> repairable, the record is synced first
  await legacyReverse((await fresh(stale)).depreciations[0].journalEntry, '2026-02-01');
  await legacyReverse(stale.acquisitionJournalEntry, '2026-02-02');
  // b) acquisition reversed while its depreciation stayed live -> review only
  await legacyReverse(live.acquisitionJournalEntry, '2026-02-02');
  // c) reversed acquisition, nothing posted against it -> repairable
  const plain = await create(VEHICLE({ name: 'Plain' }));
  await legacyReverse(plain.acquisitionJournalEntry, '2026-02-01');
  // d) untouched asset -> not reported
  await create(VEHICLE({ name: 'Healthy' }));

  const balanceBefore = await vendorBalance();
  const snapshot = JSON.stringify(await FixedAsset.find({}).sort({ name: 1 }).lean());
  const report = await auditAcquisitionReversals();
  assert.equal(report.checked.reversedAcquisitions, 3);
  assert.deepEqual(report.repairable.map(f => f.asset.name).sort(), ['Plain', 'Stale']);
  assert.deepEqual(report.repairable.find(f => f.asset.name === 'Stale').staleDepreciations.length, 1);
  assert.deepEqual(report.review.map(f => [f.kind, f.asset.name]), [['posted_against_reversed_acquisition', 'Live']]);
  assert.match(report.review[0].detail, /live depreciation #/);
  assert.equal(JSON.stringify(await FixedAsset.find({}).sort({ name: 1 }).lean()), snapshot, 'the audit wrote nothing');
  assert.equal(await vendorBalance(), balanceBefore);

  const results = await repairAcquisitionReversals(report.repairable);
  assert.ok(results.every(r => r.ok && r.updated === 1), JSON.stringify(results));
  const plainAfter = await fresh(plain);
  assert.equal(plainAfter.status, 'reversed');
  assert.equal(plainAfter.bookValue, 0);
  assert.equal(new Date(plainAfter.acquisitionReversedOn).toISOString().slice(0, 10), '2026-02-01');
  const staleAfter = await fresh(stale);
  assert.equal(staleAfter.status, 'reversed');
  assert.ok(staleAfter.depreciations[0].reversed);
  assert.equal(staleAfter.accumulatedDepreciation, 0);
  assert.equal((await fresh(live)).status, 'active', 'review findings are never changed');
  assert.equal(await vendorBalance(), balanceBefore - 114000 - 36000);

  // Re-running: nothing left to repair, nothing applied twice.
  const again = await auditAcquisitionReversals();
  assert.equal(again.repairable.length, 0);
  assert.equal(again.review.length, 1);
  assert.deepEqual(await repairAcquisitionReversals(report.repairable), report.repairable.map(f => ({ asset: f.asset.name, ok: true, updated: 0 })));
  assert.equal(await vendorBalance(), balanceBefore - 150000);
});

test('reports already exclude an acquisition reversed before the fix (read from the ledger), before any repair', async t => {
  if (!transactionsSupported) return t.skip('needs a replica set (transactions)');
  const asset = await create(VEHICLE());
  await legacyReverse(asset.acquisitionJournalEntry, '2026-02-01');
  assert.equal((await fresh(asset)).status, 'active', 'module not updated (old behaviour)');
  assert.deepEqual(await registerRows('2026-02-28'), []);
  assert.equal(await netBookValueAsOf(new Date('2026-02-28')), 0);
  assert.equal((await registerRows('2026-01-31')).length, 1);
});
