const WorkflowDefinition = require('../../models/workflow/workflowDefinitionModel');
const WorkflowInstance = require('../../models/workflow/workflowInstanceModel');
const WorkflowHistory = require('../../models/workflow/workflowHistoryModel');
const User = require('../../models/userModel');
const ApiError = require('../../utils/apiError');
const attachmentService = require('../files/attachmentService');
const { MODULES, moduleOf } = require('./workflowModules');
const { MODULE_KEYS, STAGE_ACTIONS, OPEN_STATUSES, effectiveRole } = require('./workflowConstants');
const { readData, requireId } = require('./workflowEngine');
const access = require('./workflowAccess');

// Everything the screens read: the role-based dashboard, one document with its timeline, its history.

const { idOf, stageOf, pathOf } = access;
const SECTIONS = ['pending', 'role', 'parked', 'approval', 'completed', 'returned', 'posted', 'all'];
const MOVING = ['active', 'returned', 'rejected'];
const moduleInfo = key => ({ key, label: MODULES[key].label, singular: MODULES[key].singular });

/** Documents this user may see at all - the list form of access.canView. */
function visibleTo(user) {
  const modules = MODULE_KEYS.filter(k => access.canReadModule(user, k));
  const filter = { module: { $in: modules } };
  if (!access.isWorkflowAdmin(user)) filter.$or = [{ createdBy: user._id }, { documentId: { $type: 'objectId' } }, { viewerKeys: { $in: access.keysOf(user) } }];
  return filter;
}

/** What each dashboard section means, as a filter on top of visibility. */
function sectionFilter(section, user) {
  const keys = access.keysOf(user);
  const can = action => ({ pending: { $elemMatch: { key: { $in: keys }, actions: action } } });
  switch (section) {
    case 'pending':
      return {
        status: { $in: MOVING },
        assignee: { $in: [null, user._id] },
        $or: [
          { stageIsPosting: true, module: { $in: MODULE_KEYS.filter(k => access.canPostInModule(user, k)) }, ...can('post') },
          { stageNeedsApproval: true, ...can('approve'), $nor: [{ stageBlocksCreator: true, createdBy: user._id }] },
          { stageIsPosting: false, stageNeedsApproval: false, ...can('complete') },
        ],
      };
    case 'role':
      return { status: { $in: OPEN_STATUSES }, 'pending.key': `role:${effectiveRole(user.role)}` };
    case 'parked':
      return { status: 'parked' };
    case 'approval':
      return { status: { $in: MOVING }, stageNeedsApproval: true };
    case 'completed':
      return { completedBy: user._id };
    case 'returned':
      return { status: { $in: ['returned', 'rejected'] } };
    case 'posted':
      return { status: 'posted' };
    default:
      return {};
  }
}

async function summary(user) {
  const base = visibleTo(user);
  const counted = SECTIONS.filter(s => s !== 'all');
  const [counts, stages] = await Promise.all([
    Promise.all(counted.map(s => WorkflowInstance.countDocuments({ $and: [base, sectionFilter(s, user)] }))),
    WorkflowInstance.distinct('stageName', { $and: [base, { status: { $in: OPEN_STATUSES } }] }),
  ]);
  return { counts: Object.fromEntries(counted.map((s, i) => [s, counts[i]])), stages: stages.filter(Boolean).sort(), modules: MODULE_KEYS.filter(k => access.canReadModule(user, k)).map(moduleInfo) };
}

const day = /^\d{4}-\d{2}-\d{2}$/;
const SORTS = { newest: { lastActivityAt: -1, _id: -1 }, oldest: { stageEnteredAt: 1, _id: 1 }, amount: { 'summary.amount': -1, _id: -1 } };

/** The people a stage names: roles as keys, users with their names. */
const responsible = (stage, names) =>
  (stage?.access || []).filter(a => a.actions.some(x => x !== 'view')).map(a => (a.kind === 'role' ? { kind: 'role', role: effectiveRole(a.role) } : { kind: 'user', user: idOf(a.user), name: names.get(idOf(a.user)) || null }));

async function namesOf(ids) {
  const wanted = [...new Set(ids.filter(Boolean).map(String))];
  const rows = wanted.length ? await User.find({ _id: { $in: wanted } }).select('name').lean() : [];
  return new Map(rows.map(u => [String(u._id), u.name]));
}
const personIn = names => v => (v ? { _id: String(v), name: names.get(String(v)) || null } : null);
const stageUsers = definition => definition.stages.flatMap(s => s.access.map(a => a.user));
const stageLabel = s => ({ code: s.code, name: s.name, nameAr: s.nameAr });
// The fields a stage insists on, with their names (what the forms show beside Save as Complete).
const requiredOf = (moduleKey, stage) => stage.requiredFields.map(key => MODULES[moduleKey].fields.find(f => f.key === key)).filter(Boolean);

async function list(query, user) {
  const { section = 'pending', module: moduleKey, status, stage, from, to, sort } = query;
  if (!SECTIONS.includes(section)) throw new ApiError('Unknown section.', 400);
  const and = [visibleTo(user), sectionFilter(section, user)];
  if (moduleKey) {
    if (!moduleOf(moduleKey)) throw new ApiError('Unknown module.', 400);
    and.push({ module: String(moduleKey) });
  }
  if (status) and.push({ status: String(status) });
  if (stage) and.push({ stageName: String(stage) });
  if ((from && !day.test(from)) || (to && !day.test(to))) throw new ApiError('Dates must be in YYYY-MM-DD format.', 400);
  if (from) and.push({ startedAt: { $gte: new Date(`${from}T00:00:00.000Z`) } });
  if (to) and.push({ startedAt: { $lte: new Date(`${to}T23:59:59.999Z`) } });
  const search = String(query.search || '').trim().slice(0, 100);
  if (search) {
    const rx = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    and.push({ $or: ['number', 'documentNumber', 'summary.partyName', 'summary.projectLabel', 'summary.reference'].map(f => ({ [f]: rx })) });
  }
  const limit = Math.min(Math.max(Number(query.limit) || 20, 1), 100);
  const page = Math.max(Number(query.page) || 1, 1);
  const filter = { $and: and };
  const [rows, total] = await Promise.all([
    WorkflowInstance.find(filter).sort(SORTS[sort] || SORTS.newest).skip((page - 1) * limit).limit(limit).select('-draft').lean(),
    WorkflowInstance.countDocuments(filter),
  ]);
  const definitions = new Map((await WorkflowDefinition.find({ _id: { $in: [...new Set(rows.map(r => String(r.definition)))] } }).lean()).map(d => [String(d._id), d]));
  const names = await namesOf([...rows.flatMap(r => [r.assignee, r.createdBy]), ...[...definitions.values()].flatMap(stageUsers)]);
  const person = personIn(names);
  const data = rows.map(r => {
    const definition = definitions.get(String(r.definition));
    const current = stageOf(definition, r.currentStage);
    return {
      _id: r._id,
      number: r.number,
      module: r.module,
      documentId: r.documentId,
      documentNumber: r.documentNumber,
      summary: r.summary,
      status: r.status,
      revision: r.revision,
      stage: { ...stageLabel(current), approvalRequired: current.approvalRequired, isPosting: current.isPosting },
      responsible: responsible(current, names),
      assignee: person(r.assignee),
      createdBy: person(r.createdBy),
      stageEnteredAt: r.stageEnteredAt,
      startedAt: r.startedAt,
      lastActivityAt: r.lastActivityAt,
      postedAt: r.postedAt,
      actions: access.availableActions(user, r, definition),
    };
  });
  return { data, pagination: { currentPage: page, limit, numberOfPages: Math.max(1, Math.ceil(total / limit)), total } };
}

async function loadVisible(instanceId, user) {
  const instance = await WorkflowInstance.findById(requireId(instanceId));
  if (!instance || !access.canView(user, instance)) throw new ApiError('Workflow document not found.', 404);
  return { instance, definition: await WorkflowDefinition.findById(instance.definition).lean() };
}

/** One document with its data, timeline, and what the caller can do now. */
async function detail(instanceId, user) {
  const { instance, definition } = await loadVisible(instanceId, user);
  const m = MODULES[instance.module];
  const data = await readData(instance);
  const described = await m.describe(data);
  const path = pathOf(definition);
  const index = path.findIndex(s => s.code === instance.currentStage);
  const current = path[index];
  const evaluated = access.evaluateActions(user, instance, definition);
  const actions = Object.keys(evaluated).filter(a => evaluated[a] === true);
  const names = await namesOf([instance.createdBy, instance.assignee, instance.parkedBy, instance.postedBy, ...instance.progress.map(p => p.by), ...stageUsers(definition)]);
  const person = personIn(names);
  const granted = access.grantedAt(current, user);
  const rejectTo = index > 0 ? path.slice(0, index).find(s => s.code === current.rejectTo) || path[index - 1] : null;
  return {
    _id: instance._id,
    number: instance.number,
    module: instance.module,
    moduleInfo: { ...moduleInfo(instance.module), postsToLedger: m.postsToLedger },
    definition: { _id: definition._id, name: definition.name, version: definition.version },
    status: instance.status,
    revision: instance.revision,
    summary: described.summary,
    documentType: instance.documentType,
    documentId: instance.documentId,
    documentNumber: instance.documentNumber,
    journalEntries: instance.journalEntries,
    currentStage: instance.currentStage,
    stageEnteredAt: instance.stageEnteredAt,
    startedAt: instance.startedAt,
    lastActivityAt: instance.lastActivityAt,
    createdBy: person(instance.createdBy),
    assignee: person(instance.assignee),
    parkedBy: person(instance.parkedBy),
    parkedAt: instance.parkedAt,
    postedBy: person(instance.postedBy),
    postedAt: instance.postedAt,
    lastPostError: instance.lastPostError?.message ? instance.lastPostError : null,
    stages: path.map(s => {
      const p = instance.progress.find(x => x.stage === s.code) || {};
      const canViewHistory = access.canViewStage(user, instance, s);
      return {
        ...stageLabel(s),
        description: s.description,
        approvalRequired: s.approvalRequired,
        isPosting: s.isPosting,
        requiredFields: requiredOf(instance.module, s),
        responsible: responsible(s, names),
        state: p.state || 'pending',
        enteredAt: p.enteredAt || null,
        finishedAt: p.finishedAt || null,
        by: person(p.by),
        action: p.action || null,
        comment: canViewHistory ? p.comment || null : null,
        canViewHistory,
      };
    }),
    fields: described.fields,
    lines: described.lines,
    data,
    refs: described.refs,
    actions,
    // Why the main action is not open to this person, when the stage itself gives it to them.
    blocked: ['approve', 'post'].filter(a => granted.has(a) && evaluated[a] !== true && evaluated[a].status === 403).map(a => evaluated[a].message),
    returnTargets: path.slice(0, index).map(stageLabel),
    rejectTarget: rejectTo ? stageLabel(rejectTo) : null,
    assignable: actions.includes('reassign') ? (await access.usersForStage(current, instance.module, STAGE_ACTIONS.filter(a => a !== 'view'))).map(u => ({ _id: u._id, name: u.name })) : [],
    attachments: await attachmentService.listAttachments('workflow-instances', instance._id),
  };
}

/** The workflow of a real document, or null when it never went through one. */
async function byDocument(moduleKey, documentId, user) {
  if (!moduleOf(moduleKey)) throw new ApiError('Unknown module.', 400);
  const found = await WorkflowInstance.findOne({ module: moduleKey, documentId: requireId(documentId) }).select('_id').lean();
  return found ? detail(found._id, user) : null;
}

/** The audit trail, newest first. Rows of a stage the caller may not see are left out. */
async function history(instanceId, { stage } = {}, user) {
  const { instance, definition } = await loadVisible(instanceId, user);
  const hidden = definition.stages.filter(s => !access.canViewStage(user, instance, s)).map(s => s.code);
  if (stage && hidden.includes(String(stage))) throw new ApiError('You do not have access to the history of this stage.', 403);
  const filter = { instance: instance._id };
  if (stage) filter.$or = [{ fromStage: String(stage) }, { toStage: String(stage) }];
  const rows = await WorkflowHistory.find(filter).sort({ at: -1, _id: -1 }).limit(500).select('-requestId').lean();
  return rows.filter(r => !hidden.includes(r.fromStage || r.toStage));
}

/** For the forms and list pages: which modules run a workflow, and what the caller may do at entry. */
async function entryPoints(user) {
  const active = await WorkflowDefinition.find({ status: 'active' }).lean();
  return Object.fromEntries(
    MODULE_KEYS.map(key => {
      const definition = active.find(d => d.module === key);
      if (!definition) return [key, { active: false }];
      const first = pathOf(definition)[0];
      const granted = access.grantedAt(first, user);
      const canStart = access.canCreateInModule(user, key) && granted.has('edit');
      return [
        key,
        {
          active: true,
          version: definition.version,
          activatedAt: definition.activatedAt,
          stage: { ...stageLabel(first), requiredFields: requiredOf(key, first) },
          canStart,
          canPark: canStart && first.allowParking && granted.has('park'),
          canComplete: canStart && granted.has('complete'),
        },
      ];
    })
  );
}

module.exports = { SECTIONS, summary, list, detail, byDocument, history, entryPoints, loadVisible };
