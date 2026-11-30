const mongoose = require('mongoose');
const FixedAsset = require('../../models/fixedAssets');
const FixedAssetDepreciationRun = require('../../models/fixedAssetDepreciationRunModel');
const Vendor = require('../../models/vendor/vendor');
const ApiError = require('../../utils/apiError');
const { computeOrderTotals, round2 } = require('../../utils/orderTotals');
const { AutomaticJournalAccountCodes } = require('../../utils/accountingConstants');
const { DEFAULT_VAT_TREATMENT, splitCostForVatTreatment } = require('../../utils/vatTreatment');
const { postAutomaticJournalEntry, getAccountIdByCode, resolveVendorNumber, deterministicSourceId } = require('../accounting/accountingEventService');
const { resolveFixedAssetAccounts } = require('./fixedAssetAccounts');
const { getNextFixedAssetNumber } = require('./fixedAssetNumberService');
const { assertPeriodsOpen } = require('../accounting/accountingPeriodService');
// Loaded with this module (not lazily inside a transaction): their collections (taxes, auditlogs) must
// exist before a transaction writes to them - creating a collection during an open transaction makes
// MongoDB retry it, and the asset-number counter (outside the transaction) would advance twice.
const taxService = require('../accounting/taxService');
const auditService = require('../system/auditService');

const PERIOD_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** The JE date of a depreciation month: its last day (noon UTC, so it never shifts a day locally). */
function periodDate(period) {
  const [, year, month] = period.match(PERIOD_PATTERN);
  return new Date(Date.UTC(Number(year), Number(month), 0, 12));
}

/**
 * The date a depreciation entry is posted on: the month's last day (periodDate), or - for the month
 * still in progress - the moment of the run. Never a date after the run: an entry dated in the
 * future is counted by the Chart of Accounts balances at once but left out of the Trial Balance and
 * every report up to today (their default end date), so the books would disagree until month end.
 */
function postingDate(period, now = new Date()) {
  const monthEnd = periodDate(period);
  return monthEnd > now ? new Date(now) : monthEnd;
}

/**
 * Creates a Fixed Asset and its acquisition entry (FIXED_ASSET_ACQUISITION) in the caller's
 * transaction. With the default VAT Accounting Treatment ('recoverable', utils/vatTreatment.js):
 *
 *   Dr  the asset's account (Property, Plant & Equipment / Intangible Assets)   cost
 *   Dr  Input VAT (the same account Purchase Orders use)                          VAT
 *       Cr  Suppliers - the vendor (Vendor Number as Sub Account)                 cost + VAT
 *
 * With 'non_recoverable' instead, VAT is folded into the asset's debit (and its depreciable
 * price/bookValue) - there is no separate Input VAT line at all:
 *
 *   Dr  the asset's account                                                  cost + VAT
 *       Cr  Suppliers - the vendor (Vendor Number as Sub Account)                 cost + VAT
 *
 * Either way, cost + VAT is added to the vendor's balance, the same way a Purchase Order does. No
 * inventory movement and no payment - the vendor is paid through the existing payment flow.
 *
 * Withholding Tax (30 Nov 2026): when a WHT rate applies (the request's code/percentage, else the
 * vendor's default), WHT = cost x rate (before VAT) is DEDUCTED from the vendor's credit and posted to
 * the rate's liability account (Withholding Taxes Payable). The asset's cost is unchanged:
 *
 *   Dr  the asset's account                                         cost
 *   Dr  Input VAT                                                   VAT
 *       Cr  Suppliers - the vendor                                  cost + VAT - WHT
 *       Cr  Withholding Taxes Payable                               WHT
 *
 * The vendor's balance and the asset's payable (its `totalAmount`) are cost + VAT - WHT, so payments
 * can never deduct the WHT a second time; reversing the acquisition reverses the WHT line with it.
 */
async function createFixedAsset(input, userId, session) {
  const { name, vendor: vendorId, assetAccountId, accumulatedAccountId, depreciationAccountId, acquisitionDate, price, usefulLifeMonths, vatPercentage, vatTreatment, notes, withholdingTaxCode, withholdingTaxPercentage } = input;

  const vendorNumber = await resolveVendorNumber(vendorId, { required: true }, session);
  let accounts;
  try {
    accounts = await resolveFixedAssetAccounts({ assetAccount: assetAccountId, accumulatedAccount: accumulatedAccountId, depreciationAccount: depreciationAccountId }, session);
  } catch (err) {
    throw new ApiError(err.message, 400);
  }

  // Closed accounting periods: refused before anything is written (the acquisition entry is
  // checked again when it is saved).
  await assertPeriodsOpen(acquisitionDate, session);

  const cost = round2(Number(price));
  const { vatAmount, total } = computeOrderTotals({ subtotal: cost, vatPercentage });
  const resolvedVatTreatment = vatTreatment || DEFAULT_VAT_TREATMENT;
  // VAT Accounting Treatment (utils/vatTreatment.js): 'recoverable' (default) keeps today's exact
  // behavior - the asset is booked at its ex-VAT cost and VAT gets its own Input VAT line.
  // 'non_recoverable' instead depreciates the asset on its VAT-INCLUSIVE cost - no separate VAT
  // line is ever posted. Either way the vendor is owed the same `total` (cost + VAT).
  const { costDebit: depreciableCost, vatLineAmount } = splitCostForVatTreatment({ baseCost: cost, vatAmount, vatTreatment: resolvedVatTreatment });
  // Withholding Tax: the request's rate, else the vendor's default (never for a vendor not subject to it).
  const vendorDoc = await Vendor.findById(vendorId).select('whtApplicable whtTaxCode').session(session || null).lean();
  const wht = await taxService.resolveWht({ code: withholdingTaxCode || null, percentage: withholdingTaxPercentage, vendor: vendorDoc, appliesTo: 'fixed_asset', date: acquisitionDate ? new Date(acquisitionDate) : new Date() });
  const whtAmount = round2(cost * (wht.ratePct || 0) / 100);
  if (whtAmount > total) throw new ApiError('The withholding tax can not exceed the invoice total.', 400);
  const payable = round2(total - whtAmount);

  const [asset] = await FixedAsset.create(
    [
      {
        assetNumber: await getNextFixedAssetNumber(),
        name,
        vendor: vendorId,
        price: depreciableCost,
        bookValue: depreciableCost,
        accumulatedDepreciation: 0,
        usefulLifeMonths: Number(usefulLifeMonths),
        vatPercentage: Number(vatPercentage) || 0,
        vatAmount,
        vatTreatment: resolvedVatTreatment,
        totalAmount: payable,
        grossAmount: total,
        withholdingTaxCode: wht.code,
        withholdingTaxPercentage: wht.ratePct || 0,
        withholdingTaxAmount: whtAmount,
        assetAccountId,
        accumulatedAccountId,
        depreciationAccountId,
        assetClass: accounts.assetClass,
        acquisitionDate,
        notes,
        status: 'active',
        createdBy: userId,
      },
    ],
    { session }
  );

  const lines = [{ account: accounts.assetAccount._id, debit: depreciableCost, credit: 0 }];
  if (vatLineAmount > 0) lines.push({ account: await getAccountIdByCode(AutomaticJournalAccountCodes.inputVat, session), debit: vatLineAmount, credit: 0 });
  if (payable > 0) lines.push({ account: await getAccountIdByCode(AutomaticJournalAccountCodes.suppliers, session), debit: 0, credit: payable });
  if (whtAmount > 0) {
    const whtCode = await taxService.whtAccountCodeFor(wht.code);
    lines.push({ account: await getAccountIdByCode(whtCode, session), debit: 0, credit: whtAmount });
  }

  const entry = await postAutomaticJournalEntry({
    accountingAction: 'FIXED_ASSET_ACQUISITION',
    sourceType: 'FIXED_ASSET',
    sourceId: asset._id,
    date: acquisitionDate,
    description: `Fixed asset acquisition - ${name}`,
    lines,
    party: { number: vendorNumber, type: 'vendor' },
    session,
  });

  asset.acquisitionJournalEntry = entry._id;
  await asset.save({ session });
  await Vendor.updateOne({ _id: vendorId }, { $inc: { balance: payable } }, { session });
  // Audit (30 Nov 2026): the acquisition with its tax split, and a WHT choice that differs from the
  // vendor's default (a tax override).
  const actor = userId ? await mongoose.model('User').findById(userId).select('name email').session(session || null).lean() : null;
  await auditService.record({ user: actor || (userId ? { _id: userId } : null), module: 'ERP', entity: 'FixedAsset', entityId: asset._id, entityLabel: name, action: 'fixedAsset.acquisition', before: null, after: { cost, vatAmount, withholdingTaxCode: wht.code, withholdingTaxAmount: whtAmount, vendorPayable: payable, journalEntry: String(entry._id) } }, { session });
  const vendorDefault = vendorDoc && vendorDoc.whtApplicable ? vendorDoc.whtTaxCode || null : null;
  if (wht.source !== 'vendor' && (wht.code || null) !== vendorDefault && (withholdingTaxCode !== undefined || withholdingTaxPercentage !== undefined)) {
    await auditService.record({ user: actor || (userId ? { _id: userId } : null), module: 'ERP', entity: 'FixedAsset', entityId: asset._id, entityLabel: name, action: 'tax.wht.override', before: { vendorDefaultWhtTaxCode: vendorDefault }, after: { whtTaxCode: wht.code, ratePct: wht.ratePct } }, { session });
  }
  return asset;
}

/** Non-accounting fields only - the cost, accounts, vendor and life are fixed once posted. */
async function updateFixedAsset(id, { name, notes, status }, session) {
  const asset = await FixedAsset.findById(id).session(session || null);
  if (!asset) throw new ApiError('Fixed asset not found', 404);
  if (name !== undefined) asset.name = name;
  if (notes !== undefined) asset.notes = notes;
  if (status !== undefined && !(asset.status === 'reversed' && status === 'reversed')) {
    // An asset whose acquisition was reversed is no longer on the books - its status cannot be
    // set back by hand (it would show in the register again with no acquisition behind it).
    if (asset.status === 'reversed') throw new ApiError('The acquisition of this asset was reversed, so its status cannot be changed. Create the asset again if it was acquired after all.', 400);
    if (!['active', 'under_maintenance', 'disposed'].includes(status)) throw new ApiError(`Status "${status}" cannot be set manually.`, 400);
    // An asset with nothing left to depreciate stays fully depreciated.
    asset.status = status === 'active' && asset.usefulLifeMonths && asset.bookValue <= 0 ? 'fully_depreciated' : status;
  }
  await asset.save({ session });
  return asset;
}

/** 'YYYY-MM' of a date (UTC calendar month). */
const periodOf = date => new Date(date).toISOString().slice(0, 7);

/** Every 'YYYY-MM' from `from` up to and including `to`. */
function monthsBetween(from, to) {
  const out = [];
  let [y, m] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

const liveDepreciations = asset => (asset.depreciations || []).filter(d => !d.reversed);

/**
 * Keeps an asset in line with its ledger when one of its depreciation entries is reversed (the
 * standard journal entry reversal, in the caller's transaction): the month's record is marked
 * reversed - it stays for the audit trail - and its amount is added back to the Book Value and taken
 * off accumulated depreciation, so the month counts as not depreciated and can be run again.
 * A no-op for any other entry. Safe to call twice.
 */
async function applyDepreciationReversal(originalEntryId, reversalEntryId, session) {
  const asset = await FixedAsset.findOne({ depreciations: { $elemMatch: { journalEntry: originalEntryId, reversed: { $ne: true } } } }).session(session || null);
  if (!asset) return null;
  const record = asset.depreciations.find(d => String(d.journalEntry) === String(originalEntryId) && !d.reversed);
  const bookValue = round2(asset.bookValue + record.amount);
  const accumulatedDepreciation = round2(Math.max(0, (asset.accumulatedDepreciation || 0) - record.amount));
  await FixedAsset.updateOne(
    { _id: asset._id, depreciations: { $elemMatch: { journalEntry: originalEntryId, reversed: { $ne: true } } } },
    {
      $set: {
        'depreciations.$.reversed': true,
        'depreciations.$.reversedByEntry': reversalEntryId || null,
        // An asset whose acquisition was reversed is off the books - its Book Value stays 0 (only
        // reachable with data from before acquisition reversals were tracked).
        bookValue: asset.status === 'reversed' ? 0 : bookValue,
        accumulatedDepreciation,
        ...(asset.status === 'fully_depreciated' && bookValue > 0 ? { status: 'active' } : {}),
      },
    },
    { session }
  );
  return { asset: asset._id, period: record.period, amount: record.amount };
}

/**
 * Keeps the Fixed Assets module in line with the ledger when an asset's ACQUISITION entry
 * (FIXED_ASSET_ACQUISITION) is reversed - the standard journal entry reversal, in the caller's
 * transaction, right after the mirror entry was posted. Without this the ledger said the asset was
 * never acquired while the register still carried it at cost, its vendor still owed the full amount
 * and every monthly run kept depreciating it.
 *
 * For each asset acquired by the entry (normally one):
 *   - it must have no live depreciation and no posted payment: those entries were made on the
 *     assumption the asset exists, so they are reversed first (refused with the list otherwise -
 *     the whole reversal then rolls back, nothing is half done);
 *   - the asset is KEPT (audit trail) with status 'reversed', Book Value 0, the reversing entry,
 *     its date, who reversed it and the status it had before;
 *   - the vendor's balance loses what the acquisition added (the entry's credit to Suppliers -
 *     the mirror entry debits exactly that back).
 * Claimed with a conditional update, so two concurrent reversals cannot both apply it; a no-op for
 * an asset already marked reversed. Returns the assets updated.
 */
async function applyAcquisitionReversal(originalEntry, reversalEntry, { userId = null } = {}, session) {
  if (originalEntry.accountingAction !== 'FIXED_ASSET_ACQUISITION') return [];
  const JournalEntry = require('../../models/accounting/journalEntryModel'); // eslint-disable-line global-require
  const assets = await FixedAsset.find({ $or: [{ acquisitionJournalEntry: originalEntry._id }, ...(originalEntry.sourceType === 'FIXED_ASSET' && originalEntry.sourceId ? [{ _id: originalEntry.sourceId, acquisitionJournalEntry: null }] : [])] }).session(session || null);
  const suppliersId = String(await getAccountIdByCode(AutomaticJournalAccountCodes.suppliers, session));
  const payableReversed = round2(
    (originalEntry.lines || []).filter(l => String(l.account?._id || l.account) === suppliersId).reduce((s, l) => s + (l.credit || 0) - (l.debit || 0), 0)
  );
  const done = [];
  for (const asset of assets) {
    if (asset.status === 'reversed' && asset.acquisitionReversedByEntry) continue;
    // Everything still live against the asset, named in ONE message (so it is not found one at a time).
    const live = liveDepreciations(asset);
    const paymentEntryIds = (asset.payments || []).map(p => p.journalEntry).filter(Boolean);
    // eslint-disable-next-line no-await-in-loop
    const [depEntries, postedPayments] = await Promise.all([
      live.length ? JournalEntry.find({ _id: { $in: live.map(d => d.journalEntry) } }).select('entryNumber').session(session || null).lean() : [],
      paymentEntryIds.length ? JournalEntry.find({ _id: { $in: paymentEntryIds }, status: 'posted' }).select('entryNumber').session(session || null).lean() : [],
    ]);
    if (live.length || postedPayments.length) {
      const numberOf = new Map(depEntries.map(e => [String(e._id), e.entryNumber]));
      const blockers = [
        live.length ? `${live.length} posted depreciation entr${live.length > 1 ? 'ies' : 'y'} (${live.map(d => `#${numberOf.get(String(d.journalEntry)) ?? '?'} for ${d.period}`).join(', ')})` : null,
        postedPayments.length ? `${postedPayments.length} posted payment${postedPayments.length > 1 ? 's' : ''} to the vendor (${postedPayments.map(e => `#${e.entryNumber}`).join(', ')})` : null,
      ].filter(Boolean);
      throw new ApiError(
        `"${asset.name}" has ${blockers.join(' and ')}. Reverse ${live.length ? 'the depreciation (newest first)' : ''}${live.length && postedPayments.length ? ' and ' : ''}${postedPayments.length ? `the payment${postedPayments.length > 1 ? 's' : ''}` : ''} first, then reverse the acquisition.`,
        400
      );
    }
    // eslint-disable-next-line no-await-in-loop
    const { matchedCount } = await FixedAsset.updateOne(
      { _id: asset._id, status: { $ne: 'reversed' }, acquisitionReversedByEntry: null },
      {
        $set: {
          status: 'reversed',
          statusBeforeReversal: asset.status,
          bookValue: 0,
          acquisitionReversedByEntry: reversalEntry?._id || null,
          acquisitionReversedOn: reversalEntry?.date || new Date(),
          acquisitionReversedBy: userId,
          acquisitionReversedAt: new Date(),
          ...(asset.acquisitionJournalEntry ? {} : { acquisitionJournalEntry: originalEntry._id }),
        },
      },
      { session }
    );
    if (matchedCount !== 1) throw new ApiError(`"${asset.name}" was changed by another request during the reversal. Please try again.`, 409);
    done.push({ asset: asset._id, name: asset.name, vendor: asset.vendor?._id || asset.vendor || null, totalAmount: round2(asset.totalAmount || 0) });
  }
  // The vendor balance: what this ONE entry added (its Suppliers credit), taken off once - however
  // many assets it acquired (each asset's total when the entry has no Suppliers line).
  const byVendor = new Map();
  for (const d of done) {
    if (!d.vendor) continue;
    const key = String(d.vendor);
    byVendor.set(key, round2((byVendor.get(key) || 0) + d.totalAmount));
  }
  if (payableReversed > 0 && byVendor.size === 1) byVendor.set([...byVendor.keys()][0], payableReversed);
  for (const [vendorId, amount] of byVendor) {
    // eslint-disable-next-line no-await-in-loop
    if (amount > 0) await Vendor.updateOne({ _id: vendorId }, { $inc: { balance: -amount } }, { session });
  }
  return done.map(d => ({ asset: d.asset, name: d.name, vendorBalanceReduced: d.vendor ? byVendor.get(String(d.vendor)) || 0 : 0 }));
}

/**
 * Depreciation entries reversed before applyDepreciationReversal existed left their asset unchanged
 * (the month looked done for ever). Brought in line at the start of every run.
 */
async function syncReversedDepreciations(session) {
  const JournalEntry = require('../../models/accounting/journalEntryModel'); // eslint-disable-line global-require
  const reversed = await JournalEntry.collection
    .find({ accountingAction: 'FIXED_ASSET_DEPRECIATION', status: 'reversed' }, { projection: { _id: 1, reversedByEntry: 1 }, session: session || undefined })
    .toArray();
  if (!reversed.length) return 0;
  const stale = await FixedAsset.find({ depreciations: { $elemMatch: { journalEntry: { $in: reversed.map(e => e._id) }, reversed: { $ne: true } } } })
    .select('_id')
    .session(session || null)
    .lean();
  if (!stale.length) return 0;
  let fixed = 0;
  for (const entry of reversed) {
    // eslint-disable-next-line no-await-in-loop
    if (await applyDepreciationReversal(entry._id, entry.reversedByEntry, session)) fixed += 1;
  }
  return fixed;
}

/**
 * Manual monthly depreciation/amortization run for `period` ('YYYY-MM'), all inside the caller's
 * transaction (any failure rolls the whole run back). Every asset acquired on or before the month is
 * looked at; one that is in use (active or under maintenance - an idle asset still depreciates),
 * has a useful life and its accounts, still has Book Value, and has no live depreciation for the
 * month is depreciated:
 *
 *   amount = cost / useful life in months, capped at the remaining Book Value (the final month
 *            takes exactly what is left, so rounding never leaves a remainder)
 *   Dr  the asset's Depreciation & Amortization account     amount
 *       Cr  its Accumulated Depreciation / Amortization     amount     (FIXED_ASSET_DEPRECIATION)
 *
 * then accumulated depreciation += amount, Book Value -= amount, the month is recorded on the asset
 * (with its entry and run), and an asset reaching 0 becomes 'fully_depreciated'. Every other asset
 * is listed in the run's `skipped` with the reason, and earlier months an asset was never
 * depreciated for are listed in `missingEarlierMonths` - nothing is skipped silently. The result is
 * saved as a FixedAssetDepreciationRun.
 *
 * The entry is dated the month's last day, or the run day while the month is still in progress
 * (postingDate) - never in the future.
 *
 * Never twice: the asset is only updated while the month has no live record and its Book Value is
 * unchanged since it was read, and the entry's source key includes the month. A month whose entry
 * was reversed (applyDepreciationReversal) is depreciated again with a new entry.
 */
async function runDepreciation({ period, userId }, session) {
  if (!PERIOD_PATTERN.test(period || '')) throw new ApiError('The depreciation month must be in YYYY-MM format.', 400);
  const now = new Date();
  const currentPeriod = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  if (period > currentPeriod) throw new ApiError('A future month cannot be depreciated.', 400);

  const date = postingDate(period, now);
  // A closed month cannot be depreciated (every depreciation entry is checked again when saved).
  await assertPeriodsOpen(date, session);
  const monthEnd = periodDate(period);
  monthEnd.setUTCHours(23, 59, 59, 999);

  await syncReversedDepreciations(session);
  const runId = new mongoose.Types.ObjectId();
  const assets = await FixedAsset.find({ acquisitionDate: { $lte: monthEnd } })
    .sort({ acquisitionDate: 1, _id: 1 })
    .session(session || null);

  const processed = [];
  const skipped = [];
  const missingEarlierMonths = [];
  for (const asset of assets) {
    const live = liveDepreciations(asset);
    const done = live.find(d => d.period === period);
    let reason = null;
    if (asset.status === 'reversed') reason = 'Acquisition reversed - not on the books';
    else if (asset.status === 'disposed') reason = 'Disposed';
    else if (!asset.usefulLifeMonths || !asset.accumulatedAccountId || !asset.depreciationAccountId) reason = 'No useful life or depreciation accounts (an asset created before the Fixed Assets module) - not depreciated';
    else if (done) reason = 'Already depreciated for this month';
    else if (!(asset.bookValue > 0) || asset.status === 'fully_depreciated') reason = 'Fully depreciated';
    if (reason) {
      skipped.push({ asset: asset._id, name: asset.name, reason });
    } else {
      const monthly = round2(asset.price / asset.usefulLifeMonths);
      const isLastMonth = live.length + 1 >= asset.usefulLifeMonths;
      const amount = round2(isLastMonth ? asset.bookValue : Math.min(monthly, asset.bookValue));
      const kind = asset.assetClass === 'intangible' ? 'Amortization' : 'Depreciation';
      // A month depreciated again after its entry was reversed gets a new source key.
      const redone = (asset.depreciations || []).filter(d => d.period === period && d.reversed).length;
      // eslint-disable-next-line no-await-in-loop
      const entry = await postAutomaticJournalEntry({
        accountingAction: 'FIXED_ASSET_DEPRECIATION',
        sourceType: 'FIXED_ASSET',
        sourceId: deterministicSourceId(`${asset._id}:FIXED_ASSET_DEPRECIATION:${period}${redone ? `:${redone}` : ''}`),
        date,
        description: `${kind} - ${asset.name} - ${period}`,
        reference: `Depreciation run ${period} (${runId})`,
        lines: [
          { account: asset.depreciationAccountId._id || asset.depreciationAccountId, debit: amount, credit: 0 },
          { account: asset.accumulatedAccountId._id || asset.accumulatedAccountId, debit: 0, credit: amount },
        ],
        session,
      });

      const bookValue = round2(asset.bookValue - amount);
      const accumulatedDepreciation = round2((asset.accumulatedDepreciation || 0) + amount);
      // eslint-disable-next-line no-await-in-loop
      const { matchedCount } = await FixedAsset.updateOne(
        { _id: asset._id, bookValue: asset.bookValue, depreciations: { $not: { $elemMatch: { period, reversed: { $ne: true } } } } },
        {
          $set: { bookValue, accumulatedDepreciation, status: bookValue <= 0 ? 'fully_depreciated' : asset.status },
          $push: { depreciations: { period, amount, date, journalEntry: entry._id, run: runId, createdBy: userId } },
        },
        { session }
      );
      if (matchedCount !== 1) throw new ApiError(`"${asset.name}" was changed by another request during the depreciation run. Please run it again.`, 409);
      processed.push({ asset: asset._id, name: asset.name, assetClass: asset.assetClass, amount, bookValue, accumulatedDepreciation, journalEntry: entry._id, entryNumber: entry.entryNumber });
      live.push({ period });
    }

    // Earlier months of its life this asset was never depreciated for (each month is its own run).
    if (asset.usefulLifeMonths && asset.status !== 'disposed' && asset.status !== 'reversed' && live.length < asset.usefulLifeMonths) {
      const doneMonths = new Set(live.map(d => d.period));
      const firstMonth = periodOf(asset.acquisitionDate);
      const missing = firstMonth < period ? monthsBetween(firstMonth, period).slice(0, -1).filter(m => !doneMonths.has(m)) : [];
      if (missing.length) missingEarlierMonths.push({ asset: asset._id, name: asset.name, periods: missing });
    }
  }

  const result = { period, date, processed, skipped, missingEarlierMonths, totalAmount: round2(processed.reduce((sum, p) => sum + p.amount, 0)) };
  const [run] = await FixedAssetDepreciationRun.create([{ _id: runId, ...result, createdBy: userId }], { session });
  return { ...result, run: run._id };
}

/** The latest depreciation runs, newest first. */
const listDepreciationRuns = (limit = 50) =>
  FixedAssetDepreciationRun.find({}).sort({ createdAt: -1 }).limit(limit).populate({ path: 'createdBy', select: 'name' }).lean();

module.exports = { createFixedAsset, updateFixedAsset, runDepreciation, periodDate, postingDate, applyDepreciationReversal, applyAcquisitionReversal, syncReversedDepreciations, listDepreciationRuns };
