'use strict';

const ApiError = require('../../utils/apiError');
const priceBook = require('./priceBookLookup');
const { linePriceFields } = require('./supplierPricing');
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

const MAX_MANUAL_LINES = 50;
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
async function applyManualAndPickedLines(lines, { manualLines = [], itemPicks = [] } = {}) {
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
      description: m.description || '',
      unit: m.unit,
      qty: m.qty,
      costGroup: m.costGroup || 'Manual',
      source: 'manual',
      manualLineId: String(m._id),
      autoQty: null,
      autoUnitPrice: null,
      notes: m.addedByName ? `Added on the BOQ tab by ${m.addedByName}` : 'Added on the BOQ tab',
    };
    if (m.materialItemKey) {
      // eslint-disable-next-line no-await-in-loop
      const { itemDescription, itemCategory, itemUnit, ...priced } = await pricedFromItem(m.materialItemKey, m.qty);
      out.push({ ...base, ...priced, description: m.description || itemDescription || '', costGroup: m.costGroup || itemCategory || 'Manual' });
    } else {
      const unitPrice = typeof m.unitPrice === 'number' ? m.unitPrice : null;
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

/**
 * Validates one manual line (create, or an edit merged onto the stored one). `canTypeCost` = the
 * Technical Engineer / MD (a typed unit cost). Returns the clean fields.
 */
async function validateManualLine(input, { existing = null, revisionLines = [], manualLines = [], canTypeCost = false } = {}) {
  const has = k => Object.prototype.hasOwnProperty.call(input || {}, k);
  const merged = { ...(existing || {}), ...(input || {}) };
  const out = {
    component: text(merged.component, 'Item name', 120, { required: true }),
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
  if (out.materialItemKey) {
    const item = await priceBook.findLiveItemByKey(out.materialItemKey);
    if (!item) throw new ApiError(`Price Book item "${out.materialItemKey}" does not exist (or was archived) - choose another one.`, 400);
    out.materialItemKey = item.key;
    if (!out.unit && item.unit) out.unit = item.unit;
  } else {
    const typed = merged.unitPrice;
    const n = typeof typed === 'string' && typed.trim() !== '' ? Number(typed) : typed;
    if (!(typeof n === 'number' && Number.isFinite(n) && n >= 0)) throw new ApiError('Choose a Price Book item, or enter the unit cost.', 400);
    // A typed unit cost is the Technical Engineer's / MD's (Part A3) - also when only the cost changes.
    const costChanged = !existing || existing.materialItemKey || has('unitPrice') && Number(existing.unitPrice) !== n;
    if (costChanged && !canTypeCost) throw new ApiError('A typed unit cost is set by the Technical Engineer or the MD - choose a Price Book item instead.', 403);
    out.unitPrice = n;
  }
  return out;
}

module.exports = { applyManualAndPickedLines, validateManualLine, quantity, PICKABLE_COMPONENTS, MAX_MANUAL_LINES };
