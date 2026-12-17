'use strict';

// Developer Note Rev 01, Part A (DE-CR-OM-01, 17 Dec 2026) - the O&M price policy and the O&M cost
// build, shared by the three places O&M is sold: a section inside a new solar offer (M4), a contract
// added to a Won project (M5) and a standalone O&M project (M6).
//
// The rates and minimum fees below are the note's section A2 "Proposed starting rates (MD to
// approve)" - stored as editable data on the pricing configuration (engine.om, versioned and audited
// like every other setting) so the MD changes them without code. Values the note does not give are
// null, never guessed: the yearly escalation (A7 MD decision) and the O&M markup levers (M8 - until
// the MD sets an O&M policy, the active EPC pricing levers are used, and the screen says so).

const ApiError = require('../apiError');

const OM_TIERS = ['essential', 'standard', 'premium'];
const OM_SEGMENTS = ['home', 'commercial', 'farm'];
const OM_TERMS = [1, 3, 5];
const TIER_LABELS = { essential: 'Essential', standard: 'Standard', premium: 'Premium' };
const SEGMENT_LABELS = { home: 'Home on-grid', commercial: 'Factory and commercial', farm: 'Farm pumping' };

// M7 / section A4 - the cost build's line types (same list in M4, M5 and M6) and where each rate comes from.
const COST_LINE_TYPES = {
  personnel: { label: 'Personnel', basis: 'Role x visits a year x hours per visit x hourly cost', source: 'HR salary data plus on-cost' },
  transportation: { label: 'Transportation', basis: 'Trips a year x rate per trip by region, or km x rate per km', source: 'Rates matrix (transport by region)' },
  vehicle: { label: 'Vehicle', basis: 'Days on site x daily vehicle cost', source: 'Rates matrix; diesel price in Config' },
  equipment: { label: 'Equipment allocation', basis: 'Visits x charge per visit for each instrument', source: 'Instrument register: cost / expected uses' },
  per_diem: { label: 'Meals and per diem', basis: 'Person-days x per diem (EGP 250 outside Greater Cairo)', source: 'HR policy' },
  accommodation: { label: 'Accommodation', basis: 'Nights x hotel rate by region', source: 'Rates matrix' },
  consumables: { label: 'Consumables', basis: 'Fixed per visit (cleaning agents, cable ties, MC4 spares)', source: 'Price Book' },
  spares: { label: 'Spares provision', basis: '% of equipment value a year (default 1%, Premium higher)', source: 'O&M policy' },
  monitoring: { label: 'Monitoring and software', basis: 'Per site per year (logger SIM, platform licence)', source: 'Price Book' },
  subcontract: { label: 'Subcontract', basis: 'Cleaning crews or specialist tests, per visit', source: 'Supplier quotes' },
  other: { label: 'Insurance and other', basis: 'Per contract, entered by the engineer', source: 'Manual with reason' },
};

const OM_DEFAULTS = Object.freeze({
  // EGP per kWp a year, by tier and segment (section A2 table).
  ratesEgpPerKwpYear: {
    essential: { home: 400, commercial: 230, farm: 200 },
    standard: { home: 650, commercial: 400, farm: 350 },
    premium: { home: 950, commercial: 600, farm: 500 },
  },
  // Minimum annual fee per site (section A2, from the 9 Dec O&M model).
  minimumFeeEgp: { home: 14500, commercial: 60000, farm: 60000 },
  terms: [1, 3, 5],
  // Scope by tier (section A2) - the proposal prints it; visits / cleanings a year drive the work orders (M11).
  scope: {
    essential: { text: 'Remote monitoring, 2 cleanings, 1 inspection visit a year', visitsPerYear: 1, cleaningsPerYear: 2, responseHours: null },
    standard: { text: 'Monitoring with alerts, 4 cleanings, 2 visits a year with IV and thermal checks, 48-hour response', visitsPerYear: 2, cleaningsPerYear: 4, responseHours: 48 },
    premium: { text: 'Standard plus monthly cleaning, 24-hour response, spare inverter cover, yearly performance report', visitsPerYear: 2, cleaningsPerYear: 12, responseHours: 24 },
  },
  // M8 - the O&M markup policy (overhead, contingency, profit, sales bonus, engineering incentive).
  // null = not set by the MD yet: the active EPC levers apply.
  levers: null,
  // A7 MD decision (17 Dec 2026): a fixed yearly percentage, 10% for now, editable in Pricing Config
  // and printed on the O&M proposal. The yearly fee is fixed within a term (contract value = yearly fee
  // x term, M-T2); the escalation applies from the first renewal. null still prints "to be agreed".
  escalationPct: 0.1,
  paymentTerms: 'Quarterly in advance',
  renewalReminderDays: 60,
});

const clone = v => JSON.parse(JSON.stringify(v));
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const round2 = v => Math.round(v * 100) / 100;

function num(name, v, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new ApiError(`${name} must be a number between ${min} and ${max}.`, 400);
  return n;
}

/** Validates an `engine.om` patch; returns the next O&M policy. */
function validateOm(patch, current) {
  const next = clone(current || OM_DEFAULTS);
  if (!isObj(patch)) return next;
  if (isObj(patch.ratesEgpPerKwpYear)) {
    for (const tier of OM_TIERS) {
      for (const seg of OM_SEGMENTS) {
        const v = patch.ratesEgpPerKwpYear[tier]?.[seg];
        if (v !== undefined) next.ratesEgpPerKwpYear[tier][seg] = num(`${TIER_LABELS[tier]} ${SEGMENT_LABELS[seg]} rate`, v, 0, 100000);
      }
    }
  }
  if (isObj(patch.minimumFeeEgp)) {
    for (const seg of OM_SEGMENTS) {
      if (patch.minimumFeeEgp[seg] !== undefined) next.minimumFeeEgp[seg] = num(`${SEGMENT_LABELS[seg]} minimum fee`, patch.minimumFeeEgp[seg], 0, 100000000);
    }
  }
  if (patch.levers !== undefined) {
    if (patch.levers === null) next.levers = null;
    else if (isObj(patch.levers)) {
      const levers = {};
      for (const k of ['overheadPct', 'contingencyPct', 'profitPct', 'salesBonusPct', 'engineeringIncentivePct']) {
        levers[k] = num(`O&M ${k}`, patch.levers[k] ?? 0, 0, 0.95);
      }
      if (!(levers.salesBonusPct + levers.engineeringIncentivePct < 1)) throw new ApiError('O&M sales bonus + engineering incentive must be below 100%.', 400);
      next.levers = levers;
    }
  }
  if (patch.escalationPct !== undefined) next.escalationPct = patch.escalationPct === null || patch.escalationPct === '' ? null : num('O&M yearly escalation', patch.escalationPct, 0, 1);
  if (patch.paymentTerms !== undefined) next.paymentTerms = String(patch.paymentTerms || '').trim().slice(0, 200) || OM_DEFAULTS.paymentTerms;
  if (patch.renewalReminderDays !== undefined) next.renewalReminderDays = Math.round(num('Renewal reminder (days before expiry)', patch.renewalReminderDays, 1, 365));
  return next;
}

// The Deal Engine's own sub-types (the CRM handoff vocabulary, commercialHandoffService.js
// SEGMENT_TO_SECTOR), matched EXACTLY - never by a substring of free text.
const SUBCATEGORY_SEGMENT = {
  'villa / building': 'home',
  'compound / commercial': 'commercial',
  farm: 'farm',
  factory: 'commercial',
  'office / mall / retail': 'commercial',
  'o&g camp': 'commercial',
};
const NON_HOME_WORDS = /\b(factory|factories|industrial|industry|commercial|office|mall|retail|hotel|hospital|school|warehouse|plant|camp)\b/;
const HOME_WORDS = /\b(villa|residential|home|house|apartment)\b/;

/**
 * The O&M segment (home / commercial / farm) and WHY - the A2 rate and the minimum fee are both taken
 * from it. Client retest 18 Dec 2026 (M-T2): a C&I project was priced at the Home rate because the old
 * rule matched any sub-type text CONTAINING "villa", "home" or "residential" before looking at the
 * category. Now: Agriculture Pumping is farm; a CRM lead segment is used as such; the Deal Engine's own
 * sub-types are matched exactly; free sub-type text is Home only when it names a dwelling and nothing
 * commercial; everything else (every C&I project) is Factory / Commercial. The user can still choose the
 * segment on the offer (omSection.segment), which always wins.
 */
function omSegmentBasis({ category, subCategory, segment } = {}) {
  if (category === 'Agriculture Pumping') return { segment: 'farm', basis: 'category Agriculture Pumping' };
  if (segment === 'farm') return { segment: 'farm', basis: 'lead segment Farm' };
  if (['villa', 'compound'].includes(segment)) return { segment: 'home', basis: `lead segment ${segment}` };
  if (segment && !['unknown', 'other'].includes(segment)) return { segment: 'commercial', basis: `lead segment ${segment}` };
  const raw = String(subCategory || '').trim();
  const sub = raw.toLowerCase();
  if (SUBCATEGORY_SEGMENT[sub]) return { segment: SUBCATEGORY_SEGMENT[sub], basis: `project sub-type "${raw}"` };
  if (sub && /\bfarm\b/.test(sub) && !NON_HOME_WORDS.test(sub)) return { segment: 'farm', basis: `project sub-type "${raw}"` };
  if (sub && HOME_WORDS.test(sub) && !NON_HOME_WORDS.test(sub)) return { segment: 'home', basis: `project sub-type "${raw}"` };
  return { segment: 'commercial', basis: category ? `category ${category}${raw ? ` (sub-type "${raw}")` : ''}` : 'default' };
}

/** O&M segment of a Deal Engine project / CRM lead (see omSegmentBasis). */
function omSegmentFor(input = {}) {
  return omSegmentBasis(input).segment;
}

/**
 * M4 / M8 - the tier price of an O&M service: kWp x tier rate a year, never below the minimum annual
 * fee for the segment (M-T3: a 5 kWp Essential home = EGP 14,500, not 5 x 400). Returns null (not 0)
 * when the size, tier or segment is missing - nothing is priced from an assumption.
 */
function tierPrice({ kwp, tier, segment, termYears = 1 }, policy = OM_DEFAULTS) {
  const size = Number(kwp);
  if (!(size > 0) || !OM_TIERS.includes(tier) || !OM_SEGMENTS.includes(segment)) return null;
  const rate = policy.ratesEgpPerKwpYear?.[tier]?.[segment];
  const minFee = policy.minimumFeeEgp?.[segment];
  if (!(rate >= 0) || !(minFee >= 0)) return null;
  const term = OM_TERMS.includes(Number(termYears)) ? Number(termYears) : 1;
  const rateFee = round2(size * rate);
  const yearlyFee = Math.max(rateFee, minFee);
  return {
    kwp: size, tier, segment, termYears: term,
    ratePerKwpYear: rate, rateFee, minimumFee: minFee, minimumFeeApplied: rateFee < minFee,
    yearlyFee: round2(yearlyFee), pricePerKwpYear: round2(yearlyFee / size),
    contractValue: round2(yearlyFee * term),
  };
}

/** M7 - one cost-build line, validated: { type, description, qty, unit, rate, region, reason } -> + total. */
function costLine(raw, index = 0) {
  const where = `Cost line ${index + 1}`;
  if (!raw || !COST_LINE_TYPES[raw.type]) throw new ApiError(`${where}: choose a line type (${Object.keys(COST_LINE_TYPES).join(', ')}).`, 400);
  const qty = num(`${where} quantity`, raw.qty, 0, 1e9);
  const rate = num(`${where} rate`, raw.rate, 0, 1e9);
  const reason = String(raw.reason || '').trim().slice(0, 300);
  if (raw.type === 'other' && !reason) throw new ApiError(`${where}: "Insurance and other" needs a reason.`, 400);
  return {
    type: raw.type,
    description: String(raw.description || COST_LINE_TYPES[raw.type].label).trim().slice(0, 200),
    qty, unit: String(raw.unit || '').trim().slice(0, 30), rate,
    region: raw.region ? String(raw.region).trim().slice(0, 100) : null,
    reason: reason || null,
    total: round2(qty * rate),
  };
}

/**
 * M8 / M9 - the O&M contract price from its cost build: yearly cost x (1 + markup of the O&M policy),
 * at least the minimum fee; flags against the cost and the tier price; GP on the yearly value; MD
 * sign-off when the contract value is above EGP 1.5M, the GP is below the 15% floor, or the cost
 * build is above the tier price / the price below it (M-T6). `levers`/`method`: the O&M policy's, or
 * the active EPC levers when the MD has not set one (`leversSource` says which).
 */
function priceContract({ kwp, tier, segment, termYears, costLines = [] }, { policy = OM_DEFAULTS, levers, method = 'gp', leversSource = 'om', markupMultiplier, mdThresholdEgp = 1500000, gpFloor = 0.15 } = {}) {
  const tierP = tierPrice({ kwp, tier, segment, termYears }, policy);
  const yearlyCost = round2(costLines.reduce((s, l) => s + (Number(l.total) || 0), 0));
  const m = markupMultiplier(levers || {}, method);
  const markupPrice = round2(yearlyCost * (1 + m));
  const minFee = tierP ? tierP.minimumFee : null;
  const term = tierP ? tierP.termYears : (OM_TERMS.includes(Number(termYears)) ? Number(termYears) : 1);
  const yearlyFee = costLines.length ? round2(Math.max(markupPrice, minFee || 0)) : null;
  const flags = [];
  if (!costLines.length) flags.push({ code: 'NO_COST_BUILD', message: 'No cost build yet - add the O&M cost lines before pricing.' });
  if (yearlyFee != null && yearlyFee < yearlyCost) flags.push({ code: 'BELOW_COST', message: 'The yearly fee is below the cost build.' });
  if (tierP && yearlyCost > tierP.yearlyFee) flags.push({ code: 'COST_ABOVE_TIER_PRICE', message: `The cost build (EGP ${yearlyCost.toLocaleString('en-US')} a year) is above the ${TIER_LABELS[tier]} tier price (EGP ${tierP.yearlyFee.toLocaleString('en-US')} a year).` });
  if (tierP && yearlyFee != null && yearlyFee < tierP.yearlyFee) flags.push({ code: 'BELOW_TIER_RATE', message: `The yearly fee is below the ${TIER_LABELS[tier]} tier price (EGP ${tierP.yearlyFee.toLocaleString('en-US')}).` });
  const gpPct = yearlyFee ? round2(((yearlyFee - yearlyCost) / yearlyFee) * 10000) / 10000 : null;
  const contractValue = yearlyFee != null ? round2(yearlyFee * term) : null;
  const mdReasons = [];
  if (contractValue != null && contractValue > mdThresholdEgp) mdReasons.push(`Contract value above EGP ${mdThresholdEgp.toLocaleString('en-US')}`);
  if (gpPct != null && gpPct < gpFloor) mdReasons.push(`Gross profit below the ${gpFloor * 100}% floor`);
  for (const f of flags) if (['BELOW_COST', 'COST_ABOVE_TIER_PRICE', 'BELOW_TIER_RATE'].includes(f.code)) mdReasons.push(f.message);
  return {
    yearlyCost, markupMultiplier: round2(m * 10000) / 10000, markupPrice, leversSource, method,
    yearlyFee, pricePerKwpYear: yearlyFee != null && Number(kwp) > 0 ? round2(yearlyFee / Number(kwp)) : null,
    tierPrice: tierP, minimumFee: minFee, termYears: term, contractValue,
    gpPct, flags, redFlag: flags.some(f => f.code !== 'NO_COST_BUILD'), mdRequired: mdReasons.length > 0, mdReasons,
  };
}

module.exports = {
  OM_DEFAULTS, OM_TIERS, OM_SEGMENTS, OM_TERMS, TIER_LABELS, SEGMENT_LABELS, COST_LINE_TYPES,
  validateOm, omSegmentFor, omSegmentBasis, tierPrice, costLine, priceContract,
};
