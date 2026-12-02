/**
 * HR > ERP link account mapping becomes GLOBAL (2 Dec 2026): one mapping for every payroll month,
 * stored in hrerpconfigs (key 'erpMapping') instead of inside each month's Settings version.
 *
 * Copies the most recently SAVED mapping (database-reference format preferred over old text) from
 * hrsettings into the global record - nothing is reset, nothing in hrsettings is changed or deleted.
 * Does nothing when the global record already exists. (Until it runs, the application already reads
 * that same latest mapping - services/hr/hrGlMapping.js#getGlobalGl - so the order does not matter.)
 *
 * Usage:
 *   node server/scripts/migrateHrErpMappingGlobal.js --dry-run   # report only
 *   node server/scripts/migrateHrErpMappingGlobal.js             # apply
 */
const mongoose = require('mongoose');
const { loadEnv, assertDbUriConfigured, assertSafeDatabaseName, assertNotLeopardDatabase, SafetyError } = require('./lib/dbSafety');

async function migrateHrErpMappingGlobal({ dryRun = process.argv.includes('--dry-run'), connect = true, log = console.log } = {}) {
  if (connect) {
    loadEnv();
    assertDbUriConfigured();
    log('Connecting to database...');
    await mongoose.connect(process.env.DB_URI, { autoIndex: false, autoCreate: false });
    const dbName = assertSafeDatabaseName(mongoose.connection);
    log(`Connected (db: ${dbName}). Mode: ${dryRun ? 'dry run (nothing is written)' : 'APPLY'}.`);
    await assertNotLeopardDatabase(mongoose.connection);
  }
  const GL = require('../services/hr/hrGlMapping'); // eslint-disable-line global-require
  const col = mongoose.connection.db.collection('hrerpconfigs');
  const existing = await col.findOne({ key: GL.GLOBAL_KEY });
  if (existing) {
    log(`Global mapping already exists (saved ${existing.updatedAt?.toISOString?.() || '?'} by ${existing.byName || '?'}) - nothing to do.`);
    return { created: false, existing: true };
  }
  const latest = await GL.latestSettingsGl();
  if (!latest) {
    log('No mapping has ever been saved - nothing to copy. Map the accounts on HR > ERP link.');
    return { created: false, existing: false };
  }
  const gl = GL.normalizeGl(latest.gl);
  const described = await GL.describeGl(gl);
  log(`Copying the latest saved mapping: ${latest.source}`);
  for (const d of described) log(`  ${d.key.padEnd(10)} ${d.account && !d.account.missing ? `${d.account.code} ${d.account.name}` : d.legacy ? `(old text "${d.legacy}")` : '(unmapped)'}${d.category && !d.category.missing ? ` | ${d.category.name}` : ''}`);
  if (dryRun) {
    log('Dry run: nothing was written.');
    return { created: false, existing: false, source: latest.source, gl };
  }
  const now = new Date();
  await col.insertOne({ key: GL.GLOBAL_KEY, gl, by: null, byName: latest.byName || null, migratedFrom: latest.source, createdAt: now, updatedAt: now });
  await mongoose.connection.db.collection('hraudits').insertOne({ table: 'erp_mapping', rowId: 'global', action: 'migrate', before: null, after: { gl, from: latest.source }, user: null, userName: 'System migration', note: 'migrateHrErpMappingGlobal', at: now });
  log('Global mapping created.');
  return { created: true, existing: false, source: latest.source, gl };
}

if (require.main === module) {
  migrateHrErpMappingGlobal()
    .then(() => mongoose.disconnect())
    .catch(async err => {
      console.error(err instanceof SafetyError ? err.message : `Migration failed: ${err.message}`);
      await mongoose.disconnect().catch(() => {});
      process.exitCode = 1;
    });
}

module.exports = { migrateHrErpMappingGlobal };
