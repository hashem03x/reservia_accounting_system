'use strict';

const { offerPriceInfo, linePriceFields } = require('./supplierPricing');
const { isSupplied, isFullyPriced, unpricedLines } = require('../../utils/commercial/boqLineRules');

// Reservia Deal Engine - supplier selection on BOQ lines (pure; no database access).
//
// A Price Book BOQ line carries `supplierComparison` (supplierPricing.js#lineComparison): every
// supplier offer for its item, ranked, and the Best Price the engine priced it with. This module adds
// the SELECTION on top, once, for every category (boqService.js#buildBoq):
//
//   best              - no manual choice: the line is priced at the Best Price (auto)
//   review            - as best, but the best offer is only usable with a review flag (expired quote,
//                       no current exchange rate, unit differs) because no valid offer exists
//   manual            - an authorized user chose this supplier's offer; the line is priced at it
//   selection-invalid - a manual choice whose offer is no longer valid (supplier suspended, quote
//                       expired or withdrawn...): the line is priced at the Best Price meanwhile, and
//                       Stage 2 approval and proposal release are blocked until someone chooses a valid
//                       offer or resets to Best Price - never a silent switch to another supplier
//   reference         - no eligible supplier offer: priced at the item's Reference price ("No supplier
//                       price available")
//
// A manual choice belongs to one material identity: it is carried by component AND Price Book key,
// so when engineering changes the item (another cable size, another inverter) the choice does not
// follow it - that line is a new item and starts on Best Price, with a notice saying so.

const round2 = n => Math.round(n * 100) / 100;
const PRICE_TOLERANCE = 0.01;

/** The manual selections stored on a revision's lines, by component. */
function selectionsFromLines(lines) {
  const out = new Map();
  for (const l of lines || []) {
    const sel = l && l.supplierComparison && l.supplierComparison.selection;
    if (sel && sel.mode === 'manual' && sel.supplier) out.set(l.component, { ...sel, supplier: String(sel.supplier) });
  }
  return out;
}

/** The line's own auto price (before a typed unit-price override). */
const autoPriceOf = line => (line.source === 'override' && line.autoUnitPrice != null ? line.autoUnitPrice : line.unitPrice);

/**
 * Applies the manual selections to freshly built (and override-applied) lines.
 * @param {object[]} lines
 * @param {Map<string, object>} selections - component -> { supplier, supplierCode, materialItemKey, ... }
 */
function applySupplierSelections(lines, selections = new Map()) {
  return (lines || []).map(line => {
    const cmp = line.supplierComparison;
    if (!cmp) return line;
    const best = cmp.best || null;
    // The line must be priced per the item's own unit price for an offer to replace it (a line priced on
    // another basis - e.g. per kWp - cannot take a per-piece supplier price).
    const selectable = !!best && cmp.validCount > 0 && Math.abs(Number(autoPriceOf(line)) - best.unitPrice) <= PRICE_TOLERANCE;
    const base = {
      ...cmp,
      selectable,
      notSelectableReason: !best ? 'No eligible supplier offer for this item.' : cmp.validCount === 0 ? 'No valid supplier offer to choose from (every offer needs review).' : selectable ? null : "This line is not priced at the item's unit price, so a supplier offer cannot replace it.",
      status: !best ? 'reference' : best.valid ? 'best' : 'review',
      selected: best,
      selection: null,
      priceDifference: 0,
      notice: null,
    };
    const sel = selections.get(line.component);
    if (!sel) return { ...line, supplierComparison: base };
    if (sel.materialItemKey && line.materialItemKey && sel.materialItemKey !== line.materialItemKey) {
      return { ...line, supplierComparison: { ...base, notice: `The manual supplier choice (${sel.supplierCode || sel.supplier}) was for "${sel.materialItemKey}"; this line is now "${line.materialItemKey}", so it is on Best Price.` } };
    }
    const offer = (cmp.offers || []).find(o => String(o.supplier) === String(sel.supplier)) || null;
    const invalidReason = !offer
      ? `${sel.supplierCode || 'The selected supplier'} no longer has an offer for this item.`
      : !offer.valid
        ? `${offer.supplierCode}'s offer is no longer valid: ${offer.issues.join('; ')}.`
        : !selectable
          ? base.notSelectableReason
          : null;
    if (invalidReason) {
      return { ...line, supplierComparison: { ...base, status: 'selection-invalid', selection: { ...sel, invalidReason } } };
    }
    const info = offerPriceInfo(offer);
    const priceOverridden = line.source === 'override' && line.autoUnitPrice != null && line.unitPrice !== line.autoUnitPrice;
    const unitPrice = priceOverridden ? line.unitPrice : offer.unitPrice;
    const qty = line.qty;
    const priced = {
      ...line,
      ...linePriceFields(info, line.materialItemKey),
      unitPrice,
      total: qty != null && unitPrice != null ? qty * unitPrice : null,
      ...(line.source === 'override' ? { autoUnitPrice: offer.unitPrice } : {}),
    };
    return {
      ...priced,
      supplierComparison: {
        ...base,
        status: 'manual',
        selected: offer,
        selection: { ...sel, invalidReason: null },
        priceDifference: best ? round2(offer.unitPrice - best.unitPrice) : 0,
      },
    };
  });
}

/**
 * The BOQ costing summary (pricing roles only): Best-Price total vs the selected-supplier total, over
 * the lines that have supplier offers; counts of overrides, missing prices and review items.
 */
function supplierSummary(lines) {
  const all = lines || [];
  let bestTotal = 0;
  let selectedTotal = 0;
  let highestTotal = 0;
  let overrideExtra = 0;
  const counts = { manual: 0, missingSupplierPrice: 0, unpriced: 0, review: 0, invalidSelection: 0, ties: 0, compared: 0, multiOffer: 0 };
  let materialQty = 0;
  for (const l of all) {
    if (l.materialItemKey && typeof l.qty === 'number') materialQty += l.qty;
    const c = l.supplierComparison;
    if (!c) continue;
    if (c.status === 'reference') {
      counts.missingSupplierPrice += 1;
      continue;
    }
    counts.compared += 1;
    if (c.status === 'manual') counts.manual += 1;
    if (c.status === 'review') counts.review += 1;
    if (c.status === 'selection-invalid') counts.invalidSelection += 1;
    if ((c.tie || []).length) counts.ties += 1;
    const valid = (c.offers || []).filter(o => o.valid);
    if (valid.length > 1) counts.multiOffer += 1;
    const qty = typeof l.qty === 'number' ? l.qty : 0;
    if (!c.best) continue;
    bestTotal += qty * c.best.unitPrice;
    selectedTotal += l.total || 0;
    highestTotal += qty * Math.max(c.best.unitPrice, ...valid.map(o => o.unitPrice));
    if (c.status === 'manual') overrideExtra += qty * (c.selected.unitPrice - c.best.unitPrice);
  }
  // F-03: blank cost, or 0 without a reason. A quantity-0 or "by client" line is never "unpriced".
  counts.unpriced = unpricedLines(all).length;
  return {
    items: all.length,
    materialLines: all.filter(l => l.materialItemKey).length,
    materialQty: round2(materialQty),
    bestPriceTotal: round2(bestTotal),
    selectedTotal: round2(selectedTotal),
    // What choosing the Best Price saves against the highest valid quote on the same lines.
    bestPriceSavings: round2(highestTotal - bestTotal),
    // What the manual supplier choices add over the Best Price (negative: they save).
    manualOverrideCost: round2(overrideExtra),
    manualCount: counts.manual,
    missingSupplierPriceCount: counts.missingSupplierPrice,
    unpricedCount: counts.unpriced,
    reviewCount: counts.review + counts.invalidSelection,
    invalidSelectionCount: counts.invalidSelection,
    tieCount: counts.ties,
    comparedCount: counts.compared,
    multiOfferCount: counts.multiOffer,
    fullyPriced: isFullyPriced(all),
  };
}

/** C20-style blockers from supplier selection: invalid manual choices (one reason per line). */
function selectionBlockers(lines) {
  return (lines || [])
    .filter(l => isSupplied(l) && l.supplierComparison && l.supplierComparison.status === 'selection-invalid')
    .map(l => `${l.component} (${l.description}): the manually selected supplier is no longer valid - ${l.supplierComparison.selection?.invalidReason || 'choose another supplier or reset to Best Price'}`);
}

module.exports = { selectionsFromLines, applySupplierSelections, supplierSummary, selectionBlockers, PRICE_TOLERANCE };
