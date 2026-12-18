/**
 * Region Management (18 Dec 2026) - data report and the one optional data change.
 *
 * The region list, areas, distance bands, Giza's Cairo yield and the "row used today" installation
 * rows for the added regions all work from code defaults: NOTHING has to be migrated for the feature
 * to work, and existing projects are never changed or repriced by this script.
 *
 * What it does:
 *  - Reports every region stored on Deal Engine projects (count per region; any value that is not a
 *    region), and the Rates Matrix version in force: which added regions still use "the row used
 *    today" and whether the Near / Medium / Far transport rates are entered.
 *  - Reports the saved city -> region table (Pricing Config, Deal Engine C26) against the new
 *    defaults: Dahab and the cities of the added regions (Alexandria, Hurghada, Sharm El Sheikh, Suez,
 *    Port Said, Damietta, Matrouh, Marsa Alam, Sadat City...).
 *  - With --apply, saves ONE new Pricing Config version (the normal versioned save, with its audit
 *    row) whose city table moves those cities to their new regions - only cities whose saved value is
 *    still the OLD default (an MD's own choice is kept), plus Dahab wherever it sits, plus the cities
 *    added to the defaults. Re-running it after that finds nothing to change (idempotent).
 *
 *   node server/scripts/migrateRegionManagement.js            # report only
 *   node server/scripts/migrateRegionManagement.js --apply    # also update the city table (approval needed)
 */
const mongoose = require('mongoose');
const { loadEnv, assertDbUriConfigured, assertSafeDatabaseName, assertNotLeopardDatabase, SafetyError } = require('./lib/dbSafety');
const { EGYPT_REGIONS, ADDED_REGIONS } = require('../utils/commercial/regions');
const { ENGINE_DEFAULTS } = require('../services/commercial/dealEngineSettings');

// The city table defaults BEFORE 18 Dec 2026 for the cities whose default moved.
const OLD_DEFAULTS = {
  Alexandria: 'Damanhour - Kafr El Sheikh - Mansoura',
  Damietta: 'Damanhour - Kafr El Sheikh - Mansoura',
  Hurghada: 'Qena - Luxor - Aswan',
  'Marsa Alam': 'Qena - Luxor - Aswan',
  Matrouh: 'Damanhour - Kafr El Sheikh - Mansoura',
  'Port Said': 'Sharqia - Ismailia',
  'Sadat City': 'Banha - Tanta - Menoufia',
  'Sharm El Sheikh': 'Qena - Luxor - Aswan',
  Suez: 'Sharqia - Ismailia',
};

/** The city table after the migration, and what changed (pure - exported for the tests). */
function planCityTable(stored) {
  const table = { ...(stored || {}) };
  const changes = [];
  const findKey = city => Object.keys(table).find(k => k.toLowerCase() === city.toLowerCase());
  for (const [city, region] of Object.entries(ENGINE_DEFAULTS.cityRegions)) {
    const key = findKey(city);
    if (key === undefined) {
      table[city] = region;
      changes.push({ city, from: null, to: region, why: 'added to the defaults' });
      continue;
    }
    const current = table[key];
    if (current === region) continue;
    const movedDefault = OLD_DEFAULTS[city] && current === OLD_DEFAULTS[city];
    const dahab = city.toLowerCase() === 'dahab';
    if (movedDefault || dahab) {
      table[key] = region;
      changes.push({ city: key, from: current, to: region, why: dahab ? 'Dahab belongs to South Sinai' : 'old default moved to the new region' });
    }
  }
  return { table, changes };
}

async function run({ apply = process.argv.includes('--apply'), connect = true, log = console.log, user = null } = {}) {
  if (connect) {
    loadEnv();
    assertDbUriConfigured();
    await mongoose.connect(process.env.DB_URI);
    log(`Connected (db: ${assertSafeDatabaseName(mongoose.connection)}).`);
    await assertNotLeopardDatabase(mongoose.connection);
  }
  const db = mongoose.connection.db;

  const counts = await db.collection('commercialprojects').aggregate([{ $match: { country: 'Egypt' } }, { $group: { _id: '$region', n: { $sum: 1 }, withArea: { $sum: { $cond: [{ $ifNull: ['$area', false] }, 1, 0] } } } }, { $sort: { n: -1 } }]).toArray();
  log('\nEgyptian Deal Engine projects by region (none is changed by this script):');
  counts.forEach(c => log(`  - ${JSON.stringify(c._id)}: ${c.n} project(s), ${c.withArea} with an area${EGYPT_REGIONS.includes(c._id) ? '' : '  <- not a region: edit the project to choose one'}`));

  const rates = await db.collection('commercialratesconfigs').find({ country: 'Egypt', effectiveDate: { $lte: new Date() } }).sort({ effectiveDate: -1, createdAt: -1 }).limit(1).toArray();
  const active = rates[0];
  if (active) {
    const stored = new Set(active.regions);
    log(`\nRates Matrix in force (effective ${new Date(active.effectiveDate).toISOString().slice(0, 10)}):`);
    log(`  - added regions on "the row used today" for installation: ${ADDED_REGIONS.filter(r => !stored.has(r)).join(', ') || 'none'}`);
    const bands = active.transportRatesEgpByBand || {};
    log(`  - Near / Medium / Far transport rates entered: ${['Near', 'Medium', 'Far'].map(b => `${b} ${Array.isArray(bands[b]) && bands[b].length === 5 ? 'yes' : 'NO'}`).join(', ')}`);
  } else {
    log('\nNo Rates Matrix in force for Egypt.');
  }

  const config = await db.collection('commercialpricingconfigs').find({ key: 'default' }).sort({ version: -1 }).limit(1).toArray();
  const storedTable = config[0]?.engine?.cityRegions;
  const { table, changes } = planCityTable(storedTable || ENGINE_DEFAULTS.cityRegions);
  log(`\nCity -> region table (${storedTable ? `saved in Pricing Config v${config[0].version}` : 'not saved - the new defaults already apply'}): ${changes.length} change(s)`);
  changes.forEach(c => log(`  - ${c.city}: ${c.from || '(none)'} -> ${c.to} (${c.why})`));

  let applied = false;
  if (apply && storedTable && changes.length) {
    // eslint-disable-next-line global-require
    const pricingConfigService = require('../services/commercial/pricingConfigService');
    await pricingConfigService.updateConfig({ engine: { cityRegions: table }, note: 'Region Management (18 Dec 2026): city table moved to the added regions (Dahab -> South Sinai)' }, { userId: user?._id || null, userName: user?.name || 'Region Management migration' });
    applied = true;
    log('  -> saved as a new Pricing Config version.');
  } else if (!apply) {
    log('\nReport only - nothing changed.');
  }
  return { counts, changes, applied };
}

if (require.main === module) {
  run()
    .then(async () => {
      await mongoose.disconnect();
      process.exit(0);
    })
    .catch(async err => {
      console.error(err instanceof SafetyError ? err.message : err);
      await mongoose.disconnect().catch(() => {});
      process.exit(1);
    });
}

module.exports = { run, planCityTable, OLD_DEFAULTS };
