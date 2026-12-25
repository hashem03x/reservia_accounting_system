/**
 * DE-CR-CAT-01 Rev 03 (C-01): "Street Lighting" is now "Solar Lighting".
 *
 * OPTIONAL. The application already reads the old name as an alias (utils/commercial/categoryRegistry.js), so
 * nothing breaks if this never runs. It only makes the stored name of open records match the screen.
 *
 * Changes the category NAME on Deal Engine projects, sandbox simulations and CRM leads. Project codes (STL-...)
 * stay. Revisions, issued proposals, ERP projects and the ERP Sector are only counted, never changed: they are the
 * record of what was sent or booked.
 *
 * Report-only by default. Writes only with --yes, and prints the ids it changed so it can be reversed.
 *   node server/scripts/migrateSolarLightingName.js            # report only
 *   node server/scripts/migrateSolarLightingName.js --yes      # apply
 */
'use strict';

const mongoose = require('mongoose');
const { loadEnv, SafetyError, assertDbUriConfigured, assertSafeDatabaseName, assertNotLeopardDatabase } = require('./lib/dbSafety');

const OLD_NAME = 'Street Lighting';
const NEW_NAME = 'Solar Lighting';

async function migrateSolarLightingName({ apply = process.argv.includes('--yes'), connect = true } = {}) {
  if (connect) {
    loadEnv();
    assertDbUriConfigured();
    await mongoose.connect(process.env.DB_URI);
    const dbName = assertSafeDatabaseName(mongoose.connection);
    console.log(`Connected (db: ${dbName}). ${apply ? 'APPLYING' : 'Report only'}.`);
    await assertNotLeopardDatabase(mongoose.connection);
  }

  const load = path => require(path); // eslint-disable-line global-require
  const targets = {
    dealProjects: load('../models/commercial/commercialProjectModel'),
    sandboxSimulations: load('../models/commercial/commercialSandboxSimulationModel'),
    crmLeads: load('../models/crm/leadModel'),
  };
  const untouched = {
    dealRevisions: [load('../models/commercial/commercialRevisionModel'), { category: OLD_NAME }],
    erpProjects: [load('../models/project/projectModel'), { $or: [{ category: OLD_NAME }, { sector: OLD_NAME }] }],
    erpSectors: [load('../models/project/sectorModel'), { name: OLD_NAME }],
  };

  const report = { apply, changed: {}, untouched: {} };
  for (const [key, Model] of Object.entries(targets)) {
    const ids = (await Model.find({ category: OLD_NAME }).select('_id').lean()).map(d => String(d._id)); // eslint-disable-line no-await-in-loop
    report.changed[key] = ids;
    // Straight to the collection: a rename must not run hooks or move updatedAt.
    if (apply && ids.length) await Model.collection.updateMany({ category: OLD_NAME }, { $set: { category: NEW_NAME } }); // eslint-disable-line no-await-in-loop
    console.log(`${key}: ${ids.length} ${apply ? 'renamed' : 'would be renamed'}${ids.length ? ` - ${ids.join(', ')}` : ''}`);
  }
  for (const [key, [Model, filter]] of Object.entries(untouched)) {
    report.untouched[key] = await Model.countDocuments(filter); // eslint-disable-line no-await-in-loop
    console.log(`${key}: ${report.untouched[key]} keep the old name`);
  }
  if (connect) await mongoose.disconnect();
  return report;
}

module.exports = { migrateSolarLightingName };

if (require.main === module) {
  migrateSolarLightingName().catch(async err => {
    console.error(err instanceof SafetyError ? err.message : `Failed: ${err.name}`);
    await mongoose.disconnect().catch(() => {});
    process.exitCode = 1;
  });
}
