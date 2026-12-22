'use strict';

const Backup = require('../models/system/backupModel');
const store = require('./backup.store');

// Tiered (grandfather-father-son / "GFS") retention for SCHEDULED backups, ADDITIVE to the simple
// "keep the newest N" cap in backup.service.js's pruneScheduled (that function is untouched - it
// still does exactly what its own test expects). This module is a second, independent pass that
// decides which scheduled backups are worth keeping for the LONG term, by age:
//
//   daily    0  - 30 days old   : every one kept (one per day, since the schedule itself is daily)
//   weekly   30 - 114 days old  : one per ISO-8601 week kept (the most recent that week), 12 weeks
//                                  worth of history past the daily window
//   monthly  114 days - 12 months old : one per calendar month kept (the most recent that month)
//   expired  older than 12 months     : removed entirely
//
// Manual, pre-restore and uploaded backups are never touched here (same rule as pruneScheduled -
// only kind:'scheduled' is ever auto-deleted).
//
// Opus review (22 Dec 2026, finding 1): `pruneScheduled`'s own cap (backup.settings.js `maxFiles`,
// default 10, with NO write path exposed anywhere - not Admin -> Backup & Restore, not
// POST /admin/backup/schedule, nothing) used to run immediately AFTER this module in
// backup.service.js#runBackup and would delete every weekly/monthly keeper this module had just
// decided to keep, since all of them are necessarily older than the newest `maxFiles` dailies -
// the GFS policy was completely inert in production, silently, because retentionSummary() still
// reports a plausible-looking {daily, weekly: 0, monthly: 0} ("not enough history yet", not
// "overridden every run"). Fixed by exporting `currentKeeperIds` so pruneScheduled can treat
// maxFiles as a ceiling ON TOP OF this policy's decisions, never a way to override them - see its
// call site and the Opus review comment in backup.service.js#runBackup.

const MS_DAY = 24 * 60 * 60 * 1000;
const DAILY_DAYS = 30;
const WEEKLY_WEEKS = 12;
const MONTHLY_MONTHS = 12;

/** `now` minus exactly `months` calendar months (handles variable month lengths correctly). */
function monthsAgo(now, months) {
  const d = new Date(now.getTime());
  d.setUTCMonth(d.getUTCMonth() - months);
  return d;
}

/** ISO-8601 week key ("2026-W05") - the same real calendar week groups together regardless of time of day. */
function isoWeekKey(date) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = (d.getUTCDay() + 6) % 7; // Monday = 0 .. Sunday = 6
  d.setUTCDate(d.getUTCDate() - dayNum + 3); // nearest Thursday decides the ISO year/week
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round((d - firstThursday) / (7 * MS_DAY));
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

const monthKey = date => `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;

/**
 * Classifies every backup `{ _id, createdAt }` by age (daily / weekly / monthly / expired) and
 * decides which ones the tiered policy keeps. Pure - no I/O, so it is directly unit-testable with
 * synthetic dates. Returns `{ keepers: Set<string>, entries: [{ id, tier, createdAt }] }`.
 */
function classify(backups, now = new Date()) {
  const dailyCutoff = new Date(now.getTime() - DAILY_DAYS * MS_DAY);
  const weeklyCutoff = new Date(now.getTime() - (DAILY_DAYS + WEEKLY_WEEKS * 7) * MS_DAY);
  const monthlyCutoff = monthsAgo(now, MONTHLY_MONTHS);

  const sorted = [...backups].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)); // newest first
  const keepers = new Set();
  const seenWeek = new Set();
  const seenMonth = new Set();
  const entries = [];

  for (const b of sorted) {
    const id = String(b._id);
    const createdAt = new Date(b.createdAt);
    let tier;
    if (createdAt >= dailyCutoff) {
      tier = 'daily';
      keepers.add(id);
    } else if (createdAt >= weeklyCutoff) {
      tier = 'weekly';
      const key = isoWeekKey(createdAt);
      if (!seenWeek.has(key)) {
        seenWeek.add(key);
        keepers.add(id);
      }
    } else if (createdAt >= monthlyCutoff) {
      tier = 'monthly';
      const key = monthKey(createdAt);
      if (!seenMonth.has(key)) {
        seenMonth.add(key);
        keepers.add(id);
      }
    } else {
      tier = 'expired';
    }
    entries.push({ id, tier, createdAt, kept: keepers.has(id) });
  }
  return { keepers, entries };
}

/** The backups the tiered policy would remove (expired, or a redundant duplicate within its tier). */
function selectPrunable(backups, now = new Date()) {
  const { keepers } = classify(backups, now);
  return backups.filter(b => !keepers.has(String(b._id)));
}

/**
 * The ids this policy currently wants to keep, straight from the database - what
 * backup.service.js#pruneScheduled must never delete regardless of `maxFiles` (see the header
 * comment above and Opus review finding 1). Queried fresh (not reusing `classify`'s in-memory
 * result from an earlier call this same run) so it reflects the state AFTER applyTieredRetention's
 * own deletions, not before.
 */
async function currentKeeperIds(now = new Date()) {
  const backups = await Backup.find({ kind: 'scheduled', status: 'completed' }).select('_id createdAt').lean();
  return classify(backups, now).keepers;
}

/**
 * The single backup the scheduled run's integrity spot-check should re-verify this time: the
 * RETAINED (weekly/monthly tier, i.e. older than the daily window - "one older retained backup",
 * not the one just taken today) backup least recently checked. `null` once there is nothing that
 * old yet (a fresh install) or nothing retained outside the daily tier.
 */
function selectSpotCheckCandidate(backups, now = new Date()) {
  const { entries } = classify(backups, now);
  const byId = new Map(backups.map(b => [String(b._id), b]));
  const candidates = entries.filter(e => e.kept && e.tier !== 'daily' && e.tier !== 'expired').map(e => byId.get(e.id));
  if (!candidates.length) return null;
  candidates.sort((a, b) => {
    const at = a.verification?.checkedAt ? new Date(a.verification.checkedAt).getTime() : -Infinity;
    const bt = b.verification?.checkedAt ? new Date(b.verification.checkedAt).getTime() : -Infinity;
    return at - bt; // never checked (or checked longest ago) first
  });
  return candidates[0];
}

/**
 * Applies the tiered policy to every completed scheduled backup: deletes (file + marks the record
 * `deleted`, exactly like pruneScheduled does) everything `selectPrunable` names. Returns the count
 * removed. Called from backup.service.js#runBackup, additively alongside pruneScheduled - see the
 * header comment above for how the two caps interact.
 */
async function applyTieredRetention(now = new Date()) {
  const backups = await Backup.find({ kind: 'scheduled', status: 'completed' })
    .select('_id createdAt storage fileRef')
    .lean();
  const prunable = selectPrunable(backups, now);
  for (const record of prunable) {
    // eslint-disable-next-line no-await-in-loop
    await store.remove(record);
    // eslint-disable-next-line no-await-in-loop
    await Backup.updateOne({ _id: record._id }, { $set: { status: 'deleted', deletedAt: new Date() } });
  }
  return prunable.length;
}

/** A small, display-ready summary of what the policy currently holds (Admin -> Backup & Restore). */
async function retentionSummary(now = new Date()) {
  const backups = await Backup.find({ kind: 'scheduled', status: 'completed' })
    .select('_id createdAt')
    .lean();
  const { entries } = classify(backups, now);
  const counts = { daily: 0, weekly: 0, monthly: 0 };
  for (const e of entries) if (e.kept && counts[e.tier] !== undefined) counts[e.tier] += 1;
  return {
    policy: { dailyDays: DAILY_DAYS, weeklyWeeks: WEEKLY_WEEKS, monthlyMonths: MONTHLY_MONTHS },
    kept: counts,
    totalKept: counts.daily + counts.weekly + counts.monthly,
    totalScheduled: backups.length,
  };
}

module.exports = {
  DAILY_DAYS,
  WEEKLY_WEEKS,
  MONTHLY_MONTHS,
  classify,
  selectPrunable,
  selectSpotCheckCandidate,
  applyTieredRetention,
  currentKeeperIds,
  retentionSummary,
  isoWeekKey,
  monthKey,
  monthsAgo,
};
