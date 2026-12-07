'use strict';

// Deal Engine Change: Hybrid Sizing and Feasibility Rules, approved by the MD on 6 Dec 2026, rule-set
// version 1. ONE versioned configuration record, mirroring commercial/pricingConfigService.js's
// exact pattern (same optimistic-concurrency save, same immutable Audit trail) - not a second config
// system. MD-only to save; any authenticated Deal Engine role may read it (the rules are not
// financially sensitive the way pricing levers are).

const ApiError = require('../../utils/apiError');
const HybridSizingConfig = require('../../models/commercial/hybridSizingConfigModel');
const { Audit } = HybridSizingConfig;
const { DEFAULT_RULES } = require('./hybridSizingEngine');

const KEY = 'default';
const RULE_KEYS = Object.keys(DEFAULT_RULES);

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

module.exports = { getActiveConfig, activeRules, updateConfig, history, canManageHybridRules, assertCanManage, RULE_KEYS };
