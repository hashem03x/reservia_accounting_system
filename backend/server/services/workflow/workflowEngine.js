const mongoose = require('mongoose');
const WorkflowDefinition = require('../../models/workflow/workflowDefinitionModel');
const WorkflowInstance = require('../../models/workflow/workflowInstanceModel');
const WorkflowHistory = require('../../models/workflow/workflowHistoryModel');
const Notification = require('../../models/system/notificationModel');
const AuditLog = require('../../models/system/auditLogModel');
const Attachment = require('../../models/system/attachmentModel');
const User = require('../../models/userModel');
const ApiError = require('../../utils/apiError');
const auditService = require('../system/auditService');
const { notify } = require('../system/notificationService');
const { getNextOrderNumber } = require('../shared/orderNumberService');
const { MODULES, moduleOf, sanitizeDraft, validateDraft, missingRequired } = require('./workflowModules');
const { STAGE_ACTIONS, OPEN_STATUSES } = require('./workflowConstants');
const { activeDefinition } = require('./workflowDefinitionService');
const access = require('./workflowAccess');

// Moves documents through their workflow. Every change - whatever the action - goes through `act`:
//   1. one MongoDB transaction;
//   2. the document is claimed first by its revision, so of two simultaneous requests exactly one wins
//      and the other is told to refresh (no double completion, approval or posting);
//   3. the server decides what the caller may do from the stored state and the version the document is
//      on - the client names an action and the revision it saw, never a stage to jump to (a Return's
//      destination is checked against the stages before the current one);
//   4. the history row, notifications and - for Post - the real document with all its accounting are
//      written in the same transaction.

const { idOf, stageOf, pathOf } = access;
const MODELS = [WorkflowDefinition, WorkflowInstance, WorkflowHistory, Notification, AuditLog, Attachment];

// Collections and indexes must exist before a transaction writes to them.
let ready = null;
const ensureReady = () => {
  if (!ready) {
    ready = Promise.all(MODELS.map(M => M.createCollection().catch(() => {}).then(() => M.init()))).catch(err => {
      ready = null;
      throw err;
    });
  }
  return ready;
};

async function inTransaction(work) {
  await ensureReady();
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } finally {
    session.endSession();
  }
}

const text = (value, max = 2000) => (value === undefined || value === null ? null : String(value).trim().slice(0, max) || null);
const requireId = id => {
  if (!mongoose.Types.ObjectId.isValid(String(id || ''))) throw new ApiError('Invalid workflow document id.', 400);
  return String(id);
};
const STALE = 'Somebody else changed this document in the meantime. Refresh the page and try again.';

// ------------------------------------------------------------------ building blocks

/** The document's input: its draft, or the real document once a Purchase Order exists. */
async function readData(instance, session = null) {
  const { linked } = MODULES[instance.module];
  if (linked && instance.documentId) return (await linked.read(instance.documentId, session)) || {};
  return instance.draft || {};
}

async function refreshSummary(instance, data) {
  const { summary } = await MODULES[instance.module].describe(data);
  instance.summary = { ...summary, date: summary.date && !Number.isNaN(new Date(summary.date).getTime()) ? new Date(summary.date) : null };
}

const scalar = v => (v === null || ['string', 'number', 'boolean'].includes(typeof v) ? v : undefined);
/** Which top-level fields an edit changed; values are kept for plain fields only. */
function changedFields(before, after) {
  return [...new Set([...Object.keys(before || {}), ...Object.keys(after || {})])]
    .filter(k => JSON.stringify(before?.[k] ?? null) !== JSON.stringify(after?.[k] ?? null))
    .map(field => ({ field, from: scalar(before?.[field] ?? null), to: scalar(after?.[field] ?? null) }));
}

function log(instance, definition, { action, user, from = null, to = null, comment = null, requestId, metadata = null }, session) {
  return WorkflowHistory.create(
    [
      {
        instance: instance._id,
        module: instance.module,
        documentType: instance.documentType,
        documentId: instance.documentId,
        action,
        fromStage: from,
        toStage: to,
        fromStageName: stageOf(definition, from)?.name || null,
        toStageName: stageOf(definition, to)?.name || null,
        performedBy: user?._id || null,
        performedByName: user?.name || null,
        performedByRole: user?.role || null,
        comment,
        requestId: requestId || undefined,
        metadata,
      },
    ],
    { session }
  );
}

/** Places the document at `stage` and copies what the dashboard filters on. */
function enterStage(instance, definition, stage, status, now) {
  instance.currentStage = stage.code;
  instance.stageName = stage.name;
  instance.stageEnteredAt = now;
  instance.stageNeedsApproval = stage.approvalRequired && !stage.isPosting;
  instance.stageIsPosting = stage.isPosting;
  instance.stageBlocksCreator = stage.approvalRequired && stage.blockCreator;
  instance.pending = stage.access.map(a => ({ key: access.accessKey(a), actions: a.actions }));
  instance.viewerKeys = access.viewerKeysOf(definition);
  instance.assignee = null;
  instance.status = status;
  instance.statusBeforePark = null;
  instance.parkedBy = null;
  instance.parkedAt = null;
  const row = instance.progress.find(p => p.stage === stage.code);
  Object.assign(row, { state: 'current', enteredAt: now, finishedAt: null, by: null, action: null, comment: null });
}

const finishStage = (instance, state, { user, action, comment, now }) => Object.assign(instance.progress.find(p => p.stage === instance.currentStage), { state, finishedAt: now, by: user._id, action, comment });

const moneyText = s => `${(Number(s.amount) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${s.currency || 'EGP'}`;

const MESSAGES = {
  stage: { en: n => `Waiting for you: ${n}`, ar: n => `بانتظارك: ${n}` },
  approval: { en: n => `Approval needed: ${n}`, ar: n => `مطلوب اعتماد: ${n}` },
  ready: { en: n => `Ready for posting: ${n}`, ar: n => `جاهز للترحيل: ${n}` },
  returned: { en: n => `Returned for changes: ${n}`, ar: n => `أُعيد للتعديل: ${n}` },
  rejected: { en: n => `Rejected: ${n}`, ar: n => `مرفوض: ${n}` },
  approved: { en: n => `Approved: ${n}`, ar: n => `تم الاعتماد: ${n}` },
  parked: { en: n => `Parked: ${n}`, ar: n => `تم التعليق: ${n}` },
  assigned: { en: n => `Assigned to you: ${n}`, ar: n => `أُسند إليك: ${n}` },
  posted: { en: n => `Posted: ${n}`, ar: n => `تم الترحيل: ${n}` },
  cancelled: { en: n => `Cancelled: ${n}`, ar: n => `أُلغي: ${n}` },
};

/** Tells `users` (never the person acting, never anyone twice for the same change). */
async function tell(instance, definition, kind, users, { actor, comment, told }, session) {
  const recipients = users.map(u => idOf(u)).filter(u => u && u !== idOf(actor) && !told.has(u));
  recipients.forEach(u => told.add(u));
  const m = MODULES[instance.module].singular;
  const stage = stageOf(definition, instance.currentStage);
  const tail = [instance.summary?.partyName, moneyText(instance.summary || {})].filter(Boolean).join(' - ');
  await notify(
    {
      users: recipients,
      type: `workflow.${kind}`,
      title: { en: MESSAGES[kind].en(instance.number), ar: MESSAGES[kind].ar(instance.number) },
      body: { en: `${m.en} - ${tail} - ${stage.name}${comment ? `: ${comment}` : ''}`, ar: `${m.ar} - ${tail} - ${stage.nameAr || stage.name}${comment ? `: ${comment}` : ''}` },
      entity: 'WorkflowInstance',
      entityId: instance._id,
      eventKey: `wf:${instance._id}:${instance.revision}`,
    },
    { session }
  );
}

async function tellStage(instance, definition, options, session) {
  const stage = stageOf(definition, instance.currentStage);
  const kind = stage.isPosting ? 'ready' : stage.approvalRequired ? 'approval' : 'stage';
  const users = await access.usersForStage(stage, instance.module, [stage.isPosting ? 'post' : stage.approvalRequired ? 'approve' : 'complete'], { session });
  await tell(instance, definition, kind, users.filter(u => !(stage.approvalRequired && stage.blockCreator && idOf(u) === idOf(instance.createdBy))), options, session);
}

async function creatorOf(instance, fallback, session = null) {
  return (instance.createdBy && (await User.findById(instance.createdBy).session(session))) || fallback;
}

/** Everything that must be true before the document may leave a stage, as field errors. */
async function assertComplete(instance, definition, data, creator, session) {
  const stage = stageOf(definition, instance.currentStage);
  const attachments = (stage.requiredFields || []).includes('attachments') ? await Attachment.countDocuments({ ownerType: 'WorkflowInstance', owner: instance._id }).session(session) : 0;
  const errors = [...(await validateDraft(instance.module, data, creator)), ...missingRequired(instance.module, stage, data, attachments)];
  if (errors.length) throw new ApiError(errors.map(e => e.message).slice(0, 5).join(' '), 400, { validationErrors: errors });
}

/** Writes an edit to the draft (or to the linked Purchase Order) and records what changed. */
async function applyEdit(instance, definition, user, input, session, { requestId, alwaysLog = false } = {}) {
  const { linked } = MODULES[instance.module];
  const before = await readData(instance, session);
  const data = sanitizeDraft(instance.module, input);
  if (linked && instance.documentId) {
    const errors = await validateDraft(instance.module, { ...before, ...data }, await creatorOf(instance, user, session));
    if (errors.length) throw new ApiError(errors.map(e => e.message).slice(0, 5).join(' '), 400, { validationErrors: errors });
    await linked.update(instance.documentId, data, { session });
  } else {
    instance.draft = data;
    instance.markModified('draft');
  }
  const after = await readData(instance, session);
  await refreshSummary(instance, after);
  const changes = changedFields(before, after);
  if (changes.length || alwaysLog) await log(instance, definition, { action: 'edited', user, from: instance.currentStage, to: instance.currentStage, requestId, metadata: { changes } }, session);
  return after;
}

// ------------------------------------------------------------------ the actions

const ACTIONS = {
  async park({ instance, definition, user, comment, requestId, session, now, told }) {
    instance.statusBeforePark = instance.status;
    instance.status = 'parked';
    instance.parkedBy = user._id;
    instance.parkedAt = now;
    await log(instance, definition, { action: 'parked', user, from: instance.currentStage, to: instance.currentStage, comment, requestId }, session);
    await tell(instance, definition, 'parked', [instance.createdBy, instance.assignee], { actor: user, comment, told }, session);
  },

  async resume({ instance, definition, user, comment, requestId, session }) {
    instance.status = instance.statusBeforePark || 'active';
    instance.statusBeforePark = null;
    instance.parkedBy = null;
    instance.parkedAt = null;
    await log(instance, definition, { action: 'resumed', user, from: instance.currentStage, to: instance.currentStage, comment, requestId }, session);
  },

  complete: args => advance(args, 'completed'),
  approve: args => advance(args, 'approved'),

  async reject(args) {
    const { definition, instance, comment } = args;
    if (!comment) throw new ApiError('Give the reason for the rejection.', 400);
    const path = pathOf(definition);
    const index = path.findIndex(s => s.code === instance.currentStage);
    const configured = path.findIndex(s => s.code === stageOf(definition, instance.currentStage).rejectTo);
    const target = configured >= 0 && configured < index ? path[configured] : path[index - 1];
    return sendBack(args, target, 'rejected');
  },

  async return(args) {
    const { definition, instance, comment, toStage } = args;
    if (!comment) throw new ApiError('Give the reason for returning the document.', 400);
    const path = pathOf(definition);
    const index = path.findIndex(s => s.code === instance.currentStage);
    const target = path.slice(0, index).find(s => s.code === toStage);
    if (!target) throw new ApiError('Choose which earlier stage to return the document to.', 400);
    return sendBack(args, target, 'returned');
  },

  async reassign({ instance, definition, user, comment, requestId, assignee, session, told }) {
    const stage = stageOf(definition, instance.currentStage);
    if (!assignee) {
      instance.assignee = null;
      await log(instance, definition, { action: 'reassigned', user, from: stage.code, to: stage.code, comment, requestId, metadata: { assignee: null } }, session);
      return;
    }
    // Only people the stage already names: reassigning never gives anybody new rights.
    const eligible = await access.usersForStage(stage, instance.module, STAGE_ACTIONS.filter(a => a !== 'view'), { session });
    const person = eligible.find(u => idOf(u) === idOf(assignee));
    if (!person) throw new ApiError(`That person has no role at the stage "${stage.name}".`, 400);
    instance.assignee = person._id;
    await log(instance, definition, { action: 'reassigned', user, from: stage.code, to: stage.code, comment, requestId, metadata: { assignee: String(person._id), assigneeName: person.name } }, session);
    await tell(instance, definition, 'assigned', [person], { actor: user, comment, told }, session);
  },

  async cancel({ instance, definition, user, comment, requestId, session, now, after, told }) {
    if (!comment) throw new ApiError('Give the reason for cancelling the document.', 400);
    const { linked } = MODULES[instance.module];
    if (linked && instance.documentId) {
      const doc = await linked.cancel(instance.documentId, { session });
      after.push(() => linked.afterCancel(doc));
    }
    finishStage(instance, 'rejected', { user, action: 'cancelled', comment, now });
    instance.status = 'cancelled';
    instance.completedAt = now;
    instance.pending = [];
    instance.assignee = null;
    await log(instance, definition, { action: 'cancelled', user, from: instance.currentStage, comment, requestId }, session);
    await tell(instance, definition, 'cancelled', [instance.createdBy], { actor: user, comment, told }, session);
  },

  async post({ instance, definition, user, comment, requestId, session, now, told }) {
    const m = MODULES[instance.module];
    // Every stage before this one must be finished - checked here even though nothing can skip one.
    const open = pathOf(definition).filter(s => !s.isPosting && instance.progress.find(p => p.stage === s.code)?.state !== 'completed');
    if (open.length) throw new ApiError(`Not every stage is complete yet: ${open.map(s => s.name).join(', ')}.`, 409);
    if (instance.postedAt || (!m.linked && instance.documentId)) throw new ApiError('This document is already posted.', 409);

    const data = await readData(instance, session);
    const creator = await creatorOf(instance, user, session);
    await assertComplete(instance, definition, data, creator, session);
    const posted = await m.post(data, { user, creator, session, instance });

    instance.documentType = m.documentType;
    instance.documentId = posted.documentId;
    instance.documentNumber = posted.documentNumber || null;
    instance.journalEntries = posted.journalEntries;
    instance.postedAt = now;
    instance.postedBy = user._id;
    instance.completedAt = now;
    instance.status = 'posted';
    instance.pending = [];
    instance.assignee = null;
    instance.lastPostError = { message: null, at: null };
    finishStage(instance, 'completed', { user, action: 'posted', comment, now });
    markDone(instance, user);
    // The supporting files go with the document, to where its own page shows them.
    if (m.attachmentsMoveTo) await Attachment.updateMany({ ownerType: 'WorkflowInstance', owner: instance._id }, { $set: { ownerType: m.attachmentsMoveTo, owner: posted.documentId } }, { session });

    const metadata = { documentNumber: instance.documentNumber, journalEntries: posted.journalEntries.map(String), amount: instance.summary.amount, currency: instance.summary.currency };
    await log(instance, definition, { action: 'posted', user, from: instance.currentStage, comment, requestId, metadata }, session);
    await auditService.record({ user, role: user.role, module: 'ERP', entity: m.documentType, entityId: posted.documentId, entityLabel: instance.documentNumber || instance.number, action: 'workflow.post', before: null, after: { workflow: instance.number, version: instance.definitionVersion, ...metadata } }, { session });
    await tell(instance, definition, 'posted', [instance.createdBy, ...instance.completedBy], { actor: user, comment, told }, session);
  },
};

const markDone = (instance, user) => {
  if (!instance.completedBy.some(u => idOf(u) === idOf(user))) instance.completedBy.push(user._id);
};

async function advance({ instance, definition, user, comment, requestId, session, now, told }, done) {
  const m = MODULES[instance.module];
  const path = pathOf(definition);
  const index = path.findIndex(s => s.code === instance.currentStage);
  const next = path[index + 1];
  if (index < 0 || !next) throw new ApiError('The workflow has no stage after this one.', 409);
  const data = await readData(instance, session);
  const creator = await creatorOf(instance, user, session);
  await assertComplete(instance, definition, data, creator, session);

  // A Purchase Order becomes a real draft when its first stage is completed.
  if (m.linked && !instance.documentId) {
    const created = await m.linked.create(data, { creator, session });
    instance.documentType = m.documentType;
    instance.documentId = created.documentId;
    instance.documentNumber = created.documentNumber;
    instance.draft = null;
  }
  const from = instance.currentStage;
  finishStage(instance, 'completed', { user, action: done, comment, now });
  markDone(instance, user);
  enterStage(instance, definition, next, 'active', now);
  await refreshSummary(instance, data);
  await log(instance, definition, { action: done, user, from, to: next.code, comment, requestId }, session);
  await tellStage(instance, definition, { actor: user, comment: null, told }, session);
  if (done === 'approved') await tell(instance, definition, 'approved', [instance.createdBy], { actor: user, comment, told }, session);
}

async function sendBack({ instance, definition, user, comment, requestId, session, now, told }, target, how) {
  const path = pathOf(definition);
  const from = instance.currentStage;
  const start = path.indexOf(target);
  const end = path.findIndex(s => s.code === from);
  const lastDoneBy = instance.progress.find(p => p.stage === target.code)?.by;
  // The stages in between have to be done again; what happened in them stays in the history.
  for (const s of path.slice(start + 1, end)) Object.assign(instance.progress.find(p => p.stage === s.code), { state: 'pending', enteredAt: null, finishedAt: null, by: null, action: null, comment: null });
  finishStage(instance, how, { user, action: how, comment, now });
  enterStage(instance, definition, target, how, now);
  await log(instance, definition, { action: how, user, from, to: target.code, comment, requestId }, session);
  const people = await access.usersForStage(target, instance.module, ['edit', 'complete', 'approve'], { session });
  await tell(instance, definition, how, [lastDoneBy, instance.createdBy, ...people], { actor: user, comment, told }, session);
}

/**
 * Performs one action on a document. `revision` is the state the caller was looking at; `requestId`
 * makes a retried request return the first one's result instead of acting again. `data` (Park,
 * Complete and Save) is an edit made together with the action.
 */
async function act(instanceId, action, { user, comment, toStage, assignee, revision, requestId, data }) {
  requireId(instanceId);
  if (action !== 'save' && !ACTIONS[action]) throw new ApiError('Unknown workflow action.', 400);
  if (!Number.isInteger(revision) || revision < 0) throw new ApiError('Say which revision of the document this is about.', 400);
  if (requestId !== undefined && !/^[\w:-]{8,100}$/.test(String(requestId))) throw new ApiError('Invalid request id.', 400);
  const note = text(comment);
  const after = [];
  try {
    const result = await inTransaction(async session => {
      after.length = 0; // a retried transaction starts over
      if (requestId && (await WorkflowHistory.exists({ instance: instanceId, requestId }).session(session))) return WorkflowInstance.findById(instanceId).session(session);

      const seen = await WorkflowInstance.findById(instanceId).session(session);
      if (!seen || !access.canView(user, seen)) throw new ApiError('Workflow document not found.', 404);
      const definition = await WorkflowDefinition.findById(seen.definition).session(session);
      if (seen.revision !== revision) throw new ApiError(STALE, 409);
      const allowed = access.evaluateActions(user, seen, definition);
      const check = name => {
        if (allowed[name] !== true) throw new ApiError(allowed[name].message, allowed[name].status);
      };
      check(action === 'save' ? 'edit' : action);
      if (data !== undefined && action !== 'save') {
        if (!['park', 'complete', 'approve'].includes(action)) throw new ApiError('This action cannot change the document.', 400);
        check('edit');
      }

      const instance = await WorkflowInstance.findOneAndUpdate({ _id: instanceId, revision }, { $inc: { revision: 1 } }, { new: true, session });
      if (!instance) throw new ApiError(STALE, 409);
      const now = new Date();
      instance.lastActivityAt = now;
      if (action === 'save') await applyEdit(instance, definition, user, data || {}, session, { requestId, alwaysLog: true });
      else {
        if (data !== undefined) await applyEdit(instance, definition, user, data, session);
        await ACTIONS[action]({ instance, definition, user, comment: note, toStage, assignee, requestId, session, now, after, told: new Set() });
      }
      await instance.save({ session });
      return instance;
    });
    for (const step of after) await step(); // eslint-disable-line no-await-in-loop
    return result;
  } catch (err) {
    throw await describeFailure(err, action, instanceId, user);
  }
}

/** Model refusals become plain 400s; a failed Post is recorded (it changed nothing else). */
async function describeFailure(err, action, instanceId, user) {
  let error = err;
  if (err.name === 'ValidationError') error = new ApiError(Object.values(err.errors || {}).map(e => e.message).join(' ') || err.message, 400);
  else if (err instanceof ApiError && !err.statusCode) error = new ApiError(err.message, 400, err.details);
  else if (err.code === 11000) error = new ApiError(STALE, 409);
  else if (!(err instanceof ApiError)) {
    // The existing services refuse some things with a plain Error (e.g. a Purchase Order amount guard).
    const refusal = err.constructor === Error;
    if (!refusal) console.error('Workflow action failed:', err); // eslint-disable-line no-console
    error = new ApiError(refusal ? err.message : 'The action could not be completed. Nothing was changed.', refusal ? 400 : 500);
  }
  if (action === 'post' && ![403, 404, 409].includes(error.statusCode)) {
    const message = text(error.message, 500);
    try {
      const instance = await WorkflowInstance.findOneAndUpdate({ _id: instanceId, status: { $in: OPEN_STATUSES } }, { $set: { lastPostError: { message, at: new Date() } } }, { new: true });
      if (instance) await log(instance, await WorkflowDefinition.findById(instance.definition), { action: 'post_failed', user, from: instance.currentStage, to: instance.currentStage, comment: message });
    } catch (e) {
      console.error('Could not record the failed posting:', e.message); // eslint-disable-line no-console
    }
  }
  return error;
}

// ------------------------------------------------------------------ starting

async function nextNumber(moduleKey, session) {
  const seq = await getNextOrderNumber(`workflow:${moduleKey}`, 1, 999999999, session);
  return `${MODULES[moduleKey].numberPrefix}-${String(Number(seq)).padStart(6, '0')}`;
}

function newInstance(moduleKey, definition, number, creatorId, extra = {}) {
  const path = pathOf(definition);
  const now = new Date();
  const instance = new WorkflowInstance({
    number,
    module: moduleKey,
    definition: definition._id,
    definitionVersion: definition.version,
    currentStage: path[0].code,
    stageEnteredAt: now,
    progress: path.map(s => ({ stage: s.code })),
    createdBy: creatorId,
    startedAt: now,
    lastActivityAt: now,
    ...extra,
  });
  enterStage(instance, definition, path[0], 'active', now);
  return instance;
}

/** Enters a new document: saved, saved and parked, or saved and completed, in one transaction. */
async function start({ module: moduleKey, data, action = 'save', comment, requestId }, user) {
  const m = moduleOf(moduleKey);
  if (!m) throw new ApiError('Unknown module.', 400);
  if (!['save', 'park', 'complete'].includes(action)) throw new ApiError('A new document can be saved, parked or completed.', 400);
  if (!requestId || !/^[\w:-]{8,100}$/.test(String(requestId))) throw new ApiError('A request id is required.', 400);
  if (!access.canCreateInModule(user, moduleKey)) throw new ApiError('You are not allowed to access this resource', 403);
  const note = text(comment);
  try {
    return await inTransaction(async session => {
      const existing = await WorkflowInstance.findOne({ startRequestId: requestId }).session(session);
      if (existing) {
        if (idOf(existing.createdBy) !== idOf(user)) throw new ApiError('Invalid request id.', 400);
        return existing;
      }
      const definition = await activeDefinition(moduleKey, session);
      if (!definition) throw new ApiError(`No workflow is active for ${m.label.en}.`, 409);
      const first = pathOf(definition)[0];
      const granted = access.grantedAt(first, user);
      for (const needed of ['edit', ...(action === 'save' ? [] : [action])]) {
        if (!granted.has(needed)) throw new ApiError(`You are not authorised to ${needed === 'edit' ? 'enter' : needed} documents at the stage "${first.name}".`, 403);
      }
      if (action === 'park' && !first.allowParking) throw new ApiError('Parking is not allowed at this stage.', 409);

      const draft = sanitizeDraft(moduleKey, data);
      const instance = newInstance(moduleKey, definition, await nextNumber(moduleKey, session), user._id, { draft, startRequestId: requestId });
      await refreshSummary(instance, draft);
      const context = { instance, definition, user, comment: note, session, now: new Date(), after: [], told: new Set() };
      await log(instance, definition, { action: 'created', user, to: first.code }, session);
      if (action !== 'save') await ACTIONS[action](context);
      await instance.save({ session });
      return instance;
    });
  } catch (err) {
    // The same request, sent twice at once: the other one created it.
    if (err.code === 11000) {
      const existing = await WorkflowInstance.findOne({ startRequestId: requestId, createdBy: user._id });
      if (existing) return existing;
    }
    throw await describeFailure(err, 'start');
  }
}

/**
 * Puts an existing draft Purchase Order into the active workflow: one raised by the Deal Engine's
 * "Create PR" (`system: true`), or an older draft somebody chooses to submit.
 */
async function adopt(moduleKey, documentId, user, { system = false } = {}) {
  const m = moduleOf(moduleKey);
  if (!m?.linked) throw new ApiError('Only a draft Purchase Order can be added to a workflow.', 400);
  requireId(documentId);
  try {
    return await inTransaction(async session => {
      const definition = await activeDefinition(moduleKey, session);
      if (!definition) throw new ApiError(`No workflow is active for ${m.label.en}.`, 409);
      const first = pathOf(definition)[0];
      if (!system && !access.isWorkflowAdmin(user) && !(access.canCreateInModule(user, moduleKey) && access.grantedAt(first, user).has('edit'))) throw new ApiError(`You are not authorised to enter documents at the stage "${first.name}".`, 403);
      const existing = await WorkflowInstance.findOne({ module: moduleKey, documentId }).session(session);
      if (existing) return existing;
      const doc = await mongoose.model(m.documentType).collection.findOne({ _id: new mongoose.Types.ObjectId(String(documentId)) }, { session });
      if (!doc) throw new ApiError('Purchase Order not found.', 404);
      if (doc.status !== 'draft') throw new ApiError('Only a draft Purchase Order can be added to a workflow.', 409);
      const instance = newInstance(moduleKey, definition, await nextNumber(moduleKey, session), doc.createdBy || user?._id || null, { documentType: m.documentType, documentId: doc._id, documentNumber: doc.code });
      await refreshSummary(instance, await m.linked.read(doc._id, session));
      await log(instance, definition, { action: 'created', user, to: first.code, metadata: { adopted: true, source: system ? 'dealEngine' : 'existingDraft' } }, session);
      await tellStage(instance, definition, { actor: user, told: new Set() }, session);
      await instance.save({ session });
      return instance;
    });
  } catch (err) {
    if (err.code === 11000) {
      const existing = await WorkflowInstance.findOne({ module: moduleKey, documentId });
      if (existing) return existing;
    }
    throw await describeFailure(err, 'adopt');
  }
}

// ------------------------------------------------------------------ moving to another version

/** Where a document would stand on another version: what it already completed stays completed. */
function migrationPlan(instance, target) {
  const path = pathOf(target);
  const done = new Map(instance.progress.filter(p => p.state === 'completed').map(p => [p.stage, p]));
  const firstOpen = path.find(s => s.isPosting || !done.has(s.code));
  return { path, done, to: firstOpen, skipped: path.slice(path.indexOf(firstOpen) + 1).filter(s => done.has(s.code)) };
}

/**
 * Moves open documents to version `definitionId` - only ever on an administrator's request. A document
 * continues at the first stage of the new version it has not completed, so a newly added approval is
 * never skipped. Posted and cancelled documents are never touched.
 */
async function migrate(definitionId, { instanceIds, dryRun = false } = {}, user) {
  requireId(definitionId);
  const target = await WorkflowDefinition.findById(definitionId);
  if (!target) throw new ApiError('Workflow not found.', 404);
  if (target.status !== 'active') throw new ApiError('Documents can only be moved to the active version.', 409);
  const filter = { module: target.module, definition: { $ne: target._id }, status: { $in: OPEN_STATUSES } };
  if (Array.isArray(instanceIds)) filter._id = { $in: instanceIds.map(requireId) };
  const rows = await WorkflowInstance.find(filter).sort({ startedAt: 1 }).limit(500);
  const results = [];
  for (const row of rows) {
    const plan = migrationPlan(row, target);
    const line = { _id: row._id, number: row.number, fromVersion: row.definitionVersion, fromStage: row.stageName, toStage: plan.to.name };
    if (!dryRun) {
      try {
        // eslint-disable-next-line no-await-in-loop
        await inTransaction(async session => {
          const instance = await WorkflowInstance.findOneAndUpdate({ _id: row._id, revision: row.revision, status: { $in: OPEN_STATUSES } }, { $inc: { revision: 1 } }, { new: true, session });
          if (!instance) throw new ApiError(STALE, 409);
          const from = { stage: instance.currentStage, name: instance.stageName, status: instance.status, version: instance.definitionVersion, parkedBy: instance.parkedBy, parkedAt: instance.parkedAt, before: instance.statusBeforePark, since: instance.stageEnteredAt };
          const now = new Date();
          instance.definition = target._id;
          instance.definitionVersion = target.version;
          const upTo = plan.path.indexOf(plan.to);
          instance.progress = plan.path.map((s, i) => (i < upTo ? plan.done.get(s.code).toObject() : { stage: s.code }));
          enterStage(instance, target, plan.to, 'active', now);
          if (from.stage === plan.to.code) {
            Object.assign(instance, { status: from.status, parkedBy: from.parkedBy, parkedAt: from.parkedAt, statusBeforePark: from.before, stageEnteredAt: from.since });
          }
          instance.lastActivityAt = now;
          await WorkflowHistory.create(
            [{ instance: instance._id, module: instance.module, documentType: instance.documentType, documentId: instance.documentId, action: 'migrated', fromStage: from.stage, fromStageName: from.name, toStage: plan.to.code, toStageName: plan.to.name, performedBy: user._id, performedByName: user.name, performedByRole: user.role, at: now, metadata: { fromVersion: from.version, toVersion: target.version } }],
            { session }
          );
          if (from.stage !== plan.to.code) await tellStage(instance, target, { actor: user, told: new Set() }, session);
          await instance.save({ session });
        });
        line.moved = true;
      } catch (err) {
        line.moved = false;
        line.error = err.message;
      }
    }
    results.push(line);
  }
  if (!dryRun && results.length) {
    await auditService.record({ user, role: user.role, module: 'ERP', entity: 'WorkflowDefinition', entityId: target._id, entityLabel: `${MODULES[target.module].label.en} v${target.version}`, action: 'workflow.migrate', before: null, after: { moved: results.filter(r => r.moved).map(r => r.number), failed: results.filter(r => !r.moved).map(r => r.number) } });
  }
  return results;
}

module.exports = { act, start, adopt, migrate, readData, log, ensureReady, requireId };
