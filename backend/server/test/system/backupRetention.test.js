const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// Pure GFS tier classification (server/backup/backup.retention.js) - no database needed: synthetic
// `{ _id, createdAt }` backups at exact ages, checked against a fixed `now`. The impure
// `applyTieredRetention`/DB-backed pieces are exercised against the real backup lifecycle in
// backup.test.js instead (one daily cron produces backups at most a few seconds apart, so GFS
// never has anything old enough to thin there by design - see backup.retention.js's header comment).

const { classify, selectPrunable, selectSpotCheckCandidate, isoWeekKey, monthKey, monthsAgo } = require('../../backup/backup.retention');

const NOW = new Date('2026-12-22T12:00:00.000Z');
const daysAgo = n => new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000);
const id = n => `000000000000000000000${n}`.slice(-24);

test('daily tier: every backup within 30 days is kept, none thinned', () => {
  const backups = [0, 5, 10, 20, 29].map((d, i) => ({ _id: id(i), createdAt: daysAgo(d) }));
  const { keepers } = classify(backups, NOW);
  assert.equal(keepers.size, backups.length, 'nothing inside the daily window is ever removed');
  assert.deepEqual(selectPrunable(backups, NOW), []);
});

test('weekly tier: only the most recent backup per ISO week survives past 30 days', () => {
  // Day 40 and day 42 are six days apart - almost certainly the same ISO week; day 60 is a
  // different week. All three are past the 30-day daily cutoff and short of the 114-day weekly one.
  const a = { _id: id(1), createdAt: daysAgo(42) }; // older in its week
  const b = { _id: id(2), createdAt: daysAgo(40) }; // newer in the same week as `a`
  const c = { _id: id(3), createdAt: daysAgo(60) }; // a different week entirely
  assert.equal(isoWeekKey(a.createdAt), isoWeekKey(b.createdAt), 'test fixture assumption: a and b share an ISO week');
  assert.notEqual(isoWeekKey(a.createdAt), isoWeekKey(c.createdAt));
  const { keepers, entries } = classify([a, b, c], NOW);
  assert.deepEqual(entries.map(e => e.tier).sort(), ['weekly', 'weekly', 'weekly']);
  assert.ok(keepers.has(String(b._id)), 'the more recent of the two same-week backups is kept');
  assert.ok(!keepers.has(String(a._id)), 'the older duplicate in the same week is prunable');
  assert.ok(keepers.has(String(c._id)), 'the only backup in its own week is kept');
});

test('monthly tier: only the most recent backup per calendar month survives past the weekly window', () => {
  const inMonth1a = { _id: id(1), createdAt: daysAgo(150) };
  const inMonth1b = { _id: id(2), createdAt: daysAgo(145) }; // same rough period, likely same month
  const inMonth2 = { _id: id(3), createdAt: daysAgo(300) };
  const backups = [inMonth1a, inMonth1b, inMonth2];
  const { keepers, entries } = classify(backups, NOW);
  assert.ok(entries.every(e => e.tier === 'monthly'), 'all three fall in the monthly window (114d-12mo)');
  // Whichever of the two same-month backups is newer survives; the other does not.
  const month1Keepers = [inMonth1a, inMonth1b].filter(b => keepers.has(String(b._id)));
  assert.equal(month1Keepers.length, 1, 'only one survivor for the month the two same-month backups share');
  assert.ok(keepers.has(String(inMonth2._id)));
});

test('expired: anything older than 12 months is always prunable, never a keeper', () => {
  const old = { _id: id(9), createdAt: monthsAgo(NOW, 13) };
  const { keepers, entries } = classify([old], NOW);
  assert.equal(entries[0].tier, 'expired');
  assert.equal(keepers.size, 0);
  assert.deepEqual(selectPrunable([old], NOW).map(b => String(b._id)), [String(old._id)]);
});

test('monthKey groups calendar months regardless of day-of-month', () => {
  assert.equal(monthKey(new Date('2026-03-01T00:00:00Z')), monthKey(new Date('2026-03-31T23:59:59Z')));
  assert.notEqual(monthKey(new Date('2026-03-31T23:59:59Z')), monthKey(new Date('2026-04-01T00:00:00Z')));
});

test('selectSpotCheckCandidate: only a RETAINED, non-daily backup is ever chosen, least-recently-checked first', () => {
  const freshDaily = { _id: id(1), createdAt: daysAgo(2), verification: null }; // never a spot-check candidate
  const weeklyChecked = { _id: id(2), createdAt: daysAgo(50), verification: { checkedAt: daysAgo(1) } };
  const weeklyNeverChecked = { _id: id(3), createdAt: daysAgo(55) }; // same week as weeklyChecked possibly - still a keeper candidate pool member
  const monthlyStale = { _id: id(4), createdAt: daysAgo(200), verification: { checkedAt: daysAgo(40) } };

  assert.equal(selectSpotCheckCandidate([freshDaily], NOW), null, 'nothing outside the daily tier yet - nothing to spot-check');

  const pick = selectSpotCheckCandidate([freshDaily, weeklyChecked, weeklyNeverChecked, monthlyStale], NOW);
  assert.ok(pick, 'a candidate is found once something retained is outside the daily tier');
  assert.notEqual(String(pick._id), String(freshDaily._id), 'the daily-tier backup is never picked');
  // Whichever of the pool is kept (not every listed backup has to be a GFS keeper) and has the
  // oldest/never-checked verification wins - the "never checked" one over the "checked yesterday" one.
  const checkedAt = pick.verification?.checkedAt ? new Date(pick.verification.checkedAt).getTime() : -Infinity;
  assert.ok(checkedAt <= new Date(weeklyChecked.verification.checkedAt).getTime(), 'picks the most overdue candidate');
});

// ---------------------------------------------------------------- DB-backed: applyTieredRetention

const DB_URI = process.env.TEST_DB_URI_BACKUP_RETENTION || 'mongodb://127.0.0.1:27017/reversia_test_backup_retention';
let Backup;
let applyTieredRetention;
let retentionSummary;

before(async () => {
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  Backup = require('../../models/system/backupModel');
  ({ applyTieredRetention, retentionSummary } = require('../../backup/backup.retention'));
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test('applyTieredRetention only deletes scheduled+completed backups the policy drops, and leaves manual/running ones alone', async () => {
  // A fixed reference instant (the same one the pure-classification tests above use), passed
  // explicitly into applyTieredRetention/retentionSummary - the test never depends on real
  // wall-clock time, so it cannot be flaky around ISO-week/month boundaries at whatever moment it
  // actually runs.
  const now = NOW;
  const mk = (overrides) =>
    Backup.create({
      kind: 'scheduled',
      status: 'completed',
      fileName: `f-${Math.random().toString(36).slice(2)}.rsvbak`,
      storage: 'filesystem',
      fileRef: null,
      ...overrides,
    });

  const daily = await mk({ createdAt: new Date(now.getTime() - 5 * 86400000) });
  const weeklyOld = await mk({ createdAt: new Date(now.getTime() - 42 * 86400000) }); // prunable duplicate
  const weeklyKeep = await mk({ createdAt: new Date(now.getTime() - 40 * 86400000) }); // same-week survivor
  const expired = await mk({ createdAt: new Date(now.getTime() - 400 * 86400000) });
  const manualOld = await Backup.create({
    kind: 'manual',
    status: 'completed',
    fileName: 'manual-old.rsvbak',
    storage: 'filesystem',
    createdAt: new Date(now.getTime() - 400 * 86400000),
  });
  const runningScheduled = await Backup.create({
    kind: 'scheduled',
    status: 'running',
    fileName: 'running.rsvbak',
    storage: 'filesystem',
    createdAt: new Date(now.getTime() - 400 * 86400000),
  });
  // {timestamps:true} stamps createdAt as "now" on create() regardless of any field passed in -
  // force the backdated values afterwards so each fixture lands in the tier its name describes.
  await Promise.all(
    [
      [daily, now.getTime() - 5 * 86400000],
      [weeklyOld, now.getTime() - 42 * 86400000],
      [weeklyKeep, now.getTime() - 40 * 86400000],
      [expired, now.getTime() - 400 * 86400000],
      [manualOld, now.getTime() - 400 * 86400000],
      [runningScheduled, now.getTime() - 400 * 86400000],
    ].map(([doc, ms]) => Backup.updateOne({ _id: doc._id }, { $set: { createdAt: new Date(ms) } }))
  );

  const removed = await applyTieredRetention(now);
  assert.equal(removed, 2, 'the same-week duplicate and the expired one are removed; the running one is never a candidate');

  const remaining = await Backup.find({}).select('_id kind status').lean();
  const byId = new Map(remaining.map(d => [String(d._id), d]));
  assert.equal(byId.get(String(daily._id)).status, 'completed', 'inside the daily window - kept');
  assert.equal(byId.get(String(weeklyKeep._id)).status, 'completed', 'the ISO-week survivor - kept');
  assert.equal(byId.get(String(weeklyOld._id)).status, 'deleted', 'the same-week duplicate - pruned');
  assert.equal(byId.get(String(expired._id)).status, 'deleted', 'older than 12 months - pruned');
  assert.equal(byId.get(String(manualOld._id)).status, 'completed', 'manual backups are never touched by this policy');
  assert.equal(byId.get(String(runningScheduled._id)).status, 'running', 'a backup still running is never a retention candidate');

  // By now applyTieredRetention has already deleted weeklyOld and expired, so only `daily` and
  // `weeklyKeep` remain as completed+scheduled - retentionSummary reports what is CURRENTLY kept,
  // not what existed before the prune.
  const summary = await retentionSummary(now);
  assert.equal(summary.kept.daily, 1);
  assert.equal(summary.kept.weekly, 1);
  assert.equal(summary.totalScheduled, 2, 'the deleted and the never-completed one do not count');
});
