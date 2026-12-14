/**
 * Set one employee's owner-insurance rate override (Deal Engine Change Request, 14 Dec 2026, Part 2:
 * Ahmed A. Fattah is a business owner; employee-side insurance 21%, employer-side 0%, exclusive to
 * him - no name hardcoded in any calculation file, see services/hr/payrollEngine.js#calcPay).
 *
 * This script only ever touches the one employee matching BOTH --code and the expected name regex
 * (same safety pattern as migrateHrInsuranceCategory.js) - it refuses and changes nothing if the
 * code exists but the name does not match, so a renumbered/reused EMP-01 can never be mis-set.
 *
 * What it writes:
 *   - insCategory: 'owner' (if not already) - same effect as migrateHrInsuranceCategory.js for this
 *     one person, safe to run whether or not that migration already ran.
 *   - ownerInsRateOverride: the --rate value (default 21) - this employee's own rate; every OTHER
 *     'owner'-category employee keeps using the global HrSettings.ownerInsRate (default 25%)
 *     unchanged, since the override is per-employee, not global.
 *
 * Flagged discrepancy (reported, not silently resolved): the codebase's documented owner rate
 * (DEFAULTS.ownerInsRate = 25, Law 148/2019 art. 19 at 21% + art. 70 at 4%) implies the legally
 * complete owner contribution is 25%, not 21%. This script applies exactly the requested 21% - see
 * the implementation report for the legal/classification discrepancy.
 *
 * Usage:
 *   node server/scripts/setOwnerInsuranceRateOverride.js --dry-run                # report only, default rate 21
 *   node server/scripts/setOwnerInsuranceRateOverride.js --rate=21                # apply
 *   node server/scripts/setOwnerInsuranceRateOverride.js --code=EMP-01 --rate=21  # explicit code
 */
const mongoose = require('mongoose');
const { loadEnv, assertDbUriConfigured, assertSafeDatabaseName, assertNotLeopardDatabase, SafetyError } = require('./lib/dbSafety');

const OWNER_NAME = /^ahmed\s+a\.?\s+fattah$/i;

function argVal(flag, fallback) {
  const hit = process.argv.find(a => a.startsWith(`--${flag}=`));
  return hit ? hit.split('=')[1] : fallback;
}

async function setOwnerInsuranceRateOverride({ dryRun = process.argv.includes('--dry-run'), code = argVal('code', 'EMP-01'), rate = Number(argVal('rate', '21')), connect = true, log = console.log } = {}) {
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new Error(`--rate must be 0-100, got ${rate}`);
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

  const emp = await col.findOne({ code }, { projection: { code: 1, name: 1, insCategory: 1, insured: 1, ownerInsRateOverride: 1 } });
  if (!emp) {
    log(`! ${code} does not exist - nothing changed.`);
    return { skipped: `${code} does not exist` };
  }
  if (!OWNER_NAME.test(String(emp.name || '').trim())) {
    log(`! ${code} is "${emp.name}", not Ahmed A. Fattah - refusing to change it. Pass --code=<the right code> if he is on a different employee code.`);
    return { skipped: `${code} is "${emp.name}", not Ahmed A. Fattah` };
  }

  const before = { insCategory: emp.insCategory ?? null, insured: emp.insured ?? true, ownerInsRateOverride: emp.ownerInsRateOverride ?? null };
  const after = { insCategory: 'owner', insured: true, ownerInsRateOverride: rate };
  const changed = before.insCategory !== after.insCategory || before.ownerInsRateOverride !== after.ownerInsRateOverride;

  log(`${code} ${emp.name}: insCategory ${before.insCategory ?? '(unset)'} -> ${after.insCategory}, ownerInsRateOverride ${before.ownerInsRateOverride ?? '(unset, uses global rate)'} -> ${after.ownerInsRateOverride}%.`);
  if (!changed) {
    log('Already set to this value - nothing to do.');
    return { skipped: 'already set', before, after };
  }
  if (!dryRun) {
    await col.updateOne({ _id: emp._id }, { $set: after });
    await audits.insertOne({ table: 'employees', rowId: String(emp._id), action: 'update', before, after, user: null, userName: 'System migration', note: 'setOwnerInsuranceRateOverride (Deal Engine CR 14 Dec 2026, Part 2)', at: new Date() });
    log('Applied.');
  } else {
    log('Dry run: nothing was written.');
  }
  return { applied: !dryRun, before, after };
}

if (require.main === module) {
  setOwnerInsuranceRateOverride()
    .then(() => mongoose.disconnect())
    .catch(async err => {
      console.error(err instanceof SafetyError ? err.message : `Script failed: ${err.message}`);
      await mongoose.disconnect().catch(() => {});
      process.exit(1);
    });
}

module.exports = { setOwnerInsuranceRateOverride };
