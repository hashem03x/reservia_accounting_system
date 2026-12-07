'use strict';

// Deal Engine Change: Hybrid Sizing and Feasibility Rules, approved by the MD on 6 Dec 2026, rule-set
// version 1. ONE versioned configuration record, mirroring commercial/pricingConfigService.js's
// exact pattern (same optimistic-concurrency save, same immutable Audit trail) - not a second config
// system. MD-only to save; any authenticated Deal Engine role may read it (the rules are not
// financially sensitive the way pricing levers are).

const mongoose = require('mongoose');
const ApiError = require('../../utils/apiError');
const HybridSizingConfig = require('../../models/commercial/hybridSizingConfigModel');
const { Audit } = HybridSizingConfig;
const { DEFAULT_RULES } = require('./hybridSizingEngine');

const KEY = 'default';
const RULE_KEYS = Object.keys(DEFAULT_RULES);
const HybridProjectConfig = () => require('../../models/commercial/hybridProjectConfigModel'); // eslint-disable-line global-require

function canManageHybridRules(user) {
  const memberships = Array.isArray(user?.systemMemberships) ? user.systemMemberships : [];
  return memberships.some(m => m.isActive && m.system === 'COMMERCIAL' && m.role === 'md');
}
function assertCanManage(user) {
  if (!canManageHybridRules(user)) throw new ApiError('Only the MD can change the approved Hybrid sizing and feasibility rules.', 403);
}

async function getActiveConfig() {
  const existing = await HybridSizingConfig.findOne({ key: KEY }).lean();
  if (existing) return existing;
  try {
    await HybridSizingConfig.create({ key: KEY, version: 1, rules: { ...DEFAULT_RULES }, note: 'Initial defaults - Deal Engine Change: Hybrid Sizing and Feasibility Rules, approved by the MD on 6 Dec 2026 (rule-set version 1).' });
  } catch (err) {
    if (err?.code !== 11000) throw err; // a concurrent first call seeded it
  }
  return HybridSizingConfig.findOne({ key: KEY }).lean();
}

/** The rule set as hybridSizingEngine.js expects it ({ ...rules }) - for feeding sizeHybridSystem/feasibilityGate directly. */
async function activeRules() {
  const cfg = await getActiveConfig();
  return cfg.rules;
}

function validateRulePatch(patch) {
  const out = {};
  for (const k of Object.keys(patch || {})) {
    if (!RULE_KEYS.includes(k)) throw new ApiError(`Unknown Hybrid sizing rule: ${k}.`, 400);
    const v = Number(patch[k]);
    if (!Number.isFinite(v) || v < 0) throw new ApiError(`${k} must be a non-negative number.`, 400);
    out[k] = v;
  }
  if (out.maxDcAcRatio != null && out.dcAcRatioFlagCeiling != null && out.dcAcRatioFlagCeiling < out.maxDcAcRatio) {
    throw new ApiError('The DC/AC ratio flag ceiling cannot be below the PASS ratio cap.', 400);
  }
  if (out.paybackPassYears != null && out.paybackFlagCeilingYears != null && out.paybackFlagCeilingYears < out.paybackPassYears) {
    throw new ApiError('The payback FLAG ceiling cannot be below the PASS threshold.', 400);
  }
  return out;
}

async function updateConfig(patch, { user, userId = null, userName = null, note } = {}) {
  assertCanManage(user);
  const reason = String(note || '').trim().slice(0, 500);
  if (!reason) throw new ApiError('A reason is required to save a Hybrid sizing rules change.', 400);
  const current = await getActiveConfig();
  const rulesPatch = validateRulePatch(patch);
  const nextRules = { ...current.rules, ...rulesPatch };
  const version = current.version + 1;
  const updated = await HybridSizingConfig.findOneAndUpdate(
    { key: KEY, version: current.version },
    { $set: { rules: nextRules, version, note: reason, updatedBy: userId, updatedByName: userName } },
    { new: true }
  ).lean();
  if (!updated) throw new ApiError('The Hybrid sizing rules were changed by someone else - reload and try again.', 409);
  await Audit.create({ configKey: KEY, version, before: current.rules, after: nextRules, note: reason, changedBy: userId, changedByName: userName });
  return updated;
}

async function history() {
  return Audit.find({ configKey: KEY }).sort({ version: -1 }).limit(100).lean();
}

/* ======================= Project-specific Hybrid Rules (6 Dec 2026) =======================
 * A project's effective rules = the global Hybrid Rules configuration with the project's OWN
 * overrides on top (models/commercial/hybridProjectConfigModel.js) - mirrors
 * pricingConfigService.js's project-level override pattern exactly (same leaf-path override
 * mechanism, same optimistic-concurrency save, same unified audit log with configKey
 * "project:<id>"). Only the overridden rules are stored; an unmodified rule keeps following the
 * global configuration forever, including after the global configuration later changes.
 */
const pathKey = path => path.join('.');

/** Leaf settings of a flat rules object: Map(pathKey -> {path, value}). Rules has no nesting, but kept path-shaped for the same mechanism pricingConfigService.js uses. */
function flattenRules(rules) {
  const out = new Map();
  for (const [k, v] of Object.entries(rules || {})) out.set(k, { path: [k], value: v });
  return out;
}

/** The global rules with `overrides` ([{path, value}]) applied on top. Never mutates the input. */
function applyRuleOverrides(globalRules, overrides) {
  const out = { ...globalRules };
  for (const o of overrides || []) {
    if (!Array.isArray(o.path) || o.path.length !== 1 || !RULE_KEYS.includes(o.path[0])) continue;
    out[o.path[0]] = o.value;
  }
  return out;
}

const sameValue = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Validates a project id and loads the project (404 when it does not exist) - a raw collection read, same as pricingConfigService.js#loadProject, to avoid a require cycle with commercialProjectModel.js. */
async function loadProject(projectId) {
  if (!mongoose.Types.ObjectId.isValid(String(projectId || ''))) throw new ApiError('Invalid project id.', 400);
  const project = await mongoose.connection.db.collection('commercialprojects').findOne({ _id: new mongoose.Types.ObjectId(String(projectId)) }, { projection: { projectCode: 1, dealNumber: 1, name: 1, category: 1, country: 1, archived: 1 } });
  if (!project) throw new ApiError('Deal Engine project not found.', 404);
  return project;
}

/**
 * The rules a Hybrid project calculates with: global + the project's overrides. Same shape as
 * getActiveConfig() plus `scope`: { projectId, projectVersion, overrides: [ruleKey], updatedAt,
 * updatedByName, note }. Without a project id (or no overrides) it is the global configuration -
 * "when global configuration changes, projects without overrides use the new global values".
 */
async function getEffectiveConfig(projectId) {
  const global = await getActiveConfig();
  if (!projectId || !mongoose.Types.ObjectId.isValid(String(projectId))) return global;
  const doc = await HybridProjectConfig().findOne({ project: projectId }).lean();
  const overrides = doc?.overrides || [];
  const rules = overrides.length ? applyRuleOverrides(global.rules, overrides) : global.rules;
  return {
    ...global, rules,
    scope: { projectId: String(projectId), projectVersion: doc?.version || 0, overrides: overrides.map(o => pathKey(o.path)), updatedAt: doc?.updatedAt || null, updatedByName: doc?.updatedByName || null, note: doc?.note || '' },
  };
}

/** The rule set as hybridSizingEngine.js expects it, for a specific project - global + its overrides. */
async function effectiveRulesFor(projectId) {
  const cfg = await getEffectiveConfig(projectId);
  return cfg.rules;
}

/** Everything the project Hybrid Rules panel shows: the effective values, the global ones and which rules are overridden. */
async function getProjectConfigView(projectId) {
  const project = await loadProject(projectId);
  const [effective, global, doc] = await Promise.all([getEffectiveConfig(project._id), getActiveConfig(), HybridProjectConfig().findOne({ project: project._id }).lean()]);
  const globalFlat = flattenRules(global.rules);
  return {
    ...effective,
    global: global.rules,
    globalVersion: global.version,
    project: { id: String(project._id), projectCode: project.projectCode, dealNumber: project.dealNumber || null, name: project.name, category: project.category, country: project.country, archived: !!project.archived },
    overrides: (doc?.overrides || []).map(o => ({ key: pathKey(o.path), path: o.path, value: o.value, globalValue: globalFlat.get(o.path[0])?.value ?? null, at: o.at, byName: o.byName })),
  };
}

async function writeProjectOverrides(project, doc, overrides, { note, userId, userName, audit }) {
  const PPC = HybridProjectConfig();
  const version = (doc?.version || 0) + 1;
  let saved;
  if (!doc) {
    try {
      saved = (await PPC.create({ project: project._id, version, overrides, note, updatedBy: userId, updatedByName: userName })).toObject();
    } catch (err) {
      if (err?.code === 11000) throw new ApiError('The project Hybrid rules were changed by someone else - reload and try again.', 409);
      throw err;
    }
  } else {
    saved = await PPC.findOneAndUpdate({ _id: doc._id, version: doc.version }, { $set: { overrides, version, note, updatedBy: userId, updatedByName: userName } }, { new: true }).lean();
    if (!saved) throw new ApiError('The project Hybrid rules were changed by someone else - reload and try again.', 409);
  }
  await Audit.create({ configKey: `project:${project._id}`, version, before: { overrides: (doc?.overrides || []).map(o => ({ key: pathKey(o.path), value: o.value })) }, after: { overrides: overrides.map(o => ({ key: pathKey(o.path), value: o.value })), ...audit }, note, changedBy: userId, changedByName: userName });
  return saved;
}

/**
 * Saves a change to ONE project's Hybrid rules. `patch` is the same shape the global save sends
 * (a subset of RULE_KEYS); every rule whose value it changes (against the project's current
 * effective value) becomes - or stays - a project override; nothing global and no other project is
 * touched. MD-only (never a frontend-only restriction - enforced here, in the service). A reason is
 * required. Never re-prices an existing revision (every revision keeps its own frozen rules
 * snapshot - see boqService.js#runHybrid's `hybridSizing.rules`).
 */
async function updateProjectConfig(projectId, patch, { user, userId = null, userName = null, note } = {}) {
  assertCanManage(user);
  const reason = String(note || '').trim().slice(0, 500);
  if (!reason) throw new ApiError('A reason is required to save a Hybrid sizing rules change.', 400);
  const project = await loadProject(projectId);
  if (project.archived) throw new ApiError(`Deal ${project.dealNumber || project.projectCode} is archived - its Hybrid rules cannot be changed.`, 409);
  const global = await getActiveConfig();
  const doc = await HybridProjectConfig().findOne({ project: project._id }).lean();
  const before = applyRuleOverrides(global.rules, doc?.overrides || []);
  const rulesPatch = validateRulePatch(patch);
  const next = { ...before, ...rulesPatch };
  const beforeFlat = flattenRules(before);
  const nextFlat = flattenRules(next);
  const map = new Map((doc?.overrides || []).map(o => [pathKey(o.path), { path: o.path, value: o.value, at: o.at, byName: o.byName }]));
  const changed = [];
  for (const key of new Set([...beforeFlat.keys(), ...nextFlat.keys()])) {
    const b = beforeFlat.get(key);
    const n = nextFlat.get(key);
    if (sameValue(b?.value, n?.value)) continue;
    changed.push(key);
    map.set(key, { path: (n || b).path, value: n ? n.value : null, at: new Date(), byName: userName });
  }
  if (!changed.length) return getEffectiveConfig(project._id);
  await writeProjectOverrides(project, doc, [...map.values()], { note: reason, userId, userName, audit: { changed } });
  return getEffectiveConfig(project._id);
}

/** Resets project overrides back to the global configuration: specific rule keys, or every override when `ruleKeys` is null. MD-only; a reason is required. */
async function resetProjectConfig(projectId, { ruleKeys = null, note, user, userId = null, userName = null } = {}) {
  assertCanManage(user);
  const reason = String(note || '').trim().slice(0, 500);
  if (!reason) throw new ApiError('A reason is required to reset the project Hybrid rules.', 400);
  const project = await loadProject(projectId);
  if (project.archived) throw new ApiError(`Deal ${project.dealNumber || project.projectCode} is archived - its Hybrid rules cannot be changed.`, 409);
  const doc = await HybridProjectConfig().findOne({ project: project._id }).lean();
  const current = doc?.overrides || [];
  if (ruleKeys !== null && (!Array.isArray(ruleKeys) || !ruleKeys.length || ruleKeys.some(x => typeof x !== 'string' || !RULE_KEYS.includes(x)))) {
    throw new ApiError('Name the Hybrid rules to reset.', 400);
  }
  const hit = o => ruleKeys === null || ruleKeys.includes(pathKey(o.path));
  const removed = current.filter(hit);
  if (!removed.length) return getEffectiveConfig(project._id);
  await writeProjectOverrides(project, doc, current.filter(o => !hit(o)), { note: reason, userId, userName, audit: { reset: ruleKeys === null ? 'all' : removed.map(o => pathKey(o.path)) } });
  return getEffectiveConfig(project._id);
}

async function getProjectHistory(projectId, limit = 50) {
  const project = await loadProject(projectId);
  return Audit.find({ configKey: `project:${project._id}` }).sort({ version: -1 }).limit(Math.min(Math.max(limit, 1), 200)).lean();
}

module.exports = {
  getActiveConfig, activeRules, updateConfig, history, canManageHybridRules, assertCanManage, RULE_KEYS,
  getEffectiveConfig, effectiveRulesFor, getProjectConfigView, updateProjectConfig, resetProjectConfig, getProjectHistory,
};
