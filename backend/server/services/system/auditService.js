'use strict';

const AuditLog = require('../../models/system/auditLogModel');
const ApiError = require('../../utils/apiError');

// Start creating the collection as soon as the module loads (normally at app start-up).
AuditLog.init().catch(() => {});

// Reservia – the single entry point for the generic audit trail (models/system/auditLogModel.js).
// Call it INSIDE the operation it records (same session when there is one), so an action and its
// audit row are saved or fail together.

/** Plain, size-bounded copy of a value for before/after (Mongoose docs, ObjectIds and Dates flattened). */
function snapshot(value) {
  if (value === undefined) return null;
  try {
    const json = JSON.stringify(value && typeof value.toObject === 'function' ? value.toObject() : value);
    if (json === undefined) return null;
    if (json.length > 20000) return { truncated: true, preview: json.slice(0, 20000) };
    return JSON.parse(json);
  } catch {
    return { unserializable: String(value) };
  }
}

/**
 * @param {object} entry
 * @param {object} [entry.user] - the acting user document ({_id, name, email}) or null for the system
 * @param {string} [entry.role] - the acting role in that module
 * @param {'CRM'|'COMMERCIAL'|'ERP'|'HR'|'PORTAL'} entry.module
 * @param {string} entry.entity
 * @param {string|object} [entry.entityId]
 * @param {string} [entry.entityLabel]
 * @param {string} entry.action
 * @param {*} [entry.before]
 * @param {*} [entry.after]
 * @param {string} [entry.reason]
 * @param {object} [opts] - { session }
 */
async function record(entry, { session = null } = {}) {
  // The collection must exist before a transaction writes to it (Model.init creates it once).
  await AuditLog.init();
  const u = entry.user || null;
  const doc = {
    at: new Date(),
    user: u?._id || null,
    userName: u?.name || null,
    userLogin: u?.email || null,
    userRole: entry.role || null,
    module: entry.module,
    entity: entry.entity,
    entityId: entry.entityId != null ? String(entry.entityId) : null,
    entityLabel: entry.entityLabel || null,
    action: entry.action,
    before: snapshot(entry.before),
    after: snapshot(entry.after),
    reason: entry.reason ? String(entry.reason).slice(0, 2000) : null,
  };
  const [row] = await AuditLog.create([doc], session ? { session } : {});
  return row;
}

/** Who may read the audit log: platform admins and anyone holding the MD role in a business system. */
function canReadAuditLog(user) {
  if (!user) return false;
  if (user.platformAdmin) return true;
  return (user.systemMemberships || []).some(m => m.isActive && m.role === 'md');
}

/** Lists audit rows, newest first, with optional filters. */
async function list({ module, entity, entityId, action, user, from, to, page = 1, limit = 50 } = {}) {
  const q = {};
  if (module) q.module = module;
  if (entity) q.entity = entity;
  if (entityId) q.entityId = String(entityId);
  if (action) q.action = action;
  if (user) q.user = user;
  if (from || to) {
    q.at = {};
    if (from) q.at.$gte = new Date(from);
    if (to) q.at.$lte = new Date(to);
  }
  const lim = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const pg = Math.max(Number(page) || 1, 1);
  const [rows, total] = await Promise.all([AuditLog.find(q).sort({ at: -1 }).skip((pg - 1) * lim).limit(lim).lean(), AuditLog.countDocuments(q)]);
  return { rows, total, page: pg, limit: lim };
}

function assertCanReadAuditLog(user) {
  if (!canReadAuditLog(user)) throw new ApiError('Only the MD or a platform administrator can read the audit log.', 403);
}

module.exports = { record, list, snapshot, canReadAuditLog, assertCanReadAuditLog };
