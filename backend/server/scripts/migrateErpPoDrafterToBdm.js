'use strict';

// ERP role migration (1 Dec 2026): 'po_drafter' -> 'bdm' for EVERY account that holds it (decision: rename
// for all - in the go-live setup the BDM, both Sales Engineers and the Marketing Coordinator).
//
//   node server/scripts/migrateErpPoDrafterToBdm.js                      dry run (default): lists the accounts, writes nothing
//   node server/scripts/migrateErpPoDrafterToBdm.js --apply --confirm-db=<db>    migrates
//   node server/scripts/migrateErpPoDrafterToBdm.js --revert --apply --confirm-db=<db>  puts every migrated account back
//
// Per account: the ERP role (`role`) and the ERP membership role become 'bdm' and the stored permissions are
// recomputed (models/userModel.js#savePermissions -> appConstant.js#bdmPermission). Nothing else changes -
// password, other systems' memberships, history, documents. Each change is recorded first in the
// `erprolemigrations` collection (before / after), so --revert restores exactly what was there. Safe to run
// again: accounts already on 'bdm' are skipped. Until it runs, a 'po_drafter' account still works (legacy role,
// same permissions on its next save) - nobody is locked out in between.

const mongoose = require('mongoose');
const { loadEnv, assertDbUriConfigured, assertSafeDatabaseName, assertNotLeopardDatabase, SafetyError } = require('./lib/dbSafety');

const FROM = 'po_drafter';
const TO = 'bdm';
const MIGRATION = 'erp-po_drafter-to-bdm-2026-12-01';

const argValue = (argv, name) => {
  const hit = argv.find(a => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};

function migrationLog() {
  return mongoose.models.ErpRoleMigration || mongoose.model('ErpRoleMigration', new mongoose.Schema({
    migration: { type: String, required: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    email: String,
    name: String,
    before: { role: String, erpMembershipRole: String, permissions: mongoose.Schema.Types.Mixed },
    after: { role: String, erpMembershipRole: String },
    at: { type: Date, default: Date.now },
    revertedAt: { type: Date, default: null },
  }, { collection: 'erprolemigrations' }));
}

const erpMembership = user => (user.systemMemberships || []).find(m => m.system === 'ERP') || null;

/**
 * @param {object} opts - { apply, revert, connect, argv, log }
 * @returns {Promise<{ accounts: Array, applied: boolean, reverted: boolean }>}
 */
async function migrateErpPoDrafterToBdm({ apply = false, revert = false, connect = true, confirmDb = null, log = console.log } = {}) {
  if (connect) {
    loadEnv();
    assertDbUriConfigured();
    await mongoose.connect(process.env.DB_URI);
  }
  const dbName = assertSafeDatabaseName(mongoose.connection);
  log(`Connected (host: ${mongoose.connection.host}, db: ${dbName}). Mode: ${revert ? 'REVERT' : 'MIGRATE'} ${apply ? '(APPLY)' : '(dry run - nothing is written)'}`);
  if (connect) await assertNotLeopardDatabase(mongoose.connection);
  if (apply && connect && confirmDb !== dbName) throw new SafetyError(`--apply refused: add --confirm-db=${dbName} to confirm you mean to write to database "${dbName}" on ${mongoose.connection.host}.`);

  // eslint-disable-next-line global-require
  const User = require('../models/userModel');
  const Log = migrationLog();
  const accounts = [];

  if (revert) {
    const rows = await Log.find({ migration: MIGRATION, revertedAt: null }).lean();
    for (const row of rows) {
      // eslint-disable-next-line no-await-in-loop
      const user = await User.findById(row.user);
      if (!user) {
        accounts.push({ email: row.email, action: 'SKIP (account no longer exists)' });
        continue;
      }
      const m = erpMembership(user);
      const touchedSince = user.role !== TO || (m && m.role !== TO);
      accounts.push({ email: user.email, name: user.name, action: touchedSince ? 'SKIP (role changed since the migration - left as it is)' : `${apply ? 'REVERTED' : 'WOULD REVERT'} to ${row.before.role}` });
      if (!apply || touchedSince) continue;
      user.role = row.before.role;
      if (m && row.before.erpMembershipRole) m.role = row.before.erpMembershipRole;
      // eslint-disable-next-line no-await-in-loop
      await user.savePermissions();
      // eslint-disable-next-line no-await-in-loop
      await user.save({ validateModifiedOnly: true });
      // eslint-disable-next-line no-await-in-loop
      await Log.updateOne({ _id: row._id }, { $set: { revertedAt: new Date() } });
    }
  } else {
    const users = await User.find({ $or: [{ role: FROM }, { systemMemberships: { $elemMatch: { system: 'ERP', role: FROM } } }] });
    for (const user of users) {
      const m = erpMembership(user);
      accounts.push({ email: user.email, name: user.name, action: `${apply ? 'MIGRATED' : 'WOULD MIGRATE'}: role ${user.role} -> ${TO}${m ? `, ERP membership ${m.role} -> ${TO}` : ''}` });
      if (!apply) continue;
      // eslint-disable-next-line no-await-in-loop
      await Log.create({ migration: MIGRATION, user: user._id, email: user.email, name: user.name, before: { role: user.role, erpMembershipRole: m ? m.role : null, permissions: user.permissions }, after: { role: TO, erpMembershipRole: m ? TO : null } });
      if (user.role === FROM) user.role = TO;
      if (m && m.role === FROM) m.role = TO;
      // eslint-disable-next-line no-await-in-loop
      await user.savePermissions();
      // eslint-disable-next-line no-await-in-loop
      await user.save({ validateModifiedOnly: true });
    }
    const still = await User.countDocuments({ $or: [{ role: FROM }, { systemMemberships: { $elemMatch: { system: 'ERP', role: FROM } } }] });
    log(apply ? `Verification: ${still} account(s) still on '${FROM}' (expected 0).` : `${users.length} account(s) would be migrated.`);
  }
  for (const a of accounts) log(`  ${a.name || ''} <${a.email || '?'}>: ${a.action}`);
  if (!accounts.length) log('  No account to change.');
  return { accounts, applied: apply, reverted: revert };
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  migrateErpPoDrafterToBdm({ apply: argv.includes('--apply'), revert: argv.includes('--revert'), confirmDb: argValue(argv, 'confirm-db') })
    .then(async () => {
      await mongoose.disconnect();
      process.exit(0);
    })
    .catch(async err => {
      console.error('\nmigrate ERP po_drafter -> bdm failed:');
      console.error(err instanceof SafetyError ? err.message : err);
      await mongoose.disconnect().catch(() => {});
      process.exit(1);
    });
}

module.exports = { migrateErpPoDrafterToBdm, MIGRATION };
