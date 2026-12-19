const User = require('../../models/userModel');
const { userHasPermission } = require('../../middleware/hasPermission');
const { hasActiveErpMembership } = require('../../utils/systemAccess');
const { Actions } = require('../../utils/appConstant');
const { MODULES } = require('./workflowModules');
const { OPEN_STATUSES, effectiveRole, storedRoles } = require('./workflowConstants');

// Who may do what. Two gates, both always applied:
//   1. the ERP's own permissions (active ERP membership, the module's read permission, and for Post the
//      module's existing create/post/approve permission) - a workflow never widens what a user could do;
//   2. the stage's own permission matrix - having access to a module grants no workflow action.
// The ERP 'admin' role passes gate 1 as it always has, but not gate 2: an administrator approves or
// posts only at a stage that names them. What administration adds is seeing every document, reassigning
// and cancelling one.

const idOf = v => (v == null ? null : String(v._id || v));
const isWorkflowAdmin = user => !!user && hasActiveErpMembership(user) && (user.role === 'admin' || user.isAdmin === true);

/** The keys a user is known by in a stage's access list. */
const keysOf = user => [`role:${effectiveRole(user.role)}`, `user:${idOf(user)}`];
const accessKey = entry => (entry.kind === 'role' ? `role:${effectiveRole(entry.role)}` : `user:${idOf(entry.user)}`);

const canReadModule = (user, moduleKey) => hasActiveErpMembership(user) && userHasPermission(user, MODULES[moduleKey].resource, Actions.read);
const canCreateInModule = (user, moduleKey) => hasActiveErpMembership(user) && userHasPermission(user, MODULES[moduleKey].resource, Actions.create);
const canEditInModule = (user, moduleKey) => canCreateInModule(user, moduleKey) || (hasActiveErpMembership(user) && userHasPermission(user, MODULES[moduleKey].resource, Actions.update));
const canPostInModule = (user, moduleKey) => hasActiveErpMembership(user) && userHasPermission(user, MODULES[moduleKey].postPermission.resource, MODULES[moduleKey].postPermission.action);

/** The actions the stage's matrix gives this user (their role and their own entry together). */
function grantedAt(stage, user) {
  const keys = new Set(keysOf(user));
  const granted = new Set();
  for (const entry of stage?.access || []) if (keys.has(accessKey(entry))) entry.actions.forEach(a => granted.add(a));
  if (granted.size) granted.add('view');
  return granted;
}

const stageOf = (definition, code) => (definition?.stages || []).find(s => s.code === code) || null;
const ordered = definition => [...(definition?.stages || [])].sort((a, b) => a.order - b.order);

/** The stages a document passes through, in order, following each stage's configured next stage. */
function pathOf(definition) {
  const stages = ordered(definition);
  const path = [];
  let stage = stages[0] || null;
  while (stage && !path.includes(stage)) {
    path.push(stage);
    if (stage.isPosting) break;
    const index = stages.indexOf(stage);
    const target = stage.nextStage ? stages.find(s => s.code === stage.nextStage) : null;
    stage = target && stages.indexOf(target) > index ? target : stages[index + 1] || null;
  }
  return path;
}

/** Everyone any stage of the version names, plus the creator (added by the engine), may open it. */
const viewerKeysOf = definition => [...new Set((definition.stages || []).flatMap(s => s.access.map(accessKey)))];

function canView(user, instance) {
  if (!canReadModule(user, instance.module)) return false;
  if (isWorkflowAdmin(user)) return true;
  if (idOf(instance.createdBy) === idOf(user)) return true;
  // A document that really exists is already readable by everyone with the module's read permission.
  if (instance.documentId) return true;
  const keys = keysOf(user);
  return instance.viewerKeys.some(k => keys.includes(k));
}

/** Who did what and why at one stage is shown only to people of that stage, the creator and admins. */
function canViewStage(user, instance, stage) {
  if (isWorkflowAdmin(user) || idOf(instance.createdBy) === idOf(user)) return true;
  if (grantedAt(stage, user).has('view')) return true;
  return instance.progress.some(p => p.stage === stage.code && idOf(p.by) === idOf(user));
}

/**
 * What this user may do to this document NOW: { action: true | { status, message } }. Anything but
 * `true` is a refusal: 403 = this person may not, 409 = nobody can, in the document's current state.
 */
function evaluateActions(user, instance, definition) {
  const result = {};
  const forbidden = message => ({ status: 403, message });
  const conflict = message => ({ status: 409, message });
  const all = ['edit', 'park', 'resume', 'complete', 'approve', 'reject', 'return', 'post', 'reassign', 'cancel'];

  const refuseAll = refusal => Object.fromEntries(all.map(a => [a, refusal]));

  if (!canReadModule(user, instance.module)) return refuseAll(forbidden('You do not have access to this module.'));
  if (!OPEN_STATUSES.includes(instance.status)) return refuseAll(conflict(instance.status === 'posted' ? 'This document is already posted and locked.' : 'This document was cancelled.'));

  const stage = stageOf(definition, instance.currentStage);
  const path = pathOf(definition);
  const first = path[0]?.code === stage.code;
  const granted = grantedAt(stage, user);
  const admin = isWorkflowAdmin(user);
  const me = idOf(user);
  const creator = idOf(instance.createdBy) === me;
  const assignedElsewhere = instance.assignee && idOf(instance.assignee) !== me;
  const parked = instance.status === 'parked';

  const gate = (action, { allowedHere = true, why = 'This action is not available at this stage.', extra = null } = {}) => {
    if (!granted.has(action)) result[action] = forbidden(`You are not authorised to ${action} documents at the stage "${stage.name}".`);
    else if (!allowedHere) result[action] = conflict(why);
    else if (assignedElsewhere) result[action] = forbidden('This document is assigned to somebody else.');
    else if (parked) result[action] = conflict('This document is parked. Resume it first.');
    else result[action] = extra ? forbidden(extra) : true;
  };

  gate('edit', { allowedHere: stage.allowEditing, why: 'Editing is locked at this stage.', extra: canEditInModule(user, instance.module) ? null : 'You do not have permission to edit this kind of document.' });
  gate('park', { allowedHere: stage.allowParking, why: 'Parking is not allowed at this stage.' });
  gate('complete', { allowedHere: !stage.approvalRequired && !stage.isPosting, why: stage.isPosting ? 'This is the posting stage.' : 'This stage needs an approval.' });
  gate('approve', { allowedHere: stage.approvalRequired && !stage.isPosting, why: 'This stage does not need an approval.', extra: stage.blockCreator && creator ? 'You created this document, so somebody else has to approve it.' : null });
  gate('reject', { allowedHere: stage.approvalRequired && stage.allowRejecting && !first, why: 'Rejecting is not allowed at this stage.' });
  gate('return', { allowedHere: stage.allowReturning && !first, why: 'Returning is not allowed at this stage.' });
  gate('post', { allowedHere: stage.isPosting, why: 'This is not the posting stage.', extra: canPostInModule(user, instance.module) ? null : 'You do not have permission to post this kind of document.' });

  if (!parked) result.resume = conflict('This document is not parked.');
  else if (assignedElsewhere) result.resume = forbidden('This document is assigned to somebody else.');
  else result.resume = granted.has('park') || idOf(instance.parkedBy) === me ? true : forbidden('You are not authorised to resume this document.');

  result.reassign = admin || granted.has('reassign') ? true : forbidden('You are not authorised to reassign documents at this stage.');
  result.cancel = admin || (creator && first && !assignedElsewhere) ? true : forbidden('Only the creator (at the first stage) or an administrator can cancel this document.');
  return result;
}

const availableActions = (user, instance, definition) => Object.entries(evaluateActions(user, instance, definition)).filter(([, v]) => v === true).map(([k]) => k);

/** Active ERP users the stage gives any of `actions` to, who also hold the ERP permission it needs. */
async function usersForStage(stage, moduleKey, actions, { session = null } = {}) {
  const entries = (stage?.access || []).filter(e => e.actions.some(a => actions.includes(a)));
  const roles = [...new Set(entries.filter(e => e.kind === 'role').flatMap(e => storedRoles(effectiveRole(e.role))))];
  const ids = entries.filter(e => e.kind === 'user').map(e => e.user);
  if (!roles.length && !ids.length) return [];
  const users = await User.find({ isActive: { $ne: false }, $or: [{ role: { $in: roles } }, { _id: { $in: ids } }] })
    .select('name email role permissions systemMemberships isActive globalSuperAdmin')
    .session(session)
    .lean();
  return users.filter(u => {
    if (!canReadModule(u, moduleKey)) return false;
    const granted = grantedAt(stage, u);
    return actions.some(a => granted.has(a) && (a !== 'post' || canPostInModule(u, moduleKey)) && (a !== 'edit' || canEditInModule(u, moduleKey)));
  });
}

module.exports = {
  idOf, isWorkflowAdmin, keysOf, accessKey, canReadModule, canCreateInModule, canPostInModule, grantedAt, stageOf, ordered, pathOf,
  viewerKeysOf, canView, canViewStage, evaluateActions, availableActions, usersForStage,
};
