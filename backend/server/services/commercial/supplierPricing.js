'use strict';

// Deal Engine C19, C20, C23 / Spec Part 2 sections 4.2 and 5.2 - which price a Price Book item
// contributes to a BOQ, and whether a priced BOQ may be released. Pure: the caller passes the item and
// the suppliers' current statuses.
//
//   1. The lowest price from an APPROVED supplier.
//   2. Else the lowest price from a CONDITIONAL supplier - flagged on the BOQ line.
//   3. Else the item's own Reference price (from the masters, no supplier).
//   Suspended and Removed suppliers never price.
//   RECHECK PRICE: a price past its validity date, or older than 30 days when it has none.

const { isSupplied, isOutdated } = require('../../utils/commercial/boqLineRules');

const STALE_DAYS = 30;
const COMPARISON_VERSION = 'SUPPLIER-COMPARISON-2026-11-29';
const DAY = 86400000;

function staleness({ checkedAt, validUntil }, now) {
  if (validUntil && new Date(validUntil).getTime() < now.getTime()) return { stale: true, reason: `past its validity date (${new Date(validUntil).toISOString().slice(0, 10)})` };
  if (!validUntil && checkedAt && now.getTime() - new Date(checkedAt).getTime() > STALE_DAYS * DAY) return { stale: true, reason: `checked more than ${STALE_DAYS} days ago (${new Date(checkedAt).toISOString().slice(0, 10)})` };
  if (!validUntil && !checkedAt) return { stale: true, reason: 'no check date recorded' };
  return { stale: false, reason: null };
}

/**
 * A supplier price in EGP. A foreign-currency quote is converted with the CURRENT Pricing
 * Configuration rate (Deal Engine C23: "Recalculate Pricing" must use the configured exchange rate,
 * not the one that applied on the upload day). When that rate has since been cleared, the EGP value
 * converted at upload is kept and the line says so - never a silent zero or a guessed rate.
 */
function supplierPriceEgp(sp, fxRates) {
  const currency = sp.currency || 'EGP';
  if (currency === 'EGP' || sp.foreignPrice == null) return { egp: sp.unitPrice, fxRate: currency === 'EGP' ? null : sp.fxRate ?? null, note: null };
  const rate = fxRates && fxRates[currency] > 0 ? fxRates[currency] : null;
  if (rate) return { egp: Math.round(sp.foreignPrice * rate * 100) / 100, fxRate: rate, note: null };
  return { egp: sp.unitPrice, fxRate: sp.fxRate ?? null, note: `No ${currency} rate is configured now - converted at the upload-day rate ${sp.fxRate ?? '?'}.` };
}

// ------------------------------------------------------------------ supplier offer comparison
//
// Every supplier price stored on ONE Price Book item (its `supplierPrices`) is an offer for that one
// product - the item's key is the product identity (brand | model | spec), so a 3x185 cable is never
// compared with a 3x240 one and a 725 W module never with a 670 W one: they are different items.
//
//   eligible - the supplier may price a BOQ (Approved or Conditional; Candidate/Suspended/Removed never)
//   valid    - eligible, and the quote is usable as it stands: not past its validity date, its foreign
//              currency converts at a CURRENT Pricing Configuration rate, and its unit is the item's
//   Best Price (auto-selected), deterministic:
//     1. the lowest VALID Approved offer, 2. else the lowest VALID Conditional offer (flagged),
//     3. else (only invalid-but-eligible offers exist) the lowest such offer, Approved first - used as
//        before, flagged for review, 4. else the item's Reference price.
//   Equal prices: the lower supplier code wins (then the supplier id); the tie is reported.
//   Manual selection (boqSupplierSelection.js) may choose any VALID offer.

const UNIT_ALIASES = { pc: 'pcs', piece: 'pcs', pieces: 'pcs', pcs: 'pcs', unit: 'pcs', units: 'pcs', nos: 'pcs', no: 'pcs', ea: 'pcs', each: 'pcs', m: 'm', meter: 'm', meters: 'm', metre: 'm', metres: 'm', mtr: 'm', lm: 'm', set: 'set', sets: 'set', pair: 'pair', pairs: 'pair', roll: 'roll', rolls: 'roll', lot: 'lot', kwp: 'kwp' };
/** A unit of measure in one spelling ("Meter" / "metres" / "m" -> "m"), or null when blank. */
function normalizeUnit(u) {
  const s = String(u ?? '').trim().toLowerCase().replace(/\.$/, '');
  if (!s) return null;
  return UNIT_ALIASES[s] || s;
}

const dateText = d => new Date(d).toISOString().slice(0, 10);

/** One supplier offer, scored. Pure. */
function scoreOffer(sp, sup, item, now, fxRates) {
  const status = sup?.status || null;
  const conv = supplierPriceEgp(sp, fxRates);
  const currency = sp.currency || 'EGP';
  const eligible = status === 'Approved' || status === 'Conditional';
  const issues = [];
  if (!eligible) issues.push(`supplier is ${status || 'not on the supplier list'} - only Approved or Conditional suppliers price the BOQ`);
  if (sp.validUntil && new Date(sp.validUntil).getTime() < now.getTime()) issues.push(`quote expired on ${dateText(sp.validUntil)}`);
  if (conv.note) issues.push(`no current ${currency} exchange rate in the Pricing Configuration - not comparable until one is set`);
  const offerUnit = normalizeUnit(sp.unit);
  const itemUnit = normalizeUnit(item.unit);
  if (offerUnit && itemUnit && offerUnit !== itemUnit) issues.push(`quoted per "${sp.unit}" but the item is priced per "${item.unit}" - not comparable`);
  // Number.isFinite rejects Infinity/-Infinity too, not just NaN/0/negative - `conv.egp > 0` alone
  // let an Infinity price (a corrupted import/manual entry) through as "usable" with no issue at
  // all, since `Infinity > 0` is true in JS.
  if (!(typeof conv.egp === 'number' && Number.isFinite(conv.egp) && conv.egp > 0)) issues.push('no usable price');
  const st = staleness({ checkedAt: sp.checkedAt, validUntil: sp.validUntil }, now);
  return {
    supplier: String(sp.supplier),
    supplierCode: sp.supplierCode || null,
    supplierName: sup?.legalName || null,
    supplierStatus: status,
    unitPrice: conv.egp,
    currency,
    foreignPrice: currency !== 'EGP' ? sp.foreignPrice ?? null : null,
    fxRate: conv.fxRate,
    fxNote: conv.note,
    unit: sp.unit || null,
    availability: sp.availability || null,
    leadTimeDays: sp.leadTimeDays ?? null,
    minQuantity: sp.minQuantity ?? null,
    checkedAt: sp.checkedAt || null,
    validUntil: sp.validUntil || null,
    stale: st.stale,
    staleReason: st.reason,
    eligible,
    valid: eligible && issues.length === 0,
    issues,
  };
}

const hasUsablePrice = o => typeof o.unitPrice === 'number' && Number.isFinite(o.unitPrice) && o.unitPrice > 0;

/**
 * Ranking tier of a scored offer (lower is better), or null when it may never price - either
 * because the supplier itself may not price (Candidate/Suspended/Removed) or because there is no
 * real number behind the quote (NaN/Infinity/zero/negative: a corrupted import or manual entry).
 * The second check matters on its own: "stale" or "wrong currency" are legitimate numbers a human
 * can knowingly use anyway (tier 2, flagged for review, below); a non-finite/non-positive price is
 * never one of those - without this check it could still become `best` by being the only eligible
 * offer at all, putting NaN/Infinity straight onto a BOQ line exactly like the reported bug.
 */
function offerTier(o) {
  if (!o.eligible || !hasUsablePrice(o)) return null;
  return (o.valid ? 0 : 2) + (o.supplierStatus === 'Approved' ? 0 : 1);
}
const byRank = (a, b) => offerTier(a) - offerTier(b) || a.unitPrice - b.unitPrice || String(a.supplierCode || '').localeCompare(String(b.supplierCode || '')) || a.supplier.localeCompare(b.supplier);

/**
 * All supplier offers for one Price Book item, compared.
 * @returns {{ offers: object[], best: object|null, tie: string[], validCount: number }}
 *   offers - every offer: the ranked ones first (best first), then the ones that may not price
 *   best   - the auto-selected offer (null: no eligible offer - the Reference price applies)
 *   tie    - supplier codes of the other offers in the best one's tier at the same price
 */
function compareOffers(item, suppliersById, now = new Date(), fxRates = null) {
  const scored = (item.supplierPrices || []).map(sp => scoreOffer(sp, suppliersById.get(String(sp.supplier)) || null, item, now, fxRates));
  const ranked = scored.filter(o => offerTier(o) !== null).sort(byRank);
  const others = scored.filter(o => offerTier(o) === null).sort((a, b) => a.unitPrice - b.unitPrice);
  const best = ranked[0] || null;
  const tie = best ? ranked.slice(1).filter(o => offerTier(o) === offerTier(best) && Math.abs(o.unitPrice - best.unitPrice) < 0.005).map(o => o.supplierCode) : [];
  return { offers: [...ranked, ...others], best, tie, validCount: ranked.filter(o => o.valid).length };
}

/** The price info (effectivePrice's shape) of one scored offer. */
function offerPriceInfo(o, extraNotes = []) {
  const flags = [];
  if (o.supplierStatus === 'Conditional') flags.push('CONDITIONAL SUPPLIER');
  if (o.stale) flags.push('RECHECK PRICE');
  // Why a review-only offer is not valid (an expired quote is already said by RECHECK PRICE, a missing
  // exchange rate by fxNote).
  const reviewIssues = o.valid ? [] : o.issues.filter(t => !/^quote expired|exchange rate/.test(t));
  return {
    unitPrice: o.unitPrice,
    source: 'supplier',
    supplierId: o.supplier,
    supplierCode: o.supplierCode,
    supplierName: o.supplierName,
    supplierStatus: o.supplierStatus,
    flags,
    foreignPrice: o.foreignPrice,
    currency: o.currency,
    fxRate: o.fxRate,
    checkedAt: o.checkedAt,
    validUntil: o.validUntil,
    stale: o.stale,
    staleReason: o.staleReason,
    note: [o.fxNote, ...reviewIssues.map(t => `${o.supplierCode}: ${t}`), ...extraNotes].filter(Boolean).join('; ') || null,
  };
}

/**
 * @param {object} item - a CommercialMaterialItem (lean)
 * @param {Map<string,{status:string,code:string,legalName?:string}>} suppliersById
 * @param {Date} [now]
 * @param {{USD?:number,EUR?:number,CNY?:number}} [fxRates] - EGP per unit, from the active Pricing Configuration
 * @returns {{ unitPrice:number, source:'supplier'|'reference', supplierCode:string|null, supplierName:string|null, supplierStatus:string|null,
 *   flags:string[], foreignPrice:number|null, currency:string, fxRate:number|null, checkedAt:Date|null, validUntil:Date|null, stale:boolean, staleReason:string|null, note:string|null,
 *   comparison: ReturnType<typeof compareOffers> }}
 */
function effectivePrice(item, suppliersById, now = new Date(), fxRates = null) {
  const comparison = compareOffers(item, suppliersById, now, fxRates);
  // Prices from a supplier that may not price (Candidate, Suspended, Removed), or that carry no
  // real number at all (NaN/Infinity/zero/negative), are kept on the item but never used - said on
  // the line, so "I uploaded a price and nothing changed" has a visible answer either way.
  const notUsed = comparison.offers
    .filter(o => !o.eligible || !hasUsablePrice(o))
    .map(o => !o.eligible
      ? `${o.supplierCode}${o.supplierName ? ` (${o.supplierName})` : ''} quoted ${o.unitPrice} EGP but is ${o.supplierStatus || 'not on the supplier list'} - only Approved or Conditional suppliers price the BOQ`
      : `${o.supplierCode}${o.supplierName ? ` (${o.supplierName})` : ''} has no usable price (${o.unitPrice}) - never used, not even flagged for review`);
  if (comparison.best) return withComparison(offerPriceInfo(comparison.best, notUsed), comparison);
  const checkedAt = item.referenceCheckedAt || item.effectiveDate || null;
  const st = staleness({ checkedAt, validUntil: item.referenceValidUntil || null }, now);
  // Priority 2 of the Price Book pricing rule: the Reference price fallback must itself be a valid
  // finite positive number - an item created purely from a supplier upload (no reference price ever
  // entered) has unitPrice undefined/0/NaN here, which must never be carried forward as a seemingly
  // legitimate 'reference' price. `null` is this codebase's own established "not priced yet, needs
  // manual entry" signal (every manual-BOQ-line/placeholder convention already uses exactly this),
  // so the gap is reported the same way every other missing price already is - never a fabricated
  // or silently-wrong number.
  const hasReferencePrice = typeof item.unitPrice === 'number' && Number.isFinite(item.unitPrice) && item.unitPrice > 0;
  return withComparison({
    unitPrice: hasReferencePrice ? item.unitPrice : null,
    source: 'reference',
    supplierId: null,
    supplierCode: null,
    supplierName: null,
    supplierStatus: null,
    flags: st.stale ? ['RECHECK PRICE'] : [],
    foreignPrice: null,
    currency: item.currency || 'EGP',
    fxRate: null,
    checkedAt,
    validUntil: item.referenceValidUntil || null,
    stale: st.stale,
    staleReason: st.reason,
    note: [notUsed.join('; ') || null, hasReferencePrice ? null : 'No valid supplier price or reference price is available for this item.'].filter(Boolean).join('; ') || null,
  }, comparison);
}

/**
 * The comparison rides on the price info NON-enumerably: it reaches linePriceFields (the BOQ line keeps
 * it, pricing roles only) but is never serialized with the catalog objects the engines copy into the
 * engineering result (an inverter or module carries its priceInfo there) - so every supplier's name and
 * price is not stored on, nor sent with, the engineering result.
 */
function withComparison(info, comparison) {
  Object.defineProperty(info, 'comparison', { value: comparison, enumerable: false, writable: true, configurable: true });
  return info;
}

/**
 * C20 release rule: a proposal cannot be released while any BOQ line is priced from a Reference
 * price older than 30 days (or past its validity) or from a supplier that is not Approved - unless the
 * Commercial Director overrides with a note. Returns the reasons, one per offending line.
 */
function releaseBlockers(revision) {
  const reasons = [];
  if (!revision.ruleVersion) {
    reasons.push('The revision was calculated before supplier prices were tracked - recalculate it so every Price Book line carries its price source.');
    return reasons;
  }
  // F-07: price validity matters only on a line the deal supplies (quantity above 0, not "by client").
  for (const l of (revision.boqLines || []).filter(isSupplied)) {
    // A manual supplier choice whose offer is no longer valid must be replaced (or reset to Best Price)
    // before release - the line is priced at the Best Price meanwhile (boqSupplierSelection.js).
    if (l.supplierComparison && l.supplierComparison.status === 'selection-invalid') {
      reasons.push(`${l.component} (${l.description}): the manually selected supplier is no longer valid - ${l.supplierComparison.selection?.invalidReason || 'choose another supplier or reset to Best Price'}`);
      continue;
    }
    if (!l.priceSource) {
      // 5.2: a typed quote past its valid-until date blocks like an outdated Price Book price.
      if (l.quoteValidUntil && isOutdated(l)) reasons.push(`${l.component}: the supplier quote was valid until ${new Date(l.quoteValidUntil).toISOString().slice(0, 10)}.`);
      continue; // not a Price Book line (rates, site costs, manual)
    }
    if (l.priceSource === 'reference' && (l.priceFlags || []).includes('RECHECK PRICE')) {
      reasons.push(`${l.component} (${l.description}): Reference price ${l.priceStaleReason || 'is stale'}.`);
    } else if (l.priceSource === 'supplier' && l.supplierStatus !== 'Approved') {
      reasons.push(`${l.component} (${l.description}): priced from ${l.supplierCode}, a ${String(l.supplierStatus || 'non-approved').toLowerCase()} supplier.`);
    } else if (l.priceSource === 'supplier' && (l.priceFlags || []).includes('RECHECK PRICE')) {
      reasons.push(`${l.component} (${l.description}): ${l.supplierCode} price ${l.priceStaleReason || 'needs a recheck'}.`);
    }
  }
  return reasons;
}

/** The fields a BOQ line records about its price (stored on the revision line). */
function linePriceFields(info, key) {
  if (!info) return {};
  return {
    materialItemKey: key || null,
    priceSource: info.source,
    supplierCode: info.supplierCode,
    supplierName: info.supplierName || null,
    supplierStatus: info.supplierStatus,
    priceFlags: info.flags,
    foreignPrice: info.foreignPrice,
    priceCurrency: info.currency,
    fxRate: info.fxRate,
    priceCheckedAt: info.checkedAt,
    priceValidUntil: info.validUntil,
    priceStaleReason: info.staleReason,
    priceNote: info.note || null,
    // Every offer for this item, compared (supplier price comparison); the selection state is added by
    // boqSupplierSelection.js. Absent on lines priced before the comparison existed.
    ...(info.comparison ? { supplierComparison: lineComparison(info.comparison, key) } : {}),
  };
}

/** The comparison as stored on a BOQ line (plain data, dates kept). */
function lineComparison(comparison, key) {
  return {
    version: COMPARISON_VERSION,
    materialItemKey: key || null,
    best: comparison.best ? { ...comparison.best } : null,
    tie: [...comparison.tie],
    validCount: comparison.validCount,
    offers: comparison.offers.map(o => ({ ...o })),
  };
}

module.exports = { effectivePrice, supplierPriceEgp, releaseBlockers, linePriceFields, staleness, STALE_DAYS, compareOffers, scoreOffer, offerTier, offerPriceInfo, normalizeUnit, lineComparison, COMPARISON_VERSION };
