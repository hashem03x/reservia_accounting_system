const mongoose = require('mongoose');
const ApiError = require('../../utils/apiError');
const GpRequest = require('../../models/commercial/gpAdjustmentRequestModel');
const CommercialRevision = require('../../models/commercial/commercialRevisionModel');
const User = require('../../models/userModel');
const Notification = require('../../models/system/notificationModel');
const AuditLog = require('../../models/system/auditLogModel');
const auditService = require('../system/auditService');
const { notify } = require('../system/notificationService');
const revisionService = require('./revisionService');
const revisionOptions = require('./revisionOptions');
const { hasTarget } = require('./targetPricing');
const { assertProjectActive } = require('./projectLifecycleService');
const categoryRegistry = require('../../utils/commercial/categoryRegistry');
const { fingerprints } = require('../../utils/commercial/approvalFingerprint');
const { canSeePricing, roleLabel } = require('../../utils/commercial/dealEnginePermissions');
const { GP_DIRECT_MIN, needsGpApproval, gpApprovalProblem } = require('../../utils/commercial/gpRule');

// Overall GP adjustment (29 Dec 2026): who may apply a GP, and the MD's approval below 35%. The
// repricing itself is revisionService.js#setGpTarget.
const { GP_ADJUST_ROLES, repriceableRevision, gpTargetFor, setGpTarget, afterReprice, recordHistory } = revisionService;
const { runInOptionScope, currentOptionKey, liveKey, getOption } = revisionOptions;

const MD = 'md';
// Notifications point at the project (entityId), which is what the client needs to open the deal.
const NOTIFY_ENTITY = 'CommercialGpRequest';
const pctText = v => `${Math.round(v * 10000) / 100}%`;

let ready = null;
/** A transaction can not create a collection or an index, so they are made first. */
function ensureReady() {
  if (!ready) {
    ready = Promise.all([GpRequest, Notification, AuditLog].map(M => M.createCollection().catch(() => {}).then(() => M.init()))).catch(err => {
      ready = null;
      throw err;
    });
  }
  return ready;
}

/** `work` may run more than once (transient errors): it reloads what it needs and only writes through `session`. */
async function inTransaction(work) {
  await ensureReady();
  await categoryRegistry.load();
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}

/** A current revision whose GP may still be adjusted, seen as the option the request names. */
async function adjustableRevision(revisionId, { session = null } = {}) {
  const revision = await repriceableRevision(revisionId, { session });
  if (revision.project?.outcome === 'Lost') throw new ApiError('This deal is Lost - its price can no longer be adjusted.', 400);
  const asked = currentOptionKey();
  if (asked && asked !== liveKey(revision)) throw new ApiError(`Option ${asked} not found on this revision.`, 404);
  return revision;
}

function basisOf(revision, key) {
  const { cogs, netExclVat } = revision.pricing || {};
  return { ...fingerprints(getOption(revision, key)), cogs, netExclVat };
}

const same = (a, b) => Math.abs((a ?? 0) - (b ?? 0)) < 1e-6;
const sameBasis = (a, b) => ['technical', 'customer', 'commercial'].every(k => a[k] === b[k]) && same(a.cogs, b.cogs) && same(a.netExclVat, b.netExclVat);

/**
 * Whether a pending request still describes its revision: { revision } when it does, else { reason }.
 * Run inside the request's own option scope.
 */
async function checkRequest(request, { session = null } = {}) {
  let revision;
  try {
    revision = await adjustableRevision(request.revision, { session });
  } catch (err) {
    if (err instanceof ApiError) return { reason: err.message };
    throw err;
  }
  if (!sameBasis(request.basis, basisOf(revision, request.optionKey))) return { reason: 'The BOQ, cost or price changed after the request was made.' };
  return { revision };
}
const checkInScope = (request, opts) => runInOptionScope(request.optionKey, () => checkRequest(request, opts));

const figuresOf = (gpPct, netExclVat, cogs) => ({ gpPct, netExclVat, cogs });
const currentFigures = revision => figuresOf((revision.pricing.netExclVat - revision.pricing.cogs) / revision.pricing.netExclVat, revision.pricing.netExclVat, revision.pricing.cogs);

function auditEntry({ user, role, revision, action, before, after, reason = null }) {
  return {
    user, role, module: 'COMMERCIAL', entity: 'CommercialRevision', entityId: revision?._id,
    entityLabel: `${revision?.dealNumber || revision?.project?.dealNumber || revision?.project?.projectCode || ''} Rev ${revision?.revisionNumber}`.trim(),
    action: `gp-adjustment.${action}`, before, after, reason,
  };
}
/** The audit row of a request's own life (it may outlive what it was made on). */
const auditRequest = (request, { user, role, action, reason }, session) => auditService.record(
  auditEntry({
    user, role, action, reason,
    revision: { _id: request.revision, dealNumber: request.dealNumber, revisionNumber: request.revisionNumber },
    before: figuresOf(request.currentGpPct, request.currentPrice, request.basis.cogs),
    after: { ...figuresOf(request.requestedGpPct, request.requestedPrice, request.basis.cogs), requestId: String(request._id), optionKey: request.optionKey, status: request.status },
  }),
  { session }
);

async function activeMds(session) {
  return User.find({ isActive: { $ne: false }, isDeleted: { $ne: true }, systemMemberships: { $elemMatch: { system: 'COMMERCIAL', role: MD, isActive: true } } })
    .select('_id').session(session).lean();
}

const DECISION_TEXT = {
  approved: { en: 'approved', ar: 'تمت الموافقة على' },
  rejected: { en: 'rejected', ar: 'تم رفض' },
  stale: { en: 'no longer valid', ar: 'لم يعد صالحاً' },
};
async function notifyRequester(request, outcome, session) {
  const what = DECISION_TEXT[outcome];
  await notify({
    users: [request.requestedBy],
    type: `commercial.gp.${outcome}`,
    title: { en: `GP request ${what.en} - ${request.dealNumber || ''}`, ar: `${what.ar} طلب هامش الربح - ${request.dealNumber || ''}` },
    body: { en: `${pctText(request.requestedGpPct)} GP, revision ${request.revisionNumber}. ${request.comment || ''}`.trim(), ar: `هامش ربح ${pctText(request.requestedGpPct)}، النسخة ${request.revisionNumber}. ${request.comment || ''}`.trim() },
    entity: NOTIFY_ENTITY, entityId: request.project, eventKey: `gp-request:${request._id}:${outcome}`,
  }, { session });
}

/** Ends a pending request that no longer matches its revision. */
async function markStale(request, reason, { user, role, session }) {
  const stale = await GpRequest.findOneAndUpdate(
    { _id: request._id, status: { $in: ['pending', 'approved'] } },
    { $set: { status: 'stale', comment: reason, decidedAt: new Date(), decidedBy: null, decidedByName: null } },
    { new: true, session }
  );
  await auditRequest(stale, { user, role, action: 'stale', reason }, session);
  await notifyRequester(stale, 'stale', session);
}

/** Refuses while a request that still matches its revision is waiting; returns an outdated one, if any. */
async function assertNoLiveRequest(revision, { session = null } = {}) {
  const open = await GpRequest.findOne({ revision: revision._id, optionKey: liveKey(revision), status: 'pending' }).session(session);
  if (!open) return null;
  const { reason } = await checkRequest(open, { session });
  if (!reason) throw new ApiError(`A GP request for ${pctText(open.requestedGpPct)} is already waiting for the Managing Director. It must be decided or withdrawn first.`, 409);
  return { open, reason };
}

/** One open request per option: an outdated one is closed here, a live one refuses the change. */
async function assertNoOpenRequest(revision, { user, role, session }) {
  const outdated = await assertNoLiveRequest(revision, { session });
  if (outdated) await markStale(outdated.open, outdated.reason, { user, role, session });
}

function serialize(r, { userId, roles, outdated = null }) {
  const mine = String(r.requestedBy) === String(userId);
  const pending = r.status === 'pending';
  return {
    _id: r._id, status: r.status, optionKey: r.optionKey, revisionNumber: r.revisionNumber, submittedAt: r.submittedAt, requestedByName: r.requestedByName,
    note: r.note || '', requestedGpPct: r.requestedGpPct, currentGpPct: r.currentGpPct, currentPrice: r.currentPrice, requestedPrice: r.requestedPrice,
    priceDifference: r.priceDifference, totalCost: r.totalCost, decidedByName: r.decidedByName, decidedAt: r.decidedAt, comment: r.comment,
    outdated, canDecide: pending && !mine && roles.includes(MD), canWithdraw: pending && mine,
  };
}

async function requestsOf(filter, ctx) {
  const rows = await GpRequest.find(filter).sort({ submittedAt: -1 }).lean();
  const out = [];
  for (const r of rows) {
    // eslint-disable-next-line no-await-in-loop
    const outdated = r.status === 'pending' ? (await checkInScope(r)).reason || null : null;
    out.push(serialize(r, { ...ctx, outdated }));
  }
  return out;
}

/** The card: current figures, the active adjustment, requests and what this user may do. */
async function getAdjustment(revisionId, { userId, roles = [] }) {
  await categoryRegistry.load();
  const revision = await CommercialRevision.findById(revisionId).populate({ path: 'project', select: 'outcome archived dealNumber' });
  if (!revision) throw new ApiError('Deal Engine revision not found.', 404);
  const key = liveKey(revision);
  if (currentOptionKey() && currentOptionKey() !== key) throw new ApiError(`Option ${currentOptionKey()} not found on this revision.`, 404);
  let blockedReason = null;
  try {
    await assertProjectActive(revision.project._id, 'changed');
    await adjustableRevision(revision._id);
    if (!(revision.pricing?.cogs > 0 && revision.pricing?.netExclVat > 0)) blockedReason = 'Price the BOQ lines before adjusting the GP.';
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
    blockedReason = err.message;
  }
  const base = {
    revisionId: revision._id, revisionNumber: revision.revisionNumber, optionKey: key, directMinGpPct: GP_DIRECT_MIN, blockedReason,
    canAdjust: !blockedReason && roles.some(r => GP_ADJUST_ROLES.includes(r)), canDecide: roles.includes(MD),
  };
  if (!canSeePricing(roles)) return { ...base, figures: null, adjustment: null, openRequest: null, requests: [] };

  const p = revision.pricing || {};
  const levers = revision.pricingConfigApplied?.levers || {};
  const active = hasTarget(levers) && !!levers.gpRule;
  const approval = active ? levers.gpApproval : null;
  const requests = await requestsOf({ revision: revision._id, optionKey: key }, { userId, roles });
  return {
    ...base,
    figures: p.netExclVat > 0 ? { totalCost: p.cogs, currentPrice: p.netExclVat, currentGpPct: (p.netExclVat - p.cogs) / p.netExclVat, vatPct: p.vatPct } : null,
    adjustment: {
      active, targetGpPct: active && levers.targetMode === 'gp' ? levers.targetGpPct : null,
      approval: approval ? { gpPct: approval.gpPct, byName: approval.byName, at: approval.at } : null,
      problem: gpApprovalProblem({ pricing: p, pricingConfigApplied: revision.pricingConfigApplied }),
    },
    openRequest: requests.find(r => r.status === 'pending') || null,
    requests: requests.filter(r => r.status !== 'pending'),
  };
}

function assertAdjuster(roles) {
  if (!roles.some(r => GP_ADJUST_ROLES.includes(r))) throw new ApiError('The overall GP is adjusted by the Sales and Commercial Director or the MD.', 403);
}

/** What a GP target would give. Saves nothing. */
async function previewAdjustment(revisionId, { gpPct }, { roles = [] }) {
  assertAdjuster(roles);
  const revision = await adjustableRevision(revisionId);
  const { figures } = await gpTargetFor(revision, gpPct);
  return { figures: { ...figures, needsApproval: !roles.includes(MD) && figures.needsApproval, belowMinimum: figures.needsApproval } };
}

async function createRequest(revision, figures, { note, user, roles, session }) {
  const mds = (await activeMds(session)).filter(m => String(m._id) !== String(user._id));
  if (!mds.length) throw new ApiError('There is no active Managing Director to approve this request. Ask your administrator to assign the role.', 400);
  const key = liveKey(revision);
  const role = roles.find(r => GP_ADJUST_ROLES.includes(r));
  const [request] = await GpRequest.create([{
    project: revision.project._id, revision: revision._id, revisionNumber: revision.revisionNumber, optionKey: key, dealNumber: revision.project.dealNumber || revision.project.projectCode,
    requestedBy: user._id, requestedByName: user.name, requestedByRole: role, note: String(note || '').trim().slice(0, 1000),
    requestedGpPct: figures.targetGpPct, currentGpPct: figures.currentGpPct, currentPrice: figures.currentPrice, requestedPrice: figures.adjustedPrice,
    priceDifference: figures.priceDifference, totalCost: figures.totalCost, basis: basisOf(revision, key),
  }], { session });
  await auditRequest(request, { user, role, action: 'requested', reason: request.note || null }, session);
  await notify({
    users: mds,
    type: 'commercial.gp.requested',
    title: { en: `GP approval needed - ${request.dealNumber || ''}`, ar: `مطلوب اعتماد هامش الربح - ${request.dealNumber || ''}` },
    body: { en: `${user.name} requests ${pctText(request.requestedGpPct)} GP (now ${pctText(request.currentGpPct)}).`, ar: `يطلب ${user.name} هامش ربح ${pctText(request.requestedGpPct)} (الحالي ${pctText(request.currentGpPct)}).` },
    entity: NOTIFY_ENTITY, entityId: request.project, eventKey: `gp-request:${request._id}:requested`,
  }, { session });
  return request;
}

/** Reprices in the caller's transaction and audits it. `after` finishes once the transaction committed. */
async function applyTarget(revision, gpPct, { gpApproval, action, user, roles, role, reason, session }) {
  const before = currentFigures(revision);
  const result = await setGpTarget(revision, gpPct, { gpApproval: gpApproval && { ...gpApproval, cost: revision.pricing.cogs }, session, roles, userId: user._id, userName: user.name });
  const after = currentFigures(revision);
  await auditService.record(auditEntry({ user, role, revision, action, before, after: { ...after, targetGpPct: gpPct, optionKey: liveKey(revision) }, reason }), { session });
  return { revision, result, before, after };
}

async function finishApply({ revision, result, before, after }, user) {
  await afterReprice(revision, result);
  await recordHistory(revision.project._id, [{ field: 'targetNetPrice', from: before.netExclVat, to: after.netExclVat }], { userId: user._id, userName: user.name });
  return { revisionNumber: revision.revisionNumber, recalcSummary: revision.$locals.recalcSummary };
}

/** The MD, or a target of 35% and more, is applied at once; anything else becomes a request. */
async function submitAdjustment(revisionId, { gpPct, note, expectedCalculatedAt } = {}, { user, roles = [] }) {
  assertAdjuster(roles);
  const isMd = roles.includes(MD);
  const role = isMd ? MD : 'commercial_director';
  let outcome;
  try {
    outcome = await inTransaction(async session => {
      const revision = await adjustableRevision(revisionId, { session });
      if (expectedCalculatedAt && revision.lastCalculatedAt && new Date(expectedCalculatedAt).getTime() !== new Date(revision.lastCalculatedAt).getTime()) {
        throw new ApiError('This revision was recalculated after you opened it - refresh and review the new figures.', 409);
      }
      const { figures } = await gpTargetFor(revision, gpPct);
      await assertNoOpenRequest(revision, { user, role, session });
      const target = figures.targetGpPct;
      if (!isMd && needsGpApproval(target)) return { request: await createRequest(revision, figures, { note, user, roles, session }) };
      const gpApproval = needsGpApproval(target) ? { gpPct: target, by: user._id, byName: user.name, at: new Date(), requestId: null } : null;
      return { applied: await applyTarget(revision, target, { gpApproval, action: 'applied', user, roles, role, reason: String(note || '').trim() || null, session }) };
    });
  } catch (err) {
    if (err?.code === 11000) throw new ApiError('A GP request is already waiting for the Managing Director. It must be decided or withdrawn first.', 409);
    throw err;
  }
  if (outcome.request) return { applied: false, request: serialize(outcome.request, { userId: user._id, roles }) };
  return { applied: true, revision: await finishApply(outcome.applied, user) };
}

async function loadRequest(requestId, session = null) {
  const request = mongoose.Types.ObjectId.isValid(String(requestId)) ? await GpRequest.findById(requestId).session(session) : null;
  if (!request) throw new ApiError('GP request not found.', 404);
  return request;
}

/** Atomic: only a pending request changes status, so a second decision finds nothing to take. */
async function claim(request, set, session) {
  const claimed = await GpRequest.findOneAndUpdate({ _id: request._id, status: 'pending' }, { $set: set }, { new: true, session });
  if (!claimed) throw new ApiError('This GP request has already been decided or withdrawn - refresh the page.', 409);
  return claimed;
}

async function decideRequest(requestId, { status, comment } = {}, { user, roles = [] }) {
  if (!roles.includes(MD)) throw new ApiError('Only the Managing Director decides a GP request.', 403);
  if (!['approved', 'rejected'].includes(status)) throw new ApiError('Status must be approved or rejected.', 400);
  const note = String(comment || '').trim().slice(0, 1000);
  if (status === 'rejected' && !note) throw new ApiError('Give the reason for rejecting the request.', 400);
  const found = await loadRequest(requestId);
  if (String(found.requestedBy) === String(user._id)) throw new ApiError('You cannot decide your own request.', 403);
  await assertProjectActive(found.project, 'approved');
  const decision = { status, comment: note || null, decidedBy: user._id, decidedByName: user.name, decidedAt: new Date() };

  // The request's own option, whatever the URL says.
  const outcome = await runInOptionScope(found.optionKey, () => inTransaction(async session => {
    const request = await claim(found, decision, session);
    if (status === 'rejected') {
      await auditRequest(request, { user, role: MD, action: 'rejected', reason: note }, session);
      await notifyRequester(request, 'rejected', session);
      return { request };
    }
    const { revision, reason } = await checkRequest(request, { session });
    if (reason) {
      await markStale(request, reason, { user, role: MD, session });
      return { stale: reason };
    }
    const gpApproval = { gpPct: request.requestedGpPct, by: user._id, byName: user.name, at: request.decidedAt, requestId: request._id };
    const applied = await applyTarget(revision, request.requestedGpPct, { gpApproval, action: 'approved', user, roles, role: MD, reason: note || null, session });
    await notifyRequester(request, 'approved', session);
    return { request, applied };
  }));

  if (outcome.stale) throw new ApiError(`This request can no longer be approved: ${outcome.stale} Nothing was changed - ask for a new request.`, 409);
  const revision = outcome.applied ? await finishApply(outcome.applied, user) : null;
  return { request: serialize(outcome.request, { userId: user._id, roles }), revision };
}

async function withdrawRequest(requestId, { user, roles = [] }) {
  const found = await loadRequest(requestId);
  if (String(found.requestedBy) !== String(user._id)) throw new ApiError('Only the person who made the request can withdraw it.', 403);
  await assertProjectActive(found.project, 'changed');
  const request = await inTransaction(async session => {
    const withdrawn = await claim(found, { status: 'withdrawn', decidedBy: user._id, decidedByName: user.name, decidedAt: new Date() }, session);
    await auditRequest(withdrawn, { user, role: withdrawn.requestedByRole, action: 'withdrawn' }, session);
    return withdrawn;
  });
  return { request: serialize(request, { userId: user._id, roles }) };
}

/** Approval tasks: the live GP requests on these open deals' current revisions, for the MD. */
async function listGpTasks({ userId, roles = [], projects }) {
  if (!roles.includes(MD)) return [];
  const byRevision = new Map(projects.map(p => [String(p.currentRevision), p]));
  const requests = await GpRequest.find({ status: 'pending', revision: { $in: [...byRevision.keys()] }, requestedBy: { $ne: userId } }).sort({ submittedAt: -1 }).lean();
  const tasks = [];
  for (const r of requests) {
    // eslint-disable-next-line no-await-in-loop
    if ((await checkInScope(r)).reason) continue;
    const project = byRevision.get(String(r.revision));
    tasks.push({
      kind: 'gp', requestId: r._id, optionKey: r.optionKey,
      projectId: project._id, revisionId: r.revision, revisionNumber: r.revisionNumber,
      dealNumber: project.dealNumber || null, projectCode: project.projectCode || null, projectName: project.name,
      customerName: project.customer?.name || null, category: project.category,
      stage: 'GP', apiStage: 'GP', stageLabel: 'Overall GP adjustment', requestedAction: 'Approve or reject the GP request',
      assignedRole: MD, assignedRoleLabel: roleLabel(MD), stageApprovers: roleLabel(MD),
      submittedAt: r.submittedAt, status: 'Pending', workflowStatus: 'Awaiting the Managing Director',
      currentGpPct: r.currentGpPct, requestedGpPct: r.requestedGpPct, currentPrice: r.currentPrice, requestedPrice: r.requestedPrice,
    });
  }
  return tasks;
}

/** The Approvals tab: this revision's GP requests. Figures, notes and comments for the pricing roles only. */
async function listGpRequests(revisionId, { userId, roles = [] }) {
  const rows = await requestsOf({ revision: revisionId }, { userId, roles });
  if (canSeePricing(roles)) return rows;
  return rows.map(({ _id, status, optionKey, revisionNumber, submittedAt, requestedByName }) => ({ _id, status, optionKey, revisionNumber, submittedAt, requestedByName }));
}

module.exports = { assertNoLiveRequest, getAdjustment, previewAdjustment, submitAdjustment, decideRequest, withdrawRequest, listGpTasks, listGpRequests };
