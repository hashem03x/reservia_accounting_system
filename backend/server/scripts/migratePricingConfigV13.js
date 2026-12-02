/**
 * Config v13 - "Deal Engine Change: GP, Bonus and EBITDA Pricing" (2 Dec 2026).
 *
 * Saves ONE new version of the global Pricing Configuration through the normal, audited save
 * (pricingConfigService.updateConfig): the GP method (sales bonus and engineering incentive a % of GP,
 * the price solved so GP covers overhead, contingency, profit and the bonus) and the document's
 * initial levers - OH 34%, C 2%, P 10%, SB 8%, EI 2%, category addition 0%, discount 0%. Earlier
 * versions stay in the audit history unchanged; no revision is touched (every existing revision keeps
 * its own pricing and its own v12 method - pricing.pricingMethod - until a new revision is started or
 * "apply the current configuration" is used on it).
 *
 * The version number is the next one of the live record (the document calls it "v13"; a record that
 * has already been saved more often simply gets the next number). Does nothing when the record is
 * already on the GP method.
 *
 * Usage:
 *   node server/scripts/migratePricingConfigV13.js --dry-run                 # show what would change
 *   node server/scripts/migratePricingConfigV13.js                           # apply with the document's levers
 *   node server/scripts/migratePricingConfigV13.js --keep-current-levers     # switch the method only (keep the live levers)
 *
 * Per-category overrides are cleared in the same version (they are no longer used; a category's
 * levers are set on each project's Pricing Config tab).
 */
const mongoose = require('mongoose');
const { loadEnv, assertDbUriConfigured, assertSafeDatabaseName, assertNotLeopardDatabase, SafetyError } = require('./lib/dbSafety');

async function migratePricingConfigV13({ dryRun = process.argv.includes('--dry-run'), keepCurrentLevers = process.argv.includes('--keep-current-levers'), connect = true, log = console.log, userName = 'Config v13 migration' } = {}) {
  if (connect) {
    loadEnv();
    assertDbUriConfigured();
    log('Connecting to database...');
    await mongoose.connect(process.env.DB_URI, { autoIndex: false, autoCreate: false });
    const dbName = assertSafeDatabaseName(mongoose.connection);
    log(`Connected (db: ${dbName}). Mode: ${dryRun ? 'dry run (nothing is written)' : 'APPLY'}.`);
    await assertNotLeopardDatabase(mongoose.connection);
  }
  const svc = require('../services/commercial/pricingConfigService'); // eslint-disable-line global-require
  const { V13_DEFAULT_LEVERS, resultingGpPct } = require('../services/commercial/commercialPricingService'); // eslint-disable-line global-require
  const current = await svc.getActiveConfig();
  const pct = v => (v == null ? '-' : `${Math.round(v * 1000) / 10}%`);
  const show = l => ['overheadPct', 'contingencyPct', 'profitPct', 'salesBonusPct', 'engineeringIncentivePct', 'categoryAdditionPct', 'discountPct'].map(k => `${k.replace('Pct', '')} ${pct(l[k])}`).join(', ');
  log(`Live configuration: v${current.version}, method ${current.pricingMethod}; levers ${show(current.levers)}`);
  if (current.pricingMethod === 'gp') {
    log('Already on the GP method - nothing to do.');
    return { changed: false, version: current.version };
  }
  const levers = keepCurrentLevers ? { ...current.levers } : { ...V13_DEFAULT_LEVERS };
  const patch = {
    pricingMethod: 'gp',
    levers,
    // Per-category overrides are not taken any more (MD, 2 Dec 2026): a category's levers are set on
    // each project's Pricing Config tab. Cleared here, recorded in the audit history.
    categoryOverrides: {},
    ...(keepCurrentLevers ? {} : { salesLimits: { categoryAdditionDefaultPct: 0 } }),
    note: 'Config v13 - GP, bonus and EBITDA pricing (Deal Engine Change, 2 Dec 2026): sales bonus and engineering incentive a % of GP; price solved so GP covers overhead, contingency, profit and the bonus.',
  };
  log(`New version v${current.version + 1}, method gp; levers ${show(levers)}; resulting GP % with no category addition or discount = ${pct(resultingGpPct(levers, 'gp'))}`);
  const overrides = Object.entries(current.categoryOverrides || {});
  for (const [category, o] of overrides) log(`  - Category override "${category}" (${show(o)}) is cleared - set those levers on each project's Pricing Config tab.`);
  if (dryRun) {
    log('Dry run: nothing was written.');
    return { changed: false, plannedVersion: current.version + 1, levers };
  }
  const saved = await svc.updateConfig(patch, { userId: null, userName });
  log(`Saved: v${saved.version}, method ${saved.pricingMethod}. Earlier versions and every existing revision are unchanged.`);
  return { changed: true, version: saved.version, levers: saved.levers };
}

if (require.main === module) {
  migratePricingConfigV13()
    .then(() => mongoose.disconnect())
    .catch(async err => {
      console.error(err instanceof SafetyError ? err.message : `Migration failed: ${err.message}`);
      await mongoose.disconnect().catch(() => {});
      process.exitCode = 1;
    });
}

module.exports = { migratePricingConfigV13 };
