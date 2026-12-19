const mongoose = require('mongoose');
const WorkflowDefinition = require('../../models/workflow/workflowDefinitionModel');
const WorkflowInstance = require('../../models/workflow/workflowInstanceModel');
const User = require('../../models/userModel');
const ApiError = require('../../utils/apiError');
const auditService = require('../system/auditService');
const { MODULES, moduleOf } = require('./workflowModules');
const { MODULE_KEYS, STAGE_ACTIONS, OPEN_STATUSES, ASSIGNABLE_ROLES, effectiveRole } = require('./workflowConstants');
const { idOf, pathOf, usersForStage, ordered } = require('./workflowAccess');

// Workflow versions: create, edit while draft, check, activate, deactivate. A version that was ever
// active is never edited or deleted again - documents that started on it keep following it.

const STAGE_FLAGS = ['approvalRequired', 'allowEditing', 'allowParking', 'allowRejecting', 'allowReturning', 'blockCreator', 'isPosting'];

const slug = name =>
  String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'stage';

/** The stages as they are stored: ordered 1..n, unique codes, known actions / roles / fields only. */
function normalizeStages(moduleKey, input) {
  if (!Array.isArray(input)) throw new ApiError('The stages must be a list.', 400);
  if (input.length > 30) throw new ApiError('A workflow can have at most 30 stages.', 400);
  const known = new Set(MODULES[moduleKey].fields.map(f => f.key));
  const used = new Set(input.map(s => String(s?.code || '')).filter(Boolean));
  const taken = new Set();
  const stages = input.map((s, index) => {
    const name = String(s?.name || '').trim();
    if (!name) throw new ApiError(`Stage ${index + 1} needs a name.`, 400);
    let code = String(s.code || '').trim();
    if (!/^[a-z0-9-]{1,60}$/.test(code) || taken.has(code)) {
      const base = slug(name);
      code = base;
      for (let n = 2; taken.has(code) || used.has(code); n += 1) code = `${base}-${n}`;
    }
    taken.add(code);

    const merged = new Map();
    for (const a of Array.isArray(s.access) ? s.access : []) {
      const kind = a?.kind === 'user' ? 'user' : 'role';
      const actions = [...new Set((a?.actions || []).filter(x => STAGE_ACTIONS.includes(x)))];
      if (kind === 'role') {
        const role = effectiveRole(a.role);
        if (!ASSIGNABLE_ROLES.includes(role)) throw new ApiError(`Stage "${name}": "${a.role}" is not an ERP role.`, 400);
        merged.set(`role:${role}`, { kind, role, user: null, actions: [...new Set([...(merged.get(`role:${role}`)?.actions || []), ...actions])] });
      } else {
        const userId = idOf(a.user);
        if (!mongoose.Types.ObjectId.isValid(userId || '')) throw new ApiError(`Stage "${name}": invalid user.`, 400);
        merged.set(`user:${userId}`, { kind, role: null, user: userId, actions: [...new Set([...(merged.get(`user:${userId}`)?.actions || []), ...actions])] });
      }
    }

    const unknown = (s.requiredFields || []).filter(f => !known.has(f));
    if (unknown.length) throw new ApiError(`Stage "${name}": "${unknown[0]}" is not a field of ${MODULES[moduleKey].singular.en}.`, 400);

    return {
      code,
      name,
      nameAr: String(s.nameAr || '').trim(),
      description: String(s.description || '').trim(),
      order: index + 1,
      access: [...merged.values()],
      requiredFields: [...new Set(s.requiredFields || [])],
      ...Object.fromEntries(STAGE_FLAGS.map(f => [f, f === 'allowParking' ? s[f] !== false : s[f] === true])),
      nextStage: s.nextStage || null,
      rejectTo: s.rejectTo || null,
    };
  });
  const codes = new Set(stages.map(s => s.code));
  for (const s of stages) {
    for (const key of ['nextStage', 'rejectTo']) if (s[key] && !codes.has(s[key])) s[key] = null; // the stage it pointed at was removed
  }
  return stages;
}

/**
 * Everything that would stop this version from working: { errors, warnings }, each { stage, message }.
 * Errors refuse activation; warnings are shown and allowed.
 */
async function checkDefinition(definition) {
  const errors = [];
  const warnings = [];
  const err = (stage, message) => errors.push({ stage: stage?.code || null, message });
  const warn = (stage, message) => warnings.push({ stage: stage?.code || null, message });
  const moduleKey = definition.module;
  const stages = ordered(definition);

  if (stages.length < 2) {
    err(null, 'A workflow needs at least two stages: one to enter the document and one to post it.');
    return { errors, warnings };
  }
  const names = stages.map(s => s.name.toLowerCase());
  stages.forEach((s, i) => names.indexOf(s.name.toLowerCase()) !== i && err(s, `Two stages are named "${s.name}".`));

  const first = stages[0];
  if (!first.allowEditing) err(first, 'The first stage must allow editing - it is where the document is entered.');
  if (first.approvalRequired) err(first, 'The first stage is completed, not approved. Put the approval on a later stage.');

  const posting = stages.filter(s => s.isPosting);
  if (posting.length !== 1) err(null, posting.length ? 'Only one stage can be the posting stage.' : 'Mark the last stage as the posting stage.');
  else if (posting[0] !== stages[stages.length - 1]) err(posting[0], 'The posting stage must be the last stage.');
  if (posting[0]?.approvalRequired) err(posting[0], 'The posting stage cannot also be an approval. Add a separate approval stage before it - posting is never automatic after an approval.');

  for (const s of stages) {
    const index = stages.indexOf(s);
    if (s.nextStage) {
      const target = stages.findIndex(x => x.code === s.nextStage);
      if (target <= index) err(s, 'The next stage must come later in the workflow.');
    }
    if (s.rejectTo) {
      const target = stages.findIndex(x => x.code === s.rejectTo);
      if (target < 0 || target >= index) err(s, 'A rejected document must go back to an earlier stage.');
    }
  }

  const path = pathOf(definition);
  for (const s of stages) if (!path.includes(s)) warn(s, `Documents skip "${s.name}": no stage leads to it.`);

  for (const s of path) {
    const advance = s.isPosting ? 'post' : s.approvalRequired ? 'approve' : 'complete';
    if (!s.access.some(a => a.actions.includes(advance))) {
      err(s, `Nobody is allowed to ${advance} at "${s.name}", so documents would stop there.`);
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const able = await usersForStage(s, moduleKey, [advance]);
    if (!able.length) warn(s, `No active user can currently ${advance} at "${s.name}": the people it names lack the ERP permission this needs (${advance === 'post' ? `${MODULES[moduleKey].postPermission.resource}: ${MODULES[moduleKey].postPermission.action}` : `${MODULES[moduleKey].resource}: read`}).`);
    if (s === first && !s.access.some(a => a.actions.includes('edit'))) err(s, `Nobody is allowed to edit at "${s.name}", so no document could be entered.`);
  }
  return { errors, warnings };
}

async function load(id) {
  if (!mongoose.Types.ObjectId.isValid(String(id))) throw new ApiError('Invalid workflow id.', 400);
  const definition = await WorkflowDefinition.findById(id);
  if (!definition) throw new ApiError('Workflow not found.', 404);
  return definition;
}

const nextVersion = async moduleKey => ((await WorkflowDefinition.findOne({ module: moduleKey }).sort({ version: -1 }).select('version').lean())?.version || 0) + 1;

/**
 * A neutral starting point for a new workflow: enter, approve, post - everything given to the ERP
 * administrator. It is only the content of a new DRAFT; the administrator renames, adds, reorders and
 * reassigns before activating, and the engine never refers to these stages.
 */
function starterStages() {
  const admin = actions => [{ kind: 'role', role: 'admin', actions }];
  return [
    { code: 'entry', name: 'Data Entry', nameAr: 'إدخال البيانات', allowEditing: true, access: admin(['view', 'edit', 'park', 'complete', 'reassign']) },
    { code: 'approval', name: 'Approval', nameAr: 'الاعتماد', approvalRequired: true, allowRejecting: true, allowReturning: true, blockCreator: true, access: admin(['view', 'approve', 'reject', 'return', 'park', 'reassign']) },
    { code: 'posting', name: 'Posting', nameAr: 'الترحيل', isPosting: true, allowReturning: true, access: admin(['view', 'post', 'return', 'reassign']) },
  ];
}

/** A new draft version: a copy of `copyFrom` (a version of the same module) or the starting point. */
async function createVersion({ module: moduleKey, name, copyFrom }, user) {
  if (!moduleOf(moduleKey)) throw new ApiError('Unknown module.', 400);
  const source = copyFrom ? await load(copyFrom) : null;
  if (source && source.module !== moduleKey) throw new ApiError('That workflow belongs to another module.', 400);
  const stages = normalizeStages(moduleKey, source ? source.toObject().stages : starterStages());
  for (let attempt = 0; ; attempt += 1) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const version = await nextVersion(moduleKey);
      // eslint-disable-next-line no-await-in-loop
      const definition = await WorkflowDefinition.create({ module: moduleKey, name: String(name || source?.name || `${MODULES[moduleKey].label.en} workflow`).trim(), description: source?.description || '', version, stages, createdBy: user._id, updatedBy: user._id });
      // eslint-disable-next-line no-await-in-loop
      await audit(user, definition, 'workflow.version.create', null, { version, copiedFrom: source ? source.version : null });
      return definition;
    } catch (err) {
      if (err.code !== 11000 || attempt >= 3) throw err; // two administrators created a version at once
    }
  }
}

const audit = (user, definition, action, before, after, options) =>
  auditService.record({ user, role: user?.role, module: 'ERP', entity: 'WorkflowDefinition', entityId: definition._id, entityLabel: `${MODULES[definition.module].label.en} v${definition.version}`, action, before, after }, options);

const stageSummary = d => ordered(d).map(s => ({ code: s.code, name: s.name, approvalRequired: s.approvalRequired, isPosting: s.isPosting, access: s.access.map(a => ({ who: a.kind === 'role' ? a.role : idOf(a.user), actions: a.actions })) }));

async function updateVersion(id, input, user) {
  const definition = await load(id);
  if (definition.status !== 'draft') throw new ApiError('This version has been activated, so it is locked: documents depend on it. Create a new version to change the workflow.', 409);
  if (input.updatedAt && new Date(input.updatedAt).getTime() !== definition.updatedAt.getTime()) throw new ApiError('Somebody else changed this version in the meantime. Reload it and try again.', 409);
  const before = { name: definition.name, stages: stageSummary(definition) };
  if (input.name !== undefined) definition.name = input.name;
  if (input.description !== undefined) definition.description = input.description;
  if (input.stages !== undefined) {
    const stages = normalizeStages(definition.module, input.stages);
    const userIds = [...new Set(stages.flatMap(s => s.access.filter(a => a.kind === 'user').map(a => a.user)))];
    if (userIds.length && (await User.countDocuments({ _id: { $in: userIds }, role: { $ne: 'user' } })) !== userIds.length) throw new ApiError('One of the selected users is not an ERP user.', 400);
    definition.stages = stages;
  }
  definition.updatedBy = user._id;
  await definition.save();
  await audit(user, definition, 'workflow.version.update', before, { name: definition.name, stages: stageSummary(definition) });
  return definition;
}

async function inTransaction(work) {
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

/** Makes this the version new documents use. Documents already under way stay on theirs. */
async function activateVersion(id, user) {
  const definition = await load(id);
  if (definition.status === 'active') return definition;
  const { errors } = await checkDefinition(definition);
  if (errors.length) throw new ApiError(`The workflow cannot be activated: ${errors.map(e => e.message).join(' ')}`, 400, { validationErrors: errors });
  await inTransaction(async session => {
    const now = new Date();
    const previous = await WorkflowDefinition.findOneAndUpdate({ module: definition.module, status: 'active' }, { $set: { status: 'inactive', deactivatedAt: now } }, { session });
    await WorkflowDefinition.updateOne({ _id: definition._id }, { $set: { status: 'active', activatedAt: now, activatedBy: user._id, deactivatedAt: null, updatedBy: user._id } }, { session });
    await audit(user, definition, 'workflow.activate', { version: previous?.version || null }, { version: definition.version }, { session });
  });
  return load(id);
}

/** Turns the module's workflow off: new documents use the normal process, open ones finish theirs. */
async function deactivateVersion(id, user) {
  const definition = await load(id);
  if (definition.status !== 'active') throw new ApiError('This version is not active.', 409);
  await WorkflowDefinition.updateOne({ _id: definition._id, status: 'active' }, { $set: { status: 'inactive', deactivatedAt: new Date(), updatedBy: user._id } });
  await audit(user, definition, 'workflow.deactivate', { status: 'active' }, { status: 'inactive' });
  return load(id);
}

async function deleteVersion(id, user) {
  const definition = await load(id);
  if (definition.status !== 'draft') throw new ApiError('Only a version that was never activated can be deleted.', 409);
  if (await WorkflowInstance.exists({ definition: definition._id })) throw new ApiError('Documents use this version, so it cannot be deleted.', 409);
  await WorkflowDefinition.deleteOne({ _id: definition._id, status: 'draft' });
  await audit(user, definition, 'workflow.version.delete', { version: definition.version, stages: stageSummary(definition) }, null);
}

const activeDefinition = (moduleKey, session = null) => WorkflowDefinition.findOne({ module: moduleKey, status: 'active' }).session(session);

/** Every module with its active version, its versions and how many open documents each carries. */
async function listModules() {
  const [definitions, usage] = await Promise.all([
    WorkflowDefinition.find().sort({ module: 1, version: -1 }).populate('updatedBy activatedBy createdBy', 'name').lean(),
    WorkflowInstance.aggregate([{ $group: { _id: { definition: '$definition', open: { $in: ['$status', OPEN_STATUSES] } }, n: { $sum: 1 } } }]),
  ]);
  const count = (definitionId, open) => usage.find(u => String(u._id.definition) === String(definitionId) && u._id.open === open)?.n || 0;
  return MODULE_KEYS.map(key => {
    const m = MODULES[key];
    const versions = definitions.filter(d => d.module === key).map(d => ({ _id: d._id, name: d.name, version: d.version, status: d.status, stageCount: d.stages.length, updatedAt: d.updatedAt, updatedBy: d.updatedBy?.name || d.createdBy?.name || null, activatedAt: d.activatedAt, openDocuments: count(d._id, true), closedDocuments: count(d._id, false) }));
    return { key, label: m.label, singular: m.singular, postsToLedger: m.postsToLedger, fields: m.fields, postPermission: m.postPermission, active: versions.find(v => v.status === 'active') || null, versions };
  });
}

async function getVersion(id) {
  const definition = await load(id);
  await definition.populate([{ path: 'stages.access.user', select: 'name email role' }, { path: 'updatedBy createdBy activatedBy', select: 'name' }]);
  const open = await WorkflowInstance.countDocuments({ definition: definition._id, status: { $in: OPEN_STATUSES } });
  const olderOpen = await WorkflowInstance.countDocuments({ module: definition.module, definition: { $ne: definition._id }, status: { $in: OPEN_STATUSES } });
  return { definition, openDocuments: open, openOnOtherVersions: olderOpen, check: await checkDefinition(definition) };
}

/** ERP users a stage can name. */
async function assignableUsers() {
  const users = await User.find({ role: { $in: [...ASSIGNABLE_ROLES, 'po_drafter'] }, isActive: { $ne: false }, $or: [{ globalSuperAdmin: true }, { systemMemberships: { $elemMatch: { system: 'ERP', isActive: true } } }] })
    .select('name email role')
    .sort({ name: 1 })
    .lean();
  return users.map(u => ({ _id: u._id, name: u.name, email: u.email, role: effectiveRole(u.role) }));
}

module.exports = { createVersion, updateVersion, activateVersion, deactivateVersion, deleteVersion, checkDefinition, normalizeStages, activeDefinition, listModules, getVersion, assignableUsers, load, inTransaction };
