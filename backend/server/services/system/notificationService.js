const mongoose = require('mongoose');
const Notification = require('../../models/system/notificationModel');
const ApiError = require('../../utils/apiError');

// Internal notifications (the bell in the ERP). One row per person per event; the unique dedupe key
// makes a repeated event harmless.

/**
 * @param {{ users: any[], type: string, title: {en,ar}, body?: {en,ar}, entity: string, entityId: any, eventKey: string }} event
 * @param {{ session?: import('mongoose').ClientSession }} options
 */
async function notify({ users, type, title, body = { en: '', ar: '' }, entity, entityId, eventKey }, { session = null } = {}) {
  const ids = [...new Set((users || []).filter(Boolean).map(u => String(u._id || u)))];
  if (!ids.length) return 0;
  const keys = ids.map(id => `${eventKey}:${id}`);
  // Already-sent ones are skipped up front: a duplicate key error would abort the caller's transaction.
  const sent = new Set((await Notification.find({ dedupeKey: { $in: keys } }).select('dedupeKey').session(session).lean()).map(n => n.dedupeKey));
  const rows = ids
    .filter((id, i) => !sent.has(keys[i]))
    .map(id => ({ user: id, type, titleEn: title.en, titleAr: title.ar, bodyEn: body.en, bodyAr: body.ar, entity, entityId: entityId ? String(entityId) : null, dedupeKey: `${eventKey}:${id}` }));
  if (rows.length) await Notification.insertMany(rows, { session });
  return rows.length;
}

async function listFor(userId, { unread = false, page = 1, limit = 20 } = {}) {
  const size = Math.min(Math.max(Number(limit) || 20, 1), 100);
  const current = Math.max(Number(page) || 1, 1);
  const filter = { user: userId, ...(unread ? { readAt: null } : {}) };
  const [rows, total, unreadCount] = await Promise.all([
    Notification.find(filter).sort({ createdAt: -1 }).skip((current - 1) * size).limit(size).select('-dedupeKey -user').lean(),
    Notification.countDocuments(filter),
    Notification.countDocuments({ user: userId, readAt: null }),
  ]);
  return { rows, total, unread: unreadCount, page: current, pages: Math.max(1, Math.ceil(total / size)) };
}

/** Marks the caller's own notifications read - the given ids, or all of them. */
async function markRead(userId, { ids, all } = {}) {
  const filter = { user: userId, readAt: null };
  if (!all) {
    if (!Array.isArray(ids) || !ids.length || ids.some(i => !mongoose.Types.ObjectId.isValid(String(i)))) throw new ApiError('Choose the notifications to mark as read.', 400);
    filter._id = { $in: ids };
  }
  await Notification.updateMany(filter, { $set: { readAt: new Date() } });
  return Notification.countDocuments({ user: userId, readAt: null });
}

module.exports = { notify, listFor, markRead };
