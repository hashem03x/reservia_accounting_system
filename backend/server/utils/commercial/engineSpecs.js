'use strict';

// Deal Engine - the technical data a Price Book item must carry before the design engines can size
// with it (services/commercial/onGridEngine.js, utilityEngine.js, pumpingEngine.js read these
// `attrs` through priceBookLookup.js). A supplier price-list upload creates a NEW item with its
// rated value only (priceListUploadService.js#confirmUpload) and status PLACEHOLDER, which keeps it
// out of the engine catalogs until the rest is entered on Deal Engine -> Materials. One list, used
// by the Materials editor, the engineering forms (which options are usable) and the calculation's
// error message - so all three always agree on what "complete" means.

const ENGINE_SPECS = {
  'PV Modules': [
    { key: 'pmaxW', label: 'Rated power (Pmax)', unit: 'W', required: true, positive: true },
    { key: 'vmp', label: 'Voltage at max power (Vmp)', unit: 'V', required: true, positive: true },
    { key: 'imp', label: 'Current at max power (Imp)', unit: 'A', required: true, positive: true },
    { key: 'voc', label: 'Open-circuit voltage (Voc)', unit: 'V', required: true, positive: true },
    { key: 'isc', label: 'Short-circuit current (Isc)', unit: 'A', required: true, positive: true },
    // Negative on every crystalline datasheet (e.g. -0.25 %/°C) - the cold-morning string voltage check uses it.
    { key: 'vocTempCoeffPctPerC', label: 'Voc temperature coefficient', unit: '%/°C', required: true, negative: true },
    { key: 'maxDcV', label: 'Maximum system voltage', unit: 'V', required: false, positive: true },
    // A4 technical data (30 Nov 2026): dimensions, informative.
    { key: 'lengthMm', label: 'Length', unit: 'mm', required: false, positive: true },
    { key: 'widthMm', label: 'Width', unit: 'mm', required: false, positive: true },
  ],
  // The on-grid calculation picks the inverter automatically by rating, and checks the string voltage
  // against the DC limits - an inverter without them would be chosen with no voltage check at all.
  'On-Grid Inverter': [
    { key: 'ratedKw', label: 'Rated AC power', unit: 'kW', required: true, positive: true },
    { key: 'maxDcV', label: 'Maximum DC input voltage', unit: 'V', required: true, positive: true },
    { key: 'mpptMaxV', label: 'MPPT voltage range - maximum', unit: 'V', required: true, positive: true },
    { key: 'mpptMinV', label: 'MPPT voltage range - minimum', unit: 'V', required: false, positive: true },
    { key: 'mpptCount', label: 'Number of MPPTs', unit: '', required: false, positive: true },
    { key: 'maxInputCurrentPerMpptA', label: 'Max input current per MPPT', unit: 'A', required: false, positive: true },
  ],
  // services/commercial/boqService.js#resolveOffGridInput sizes with these.
  'Off-Grid Inverter': [
    { key: 'ratedKw', label: 'Rated AC power', unit: 'kW', required: true, positive: true },
    { key: 'batteryVoltageV', label: 'Battery (DC) voltage', unit: 'V', required: false, positive: true },
  ],
  // Hybrid (30 Nov 2026): picked MANUALLY by the engineer (boqService.js#runHybrid) - no sizing rule
  // reads these yet, so they are informative only and never make an item incomplete.
  'Hybrid Inverter': [
    { key: 'ratedKw', label: 'Rated AC power', unit: 'kW', required: false, positive: true },
    { key: 'mpptCount', label: 'Number of MPPTs', unit: '', required: false, positive: true },
    { key: 'maxDcV', label: 'Maximum DC input voltage', unit: 'V', required: false, positive: true },
    { key: 'mpptMinV', label: 'MPPT voltage range - minimum', unit: 'V', required: false, positive: true },
    { key: 'mpptMaxV', label: 'MPPT voltage range - maximum', unit: 'V', required: false, positive: true },
    { key: 'maxInputCurrentPerMpptA', label: 'Max input current per MPPT', unit: 'A', required: false, positive: true },
    { key: 'batteryVoltageV', label: 'Battery (DC) voltage', unit: 'V', required: false, positive: true },
  ],
  'Lithium Batteries': [
    { key: 'voltageV', label: 'Nominal voltage', unit: 'V', required: true, positive: true },
    { key: 'capacityAh', label: 'Capacity', unit: 'Ah', required: true, positive: true },
    { key: 'energyKwh', label: 'Energy', unit: 'kWh', required: false, positive: true },
    { key: 'cycles', label: 'Cycle life', unit: 'cycles', required: false, positive: true },
    { key: 'dodPct', label: 'Depth of discharge', unit: '%', required: false, positive: true },
  ],
  // AC parallel-run sizing (onGridEngine.js#sizeAcCable) uses an AC cable only when it has a size, a
  // RATED CURRENT and a price; without any such item it falls back to the workbook reference table.
  // Optional (not required) so existing uploads/imports keep their status - a cable without a rating
  // is simply never a sizing candidate.
  'AC Cable': [
    { key: 'sizeMm2', label: 'Conductor cross-section', unit: 'mm2', required: false, positive: true },
    { key: 'ampacityA', label: 'Rated current (ampacity, installation basis per datasheet)', unit: 'A', required: false, positive: true },
    { key: 'cores', label: 'Number of cores', unit: '', required: false, positive: true },
    { key: 'outerDiameterMm', label: 'Overall cable diameter', unit: 'mm', required: false, positive: true },
    { key: 'conductor', label: 'Conductor (copper / aluminium)', unit: '', required: false, type: 'text' },
    { key: 'insulation', label: 'Insulation', unit: '', required: false, type: 'text' },
  ],
  'DC Cable': [
    { key: 'sizeMm2', label: 'Conductor cross-section', unit: 'mm2', required: false, positive: true },
    { key: 'cores', label: 'Number of cores', unit: '', required: false, positive: true },
    { key: 'ampacityA', label: 'Rated current', unit: 'A', required: false, positive: true },
    { key: 'conductor', label: 'Conductor (copper / aluminium)', unit: '', required: false, type: 'text' },
    { key: 'insulation', label: 'Insulation', unit: '', required: false, type: 'text' },
  ],
  // One lug set per AC run per end, matched to the selected cable's cross-section.
  'Cable Lug': [
    { key: 'sizeMm2', label: 'For conductor cross-section', unit: 'mm2', required: false, positive: true },
  ],
  // A4: the rated current is what an AUTO breaker line's requirement is matched on (200 A ...);
  // with it the item leaves NEEDS TECHNICAL DATA. Poles and breaking capacity also tell two
  // breakers of the same rating apart (utils/commercial/itemRating.js#isEquivalent).
  'AC Breaker': [
    { key: 'ratingA', label: 'Rated current', unit: 'A', required: true, positive: true },
    { key: 'poles', label: 'Poles', unit: '', required: false, positive: true },
    { key: 'breakingKa', label: 'Breaking capacity', unit: 'kA', required: false, positive: true },
  ],
  // Pumps, motors and drives: the pumping engine selects them from its reference curves and prices
  // them from the Price Book by model - these are informative (kW or HP, voltage, phase, flow, head).
  'Submersible Pump': PUMP_FIELDS(),
  'Pump Motor': PUMP_FIELDS(),
  'Solar Pump Drive': PUMP_FIELDS(),
};

function PUMP_FIELDS() {
  return [
    { key: 'ratedKw', label: 'Rated power', unit: 'kW', required: false, positive: true },
    { key: 'ratedHp', label: 'Rated power', unit: 'HP', required: false, positive: true },
    { key: 'voltageV', label: 'Voltage', unit: 'V', required: false, positive: true },
    { key: 'phase', label: 'Phase', unit: '', required: false, positive: true },
    { key: 'flowM3h', label: 'Flow', unit: 'm3/h', required: false, positive: true },
    { key: 'headM', label: 'Head', unit: 'm', required: false, positive: true },
  ];
}

const isNum = v => typeof v === 'number' && Number.isFinite(v);

/** Labels of the REQUIRED fields that are missing or invalid on `attrs` ([] = the engine can use it). */
function missingSpecs(category, attrs) {
  const fields = ENGINE_SPECS[category];
  if (!fields) return [];
  const a = attrs || {};
  return fields.filter(f => f.required && !validValue(f, a[f.key])).map(f => f.label);
}

function validValue(field, v) {
  if (field.type === 'text') return typeof v === 'string' && v.trim() !== '';
  if (!isNum(v)) return false;
  if (field.positive && !(v > 0)) return false;
  if (field.negative && !(v < 0)) return false;
  return true;
}

/**
 * Checks and normalises an `attrs` patch for one category: numbers only, signs as the field says;
 * blank ('' / null) clears an optional field. Returns { attrs, errors }. Keys outside the spec list
 * are passed through untouched (other categories' data, e.g. a DC cable's sizeMm2).
 */
function cleanSpecPatch(category, patch) {
  const fields = ENGINE_SPECS[category] || [];
  const out = {};
  const errors = [];
  for (const [k, raw] of Object.entries(patch || {})) {
    const field = fields.find(f => f.key === k);
    if (!field) {
      out[k] = raw;
      continue;
    }
    if (raw === '' || raw === null || raw === undefined) {
      if (field.required) errors.push(`${field.label} is required.`);
      else out[k] = null;
      continue;
    }
    if (field.type === 'text') {
      out[k] = String(raw).trim().slice(0, 120);
      continue;
    }
    const v = Number(raw);
    if (!validValue(field, v)) {
      errors.push(`${field.label} must be ${field.negative ? 'a negative number' : 'a positive number'}${field.unit ? ` (${field.unit})` : ''}.`);
      continue;
    }
    out[k] = v;
  }
  return { attrs: out, errors };
}

module.exports = { ENGINE_SPECS, missingSpecs, cleanSpecPatch };
