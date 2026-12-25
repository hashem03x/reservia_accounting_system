'use strict';

// Price Book A4 (30 Nov 2026 requirements + developer note "Price Book, BOQ pricing and supplier
// fixes"): one place for "what does a BOQ line require" and "which Price Book items can price it".
//
// * APPROVABLE_CATEGORIES - where the MD may set "Approved for pricing" (the engines then use the
//   price with the minimum data: rated value + unit). PV modules, inverters, batteries and AC cable
//   are NOT approvable: string sizing, the DC/AC ratio and cable derating need their real figures.
// * EQUIVALENT_CATEGORIES - simple items where any Price Book item of the same category AND rating
//   meets the line's requirement, so an AUTO line takes the lowest valid supplier price among them
//   (decision D-5). Engineering-critical items keep the engine's own pick (only that item's offers).

const norm = v => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

const APPROVABLE_CATEGORIES = [
  'AC Breaker', 'DC Breaker', 'Electrical Protection', 'MC4 Connectors', 'Cable Lug', 'Cable Tray', 'Accessories', 'Mounting Structure', 'Metallic Panel',
  'Submersible Pump', 'Pump Motor', 'Pipe', 'Well Accessories',
  // DE-CR-CAT-01 Rev 03, PB-01 to PB-05.
  'Solar Light', 'Pole and Bracket', 'Solar Water Heater', 'Solar Collector', 'Hot Water Part',
];
const NOT_APPROVABLE = ['PV Modules', 'On-Grid Inverter', 'Off-Grid Inverter', 'Hybrid Inverter', 'Solar Inverter (off-grid)', 'Lithium Batteries', 'AC Cable'];

// B-09: an item saved from a manual BOQ line is "Waiting for approval" - PLACEHOLDER without
// "Approved for pricing" - and is not usable by another project until then. PV modules, inverters,
// batteries and AC cable keep their own gate (full technical data) instead of the approval.
const MANUAL_LINE_SOURCE = 'Saved from a manual BOQ line';
const fromManualLine = item => !!item && item.sourceWorkbook === MANUAL_LINE_SOURCE;
const waitingApproval = item => fromManualLine(item) && item.status === 'PLACEHOLDER' && !item.approvedForPricing?.at;
/** Waiting items that only the MD's approval (never completing data) can release. */
const approvalGated = item => waitingApproval(item) && !NOT_APPROVABLE.includes(item.category);
/** Where "Approved for pricing" may be set. */
const isApprovable = item => APPROVABLE_CATEGORIES.includes(item.category) || (fromManualLine(item) && !NOT_APPROVABLE.includes(item.category));

// category -> how its rating is read from `attrs` (null = the category has no rating: every item of
// the category with the same unit is equivalent, e.g. standard MC4 connector pairs).
const RATING_OF = {
  'AC Breaker': a => (num(a.ratingA) ?? num(a.ratedA) ?? (norm(a.ratedUnit) === 'a' ? num(a.ratedValue) : null)),
  'Cable Lug': a => (num(a.sizeMm2) ?? (norm(a.ratedUnit) === 'mm2' ? num(a.ratedValue) : null)),
  'MC4 Connectors': null,
};
const EQUIVALENT_CATEGORIES = Object.keys(RATING_OF);
// BOQ lines the engines price WITHOUT a Price Book item (a configured rate) whose category is known.
const COMPONENT_CATEGORY = { 'MC4 Connectors': 'MC4 Connectors' };
const RATING_UNIT = { 'AC Breaker': 'A', 'Cable Lug': 'mm2' };

function num(v) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null;
}

/** The rating an item offers in an equivalent category ({ value, unit } | 'any' | null = unknown). */
function ratingOf(item) {
  if (!item || !EQUIVALENT_CATEGORIES.includes(item.category)) return null;
  const fn = RATING_OF[item.category];
  if (fn === null) return 'any';
  const value = fn(item.attrs || {});
  return value == null ? null : { value, unit: RATING_UNIT[item.category] };
}

/**
 * Whether `candidate` meets the requirement set by `required` (the item the engine chose): same
 * category, same rating, and no conflicting breaker type / poles when both state one.
 */
function isEquivalent(required, candidate) {
  if (!required || !candidate || required.category !== candidate.category) return false;
  const r = ratingOf(required);
  const c = ratingOf(candidate);
  if (r === null || c === null) return false;
  if (r !== 'any' && (c === 'any' || Math.abs(r.value - c.value) > 1e-9)) return false;
  const a = required.attrs || {};
  const b = candidate.attrs || {};
  for (const k of ['type', 'poles']) {
    if (a[k] != null && b[k] != null && norm(a[k]) !== norm(b[k])) return false;
  }
  return true;
}

function ratingLabel(item) {
  const r = ratingOf(item);
  if (!r || r === 'any') return item ? item.category : '';
  return `${item.category} ${r.value} ${r.unit}`;
}

module.exports = { MANUAL_LINE_SOURCE, fromManualLine, waitingApproval, approvalGated, isApprovable, APPROVABLE_CATEGORIES, NOT_APPROVABLE, EQUIVALENT_CATEGORIES, COMPONENT_CATEGORY, ratingOf, isEquivalent, ratingLabel };
