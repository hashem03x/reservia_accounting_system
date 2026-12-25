'use strict';

const ApiError = require('../../utils/apiError');
const PricingConfig = require('../../models/commercial/pricingConfigModel');
const { V13_DEFAULT_LEVERS, LEVER_KEYS, methodOf, markupMultiplier, resultingGpPct } = require('./commercialPricingService');
const categoryRegistry = require('../../utils/commercial/categoryRegistry');
const { scopeSettings, validateScopes } = require('../../utils/commercial/scopeDefaults');
const { canonicalCountry } = require('../../utils/commercial/regions');
const { engineSettings, proposalSettings, validateEngine, validateProposal } = require('./dealEngineSettings');

const { Audit } = PricingConfig;
const KEY = 'default';

// Upper bounds a Finance edit is checked against - generous, but they stop an obvious typo (19
// entered as 1900%) from reaching a quote. Fractions (0.19 = 19%).
// supplierDiscountPct's own ceiling is deliberately 1 (100%), not 0.5 like the others: a supplier
// giving a product away outright is a real (if rare) negotiated term, not a typo - it legitimately
// zeroes the line's net cost (never negative) and must be allowed to save.
const LEVER_MAX = { overheadPct: 0.5, contingencyPct: 0.25, profitPct: 0.5, salesBonusPct: 0.5, engineeringIncentivePct: 0.5, categoryAdditionPct: 0.5, discountPct: 0.5, supplierDiscountPct: 1 };
const VAT_MAX = 0.3;

/** The live configuration, created from the brief section 3.3 defaults on first use. */
async function getActiveConfig() {
  const existing = await PricingConfig.findOne({ key: KEY }).lean();
  if (existing) return normalize(existing);
  try {
    // A NEW configuration starts on Config v13's method and initial values (GP, Bonus and EBITDA Pricing).
    await PricingConfig.create({ key: KEY, version: 1, pricingMethod: 'gp', levers: { ...V13_DEFAULT_LEVERS }, salesLimits: { categoryAdditionDefaultPct: 0 }, note: 'Initial defaults - Config v13 (GP, bonus and EBITDA pricing)' });
  } catch (err) {
    if (err?.code !== 11000) throw err; // a concurrent first call seeded it
  }
  return normalize(await PricingConfig.findOne({ key: KEY }).lean());
}

/**
 * Developer Note Rev 01 L3 (MD decision 17 Dec 2026): the one yield, kWh per kWp a year, that the CRM
 * lead size helper and the public website calculator both use. Read-only: never creates the config
 * (the public website feed calls this), so with no config yet it is the default.
 */
async function quickEstimateYield() {
  const doc = await PricingConfig.findOne({ key: KEY }).select('engine').lean();
  return engineSettings(doc).yield.quickEstimateKwhPerKwp;
}

function normalize(doc) {
  const vat = doc.vatPctByCountry instanceof Map ? Object.fromEntries(doc.vatPctByCountry) : { ...(doc.vatPctByCountry || {}) };
  const pricingMethod = methodOf(doc.pricingMethod);
  // A config document saved before 4 Dec 2026 ("Supplier Discount & Net COGS Pricing") has no
  // levers.supplierDiscountPct at all - .lean() reads bypass the schema's own `default: 0`, so it
  // would otherwise read back as undefined (never invented as anything but 0, the one honest value
  // for "this configuration predates the field").
  const levers = { ...doc.levers, supplierDiscountPct: doc.levers?.supplierDiscountPct ?? 0 };
  return { ...doc, levers, pricingMethod, ...leverResult(levers, pricingMethod), vatPctByCountry: vat, categoryOverrides: doc.categoryOverrides || {}, engine: engineSettings(doc), proposal: proposalSettings(doc), scopes: scopeSettings(doc) };
}

/** The markup multiplier and the resulting GP % (no category addition or discount) of a set of levers. */
function leverResult(levers, pricingMethod) {
  try {
    return { markupMultiplier: markupMultiplier(levers || {}, pricingMethod), resultingGpPct: resultingGpPct(levers || {}, pricingMethod) };
  } catch {
    return { markupMultiplier: null, resultingGpPct: null };
  }
}

/** Config v13 rule: sales bonus % + engineering incentive % strictly below 100% (default levers and every category override). */
function assertBonusBelowHundred(next) {
  const check = (label, l) => {
    const sum = (l.salesBonusPct || 0) + (l.engineeringIncentivePct || 0);
    if (!(sum < 1)) throw new ApiError(`${label}: sales bonus % + engineering incentive % must be below 100% (it is ${Math.round(sum * 1000) / 10}%). Nothing was saved.`, 400);
  };
  check('Pricing levers', next.levers || {});
  for (const [category, o] of Object.entries(next.categoryOverrides || {})) check(category, { ...next.levers, ...o });
}

/**
 * Levers a NEW revision starts with: the configuration's levers (the project's own configuration
 * when it has one - getEffectiveConfig). Config v13 (MD, 2 Dec 2026): per-category overrides are no
 * longer taken - a category's levers (e.g. Agriculture Pumping) are set on each project's Pricing
 * Config tab. `category` is kept in the signature for the callers.
 */
// eslint-disable-next-line no-unused-vars
function leversFor(config, category) {
  const base = {};
  for (const k of LEVER_KEYS) base[k] = config.levers[k];
  return base;
}

const SALES_LIMIT_KEYS = ['categoryAdditionDefaultPct', 'categoryAdditionMinPct', 'categoryAdditionMaxPct', 'discountMaxPct', 'concessionCeilingPct', 'gpFloorPct'];

/** R7: the Sales-limits row for `category`, falling back to the default row for any field the sector has no override of its own for. */
function salesLimitsFor(config, category) {
  const base = { ...config.salesLimits };
  const override = config.salesLimitsBySector?.[category] || {};
  for (const k of SALES_LIMIT_KEYS) if (typeof override[k] === 'number') base[k] = override[k];
  return base;
}

/** VAT fraction for a country, or undefined when the configuration has none. */
function vatFor(config, country) {
  // Keys are the canonical country names (utils/commercial/regions.js COMMERCIAL_COUNTRIES).
  const v = config.vatPctByCountry?.[canonicalCountry(country) || country];
  return typeof v === 'number' ? v : undefined;
}

function assertFraction(name, value, max) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) {
    throw new ApiError(`${name} must be a percentage between 0% and ${Math.round(max * 100)}%.`, 400);
  }
}

/**
 * The configuration `current` with `patch` applied, every value validated - the ONE set of rules for
 * the global configuration and for a project's own configuration (updateProjectConfig). Pure: writes
 * nothing.
 */
async function buildNextConfig(current, patch) {
  const next = {
    pricingMethod: methodOf(current.pricingMethod),
    levers: { ...current.levers },
    vatPctByCountry: { ...current.vatPctByCountry },
    categoryOverrides: { ...current.categoryOverrides },
    discountAuthorityPct: current.discountAuthorityPct,
    salesLimits: { ...current.salesLimits },
    salesLimitsBySector: { ...current.salesLimitsBySector },
    personalLimits: [...(current.personalLimits || [])],
    requireMdApprovalForPolicyChange: current.requireMdApprovalForPolicyChange,
    erpCostAccountCodes: { ...current.erpCostAccountCodes },
    engine: current.engine,
    proposal: current.proposal,
    scopes: current.scopes || scopeSettings(null),
  };
  if (patch.scopes !== undefined) next.scopes = validateScopes(patch.scopes, next.scopes);
  if (patch.engine !== undefined) next.engine = validateEngine(patch.engine, current.engine);
  if (patch.proposal !== undefined) next.proposal = validateProposal(patch.proposal, current.proposal);
  if (patch.levers && typeof patch.levers === 'object') {
    for (const k of LEVER_KEYS) {
      if (patch.levers[k] === undefined) continue;
      const v = Number(patch.levers[k]);
      assertFraction(k, v, LEVER_MAX[k]);
      next.levers[k] = v;
    }
  }
  if (patch.vatPctByCountry && typeof patch.vatPctByCountry === 'object') {
    for (const [country, raw] of Object.entries(patch.vatPctByCountry)) {
      const name = String(country).trim().slice(0, 60);
      if (!name) continue;
      if (raw === null) {
        delete next.vatPctByCountry[name];
        continue;
      }
      const v = Number(raw);
      assertFraction(`VAT for ${name}`, v, VAT_MAX);
      next.vatPctByCountry[name] = v;
    }
  }
  if (patch.categoryOverrides && typeof patch.categoryOverrides === 'object') {
    // Config v13: category overrides are not taken any more - only clearing them is accepted.
    if (Object.values(patch.categoryOverrides).some(v => v && typeof v === 'object' && Object.keys(v).length)) {
      throw new ApiError('Per-category pricing overrides are no longer used - set the levers on the project\'s Pricing Config tab instead.', 400);
    }
    const overrides = {};
    for (const [category, levers] of Object.entries(patch.categoryOverrides)) {
      if (!categoryRegistry.isKnown(category)) throw new ApiError(`Unknown category "${category}".`, 400);
      if (!levers || typeof levers !== 'object') continue;
      const clean = {};
      for (const k of LEVER_KEYS) {
        if (levers[k] === undefined || levers[k] === null || levers[k] === '') continue;
        const v = Number(levers[k]);
        assertFraction(`${category} ${k}`, v, LEVER_MAX[k]);
        clean[k] = v;
      }
      if (Object.keys(clean).length) overrides[category] = clean;
    }
    next.categoryOverrides = overrides;
  }
  if (patch.discountAuthorityPct !== undefined) {
    const v = Number(patch.discountAuthorityPct);
    assertFraction('Discount authority', v, 0.5);
    next.discountAuthorityPct = v;
  }
  // R6/R7: Sales limits - min/max/ceiling may be explicitly cleared back to "not set" (null), since
  // an unset limit is a valid, intentional state (R9 skips it rather than enforcing a guess), unlike
  // every other fraction field above where null/omitted just means "leave unchanged".
  if (patch.salesLimits && typeof patch.salesLimits === 'object') {
    const unboundedKeys = ['categoryAdditionMinPct', 'categoryAdditionMaxPct', 'concessionCeilingPct'];
    for (const k of SALES_LIMIT_KEYS) {
      if (patch.salesLimits[k] === undefined) continue;
      if (patch.salesLimits[k] === null) {
        if (unboundedKeys.includes(k)) { next.salesLimits[k] = null; continue; }
        throw new ApiError(`${k} cannot be cleared - it always needs a real value.`, 400);
      }
      const v = Number(patch.salesLimits[k]);
      assertFraction(k, v, 1);
      next.salesLimits[k] = v;
    }
    if (
      next.salesLimits.categoryAdditionMinPct != null &&
      next.salesLimits.categoryAdditionMaxPct != null &&
      next.salesLimits.categoryAdditionMinPct > next.salesLimits.categoryAdditionMaxPct
    ) {
      throw new ApiError('Category addition minimum cannot be above the maximum.', 400);
    }
  }
  if (patch.salesLimitsBySector && typeof patch.salesLimitsBySector === 'object') {
    const overrides = {};
    for (const [category, limits] of Object.entries(patch.salesLimitsBySector)) {
      if (!categoryRegistry.isKnown(category)) throw new ApiError(`Unknown category "${category}".`, 400);
      if (!limits || typeof limits !== 'object') continue;
      const clean = {};
      for (const k of SALES_LIMIT_KEYS) {
        if (limits[k] === undefined || limits[k] === null || limits[k] === '') continue;
        const v = Number(limits[k]);
        assertFraction(`${category} ${k}`, v, 1);
        clean[k] = v;
      }
      if (Object.keys(clean).length) overrides[category] = clean;
    }
    next.salesLimitsBySector = overrides;
  }
  // D10: per-person limits - the whole list is replaced; a row with both limits blank is dropped.
  if (patch.personalLimits !== undefined) {
    if (!Array.isArray(patch.personalLimits)) throw new ApiError('personalLimits must be a list of { user, discountMaxPct, netApprovalLimitEgp }.', 400);
    const User = require('../../models/userModel'); // eslint-disable-line global-require
    const rows = [];
    const seen = new Set();
    for (const row of patch.personalLimits) {
      const userId = String((row && row.user) || '');
      if (!/^[a-f0-9]{24}$/i.test(userId)) throw new ApiError('Each personal limit needs a user.', 400);
      if (seen.has(userId)) throw new ApiError('A person can have only one row of personal limits.', 400);
      seen.add(userId);
      // eslint-disable-next-line no-await-in-loop
      const user = await User.findById(userId).select('name').lean();
      if (!user) throw new ApiError(`User ${userId} not found.`, 400);
      const blank = v => v === undefined || v === null || v === '';
      let discountMaxPct = null;
      if (!blank(row.discountMaxPct)) {
        discountMaxPct = Number(row.discountMaxPct);
        assertFraction(`${user.name} maximum discount`, discountMaxPct, LEVER_MAX.discountPct);
      }
      let netApprovalLimitEgp = null;
      if (!blank(row.netApprovalLimitEgp)) {
        netApprovalLimitEgp = Number(row.netApprovalLimitEgp);
        if (!Number.isFinite(netApprovalLimitEgp) || netApprovalLimitEgp < 0 || netApprovalLimitEgp > 1e12) throw new ApiError(`${user.name} approval limit must be an amount in EGP.`, 400);
      }
      if (discountMaxPct == null && netApprovalLimitEgp == null) continue;
      rows.push({ user: userId, userName: user.name || null, discountMaxPct, netApprovalLimitEgp });
    }
    next.personalLimits = rows;
  }
  if (patch.requireMdApprovalForPolicyChange !== undefined) {
    next.requireMdApprovalForPolicyChange = !!patch.requireMdApprovalForPolicyChange;
  }
  if (patch.erpCostAccountCodes && typeof patch.erpCostAccountCodes === 'object') {
    const ChartOfAccount = require('../../models/accounting/chartOfAccountModel'); // eslint-disable-line global-require
    for (const k of ['overhead', 'contingency', 'salesBonus', 'engineeringIncentive']) {
      if (patch.erpCostAccountCodes[k] === undefined) continue;
      if (patch.erpCostAccountCodes[k] === null || patch.erpCostAccountCodes[k] === '') {
        next.erpCostAccountCodes[k] = null;
        continue;
      }
      const code = String(patch.erpCostAccountCodes[k]).trim();
      // eslint-disable-next-line no-await-in-loop
      const account = await ChartOfAccount.findOne({ code }).select('type').lean();
      if (!account) throw new ApiError(`No Chart of Accounts entry with code "${code}".`, 400);
      if (account.type !== 'cogs') throw new ApiError(`Account "${code}" is not a COGS account - Average Cost lines must reference a COGS account.`, 400);
      next.erpCostAccountCodes[k] = code;
    }
  }
  // Config v13: the GP method is adopted once and never returned from (v12 revisions keep their own
  // method anyway - pricing.pricingMethod).
  if (patch.pricingMethod !== undefined) {
    if (!['pool', 'gp'].includes(patch.pricingMethod)) throw new ApiError('pricingMethod must be "gp".', 400);
    if (patch.pricingMethod === 'pool' && next.pricingMethod === 'gp') throw new ApiError('The configuration uses the GP, bonus and EBITDA method (Config v13) - it cannot be switched back to the markup-pool method.', 400);
    next.pricingMethod = patch.pricingMethod;
  }
  assertBonusBelowHundred(next);
  return next;
}

/**
 * Finance update. `patch` uses fractions: { levers: {...}, vatPctByCountry: {...}, categoryOverrides, discountAuthorityPct, note }.
 * Increments the version and appends an audit row with the before/after values. Never touches revisions.
 */
async function updateConfig(patch, { userId = null, userName = null } = {}) {
  // R8: "a save needs a reason" - previously optional (defaulted to an empty string). Checked here,
  // not just in the controller/validator, so a direct API call can't skip it either.
  const note = String(patch.note || '').trim().slice(0, 500);
  if (!note) throw new ApiError('A reason is required to save a pricing configuration change.', 400);

  const current = await getActiveConfig();
  const next = await buildNextConfig(current, patch);

  const before = {
    pricingMethod: current.pricingMethod,
    levers: current.levers, vatPctByCountry: current.vatPctByCountry, categoryOverrides: current.categoryOverrides,
    discountAuthorityPct: current.discountAuthorityPct, salesLimits: current.salesLimits, salesLimitsBySector: current.salesLimitsBySector, personalLimits: current.personalLimits || [],
    requireMdApprovalForPolicyChange: current.requireMdApprovalForPolicyChange, engine: current.engine, proposal: current.proposal, scopes: current.scopes,
  };
  const version = current.version + 1;
  const updated = await PricingConfig.findOneAndUpdate(
    { key: KEY, version: current.version }, // optimistic concurrency: two simultaneous edits can't both win
    { $set: { ...next, version, note, updatedBy: userId, updatedByName: userName } },
    { new: true }
  ).lean();
  if (!updated) throw new ApiError('The pricing configuration was changed by someone else - reload and try again.', 409);
  await Audit.create({ configKey: KEY, version, before, after: next, note, changedBy: userId, changedByName: userName });
  const result = normalize(updated);
  // L3 (MD decision 17 Dec 2026): the website calculator reads the quick-estimate yield from its
  // build-time feed, so a change starts the same website rebuild a Publish does (best-effort, never
  // blocks the save; a no-op where the deploy hook is not configured).
  if (current.engine?.yield?.quickEstimateKwhPerKwp !== result.engine?.yield?.quickEstimateKwhPerKwp) {
    // eslint-disable-next-line global-require
    require('../website/deployService').triggerPublishDeploy().catch(() => {});
  }
  return result;
}

/** D10: the person's own limits ({ discountMaxPct, netApprovalLimitEgp }), or null when the MD set none. */
function personalLimitsFor(config, userId) {
  if (!userId) return null;
  const row = ((config && config.personalLimits) || []).find(r => r && String(r.user) === String(userId));
  return row ? { discountMaxPct: row.discountMaxPct ?? null, netApprovalLimitEgp: row.netApprovalLimitEgp ?? null } : null;
}

async function getHistory(limit = 50) {
  return Audit.find({ configKey: KEY }).sort({ version: -1 }).limit(Math.min(Math.max(limit, 1), 200)).lean();
}

/**
 * Who may change the configuration: the Commercial MD or the Sales and Commercial Director - from
 * the DB-loaded memberships only. Pricing confidentiality (26 Nov 2026, MD decision): ERP admins
 * (Finance) no longer manage it - it holds the overhead, profit and Sales Bonus (commission) rates.
 */
function canManagePricingConfig(user) {
  const memberships = Array.isArray(user?.systemMemberships) ? user.systemMemberships : [];
  // 30 Nov 2026 (Part B3): "Only the MD sees Pricing Configuration" - page and API, read and write.
  return memberships.some(m => m.isActive && m.system === 'COMMERCIAL' && m.role === 'md');
}

/**
 * R8: "MD approval of a policy change is optional; build it as a setting (off by default)."
 * canManagePricingConfig above stays the base gate (md/commercial_director/ERP admin may open and
 * save the page at all); when the config's own requireMdApprovalForPolicyChange flag is on, this
 * additionally narrows an actual SAVE to the Commercial MD (or ERP admin) only - a Commercial
 * Director can still view everything but a save is refused with a clear reason.
 */
function assertCanSavePolicyChange(user, config) {
  if (!canManagePricingConfig(user)) {
    throw new ApiError('Only the Sales and Commercial Director or the MD can change the pricing configuration.', 403);
  }
  if (!config.requireMdApprovalForPolicyChange) return;
  const memberships = Array.isArray(user?.systemMemberships) ? user.systemMemberships : [];
  const isMdOrAdmin = memberships.some(m => m.isActive && m.system === 'COMMERCIAL' && m.role === 'md');
  if (!isMdOrAdmin) {
    throw new ApiError('This pricing configuration requires MD approval for any change (a setting on this page) - only the Managing Director can save it.', 403);
  }
}

/* ======================= Project-level Pricing Config (2 Dec 2026) =======================
 * A project's configuration = the global configuration with the project's OWN overrides on top
 * (models/commercial/projectPricingConfigModel.js). Only overridden settings are stored, each by its
 * path: a setting the project never changed keeps following the global configuration; an overridden
 * one keeps its project value whatever the global configuration does later. Same validation
 * (buildNextConfig), same pricing engine, same audit log (configKey "project:<id>").
 */
const { AsyncLocalStorage } = require('async_hooks');
const mongoose = require('mongoose');

/** The settings a project can override - every editable field of the configuration. */
const CONFIG_FIELDS = ['levers', 'vatPctByCountry', 'discountAuthorityPct', 'salesLimits', 'salesLimitsBySector', 'personalLimits', 'requireMdApprovalForPolicyChange', 'erpCostAccountCodes', 'engine', 'proposal', 'scopes'];
const ProjectPricingConfig = () => require('../../models/commercial/projectPricingConfigModel'); // eslint-disable-line global-require

const isPlainObject = v => !!v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const jsonClone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const pathKey = path => path.join('.');

function pickFields(config) {
  return Object.fromEntries(CONFIG_FIELDS.map(k => [k, jsonClone(config[k])]));
}

/** Leaf settings of a configuration: Map(pathKey -> {path, value}). Arrays (personal limits, lists) are one setting. */
function flattenSettings(obj, prefix = [], out = new Map()) {
  for (const [k, v] of Object.entries(obj || {})) {
    const path = [...prefix, k];
    if (isPlainObject(v) && Object.keys(v).length) flattenSettings(v, path, out);
    else if (!(isPlainObject(v) && !Object.keys(v).length)) out.set(pathKey(path), { path, value: v === undefined ? null : v });
  }
  return out;
}

/** The global configuration with `overrides` ([{path, value}]) set on top. Never mutates the input. */
function applyOverrides(globalConfig, overrides) {
  const out = { ...globalConfig, ...pickFields(globalConfig) };
  for (const o of overrides || []) {
    if (!Array.isArray(o.path) || !o.path.length || !CONFIG_FIELDS.includes(o.path[0])) continue;
    let node = out;
    for (const seg of o.path.slice(0, -1)) {
      if (!isPlainObject(node[seg])) node[seg] = {};
      node = node[seg];
    }
    node[o.path[o.path.length - 1]] = jsonClone(o.value);
  }
  return out;
}

const sameValue = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Validates a project id and loads the project (404 when it does not exist). */
async function loadProject(projectId) {
  if (!mongoose.Types.ObjectId.isValid(String(projectId || ''))) throw new ApiError('Invalid project id.', 400);
  const project = await mongoose.connection.db.collection('commercialprojects').findOne({ _id: new mongoose.Types.ObjectId(String(projectId)) }, { projection: { projectCode: 1, dealNumber: 1, name: 1, category: 1, country: 1, archived: 1 } });
  if (!project) throw new ApiError('Deal Engine project not found.', 404);
  return project;
}

/**
 * The configuration a project prices with: global + the project's overrides. Same shape as
 * getActiveConfig() (version = the global version), plus `scope`: { projectId, projectVersion,
 * overrides: [pathKey], updatedAt, updatedByName }. Without a project id (or no overrides) it is the
 * global configuration.
 */
async function getEffectiveConfig(projectId) {
  const global = await getActiveConfig();
  if (!projectId || !mongoose.Types.ObjectId.isValid(String(projectId))) return global;
  const doc = await ProjectPricingConfig().findOne({ project: projectId }).lean();
  const overrides = doc?.overrides || [];
  const applied = overrides.length ? applyOverrides(global, overrides) : global;
  const effective = overrides.length ? { ...applied, ...leverResult(applied.levers, applied.pricingMethod) } : applied;
  return {
    ...effective,
    scope: { projectId: String(projectId), projectVersion: doc?.version || 0, overrides: overrides.map(o => pathKey(o.path)), updatedAt: doc?.updatedAt || null, updatedByName: doc?.updatedByName || null, note: doc?.note || '' },
  };
}

/** Everything the project Pricing Config tab shows: the effective values, the global ones and which settings are overridden. */
async function getProjectConfigView(projectId) {
  const project = await loadProject(projectId);
  const [effective, global, doc] = await Promise.all([getEffectiveConfig(project._id), getActiveConfig(), ProjectPricingConfig().findOne({ project: project._id }).lean()]);
  const globalFlat = flattenSettings(pickFields(global));
  return {
    ...effective,
    global: pickFields(global),
    globalVersion: global.version,
    project: { id: String(project._id), projectCode: project.projectCode, dealNumber: project.dealNumber || null, name: project.name, category: project.category, country: project.country, archived: !!project.archived },
    overrides: (doc?.overrides || []).map(o => ({ key: pathKey(o.path), path: o.path, value: o.value, globalValue: globalFlat.get(pathKey(o.path))?.value ?? null, at: o.at, byName: o.byName })),
  };
}

async function writeProjectOverrides(project, doc, overrides, { note, userId, userName, audit }) {
  const PPC = ProjectPricingConfig();
  const version = (doc?.version || 0) + 1;
  let saved;
  if (!doc) {
    try {
      saved = (await PPC.create({ project: project._id, version, overrides, note, updatedBy: userId, updatedByName: userName })).toObject();
    } catch (err) {
      if (err?.code === 11000) throw new ApiError('The project pricing configuration was changed by someone else - reload and try again.', 409);
      throw err;
    }
  } else {
    saved = await PPC.findOneAndUpdate({ _id: doc._id, version: doc.version }, { $set: { overrides, version, note, updatedBy: userId, updatedByName: userName } }, { new: true }).lean();
    if (!saved) throw new ApiError('The project pricing configuration was changed by someone else - reload and try again.', 409);
  }
  await Audit.create({ configKey: `project:${project._id}`, version, before: { overrides: (doc?.overrides || []).map(o => ({ key: pathKey(o.path), value: o.value })) }, after: { overrides: overrides.map(o => ({ key: pathKey(o.path), value: o.value })), ...audit }, note, changedBy: userId, changedByName: userName });
  return saved;
}

/**
 * Saves a change to ONE project's configuration. `patch` is the same shape the global page sends;
 * every setting whose value it changes (against the project's current effective value) becomes - or
 * stays - a project override; nothing global and no other project is touched. Validated with the
 * global rules. A reason is required. Never re-prices a revision (see revisionService applyCurrentConfig).
 */
async function updateProjectConfig(projectId, patch, { userId = null, userName = null } = {}) {
  const note = String(patch?.note || '').trim().slice(0, 500);
  if (!note) throw new ApiError('A reason is required to save a pricing configuration change.', 400);
  const project = await loadProject(projectId);
  if (project.archived) throw new ApiError(`Deal ${project.dealNumber || project.projectCode} is archived - its pricing configuration cannot be changed.`, 409);
  const global = await getActiveConfig();
  const doc = await ProjectPricingConfig().findOne({ project: project._id }).lean();
  const before = applyOverrides(global, doc?.overrides || []);
  const next = await buildNextConfig(before, patch || {});
  const beforeFlat = flattenSettings(pickFields(before));
  const nextFlat = flattenSettings(pickFields(next));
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
  await writeProjectOverrides(project, doc, [...map.values()], { note, userId, userName, audit: { changed } });
  return getEffectiveConfig(project._id);
}

/**
 * Resets project overrides back to the global configuration: `paths` (each a setting or a group,
 * e.g. "levers.profitPct" or "engine.mc4"), or every override when `paths` is null. A reason is required.
 */
async function resetProjectConfig(projectId, { paths = null, note, userId = null, userName = null } = {}) {
  const reason = String(note || '').trim().slice(0, 500);
  if (!reason) throw new ApiError('A reason is required to reset the project pricing configuration.', 400);
  const project = await loadProject(projectId);
  if (project.archived) throw new ApiError(`Deal ${project.dealNumber || project.projectCode} is archived - its pricing configuration cannot be changed.`, 409);
  const doc = await ProjectPricingConfig().findOne({ project: project._id }).lean();
  const current = doc?.overrides || [];
  if (paths !== null && (!Array.isArray(paths) || !paths.length || paths.some(x => typeof x !== 'string' || !x.trim()))) throw new ApiError('Name the settings to reset.', 400);
  const hit = o => paths === null || paths.some(x => pathKey(o.path) === x || pathKey(o.path).startsWith(`${x}.`));
  const removed = current.filter(hit);
  if (!removed.length) return getEffectiveConfig(project._id);
  await writeProjectOverrides(project, doc, current.filter(o => !hit(o)), { note: reason, userId, userName, audit: { reset: paths === null ? 'all' : removed.map(o => pathKey(o.path)) } });
  return getEffectiveConfig(project._id);
}

async function getProjectHistory(projectId, limit = 50) {
  const project = await loadProject(projectId);
  return Audit.find({ configKey: `project:${project._id}` }).sort({ version: -1 }).limit(Math.min(Math.max(limit, 1), 200)).lean();
}

/* The configuration a calculation runs with. revisionService runs a project's calculation inside
 * withConfigScope(effectiveConfig, ...) so lookups deep in the BOQ build (the Price Book exchange
 * rates) use the PROJECT's configuration without passing it through every function. */
const configScope = new AsyncLocalStorage();
const withConfigScope = (config, fn) => configScope.run(config, fn);
const scopedConfig = () => configScope.getStore() || null;

/** Read-only preview for the Pricing Configuration page: m and the resulting GP % of the given levers (nothing saved). */
function previewLevers(levers, pricingMethod = 'gp') {
  const l = {};
  for (const k of LEVER_KEYS) if (levers && levers[k] !== undefined && levers[k] !== null && levers[k] !== '') l[k] = Number(levers[k]);
  const sum = (l.salesBonusPct || 0) + (l.engineeringIncentivePct || 0);
  if (!(sum < 1)) return { pricingMethod: methodOf(pricingMethod), markupMultiplier: null, resultingGpPct: null, error: 'Sales bonus % + engineering incentive % must be below 100%.' };
  return { pricingMethod: methodOf(pricingMethod), ...leverResult(l, pricingMethod), error: null };
}

module.exports = {
  previewLevers, assertBonusBelowHundred,
  getEffectiveConfig, getProjectConfigView, updateProjectConfig, resetProjectConfig, getProjectHistory, applyOverrides, flattenSettings, CONFIG_FIELDS,
  withConfigScope, scopedConfig, buildNextConfig,
  getActiveConfig, quickEstimateYield, leversFor, salesLimitsFor, personalLimitsFor, vatFor, updateConfig, getHistory,
  canManagePricingConfig, assertCanSavePolicyChange, LEVER_MAX, VAT_MAX, SALES_LIMIT_KEYS,
};
