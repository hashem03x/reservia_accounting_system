const mongoose = require('mongoose');
const ApiError = require('../../utils/apiError');
const CommercialProject = require('../../models/commercial/commercialProjectModel');
const CommercialRevision = require('../../models/commercial/commercialRevisionModel');
const CommercialApproval = require('../../models/commercial/commercialApprovalModel');
const CommercialSupplier = require('../../models/commercial/supplierModel');
const boqService = require('./boqService');
const pricingConfigService = require('./pricingConfigService');
const { isBelowGpFloor, pickLevers, LEVER_KEYS, priceLines, withGrossProfit, pricingLeversOf } = require('./commercialPricingService');
const { resolveProjectRegion } = require('../../utils/commercial/regions');
const { computeMdRequired, invalidateForChanges, recordResets, syncProjectRollups, workflowStatus, computeReleaseStatus } = require('./approvalService');
const { fingerprints } = require('../../utils/commercial/approvalFingerprint');
const dealEngineSettings = require('./dealEngineSettings');
const { selectionsFromLines, supplierSummary, applySupplierSelections } = require('./boqSupplierSelection');
const { priceAcrossEquivalents } = require('./equivalentPricing');
const { linePriceFields, normalizeUnit } = require('./supplierPricing');
const { assertSalesPricingWithinLimits, assertLinePricingWithinLimits, canEditCosts, canSeePricing, canEdit, widestLevel, PROJECT_TAB_MATRIX } = require('../../utils/commercial/dealEnginePermissions');
const priceBook = require('./priceBookLookup');
const boqManualLines = require('./boqManualLines');
const revisionOptions = require('./revisionOptions');
const categoryRegistry = require('../../utils/commercial/categoryRegistry');
const { scopeSettings } = require('../../utils/commercial/scopeDefaults');
const Attachment = require('../../models/system/attachmentModel');
const scopeEngine = require('./scopeEngine');
const { targetApplies, hasTarget, solveTarget, standardLevers } = require('./targetPricing');
const { inBase, CLASSIFICATIONS, classificationOf } = require('../../utils/commercial/boqLineRules');
const { GP_DIRECT_MIN, needsGpApproval } = require('../../utils/commercial/gpRule');
const auditService = require('../system/auditService');
const { buildOm } = require('./omBuild');

// Reservia Commercial - revision lifecycle. Mirrors services/crm/quotationService.js's
// versioning: creating a new revision never edits a previous one, it flips the previous
// `isCurrent` to false and inserts a fresh document. Only the current revision is ever
// recomputed; superseded ones are a frozen historical snapshot from here on.
//
// Pricing levers (QA finding B3):
//   - a NEW revision starts from the Finance pricing configuration (pricingConfigService) and
//     records the configuration version + levers it used (`pricingConfigApplied`);
//   - a RECALCULATION keeps the revision's own levers (the rates used when it was priced) unless
//     the user changes them on the Pricing tab, or explicitly asks to re-apply the current
//     configuration (`applyCurrentConfig`). A Finance change never silently moves an open revision.

/** A revision's own levers AND its pricing method (Config v13: a revision always keeps its method). */
function storedLevers(revision) {
  return revision?.pricing ? pricingLeversOf(revision.pricing) : { pricingMethod: 'pool' };
}

/**
 * Feature 2/3/B3/B4 - a BOQ line's selected vendor AND its already-procured quantity
 * (orderedQty - Create PR's atomic guard against overspending the line) must survive editing,
 * recalculation, and a brand-new revision, even though boqLines is a COMPLETE rebuild from the
 * engine every time (built.lines above is plain objects with neither field, and no `_id` that
 * would match the old array's). Carried forward by `component` - the SAME key boqService.js
 * itself already uses for manual-override carry-forward (overridesByComponent), so a line is
 * matched identically whether the carried-forward value is a price override, a vendor, or an
 * ordered quantity. Losing orderedQty on a recalculation would silently let a line be
 * over-procured (Create PR would think the full BOQ quantity was still available) - exactly the
 * invariant this function exists to protect.
 */
function carryForwardVendors(newLines, oldLines) {
  if (!oldLines?.length) return newLines;
  const byComponent = new Map(oldLines.filter(l => l.vendor || l.orderedQty).map(l => [l.component, { vendor: l.vendor, orderedQty: l.orderedQty || 0 }]));
  if (!byComponent.size) return newLines;
  return newLines.map(line => {
    const carried = byComponent.get(line.component);
    if (!carried) return line;
    return { ...line, ...(carried.vendor ? { vendor: carried.vendor } : {}), ...(carried.orderedQty ? { orderedQty: carried.orderedQty } : {}) };
  });
}

/**
 * Manual BOQ overrides survive a recalculation (the rule in boqService.js#applyManualOverrides: an
 * override is applied ON TOP of the live recalculation). They are stored only on the lines
 * themselves (source 'override', with the auto values alongside), so they are read back from the
 * revision's own lines - only the field that really differs from the auto value is carried, so a
 * price override does not freeze a quantity the engineering would now change. The request's
 * overrides win; `null` for a component clears its override ("reset to auto").
 */
function carriedOverrides(oldLines, requested = {}) {
  const out = {};
  for (const l of oldLines || []) {
    if (l.source !== 'override') continue;
    const o = {};
    if (l.qty != null && l.qty !== l.autoQty) o.qty = l.qty;
    if (l.unitPrice != null && l.unitPrice !== l.autoUnitPrice) o.unitPrice = l.unitPrice;
    if (Object.keys(o).length) out[l.component] = l.notes ? { ...o, notes: l.notes } : o;
  }
  for (const [component, o] of Object.entries(requested || {})) {
    if (o === null) delete out[component];
    else if (o && typeof o === 'object') out[component] = { ...(out[component] || {}), ...o };
  }
  return out;
}

/** WB-40: a typed override can not do to a locked line what only an engineer with a reason may. */
function assertLockedLinesKept(lines, requested) {
  const emptied = v => v !== undefined && v !== null && !(Number(v) > 0);
  for (const line of lines.filter(l => l.locked)) {
    const override = requested?.[line.component];
    if (override && (emptied(override.qty) || emptied(override.unitPrice))) {
      throw new ApiError(`"${line.component}" is locked - an engineer or the MD removes it on the BOQ tab (remove or change the line) and gives the reason.`, 400);
    }
  }
}

/**
 * Part A3: the category addition % and discount % of each new line. A line keeps its own values from
 * the previous calculation (matched by component, like overrides and vendors); a revision priced
 * before per-line pricing (no line has its own values) seeds every line with its revision-level
 * values, so recalculating it does not move its price; any other new line starts at the category's
 * configured category addition and 0% discount. `bulk` (a revision-level categoryAdditionPct /
 * discountPct sent by an older client) sets that value on every line.
 */
function withLineLevers(lines, { priorLines = null, legacy = null, defaultCategoryAdditionPct = 0, bulk = {} } = {}) {
  const prior = new Map((priorLines || []).filter(l => typeof l.categoryAdditionPct === 'number').map(l => [l.component, l]));
  const legacyRevision = !!(priorLines && priorLines.length && !prior.size && legacy);
  const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return lines.map(l => {
    const p = prior.get(l.component);
    const categoryAdditionPct = num(bulk.categoryAdditionPct) ?? (p ? p.categoryAdditionPct : null) ?? (legacyRevision ? num(legacy.categoryAdditionPct) : null) ?? defaultCategoryAdditionPct;
    const discountPct = num(bulk.discountPct) ?? (p ? num(p.discountPct) : null) ?? (legacyRevision ? num(legacy.discountPct) : null) ?? 0;
    return { ...l, categoryAdditionPct, discountPct };
  });
}

/**
 * 4 Dec 2026 ("Supplier Discount & Net COGS Pricing") - a line's supplier discount survives a
 * recalculation exactly like its category addition/discount above: carried forward from the
 * revision it supersedes (matched by component), never silently reset to the Pricing Configuration
 * default just because the engineering/BOQ was recalculated. `source` records WHY the line has the
 * value it does - 'override' (a user typed it on the BOQ tab, explicit priority 1), 'inherited'
 * (falling through to the project/global configuration default, priority 2/3 - resolved by
 * priceLines itself via the levers argument, not stored as a per-line number here), or null (no
 * line-level value at all yet). Supplier-quotation-driven auto-population (priority 2 of the four
 * listed in the brief, "when a supplier quotation contains an explicit discount") is NOT implemented
 * in this pass - no Price Book supplier price carries a discount field today (see the delivery
 * report) - so this function only ever carries forward an EXPLICIT prior override.
 */
function withLineSupplierDiscount(lines, { priorLines = null, bulk = {} } = {}) {
  const prior = new Map((priorLines || []).filter(l => typeof l.supplierDiscountPct === 'number').map(l => [l.component, l]));
  const num = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1 ? v : null);
  return lines.map(l => {
    const p = prior.get(l.component);
    const bulkValue = num(bulk[l.component]?.supplierDiscountPct ?? bulk.supplierDiscountPct);
    const carried = bulkValue ?? (p ? num(p.supplierDiscountPct) : null);
    if (carried == null) return l; // no line-level value - priceLines falls back to the configuration's own default
    // A bulk/explicit value passed into THIS call is a real override; a value carried forward from
    // the prior revision keeps whatever it already was (an earlier override stays 'override'; an
    // earlier auto-inherited default - source null - stays null, never upgraded to 'override' just
    // by surviving a recalculation it was never touched by).
    return { ...l, supplierDiscountPct: carried, supplierDiscountSource: bulkValue != null ? 'override' : (p?.supplierDiscountSource ?? null) };
  });
}

/** Part A3: writes each line's selling figures (unit selling price, line selling total, margin, below cost). */
function withLineSelling(lines, levers, optionalLevers = levers) {
  const priced = priceLines(lines, levers);
  const asOption = optionalLevers === levers ? priced : priceLines(lines, optionalLevers);
  return lines.map((l, i) => {
    const kind = classificationOf(l);
    const p = kind === 'optional' ? asOption[i] : priced[i];
    const priceable = typeof l.total === 'number' && Number.isFinite(l.total);
    // An excluded line keeps its cost for internal use and has no selling price.
    const sells = priceable && kind !== 'excluded';
    return {
      ...l,
      categoryAdditionPct: p.categoryAdditionPct,
      discountPct: p.discountPct,
      // 4 Dec 2026: the list cost (L, unchanged meaning of `total`/`unitPrice` above), the supplier
      // discount actually applied (the line's own override, or the configuration's inherited
      // default - priceLines resolves which), and the resulting net cost (N) and net unit cost -
      // the "Final Line Item Cost" used by COGS, category addition, customer discount and markup
      // from here on. `source` is left as whatever withLineSupplierDiscount set ('override') or
      // null (inherited - no line-level value stored).
      supplierDiscountPct: priceable ? p.supplierDiscountPct : (l.supplierDiscountPct ?? null),
      supplierDiscountSource: l.supplierDiscountSource ?? null,
      listUnitPrice: l.unitPrice,
      listTotal: priceable ? p.listCost : l.total,
      supplierDiscountAmt: priceable ? p.supplierDiscountAmt : null,
      netUnitPrice: priceable && l.qty ? p.cost / l.qty : null,
      netTotal: priceable ? p.cost : null,
      // 2 Dec 2026: line cost + category addition - discount, both on the (net) cost (no markup).
      finalLineTotal: priceable ? p.finalLineTotal : null,
      unitAfterCategoryAddition: sells ? p.unitAfterCategoryAddition : null,
      lineAfterCategoryAddition: sells ? p.lineAfterCategoryAddition : null,
      unitSellingPrice: sells ? p.unitSellingPrice : null,
      lineSellingTotal: sells ? p.lineSellingTotal : null,
      lineMargin: sells ? p.lineMargin : null,
      lineMarginPct: sells ? p.lineMarginPct : null,
      belowCost: sells && p.belowCost,
    };
  });
}

/** What a recalculation changed - returned to the dashboard so the user sees the effect (never persisted). */
function recalcSummary(before, after) {
  const byComp = new Map((before.boqLines || []).map(l => [l.component, l]));
  const changedLines = [];
  for (const l of after.boqLines || []) {
    const b = byComp.get(l.component);
    if (!b) { changedLines.push({ component: l.component, change: 'added', qty: l.qty, unitPrice: l.unitPrice }); continue; }
    byComp.delete(l.component);
    const d = {};
    if ((b.qty ?? null) !== (l.qty ?? null)) d.qty = { from: b.qty ?? null, to: l.qty ?? null };
    if ((b.unitPrice ?? null) !== (l.unitPrice ?? null)) d.unitPrice = { from: b.unitPrice ?? null, to: l.unitPrice ?? null };
    if ((b.description || '') !== (l.description || '')) d.description = { from: b.description || '', to: l.description || '' };
    if (Object.keys(d).length) changedLines.push({ component: l.component, change: 'changed', ...d });
  }
  for (const b of byComp.values()) changedLines.push({ component: b.component, change: 'removed' });
  const pick = r => ({ boqTotal: r.boqTotal ?? null, netExclVat: r.pricing?.netExclVat ?? null, grossInclVat: r.pricing?.grossInclVat ?? null });
  return {
    revisionNumber: after.revisionNumber,
    previous: pick(before),
    current: pick(after),
    changedLines,
    overridesKept: (after.boqLines || []).filter(l => l.source === 'override').length,
    linesWithPriceNotes: (after.boqLines || []).filter(l => l.priceNote).map(l => l.component),
  };
}

const BLANK_WHEN_NO_COST = ['cogs', 'listCogs', 'basePrice', 'poolAmt', 'overheadAmt', 'contingencyAmt', 'profitAmt', 'salesBonusAmt', 'engineeringIncentiveAmt', 'netExclVat', 'vatAmt', 'grossInclVat', 'grossProfit', 'grossProfitPct', 'ebitda', 'ebitdaPctOfNet', 'ebitdaPctOfGp', 'operatingProfit', 'operatingProfitPct'];
const totalOf = lines => lines.filter(inBase).reduce((s, l) => s + (l.total || 0), 0);

/**
 * Prices the whole BOQ. A combined project (C-04, C-05) also gets one subtotal per scope, and its PV
 * figures (price per kWp, payback, feasibility) come from the main scope's lines alone.
 */
function priceRevisionLines({ lines, boqTotal, kWp, vatPct, levers, discountAuthorityPct, extraScopes, category, engineeringMode }) {
  const price = (subset, total, size) => boqService.priceBoq({ boqTotal: total, kWp: size, vatPct, levers, discountAuthorityPct, lines: subset });
  const pricing = price(lines, boqTotal, kWp);
  let mainPricing = pricing;
  let mainTotal = boqTotal;
  let scopeTotals;
  if (extraScopes?.length) {
    const of = key => lines.filter(l => (l.scopeKey || 'main') === key);
    mainTotal = totalOf(of('main'));
    mainPricing = price(of('main'), mainTotal, kWp);
    pricing.perKwpExclVat = mainPricing.perKwpExclVat;
    pricing.perKwpInclVat = mainPricing.perKwpInclVat;
    scopeTotals = [{ key: 'main', category }, ...extraScopes].map(scope => {
      const part = scope.key === 'main' ? mainPricing : price(of(scope.key), totalOf(of(scope.key)), null);
      const { cogs, netExclVat, vatAmt, grossInclVat, grossProfit, grossProfitPct } = part;
      return { key: scope.key, category: scope.category, cogs, netExclVat, vatAmt, grossInclVat, grossProfit, grossProfitPct };
    });
  }
  // No priced line yet: no price at all, never a price of 0.
  if (!(pricing.cogs > 0) && targetApplies(category, engineeringMode)) for (const k of BLANK_WHEN_NO_COST) pricing[k] = null;
  return { pricing, mainPricing, mainTotal, scopeTotals };
}

const plainList = list => (list || []).map(x => (x && typeof x.toObject === 'function' ? x.toObject() : x));
// An option keeps a field it had: an emptied list is written as [], a field it never had stays absent.
const keep = (next, had) => (next && next.length ? next : had && had.length ? [] : undefined);

/** A warning keeps the reason given for it while the same code is still raised in the same scope. */
function withReasons(warnings, prior) {
  return warnings.map(w => {
    const old = (prior || []).find(p => p.code === w.code && (p.scopeKey || 'main') === w.scopeKey && p.reason);
    return old ? { ...w, reason: old.reason, reasonBy: old.reasonBy, reasonByName: old.reasonByName, reasonAt: old.reasonAt } : w;
  });
}

/** VAT fraction for a project: an explicit override, else the revision's own, else the configured rate for the country. */
function resolveVat({ project, config, pricingOverrides, revision }) {
  if (typeof pricingOverrides?.vatPct === 'number') return pricingOverrides.vatPct;
  if (revision && typeof revision.pricing?.vatPct === 'number' && revision.pricingConfigApplied?.source) return revision.pricing.vatPct;
  const configured = pricingConfigService.vatFor(config, project.country);
  if (configured !== undefined) return configured;
  if (revision && typeof revision.pricing?.vatPct === 'number') return revision.pricing.vatPct;
  throw new ApiError(`VAT rate is not configured for country "${project.country}" - enter it explicitly.`, 400);
}

// Engineering-input fields that name a Price Book item (by key or by model text).
const INPUT_ITEM_KEYS = ['moduleKey', 'batteryKey', 'inverterKey', 'pvModuleKey', 'hybridInverterKey', 'pumpKey', 'motorKey'];
const INPUT_ITEM_MODELS = { pvModuleModel: 'PV Modules', inverterModel: 'Solar Inverters' };

/**
 * A5 "a BOQ line whose Price Book item no longer exists must be named as missing on Recalculate,
 * not zeroed or failed": when the calculation stops because an item it needs is gone (removed,
 * archived or rolled back), the error names each BOQ line and its item, and nothing is saved - the
 * revision keeps its last figures. Returns null when `err` is something else.
 */
async function namedMissingItems(err, engineeringInput = {}, revision = null) {
  const msg = String((err && err.message) || '');
  // Only the Price Book key lookup's "no longer exists" and an engine's bare "... is not in the Price
  // Book" error are named here; the engines' own actionable messages (archived, incomplete data) stay.
  const lookupMissing = !!(err && err.details && err.details.missingItems);
  const engineMissing = !!err && !err.operational && /not in the Price Book/i.test(msg);
  if (!lookupMissing && !engineMissing) return null;
  const lines = (revision && revision.boqLines) || [];
  const lineFor = (key, model) => lines.find(l => (key && l.materialItemKey === key) || (model && (l.description || '').includes(model)));
  const missing = [];
  for (const field of INPUT_ITEM_KEYS) {
    const key = engineeringInput[field];
    // eslint-disable-next-line no-await-in-loop
    if (key && !(await priceBook.findLiveItemByKey(key))) missing.push({ component: lineFor(key)?.component || field, item: key });
  }
  for (const [field, component] of Object.entries(INPUT_ITEM_MODELS)) {
    const model = engineeringInput[field];
    if (model && msg.includes(model)) missing.push({ component: lineFor(null, model)?.component || component, item: model });
  }
  for (const l of lines) {
    // eslint-disable-next-line no-await-in-loop
    if (l.materialItemKey && !missing.some(m => m.item === l.materialItemKey) && msg.includes(l.materialItemKey) && !(await priceBook.findLiveItemByKey(l.materialItemKey))) missing.push({ component: l.component, item: l.materialItemKey });
  }
  if (!missing.length) return null;
  const list = missing.map(m => `"${m.component}" uses "${m.item}"`).join('; ');
  return new ApiError(`Recalculate stopped - these BOQ lines use Price Book items that no longer exist (removed, archived or rolled back): ${list}. Choose a replacement on Engineering Input; nothing was changed and the other lines keep their prices.`, 400, { missingItems: missing });
}

async function computeAndSave(project, rawEngineeringInput, { manualOverrides = {}, pricingOverrides = {}, userId, revision = null, applyCurrentConfig = false, supplierSelections = null, manualLines = null, itemPicks = null, engineeringMode, removedLines = null, lineEdits = null, extraScopes = null, priorWarnings = null, priorTarget = null } = {}) {
  await categoryRegistry.load();
  // BOQ-tab lines and picked items (boqManualLines.js): the request's new set, else the revision's own.
  const plain = plainList;
  const useRemoved = plain(removedLines ?? revision?.removedLines);
  const useEdits = plain(lineEdits ?? revision?.lineEdits);
  const useExtras = plain(extraScopes ?? revision?.extraScopes);
  let mode = engineeringMode !== undefined ? engineeringMode : revision?.engineeringMode || undefined;
  // B-18: engineering inputs sent to a basic revision make it an engineered one.
  if (mode === 'basic' && rawEngineeringInput && Object.keys(rawEngineeringInput).length) mode = 'engineered';
  const leftBasic = mode === 'engineered' && revision?.engineeringMode === 'basic';
  if (leftBasic) applyCurrentConfig = true;
  const useManualLines = plain(manualLines || revision?.manualLines);
  const useItemPicks = plain(itemPicks || revision?.itemPicks);
  // "AC Parallel Runs" is checked (1-6 or blank) and stored normalised, so a recalculation or a
  // reopened revision keeps exactly the configuration it was sized with.
  const engineeringInput = boqService.normalizeEngineeringInput(project.category, rawEngineeringInput);
  // An Egyptian project must carry a Rates matrix region before anything is calculated (QA B2).
  const regionCheck = resolveProjectRegion(project.country, project.region);
  if (regionCheck.error && project.category !== 'Agriculture Pumping') throw new ApiError(`${regionCheck.error} Edit the project to set it.`, 400);

  // The PROJECT's configuration: the global Pricing Configuration with this project's own overrides
  // (project-level Pricing Config, 2 Dec 2026) - the same configuration for levers, VAT, engine
  // settings and (via withConfigScope below) the Price Book exchange rates.
  const config = await pricingConfigService.getEffectiveConfig(project._id);
  const overrideLevers = pickLevers(pricingOverrides);

  let levers;
  let applied;
  if (!revision || applyCurrentConfig) {
    // A new revision (or "apply the current configuration") is priced with the configuration's method.
    levers = { ...pricingConfigService.leversFor(config, project.category), ...overrideLevers, pricingMethod: config.pricingMethod };
    applied = {
      configVersion: config.version,
      projectConfigVersion: config.scope?.projectVersion || null,
      pricingMethod: config.pricingMethod,
      appliedAt: new Date(),
      source: Object.keys(overrideLevers).length ? 'revision' : 'config',
      levers: pricingConfigService.leversFor(config, project.category),
      vatPct: null,
      discountAuthorityPct: config.discountAuthorityPct,
    };
  } else {
    const prior = revision.pricingConfigApplied?.source ? revision.pricingConfigApplied : null;
    levers = { ...storedLevers(revision), ...overrideLevers };
    const changed = LEVER_KEYS.some(k => overrideLevers[k] !== undefined && overrideLevers[k] !== storedLevers(revision)[k]);
    // A revision's levers may be overridden, never its method.
    levers.pricingMethod = storedLevers(revision).pricingMethod;
    applied = prior
      ? { ...(prior.toObject ? prior.toObject() : prior), source: changed ? 'revision' : prior.source }
      : { configVersion: null, appliedAt: revision.createdAt || null, source: changed ? 'revision' : 'legacy', levers: storedLevers(revision), vatPct: null, discountAuthorityPct: config.discountAuthorityPct };
  }

  const vatPct = resolveVat({ project, config, pricingOverrides, revision: applyCurrentConfig ? null : revision });
  applied.vatPct = vatPct;

  const targeted = targetApplies(project.category, mode);
  if (targeted && (!revision || applyCurrentConfig)) {
    // The target sets the price; a line's addition or discount is only what someone puts there.
    levers.categoryAdditionPct = overrideLevers.categoryAdditionPct ?? 0;
    levers.discountPct = overrideLevers.discountPct ?? 0;
    applied.levers = { ...applied.levers, categoryAdditionPct: 0, discountPct: 0 };
  }

  // Deal Engine settings (C1-C4, C7, C9, discount rate) - recorded on the revision with the rule version (C11).
  const engineSettings = dealEngineSettings.engineSettings(config);
  let built;
  try {
    built = await pricingConfigService.withConfigScope(config, () => boqService.buildBoq({
      category: project.category, engineeringInput, country: project.country, region: project.region, area: project.area || null, manualOverrides: carriedOverrides(revision?.boqLines, manualOverrides), engineSettings,
      // Manual supplier choices survive every recalculation (and a new revision - createRevision passes
      // the previous revision's), applied per material identity (boqSupplierSelection.js).
      supplierSelections: supplierSelections || selectionsFromLines(revision?.boqLines),
      manualLines: useManualLines,
      itemPicks: useItemPicks,
      // Project-specific Hybrid Rules (6 Dec 2026 completion) - runHybrid resolves global + this
      // project's own overrides; every other category ignores this field.
      projectId: project._id,
      engineeringMode: mode,
      scopes: scopeSettings(config),
      extraScopes: useExtras,
      removedLines: useRemoved,
      lineEdits: useEdits,
    }));
  } catch (err) {
    throw (await namedMissingItems(err, engineeringInput, revision)) || err;
  }
  assertLockedLinesKept(built.lines, manualOverrides);
  // Cable-breaker protection coordination (onGridEngine.js#sizeAcCable, 2026 engineering review):
  // never let a proposal go out with an AC cable that cannot safely carry its own breaker's rated
  // current after derating. `acCable` only exists on On-Grid/Utility-Scale results, so this is a
  // no-op for every other category.
  // AC parallel-run sizing failures (no configuration within 6 runs, or the engineer's manual runs
  // too few) are refused the same way: nothing is saved, so an undersized cable never gets a BOQ, a
  // price or an approval, and the revision keeps its last valid calculation.
  const ac = built.engineeringResult?.acCable;
  if (ac?.protectionOk === false) {
    const detail = { acCableSizing: { mode: ac.sizingMode, requestedParallelRuns: ac.requestedParallelRuns ?? null, breakerRatingA: ac.breakerRatingA, attempts: ac.attempts || [], explanation: ac.explanation || null } };
    if (ac.sizingVersion && (ac.attempts || []).length) throw new ApiError(ac.error || ac.flag, 400, detail);
    throw new ApiError(`Cable protection requirement violated: ${ac.flag}`, 400, detail);
  }
  // Part A3: every line carries its own category addition % and discount % (kept by component across
  // recalculations; a legacy revision's revision-level values seed its lines so its price is unchanged).
  const leveredLines = withLineSupplierDiscount(
    withLineLevers(built.lines, {
      priorLines: revision?.boqLines,
      legacy: revision ? { categoryAdditionPct: revision.pricing?.categoryAdditionPct, discountPct: revision.pricing?.discountPct } : null,
      defaultCategoryAdditionPct: applied.levers?.categoryAdditionPct ?? levers.categoryAdditionPct ?? 0,
      bulk: overrideLevers,
    }),
    { priorLines: revision?.boqLines }
  );
  const storedTarget = priorTarget || (revision && !leftBasic ? revision.pricingConfigApplied?.levers : null) || {};
  if (targeted || hasTarget(storedTarget)) {
    // On engineered PV the standard profit is the configuration's (new pricing) or the one kept with the target.
    const standardProfitPct = !revision || applyCurrentConfig ? levers.profitPct : storedTarget.standardProfitPct;
    const solved = solveTarget({ levers, lines: leveredLines, category: project.category, target: { ...storedTarget, standardProfitPct }, byCategory: targeted });
    if (overrideLevers.profitPct !== undefined && overrideLevers.profitPct !== storedLevers(revision).profitPct && Math.abs(overrideLevers.profitPct - solved.levers.profitPct) > 1e-9) {
      throw new ApiError('The profit % of this project follows its target gross profit - set a target price or GP instead.', 400);
    }
    levers = solved.levers;
    applied.pricingMethod = levers.pricingMethod;
    applied.levers = { ...applied.levers, profitPct: levers.profitPct, ...solved.record };
  }
  const optionalLevers = standardLevers({ levers, category: project.category, engineeringMode: mode, stored: applied.levers });
  const discountAuthorityPct = applied.discountAuthorityPct ?? config.discountAuthorityPct;
  const { pricing, mainPricing, mainTotal, scopeTotals } = priceRevisionLines({ lines: leveredLines, boqTotal: built.boqTotal, kWp: built.kWp, vatPct, levers, discountAuthorityPct, extraScopes: built.extraScopes, category: project.category, engineeringMode: mode });
  const { feasibility, dieselComparison } = boqService.computeFeasibility({
    category: project.category, engineeringInput, pricing: mainPricing, boqTotal: mainTotal, kWp: built.kWp, engineeringResult: built.engineeringResult, engineSettings, region: project.region,
  });
  const scopes = scopeSettings(config);
  const omBuild = buildOm({ oms: built.oms, lines: built.lines, lineEdits: useEdits, category: project.category, scopes, netOf: key => (scopeTotals ? scopeTotals.find(t => t.key === key)?.netExclVat : pricing.netExclVat) });
  // What refreshPrices needs to work the percentage lines out again without the engine.
  const contingency = built.lines.filter(l => l.contingency).map(l => ({ component: l.component, scopeKey: l.scopeKey || 'main', ...l.contingency }));

  const finalBoqLines = carryForwardVendors(withLineSelling(leveredLines, levers, optionalLevers), revision?.boqLines).map(({ contingency: rule, placeholder, ...line }) => line);
  // Phase 4 safety net: every line's unitPrice is checked here, in the ONE place both createRevision
  // and recomputeCurrentRevision funnel through - never let a bad number (NaN/Infinity/undefined)
  // reach CommercialRevision.create/.save(), where Mongoose's own cast error names neither the
  // product nor the reason.
  boqService.assertValidBoqLinePrices(finalBoqLines);

  return {
    engineeringInput,
    engineeringResult: built.engineeringResult,
    boqLines: finalBoqLines,
    boqTotal: built.boqTotal,
    supplierSummary: supplierSummary(built.lines),
    pricing,
    mdRequired: computeMdRequired(pricing.netExclVat),
    pricingConfigApplied: applied,
    engineeringMode: mode,
    removedLines: keep(useRemoved, revision?.removedLines),
    lineEdits: keep(useEdits, revision?.lineEdits),
    extraScopes: keep(built.extraScopes, revision?.extraScopes),
    scopeTotals: keep(scopeTotals, revision?.scopeTotals),
    engineeringWarnings: keep(withReasons(built.warnings || [], plain(priorWarnings ?? revision?.engineeringWarnings)), revision?.engineeringWarnings),
    omBuild: omBuild || (revision?.omBuild ? null : undefined),
    feasibility: feasibility || null,
    dieselComparison: dieselComparison || null,
    regionPricing: built.siteRates || null,
    status: 'Calculated',
    ruleVersion: dealEngineSettings.RULE_VERSION,
    engineSettingsApplied: { configVersion: config.version, projectConfigVersion: config.scope?.projectVersion || null, ...engineSettings, ...(contingency.length ? { contingency } : {}) },
    priceChangedSinceCalculation: false,
    invalidatedAt: null,
    invalidationReason: null,
    lastCalculatedAt: new Date(),
    // Approval workflow 3 (30 Nov 2026, Part C): every (re)calculation is on it and records what an
    // approval signs (approvalService.js).
    approvalWorkflow: 3,
    lastCalculatedBy: userId || null,
    createdBy: revision ? revision.createdBy : userId,
    manualLines: useManualLines,
    itemPicks: useItemPicks,
  };
}

/**
 * MD Sandbox / Public Project Estimator (Deal Engine simulation features, 8 Dec 2026) - the exact
 * same calculation `computeAndSave` performs for a real project/revision, with no real project or
 * revision at all. Verified by reading `computeAndSave` above: it only ever READS
 * `project.category`/`project.country`/`project.region`/`project._id` (never a Mongoose method,
 * never a write), and `revision` is already optional (defaults to null, taking the "new revision"
 * lever-resolution branch). So a plain `{category, country, region}` object - no real `_id` at all,
 * `projectId: null` falling back to the pure global Pricing Config (pricingConfigService.js
 * #getEffectiveConfig: `if (!projectId...) return global`) - produces an IDENTICAL calculation via
 * the exact same function, with zero persistence and zero coupling to a real project. This is the
 * shared calculation core the sandbox and the public estimator both call - never a second
 * implementation of the engineering/pricing rules, so it can never drift from the real Deal Engine.
 * Never call this with a real, saved project's data expecting it to persist anything - it doesn't,
 * by design; real deals still go through createRevision/recomputeCurrentRevision above.
 */
async function calculateDeal({ category, country, region, area = null, engineeringInput, pricingOverrides = {}, manualOverrides = {}, supplierSelections = null, manualLines = [], itemPicks = [], userId = null } = {}) {
  return computeAndSave({ _id: null, category, country, region, area }, engineeringInput, { manualOverrides, pricingOverrides, userId, revision: null, supplierSelections, manualLines, itemPicks });
}

async function createRevision(projectId, engineeringInput, opts = {}) {
  const project = await CommercialProject.findById(projectId);
  if (!project) throw new ApiError('Deal Engine project not found.', 404);

  // A resubmitted "Calculate & Create Revision" (double submit, or a retry after a timeout whose
  // first request did succeed) must not add a second revision. The engineering form sends one
  // requestId per form session; a revision already created with it is returned as it is. Identical
  // INPUTS alone are not a duplicate: a new revision with the same inputs is a legitimate way to
  // re-price after a Rates matrix or Finance change.
  const requestId = typeof opts.requestId === 'string' && opts.requestId.trim() ? opts.requestId.trim().slice(0, 80) : null;
  if (requestId) {
    const existing = await CommercialRevision.findOne({ project: project._id, createRequestId: requestId });
    if (existing) {
      existing.$locals.duplicateOf = true;
      return existing;
    }
  }

  // Feature 2/B3 + supplier selection - a brand NEW revision carries forward the BOQ-line vendor and
  // the manual supplier choices of the revision it supersedes (read first: the choices price the lines).
  const previousCurrent = await CommercialRevision.findOne({ project: project._id, isCurrent: true }).select('boqLines manualLines itemPicks options optionSetActive engineeringMode removedLines lineEdits extraScopes engineeringWarnings pricingConfigApplied omSection').lean();
  // Developer Note Rev 01, P2: "Calculate & Create Revision" while editing option B (?option=B)
  // creates the new revision with B recalculated from these inputs - B's own supplier choices,
  // BOQ-tab lines, picked items and category are the base; A and C are carried forward unchanged.
  const scopedKey = revisionOptions.currentOptionKey();
  const scopedPrev = scopedKey && previousCurrent?.options?.length > 1 ? previousCurrent.options.find(o => o.key === scopedKey) || null : null;
  const base = scopedPrev || previousCurrent;
  const projectForCalc = scopedPrev?.category && scopedPrev.category !== project.category ? { _id: project._id, category: scopedPrev.category, country: project.country, region: project.region, area: project.area || null } : project;
  // A new revision keeps the BOQ-tab lines and picked items of the one it supersedes (like supplier choices).
  const hasInput = !!engineeringInput && Object.keys(engineeringInput).length > 0;
  const engineeringMode = opts.engineeringMode ?? (base?.engineeringMode ? (hasInput ? 'engineered' : base.engineeringMode) : undefined);
  // B-17: what the user chose where a typed line and a calculated line stand for the same thing.
  const { manualLines, removedLines } = applyLineDecisions(opts.manualLines || base?.manualLines || null, opts.removedLines || base?.removedLines || [], opts.lineDecisions, opts.userId);
  const computed = await computeAndSave(projectForCalc, engineeringInput, {
    ...opts, revision: null, supplierSelections: selectionsFromLines(base?.boqLines), manualLines, itemPicks: opts.itemPicks || base?.itemPicks || null,
    engineeringMode, removedLines, lineEdits: opts.lineEdits || base?.lineEdits || [], extraScopes: opts.extraScopes || base?.extraScopes || [], priorWarnings: base?.engineeringWarnings || [],
    // A target GP someone set is carried; a target price belongs to the quantities it was set on.
    // An adjustment made on engineered PV is not carried once the project is basic, or the reverse.
    priorTarget: base?.pricingConfigApplied?.levers?.targetMode === 'gp' && (base.engineeringMode === 'basic') === (engineeringMode === 'basic') ? base.pricingConfigApplied.levers : null,
  });
  computed.approvalBasis = fingerprints(computed);
  // R9: checked on the REAL computed result, before anything is persisted - never a separate,
  // possibly-diverging dry-run calculation (opts.roles/salesLimits come from the controller;
  // absent for internal callers like duplicateProject, which correctly skip this check).
  if (opts.salesLimits) assertSalesPricingWithinLimits(opts.roles, computed.pricing, opts.salesLimits);
  const previousCount = await CommercialRevision.countDocuments({ project: project._id });

  if (previousCount > 0) {
    // Feature 2/B3 - a brand NEW revision still carries forward BOQ-line vendor selections from
    // the revision it supersedes (a fresh `computeAndSave(..., revision: null)` above deliberately
    // does NOT do this itself - passing the old revision there would also carry forward its
    // pricing levers/pricingConfigApplied, which a genuinely new revision must not do).
    computed.boqLines = carryForwardVendors(computed.boqLines, base?.boqLines);
    await CommercialRevision.updateMany({ project: project._id, isCurrent: true }, { $set: { isCurrent: false } });
  }

  const revision = await CommercialRevision.create({
    project: project._id,
    revisionNumber: previousCount + 1,
    isCurrent: true,
    ...computed,
    // Developer Note Rev 01, M4: the O&M section choice carries forward (its fee follows the new design kWp).
    omSection: base?.omSection ?? null,
    createRequestId: requestId,
    createdBy: opts.userId,
  });

  project.currentRevision = revision._id;
  project.engineeringApprovalRollup = 'PENDING';
  project.commercialApprovalRollup = 'PENDING';
  // Deal Engine Change Request DE-CR-OPT-01 (14 Dec 2026), Part 1 section 8: a new revision copies
  // the ENTIRE option set, not just the single BOQ/manualLines/itemPicks above. The new calculation
  // (what the engineering form just submitted) becomes Option A's fresh content; every other option
  // (B, C) is carried forward UNCHANGED (its own BOQ/engineering/pricing/feasibility, frozen exactly
  // as the previous revision had it) - names and the Recommended flag are preserved too. A project
  // whose previous revision had 0-1 options is entirely unaffected (no `options` array is created).
  if (previousCurrent?.options?.length > 1) {
    // The fresh calculation is the edited option (Option A when no option is named, as before).
    const freshKey = scopedPrev ? scopedKey : 'A';
    revisionOptions.startOptionSet(revision); // synthesizes one option from what was just saved above
    const fresh = revision.options[0];
    const prevFresh = previousCurrent.options.find(o => o.key === freshKey);
    fresh.key = freshKey;
    if (prevFresh) {
      fresh.name = prevFresh.name;
      fresh.isRecommended = prevFresh.isRecommended;
      fresh.includeInProposal = prevFresh.includeInProposal !== false;
      fresh.category = prevFresh.category || null;
      fresh.paymentTermsOverride = prevFresh.paymentTermsOverride || null;
      fresh.omSection = prevFresh.omSection || null;
    }
    for (const prevOpt of previousCurrent.options) {
      if (prevOpt.key === freshKey) continue;
      revision.options.push({ ...prevOpt });
    }
    revision.options.sort((x, y) => x.key.localeCompare(y.key));
    // The stored top level is the mirror option (A): when B was recalculated, A goes back on it.
    const mirror = revisionOptions.mirrorKey(revision);
    if (mirror !== freshKey) revisionOptions.writeLegacyMirror(revision, revision.options.find(o => o.key === mirror).toObject());
    revision.approvalBasis = fingerprints(revision);
    revision.markModified('options');
    await revision.save();
    // The response shows the option that was edited.
    if (mirror !== freshKey) revisionOptions.applyOptionView(revision, freshKey);
  }
  await project.save();
  return revision;
}

/**
 * Re-approval rule (brief 4.1): editing the price, BOQ or allocations after a sign-off resets that
 * stage to Pending - and a Rejected stage too, since a rejection means "revise the pricing or
 * allocations" - with an append-only log row recording the reset. Returns the stages reset.
 */
async function resetSignedStages(revision, reason, { userId = null } = {}) {
  const reset = [];
  for (const [field, stage] of [['stage1', 'STAGE1'], ['stage2', 'STAGE2'], ['md', 'MD']]) {
    const current = revision[field];
    if (current && (current.status === 'Approved' || current.status === 'Rejected')) {
      reset.push({ field, stage, previous: current.status });
      revision[field] = { status: 'Pending', approver: null, approverName: null, approverRole: null, decidedAt: null, note: `Reset: ${reason}`, requiresReapproval: current.status === 'Approved' || !!current.requiresReapproval, revisionNumber: null, calculatedAt: null, basis: null };
    }
  }
  revision.releaseStatus = 'NOT RELEASED';
  if (reset.length && userId) {
    await CommercialApproval.insertMany(
      reset.map(r => ({
        revision: revision._id, project: revision.project?._id || revision.project, stage: r.stage, status: 'Pending', action: 'Reset', approver: userId, note: `Reset from ${r.previous}: ${reason}`,
        revisionNumber: revision.revisionNumber, calculatedAt: revision.lastCalculatedAt || null, workflowVersion: revision.approvalWorkflow || 1,
        valueSnapshot: { netExclVat: revision.pricing?.netExclVat ?? null, grossProfitPct: withGrossProfit(revision.pricing)?.grossProfitPct ?? null },
      }))
    );
  }
  return reset;
}

/** Only the CURRENT revision may be recomputed. */
async function recomputeCurrentRevision(revisionId, engineeringInput, opts = {}) {
  const revision = await CommercialRevision.findById(revisionId);
  if (!revision) throw new ApiError('Deal Engine revision not found.', 404);
  if (!revision.isCurrent) throw new ApiError('This revision has been superseded and is read-only. Create a new revision instead.', 400);

  const project = await CommercialProject.findById(revision.project);
  // P2: an option view recalculates that option with its OWN category (e.g. Option C as Hybrid).
  const viewed = revision.$locals.optionView ? revisionOptions.getOption(revision, revision.$locals.optionView) : null;
  const projectForCalc = viewed?.category && viewed.category !== project.category ? { _id: project._id, category: viewed.category, country: project.country, region: project.region, area: project.area || null } : project;
  const computed = await computeAndSave(projectForCalc, engineeringInput || revision.engineeringInput, { ...opts, revision });
  // The Sales limits judge a PRICING change made by a limited role (BDM, Sales, Technical) - the
  // category addition / discount THIS request sets. A recalculation that sets no pricing lever keeps
  // every line's own category addition and discount (set earlier by whoever was allowed to set them -
  // per line through setLinePricing, which has its own limit check), so it is not re-judged here.
  // Re-judging it refused the Technical Engineer's recalculation, supplier switch or override on any
  // deal where the MD / S&C Director had approved a discount above the Sales limit (1 Dec 2026 fix),
  // and a gross profit below the floor is the MD's sign-off (decision D-7), never a dead end.
  const changesPricing = Object.keys(pickLevers(opts.pricingOverrides || {})).length > 0;
  if (opts.salesLimits && changesPricing) assertSalesPricingWithinLimits(opts.roles, computed.pricing, opts.salesLimits);
  computed.approvalBasis = fingerprints(computed);

  const before = revision.toObject();
  let resets = [];
  if (revision.approvalWorkflow !== 3) {
    // A revision signed under earlier rules (workflow 1 or 2): its sign-offs reset and it moves to
    // workflow 3 (30 Nov 2026) from here on.
    await resetSignedStages(revision, 'engineering input or pricing changed after sign-off.', { userId: opts.userId });
    Object.assign(revision, computed);
  } else {
    // 3-stage workflow: only the approvals whose underlying data changed are reset (and a
    // recalculation that changes nothing resets nothing) - approvalService.js#invalidateForChanges.
    const actor = opts.userId ? await mongoose.model('User').findById(opts.userId).select('name').lean() : null;
    const previousBasis = revision.approvalBasis || null;
    Object.assign(revision, computed);
    // An option set's basis folds every option (P6: an edit to any option resets the whole set's approval).
    if (revision.optionSetActive && revision.options?.length) revision.approvalBasis = fingerprints(revision);
    resets = invalidateForChanges(revision, previousBasis, revision.approvalBasis, { userId: opts.userId, userName: actor?.name || null, role: (opts.roles || [])[0] || null });
  }
  revision.releaseStatus = computeReleaseStatus(revision);
  // Mixed paths: Object.assign replaces them, but mark them so an equal-looking object is still written.
  revision.markModified('engineeringInput');
  revision.markModified('engineeringResult');
  revision.markModified('feasibility');
  await revision.save();
  await recordResets(revision, resets);
  revision.$locals.recalcSummary = { ...recalcSummary(before, revision.toObject()), approvalsReset: resets.map(r => r.stage), workflowStatus: workflowStatus(revision) };
  await syncProjectRollups(revision);
  return revision;
}

// ------------------------------------------------------------------ Options (DE-CR-OPT-01, 14 Dec 2026)

/** Loads a current, unlocked (not Won) revision + its project - the shared guard every option action needs. */
async function editableOptionRevision(revisionId) {
  const revision = await CommercialRevision.findById(revisionId).populate({ path: 'project', select: 'category outcome dealNumber country region area selectedOptionKey' });
  if (!revision) throw new ApiError('Deal Engine revision not found.', 404);
  if (!revision.isCurrent) throw new ApiError('This revision has been superseded and is read-only.', 400);
  if (revision.project && revision.project.outcome === 'Won') {
    throw new ApiError(`Deal ${revision.project.dealNumber || ''} is Won - this revision is locked. Create a new revision for any further change.`, 400);
  }
  return revision;
}

/** Starts the option set (Option A = today's content) and adds Option B/C as a duplicate of an existing one. */
async function addOption(revisionId, { fromKey = 'A', name, userId, omSection = null } = {}) {
  // Developer Note Rev 01, P7 (Scope template C = "with O&M", Part A M4): the new option starts as a
  // copy WITH the O&M section switched on (tier and term chosen by the user). Validated before anything changes.
  // eslint-disable-next-line global-require
  const om = omSection ? require('./omSection').cleanOmSection(omSection) : null;
  const revision = await editableOptionRevision(revisionId);
  revisionOptions.startOptionSet(revision); // idempotent - ensures Option A exists before picking the next free key
  const used = new Set(revision.options.map(o => o.key));
  const nextKey = revisionOptions.OPTION_KEYS.find(k => !used.has(k));
  if (!nextKey) throw new ApiError('A revision can hold at most 3 options (A, B, C).', 400);
  const previousBasis = revision.approvalBasis || null;
  const created = revisionOptions.duplicateOption(revision, fromKey, nextKey, name);
  if (om && om.enabled) {
    const added = revision.options.find(o => o.key === nextKey);
    added.omSection = om;
    revision.markModified('options');
  }
  revision.approvalBasis = fingerprints(revision);
  // P6: one approval for the whole option set - a new option changes the set, so it is re-approved.
  const resets = await resetForOptionSetChange(revision, previousBasis, userId);
  await revision.save();
  await recordResets(revision, resets);
  await syncProjectRollups(revision);
  return { revision, option: created };
}

/** B-17: what the user chose where a typed line and a calculated line stand for the same thing. */
function applyLineDecisions(manual, removed, decisions, userId) {
  let manualLines = manual;
  let removedLines = removed;
  for (const d of decisions || []) {
    const typed = (manualLines || []).find(m => String(m._id) === String(d?.manualLineId));
    if (!typed) continue;
    if (d.decision === 'generated') manualLines = manualLines.filter(m => m !== typed);
    else if (d.decision === 'manual' && d.component) removedLines = [...removedLines, { component: String(d.component), scopeKey: typed.scopeKey || 'main', reason: 'The manual line was kept instead', by: userId || null, at: new Date() }];
    else if (d.decision !== 'both') throw new ApiError("Each line decision must be 'manual', 'generated' or 'both'.", 400);
  }
  return { manualLines, removedLines };
}

/** An option's own stored fields, in the shape computeAndSave reads a revision in. */
const optionAsRevision = o => ({
  boqLines: o.boqLines, manualLines: o.manualLines, itemPicks: o.itemPicks, pricing: o.pricing, pricingConfigApplied: o.pricingConfigApplied, createdBy: null,
  engineeringMode: o.engineeringMode, removedLines: o.removedLines, lineEdits: o.lineEdits, extraScopes: o.extraScopes, engineeringWarnings: o.engineeringWarnings, scopeTotals: o.scopeTotals, omBuild: o.omBuild,
});

const TEMPLATE_CATEGORIES = ['On-Grid C&I', 'Utility Scale'];
const round2 = v => Math.round(v * 100) / 100;
const EQUIPMENT_PICK = /PV Modules|inverter/i;

/**
 * Developer Note Rev 01, P7 + client retest 18 Dec 2026: the engineering input of an option made from
 * a Size or Equipment-tier template (Pricing Config > Option templates), from the base option's own input.
 * Size: kWp = X% x annual consumption / design yield (the same yield the feasibility uses).
 * Equipment tier: the tier's Price Book module (and inverter, if set). Nothing else changes.
 */
function templateInput({ template, base, settings, region, sizePct, tierIndex }) {
  const ei = { ...(base.engineeringInput || {}) };
  const t = settings.optionTemplates || {};
  if (template === 'size') {
    const pct = Number(sizePct);
    if (!(t.sizePctOfConsumption || []).includes(pct)) throw new ApiError(`Size template ${sizePct}% is not one of the Pricing Config percentages (${(t.sizePctOfConsumption || []).join(', ') || 'none'}).`, 400);
    const consumption = Number(ei.annualConsumptionKwh);
    if (!(consumption > 0)) throw new ApiError(`Option ${base.key || 'A'} has no annual consumption on its Engineering Input - enter it (or the bills) first; the Size template sizes from it.`, 400);
    const y = dealEngineSettings.resolveYield(settings, region, ei.yieldKwhPerKwp);
    const kWp = round2(((pct / 100) * consumption) / y.kwhPerKwp);
    if (!(kWp > 0)) throw new ApiError('The Size template gives no system size for this consumption.', 400);
    return {
      ei: { ...ei, kWp },
      name: `${pct}% of consumption`,
      note: `Sized to ${pct}% of ${Math.round(consumption).toLocaleString('en-US')} kWh a year at ${y.kwhPerKwp} kWh/kWp (${y.source} yield) = ${kWp} kWp. The Deal Engine holds no roof area - check that the roof takes this size.`,
    };
  }
  if (template === 'equipment') {
    const tier = (t.equipmentTiers || [])[Number(tierIndex)];
    if (!tier) throw new ApiError('No such equipment tier - set the equipment tiers on Pricing Config > Option templates first.', 400);
    const next = { ...ei, pvModuleKey: tier.pvModuleKey, pvModuleModel: tier.pvModuleModel || null };
    if (tier.inverterKey || tier.inverterModel) Object.assign(next, { inverterKey: tier.inverterKey || null, inverterModel: tier.inverterModel || null, inverterQtyOverride: null });
    return { ei: next, name: tier.name, note: `Equipment tier "${tier.name}": ${tier.pvModuleModel || tier.pvModuleKey}${tier.inverterModel || tier.inverterKey ? ` with ${tier.inverterModel || tier.inverterKey}` : ''}.` };
  }
  throw new ApiError('Template must be "size" or "equipment" (the Scope template is "Add option" with the O&M section).', 400);
}

async function addOptionFromTemplate(revisionId, { template, fromKey = 'A', sizePct = null, tierIndex = null, name = null, userId, roles = [] } = {}) {
  const revision = await editableOptionRevision(revisionId);
  const project = revision.project;
  const base = revisionOptions.getOption(revision, fromKey);
  if (!base) throw new ApiError(`Option ${fromKey} does not exist on this revision.`, 404);
  const category = base.category || project.category;
  if (!TEMPLATE_CATEGORIES.includes(category)) throw new ApiError(`The Size and Equipment-tier templates are for ${TEMPLATE_CATEGORIES.join(' and ')} projects (a typed kWp and module / inverter). Use "Add option" and edit the copy for ${category}.`, 400);
  const settings = dealEngineSettings.engineSettings(await pricingConfigService.getEffectiveConfig(project._id));
  const made = templateInput({ template, base, settings, region: project.region, sizePct, tierIndex });
  const picks = (base.itemPicks || []).map(p => (typeof p.toObject === 'function' ? p.toObject() : p)).filter(p => template !== 'equipment' || !EQUIPMENT_PICK.test(p.component || ''));
  // Dry run first: a template that cannot be calculated (e.g. a module missing from the Price Book)
  // adds nothing and resets nothing.
  const projectLike = { _id: project._id, category, country: project.country, region: project.region, area: project.area || null };
  await computeAndSave(projectLike, made.ei, { userId, revision: { ...optionAsRevision(base), itemPicks: picks } });

  const { option } = await addOption(revisionId, { fromKey, name: name || made.name, userId });
  if (template === 'equipment') {
    const fresh = await editableOptionRevision(revisionId);
    const added = fresh.options.find(o => o.key === option.key);
    added.itemPicks = picks;
    fresh.markModified('options');
    await fresh.save();
  }
  const out = await recomputeOption(revisionId, option.key, made.ei, { userId, roles });
  out.$locals.templateNote = made.note;
  out.$locals.templateOptionKey = option.key;
  return out;
}

async function renameRevisionOption(revisionId, key, name) {
  const revision = await editableOptionRevision(revisionId);
  revisionOptions.renameOption(revision, key, name);
  await revision.save();
  return revision;
}

async function setOptionRecommended(revisionId, key) {
  const revision = await editableOptionRevision(revisionId);
  revisionOptions.setRecommended(revision, key);
  await revision.save();
  return revision;
}

async function removeRevisionOption(revisionId, key, { userId } = {}) {
  const revision = await editableOptionRevision(revisionId);
  const previousBasis = revision.approvalBasis || null;
  // P3: never the Recommended option, the option the customer accepted, or the last option.
  revisionOptions.removeOption(revision, key, { acceptedKey: revision.project?.selectedOptionKey || revision.selectedOptionKey || null });
  revision.approvalBasis = fingerprints(revision);
  const resets = await resetForOptionSetChange(revision, previousBasis, userId);
  await revision.save();
  await recordResets(revision, resets);
  await syncProjectRollups(revision);
  return revision;
}

/** P1: ticks / unticks one option for the proposal (presentation only - the approved figures do not change). */
async function setOptionIncludeInProposal(revisionId, key, include) {
  const revision = await editableOptionRevision(revisionId);
  revisionOptions.setIncludeInProposal(revision, key, include === true);
  await revision.save();
  return revision;
}

/**
 * Developer Note Rev 01, M4: turn the BOQ's "O&M (annual service)" section on or off for the option
 * being edited (option-scoped like every other revision write) - tier and term (1, 3 or 5 years).
 * Selling roles with Proposal edit (the fee is a selling figure). A separate annual fee: the EPC
 * pricing, net, GP and approvals are untouched.
 */
async function setOmSection(revisionId, input, { roles = [] } = {}) {
  if (!canEdit(widestLevel(PROJECT_TAB_MATRIX.proposal, roles)) || !(roles || []).some(r => ['md', 'commercial_director', 'bdm', 'sales'].includes(r))) {
    throw new ApiError('The O&M section of the offer is set by the MD, the S&C Director, the BDM or Sales.', 403);
  }
  // eslint-disable-next-line global-require
  const { cleanOmSection } = require('./omSection');
  const value = cleanOmSection(input || {});
  const revision = await editableOptionRevision(revisionId);
  revision.omSection = value;
  revision.markModified('omSection');
  await revision.save();
  return revision;
}

/** P6: the shared approval of an option set is reset when the set itself changes (an option added or removed). */
async function resetForOptionSetChange(revision, previousBasis, userId) {
  const actor = userId ? await mongoose.model('User').findById(userId).select('name').lean() : null;
  const resets = invalidateForChanges(revision, previousBasis, revision.approvalBasis, { userId, userName: actor?.name || null, role: null });
  revision.releaseStatus = computeReleaseStatus(revision);
  return resets;
}

/**
 * Recomputes ONE option's engineering input independently - the core of "modify Option B's
 * quantities" / "change Option C's inverter" (Part 1 section 2: each option has its own independent
 * BOQ, pricing and feasibility; changing one option never touches another). Reuses the exact same
 * `computeAndSave` pure core every single-option revision already uses - the option's own stored
 * fields (boqLines/pricing/pricingConfigApplied/manualLines/itemPicks) are passed in as the
 * `revision` argument, exactly like recomputeCurrentRevision passes the whole revision, so an
 * option keeps its own levers/vendor-carry-forward/category-addition the same way a revision does.
 *
 * Scope note (see the implementation report): this is the option-aware path for the engineering
 * recalculation itself. The narrower single-line mutations (vendor pick, supplier-comparison
 * selection, apply-pricing-config, refresh-prices, manual-line/item-pick CRUD) remain single-option
 * for now - they still read/write the revision's legacy top-level fields, which this module keeps
 * mirrored to Option A, so they keep working for Option A specifically.
 */
async function recomputeOption(revisionId, optionKey, engineeringInput, opts = {}) {
  if (!revisionOptions.OPTION_KEYS.includes(optionKey)) throw new ApiError(`Option key must be one of ${revisionOptions.OPTION_KEYS.join(', ')}.`, 400);
  const revision = await editableOptionRevision(revisionId);
  const project = revision.project;
  const existing = revisionOptions.getOption(revision, optionKey);
  if (!existing) throw new ApiError(`Option ${optionKey} does not exist on this revision yet - add it first.`, 404);
  const effectiveCategory = existing.category || project.category;
  const projectLike = { _id: project._id, category: effectiveCategory, country: project.country, region: project.region, area: project.area || null };
  const optionLike = optionAsRevision(existing);

  const computed = await computeAndSave(projectLike, engineeringInput ?? existing.engineeringInput, { ...opts, revision: optionLike });
  const before = revision.toObject();
  const summaryBefore = { boqLines: existing.boqLines, pricing: existing.pricing, boqTotal: existing.boqTotal, revisionNumber: revision.revisionNumber };
  revisionOptions.applyOptionResult(revision, optionKey, computed);
  revision.approvalBasis = fingerprints(revision);
  revision.markModified('engineeringInput');
  revision.markModified('engineeringResult');
  revision.markModified('feasibility');

  let resets = [];
  const actor = opts.userId ? await mongoose.model('User').findById(opts.userId).select('name').lean() : null;
  const previousBasis = before.approvalBasis || null;
  resets = invalidateForChanges(revision, previousBasis, revision.approvalBasis, { userId: opts.userId, userName: actor?.name || null, role: (opts.roles || [])[0] || null });
  revision.releaseStatus = computeReleaseStatus(revision);
  await revision.save();
  await recordResets(revision, resets);
  await syncProjectRollups(revision);
  const optionAfter = revisionOptions.getOption(revision, optionKey);
  const summaryAfter = { boqLines: optionAfter.boqLines, pricing: optionAfter.pricing, boqTotal: optionAfter.boqTotal, revisionNumber: revision.revisionNumber };
  revision.$locals.recalcSummary = { ...recalcSummary(summaryBefore, summaryAfter), optionKey, approvalsReset: resets.map(r => r.stage), workflowStatus: workflowStatus(revision) };
  return revision;
}

/**
 * QA finding B1: a project edit that changes an input the figures depend on (region -> installation
 * and transport rates; country -> VAT and rates; category -> the whole engine) invalidates the
 * current revision: status Draft, every sign-off reset, release NOT RELEASED. The stored figures
 * stay visible but flagged stale; approvals and proposal issue are blocked until it is recalculated
 * with the new inputs. Never silently keeps the old site costs as if they were still valid.
 */
async function invalidateCurrentRevision(project, reason, { userId = null } = {}) {
  if (!project.currentRevision) return null;
  const revision = await CommercialRevision.findById(project.currentRevision._id || project.currentRevision);
  if (!revision || !revision.isCurrent) return null;
  revision.$locals.resetStages = await resetSignedStages(revision, reason, { userId });
  revision.status = 'Draft';
  revision.invalidatedAt = new Date();
  revision.invalidationReason = reason;
  await revision.save();
  return revision;
}

// Feature 2 - who may select/change a BOQ line's vendor. Mirrors supplierService.js's own
// EDIT_ROLES exactly: assigning a supplier to a line is the same kind of action as managing the
// supplier record itself, not an engineering edit (PROJECT_TAB_MATRIX.boqLines, which gates
// quantities/descriptions, is a different concern and deliberately not reused here).
const BOQ_VENDOR_ROLES = ['md', 'commercial_director', 'procurement'];

/**
 * Sets (or clears, when supplierId is falsy) one BOQ line's selected vendor - a narrow mutation
 * that touches ONLY that one line's `vendor` field. Deliberately never recalculates pricing,
 * never resets a signed approval stage, and is not itself an "edit" for the re-approval rule
 * (resetSignedStages) - picking a vendor is a sourcing/procurement decision, not a change to the
 * commercial terms the Stage 1/2/MD sign-offs are actually approving.
 *
 * Addressed by `component`, not a line id - boqLineSchema is `{ _id: false }` (boqLines is a
 * complete rebuild from the engine on every recalculation, so a persistent per-line id was never
 * useful before this feature either), and `component` is already the SAME key this file's own
 * carryForwardVendors (and boqService.js's manual-override matching) uses to find "the same line"
 * again after a rebuild - reusing it here rather than introducing a second identity scheme.
 */
async function setBoqLineVendor(revisionId, component, supplierId, { role } = {}) {
  if (!BOQ_VENDOR_ROLES.includes(role)) {
    throw new ApiError(`Selecting a BOQ line's vendor is for: ${BOQ_VENDOR_ROLES.map(r => r.replace('_', ' ')).join(', ')}. Your Deal Engine role is "${role || 'none'}".`, 403);
  }
  const revision = await CommercialRevision.findById(revisionId);
  if (!revision) throw new ApiError('Deal Engine revision not found.', 404);
  if (!revision.isCurrent) throw new ApiError('This revision has been superseded and is read-only.', 400);
  const line = revision.boqLines.find(l => l.component === component);
  if (!line) throw new ApiError(`BOQ line "${component}" not found on this revision.`, 404);

  if (supplierId) {
    const supplier = await CommercialSupplier.findById(supplierId).select('status').lean();
    if (!supplier) throw new ApiError('Supplier not found.', 404);
    if (!['Approved', 'Conditional'].includes(supplier.status)) {
      throw new ApiError(`Only an Approved or Conditional supplier can be selected (this one is ${supplier.status}).`, 400);
    }
    line.vendor = supplierId;
  } else {
    line.vendor = undefined;
  }
  await revision.save();
  return revision.populate({ path: 'boqLines.vendor', select: 'code legalName status' });
}

/**
 * Supplier price comparison: chooses which supplier's offer prices one BOQ line (supplierId), or
 * returns it to the Best Price (supplierId null). Pricing roles only - it changes the line's cost and
 * therefore COGS, the price stack and GP. The offer is checked against the LIVE Price Book (it must
 * be a valid offer for this line's own item), and when the caller sends the unit price it was shown,
 * a price that moved since is refused (409) rather than silently applied. The revision is then
 * recalculated through the normal path (recomputeCurrentRevision): every dependent figure is
 * updated and persisted, and approvals are reset exactly as for any other price change.
 *
 * The line's procurement vendor follows a manual choice (Create PR then uses it); "Reset to Best
 * Price" restores the vendor the line had before, when the choice had set it.
 */
async function selectBoqLineSupplier(revisionId, component, supplierId, { roles = [], userId = null, userName = null, expectedUnitPrice = null, salesLimits = null } = {}) {
  // The supplier choice sets the line's unit cost - the Technical Engineer and the MD (Part A3, D-8).
  if (!canEditCosts(roles)) {
    throw new ApiError('Choosing the supplier that prices a BOQ line changes its unit cost - only the Technical Engineer or the MD can do it.', 403);
  }
  const revision = await CommercialRevision.findById(revisionId).populate({ path: 'project', select: 'category outcome dealNumber' });
  if (!revision) throw new ApiError('Deal Engine revision not found.', 404);
  if (!revision.isCurrent) throw new ApiError('This revision has been superseded and is read-only.', 400);
  if (revision.project && revision.project.outcome === 'Won') {
    throw new ApiError(`Deal ${revision.project.dealNumber || ''} is Won - this revision is locked. Create a new revision for any further change.`, 400);
  }
  const line = revision.boqLines.find(l => l.component === component);
  if (!line) throw new ApiError(`BOQ line "${component}" not found on this revision.`, 404);
  const cmp = line.supplierComparison;
  if (!cmp || !line.materialItemKey) {
    throw new ApiError(`"${component}" has no supplier offers to compare - ${line.materialItemKey ? 'it was calculated before supplier comparison: recalculate the BOQ first' : 'it is not priced from a Price Book item'}.`, 400);
  }
  const selections = selectionsFromLines(revision.boqLines);
  const previous = selections.get(component) || null;
  if (supplierId) {
    if (cmp.selectable === false) throw new ApiError(`"${component}": ${cmp.notSelectableReason || 'supplier selection is not available on this line.'}`, 400);
    const item = await priceBook.getItemByKey(line.materialItemKey);
    const offer = ((item.priceInfo && item.priceInfo.comparison && item.priceInfo.comparison.offers) || []).find(o => o.supplier === String(supplierId));
    if (!offer) throw new ApiError(`This supplier has no offer for "${line.materialItemKey}".`, 400);
    if (!offer.valid) throw new ApiError(`${offer.supplierCode}'s offer for "${line.materialItemKey}" cannot be selected: ${offer.issues.join('; ')}.`, 400);
    if (expectedUnitPrice != null && Number.isFinite(Number(expectedUnitPrice)) && Math.abs(offer.unitPrice - Number(expectedUnitPrice)) > 0.005) {
      throw new ApiError(`${offer.supplierCode}'s price for "${line.materialItemKey}" is now ${offer.unitPrice} EGP (it was ${expectedUnitPrice} EGP when this page loaded) - review the comparison and select again.`, 409);
    }
    // The vendor to restore on "Reset to Best Price": the one the line had before the FIRST manual choice.
    const previousVendor = previous && previous.setVendor ? previous.previousVendor || null : line.vendor ? String(line.vendor) : null;
    selections.set(component, {
      mode: 'manual', supplier: String(supplierId), supplierCode: offer.supplierCode, supplierName: offer.supplierName, materialItemKey: line.materialItemKey,
      unitPriceAtSelection: offer.unitPrice, selectedBy: userId ? String(userId) : null, selectedByName: userName, selectedAt: new Date(),
      setVendor: true, previousVendor,
    });
  } else {
    if (!previous) throw new ApiError(`"${component}" is already on the Best Price.`, 400);
    selections.delete(component);
  }

  const updated = await recomputeCurrentRevision(revisionId, null, { userId, roles, salesLimits, supplierSelections: selections });
  const newLine = updated.boqLines.find(l => l.component === component);
  if (newLine) {
    if (supplierId) newLine.vendor = supplierId;
    else if (previous && previous.setVendor && String(newLine.vendor || '') === String(previous.supplier)) newLine.vendor = previous.previousVendor || undefined;
    updated.markModified('boqLines');
    await updated.save();
  }
  return updated.populate({ path: 'boqLines.vendor', select: 'code legalName status' });
}

/**
 * Part A3: sets the category addition % and/or discount % (and, 4 Dec 2026, the supplier discount %)
 * of one or more BOQ lines and re-prices the revision IN PLACE - the stored costs and quantities are
 * kept (no engine run, no live Price Book read), only the selling figures, the price summary and the
 * feasibility (which reads the final price) are recalculated. Any change resets every sign-off on the
 * revision (Part C); a line whose discount takes it below (net) cost is flagged and needs the MD's
 * sign-off (approvalService).
 *
 * @param {Array<{component: string, categoryAdditionPct?: number, discountPct?: number, supplierDiscountPct?: number}>} changes - fractions
 * @param {object} opts - { roles, userId, userName, salesLimits, personalLimits }
 */
async function setLinePricing(revisionId, changes, { roles = [], userId = null, userName = null, salesLimits = null, personalLimits = null } = {}) {
  if (!canEdit(widestLevel(PROJECT_TAB_MATRIX.boqMarkup, roles))) {
    throw new ApiError('Setting a BOQ line\'s category addition or discount is for the MD, BDM, Sales Engineer or Technical Engineer.', 403);
  }
  if (!Array.isArray(changes) || !changes.length) throw new ApiError('Send the lines to change: [{ component, categoryAdditionPct, discountPct }].', 400);
  // A supplier discount has its own, narrower gate than the boqMarkup one above (17 Dec 2026, MD):
  // only the MD and the Technical Engineer edit it (boqSupplierDiscount 'edit'); BDM, Sales, the
  // S&C Director and Marketing may at most view it. The Technical Engineer still never sees the
  // discount amount or the list figures (costBoqLine keeps only the % and its source).
  if (changes.some(c => c && c.supplierDiscountPct !== undefined) && !canEdit(widestLevel(PROJECT_TAB_MATRIX.boqSupplierDiscount, roles))) {
    throw new ApiError('Setting a BOQ line\'s supplier discount is for the MD or the Technical Engineer.', 403);
  }
  if (changes.length > 500) throw new ApiError('Too many lines in one request.', 400);
  const revision = await CommercialRevision.findById(revisionId).populate({ path: 'project', select: 'category outcome dealNumber region area country' });
  if (!revision) throw new ApiError('Deal Engine revision not found.', 404);
  if (!revision.isCurrent) throw new ApiError('This revision has been superseded and is read-only.', 400);
  if (revision.project && revision.project.outcome === 'Won') {
    throw new ApiError(`Deal ${revision.project.dealNumber || ''} is Won - this revision is locked. Create a new revision for any further change.`, 400);
  }
  if (revision.status === 'Draft') throw new ApiError('This revision needs recalculating first (its inputs changed) - recalculate it, then set the line prices.', 400);

  const max = pricingConfigService.LEVER_MAX || {};
  const fraction = (v, label, limit) => {
    const n = Number(v);
    if (v === null || v === '' || !Number.isFinite(n) || n < 0 || n > limit) throw new ApiError(`${label} must be between 0% and ${Math.round(limit * 100)}%.`, 400);
    return n;
  };
  const lines = revision.boqLines.map(l => (typeof l.toObject === 'function' ? l.toObject() : { ...l }));
  // A revision priced before per-line pricing: its lines start from its revision-level values.
  const seeded = withLineLevers(lines, { priorLines: lines, legacy: { categoryAdditionPct: revision.pricing?.categoryAdditionPct, discountPct: revision.pricing?.discountPct }, defaultCategoryAdditionPct: revision.pricing?.categoryAdditionPct ?? 0 });
  const byComponent = new Map(seeded.map(l => [l.component, l]));
  const changedComponents = [];
  for (const c of changes) {
    const line = byComponent.get(c && c.component);
    if (!line) throw new ApiError(`BOQ line "${c && c.component}" not found on this revision.`, 404);
    const was = { ca: line.categoryAdditionPct, d: line.discountPct, sd: line.supplierDiscountPct ?? 0 };
    if (c.categoryAdditionPct !== undefined) line.categoryAdditionPct = fraction(c.categoryAdditionPct, `"${line.component}" category addition`, max.categoryAdditionPct ?? 0.5);
    if (c.discountPct !== undefined) line.discountPct = fraction(c.discountPct, `"${line.component}" discount`, max.discountPct ?? 0.5);
    // 4 Dec 2026: an explicit line-level supplier discount is priority 1 of the inheritance order -
    // it always wins over the project/global default once set here, and survives future
    // recalculations via withLineSupplierDiscount's carry-forward.
    if (c.supplierDiscountPct !== undefined) {
      line.supplierDiscountPct = fraction(c.supplierDiscountPct, `"${line.component}" supplier discount`, max.supplierDiscountPct ?? 1);
      line.supplierDiscountSource = 'override';
    }
    if (Math.abs(was.ca - line.categoryAdditionPct) > 1e-12 || Math.abs(was.d - line.discountPct) > 1e-12 || Math.abs(was.sd - (line.supplierDiscountPct ?? 0)) > 1e-12) changedComponents.push(line.component);
  }
  const storedHadLineValues = lines.every(l => typeof l.categoryAdditionPct === 'number');
  if (!changedComponents.length && storedHadLineValues) {
    revision.$locals.recalcSummary = { linePricingChanged: [], belowCostLines: lines.filter(l => l.belowCost).map(l => l.component), approvalsReset: [], workflowStatus: workflowStatus(revision) };
    return revision; // nothing changed - nothing saved, no sign-off reset
  }

  const levers = pricingLeversOf(revision.pricing || {});
  if (revision.pricingConfigApplied?.levers?.targetMode) throw new ApiError('This revision is priced to a target - reset the target price before changing a line\'s percentages.', 400);
  const repriced = withLineSelling(seeded, levers);
  const { pricing, mainPricing, mainTotal, scopeTotals } = priceRevisionLines({
    lines: repriced, boqTotal: revision.boqTotal, kWp: revision.pricing?.designKwp ?? null, vatPct: revision.pricing?.vatPct, levers,
    discountAuthorityPct: revision.pricingConfigApplied?.discountAuthorityPct ?? null, extraScopes: revision.extraScopes, category: revision.project.category, engineeringMode: revision.engineeringMode,
  });
  // Sales limits (by sector) and the person's own limits - checked on the real result, before saving.
  assertLinePricingWithinLimits(roles, repriced.filter(l => changedComponents.includes(l.component)), pricing, salesLimits, personalLimits);

  const { feasibility, dieselComparison } = boqService.computeFeasibility({
    category: revision.project.category, engineeringInput: revision.engineeringInput || {}, pricing: mainPricing, boqTotal: mainTotal, kWp: revision.pricing?.designKwp ?? null,
    engineeringResult: revision.engineeringResult, engineSettings: revision.engineSettingsApplied || null, region: revision.project.region,
  });

  const before = revision.toObject();
  if (scopeTotals) revision.scopeTotals = scopeTotals;
  revision.boqLines = repriced;
  revision.pricing = pricing;
  revision.mdRequired = computeMdRequired(pricing.netExclVat);
  revision.feasibility = feasibility || null;
  revision.dieselComparison = dieselComparison || null;
  revision.markModified('feasibility');
  revision.approvalBasis = fingerprints(revision);
  let resets = [];
  if (revision.approvalWorkflow !== 3) {
    await resetSignedStages(revision, 'a BOQ line\'s category addition or discount changed after sign-off.', { userId });
  } else if (changedComponents.length) {
    // Part A3/C: changing any line's category addition or discount resets every earlier sign-off -
    // explicitly, even if the totals happened to come out the same.
    const after = revision.approvalBasis;
    // Only the prices part is marked changed (the reset note says "prices"); workflow 3 resets every stage.
    resets = invalidateForChanges(revision, { technical: after.technical, customer: after.customer, commercial: null }, after, { userId, userName, role: (roles || [])[0] || null });
  }
  revision.releaseStatus = computeReleaseStatus(revision);
  revision.markModified('boqLines');
  await revision.save();
  await recordResets(revision, resets);
  await syncProjectRollups(revision);
  revision.$locals.recalcSummary = {
    ...recalcSummary(before, revision.toObject()),
    linePricingChanged: changedComponents,
    belowCostLines: repriced.filter(l => l.belowCost).map(l => l.component),
    approvalsReset: resets.map(r => r.stage),
    workflowStatus: workflowStatus(revision),
  };
  return revision;
}

/**
 * Project Pricing Config tab - "Re-price the current revision with this configuration" (3 Dec 2026).
 * Re-prices the revision's STORED BOQ lines - their costs, quantities and per-line category addition /
 * discount exactly as they are - with the project's current Pricing Config (global + the project's
 * overrides): its levers, its pricing method (Config v13 GP method), its VAT and discount authority.
 * Nothing is recalculated from the engineering inputs or re-read from the Price Book, so it works for
 * a revision of ANY version, including deals whose Price Book items have since been removed (the full
 * engineering recalculation refuses those: "... is not in the Price Book"). Sign-offs reset like any
 * price change. A superseded, Won or already-issued revision never changes - start a new revision.
 */
async function applyPricingConfig(revisionId, { roles = [], userId = null, userName = null } = {}) {
  if (!(roles || []).includes('md')) throw new ApiError('Re-pricing with the project Pricing Config is for the MD.', 403);
  const revision = await CommercialRevision.findById(revisionId).populate({ path: 'project', select: 'category outcome dealNumber region area country' });
  if (!revision) throw new ApiError('Deal Engine revision not found.', 404);
  if (!revision.isCurrent) throw new ApiError('This revision has been superseded and is read-only.', 400);
  if (revision.project && revision.project.outcome === 'Won') throw new ApiError(`Deal ${revision.project.dealNumber || ''} is Won - this revision is locked. Create a new revision for any further change.`, 400);
  // eslint-disable-next-line global-require
  const CommercialProposal = require('../../models/commercial/commercialProposalModel');
  if (await CommercialProposal.exists({ revision: revision._id })) {
    throw new ApiError(`Revision ${revision.revisionNumber} was already issued to the client - it never changes. Create a new revision to price it again.`, 400);
  }
  if (!(revision.boqLines || []).length || revision.boqTotal == null) throw new ApiError('This revision has no priced BOQ to re-price - calculate it first.', 400);

  const project = revision.project;
  const config = await pricingConfigService.getEffectiveConfig(project._id);
  let levers = { ...pricingConfigService.leversFor(config, project.category), pricingMethod: config.pricingMethod };
  const targeted = targetApplies(project.category, revision.engineeringMode);
  if (targeted) Object.assign(levers, { categoryAdditionPct: 0, discountPct: 0 });
  let targetRecord = {};
  const vatPct = resolveVat({ project, config, pricingOverrides: {}, revision: null });
  const lines = revision.boqLines.map(l => (typeof l.toObject === 'function' ? l.toObject() : { ...l }));
  // Each line keeps its own category addition / discount (a legacy revision's revision-level values seed them).
  const seeded = withLineLevers(lines, { priorLines: lines, legacy: { categoryAdditionPct: revision.pricing?.categoryAdditionPct, discountPct: revision.pricing?.discountPct }, defaultCategoryAdditionPct: revision.pricing?.categoryAdditionPct ?? 0 });
  const storedTarget = revision.pricingConfigApplied?.levers || {};
  if (targeted || hasTarget(storedTarget)) {
    const solved = solveTarget({ levers, lines: seeded, category: project.category, target: { ...storedTarget, standardProfitPct: levers.profitPct }, byCategory: targeted });
    levers = solved.levers;
    targetRecord = { profitPct: levers.profitPct, ...solved.record };
  }
  const repriced = withLineSelling(seeded, levers, standardLevers({ levers, category: project.category, engineeringMode: revision.engineeringMode, stored: targetRecord }));
  const { pricing, mainPricing, mainTotal, scopeTotals } = priceRevisionLines({
    lines: repriced, boqTotal: revision.boqTotal, kWp: revision.pricing?.designKwp ?? null, vatPct, levers,
    discountAuthorityPct: config.discountAuthorityPct, extraScopes: revision.extraScopes, category: project.category, engineeringMode: revision.engineeringMode,
  });
  const { feasibility, dieselComparison } = boqService.computeFeasibility({
    category: project.category, engineeringInput: revision.engineeringInput || {}, pricing: mainPricing, boqTotal: mainTotal, kWp: revision.pricing?.designKwp ?? null,
    engineeringResult: revision.engineeringResult, engineSettings: revision.engineSettingsApplied || null, region: project.region,
  });

  const before = revision.toObject();
  if (scopeTotals) revision.scopeTotals = scopeTotals;
  revision.boqLines = repriced;
  revision.pricing = pricing;
  revision.pricingConfigApplied = {
    configVersion: config.version,
    projectConfigVersion: config.scope?.projectVersion || null,
    pricingMethod: targeted ? 'gp' : config.pricingMethod,
    appliedAt: new Date(),
    source: 'config',
    levers: { ...pricingConfigService.leversFor(config, project.category), ...targetRecord },
    vatPct,
    discountAuthorityPct: config.discountAuthorityPct,
  };
  revision.mdRequired = computeMdRequired(pricing.netExclVat);
  revision.feasibility = feasibility || null;
  revision.dieselComparison = dieselComparison || null;
  revision.markModified('feasibility');
  revision.approvalBasis = fingerprints(revision);
  let resets = [];
  const priceMoved = Math.abs((before.pricing?.netExclVat ?? 0) - (pricing.netExclVat ?? 0)) > 0.005;
  if (revision.approvalWorkflow !== 3) {
    if (priceMoved) await resetSignedStages(revision, 'the revision was re-priced with the project Pricing Config after sign-off.', { userId });
  } else if (priceMoved) {
    const after = revision.approvalBasis;
    resets = invalidateForChanges(revision, { technical: after.technical, customer: after.customer, commercial: null }, after, { userId, userName, role: 'md' });
  }
  revision.releaseStatus = computeReleaseStatus(revision);
  revision.markModified('boqLines');
  revision.markModified('pricingConfigApplied');
  await revision.save();
  await recordResets(revision, resets);
  await syncProjectRollups(revision);
  revision.$locals.recalcSummary = {
    ...recalcSummary(before, revision.toObject()),
    repricedWithConfig: { configVersion: config.version, projectConfigVersion: config.scope?.projectVersion || null, pricingMethod: config.pricingMethod },
    belowCostLines: repriced.filter(l => l.belowCost).map(l => l.component),
    approvalsReset: resets.map(r => r.stage),
    workflowStatus: workflowStatus(revision),
  };
  return revision;
}

/**
 * A4 "Refresh prices" (BOQ tab): re-applies the price rule to the AUTO lines and keeps every
 * quantity - each Price Book line re-reads its item's current valid price, and simple rated items
 * take the lowest valid supplier price among equivalent items (equivalentPricing.js). OVERRIDE lines
 * stay as they are but are flagged when a cheaper valid quote exists; manual supplier choices are
 * re-applied; a line whose Price Book item no longer exists keeps its stored price and is NAMED as
 * missing (never zeroed, never failing the rest). The revision is re-priced (its per-line category
 * addition / discount kept), feasibility follows, and sign-offs reset when a price moved. A revision
 * already issued to the client never changes - create a new revision instead. Technical Engineer / MD
 * (it changes unit costs).
 */
async function refreshPrices(revisionId, { roles = [], userId = null, userName = null } = {}) {
  if (!canEditCosts(roles)) throw new ApiError('Refresh prices changes the BOQ unit costs - only the Technical Engineer or the MD can do it.', 403);
  const revision = await CommercialRevision.findById(revisionId).populate({ path: 'project', select: 'category outcome dealNumber region area' });
  if (!revision) throw new ApiError('Deal Engine revision not found.', 404);
  if (!revision.isCurrent) throw new ApiError('This revision has been superseded and is read-only.', 400);
  if (revision.project && revision.project.outcome === 'Won') throw new ApiError(`Deal ${revision.project.dealNumber || ''} is Won - this revision is locked. Create a new revision for any further change.`, 400);
  if (revision.status === 'Draft') throw new ApiError('This revision needs recalculating first (its inputs changed).', 400);
  // eslint-disable-next-line global-require
  const CommercialProposal = require('../../models/commercial/commercialProposalModel');
  if (await CommercialProposal.exists({ revision: revision._id })) {
    throw new ApiError(`Revision ${revision.revisionNumber} was already issued to the client - it never changes. Create a new revision to price it again.`, 400);
  }

  const lines = revision.boqLines.map(l => (typeof l.toObject === 'function' ? l.toObject() : { ...l }));
  const selections = selectionsFromLines(lines);
  const missing = [];
  const reread = [];
  for (const line of lines) {
    if (!line.materialItemKey) {
      reread.push(line);
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const live = await priceBook.findLiveItemByKey(line.materialItemKey);
    if (!live) {
      missing.push({ component: line.component, item: line.materialItemKey });
      reread.push({ ...line, missingItem: true, priceNote: `Price Book item "${line.materialItemKey}" no longer exists (removed, archived or rolled back) - its last price is kept; choose a replacement and recalculate.` });
      continue;
    }
    if (line.source === 'override' || selections.has(line.component) || normalizeUnit(line.unit) !== normalizeUnit(live.unit)) {
      reread.push({ ...line, missingItem: false });
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const priced = await priceBook.getItemByKey(live.key);
    if (!(priced.unitPrice > 0)) {
      reread.push({ ...line, missingItem: false });
      continue;
    }
    reread.push({
      ...line,
      missingItem: false,
      materialItemKey: live.key,
      unitPrice: priced.unitPrice,
      total: typeof line.qty === 'number' ? Math.round(line.qty * priced.unitPrice * 100) / 100 : line.total,
      ...linePriceFields(priced.priceInfo, live.key),
      priceFlags: priced.priceInfo.flags,
      priceNote: priced.priceInfo.note || null,
    });
  }
  const equivalents = await priceAcrossEquivalents(reread, selections);
  const rules = revision.engineSettingsApplied?.contingency || [];
  const withRules = applySupplierSelections(equivalents, selections).map(l => {
    const rule = rules.find(r => r.component === l.component && r.scopeKey === (l.scopeKey || 'main'));
    return rule ? { ...l, contingency: rule } : l;
  });
  const withSelections = scopeEngine.applyContingency(withRules).map(({ contingency, ...l }) => l);
  let levers = pricingLeversOf(revision.pricing || {});
  const levered = withLineLevers(withSelections, { priorLines: lines, legacy: { categoryAdditionPct: revision.pricing?.categoryAdditionPct, discountPct: revision.pricing?.discountPct }, defaultCategoryAdditionPct: revision.pricing?.categoryAdditionPct ?? 0 });
  const targetStored = revision.pricingConfigApplied?.levers;
  const byCategory = targetApplies(revision.project.category, revision.engineeringMode);
  if ((byCategory && targetStored?.gpFloorPct !== undefined) || hasTarget(targetStored)) {
    levers = solveTarget({ levers, lines: levered, category: revision.project.category, target: targetStored, byCategory }).levers;
  }
  const repriced = withLineSelling(levered, levers, standardLevers({ levers, category: revision.project.category, engineeringMode: revision.engineeringMode, stored: targetStored }));
  const boqTotal = totalOf(repriced);
  const { pricing, mainPricing, mainTotal, scopeTotals } = priceRevisionLines({ lines: repriced, boqTotal, kWp: revision.pricing?.designKwp ?? null, vatPct: revision.pricing?.vatPct, levers, discountAuthorityPct: revision.pricingConfigApplied?.discountAuthorityPct ?? null, extraScopes: revision.extraScopes, category: revision.project.category, engineeringMode: revision.engineeringMode });
  const { feasibility, dieselComparison } = boqService.computeFeasibility({
    category: revision.project.category, engineeringInput: revision.engineeringInput || {}, pricing: mainPricing, boqTotal: mainTotal, kWp: revision.pricing?.designKwp ?? null,
    engineeringResult: revision.engineeringResult, engineSettings: revision.engineSettingsApplied || null, region: revision.project.region,
  });

  const before = revision.toObject();
  const moved = repriced.some((l, i) => (l.unitPrice ?? null) !== (lines[i]?.unitPrice ?? null) || (l.total ?? null) !== (lines[i]?.total ?? null));
  if (scopeTotals) revision.scopeTotals = scopeTotals;
  revision.boqLines = repriced;
  revision.boqTotal = boqTotal;
  revision.supplierSummary = supplierSummary(repriced);
  revision.pricing = pricing;
  revision.mdRequired = computeMdRequired(pricing.netExclVat);
  revision.feasibility = feasibility || null;
  revision.dieselComparison = dieselComparison || null;
  revision.priceChangedSinceCalculation = false;
  revision.priceChangedItems = [];
  revision.markModified('feasibility');
  revision.markModified('boqLines');
  revision.approvalBasis = fingerprints(revision);
  let resets = [];
  if (moved) {
    if (revision.approvalWorkflow !== 3) {
      await resetSignedStages(revision, 'BOQ prices refreshed after sign-off.', { userId });
    } else {
      const after = revision.approvalBasis;
      resets = invalidateForChanges(revision, { technical: after.technical, customer: after.customer, commercial: null }, after, { userId, userName, role: (roles || [])[0] || null });
    }
  }
  revision.releaseStatus = computeReleaseStatus(revision);
  await revision.save();
  await recordResets(revision, resets);
  await syncProjectRollups(revision);
  revision.$locals.recalcSummary = {
    ...recalcSummary(before, revision.toObject()),
    refreshed: true,
    missingItems: missing,
    cheaperQuotes: repriced.filter(l => l.cheaperQuote).map(l => ({ component: l.component, ...l.cheaperQuote })),
    approvalsReset: resets.map(r => r.stage),
    workflowStatus: workflowStatus(revision),
  };
  return revision;
}

// ------------------------------------------------------------------ BOQ-tab lines (1 Dec 2026)

/** The current, unlocked revision a BOQ-tab line change applies to, and who may make it. */
async function editableRevisionFor(revisionId, roles) {
  const revision = await CommercialRevision.findById(revisionId).populate({ path: 'project', select: 'category outcome dealNumber country region area' });
  if (!revision) throw new ApiError('Deal Engine revision not found.', 404);
  assertMayEditLines(roles, revision.engineeringMode === 'basic');
  const option = revisionOptions.currentOptionKey() || 'A';
  if (revision.engineeringMode === 'basic' && option !== 'A') throw new ApiError(`A basic-mode BOQ is option A only - option ${option} cannot be changed here.`, 400);
  if (!revision.isCurrent) throw new ApiError('This revision has been superseded and is read-only.', 400);
  if (revision.project && revision.project.outcome === 'Won') throw new ApiError(`Deal ${revision.project.dealNumber || ''} is Won - this revision is locked. Create a new revision for any further change.`, 400);
  return revision;
}

/** B-08: on a basic-mode project the BDM and Sales build the BOQ too (without typing costs). */
function assertMayEditLines(roles, basic) {
  if (canEdit(widestLevel(PROJECT_TAB_MATRIX.boqLines, roles))) return;
  if (basic && (roles || []).some(r => r === 'bdm' || r === 'sales')) return;
  throw new ApiError('Adding or changing BOQ lines is for roles that edit the BOQ (MD, S&C Director, Technical Engineer).', 403);
}

const plainManual = revision => (revision.manualLines || []).map(m => (typeof m.toObject === 'function' ? m.toObject() : { ...m }));

/** What validateManualLine needs to know about the deal; `check(input, options)` validates one line. */
async function lineChecker({ project, category, basic, vatPct, roles }) {
  await categoryRegistry.load();
  let vat = vatPct;
  if (typeof vat !== 'number') vat = pricingConfigService.vatFor(await pricingConfigService.getEffectiveConfig(project._id), project.country) || 0;
  const resolve = {
    async supplier(id) {
      const supplier = mongoose.isValidObjectId(id) ? await CommercialSupplier.findById(id).select('legalName status').lean() : null;
      if (!supplier || supplier.status === 'Removed') throw new ApiError('Choose an existing supplier.', 400);
      return supplier.legalName;
    },
    async quoteFile(value) {
      const id = value?.attachmentId;
      const file = mongoose.isValidObjectId(id) ? await Attachment.findOne({ _id: id, ownerType: 'CommercialProject', owner: project._id }).select('originalName').lean() : null;
      if (!file) throw new ApiError('The quote file is not one of this project\'s attachments.', 400);
      return { attachmentId: String(file._id), name: file.originalName };
    },
  };
  return (input, { existing = null, revisionLines = [], manualLines = [] } = {}) => {
    const key = input?.scopeKey || existing?.scopeKey;
    const own = scopeEngine.SCOPE_CATEGORY[key] || category;
    return boqManualLines.validateManualLine(input, { existing, revisionLines, manualLines, canTypeCost: canEditCosts(roles), category: own, strict: basic || !categoryRegistry.isPv(own), vatPct: vat, resolve });
  };
}

const checkerFor = (revision, roles) => lineChecker({ project: revision.project, category: revision.category || revision.project.category, basic: revision.engineeringMode === 'basic', vatPct: revision.pricing?.vatPct, roles });

// T-06: who changed what, with the old and new values. The labels are read by the redaction rules.
const HISTORY_FIELDS = [
  ['component', 'item name'], ['qty', 'quantity'], ['unit', 'unit'], ['unitPrice', 'unit cost'], ['typedUnitCost', 'typed cost'], ['vatBasis', 'VAT basis'],
  ['supplierNameTyped', 'supplier'], ['ownWork', 'supplier'], ['quoteDate', 'quote date'], ['quoteValidUntil', 'quote valid until'], ['quoteFile', 'quote file'],
  ['internalNote', 'internal note'], ['section', 'section'], ['customerDescription', 'customer description'], ['brandModel', 'brand and model'],
  ['materialItemKey', 'Price Book item'], ['byClient', 'by client'], ['zeroCostReason', 'zero cost reason'], ['showToCustomer', 'show to customer'],
];
const historyValue = v => (v === undefined || v === '' ? null : v instanceof Date ? v.toISOString().slice(0, 10) : v && v.attachmentId ? v.name : v);
const historyField = (component, label) => `BOQ line "${component}" - ${label}`;
const lineChanges = (before, after) => HISTORY_FIELDS
  .map(([key, label]) => ({ field: historyField(after.component, label), from: historyValue(before[key]), to: historyValue(after[key]) }))
  .filter(c => String(c.from) !== String(c.to));

async function recordHistory(projectId, changes, { userId = null, userName = null } = {}) {
  if (!changes.length) return;
  await CommercialProject.updateOne({ _id: projectId }, { $push: { editHistory: { at: new Date(), by: userId, byName: userName, changes, kind: 'edit' } } });
}

const stamp = (userId, userName) => {
  const now = new Date();
  return { _id: new mongoose.Types.ObjectId(), addedBy: userId, addedByName: userName, addedAt: now, updatedBy: userId, updatedAt: now };
};
const tooMany = () => new ApiError(`At most ${boqManualLines.MAX_MANUAL_LINES} lines can be added on the BOQ tab.`, 400);

/** Validates each row against the ones before it; a bad row is reported and the good ones still load. */
async function acceptLines(check, inputs, lines, revisionLines, { userId, userName }) {
  const added = [];
  const rejected = [];
  for (const [i, input] of inputs.entries()) {
    try {
      if (lines.length >= boqManualLines.MAX_MANUAL_LINES) throw tooMany();
      // eslint-disable-next-line no-await-in-loop
      const clean = await check(input, { revisionLines, manualLines: lines });
      const line = { ...stamp(userId, userName), ...clean };
      lines.push(line);
      added.push(line);
    } catch (err) {
      if (!err.operational) throw err;
      rejected.push({ row: i + 1, reason: err.message });
    }
  }
  return { added, rejected };
}

const addedHistory = added => added.map(l => ({ field: historyField(l.component, 'added'), from: null, to: l.qty }));

/** Adds a BOQ line on the BOQ tab and recalculates the revision with it (requirement 6). */
async function addManualLine(revisionId, input, { roles = [], userId = null, userName = null } = {}) {
  const revision = await editableRevisionFor(revisionId, roles);
  const lines = plainManual(revision);
  if (lines.length >= boqManualLines.MAX_MANUAL_LINES) throw tooMany();
  const check = await checkerFor(revision, roles);
  const line = { ...stamp(userId, userName), ...(await check(input, { revisionLines: revision.boqLines, manualLines: lines })) };
  lines.push(line);
  const saved = await recomputeCurrentRevision(revisionId, null, { userId, roles, manualLines: lines });
  await recordHistory(revision.project._id, addedHistory([line]), { userId, userName });
  return saved;
}

/**
 * B-08: lines added from the project, one or many. The first one creates revision 1 in basic mode -
 * no engine run. With `single` a bad line is the request's error.
 */
async function addProjectLines(projectId, inputs, { roles = [], userId = null, userName = null, single = false } = {}) {
  const project = await CommercialProject.findById(projectId);
  if (!project) throw new ApiError('Deal Engine project not found.', 404);
  if (project.outcome === 'Won') throw new ApiError(`Deal ${project.dealNumber || ''} is Won - create a new revision for any further change.`, 400);
  const current = await CommercialRevision.findOne({ project: project._id, isCurrent: true });
  assertMayEditLines(roles, current ? current.engineeringMode === 'basic' : true);
  const check = current
    ? await lineChecker({ project, category: current.category || project.category, basic: current.engineeringMode === 'basic', vatPct: current.pricing?.vatPct, roles })
    : await lineChecker({ project, category: project.category, basic: true, roles });
  const lines = current ? plainManual(current) : [];
  const revisionLines = current ? current.boqLines : [];
  let added;
  let rejected = [];
  if (single) {
    if (lines.length >= boqManualLines.MAX_MANUAL_LINES) throw tooMany();
    const line = { ...stamp(userId, userName), ...(await check(inputs[0], { revisionLines, manualLines: lines })) };
    lines.push(line);
    added = [line];
  } else {
    ({ added, rejected } = await acceptLines(check, inputs, lines, revisionLines, { userId, userName }));
  }
  if (!added.length) return { added: 0, rejected, revision: current ? await CommercialRevision.findById(current._id) : null, created: false };
  const revision = current
    ? await recomputeCurrentRevision(current._id, null, { userId, roles, manualLines: lines })
    : await createRevision(project._id, {}, { userId, roles, manualLines: lines, engineeringMode: 'basic' });
  await recordHistory(project._id, addedHistory(added), { userId, userName });
  return { added: added.length, rejected, revision, created: !current };
}

/** Refuses to make a line optional or excluded when the base offer needs it. */
function assertMayLeaveBase(line, lines) {
  const { component } = line;
  if (line.locked) throw new ApiError(`"${component}" is a safety item - it always stays in the base offer.`, 400);
  if (line.byClient) throw new ApiError(`"${component}" is left to the client, so it cannot also be optional or excluded.`, 400);
  if (line.orderedQty > 0) throw new ApiError(`"${component}" is already in a purchase request - it stays included.`, 400);
  if (!lines.some(l => l !== line && inBase(l) && l.total > 0)) throw new ApiError('At least one priced line must stay included.', 400);
}

/** Edits a BOQ-tab line (any field) and recalculates. */
async function updateManualLine(revisionId, lineId, input, { roles = [], userId = null, userName = null } = {}) {
  const revision = await editableRevisionFor(revisionId, roles);
  const lines = plainManual(revision);
  const i = lines.findIndex(m => String(m._id) === String(lineId));
  if (i < 0) throw new ApiError('That BOQ line was not added on the BOQ tab (or was already removed).', 404);
  const check = await checkerFor(revision, roles);
  const clean = await check(input, { existing: lines[i], revisionLines: revision.boqLines, manualLines: lines });
  const stored = revision.boqLines.find(l => l.manualLineId === String(lineId));
  if (stored && stored.orderedQty > 0 && clean.qty < stored.orderedQty) throw new ApiError(`${stored.orderedQty} ${stored.unit} of "${stored.component}" are already in a purchase request - the quantity cannot go below that.`, 400);
  if (stored && inBase(stored) && !inBase(clean)) assertMayLeaveBase(stored, revision.boqLines);
  const before = lines[i];
  lines[i] = { ...before, ...clean, updatedBy: userId, updatedAt: new Date() };
  const saved = await recomputeCurrentRevision(revisionId, null, { userId, roles, manualLines: lines });
  await recordHistory(revision.project._id, lineChanges(before, lines[i]), { userId, userName });
  return saved;
}

/** Removes a BOQ-tab line and recalculates (never an engineering line). */
async function removeManualLine(revisionId, lineId, { roles = [], userId = null, userName = null } = {}) {
  const revision = await editableRevisionFor(revisionId, roles);
  const lines = plainManual(revision);
  const i = lines.findIndex(m => String(m._id) === String(lineId));
  if (i < 0) throw new ApiError('That BOQ line was not added on the BOQ tab (or was already removed) - engineering lines cannot be removed here.', 404);
  const stored = revision.boqLines.find(l => l.manualLineId === String(lineId));
  if (stored && stored.orderedQty > 0) throw new ApiError(`"${stored.component}" is already in a purchase request - it cannot be removed.`, 400);
  const [gone] = lines.splice(i, 1);
  const saved = await recomputeCurrentRevision(revisionId, null, { userId, roles, manualLines: lines });
  await recordHistory(revision.project._id, [{ field: historyField(gone.component, 'removed'), from: gone.qty, to: null }], { userId, userName });
  return saved;
}

async function copyManualLine(revisionId, lineId, { roles = [], userId = null, userName = null } = {}) {
  const revision = await editableRevisionFor(revisionId, roles);
  const lines = plainManual(revision);
  const source = lines.find(m => String(m._id) === String(lineId));
  if (!source) throw new ApiError('That BOQ line was not added on the BOQ tab (or was already removed).', 404);
  if (lines.length >= boqManualLines.MAX_MANUAL_LINES) throw tooMany();
  const taken = new Set([...lines, ...revision.boqLines].map(l => l.component.toLowerCase()));
  let component = `${source.component} (copy)`.slice(0, 120);
  for (let n = 2; taken.has(component.toLowerCase()); n += 1) component = `${source.component.slice(0, 108)} (copy ${n})`;
  const line = { ...source, ...stamp(userId, userName), component };
  lines.splice(lines.indexOf(source) + 1, 0, line);
  const saved = await recomputeCurrentRevision(revisionId, null, { userId, roles, manualLines: lines });
  await recordHistory(revision.project._id, addedHistory([line]), { userId, userName });
  return saved;
}

/** Puts the typed lines in the given order; lines not listed keep their place after them. */
async function reorderManualLines(revisionId, order, { roles = [], userId = null } = {}) {
  const revision = await editableRevisionFor(revisionId, roles);
  if (!Array.isArray(order)) throw new ApiError('Send the line ids in their new order: { order: [...] }.', 400);
  const lines = plainManual(revision);
  const rank = new Map(order.map((id, i) => [String(id), i]));
  const sorted = lines
    .map((line, i) => ({ line, at: rank.get(String(line._id)) ?? order.length + i }))
    .sort((a, b) => a.at - b.at)
    .map(({ line }, i) => ({ ...line, sortOrder: i }));
  return recomputeCurrentRevision(revisionId, null, { userId, roles, manualLines: sorted });
}

// ------------------------------------------------------------------ calculated lines, scopes, warnings, target

/**
 * F-02: remove, restore or scale down a calculated line. Kept on the revision and applied again after
 * every calculation. A locked line (WB-40) needs an engineer or the MD and a reason.
 */
async function editGeneratedLine(revisionId, component, body = {}, { roles = [], userId = null, userName = null } = {}) {
  const revision = await editableRevisionFor(revisionId, roles);
  const { action } = body;
  if (!['remove', 'restore', 'edit'].includes(action)) throw new ApiError('The action must be remove, restore or edit.', 400);
  const scopeKey = body.scopeKey || null;
  const here = l => l.component === component && (!scopeKey || (l.scopeKey || 'main') === scopeKey);
  let removed = plainList(revision.removedLines);
  let edits = plainList(revision.lineEdits);
  const manualOverrides = {};
  const line = plainList(revision.boqLines).find(here);
  const omLine = !line && revision.omBuild?.lines?.find(here);
  const gone = removed.find(here);
  const reason = String(body.reason || '').trim().slice(0, 500);
  const key = (line || gone || omLine)?.scopeKey || 'main';
  const same = e => e.component === component && (e.scopeKey || 'main') === key;
  const typedPrice = () => {
    if (!canEditCosts(roles)) throw new ApiError('A typed unit cost is set by the Technical Engineer or the MD.', 403);
    const n = body.unitPrice === null || body.unitPrice === '' ? null : Number(body.unitPrice);
    if (n !== null && !(Number.isFinite(n) && n >= 0)) throw new ApiError('The unit cost must be a number of 0 or more.', 400);
    return n;
  };
  const textOf = (k, max) => String(body[k] || '').trim().slice(0, max);
  const zeroReason = textOf('zeroCostReason', 300);
  const byClient = body.byClient === true;
  const needsEngineer = action === 'remove' || byClient || !!zeroReason || body.showToCustomer === false || body.unitPrice === 0;
  if ((line || gone)?.locked && action !== 'restore' && needsEngineer) {
    if (!(roles || []).some(r => r === 'technical' || r === 'md')) throw new ApiError(`"${component}" is locked - only an engineer or the MD can change it.`, 403);
    if (!reason) throw new ApiError(`"${component}" is locked - give the reason.`, 400);
  }

  if (action === 'restore') {
    if (!gone) throw new ApiError(`"${component}" is not a removed line.`, 404);
    removed = removed.filter(r => !same(r));
  } else if (omLine) {
    if (action !== 'edit' || body.unitPrice === undefined) throw new ApiError('A yearly O&M line takes a typed unit cost only.', 400);
    const unitPrice = typedPrice();
    edits = edits.filter(e => !(e.om && same(e)));
    if (unitPrice !== null) edits.push({ om: true, component, scopeKey: key, unitPrice, by: userId, byName: userName, at: new Date() });
  } else {
    if (!line) throw new ApiError(`BOQ line "${component}" not found on this revision.`, 404);
    if (line.source === 'manual') throw new ApiError(`"${component}" was typed on the BOQ tab - edit or delete it there.`, 400);
    if (action === 'remove') {
      if (line.orderedQty > 0) throw new ApiError(`"${component}" is already in a purchase request - it cannot be removed.`, 400);
      removed.push({ component, templateCode: line.templateCode || null, scopeKey: key, section: line.section || null, locked: !!line.locked, by: userId, byName: userName, at: new Date(), reason: reason || null });
      manualOverrides[component] = null;
    } else {
      // A field that is not sent keeps its earlier edit; false, null or '' clears it.
      const previous = edits.find(e => !e.om && same(e)) || {};
      const sent = k => body[k] !== undefined;
      const entry = { component, scopeKey: key, by: userId, byName: userName, at: new Date(), ...(reason || previous.reason ? { reason: reason || previous.reason } : {}) };
      for (const k of ['byClient', 'zeroCostReason', 'showToCustomer', 'customerDescription', 'internalNote', 'classification']) if (previous[k] !== undefined) entry[k] = previous[k];
      if (byClient && classificationOf(line) !== 'included') throw new ApiError(`"${component}" is ${classificationOf(line)} - include it before leaving it to the client.`, 400);
      if (sent('byClient')) {
        if (byClient) entry.byClient = true;
        // false also takes back a "by client" the engine itself set.
        else if (body.byClient === false && previous.byClient !== true && (line.byClient || previous.byClient === false)) entry.byClient = false;
        else delete entry.byClient;
      }
      if (sent('zeroCostReason')) {
        // A zero cost is a cost: changing it follows the rule for typing one.
        if (zeroReason !== (previous.zeroCostReason || '') && zeroReason !== (line.zeroCostReason || '') && !canEditCosts(roles)) throw new ApiError('A zero cost is set by the Technical Engineer or the MD - your role can mark the line "by client".', 403);
        if (zeroReason) entry.zeroCostReason = zeroReason;
        else delete entry.zeroCostReason;
      }
      if (sent('showToCustomer')) {
        if (body.showToCustomer === false) entry.showToCustomer = false;
        else delete entry.showToCustomer;
      }
      for (const [k, max] of [['customerDescription', 300], ['internalNote', 1000]]) {
        if (!sent(k)) continue;
        if (textOf(k, max)) entry[k] = textOf(k, max);
        else delete entry[k];
      }
      if (body.unitPrice !== undefined) {
        const unitPrice = typedPrice();
        if (unitPrice === 0 && !entry.zeroCostReason && entry.byClient !== true) throw new ApiError('A cost of 0 needs a reason.', 400);
        if (unitPrice > 0) delete entry.zeroCostReason;
        manualOverrides[component] = unitPrice === null ? null : { unitPrice };
      }
      if (entry.byClient === true || entry.zeroCostReason) manualOverrides[component] = null;
      edits = [...edits.filter(e => e.om || !same(e)), entry];
    }
  }
  const saved = await recomputeCurrentRevision(revisionId, null, { userId, roles, removedLines: removed, lineEdits: edits, manualOverrides });
  await recordHistory(revision.project._id, [{ field: historyField(component, action === 'edit' ? 'edited' : `${action}d`), from: null, to: reason || zeroReason || null }], { userId, userName });
  return saved;
}

async function restoreAllLines(revisionId, { roles = [], userId = null, userName = null } = {}) {
  const revision = await editableRevisionFor(revisionId, roles);
  const gone = plainList(revision.removedLines);
  const saved = await recomputeCurrentRevision(revisionId, null, { userId, roles, removedLines: [] });
  await recordHistory(revision.project._id, gone.map(l => ({ field: historyField(l.component, 'restored'), from: null, to: null })), { userId, userName });
  return saved;
}

/** C-04: adds or recalculates a lighting / water heating scope on a PV project's current revision. */
async function setScope(revisionId, key, { engineeringInput, lineDecisions }, { roles = [], userId = null, userName = null } = {}) {
  await categoryRegistry.load();
  const category = scopeEngine.SCOPE_CATEGORY[key];
  if (!category) throw new ApiError('The scope must be lighting or water_heating.', 400);
  const revision = await editableOptionRevision(revisionId);
  if (!categoryRegistry.isPv(revision.category || revision.project.category)) throw new ApiError('Lighting and water heating scopes are added to a PV project.', 400);
  if (!engineeringInput || typeof engineeringInput !== 'object') throw new ApiError('Send the engineering input of the scope.', 400);
  const scopes = plainList(revision.extraScopes);
  const had = scopes.some(s => s.key === key);
  const next = [...scopes.filter(s => s.key !== key), { key, category, engineeringInput }];
  const decided = applyLineDecisions(plainList(revision.manualLines), plainList(revision.removedLines), lineDecisions, userId);
  const saved = await recomputeCurrentRevision(revisionId, null, { userId, roles, extraScopes: next, manualLines: decided.manualLines, removedLines: decided.removedLines });
  await recordHistory(revision.project._id, [{ field: 'scope', from: had ? category : null, to: category }], { userId, userName });
  return saved;
}

async function removeScope(revisionId, key, { roles = [], userId = null, userName = null } = {}) {
  const revision = await editableOptionRevision(revisionId);
  const scopes = plainList(revision.extraScopes);
  const scope = scopes.find(s => s.key === key);
  if (!scope) throw new ApiError('This revision has no such scope.', 404);
  const typed = plainList(revision.manualLines).filter(m => m.scopeKey === key);
  if (typed.length) throw new ApiError(`Remove the lines added to this scope first: ${typed.map(m => m.component).join(', ')}.`, 400);
  const ordered = plainList(revision.boqLines).filter(l => l.scopeKey === key && l.orderedQty > 0);
  if (ordered.length) throw new ApiError(`Already in a purchase request - the scope cannot be removed: ${ordered.map(l => l.component).join(', ')}.`, 400);
  const others = list => plainList(list).filter(x => (x.scopeKey || 'main') !== key);
  const saved = await recomputeCurrentRevision(revisionId, null, { userId, roles, extraScopes: scopes.filter(s => s.key !== key), removedLines: others(revision.removedLines), lineEdits: others(revision.lineEdits) });
  await recordHistory(revision.project._id, [{ field: 'scope', from: scope.category, to: null }], { userId, userName });
  return saved;
}

/** B-14: the reason an engineer gives for going ahead despite a warning. */
async function setWarningReason(revisionId, code, { reason, scopeKey } = {}, { userId = null, userName = null } = {}) {
  const revision = await editableOptionRevision(revisionId);
  const text = String(reason || '').trim().slice(0, 500);
  if (!text) throw new ApiError('Give the reason.', 400);
  const warnings = plainList(revision.engineeringWarnings);
  const found = warnings.find(w => w.code === code && (w.scopeKey || 'main') === (scopeKey || 'main'));
  if (!found) throw new ApiError('This revision has no such warning.', 404);
  Object.assign(found, { reason: text, reasonBy: userId, reasonByName: userName, reasonAt: new Date() });
  revision.engineeringWarnings = warnings;
  revision.markModified('engineeringWarnings');
  await revision.save();
  return revision;
}

/** The category the loaded revision is priced as - an option may carry its own. */
function pricedCategory(revision) {
  const viewed = revision.$locals.optionView ? revisionOptions.getOption(revision, revision.$locals.optionView) : null;
  return viewed?.category || revision.project.category;
}

/**
 * Re-prices the revision's STORED lines with `levers` - costs and quantities stay as they are - and
 * works out everything that follows: totals, payback, O&M share, sign-off resets, release status.
 * Nothing is saved; returns what changed for the caller to save and record.
 */
function repriceStored(revision, { lines, levers, record = null, scopeChanged = false }, { roles = [], userId = null, userName = null } = {}) {
  const category = pricedCategory(revision);
  const before = revision.toObject();
  const stored = before.pricingConfigApplied?.levers || {};
  const { targetMode, targetNetExclVat, targetGpPct, gpRule, roundUp, gpApproval, standardProfitPct, ...kept } = stored;
  const appliedLevers = record ? { ...kept, profitPct: levers.profitPct, ...record } : stored;
  const optionalLevers = standardLevers({ levers, category, engineeringMode: revision.engineeringMode, stored: appliedLevers });
  const repriced = withLineSelling(lines, levers, optionalLevers);
  const boqTotal = totalOf(repriced);
  const { pricing, mainPricing, mainTotal, scopeTotals } = priceRevisionLines({
    lines: repriced, boqTotal, kWp: revision.pricing?.designKwp ?? null, vatPct: revision.pricing?.vatPct, levers,
    discountAuthorityPct: revision.pricingConfigApplied?.discountAuthorityPct ?? null, extraScopes: revision.extraScopes, category, engineeringMode: revision.engineeringMode,
  });
  const { feasibility, dieselComparison } = boqService.computeFeasibility({
    category, engineeringInput: revision.engineeringInput || {}, pricing: mainPricing, boqTotal: mainTotal, kWp: revision.pricing?.designKwp ?? null,
    engineeringResult: revision.engineeringResult, engineSettings: revision.engineSettingsApplied || null, region: revision.project.region,
  });

  revision.boqLines = repriced;
  revision.boqTotal = boqTotal;
  revision.pricing = pricing;
  if (scopeTotals) revision.scopeTotals = scopeTotals;
  if (record) revision.pricingConfigApplied = { ...before.pricingConfigApplied, source: 'revision', levers: appliedLevers };
  revision.feasibility = feasibility || null;
  revision.dieselComparison = dieselComparison || null;
  if (revision.omBuild?.yearlyPrice && pricing.netExclVat > 0) revision.omBuild = { ...before.omBuild, shareOfInstallation: Math.round((before.omBuild.yearlyPrice / pricing.netExclVat) * 10000) / 10000 };
  revision.mdRequired = computeMdRequired(pricing.netExclVat);
  for (const f of ['boqLines', 'pricingConfigApplied', 'feasibility']) revision.markModified(f);
  revision.approvalBasis = fingerprints(revision);
  let resets = [];
  const moved = Math.abs((before.pricing?.netExclVat ?? 0) - (pricing.netExclVat ?? 0)) > 0.005;
  if (moved || scopeChanged) {
    const after = revision.approvalBasis;
    resets = invalidateForChanges(revision, { technical: scopeChanged ? null : after.technical, customer: after.customer, commercial: null }, after, { userId, userName, role: (roles || [])[0] || null });
  }
  revision.releaseStatus = computeReleaseStatus(revision);
  return { before, resets };
}

/** What follows a saved re-pricing: the reset log, the project rollups and the summary the screen shows. */
async function afterReprice(revision, { before, resets }) {
  await recordResets(revision, resets);
  await syncProjectRollups(revision);
  revision.$locals.recalcSummary = { ...recalcSummary(before, revision.toObject()), approvalsReset: resets.map(r => r.stage), workflowStatus: workflowStatus(revision) };
}

/** B-11, B-12: sets (or resets) the target net price or GP of a target-priced revision. */
async function setTargetPrice(revisionId, body = {}, { roles = [], userId = null, userName = null } = {}) {
  await categoryRegistry.load();
  if (!canSeePricing(roles) || !canEdit(widestLevel(PROJECT_TAB_MATRIX.pricing, roles))) throw new ApiError('Setting a target price is for the selling roles.', 403);
  const revision = await editableOptionRevision(revisionId);
  const category = pricedCategory(revision);
  const byCategory = targetApplies(category, revision.engineeringMode);
  const stored = revision.pricingConfigApplied?.levers || {};
  // On engineered PV this route only takes an overall GP adjustment back off (setGpTarget puts it on).
  if (!byCategory && !(body.reset === true && hasTarget(stored))) throw new ApiError('A target price applies to basic-mode, solar lighting and solar water heating projects only.', 400);
  if (!byCategory && !(roles || []).some(r => GP_ADJUST_ROLES.includes(r))) throw new ApiError('The overall GP is adjusted by the Sales and Commercial Director or the MD.', 403);
  if (revision.status === 'Draft') throw new ApiError('This revision needs recalculating first (its inputs changed).', 400);
  if (!(revision.boqTotal > 0)) throw new ApiError('Price the BOQ lines before setting a target.', 400);
  // eslint-disable-next-line global-require
  await require('./gpAdjustmentService').assertNoLiveRequest(revision);
  let target;
  if (body.reset === true) target = {};
  else if (Number(body.netExclVat) > 0) target = { targetMode: 'net', targetNetExclVat: Number(body.netExclVat), gpRule: 1 };
  else if (Number(body.gpPct) > 0 && Number(body.gpPct) < 1) target = { targetMode: 'gp', targetGpPct: Number(body.gpPct), gpRule: 1 };
  else throw new ApiError('Send netExclVat (above 0), gpPct (between 0 and 1) or reset: true.', 400);

  const lines = plainList(revision.boqLines);
  let levers = pricingLeversOf(revision.pricing || {});
  let record;
  if (byCategory) ({ levers, record } = solveTarget({ levers, lines, category, target }));
  else {
    if (stored.standardProfitPct !== undefined) levers = { ...levers, profitPct: stored.standardProfitPct };
    record = {};
  }
  const result = repriceStored(revision, { lines, levers, record }, { roles, userId, userName });
  const { pricing } = revision;
  // A role with Sales limits may price up from the floor, not below it.
  if (byCategory && widestLevel(PROJECT_TAB_MATRIX.pricing, roles) === 'limited' && isBelowGpFloor(pricing.grossProfitPct, record.gpFloorPct)) {
    throw new ApiError(`That gives a gross profit below ${Math.round(record.gpFloorPct * 100)}% - ask the S&C Director or the MD.`, 403);
  }
  if (hasTarget(record) && needsGpApproval(pricing.grossProfitPct)) {
    if (!(roles || []).includes('md')) throw new ApiError(`That gives a gross profit below ${GP_DIRECT_MIN * 100}%, which the Managing Director approves first. Request it under Overall GP adjustment.`, 403);
    record.gpApproval = { gpPct: pricing.grossProfitPct, cost: pricing.cogs, by: userId, byName: userName, at: new Date() };
    revision.pricingConfigApplied.levers = { ...revision.pricingConfigApplied.levers, gpApproval: record.gpApproval };
    revision.markModified('pricingConfigApplied');
    revision.releaseStatus = computeReleaseStatus(revision);
  }
  await revision.save();
  await afterReprice(revision, result);
  await recordHistory(revision.project._id, [{ field: 'targetNetPrice', from: result.before.pricing?.netExclVat ?? null, to: pricing.netExclVat }], { userId, userName });
  return revision;
}

// ------------------------------------------------------------------ Overall GP adjustment (29 Dec 2026)

const GP_ADJUST_ROLES = ['commercial_director', 'md'];

/** A current, calculated, un-issued revision the new pricing actions may change. */
async function repriceableRevision(revisionId, { session = null } = {}) {
  const revision = await CommercialRevision.findById(revisionId).populate({ path: 'project', select: 'projectCode name category outcome dealNumber country region area selectedOptionKey' }).session(session);
  if (!revision) throw new ApiError('Deal Engine revision not found.', 404);
  if (!revision.isCurrent) throw new ApiError('This revision has been superseded and is read-only.', 400);
  if (revision.project?.outcome === 'Won') throw new ApiError(`Deal ${revision.project.dealNumber || ''} is Won - this revision is locked. Create a new revision for any further change.`, 400);
  if (revision.status === 'Draft' || revision.approvalWorkflow !== 3) throw new ApiError('Recalculate this revision first.', 400);
  // eslint-disable-next-line global-require
  const CommercialProposal = require('../../models/commercial/commercialProposalModel');
  if (await CommercialProposal.exists({ revision: revision._id }).session(session)) {
    throw new ApiError(`Revision ${revision.revisionNumber} was already issued to the client - it never changes. Create a new revision first.`, 400);
  }
  return revision;
}

/**
 * Works out the base price at `gpPct` without changing the revision. Costs are untouched: every
 * Included line gets the same markup on its own net cost. Throws when the target can not be reached.
 */
async function gpTargetFor(revision, gpPct, { gpApproval = null } = {}) {
  await categoryRegistry.load();
  const target = Number(gpPct);
  if (!(target > 0 && target < 1)) throw new ApiError('The target GP must be between 0% and 100%.', 400);
  const { cogs, netExclVat, vatPct, profitPct } = revision.pricing || {};
  if (!(cogs > 0) || !(netExclVat > 0)) throw new ApiError('Price the BOQ lines before adjusting the GP.', 400);
  const category = pricedCategory(revision);
  const stored = revision.pricingConfigApplied?.levers || {};
  const lines = plainList(revision.boqLines);
  const { levers, record } = solveTarget({
    levers: pricingLeversOf(revision.pricing), lines, category, byCategory: targetApplies(category, revision.engineeringMode),
    target: { targetMode: 'gp', targetGpPct: target, gpRule: 1, roundUp: true, ...(gpApproval ? { gpApproval } : {}), standardProfitPct: hasTarget(stored) ? stored.standardProfitPct : profitPct },
  });
  const adjusted = boqService.priceBoq({ boqTotal: revision.boqTotal, kWp: null, vatPct, levers, lines });
  const round2 = v => Math.round((v + Number.EPSILON) * 100) / 100;
  return {
    lines, levers, record,
    figures: {
      totalCost: round2(cogs), currentPrice: round2(netExclVat), currentGpPct: (netExclVat - cogs) / netExclVat,
      targetGpPct: target, adjustedPrice: round2(adjusted.netExclVat), adjustedGpPct: adjusted.grossProfitPct,
      priceDifference: round2(round2(adjusted.netExclVat) - round2(netExclVat)), vatPct, adjustedPriceInclVat: round2(adjusted.grossInclVat),
      needsApproval: needsGpApproval(target),
    },
  };
}

/**
 * Applies a GP target to a loaded revision inside the caller's transaction. Whether it MAY be applied
 * (role, 35% rule, approval) is decided by the caller, gpAdjustmentService.js. Returns what
 * `afterReprice` needs once the transaction has committed.
 */
async function setGpTarget(revision, gpPct, { gpApproval = null, session = null, ...actor } = {}) {
  const { lines, levers, record, figures } = await gpTargetFor(revision, gpPct, { gpApproval });
  const result = repriceStored(revision, { lines, levers, record }, actor);
  await revision.save({ session });
  return { ...result, figures };
}

// ------------------------------------------------------------------ Included / Optional / Excluded (29 Dec 2026)

/**
 * Classifies one BOQ line. The choice is kept with the line's other edits (or its typed line), so it
 * survives every recalculation; the stored costs do not change, only what counts in the base price.
 */
async function setLineClassification(revisionId, component, body = {}, { roles = [], userId = null, userName = null } = {}) {
  await categoryRegistry.load();
  const { classification } = body;
  if (!CLASSIFICATIONS.includes(classification)) throw new ApiError('Classification must be included, optional or excluded.', 400);
  await editableRevisionFor(revisionId, roles);
  const revision = await repriceableRevision(revisionId);
  const scopeOf = l => l.scopeKey || 'main';
  const lines = plainList(revision.boqLines);
  const line = lines.find(l => l.component === component && (!body.scopeKey || scopeOf(l) === body.scopeKey));
  if (!line) throw new ApiError(`BOQ line "${component}" not found on this revision.`, 404);
  const from = classificationOf(line);
  if (from === classification) return revision;
  if (classification !== 'included') assertMayLeaveBase(line, lines);

  const stored = classification === 'included' ? undefined : classification;
  line.classification = stored;
  if (line.source === 'manual') {
    revision.manualLines = plainList(revision.manualLines).map(m => (String(m._id) === line.manualLineId ? { ...m, classification: stored, updatedBy: userId, updatedAt: new Date() } : m));
  } else {
    const edits = plainList(revision.lineEdits);
    const same = e => !e.om && e.component === component && (e.scopeKey || 'main') === scopeOf(line);
    const { classification: previous, ...entry } = edits.find(same) || { component, scopeKey: scopeOf(line) };
    revision.lineEdits = [...edits.filter(e => !same(e)), { ...entry, ...(stored ? { classification: stored } : {}), by: userId, byName: userName, at: new Date() }];
    revision.markModified('lineEdits');
  }

  // A contingency is a % of the lines it covers, so it follows what is included now.
  const rules = revision.engineSettingsApplied?.contingency || [];
  const current = scopeEngine.applyContingency(lines.map(l => {
    const rule = rules.find(r => r.component === l.component && r.scopeKey === scopeOf(l));
    return rule ? { ...l, contingency: rule } : l;
  })).map(({ contingency, ...l }) => l);
  const levered = withLineLevers(current, { priorLines: current, legacy: { categoryAdditionPct: revision.pricing?.categoryAdditionPct, discountPct: revision.pricing?.discountPct }, defaultCategoryAdditionPct: revision.pricing?.categoryAdditionPct ?? 0 });

  const category = pricedCategory(revision);
  const byCategory = targetApplies(category, revision.engineeringMode);
  const target = revision.pricingConfigApplied?.levers || {};
  let levers = pricingLeversOf(revision.pricing || {});
  let record = null;
  if ((byCategory && target.gpFloorPct !== undefined) || hasTarget(target)) ({ levers, record } = solveTarget({ levers, lines: levered, category, target, byCategory }));
  const result = repriceStored(revision, { lines: levered, levers, record, scopeChanged: true }, { roles, userId, userName });
  await revision.save();
  await afterReprice(revision, result);
  await auditService.record({
    user: { _id: userId, name: userName }, role: (roles || [])[0] || null, module: 'COMMERCIAL', entity: 'CommercialRevision', entityId: revision._id,
    entityLabel: `${revision.project.dealNumber || revision.project.projectCode} Rev ${revision.revisionNumber}`, action: 'boq-line-classified',
    before: { component, classification: from, netExclVat: result.before.pricing?.netExclVat ?? null, cogs: result.before.pricing?.cogs ?? null },
    after: { component, classification, netExclVat: revision.pricing.netExclVat, cogs: revision.pricing.cogs },
  });
  await recordHistory(revision.project._id, [{ field: historyField(component, 'classification'), from, to: classification }], { userId, userName });
  return revision;
}

/**
 * Picks (or clears, with `pick = null`) the Price Book item and quantity of an engine placeholder line
 * (the DC Circuit Breaker) and recalculates; a typed override on that line is cleared (the item prices it).
 */
async function setItemPick(revisionId, component, pick, { roles = [], userId = null, userName = null } = {}) {
  const revision = await editableRevisionFor(revisionId, roles);
  if (!boqManualLines.PICKABLE_COMPONENTS.includes(component)) throw new ApiError(`A Price Book item can be picked here only for: ${boqManualLines.PICKABLE_COMPONENTS.join(', ')}.`, 400);
  if (!revision.boqLines.some(l => l.component === component)) throw new ApiError(`This revision has no "${component}" line - recalculate it first.`, 400);
  const picks = (revision.itemPicks || []).map(p => (typeof p.toObject === 'function' ? p.toObject() : { ...p })).filter(p => p.component !== component);
  if (pick) {
    const item = await priceBook.findLiveItemByKey(String(pick.materialItemKey || ''));
    if (!item) throw new ApiError('Choose an existing Price Book item.', 400);
    picks.push({ component, materialItemKey: item.key, qty: boqManualLines.quantity(pick.qty), by: userId, byName: userName, at: new Date() });
  }
  return recomputeCurrentRevision(revisionId, null, { userId, roles, itemPicks: picks, manualOverrides: { [component]: null } });
}

module.exports = {
  setOmSection,
  setOptionIncludeInProposal,
  applyPricingConfig, addManualLine, updateManualLine, removeManualLine, setItemPick,
  assertMayEditLines, lineChecker, addProjectLines, copyManualLine, reorderManualLines, editGeneratedLine, restoreAllLines, setScope, removeScope, setWarningReason, setTargetPrice, GP_ADJUST_ROLES, repriceableRevision, gpTargetFor, setGpTarget, afterReprice, setLineClassification, recordHistory, priceRevisionLines, refreshPrices, namedMissingItems, setLinePricing, withLineLevers, withLineSelling,
  createRevision, recomputeCurrentRevision, invalidateCurrentRevision, resetSignedStages, computeAndSave, setBoqLineVendor, carryForwardVendors, carriedOverrides, recalcSummary, selectBoqLineSupplier, calculateDeal,
  // Options (DE-CR-OPT-01, 14 Dec 2026)
  addOption, addOptionFromTemplate, templateInput, renameRevisionOption, setOptionRecommended, removeRevisionOption, recomputeOption, editableOptionRevision,
};
