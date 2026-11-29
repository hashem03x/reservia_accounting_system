/**
 * Finds fixed assets whose acquisition journal entry was reversed (Journal Entries -> Reverse) before
 * that reversal also updated the Fixed Assets module - such an asset still shows active at cost in
 * the register, its vendor still owes the acquisition amount, and monthly runs keep depreciating it
 * (see services/fixedAssets/acquisitionReversalAuditService.js).
 *
 * Report only by default. With --yes, ONLY the assets with nothing still posted against them are
 * brought in line, through the same code as a live reversal (status 'reversed', Book Value 0, the
 * vendor's balance reduced by the acquisition amount, links to the reversing entry). The asset
 * records, their depreciation history and every journal entry are kept; no journal entry is posted
 * or changed. Assets with live depreciation or vendor payments, and every other finding, are only
 * printed for accounting review. Idempotent: an asset already brought in line is skipped.
 *
 * Usage:
 *   npm run db:reconcile-fixed-asset-reversals            # report only
 *   npm run db:reconcile-fixed-asset-reversals -- --yes   # apply the repairable findings
 */
const mongoose = require('mongoose');
const { loadEnv, assertDbUriConfigured, assertSafeDatabaseName, assertNotLeopardDatabase, SafetyError } = require('./lib/dbSafety');

async function reconcileFixedAssetAcquisitionReversals() {
  const apply = process.argv.includes('--yes');

  loadEnv();
  assertDbUriConfigured();

  console.log('Connecting to database...');
  const { connection } = await mongoose.connect(process.env.DB_URI);
  const dbName = assertSafeDatabaseName(connection);
  console.log(`Connected (host: ${connection.host}, db: ${dbName}).`);
  await assertNotLeopardDatabase(connection);

  const { auditAcquisitionReversals, repairAcquisitionReversals } = require('../services/fixedAssets/acquisitionReversalAuditService'); // eslint-disable-line global-require
  const { checked, repairable, review } = await auditAcquisitionReversals();

  console.log(`\nReversed fixed asset acquisition entries: ${checked.reversedAcquisitions}`);
  console.log(`Assets the Fixed Assets module still carries although their acquisition was reversed (repairable): ${repairable.length}`);
  if (repairable.length) {
    console.table(
      repairable.map(f => ({
        asset: f.asset.name,
        code: f.asset.assetCode || '-',
        status: f.status,
        'book value': f.bookValue,
        acquisition: `#${f.acquisitionEntry}`,
        'reversed by': f.reversalEntry != null ? `#${f.reversalEntry}` : '-',
        'reversal date': f.reversalDate ? new Date(f.reversalDate).toISOString().slice(0, 10) : '-',
        'reversed depreciation to sync': f.staleDepreciations.length ? f.staleDepreciations.map(n => `#${n}`).join(', ') : '-',
      }))
    );
  }
  if (review.length) {
    console.log(`\nLeft for manual accounting review (never changed by this script): ${review.length}`);
    console.table(review.map(r => ({ kind: r.kind, asset: r.asset?.name || '-', acquisition: r.acquisitionEntry != null ? `#${r.acquisitionEntry}` : '-', detail: r.detail })));
  } else console.log('Nothing left for manual review.');

  if (!apply) {
    console.log('\nReport only: no changes made. Re-run with --yes to apply the repairable findings.');
    return { applied: false, repairable: repairable.length, review: review.length };
  }

  const results = await repairAcquisitionReversals(repairable);
  results.forEach(r => console.log(`  ${r.ok ? 'OK  ' : 'FAIL'} ${r.asset}${r.ok ? (r.updated ? '' : ' (already in line - skipped)') : `: ${r.error}`}`));
  console.log(`\nBrought ${results.filter(r => r.ok && r.updated).length} of ${repairable.length} asset(s) in line.`);
  return { applied: true, results };
}

if (require.main === module) {
  reconcileFixedAssetAcquisitionReversals()
    .then(() => mongoose.disconnect())
    .catch(async err => {
      console.error(err instanceof SafetyError ? `Refused: ${err.message}` : `Reconciliation failed: ${err.message}`);
      await mongoose.disconnect().catch(() => {});
      process.exit(1);
    });
}

module.exports = { reconcileFixedAssetAcquisitionReversals };
