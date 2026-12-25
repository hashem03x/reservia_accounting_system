// Developer Note Rev 01, Part C (17 Dec 2026) - the lead's system size.
//
// L2 / L4 / L6: "Approx. system size (kWp)" is mandatory wherever a person creates a lead (New Lead,
// the Deal Engine New Project form), a number above 0 with at most two decimals; for an O&M contract
// lead (Part A) the same field reads "Installed system size (kWp)". Leads that arrive by themselves
// (CSV import, website, ad forms) are never rejected for it - they are saved with the "Size missing"
// flag and cannot move past Contacted until a size is entered (utils/crm/stageRules.js, SIZE_REQUIRED).
// MD decision 17 Dec 2026: the block is for leads still at New or Contacted only; a lead already past
// Contacted is never blocked - it shows "Size missing" until sales fill the size in.
//
// L3: an optional helper SUGGESTS a size from the monthly bill (or monthly kWh) and the segment, or
// from the pump horsepower for a farm, with the public website configurator's own rules
// (reservia_website/src/services/calculator.ts + src/config/tariffs.ts, ported line for line below)
// and the note's yield of 1,951 kWh per kWp a year. The user accepts or overwrites the suggestion -
// nothing is saved from here.

// Part A, M1: "New system" (default - every lead before this change), "O&M contract", "Expansion",
// "Service call". O&M contract and Service call are about a system that is already installed (L6:
// "Installed system size") and open an O&M record, not a solar project (services/crm/commercialHandoffService.js).
const registry = require('../commercial/categoryRegistry');
const { SYSTEM_TYPE_TO_CATEGORY } = require('../commercial/constants');

const DEAL_TYPES = ['new_system', 'om_contract', 'expansion', 'service_call'];
const DEAL_TYPE_LABELS = { new_system: 'New system', om_contract: 'O&M contract', expansion: 'Expansion', service_call: 'Service call' };
const OM_DEAL_TYPES = ['om_contract', 'service_call'];

// DE-CR-CAT-01 Rev 03, C-03: the lead carries a Deal Engine category. A lead saved without one (and
// every integration that only sets systemType) reads it from the system type - no migration.
const categoryOfLead = lead => (lead?.category ? registry.canonical(lead.category) : SYSTEM_TYPE_TO_CATEGORY[lead?.systemType] || null);

/** False only for a solar lead of a non-PV category, whose size is in the category's own unit (sizeValue). O&M leads are about an installed PV system. */
const usesKwp = ({ category, dealType } = {}) => OM_DEAL_TYPES.includes(dealType) || !registry.get(category) || registry.isPv(category);

const leadSizeOf = lead => (usesKwp(lead || {}) ? lead?.systemSizeKwp : lead?.sizeValue) ?? null;

const sizeLabel = (dealType, category) => {
  if (!usesKwp({ category, dealType })) return registry.get(category).sizeLabelEn;
  return OM_DEAL_TYPES.includes(dealType) ? 'Installed system size (kWp)' : 'Approx. system size (kWp)';
};

/** True when the lead has no usable size (null, 0 or negative) - the "Size missing" flag. */
const sizeMissing = lead => !(Number(leadSizeOf(lead)) > 0);

/**
 * Why `value` is not a valid lead size, naming the field, or null when it is. `required` = it must be
 * given (New Lead); otherwise undefined is fine (an edit that leaves the size alone).
 */
function sizeError(value, { dealType = 'new_system', category = null, required = true, label: fieldLabel = null } = {}) {
  const label = fieldLabel || sizeLabel(dealType, category);
  if (value === undefined && !required) return null;
  if (value === undefined || value === null || value === '') return `${label} is required - a number above 0 with up to two decimals.`;
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(n) || n <= 0) return `${label} must be a number above 0.`;
  if (Math.abs(Math.round(n * 100) - n * 100) > 1e-6) return `${label} can have at most two decimals.`;
  return null;
}

// ------------------------------------------------------------------------------------------ L3 helper

/**
 * kWh per kWp a year - the DEFAULT only. The live value is Pricing Config's quick-estimate yield
 * (engine.yield.quickEstimateKwhPerKwp, MD decision 17 Dec 2026), which the website calculator also
 * reads; the controller passes it in.
 */
const YIELD_KWH_PER_KWP = 1951;
/** Factories and other businesses: EgyptERA medium-voltage "other users" EGP 2.55/kWh - the website's IND_TAR. */
const BUSINESS_TARIFF_EGP_PER_KWH = 2.55;
/** The website configurator's household slabs [width kWh, EGP/kWh] up to 1,000 kWh; above that the whole month at the top rate. */
const HOUSEHOLD_SLABS = [[50, 0.68], [50, 0.87], [100, 1.06], [150, 1.74], [300, 2.18], [350, 2.35]];
const HOUSEHOLD_FLAT_THRESHOLD_KWH = 1000;
const HOUSEHOLD_TOP_EGP_PER_KWH = 2.89;
/** Home systems cover at most 95% of yearly use, in 0.5 kWp steps (the configurator's usage cap). */
const HOME_USE_SHARE = 0.95;
/** Farm: kWp = pump HP x 0.746 (kW per HP) x 1.4 (kWp per kW of pump), to one decimal. */
const KW_PER_HP = 0.746;
const FARM_KWP_PER_PUMP_KW = 1.4;

const HOME_SEGMENTS = ['villa', 'compound'];
const positive = v => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);

/** Household bill (EGP) for k kWh a month - the website's bill(). */
function householdBill(k) {
  k = positive(k);
  if (!k) return 0;
  if (k > HOUSEHOLD_FLAT_THRESHOLD_KWH) return k * HOUSEHOLD_TOP_EGP_PER_KWH;
  let b = 0;
  let r = k;
  for (const [w, p] of HOUSEHOLD_SLABS) {
    const u = Math.min(r, w);
    b += u * p;
    r -= u;
    if (r <= 0) break;
  }
  return b;
}

/** Monthly kWh for a household bill (EGP) - the website's kwhFromBill() (bisection, 60 steps). */
function householdKwhFromBill(egp) {
  egp = positive(egp);
  if (!egp) return 0;
  let lo = 0;
  let hi = 6000;
  for (let i = 0; i < 60; i++) {
    const m = (lo + hi) / 2;
    if (householdBill(m) >= egp) hi = m;
    else lo = m;
  }
  return hi;
}

const round2 = v => Math.round(v * 100) / 100;

/**
 * Suggested size for a lead. Returns { kwp, basis, monthlyKwh } or { kwp: null, missing } when the
 * inputs needed for that segment are not given - never a guess.
 *   - Farm: pumpHp -> HP x 0.746 x 1.4 (40 HP -> 41.8 kWp).
 *   - Villa / compound (home tariff): monthly kWh (or the bill turned into kWh on the household
 *     slabs) x 12 x 95% / 1,951, down to a 0.5 kWp step (EGP 3,500 a month -> 7.0 kWp).
 *   - Everything else (factory, services, oil & gas, other, unknown): monthly kWh (or bill / EGP 2.55)
 *     x 12 / 1,951, to two decimals.
 */
function suggestSize({ segment, monthlyBillEgp, monthlyKwh, pumpHp } = {}, { yieldKwhPerKwp = YIELD_KWH_PER_KWP } = {}) {
  const yld = Number(yieldKwhPerKwp) > 0 ? Number(yieldKwhPerKwp) : YIELD_KWH_PER_KWP;
  if (segment === 'farm') {
    const hp = positive(pumpHp);
    if (!hp) return { kwp: null, missing: 'pumpHp', basis: 'Enter the pump horsepower.' };
    const kwp = Math.round(hp * KW_PER_HP * FARM_KWP_PER_PUMP_KW * 10) / 10;
    return { kwp, monthlyKwh: null, basis: `${hp} HP x ${KW_PER_HP} kW/HP x ${FARM_KWP_PER_PUMP_KW} kWp per kW of pump` };
  }
  const home = HOME_SEGMENTS.includes(segment);
  let kwh = positive(monthlyKwh);
  let from = 'monthly kWh';
  if (!kwh) {
    const bill = positive(monthlyBillEgp);
    if (!bill) return { kwp: null, missing: 'monthlyBillEgp', basis: 'Enter the monthly bill (EGP) or the monthly kWh.' };
    kwh = home ? householdKwhFromBill(bill) : bill / BUSINESS_TARIFF_EGP_PER_KWH;
    from = home ? `EGP ${bill} a month on the household tariff` : `EGP ${bill} a month at EGP ${BUSINESS_TARIFF_EGP_PER_KWH}/kWh`;
  }
  if (home) {
    const kwp = Math.floor(((kwh * 12 * HOME_USE_SHARE) / yld) * 2) / 2;
    return { kwp: kwp > 0 ? kwp : 0.5, monthlyKwh: round2(kwh), yieldKwhPerKwp: yld, basis: `${from} = ${Math.round(kwh)} kWh a month; 95% of yearly use at ${yld} kWh/kWp, in 0.5 kWp steps` };
  }
  const kwp = round2((kwh * 12) / yld);
  return { kwp: kwp > 0 ? kwp : null, monthlyKwh: round2(kwh), yieldKwhPerKwp: yld, basis: `${from} = ${Math.round(kwh)} kWh a month; yearly use at ${yld} kWh/kWp` };
}

module.exports = {
  DEAL_TYPES, DEAL_TYPE_LABELS, OM_DEAL_TYPES, categoryOfLead, usesKwp, leadSizeOf, sizeLabel, sizeMissing, sizeError, suggestSize,
  householdBill, householdKwhFromBill,
  YIELD_KWH_PER_KWP, BUSINESS_TARIFF_EGP_PER_KWH,
};
