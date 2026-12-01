const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// ERP role 'po_drafter' renamed 'bdm' (1 Dec 2026): the BDM's ERP permissions (Projects, Sales & Purchasing,
// Inventory - no PO approval, no accounting / cash / reports / users), the legacy value still works until
// migrated, and the migration (dry run, apply, idempotent, revert). LOCAL replica set only (TEST_DB_URI).

const DB_URI = process.env.TEST_DB_URI;
const RUN = !!DB_URI && /^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(DB_URI);
const maybeTest = RUN ? test : test.skip;

const { bdmPermission } = require('../../utils/appConstant');
const { isValidRoleForSystem, isKnownRoleForSystem, SYSTEMS } = require('../../utils/systemsRegistry');

test('bdm is an assignable ERP role; po_drafter is legacy only (known, not assignable)', () => {
  assert.ok(SYSTEMS.ERP.roles.includes('bdm'));
  assert.ok(!SYSTEMS.ERP.roles.includes('po_drafter'));
  assert.equal(isValidRoleForSystem('ERP', 'bdm'), true);
  assert.equal(isValidRoleForSystem('ERP', 'po_drafter'), false, 'cannot be assigned any more');
  assert.equal(isKnownRoleForSystem('ERP', 'po_drafter'), true, 'an un-migrated account is never reset');
});

test('the BDM permission set: the three sidebar groups, never PO approval, deletes, accounting, cash, reports or administration', () => {
  const has = (resource, action) => bdmPermission.some(p => p.resource === resource && p.actions.includes(action));
  for (const r of ['projects', 'salesOrders', 'customers', 'purchaseRequisitions', 'purchaseOrders', 'vendors', 'products', 'warehouses', 'movements']) {
    for (const a of ['create', 'read', 'update']) assert.ok(has(r, a), `${r}:${a}`);
  }
  for (const r of ['transfers', 'inventoryTransfers']) assert.ok(has(r, 'create') && has(r, 'read'), r);
  for (const r of ['categories', 'inventories', 'stock', 'variants']) assert.ok(has(r, 'read'), r);
  assert.ok(!has('purchaseRequisitions', 'approve'), 'never approves a purchase order');
  assert.ok(!bdmPermission.some(p => p.actions.includes('delete')), 'no delete');
  for (const r of ['accounts', 'journalEntries', 'cash', 'expenses', 'reports', 'users', 'permissions', 'roles', 'shareholders', 'fixedAssets', 'databaseExport', 'cashFlowForecast']) {
    assert.ok(!bdmPermission.some(p => p.resource === r), `no ${r}`);
  }
});

let User;
before(async () => {
  if (!RUN) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  await User.init();
});
after(async () => {
  if (!RUN) return;
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

let seq = 0;
async function person(name, erpRole) {
  seq += 1;
  const u = await User.create({ name, email: `${name.toLowerCase().replace(/\s+/g, '.')}.${seq}@reservia.test`, password: 'Pass-2026!', role: erpRole, type: 'online', systemMemberships: [{ system: 'ERP', role: erpRole, isActive: true }, { system: 'CRM', role: 'bdm', isActive: true }, { system: 'COMMERCIAL', role: 'bdm', isActive: true }] });
  await u.savePermissions();
  await u.save();
  return u;
}
const gate = (user, resource, action) => new Promise(resolve => {
  const { checkUserPermissions } = require('../../middleware/hasPermission');
  checkUserPermissions({ resource, action })({ user }, {}, err => resolve(!err));
});

maybeTest('a BDM account: allowed in Projects / Sales & Purchasing / Inventory, refused PO approval, accounting, cash, reports, users; no MD authority', async () => {
  const bdm = await person('Ahmed BDM', 'bdm');
  for (const [r, a] of [['projects', 'create'], ['projects', 'update'], ['salesOrders', 'create'], ['customers', 'update'], ['purchaseRequisitions', 'create'], ['purchaseOrders', 'create'], ['vendors', 'create'], ['products', 'update'], ['warehouses', 'create'], ['transfers', 'create'], ['movements', 'update']]) {
    assert.equal(await gate(bdm, r, a), true, `${r}:${a}`);
  }
  for (const [r, a] of [['purchaseRequisitions', 'approve'], ['accounts', 'read'], ['journalEntries', 'read'], ['cash', 'read'], ['expenses', 'read'], ['reports', 'read'], ['users', 'read'], ['projects', 'delete'], ['products', 'delete']]) {
    assert.equal(await gate(bdm, r, a), false, `${r}:${a} refused`);
  }
  assert.notEqual(bdm.role, 'admin', 'ERP BDM is not the MD');
  // Deal Engine / CRM roles are separate memberships - unchanged by the ERP role
  assert.deepEqual(bdm.systemMemberships.filter(m => m.system !== 'ERP').map(m => m.role), ['bdm', 'bdm']);
});

maybeTest('migration po_drafter -> bdm: dry run writes nothing; apply migrates role, ERP membership and permissions; runs twice safely; revert restores; the legacy value works until then', async () => {
  const { migrateErpPoDrafterToBdm } = require('../../scripts/migrateErpPoDrafterToBdm');
  const quiet = () => {};
  // legacy accounts as they exist today (written straight to the collection, like the live data)
  const legacy = [];
  for (const name of ['Ahmed Moubarek', 'Mohamed Abdou', 'Yasser Helal', 'Menna Marketing']) {
    seq += 1;
    // eslint-disable-next-line no-await-in-loop
    const { insertedId } = await User.collection.insertOne({ name, email: `legacy.${seq}@reservia.test`, role: 'po_drafter', type: 'online', isActive: true, permissions: [{ resource: 'projects', actions: ['read'] }, { resource: 'purchaseRequisitions', actions: ['create', 'read', 'update'] }], systemMemberships: [{ system: 'ERP', role: 'po_drafter', isActive: true }, { system: 'HR', role: 'employee', isActive: true }] });
    legacy.push(insertedId);
  }
  const viewer = await person('Mohamed Basha', 'viewer');
  // before migration: still has ERP access (legacy role), never locked out
  const { getEffectiveSystemAccess, hasActiveErpMembership } = require('../../utils/systemAccess');
  const legacyUser = await User.findById(legacy[0]).lean();
  assert.equal(getEffectiveSystemAccess(legacyUser).ERP.active, true, 'legacy po_drafter keeps ERP access');
  assert.equal(hasActiveErpMembership(legacyUser), true);

  const dry = await migrateErpPoDrafterToBdm({ connect: false, log: quiet });
  assert.equal(dry.accounts.length, 4);
  assert.equal(await User.countDocuments({ role: 'po_drafter' }), 4, 'dry run wrote nothing');

  const run = await migrateErpPoDrafterToBdm({ connect: false, apply: true, log: quiet });
  assert.equal(run.accounts.length, 4);
  for (const id of legacy) {
    // eslint-disable-next-line no-await-in-loop
    const u = await User.findById(id).lean();
    assert.equal(u.role, 'bdm');
    assert.equal(u.systemMemberships.find(m => m.system === 'ERP').role, 'bdm');
    assert.equal(u.systemMemberships.find(m => m.system === 'HR').role, 'employee', 'other systems untouched');
    assert.deepEqual(u.permissions.map(p => p.resource).sort(), bdmPermission.map(p => p.resource).sort());
  }
  assert.equal((await User.findById(viewer._id).lean()).role, 'viewer', 'other roles untouched');
  assert.equal(await mongoose.connection.collection('erprolemigrations').countDocuments(), 4, 'every change recorded');

  const again = await migrateErpPoDrafterToBdm({ connect: false, apply: true, log: quiet });
  assert.equal(again.accounts.length, 0, 'idempotent');

  const back = await migrateErpPoDrafterToBdm({ connect: false, apply: true, revert: true, log: quiet });
  assert.equal(back.accounts.filter(a => /REVERTED/.test(a.action)).length, 4);
  const restored = await User.findById(legacy[0]).lean();
  assert.equal(restored.role, 'po_drafter');
  assert.equal(restored.systemMemberships.find(m => m.system === 'ERP').role, 'po_drafter');
});
