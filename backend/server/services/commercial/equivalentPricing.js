'use strict';

const mongoose = require('mongoose');
const priceBook = require('./priceBookLookup');
const { linePriceFields, normalizeUnit } = require('./supplierPricing');
const { EQUIVALENT_CATEGORIES, COMPONENT_CATEGORY, ratingLabel } = require('../../utils/commercial/itemRating');

// Price Book A4, "Lowest valid price on AUTO BOQ lines" (decision D-5):
//   1. find every Price Book item that meets the line's requirement (category + rating, e.g. AC
//      breaker 200 A) - the requirement is the item the engine chose (or, for an MC4 line priced by
//      a configured rate, its category);
//   2. keep prices from Approved or Conditional suppliers that are still valid (supplierPricing.js);
//   3. use the lowest - the line shows its supplier and valid-to date;
//   4. none valid: keep the reference price and mark the line RECHECK PRICE.
// Simple items only (utils/commercial/itemRating.js#EQUIVALENT_CATEGORIES); modules, inverters,
// batteries and cables keep the engine's own pick. A manual supplier choice on the line wins (it is
// re-applied afterwards by boqSupplierSelection.js). An OVERRIDE line keeps its price; it is flagged
// (`cheaperQuote`) when a valid quote below it exists.

const round2 = n => Math.round(n * 100) / 100;

// The BOQ components that are simple rated items (the On-Grid breaker, lugs and MC4 lines) - only
// these are looked up, so other lines cost no Price Book read.
const EQUIVALENT_COMPONENTS = ['AC Circuit Breaker', 'AC Cable Lugs', 'MC4 Connectors'];

async function requirementFor(line) {
  if (!EQUIVALENT_COMPONENTS.includes(line.component)) return null;
  if (line.materialItemKey) {
    const item = await priceBook.findLiveItemByKey(line.materialItemKey);
    return item && EQUIVALENT_CATEGORIES.includes(item.category) ? item : null;
  }
  const category = COMPONENT_CATEGORY[line.component];
  return category ? { key: null, category, attrs: {}, unit: line.unit } : null;
}

/** The lowest valid supplier-priced item among `candidates` in the line's unit, or null. */
function lowestValid(candidates, unit) {
  const u = normalizeUnit(unit);
  return candidates
    // VALID only: an Approved / Conditional supplier's quote that has not expired (an expired best offer
    // is still reported by the comparison, flagged - it never wins here).
    .filter(c => c.priceInfo && c.priceInfo.source === 'supplier' && c.priceInfo.comparison && c.priceInfo.comparison.best && c.priceInfo.comparison.best.valid && c.unitPrice > 0 && (!u || !c.unit || normalizeUnit(c.unit) === u))
    .sort((a, b) => a.unitPrice - b.unitPrice)[0] || null;
}

/**
 * @param {Array} lines - BOQ lines as built by the engines (after manual overrides)
 * @param {Map} [supplierSelections] - component -> manual supplier selection
 */
async function priceAcrossEquivalents(lines, supplierSelections = new Map()) {
  // No database (a pure engine call): there is no Price Book to compare - the lines are kept.
  if (mongoose.connection.readyState !== 1) return lines;
  const out = [];
  for (const line of lines) {
    const manualSupplier = supplierSelections && typeof supplierSelections.has === 'function' && supplierSelections.has(line.component);
    // eslint-disable-next-line no-await-in-loop
    const required = manualSupplier ? null : await requirementFor(line);
    if (!required) {
      out.push(line);
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const candidates = await priceBook.getEquivalentItems(required.key ? required : { ...required, key: '__none__' });
    const unit = required.unit || line.unit;
    const best = lowestValid(candidates, unit);
    const label = ratingLabel(required);

    if (line.source === 'override') {
      const cheaper = best && line.unitPrice != null && best.unitPrice < line.unitPrice - 0.005
        ? { unitPrice: best.unitPrice, supplierCode: best.priceInfo.supplierCode, supplierName: best.priceInfo.supplierName || null, materialItemKey: best.key, validUntil: best.priceInfo.validUntil || null }
        : null;
      out.push({ ...line, cheaperQuote: cheaper });
      continue;
    }

    if (best) {
      const qty = line.qty;
      const note = `Lowest valid supplier price among ${candidates.length} Price Book item(s) meeting ${label}.`;
      out.push({
        ...line,
        unitPrice: best.unitPrice,
        total: typeof qty === 'number' ? round2(qty * best.unitPrice) : line.total,
        ...linePriceFields(best.priceInfo, best.key),
        description: `${best.brand} ${best.model}${best.spec ? ` - ${best.spec}` : ''}`.slice(0, 200),
        priceNote: [best.priceInfo.note, note].filter(Boolean).join(' '),
        cheaperQuote: null,
      });
      continue;
    }
    if (line.materialItemKey) {
      // No valid supplier quote for this requirement: the engine item's REFERENCE price, marked.
      const ref = required.unitPrice > 0 ? required.unitPrice : line.unitPrice;
      out.push({
        ...line,
        unitPrice: ref,
        total: typeof line.qty === 'number' && ref != null ? round2(line.qty * ref) : line.total,
        priceSource: 'reference', supplierCode: null, supplierName: null, supplierStatus: null, foreignPrice: null, priceCurrency: required.currency || 'EGP', fxRate: null,
        priceFlags: [...new Set([...(line.priceFlags || []), 'RECHECK PRICE'])],
        priceNote: `No valid supplier quote for ${label} - the reference price is used.`,
        cheaperQuote: null,
      });
      continue;
    }
    out.push(line);
  }
  return out;
}

module.exports = { priceAcrossEquivalents, lowestValid, requirementFor };
