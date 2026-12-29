'use strict';

const ApiError = require('../../utils/apiError');
const priceBook = require('./priceBookLookup');
const categoryRegistry = require('../../utils/commercial/categoryRegistry');
const { linePriceFields } = require('./supplierPricing');
const { CLASSIFICATIONS } = require('../../utils/commercial/boqLineRules');
const { DC_BREAKER_COMPONENT } = require('./onGridEngine');

// Deal Engine (1 Dec 2026, requirement 6) - BOQ lines added directly on the BOQ tab, and a Price Book item
// picked for an engine placeholder line (the DC Circuit Breaker, requirement 1).
//
// They are NOT a frontend row and NOT part of the engineering input: they are stored on the revision
// (`manualLines`, `itemPicks`) and turned into real BOQ lines by boqService.buildBoq on EVERY calculation,
// right after the engine's own lines and before the supplier-price rule and the manual supplier choices.
// So a "Recalculate BOQ" rebuilds them from what was entered (never dropped, never duplicated, never
// overwriting an engineering line), they are priced like any other line - a Price Book item's effective
// price with its supplier comparison and switching (boqSupplierSelection.js, keyed by component), or a
// unit cost typed by the Technical Engineer / MD - and the category addition, discount, summary, gross
// profit, exports and proposals then treat them exactly like engine lines. Adding, editing or removing
// one recalculates the revision through the normal path (revisionService.recomputeCurrentRevision), so
// the usual approval resets apply.

const MAX_MANUAL_LINES = 200;
// 5.2: the units a line can be typed in ('pcs' is the spelling already used by PV lines).
const BOQ_UNITS = ['pc', 'set', 'm', 'm²', 'm³', 'L', 'kg', 'kWp', 'day', 'person-day', 'person-night', 'trip', 'visit', 'lot', 'year', 'round trip', 'week', 'light-visit'];
const WHOLE_UNITS = ['pc', 'pcs', 'set'];
const VAT_BASES = ['excl', 'incl', 'not_stated'];
// What a manual line carries onto its BOQ line besides quantity and price.
const DETAIL_KEYS = ['section', 'customerDescription', 'internalNote', 'brandModel', 'zeroCostReason', 'showToCustomer', 'byClient', 'classification', 'templateCode', 'rateKey', 'vatBasis', 'typedUnitCost', 'supplierNameTyped', 'ownWork', 'quoteDate', 'quoteValidUntil', 'quoteFile', 'sortOrder'];
// Engine lines whose item is picked on the BOQ tab (no sizing rule - the engineer chooses the item and qty).
const PICKABLE_COMPONENTS = [DC_BREAKER_COMPONENT];
const round2 = n => Math.round(n * 100) / 100;

function describe(item) {
  return `${item.brand || ''} ${item.model || ''}${item.spec ? ` - ${item.spec}` : ''}`.trim().slice(0, 200);
}

/** A Price Book item's priced fields for a line of `qty` - or a flagged, unpriced line when it is gone / has no price. */
async function pricedFromItem(key, qty) {
  const live = await priceBook.findLiveItemByKey(key);
  if (!live) {
    return { total: null, unitPrice: null, materialItemKey: key, missingItem: true, flag: `Price Book item "${key}" no longer exists (removed, archived or rolled back) - choose another item.` };
  }
  const item = await priceBook.getItemByKey(live.key);
  if (!(typeof item.unitPrice === 'number' && item.unitPrice > 0)) {
    return { total: null, unitPrice: null, materialItemKey: item.key, flag: `Price Book item "${item.key}" has no valid price - add a supplier or reference price. A missing price is never taken as 0.` };
  }
  return {
    unitPrice: item.unitPrice,
    total: round2(qty * item.unitPrice),
    missingItem: false,
    flag: null,
    itemDescription: describe(item),
    itemCategory: item.category || null,
    itemUnit: item.unit || null,
    ...linePriceFields(item.priceInfo, item.key),
  };
}

/**
 * Applies the item picks to their placeholder lines and appends the manual lines (in the order added),
 * all priced. Called by boqService.buildBoq for every category.
 */
async function applyManualAndPickedLines(lines, { manualLines = [], itemPicks = [], rates = null } = {}) {
  const out = [...lines];
  for (const pick of itemPicks || []) {
    if (!PICKABLE_COMPONENTS.includes(pick.component)) continue;
    const i = out.findIndex(l => l.component === pick.component);
    if (i < 0) continue;
    // eslint-disable-next-line no-await-in-loop
    const p = await pricedFromItem(pick.materialItemKey, pick.qty);
    const { itemDescription, itemCategory, itemUnit, ...priced } = p;
    out[i] = {
      ...out[i],
      ...priced,
      qty: pick.qty,
      unit: itemUnit || out[i].unit,
      description: itemDescription || out[i].description,
      itemPicked: true,
      source: 'auto',
      autoQty: null,
      autoUnitPrice: null,
    };
  }
  const taken = new Set(out.map(l => l.component.toLowerCase()));
  let n = 0;
  for (const m of manualLines || []) {
    n += 1;
    // A name an engine line now also uses (e.g. a later engine version) keeps both, never merges them.
    let component = m.component;
    if (taken.has(component.toLowerCase())) component = `${component} (manual)`.slice(0, 120);
    taken.add(component.toLowerCase());
    const base = {
      lineNo: `M${n}`,
      component,
      description: m.description || m.customerDescription || '',
      unit: m.unit,
      qty: m.qty,
      costGroup: m.costGroup || 'Manual',
      source: 'manual',
      manualLineId: String(m._id),
      autoQty: null,
      autoUnitPrice: null,
      notes: m.addedByName ? `Added on the BOQ tab by ${m.addedByName}` : 'Added on the BOQ tab',
    };
    for (const k of DETAIL_KEYS) if (m[k] !== undefined && m[k] !== null && m[k] !== '') base[k] = m[k];
    if (m.scopeKey && m.scopeKey !== 'main') base.scopeKey = m.scopeKey;
    if (m.byClient) {
      out.push({ ...base, unitPrice: 0, total: 0, materialItemKey: m.materialItemKey || null });
    } else if (m.materialItemKey) {
      // eslint-disable-next-line no-await-in-loop
      const { itemDescription, itemCategory, itemUnit, ...priced } = await pricedFromItem(m.materialItemKey, m.qty);
      out.push({ ...base, ...priced, description: base.description || itemDescription || '', costGroup: m.costGroup || itemCategory || 'Manual' });
    } else {
      let unitPrice = typeof m.unitPrice === 'number' ? m.unitPrice : null;
      const rate = unitPrice === null && m.rateKey && rates ? rates(m.rateKey) : null;
      if (rate && rate.unitPrice !== null) {
        unitPrice = rate.unitPrice;
        if (rate.expired) base.priceFlags = ['RECHECK PRICE'];
      }
      out.push({ ...base, unitPrice, total: unitPrice != null ? round2(m.qty * unitPrice) : null, materialItemKey: null, flag: unitPrice == null ? 'Enter a unit cost or choose a Price Book item.' : null });
    }
  }
  return out;
}

// ------------------------------------------------------------------ validation (used by the revision service)

function text(v, label, max, { required = false } = {}) {
  const s = typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
  if (required && !s) throw new ApiError(`${label} is required.`, 400);
  if (s.length > max) throw new ApiError(`${label} must be at most ${max} characters.`, 400);
  return s;
}

function quantity(v) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (!(typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= 1e9)) throw new ApiError('Quantity must be a number above 0.', 400);
  return n;
}

function cost(v) {
  if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return null;
  const n = Number(v);
  if (!(Number.isFinite(n) && n >= 0 && n <= 1e12)) throw new ApiError('The unit cost must be a number of 0 or more.', 400);
  return n;
}

function date(v, label) {
  if (v === null || v === undefined || v === '') return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new ApiError(`${label} is not a date.`, 400);
  return d;
}

const flag = v => v === true || v === 'true';

/**
 * Validates one manual line (create, or an edit merged onto the stored one) by table 5.2. Returns the
 * clean fields. `strict` = basic mode and the new categories (units list, section, reasons); an
 * engineered PV line keeps the rules it always had. `canTypeCost` = the Technical Engineer / MD.
 * `resolve` = { supplier(id), quoteFile(value) } lookups of the caller.
 */
async function validateManualLine(input, { existing = null, revisionLines = [], manualLines = [], canTypeCost = false, category = null, strict = false, vatPct = 0, resolve = {} } = {}) {
  const body = input || {};
  const has = k => Object.prototype.hasOwnProperty.call(body, k);
  const merged = { ...(existing || {}), ...body };
  const out = {
    component: text(merged.component || String(merged.customerDescription || '').slice(0, 120), 'Item name', 120, { required: true }),
    description: text(merged.description, 'Description', 300),
    costGroup: text(merged.costGroup, 'Category', 60) || null,
    unit: text(merged.unit, 'Unit of measurement', 20, { required: true }),
    qty: quantity(merged.qty),
    materialItemKey: merged.materialItemKey ? String(merged.materialItemKey).trim() : null,
    unitPrice: null,
  };
  const lower = out.component.toLowerCase();
  const own = existing ? String(existing._id) : null;
  const clash = revisionLines.some(l => l.component.toLowerCase() === lower && (!own || l.manualLineId !== own)) || manualLines.some(m => String(m._id) !== own && m.component.toLowerCase() === lower);
  if (clash) throw new ApiError(`A BOQ line named "${out.component}" already exists - give the new line its own name.`, 400);

  const scopeKey = merged.scopeKey && merged.scopeKey !== 'main' ? String(merged.scopeKey) : null;
  if (scopeKey && !['lighting', 'water_heating'].includes(scopeKey)) throw new ApiError('Scope must be main, lighting or water_heating.', 400);
  out.scopeKey = scopeKey || undefined;

  for (const [k, label, max] of [['customerDescription', 'Customer description', 300], ['internalNote', 'Internal note', 1000], ['brandModel', 'Brand and model', 160], ['zeroCostReason', 'Reason for a cost of 0', 300], ['templateCode', 'Template code', 20], ['rateKey', 'Rate', 60]]) {
    const v = text(merged[k], label, max);
    out[k] = v || undefined;
  }
  if (merged.showToCustomer !== undefined && merged.showToCustomer !== null) out.showToCustomer = flag(merged.showToCustomer);
  out.byClient = flag(merged.byClient) || undefined;
  const classification = merged.classification || 'included';
  if (!CLASSIFICATIONS.includes(classification)) throw new ApiError('Classification must be included, optional or excluded.', 400);
  if (out.byClient && classification !== 'included') throw new ApiError('A line left to the client cannot also be optional or excluded.', 400);
  out.classification = classification === 'included' ? undefined : classification;

  const sections = category ? categoryRegistry.sectionsFor(category) : [];
  const section = text(merged.section, 'Section', 30);
  if (section && !sections.some(s => s.key === section)) throw new ApiError(`Section must be one of: ${sections.map(s => s.key).join(', ')}.`, 400);
  out.section = section || (strict ? 'other' : undefined);
  if (out.section && (!out.costGroup || has('section'))) out.costGroup = sections.find(s => s.key === out.section)?.en || out.costGroup;

  if (out.materialItemKey) {
    const item = await priceBook.findLiveItemByKey(out.materialItemKey);
    if (!item) throw new ApiError(`Price Book item "${out.materialItemKey}" does not exist (or was archived) - choose another one.`, 400);
    out.materialItemKey = item.key;
    if (!out.unit && item.unit) out.unit = item.unit;
  }

  if (strict) {
    if (!out.materialItemKey && !BOQ_UNITS.includes(out.unit) && out.unit !== 'pcs') throw new ApiError(`Unit must be one of: ${BOQ_UNITS.join(', ')}.`, 400);
    if (WHOLE_UNITS.includes(out.unit) && !Number.isInteger(out.qty)) throw new ApiError(`Quantity in ${out.unit} must be a whole number.`, 400);
    if (Math.abs(Math.round(out.qty * 100) - out.qty * 100) > 1e-6) throw new ApiError('Quantity takes at most two decimals.', 400);
  }

  if (!out.materialItemKey) {
    const vatBasis = merged.vatBasis || 'not_stated';
    if (!VAT_BASES.includes(vatBasis)) throw new ApiError('VAT basis must be excl, incl or not_stated.', 400);
    const COST_KEYS = ['typedUnitCost', 'unitCost', 'unitPrice'];
    const given = COST_KEYS.find(has);
    // A PV line keeps the old rule: an item or a cost field (which may be blank).
    if (!strict && !existing && !given && !out.byClient) throw new ApiError('Choose a Price Book item, or enter the unit cost.', 400);
    const before = existing && !existing.materialItemKey ? existing.typedUnitCost ?? existing.unitPrice ?? null : null;
    const typed = given ? cost(body[given]) : before;
    // A typed unit cost is the Technical Engineer's / MD's (Part A3) - also when only the cost changes.
    const beforeBasis = existing?.vatBasis || 'not_stated';
    if (!canTypeCost && (typed !== before || (typed !== null && vatBasis !== beforeBasis))) {
      throw new ApiError('A typed unit cost is set by the Technical Engineer or the MD - choose a Price Book item instead.', 403);
    }
    if (typed !== null) {
      out.vatBasis = vatBasis;
      out.typedUnitCost = typed;
      // COGS is always ex-VAT; a cost typed with VAT is divided by 1 + VAT and the typed figure kept.
      out.unitPrice = vatBasis === 'incl' ? Math.round((typed / (1 + vatPct)) * 1e6) / 1e6 : typed;
      if (strict && typed === 0 && !out.zeroCostReason && !out.byClient) throw new ApiError('A cost of 0 needs a reason.', 400);
    } else {
      out.typedUnitCost = undefined;
      out.vatBasis = undefined;
    }
  } else {
    out.typedUnitCost = undefined;
    out.vatBasis = undefined;
  }

  out.ownWork = flag(merged.ownWork) || undefined;
  let supplierName = text(merged.supplierNameTyped, 'Supplier', 160);
  if (has('supplierId') && body.supplierId) supplierName = await resolve.supplier(body.supplierId);
  out.supplierNameTyped = out.ownWork ? undefined : supplierName || undefined;
  out.quoteDate = date(merged.quoteDate, 'Quote date') || undefined;
  out.quoteValidUntil = date(merged.quoteValidUntil, 'Quote valid until') || undefined;
  if (out.quoteDate && out.quoteValidUntil && out.quoteValidUntil < out.quoteDate) throw new ApiError('"Valid until" is before the quote date.', 400);
  out.quoteFile = !merged.quoteFile ? undefined : has('quoteFile') ? await resolve.quoteFile(merged.quoteFile) : merged.quoteFile;
  return out;
}

module.exports = { applyManualAndPickedLines, validateManualLine, pricedFromItem, quantity, PICKABLE_COMPONENTS, MAX_MANUAL_LINES, BOQ_UNITS };
