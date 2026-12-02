/**
 * Repairs an HR payroll month that was posted to the ERP before the 2 Dec 2026 fix - IN PLACE, never a
 * second posting (services/hr/hrPayrollErpRepair.js):
 *   - keeps the existing payroll Journal Entry (same id, number, lines and amounts) and, with
 *     --post-date, sets its accounting date to that date;
 *   - creates the missing liability-type ERP Expenses (one per liability line of that entry), linked
 *     to it - they post no journal entry of their own;
 *   - records the post date, entry and expenses on the payroll run; audits every change.
 * One transaction; running it again changes nothing.
 *
 * Before applying it writes a JSON backup of every record it can touch (payroll run, journal entry,
 * expenses linked to the entry or the month, the account mapping) to --backup-dir.
 *
 * Usage:
 *   node server/scripts/repairHrPayrollErpPosting.js --month 2026-11 --post-date 2026-11-30 --dry-run
 *   node server/scripts/repairHrPayrollErpPosting.js --month 2026-11 --post-date 2026-11-30 --backup-dir <dir>
 */
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const { loadEnv, assertDbUriConfigured, assertSafeDatabaseName, assertNotLeopardDatabase, SafetyError } = require('./lib/dbSafety');

const arg = name => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : null;
};

async function backup(month, dir) {
  const db = mongoose.connection.db;
  const ACC = require('../services/accounting/hrPayrollAccountingService'); // eslint-disable-line global-require
  const run = await db.collection('hrpayrollruns').findOne({ month });
  const entries = await db.collection('journalentries').find({ $or: [{ sourceType: ACC.SOURCE_TYPE, sourceId: ACC.sourceIdOf(month) }, { description: `HR Payroll - ${month}` }] }).toArray();
  const expenses = await db.collection('expenses').find({ $or: [{ journalEntry: { $in: entries.map(e => e._id) } }, { payrollMonth: month }] }).toArray();
  const erpConfig = await db.collection('hrerpconfigs').find({}).toArray().catch(() => []);
  const settings = await db.collection('hrsettings').find({}).sort({ createdAt: -1 }).limit(5).toArray();
  const data = { takenAt: new Date().toISOString(), database: db.databaseName, month, hrpayrollruns: [run], journalentries: entries, expenses, hrerpconfigs: erpConfig, hrsettingsLatest: settings };
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `hr-payroll-${month}-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
  return { file, counts: { runs: run ? 1 : 0, journalentries: entries.length, expenses: expenses.length } };
}

async function main() {
  const month = arg('--month');
  const postDate = arg('--post-date');
  const dryRun = process.argv.includes('--dry-run');
  const backupDir = arg('--backup-dir');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month || '')) throw new Error('--month YYYY-MM is required.');
  if (!dryRun && !backupDir) throw new Error('--backup-dir is required when applying (a backup is written first).');

  loadEnv();
  assertDbUriConfigured();
  console.log('Connecting to database...');
  await mongoose.connect(process.env.DB_URI, { autoIndex: false, autoCreate: false });
  const dbName = assertSafeDatabaseName(mongoose.connection);
  await assertNotLeopardDatabase(mongoose.connection);
  console.log(`Connected (db: ${dbName}). Month ${month}. Mode: ${dryRun ? 'DRY RUN (nothing is written)' : 'APPLY'}.`);

  const { repairPayrollPosting } = require('../services/hr/hrPayrollErpRepair'); // eslint-disable-line global-require
  if (!dryRun) {
    const b = await backup(month, backupDir);
    console.log(`Backup written: ${b.file} ${JSON.stringify(b.counts)}`);
  }
  const result = await repairPayrollPosting(month, { postDate, dryRun });
  console.log(JSON.stringify(result, null, 2));
  if (!dryRun && !result.verification.ok) {
    process.exitCode = 2;
    console.error('VERIFICATION FAILED - see the report above.');
  }
}

if (require.main === module) {
  main()
    .then(() => mongoose.disconnect())
    .catch(async err => {
      console.error(err instanceof SafetyError ? err.message : `Repair failed: ${err.message}`);
      await mongoose.disconnect().catch(() => {});
      process.exitCode = 1;
    });
}

module.exports = { backup };
