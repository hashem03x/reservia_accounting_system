'use strict';

const ApiError = require('../../utils/apiError');
const { EGYPT_REGIONS, regionDefinition, regionAreas, distanceBand, DEFAULT_BAND_LIMITS } = require('../../utils/commercial/regions');
const { OM_DEFAULTS, validateOm } = require('../../utils/commercial/omPolicy');
const categoryRegistry = require('../../utils/commercial/categoryRegistry');
const { SCOPE_TEXTS } = require('./proposalScopes');

// Deal Engine settings that are DATA, not code (Deal Engine Changes Required, 12 Nov 2026, and Spec
// Part 2). Stored on the versioned, audited pricing configuration (pricingConfigService) in two
// blocks - `engine` and `proposal` - so a Finance/MD change is logged and a revision records which
// settings it was calculated with. Every default below either keeps today's behaviour (where the
// MD has not decided yet: C1, C2) or is the value the change list gives (C3, C4, C7, C9). Values the
// documents do not give (other regions' yields, the 50/50 small-deal threshold) are left empty, never
// guessed.

// The rule set a revision is calculated with (C11). Revisions calculated before it carry no
// ruleVersion and keep their own labels ("installed kWp").
const RULE_VERSION = 'DE-2026-11-12';
const RULE_VERSION_DATE = '2026-11-12';

const ENGINE_DEFAULTS = Object.freeze({
  // C1 - MD decision pending. 'strings' = strings x 2 + 4 pieces (R74 master, today's behaviour,
  // 22 pcs on the reference deal); 'modulePairs' = ceil(modules / 2) pairs (Rev03 workbook).
  mc4: { rule: 'strings', unitPriceEgp: 40 },
  // C2 - MD decision pending. null = the Rates matrix value (85 EGP per design kWp today).
  accessoriesRateEgpPerKwp: null,
  // C3 - inverter loading: choose the smallest Price Book inverter giving DC/AC in [min, max];
  // flag below `flagBelow` or above `flagAbove` on the Design tab.
  dcAcRatio: { min: 1.1, max: 1.3, flagBelow: 1.0, flagAbove: 1.35 },
  // AC parallel runs (Nov 2026): grouping (correction) factor by number of parallel AC cable runs,
  // applied with the 0.8 derating in onGridEngine.js#sizeAcCable (n x rating x 0.8 x factor >=
  // breaker). INITIAL TYPICAL values for cables touching on a tray - Engineering confirms them against
  // IEC 60364-5-52 and the cable datasheet; not certified values.
  acCable: { groupingFactors: { 1: 1.0, 2: 0.88, 3: 0.82, 4: 0.77, 5: 0.77, 6: 0.77 } },
  // C4 - specific yield. Cairo measured / modelled references: 1,725 to 1,734 kWh/kWp (Spec Part 2,
  // section 2); 1,734 = NREL ATB 2024 Class 1. `byRegion` holds the other regions once the MD sets
  // them; a region without a value uses `defaultKwhPerKwp`.
  yield: {
    defaultKwhPerKwp: 1734,
    byRegion: { 'Cairo - 10th of Ramadan': 1734 },
    // Region Management (18 Dec 2026): when each region's own yield was last changed (ISO date),
    // shown in Pricing Config -> Regions & Yield. A region without a value of its own uses the region
    // it follows (Giza follows Cairo) or `defaultKwhPerKwp`.
    byRegionUpdatedAt: {},
    basis: 'Cairo reference value (NREL ATB 2024 Class 1; measured Helwan system 1,725 to 1,734 kWh/kWp); site-specific simulation on request',
    // Developer Note Rev 01 L3, MD decision 17 Dec 2026: the ONE yield behind the quick size estimates -
    // the CRM lead size helper (utils/crm/leadSize.js) and the public website calculator (served in the
    // website's build-time feed, controller/website/publicSiteController.js) - so the two never differ.
    // 1,951 for now. Separate from the Deal Engine design yield above, which prices proposals.
    quickEstimateKwhPerKwp: 1951,
  },
  // Spec Part 2: "Keep 22%. Make it a configuration value next to the levers."
  discountRate: 0.22,
  // C7 - inverter replacement in the 25-year customer case.
  inverterReplacementYear: 13,
  // C9 - fourth tariff scenario: 10% for 5 years, then 5%.
  twoPhaseEscalation: { first: 0.1, years: 5, then: 0.05 },
  // C23 / Spec Part 2 5.2: EGP per unit of foreign currency for supplier price lists. Not given in the
  // documents - empty until Finance enters them; a foreign price without a rate is blocked at import.
  fxRatesEgp: { USD: null, EUR: null, CNY: null },
  // C26 - attachment A3: 31 Egyptian cities to the 8 Rates matrix regions, used (before the built-in
  // governorate table) to map a CRM lead's location to its Deal Engine region. Editable data.
  // Region Management (18 Dec 2026): the cities of the regions added that day map to them (Dahab to
  // South Sinai). A production table already saved by the MD keeps its own values until it is edited
  // (or scripts/migrateRegionManagement.js is run with approval).
  cityRegions: {
    "10th of Ramadan City": "Cairo - 10th of Ramadan",
    "6th of October": "Giza",
    "Ain Sokhna": "Suez",
    "Alexandria": "Alexandria",
    "Borg El Arab": "Alexandria",
    "Dahab": "South Sinai",
    "El Alamein": "North Coast",
    "El Gouna": "Red Sea",
    "Nubaria": "Cairo-Alexandria Desert Road",
    "Sheikh Zayed": "Giza",
    "Wadi El Natrun": "Cairo-Alexandria Desert Road",
    "Assiut": "Minya - Sohag - Assiut",
    "Aswan": "Qena - Luxor - Aswan",
    "Banha": "Banha - Tanta - Menoufia",
    "Beni Suef": "Fayoum - Beni Suef",
    "Cairo": "Cairo - 10th of Ramadan",
    "Dakhla": "Kharga - Dakhla - Farafra Oases",
    "Damanhour": "Damanhour - Kafr El Sheikh - Mansoura",
    "Damietta": "Port Said - Damietta",
    "Fayoum": "Fayoum - Beni Suef",
    "Giza": "Cairo - 10th of Ramadan",
    "Hurghada": "Red Sea",
    "Ismailia": "Sharqia - Ismailia",
    "Kafr El Sheikh": "Damanhour - Kafr El Sheikh - Mansoura",
    "Kharga": "Kharga - Dakhla - Farafra Oases",
    "Luxor": "Qena - Luxor - Aswan",
    "Mansoura": "Damanhour - Kafr El Sheikh - Mansoura",
    "Marsa Alam": "Red Sea",
    "Matrouh": "North Coast",
    "Minya": "Minya - Sohag - Assiut",
    "New Cairo": "Cairo - 10th of Ramadan",
    "Obour": "Cairo - 10th of Ramadan",
    "Port Said": "Port Said - Damietta",
    "Qena": "Qena - Luxor - Aswan",
    "Sadat City": "Cairo-Alexandria Desert Road",
    "Sharm El Sheikh": "South Sinai",
    "Sohag": "Minya - Sohag - Assiut",
    "Suez": "Suez",
    "Tanta": "Banha - Tanta - Menoufia",
    "Zagazig": "Sharqia - Ismailia"
  },
  // Region Management (18 Dec 2026): each region's areas and their road distance from Cairo, as the MD
  // edits them ({ region: [{ name, distanceKm }] }). A region not listed uses its built-in areas
  // (utils/commercial/regions.js REGION_DEFINITIONS). The distance decides the transport band.
  regionAreas: {},
  // The transport distance bands: Near up to and including nearMaxKm, Medium up to and including
  // mediumMaxKm, Far above.
  distanceBands: { ...DEFAULT_BAND_LIMITS },
  // Developer Note Rev 01, Part A (DE-CR-OM-01): the O&M price policy - tier rates, minimum fees,
  // scope by tier, O&M markup levers (null = the EPC levers until the MD sets them), escalation (null
  // = MD decision pending). See utils/commercial/omPolicy.js.
  om: OM_DEFAULTS,
  // Developer Note Rev 01, P7 + client retest 18 Dec 2026: the option templates (DE-CR-OPT-01).
  //  - Size: a copy of an option sized to X% of the customer's annual consumption, at the design yield
  //    above (kWp = X% x annual kWh / yield); the existing engine then resizes modules, inverters,
  //    cables and boards. 30 / 50 / 70% as in DE-CR-OPT-01. The Deal Engine holds no roof area, so the
  //    roof must be checked by the engineer (the new option says so).
  //  - Equipment tier: a copy with another module / inverter - the Price Book items the MD lists here
  //    (no "equivalent tier" relationship exists in the Price Book, so none is guessed). Empty until set.
  //  - Scope: C = "with O&M" (the O&M section switched on).
  // On-Grid C&I and Utility Scale (the categories whose design takes a typed kWp and module / inverter).
  optionTemplates: {
    sizePctOfConsumption: [30, 50, 70],
    equipmentTiers: [],
  },
});

const PROPOSAL_DEFAULTS = Object.freeze({
  validityDays: 14,
  senderMailbox: 'Reservia_Sales@reservia-energy.com',
  company: {
    name: 'Reservia Integrated Energy Solutions LLC',
    registry: 'Commercial Register No. 314505, Cairo Investment Registry',
    website: 'www.reservia-energy.com',
    slogan: 'GENERATE | STORE | OPTIMIZE | SUSTAIN',
    address: 'Elite Tower, Unit M-19-3, 3rd floor, Zahraa El Maadi entrance, Maadi, Cairo',
    phones: '+20 121 189 2995 | +20 2 2522 2814',
    signatoryTitle: 'Managing Director',
  },
  inclusions:
    'Included: design, supply, installation, testing and commissioning, grid connection support, operation and maintenance during the warranty period.',
  exclusions:
    "Excluded: civil works beyond the mounting structure, utility connection fees, and any upgrade to the customer's existing electrical installation.",
  paymentTerms: {
    standard: '40% with order, 30% on delivery of modules and inverter to site, 30% on commissioning.',
    small: '50% with order, 50% on commissioning.',
    // "50 / 50 for small deals" - the threshold is not given in the documents. null = always standard.
    smallDealMaxNetEgp: null,
    // Client retest 18 Dec 2026: payment terms by Deal Engine category - C&I projects are 70/20/10.
    // A category listed here replaces the standard terms for that category only; every other category
    // keeps the standard terms above (the small-deal rule is unchanged). Editable on Pricing Config >
    // Proposal. The milestone wording follows the standard terms' three milestones.
    byCategory: {
      'On-Grid C&I': '70% with order, 20% on delivery of modules and inverter to site, 10% on commissioning.',
    },
  },
  priceNote: 'Equipment prices are based on supplier quotations current at the date of this proposal.',
  scopes: SCOPE_TEXTS,
  // Developer Note Rev 01, P1: the "Warranty" column of the proposal's option comparison - a short
  // form of the delivery and warranty text below (edit both together on Pricing Config > Proposal).
  warrantySummary: 'Modules 12-yr product / 25-yr performance; inverter 5 yr; workmanship 2 yr',
  // Client retest 18 Dec 2026 (warranty text): the warranty per equipment category. The proposal lists,
  // per option, only the equipment that option actually contains (with the selected brand), so the
  // comparison and the option sections match the BOQ. The texts below are the ones already in the
  // delivery-and-warranty paragraph; battery is EMPTY because no battery warranty has been given - an
  // option with a battery then shows a warning on the Proposal tab and no battery duration is printed.
  // The Price Book holds no warranty data, so nothing is taken per product. Editable on Pricing Config.
  warrantyByEquipment: {
    modules: '12-year product and 25-year linear performance warranty (manufacturer)',
    inverter: '5-year manufacturer warranty, extendable',
    battery: '',
    workmanship: '2 years by Reservia',
  },
  deliveryWarranty: [
    'Delivery and installation: 6 to 8 weeks from order confirmation and advance payment, subject to equipment availability.',
    'Modules: 12-year product and 25-year linear performance warranty (manufacturer). Inverter: 5-year manufacturer warranty, extendable. Installation workmanship: 2 years by Reservia.',
    'Operation and maintenance: included during the workmanship warranty, with two preventive visits a year and remote monitoring.',
  ],
  terms: [
    'This proposal is valid for 14 days from its date. Prices may be revised after that date to reflect supplier quotations and exchange rates.',
    'The design is based on the consumption data and site information provided by the customer. A site survey before contract signature confirms the roof condition, shading and the electrical connection point.',
    "Grid connection and net metering are subject to the distribution company's approval and procedures.",
    'Title to equipment passes on full payment. Risk passes on delivery to site.',
    'Any work outside the scope in section 2 is quoted separately.',
    'This proposal is confidential and prepared for the named customer.',
  ],
});

const clone = v => JSON.parse(JSON.stringify(v));
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);

// Keyed tables a stored config REPLACES rather than merges (their keys are data, not settings).
const REPLACED_KEYS = ['byRegion', 'byRegionUpdatedAt', 'cityRegions', 'byCategory', 'regionAreas'];

/** Deep-merges stored settings over the defaults (unknown keys are dropped). */
function mergeDefaults(defaults, stored) {
  const out = clone(defaults);
  if (!isObj(stored)) return out;
  for (const k of Object.keys(out)) {
    if (stored[k] === undefined) continue;
    if (isObj(out[k]) && isObj(stored[k]) && !REPLACED_KEYS.includes(k)) out[k] = mergeDefaults(out[k], stored[k]);
    else out[k] = clone(stored[k]);
  }
  return out;
}

const engineSettings = config => mergeDefaults(ENGINE_DEFAULTS, config && config.engine);
const proposalSettings = config => mergeDefaults(PROPOSAL_DEFAULTS, config && config.proposal);

/**
 * The payment terms a proposal prints for a category: the category's own terms (e.g. C&I 70/20/10)
 * replace the standard text; the small-deal text and threshold are unchanged.
 */
function paymentTermsFor(settings, category) {
  const pt = (settings && settings.paymentTerms) || {};
  const own = pt.byCategory && pt.byCategory[category];
  return { standard: own || pt.standard, small: pt.small, smallDealMaxNetEgp: pt.smallDealMaxNetEgp ?? null, category: category || null, source: own ? 'category' : 'standard' };
}

function num(name, v, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new ApiError(`${name} must be a number between ${min} and ${max}.`, 400);
  return n;
}
const text = (v, max) => String(v ?? '').trim().slice(0, max);

/** Validates an `engine` patch against the current settings; returns the next settings. */
function validateEngine(patch, current) {
  const next = clone(current);
  if (!isObj(patch)) return next;
  if (patch.mc4) {
    if (patch.mc4.rule !== undefined) {
      if (!['strings', 'modulePairs'].includes(patch.mc4.rule)) throw new ApiError('MC4 rule must be "strings" (strings x 2 + 4) or "modulePairs" (ceil(modules / 2) pairs).', 400);
      next.mc4.rule = patch.mc4.rule;
    }
    if (patch.mc4.unitPriceEgp !== undefined) next.mc4.unitPriceEgp = num('MC4 unit price', patch.mc4.unitPriceEgp, 0, 10000);
  }
  if (patch.accessoriesRateEgpPerKwp !== undefined) {
    next.accessoriesRateEgpPerKwp = patch.accessoriesRateEgpPerKwp === null || patch.accessoriesRateEgpPerKwp === '' ? null : num('Accessories rate', patch.accessoriesRateEgpPerKwp, 0, 10000);
  }
  if (patch.dcAcRatio) {
    for (const k of ['min', 'max', 'flagBelow', 'flagAbove']) if (patch.dcAcRatio[k] !== undefined) next.dcAcRatio[k] = num(`DC/AC ${k}`, patch.dcAcRatio[k], 0.5, 2);
    const r = next.dcAcRatio;
    if (!(r.flagBelow <= r.min && r.min < r.max && r.max <= r.flagAbove)) throw new ApiError('DC/AC limits must satisfy: flag below <= min < max <= flag above.', 400);
  }
  if (patch.acCable !== undefined) {
    if (!isObj(patch.acCable) || !isObj(patch.acCable.groupingFactors)) throw new ApiError('AC cable grouping factors must be given for 1 to 6 parallel runs.', 400);
    const factors = {};
    for (let n = 1; n <= 6; n++) {
      const v = patch.acCable.groupingFactors[n] ?? patch.acCable.groupingFactors[String(n)];
      if (v === undefined || v === null || v === '') throw new ApiError(`The grouping factor for ${n} parallel run${n > 1 ? 's' : ''} is missing - all six values are required.`, 400);
      const f = Number(v);
      if (!Number.isFinite(f) || !(f > 0) || f > 1) throw new ApiError(`The grouping factor for ${n} parallel run${n > 1 ? 's' : ''} must be a positive number no greater than 1.`, 400);
      factors[n] = f;
    }
    const extra = Object.keys(patch.acCable.groupingFactors).filter(k => !['1', '2', '3', '4', '5', '6'].includes(String(k)));
    if (extra.length) throw new ApiError(`Grouping factors are only for 1 to 6 parallel runs (got "${extra.join('", "')}").`, 400);
    next.acCable = { ...(next.acCable || {}), groupingFactors: factors };
  }
  if (patch.yield) {
    if (patch.yield.defaultKwhPerKwp !== undefined) next.yield.defaultKwhPerKwp = num('Default specific yield', patch.yield.defaultKwhPerKwp, 800, 2600);
    if (patch.yield.basis !== undefined) next.yield.basis = text(patch.yield.basis, 300);
    if (patch.yield.quickEstimateKwhPerKwp !== undefined) next.yield.quickEstimateKwhPerKwp = num('Quick-estimate yield', patch.yield.quickEstimateKwhPerKwp, 800, 2600);
    if (isObj(patch.yield.byRegion)) {
      // Region Management (18 Dec 2026): per-region update - only the regions in the patch change (a
      // blank clears that region's own value), so editing one region never touches another.
      const byRegion = { ...(current.yield.byRegion || {}) };
      const updatedAt = { ...(current.yield.byRegionUpdatedAt || {}) };
      const now = new Date().toISOString();
      for (const [region, v] of Object.entries(patch.yield.byRegion)) {
        if (!EGYPT_REGIONS.includes(region)) throw new ApiError(`Unknown Rates region "${region}".`, 400);
        const before = byRegion[region] ?? null;
        if (v === null || v === '') delete byRegion[region];
        else byRegion[region] = num(`Specific yield for ${region}`, v, 800, 2600);
        if ((byRegion[region] ?? null) !== before) updatedAt[region] = now;
      }
      next.yield.byRegion = byRegion;
      next.yield.byRegionUpdatedAt = updatedAt;
    }
  }
  if (patch.discountRate !== undefined) next.discountRate = num('Discount rate', patch.discountRate, 0, 1);
  if (patch.inverterReplacementYear !== undefined) next.inverterReplacementYear = Math.round(num('Inverter replacement year', patch.inverterReplacementYear, 1, 25));
  if (isObj(patch.fxRatesEgp)) {
    for (const c of ['USD', 'EUR', 'CNY']) {
      if (patch.fxRatesEgp[c] === undefined) continue;
      const v = patch.fxRatesEgp[c];
      next.fxRatesEgp[c] = v === null || v === '' ? null : num(`${c} rate`, v, 0.0001, 100000);
    }
  }
  if (isObj(patch.cityRegions)) {
    const table = {};
    for (const [city, region] of Object.entries(patch.cityRegions)) {
      const c = text(city, 80);
      if (!c) continue;
      if (!EGYPT_REGIONS.includes(region)) throw new ApiError(`"${c}": "${region}" is not a Rates matrix region.`, 400);
      table[c] = region;
    }
    next.cityRegions = table;
  }
  if (patch.distanceBands !== undefined) {
    if (!isObj(patch.distanceBands)) throw new ApiError('Distance bands must give the Near and Medium limits in km.', 400);
    const b = { ...DEFAULT_BAND_LIMITS, ...(current.distanceBands || {}) };
    if (patch.distanceBands.nearMaxKm !== undefined) b.nearMaxKm = num('Near band limit (km)', patch.distanceBands.nearMaxKm, 1, 2000);
    if (patch.distanceBands.mediumMaxKm !== undefined) b.mediumMaxKm = num('Medium band limit (km)', patch.distanceBands.mediumMaxKm, 1, 3000);
    if (!(b.nearMaxKm < b.mediumMaxKm)) throw new ApiError('The Near limit must be below the Medium limit.', 400);
    next.distanceBands = b;
  }
  if (patch.regionAreas !== undefined) next.regionAreas = validateRegionAreas(patch.regionAreas, current);
  if (patch.om !== undefined) next.om = validateOm(patch.om, current.om);
  if (patch.optionTemplates !== undefined) next.optionTemplates = validateOptionTemplates(patch.optionTemplates, current.optionTemplates || ENGINE_DEFAULTS.optionTemplates);
  if (patch.twoPhaseEscalation) {
    const t = patch.twoPhaseEscalation;
    if (t.first !== undefined) next.twoPhaseEscalation.first = num('Two-phase escalation, first rate', t.first, 0, 1);
    if (t.years !== undefined) next.twoPhaseEscalation.years = Math.round(num('Two-phase escalation, years', t.years, 1, 24));
    if (t.then !== undefined) next.twoPhaseEscalation.then = num('Two-phase escalation, later rate', t.then, 0, 1);
  }
  return next;
}

/** The equipment categories that carry a warranty line on the proposal (Client retest 18 Dec 2026). */
const WARRANTY_EQUIPMENT = ['modules', 'inverter', 'battery', 'workmanship'];

/** P7 option templates: size percentages (1-150, up to 5) and equipment tiers (name + Price Book module key, optional inverter). */
function validateOptionTemplates(patch, current) {
  const next = clone(current || {});
  if (!isObj(patch)) throw new ApiError('optionTemplates must be an object.', 400);
  if (patch.sizePctOfConsumption !== undefined) {
    if (!Array.isArray(patch.sizePctOfConsumption)) throw new ApiError('Size template percentages must be a list.', 400);
    const list = [...new Set(patch.sizePctOfConsumption.map(v => Math.round(num('Size template percentage', v, 1, 150))))].sort((a, b) => a - b);
    if (list.length > 5) throw new ApiError('At most 5 size template percentages.', 400);
    next.sizePctOfConsumption = list;
  }
  if (patch.equipmentTiers !== undefined) {
    if (!Array.isArray(patch.equipmentTiers)) throw new ApiError('Equipment tiers must be a list.', 400);
    if (patch.equipmentTiers.length > 5) throw new ApiError('At most 5 equipment tiers.', 400);
    next.equipmentTiers = patch.equipmentTiers.map((t, i) => {
      if (!isObj(t)) throw new ApiError(`Equipment tier ${i + 1} is not valid.`, 400);
      const name = text(t.name, 60);
      const pvModuleKey = text(t.pvModuleKey, 200);
      if (!name) throw new ApiError(`Equipment tier ${i + 1} needs a name.`, 400);
      if (!pvModuleKey) throw new ApiError(`Equipment tier "${name}" needs a PV module from the Price Book.`, 400);
      return {
        name,
        pvModuleKey,
        pvModuleModel: text(t.pvModuleModel, 200) || null,
        inverterKey: text(t.inverterKey, 200) || null,
        inverterModel: text(t.inverterModel, 200) || null,
      };
    });
  }
  return next;
}

/** Validates a `proposal` patch (text blocks) against the current settings; returns the next settings. */
/** DE-CR-CAT-01, section 7: the wording of lighting, water heating and budget offers (proposalScopes.js). */
function validateScopeTexts(patch, current, defaults = SCOPE_TEXTS, path = 'scopes') {
  const next = clone(current);
  if (!isObj(patch)) throw new ApiError(`Proposal ${path} must be an object.`, 400);
  for (const [k, def] of Object.entries(defaults)) {
    if (patch[k] === undefined) continue;
    if (Array.isArray(def)) {
      if (!Array.isArray(patch[k]) || patch[k].length > 12) throw new ApiError(`Proposal ${path}.${k} must be a list of at most 12 items.`, 400);
      next[k] = patch[k].map(p => text(p, 800)).filter(Boolean);
      if (k === 'terms' && !next[k].length) throw new ApiError('Terms and conditions need 1 to 12 clauses.', 400);
    } else if (isObj(def)) next[k] = validateScopeTexts(patch[k], next[k], def, `${path}.${k}`);
    else next[k] = text(patch[k], 800);
  }
  return next;
}

function validateProposal(patch, current) {
  const next = clone(current);
  if (!isObj(patch)) return next;
  if (patch.validityDays !== undefined) next.validityDays = Math.round(num('Validity days', patch.validityDays, 1, 120));
  if (patch.senderMailbox !== undefined) next.senderMailbox = text(patch.senderMailbox, 120);
  if (isObj(patch.company)) for (const k of Object.keys(next.company)) if (patch.company[k] !== undefined) next.company[k] = text(patch.company[k], 200);
  for (const k of ['inclusions', 'exclusions', 'priceNote']) if (patch[k] !== undefined) next[k] = text(patch[k], 1500);
  if (patch.scopes !== undefined) next.scopes = validateScopeTexts(patch.scopes, next.scopes);
  if (patch.warrantySummary !== undefined) next.warrantySummary = text(patch.warrantySummary, 200);
  if (isObj(patch.warrantyByEquipment)) {
    for (const k of WARRANTY_EQUIPMENT) if (patch.warrantyByEquipment[k] !== undefined) next.warrantyByEquipment[k] = text(patch.warrantyByEquipment[k], 200);
  }
  if (isObj(patch.paymentTerms)) {
    for (const k of ['standard', 'small']) if (patch.paymentTerms[k] !== undefined) next.paymentTerms[k] = text(patch.paymentTerms[k], 500);
    if (isObj(patch.paymentTerms.byCategory)) {
      const byCategory = {};
      for (const [category, v] of Object.entries(patch.paymentTerms.byCategory)) {
        if (!categoryRegistry.isKnown(category)) throw new ApiError(`Unknown Deal Engine category "${category}" for payment terms.`, 400);
        const t = text(v, 500);
        if (t) byCategory[category] = t; // empty = the category uses the standard terms
      }
      next.paymentTerms.byCategory = byCategory;
    }
    if (patch.paymentTerms.smallDealMaxNetEgp !== undefined) {
      const v = patch.paymentTerms.smallDealMaxNetEgp;
      next.paymentTerms.smallDealMaxNetEgp = v === null || v === '' ? null : num('Small deal threshold', v, 0, 1e9);
    }
  }
  for (const k of ['deliveryWarranty', 'terms']) {
    if (patch[k] === undefined) continue;
    if (!Array.isArray(patch[k])) throw new ApiError(`${k} must be a list of paragraphs.`, 400);
    const list = patch[k].map(p => text(p, 800)).filter(Boolean);
    if (k === 'terms' && (list.length < 1 || list.length > 12)) throw new ApiError('Terms and conditions need 1 to 12 clauses.', 400);
    next[k] = list;
  }
  return next;
}

/**
 * Region Management (18 Dec 2026): a patch of region areas { region: [{ name, distanceKm }] | null }.
 * Only the regions in the patch change; null or [] returns a region to its built-in areas. An area
 * name may appear once across ALL regions (no duplicate areas), and every area needs its distance.
 */
function validateRegionAreas(patch, current) {
  if (!isObj(patch)) throw new ApiError('Region areas must be given per region.', 400);
  const next = clone(current.regionAreas || {});
  for (const [region, list] of Object.entries(patch)) {
    if (!EGYPT_REGIONS.includes(region)) throw new ApiError(`Unknown Rates region "${region}".`, 400);
    if (list === null || (Array.isArray(list) && !list.length)) { delete next[region]; continue; }
    if (!Array.isArray(list)) throw new ApiError(`${region}: the areas must be a list.`, 400);
    if (list.length > 30) throw new ApiError(`${region}: at most 30 areas.`, 400);
    const seen = new Set();
    next[region] = list.map(a => {
      const name = text(a && a.name, 80).replace(/\s+/g, ' ');
      if (!name) throw new ApiError(`${region}: every area needs a name.`, 400);
      if (seen.has(name.toLowerCase())) throw new ApiError(`${region}: "${name}" is listed twice.`, 400);
      seen.add(name.toLowerCase());
      if (a.distanceKm === null || a.distanceKm === undefined || a.distanceKm === '') throw new ApiError(`${region} - ${name}: enter the road distance from Cairo (km).`, 400);
      return { name, distanceKm: Math.round(num(`${region} - ${name}: distance from Cairo (km)`, a.distanceKm, 0, 3000) * 10) / 10 };
    });
  }
  // No area may belong to two regions (the old Sharqia-Ismailia grouping held Dahab - QA 18 Dec 2026).
  const owner = new Map();
  for (const region of EGYPT_REGIONS) {
    for (const a of regionAreas(region, { regionAreas: next })) {
      const k = a.name.toLowerCase();
      if (owner.has(k) && owner.get(k) !== region) throw new ApiError(`"${a.name}" is an area of both ${owner.get(k)} and ${region} - an area belongs to one region.`, 400);
      owner.set(k, region);
    }
  }
  return next;
}

/**
 * C4: the specific yield a revision uses - a per-site override wins, else the region's own configured
 * value, else the region it follows (Giza follows Cairo), else the Egypt default.
 */
function resolveYield(settings, region, override) {
  const pick = regionYieldPick(settings, region);
  if (typeof override === 'number' && override > 0) return { kwhPerKwp: override, source: 'site', regionDefault: pick.kwhPerKwp };
  return { kwhPerKwp: pick.kwhPerKwp, source: pick.source, followsRegion: pick.followsRegion || null, regionDefault: pick.kwhPerKwp };
}
function regionYieldPick(settings, region) {
  const by = (settings.yield && settings.yield.byRegion) || {};
  if (region && by[region]) return { kwhPerKwp: by[region], source: 'region' };
  const from = regionDefinition(region)?.yieldFrom;
  if (from && by[from]) return { kwhPerKwp: by[from], source: 'region', followsRegion: from };
  return { kwhPerKwp: settings.yield.defaultKwhPerKwp, source: 'default' };
}
function regionYield(settings, region) {
  return regionYieldPick(settings, region).kwhPerKwp;
}

/**
 * Region Management (18 Dec 2026): the Pricing Config "Regions & Yield" table - every region with
 * its areas, distances, bands, its yield (own, followed or default) and when it was last changed.
 */
function regionTable(settings) {
  const limits = { ...DEFAULT_BAND_LIMITS, ...(settings.distanceBands || {}) };
  return EGYPT_REGIONS.map(region => {
    const def = regionDefinition(region);
    const areas = regionAreas(region, settings).map(a => ({ ...a, band: def.transportBasis === 'cairo' ? 'Cairo' : distanceBand(a.distanceKm, limits) }));
    const y = regionYieldPick(settings, region);
    return {
      region,
      transportBasis: def.transportBasis,
      installFrom: def.installFrom || null,
      yieldFrom: def.yieldFrom || null,
      areas,
      areasCustomised: !!(settings.regionAreas && settings.regionAreas[region]),
      bands: [...new Set(areas.map(a => a.band).filter(Boolean))],
      yield: { own: settings.yield.byRegion?.[region] ?? null, effective: y.kwhPerKwp, source: y.source, followsRegion: y.followsRegion || null, updatedAt: settings.yield.byRegionUpdatedAt?.[region] || null },
    };
  });
}

/** C26: the Rates region for a city or governorate name from the configured table (case-insensitive). */
function regionForPlace(settings, place) {
  if (!place) return null;
  const p = String(place).trim().toLowerCase();
  const hit = Object.entries(settings.cityRegions || {}).find(([c]) => c.toLowerCase() === p);
  return hit ? hit[1] : null;
}

module.exports = {
  paymentTermsFor,
  regionForPlace,
  RULE_VERSION,
  RULE_VERSION_DATE,
  ENGINE_DEFAULTS,
  PROPOSAL_DEFAULTS,
  engineSettings,
  proposalSettings,
  validateEngine,
  validateProposal,
  resolveYield,
  regionYield,
  regionTable,
  validateRegionAreas,
};
