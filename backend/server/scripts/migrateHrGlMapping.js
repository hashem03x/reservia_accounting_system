/**
 * Converts the HR payroll ERP account mapping (HR Settings `values.gl`) from the old free-text
 * format ("5100 Salaries and wages") to database references ({account, category} ids) - see
 * services/hr/hrGlMapping.js.
 *
 * For every effective month whose CURRENT settings version still holds text, the text is resolved
 * against the live records (account by exact code, else by exact name among active eligible
 * accounts; expense keys also to the Expense Category of exactly that name). Applying stores the
 * result as a NEW settings version for that month (the app's own versioning - earlier versions and
 * the audit trail stay as they were), plus an audit row.
 *
 * Nothing is discarded or invented: a text that resolves to no account is kept on its key as
 * `legacy` (shown on HR > ERP link, refused by posting) and reported. No account or category is
 * ever created. Running it again changes nothing.
 *
 * Usage:
 *   node server/scripts/migrateHrGlMapping.js --dry-run   # report only
 *   node server/scripts/migrateHrGlMapping.js             # apply
 */
const mongoose = require('mongoose');
const { loadEnv, assertDbUriConfigured, assertSafeDatabaseName, assertNotLeopardDatabase, SafetyError } = require('./lib/dbSafety');

async function migrateHrGlMapping({ dryRun = process.argv.includes('--dry-run'), connect = true, log = console.log } = {}) {
  if (connect) {
    loadEnv();
    assertDbUriConfigured();
    log('Connecting to database...');
    await mongoose.connect(process.env.DB_URI);
    const dbName = assertSafeDatabaseName(mongoose.connection);
    log(`Connected (host: ${mongoose.connection.host}, db: ${dbName}).`);
    await assertNotLeopardDatabase(mongoose.connection);
  }
  // Required after connecting so the models bind to this connection.
  const M = require('../models/hr/hrModels'); // eslint-disable-line global-require
  const GL = require('../services/hr/hrGlMapping'); // eslint-disable-line global-require

  const months = await M.HrSettings.distinct('effectiveMonth');
  const result = { months: months.length, migrated: [], alreadyReferences: [], unresolved: [] };
  for (const effectiveMonth of months.sort()) {
    const doc = await M.HrSettings.findOne({ effectiveMonth }).sort({ createdAt: -1 }).lean();
    if (!GL.isLegacyGl(doc?.values?.gl)) {
      result.alreadyReferences.push(effectiveMonth);
      continue;
    }
    const { gl, report } = await GL.convertLegacyGl(doc.values.gl);
    log(`\n${effectiveMonth} (settings version ${doc._id}, ${dryRun ? 'dry run' : 'applying'}):`);
    for (const r of report) {
      log(`  ${r.resolved ? 'OK  ' : 'KEEP'} ${r.key.padEnd(10)} "${r.from}"  ${r.notes.join('; ')}`);
      if (!r.resolved) result.unresolved.push({ effectiveMonth, key: r.key, text: r.from });
    }
    result.migrated.push(effectiveMonth);
    if (!dryRun) {
      const values = { ...doc.values, gl };
      const created = await M.HrSettings.create({ effectiveMonth, values, note: 'ERP account mapping converted from text to Chart of Accounts / Expense Category references', by: null, byName: 'System migration' });
      await M.HrAudit.create({ table: 'settings', rowId: String(created._id), action: 'update', before: { effectiveMonth, gl: doc.values.gl }, after: { effectiveMonth, gl, report }, userName: 'System migration', note: 'migrateHrGlMapping' });
    }
  }

  log(`\nSettings months: ${result.months}; converted: ${result.migrated.length} [${result.migrated.join(', ')}]; already references: ${result.alreadyReferences.length}.`);
  log(`Keys left on their old text (select them on HR > ERP link): ${result.unresolved.length}${result.unresolved.length ? ` - ${result.unresolved.map(u => `${u.effectiveMonth} ${u.key}`).join(', ')}` : ''}.`);
  if (dryRun) log('Dry run: nothing was written.');
  return result;
}

if (require.main === module) {
  migrateHrGlMapping()
    .then(() => mongoose.disconnect())
    .catch(async err => {
      console.error(err instanceof SafetyError ? err.message : `Migration failed: ${err.message}`);
      await mongoose.disconnect().catch(() => {});
      process.exit(1);
    });
}

module.exports = { migrateHrGlMapping };
