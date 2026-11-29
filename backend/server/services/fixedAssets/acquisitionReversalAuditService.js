const mongoose = require('mongoose');
const JournalEntry = require('../../models/accounting/journalEntryModel');
const FixedAsset = require('../../models/fixedAssets');
const { applyAcquisitionReversal, applyDepreciationReversal } = require('./fixedAssetService');

/**
 * Finds fixed assets whose ACQUISITION entry was reversed in the ledger while the Fixed Assets module
 * was not told - before journalEntryController#reverseJournalEntry called
 * fixedAssetService#applyAcquisitionReversal. Such an asset still shows active at cost in the
 * register, its vendor still owes the acquisition amount and monthly runs keep depreciating it.
 *
 * Read-only. Every finding is one of:
 *   - repairable: nothing posted against the asset is still live, so the standard
 *     applyAcquisitionReversal can bring it in line (status 'reversed', Book Value 0, vendor balance);
 *     depreciation records whose entry is already reversed in the ledger are synced first;
 *   - review: something was posted against the asset after (or without) its acquisition being
 *     reversed - live depreciation or vendor payments - or the asset says 'reversed' while its
 *     acquisition entry is still posted. Accounting has to decide (reverse those entries, or
 *     re-create the asset); never changed automatically.
 */
async function auditAcquisitionReversals() {
  const reversedAcquisitions = await JournalEntry.find({ accountingAction: 'FIXED_ASSET_ACQUISITION', status: 'reversed' }).lean();
  const reversalByOriginal = new Map(
    (await JournalEntry.find({ reversalOfEntry: { $in: reversedAcquisitions.map(e => e._id) } }).select('entryNumber date reversalOfEntry status').lean()).map(r => [String(r.reversalOfEntry), r])
  );
  const repairable = [];
  const review = [];

  for (const entry of reversedAcquisitions) {
    // eslint-disable-next-line no-await-in-loop
    const assets = await FixedAsset.find({ $or: [{ acquisitionJournalEntry: entry._id }, ...(entry.sourceType === 'FIXED_ASSET' && entry.sourceId ? [{ _id: entry.sourceId, acquisitionJournalEntry: null }] : [])] }).lean();
    const reversal = reversalByOriginal.get(String(entry._id)) || null;
    if (!assets.length) {
      review.push({ kind: 'acquisition_without_asset', entryNumber: entry.entryNumber, detail: 'Reversed acquisition entry with no fixed asset linked to it (nothing to do in the module).' });
      continue;
    }
    for (const asset of assets) {
      if (asset.status === 'reversed' && asset.acquisitionReversedByEntry) continue; // already in line
      const depIds = (asset.depreciations || []).filter(d => !d.reversed).map(d => d.journalEntry);
      // eslint-disable-next-line no-await-in-loop
      const depEntries = depIds.length ? await JournalEntry.find({ _id: { $in: depIds } }).select('entryNumber status').lean() : [];
      const liveDep = depEntries.filter(e => e.status === 'posted');
      const staleDep = depEntries.filter(e => e.status === 'reversed');
      const payIds = (asset.payments || []).map(p => p.journalEntry).filter(Boolean);
      // eslint-disable-next-line no-await-in-loop
      const livePay = payIds.length ? await JournalEntry.find({ _id: { $in: payIds }, status: 'posted' }).select('entryNumber').lean() : [];
      const base = {
        asset: { _id: asset._id, name: asset.name, assetCode: asset.assetCode || null },
        acquisitionEntry: entry.entryNumber,
        reversalEntry: reversal?.entryNumber ?? null,
        reversalDate: reversal?.date || null,
        status: asset.status,
        bookValue: asset.bookValue,
        vendor: asset.vendor || null,
      };
      if (liveDep.length || livePay.length) {
        review.push({
          ...base,
          kind: 'posted_against_reversed_acquisition',
          detail: [
            liveDep.length ? `live depreciation #${liveDep.map(e => e.entryNumber).join(', #')}` : null,
            livePay.length ? `posted payment #${livePay.map(e => e.entryNumber).join(', #')}` : null,
          ]
            .filter(Boolean)
            .join('; '),
        });
      } else {
        repairable.push({ ...base, kind: 'module_not_updated', staleDepreciations: staleDep.map(e => e.entryNumber), originalEntryId: entry._id, reversalEntryId: reversal?._id || null });
      }
    }
  }

  // The other direction: marked reversed, but the acquisition entry is still on the books.
  const markedReversed = await FixedAsset.find({ status: 'reversed' }).select('name assetCode acquisitionJournalEntry').lean();
  if (markedReversed.length) {
    const live = await JournalEntry.find({ _id: { $in: markedReversed.map(a => a.acquisitionJournalEntry).filter(Boolean) }, status: 'posted' }).select('entryNumber').lean();
    const liveIds = new Map(live.map(e => [String(e._id), e]));
    markedReversed
      .filter(a => liveIds.has(String(a.acquisitionJournalEntry)))
      .forEach(a => review.push({ kind: 'reversed_asset_with_posted_acquisition', asset: { _id: a._id, name: a.name, assetCode: a.assetCode || null }, acquisitionEntry: liveIds.get(String(a.acquisitionJournalEntry)).entryNumber, detail: "Status is 'reversed' but the acquisition entry is still posted." }));
  }

  return { checked: { reversedAcquisitions: reversedAcquisitions.length }, repairable, review };
}

/**
 * Applies the repairable findings - each asset in its own transaction, through the same
 * applyAcquisitionReversal the live reversal uses (which re-checks for live depreciation/payments and
 * claims the asset conditionally, so a re-run, or an asset changed since the audit, is skipped).
 */
async function repairAcquisitionReversals(findings, { userId = null } = {}) {
  const results = [];
  for (const f of findings) {
    const session = await mongoose.startSession(); // eslint-disable-line no-await-in-loop
    try {
      let done = [];
      // eslint-disable-next-line no-await-in-loop
      await session.withTransaction(async () => {
        const original = await JournalEntry.findById(f.originalEntryId).session(session);
        const reversal = f.reversalEntryId ? await JournalEntry.findById(f.reversalEntryId).session(session) : null;
        if (!original || original.status !== 'reversed') throw new Error('acquisition entry is no longer reversed');
        const asset = await FixedAsset.findById(f.asset._id).session(session);
        for (const d of asset.depreciations || []) {
          if (d.reversed) continue;
          // eslint-disable-next-line no-await-in-loop
          const dep = await JournalEntry.findById(d.journalEntry).select('status reversedByEntry').session(session).lean();
          // eslint-disable-next-line no-await-in-loop
          if (dep?.status === 'reversed') await applyDepreciationReversal(d.journalEntry, dep.reversedByEntry, session);
        }
        done = await applyAcquisitionReversal(original, reversal || { _id: original.reversedByEntry, date: null }, { userId }, session);
      });
      results.push({ asset: f.asset.name, ok: true, updated: done.filter(d => String(d.asset) === String(f.asset._id)).length });
    } catch (err) {
      results.push({ asset: f.asset.name, ok: false, error: err.message });
    } finally {
      session.endSession(); // eslint-disable-line no-await-in-loop
    }
  }
  return results;
}

module.exports = { auditAcquisitionReversals, repairAcquisitionReversals };
