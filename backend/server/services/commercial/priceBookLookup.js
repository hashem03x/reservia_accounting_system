const MaterialItem = require('../../models/commercial/materialItemModel');
const ApiError = require('../../utils/apiError');
const { effectivePrice } = require('./supplierPricing');
const { missingSpecs } = require('../../utils/commercial/engineSpecs');
const { APPROVABLE_CATEGORIES, isEquivalent, waitingApproval } = require('../../utils/commercial/itemRating');

// Reservia Commercial - Mongo-backed Price Book lookups for the calculation engines. Mirrors the
// reference HTML's own `makeLookup` behaviour deliberately: throws on a missing key rather than
// defaulting to 0 (the project's explicit rule - "never silently replace a missing material price
// with zero or produce a misleading quotation").

/** Current supplier statuses and names (Deal Engine C19) - one small read per lookup. */
async function supplierStatuses() {
  // eslint-disable-next-line global-require
  const Supplier = require('../../models/commercial/supplierModel');
  const rows = await Supplier.find({}).select('_id status code legalName').lean();
  return new Map(rows.map(r => [String(r._id), r]));
}

/** The active Pricing Configuration's exchange rates (EGP per USD/EUR/CNY), used to convert foreign supplier quotes at calculation time. */
async function currentFxRates() {
  // eslint-disable-next-line global-require
  const pricingConfigService = require('./pricingConfigService');
  // eslint-disable-next-line global-require
  const { engineSettings } = require('./dealEngineSettings');
  // Inside a project's calculation the project's configuration (global + its overrides), else global.
  return engineSettings(pricingConfigService.scopedConfig() || (await pricingConfigService.getActiveConfig())).fxRatesEgp || {};
}

/**
 * Applies the effective price (supplierPricing.effectivePrice: lowest Approved supplier price, else
 * Conditional with a flag, else the Reference price) to an item: unitPrice becomes the price the BOQ
 * uses, `priceInfo` says where it came from. PV modules are priced per watt in the engine, so their
 * per-watt price follows a supplier's per-piece price.
 */
function withEffectivePrice(item, suppliers, now = new Date(), fxRates = null) {
  const info = effectivePrice(item, suppliers, now, fxRates);
  const out = { ...item, unitPrice: info.unitPrice, priceInfo: info };
  // Root cause of "boqLines.0.unitPrice: Cast to Number failed for value NaN" for a supplier-only
  // PV module (e.g. Jinko JKM730N-66HL5-BDV / El Marwa / SUP-0008): this used to only recompute
  // pricePerWatt when `item.attrs.pricePerWatt != null` - i.e. only when the item ALREADY had one.
  // A Price Book item created purely from a supplier upload (no reference price ever entered) has
  // no attrs.pricePerWatt at creation time, so that guard always failed for it: the correctly
  // resolved supplier price (info.unitPrice, 6278 here) never reached attrs.pricePerWatt, which
  // stayed `undefined` and produced NaN (undefined * pmaxW) in onGridEngine.js#sizePvModules and
  // boqService.js's pumping module pricing - three layers downstream of where the real price was
  // actually known. pricePerWatt must always be derived from the price just resolved above,
  // whatever its source, not only when the item happened to already carry one; the finite/positive
  // check keeps a bad resolved price from producing a different bad pricePerWatt (the Priority-3
  // validation at the call sites below catches that case with a clear, actionable message instead).
  if (item.attrs && item.attrs.pmaxW > 0 && typeof info.unitPrice === 'number' && Number.isFinite(info.unitPrice) && info.unitPrice > 0) {
    out.attrs = { ...item.attrs, pricePerWatt: info.unitPrice / item.attrs.pmaxW };
  }
  return out;
}

/**
 * The items the engines may price with: Available (complete) items, plus - A4 - a PLACEHOLDER item
 * the MD marked "Approved for pricing" in a category where that is allowed.
 */
const PRICEABLE = { archived: false, $or: [{ status: { $ne: 'PLACEHOLDER' } }, { 'approvedForPricing.at': { $ne: null }, category: { $in: APPROVABLE_CATEGORIES } }] };

async function getItemsByCategory(category) {
  const [items, suppliers, fx] = await Promise.all([MaterialItem.find({ category, ...PRICEABLE }).lean(), supplierStatuses(), currentFxRates()]);
  const now = new Date();
  return items.map(it => withEffectivePrice(it, suppliers, now, fx));
}

/**
 * A4 merge tool: an item merged into another is archived with `mergedInto` = the kept item's key.
 * Resolves a key to the live item, following merges (a few hops at most); null when the item no
 * longer exists (archived without a merge, deleted by a rollback).
 */
async function findLiveItemByKey(key) {
  let k = key;
  for (let hop = 0; hop < 5 && k; hop += 1) {
    // eslint-disable-next-line no-await-in-loop
    const item = await MaterialItem.findOne({ key: k }).lean();
    if (!item) return null;
    if (!item.archived) return item;
    if (!item.mergedInto) return null;
    k = item.mergedInto;
  }
  return null;
}

async function getItemByKey(key) {
  const item = await findLiveItemByKey(key);
  if (!item) throw new ApiError(`Price Book item "${key}" no longer exists (removed, archived or rolled back) - choose a replacement.`, 400, { missingItems: [key] });
  if (waitingApproval(item)) throw new ApiError(`Price Book item "${item.key}" is waiting for approval - it can be used once the MD sets "Approved for pricing".`, 400);
  const [suppliers, fx] = await Promise.all([supplierStatuses(), currentFxRates()]);
  return withEffectivePrice(item, suppliers, new Date(), fx);
}

/**
 * D-5: every priceable item that meets the same requirement as `required` (same category and
 * rating - utils/commercial/itemRating.js), each with its effective price. Includes `required` itself.
 */
async function getEquivalentItems(required) {
  if (!required) return [];
  const [items, suppliers, fx] = await Promise.all([MaterialItem.find({ category: required.category, ...PRICEABLE }).lean(), supplierStatuses(), currentFxRates()]);
  const now = new Date();
  return items.filter(it => it.key === required.key || isEquivalent(required, it)).map(it => withEffectivePrice(it, suppliers, now, fx));
}

/**
 * Agriculture Pumping: the pump and motor are SELECTED from the engineering reference curves
 * (catalogData/pumpingCatalog.js - flow/head/casing tables, not a priced catalog) but PRICED from the
 * live Price Book item of the same model, so supplier price lists and Materials edits reach the BOQ.
 * The seeded key is tried first (keys never change), then a unique model match in the given
 * categories. Returns null when the Price Book has no single item for that model.
 */
async function findPricedItem({ key, categories, model }) {
  let item = key ? await findLiveItemByKey(key) : null;
  if (!item) {
    const found = await MaterialItem.find({ category: { $in: categories }, model, archived: false }).limit(2).lean();
    item = found.length === 1 ? found[0] : null;
  }
  if (!item || waitingApproval(item)) return null;
  const [suppliers, fx] = await Promise.all([supplierStatuses(), currentFxRates()]);
  return withEffectivePrice(item, suppliers, new Date(), fx);
}

/**
 * The PV module an engineering input names, from the engine catalog (toPvModuleShape). When it is not
 * usable, says WHY instead of a bare "not found": the engineering form lists every non-archived
 * module, but a module a supplier upload created stays PLACEHOLDER (no electrical data yet) and is
 * kept out of the engine catalog until it is completed on Deal Engine -> Materials.
 */
async function resolvePvModule(modules, model, key = null) {
  // `key` (the Price Book item's unique key) identifies the exact item when several items share the
  // same model text (e.g. a supplier upload created a second "brand | model | spec" for it). Without
  // it - every revision saved before keys were sent, and any unambiguous model - the lookup is by
  // model exactly as before.
  // Compared exactly as stored (never trimmed - a trimmed key could miss its item); blank = none.
  const itemKey = typeof key === 'string' && key.trim() ? key : '';
  const name = String(model || '').trim() || itemKey;
  if (!name) throw new ApiError('Choose the PV module.', 400);
  const found = itemKey ? modules.find(m => m.key === itemKey) : modules.find(m => m.model === name);
  const gaps = found ? missingSpecs('PV Modules', found) : null;
  if (found && !gaps.length) return found;
  const item = found ? null : await MaterialItem.findOne(itemKey ? { category: 'PV Modules', key: itemKey } : { category: 'PV Modules', model: name }).sort({ archived: 1 }).lean();
  if (!found && !item) throw new ApiError(`PV module "${name}" is not in the Price Book. Choose a module from the list (Deal Engine -> Materials shows the catalog).`, 400);
  if (item && item.archived) throw new ApiError(`PV module "${name}" was archived in the Price Book. Choose another module.`, 400);
  const missing = gaps || missingSpecs('PV Modules', item.attrs);
  throw new ApiError(
    `PV module "${name}" cannot be used in a calculation yet: its electrical data is incomplete${missing.length ? ` (missing: ${missing.join(', ')})` : ' (it is still marked PLACEHOLDER)'}. ` +
    'A Materials editor (MD, Sales and Commercial Director or Procurement) can complete it on Deal Engine -> Materials, then calculate again.',
    400
  );
}

/**
 * Priority 3 of the Price Book pricing rule ("never allow NaN/Infinity/undefined/null to reach the
 * BOQ"): the PV module the engine is about to multiply by (sizePvModules/buildPumpingBoqLines use
 * `module.pricePerWatt * module.pmaxW` directly, with no validation of their own - they are pure,
 * ported-from-workbook formulas that trust their caller) must have a real, finite, positive
 * per-watt price before it reaches them. Called right after resolvePvModule, for every category
 * that prices PV modules this way (On-Grid, Utility Scale, Agriculture Pumping).
 */
function assertUsablePvModulePrice(moduleItem) {
  if (typeof moduleItem.pricePerWatt === 'number' && Number.isFinite(moduleItem.pricePerWatt) && moduleItem.pricePerWatt > 0) return;
  const name = `${moduleItem.brand || ''} ${moduleItem.model || ''}`.trim() || moduleItem.key || 'the selected PV module';
  throw new ApiError(
    `Unable to calculate PV module pricing: No valid supplier price or reference price is available for ${name}. Please update the supplier Price Book or configure a reference price.`,
    400
  );
}

/** Reshapes 'PV Modules' CommercialMaterialItem docs into onGridEngine.js's PV_MODULES shape. */
function toPvModuleShape(items) {
  return items.map(it => ({ brand: it.brand, model: it.model, pmaxW: it.attrs.pmaxW, vmp: it.attrs.vmp, imp: it.attrs.imp, voc: it.attrs.voc, isc: it.attrs.isc, vocTempCoeffPctPerC: it.attrs.vocTempCoeffPctPerC, maxDcV: it.attrs.maxDcV, pricePerWatt: it.attrs.pricePerWatt, key: it.key, priceInfo: it.priceInfo }));
}

/** Reshapes 'On-Grid Inverter' CommercialMaterialItem docs into onGridEngine.js's GRID_INVERTERS shape (ascending by ratedKw, as the nearest-match selector requires). */
function toGridInverterShape(items) {
  return items
    .map(it => ({ key: it.key, priceInfo: it.priceInfo, brand: it.brand, model: it.model, ratedKw: it.attrs.ratedKw, price: it.unitPrice, maxDcV: it.attrs.maxDcV, mpptMinV: it.attrs.mpptMinV, mpptMaxV: it.attrs.mpptMaxV, mpptCount: it.attrs.mpptCount, dcInputs: it.attrs.dcInputs, inputsPerMppt: it.attrs.inputsPerMppt, maxPvRecommendedKwp: it.attrs.maxPvRecommendedKwp }))
    .sort((a, b) => a.ratedKw - b.ratedKw);
}

function toDcCableShape(items) {
  return items.map(it => ({ brand: it.brand, sizeMm2: it.attrs.sizeMm2, pricePerM: it.unitPrice, key: it.key, priceInfo: it.priceInfo }));
}

/**
 * 'AC Cable' items as AC parallel-run sizing candidates (onGridEngine.js#acCableCandidates uses the
 * ones with size + rated current + price). The designation keeps the workbook's "3x50" form when the
 * number of cores is known.
 */
function toAcCableShape(items) {
  return items.map(it => {
    const a = it.attrs || {};
    const sizeMm2 = a.sizeMm2 > 0 ? a.sizeMm2 : null;
    const cores = a.cores > 0 ? a.cores : null;
    return {
      key: it.key, priceInfo: it.priceInfo, brand: it.brand, model: it.model,
      sizeMm2, cores, ampacityA: a.ampacityA > 0 ? a.ampacityA : null, outerDiameterMm: a.outerDiameterMm > 0 ? a.outerDiameterMm : null,
      designation: sizeMm2 ? (cores ? `${cores}x${sizeMm2}` : String(sizeMm2)) : null,
      pricePerM: it.unitPrice > 0 ? it.unitPrice : null,
    };
  });
}

/** 'Cable Lug' items (one lug set per AC run per end), matched by conductor cross-section. */
function toCableLugShape(items) {
  return items.map(it => ({ key: it.key, priceInfo: it.priceInfo, brand: it.brand, model: it.model, sizeMm2: it.attrs && it.attrs.sizeMm2 > 0 ? it.attrs.sizeMm2 : null, price: it.unitPrice > 0 ? it.unitPrice : null }));
}

function toAcBreakerShape(items) {
  return items.map(it => ({ ratingA: it.attrs.ratingA, type: it.attrs.type, price: it.unitPrice, key: it.key, priceInfo: it.priceInfo }));
}

function toAcDistributionBoardShape(items) {
  return items.map(it => ({ maxPvKwp: it.attrs.maxPvKwp, dimensionsCm: it.attrs.dimensionsCm, price: it.unitPrice, key: it.key, priceInfo: it.priceInfo }));
}

module.exports = {
  getItemsByCategory, getItemByKey, findLiveItemByKey, getEquivalentItems, PRICEABLE, findPricedItem, withEffectivePrice, supplierStatuses, currentFxRates, resolvePvModule,
  assertUsablePvModulePrice,
  toPvModuleShape, toGridInverterShape, toDcCableShape, toAcBreakerShape, toAcDistributionBoardShape, toAcCableShape, toCableLugShape,
};
