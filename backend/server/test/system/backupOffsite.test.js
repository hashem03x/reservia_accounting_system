const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// server/backup/backup.offsite.js (S3-compatible off-site copy) and its wiring into
// backup.service.js#createBackup. Never touches a real AWS/R2/B2 account - BACKUP_OFFSITE_ENDPOINT
// is pointed at an unreachable local address so every network call fails fast and deterministically
// (connection refused), which is exactly the "off-site copy failed" path this test exercises. No
// real credential ever needs to exist for this: the S3 client attempts a connection before it would
// ever validate a key, so a syntactically-shaped but meaningless key pair is enough.

const DB_URI = process.env.TEST_DB_URI_BACKUP_OFFSITE || 'mongodb://127.0.0.1:27017/reversia_test_backup_offsite';
let service, Backup, offsite;

before(async () => {
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  Backup = require('../../models/system/backupModel');
  service = require('../../backup/backup.service');
  offsite = require('../../backup/backup.offsite');
  // A backup's required collections (backup.format.js REQUIRED_COLLECTIONS) must merely EXIST
  // (MongoDB does not materialize a collection until something is written to it) - one throwaway
  // document each is enough; the content itself is irrelevant to this file's off-site-only tests.
  await mongoose.connection.collection('chartofaccounts').insertOne({ code: '00000001', name: 'x', type: 'asset' });
  await mongoose.connection.collection('journalentries').insertOne({ entryNumber: 1, date: new Date(), description: 'x', source: 'manual', status: 'posted', lines: [] });
  await mongoose.connection.collection('users').insertOne({ name: 'x', email: 'x@example.com', role: 'admin' });
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test('not configured: isConfigured is false and upload/verify/remove are all no-ops (no network, no stream touched)', async () => {
  delete process.env.BACKUP_OFFSITE_BUCKET;
  delete process.env.BACKUP_OFFSITE_ACCESS_KEY_ID;
  delete process.env.BACKUP_OFFSITE_SECRET_ACCESS_KEY;
  assert.equal(offsite.isConfigured(), false);
  assert.deepEqual(await offsite.upload({ fileName: 'x.rsvbak', stream: null, sizeBytes: 1 }), { skipped: true });
  assert.deepEqual(await offsite.verify({ fileName: 'x.rsvbak' }), { skipped: true });
  assert.deepEqual(await offsite.remove('x.rsvbak'), { skipped: true });
});

test('a normal backup with off-site unconfigured records offsite.status "not_configured" and still completes', async () => {
  const backup = await service.createBackup({ kind: 'manual' });
  assert.equal(backup.status, 'completed');
  const stored = await Backup.findById(backup._id).lean();
  assert.equal(stored.offsite?.status, 'not_configured');
});

test('configured but unreachable: the backup still completes; the off-site attempt is recorded as failed, not thrown', async t => {
  process.env.BACKUP_OFFSITE_BUCKET = 'reservia-test-bucket';
  process.env.BACKUP_OFFSITE_ACCESS_KEY_ID = 'TESTACCESSKEYID0001';
  process.env.BACKUP_OFFSITE_SECRET_ACCESS_KEY = 'test-secret-access-key-not-real-0001';
  process.env.BACKUP_OFFSITE_ENDPOINT = 'http://127.0.0.1:1'; // nothing listens here - fails fast
  process.env.BACKUP_OFFSITE_FORCE_PATH_STYLE = 'true';
  t.after(() => {
    delete process.env.BACKUP_OFFSITE_BUCKET;
    delete process.env.BACKUP_OFFSITE_ACCESS_KEY_ID;
    delete process.env.BACKUP_OFFSITE_SECRET_ACCESS_KEY;
    delete process.env.BACKUP_OFFSITE_ENDPOINT;
    delete process.env.BACKUP_OFFSITE_FORCE_PATH_STYLE;
  });

  assert.equal(offsite.isConfigured(), true);
  const backup = await service.createBackup({ kind: 'manual' });
  assert.equal(backup.status, 'completed', 'a failed off-site copy never fails the backup itself');
  const stored = await Backup.findById(backup._id).lean();
  assert.equal(stored.offsite?.status, 'failed');
  assert.ok(stored.offsite?.error, 'the connection error is recorded');
});
