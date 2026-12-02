/**
 * HR insurance category (HR.pdf "owner insurance and tax in HR portal payroll", 1 Dec 2026, item 1):
 * replaces the "Registered for social insurance" tickbox with Employee / Owner / None.
 *
 *   - ticked (insured: true, or never set)  -> Employee
 *   - unticked (insured: false)             -> None
 *   - then EMP-01 Ahmed A. Fattah           -> Owner (only when EMP-01 really is that person)
 *
 * Additive: only the new `insCategory` field is written (and `insured` kept in step); nothing else on
 * the record changes, pay data (encrypted payBox) is not touched. Records that already have a category
 * are left as they are, so running it again changes nothing. Each change is written to the HR audit
 * trail. Closed payroll months keep their frozen rows (never recalculated).
 *
 * Usage:
 *   node server/scripts/migrateHrInsuranceCategory.js --dry-run   # report only
 *   node server/scripts/migrateHrInsuranceCategory.js             # apply
 */
const mongoose = require('mongoose');
const { loadEnv, assertDbUriConfigured, assertSafeDatabaseName, assertNotLeopardDatabase, SafetyError } = require('./lib/dbSafety');

const OWNER_CODE = 'EMP-01';
const OWNER_NAME = /^ahmed\s+a\.?\s+fattah$/i;

async function migrateHrInsuranceCategory({ dryRun = process.argv.includes('--dry-run'), connect = true, log = console.log } = {}) {
  if (connect) {
    loadEnv();
    assertDbUriConfigured();
    log('Connecting to database...');
    await mongoose.connect(process.env.DB_URI);
    const dbName = assertSafeDatabaseName(mongoose.connection);
    log(`Connected (db: ${dbName}). Mode: ${dryRun ? 'dry run (nothing is written)' : 'APPLY'}.`);
    await assertNotLeopardDatabase(mongoose.connection);
  }
  const col = mongoose.connection.db.collection('hremployees');
  const audits = mongoose.connection.db.collection('hraudits');
  const result = { scanned: 0, toEmployee: [], toNone: [], toOwner: [], alreadySet: [], ownerSkipped: null };

  const employees = await col.find({}, { projection: { code: 1, name: 1, insured: 1, insCategory: 1 } }).sort({ code: 1 }).toArray();
  result.scanned = employees.length;
  const plan = [];
  for (const e of employees) {
    const isOwner = e.code === OWNER_CODE && OWNER_NAME.test(String(e.name || '').trim());
    if (e.insCategory && !isOwner) {
      result.alreadySet.push(`${e.code} ${e.name}: ${e.insCategory}`);
      continue;
    }
    const target = isOwner ? 'owner' : e.insured === false ? 'none' : 'employee';
    if (e.insCategory === target) {
      result.alreadySet.push(`${e.code} ${e.name}: ${e.insCategory}`);
      continue;
    }
    plan.push({ e, target });
    result[target === 'owner' ? 'toOwner' : target === 'none' ? 'toNone' : 'toEmployee'].push(`${e.code} ${e.name}${e.insCategory ? ` (was ${e.insCategory})` : ''}`);
  }
  const emp01 = employees.find(e => e.code === OWNER_CODE);
  if (!emp01) result.ownerSkipped = `${OWNER_CODE} does not exist - no one was set to Owner.`;
  else if (!OWNER_NAME.test(String(emp01.name || '').trim())) result.ownerSkipped = `${OWNER_CODE} is "${emp01.name}", not Ahmed A. Fattah - not set to Owner; set the right person on the employee record.`;

  if (!dryRun) {
    for (const { e, target } of plan) {
      // eslint-disable-next-line no-await-in-loop
      await col.updateOne({ _id: e._id }, { $set: { insCategory: target, insured: target !== 'none' } });
      // eslint-disable-next-line no-await-in-loop
      await audits.insertOne({ table: 'employees', rowId: String(e._id), action: 'update', before: { insured: e.insured ?? true, insCategory: e.insCategory ?? null }, after: { insured: target !== 'none', insCategory: target }, user: null, userName: 'System migration', note: 'migrateHrInsuranceCategory (HR.pdf owner insurance)', at: new Date() });
    }
  }

  log(`Employees: ${result.scanned}. -> Employee: ${result.toEmployee.length}, -> None: ${result.toNone.length}, -> Owner: ${result.toOwner.length}, already set: ${result.alreadySet.length}.`);
  for (const k of ['toEmployee', 'toNone', 'toOwner']) for (const x of result[k]) log(`  ${k.slice(2)}: ${x}`);
  if (result.ownerSkipped) log(`  ! ${result.ownerSkipped}`);
  if (dryRun) log('Dry run: nothing was written.');
  return result;
}

if (require.main === module) {
  migrateHrInsuranceCategory()
    .then(() => mongoose.disconnect())
    .catch(async err => {
      console.error(err instanceof SafetyError ? err.message : `Migration failed: ${err.message}`);
      await mongoose.disconnect().catch(() => {});
      process.exit(1);
    });
}

module.exports = { migrateHrInsuranceCategory };
