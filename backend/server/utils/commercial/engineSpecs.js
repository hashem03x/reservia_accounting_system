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
  // DE-CR-CAT-01 Rev 03, PB-01 to PB-05. `needed`: the lighting / water calculations read it. Never
  // `required`: an item with nothing entered stays usable on a BOQ by hand (PB-03 keeps old items).
  'Solar Light': [
    num('lumens', 'Lumens', 'lm', true),
    num('inputW', 'Input power', 'W', true),
    num('panelWp', 'Panel', 'Wp', true),
    num('batteryWh', 'Battery', 'Wh', true),
    { key: 'batteryChemistry', label: 'Battery chemistry', unit: '', type: 'choice', options: ['LiFePO4', 'Lead-acid'], needed: true },
    num('colourTempK', 'Colour temperature', 'K'),
    text('ipRating', 'IP rating'),
    text('ikRating', 'IK rating'),
    num('heightMinM', 'Mounting height, minimum', 'm', true),
    num('heightMaxM', 'Mounting height, maximum', 'm', true),
    num('spacingMinM', 'Spacing, minimum', 'm', true),
    num('spacingMaxM', 'Spacing, maximum', 'm', true),
    num('maxAirTempC', 'Maximum air temperature', '°C', true),
    num('warrantyYears', 'Warranty', 'years', true),
    num('batteryWarrantyYears', 'Battery warranty', 'years'),
    num('nominalW', 'Nominal watts (label only)', 'W'),
  ],
  'Pole and Bracket': [
    num('heightM', 'Height', 'm', true),
    text('material', 'Material'),
    text('coating', 'Coating'),
    text('basePlateMm', 'Base plate size (mm)'),
    num('armLengthM', 'Arm length', 'm'),
  ],
  'Solar Water Heater': [
    num('tankLitres', 'Tank', 'L', true),
    num('collectorM2', 'Collector area', 'm2', true),
    text('collectorType', 'Collector type'),
    num('emptyWeightKg', 'Empty weight', 'kg', true),
    num('ratedPressureBar', 'Rated pressure', 'bar'),
    num('elementKw', 'Electric element', 'kW'),
    { key: 'safetyIncluded', label: 'Safety parts included', unit: '', type: 'list', options: ['relief_valve', 'mixing_valve', 'expansion_vessel'], needed: true },
    num('warrantyYears', 'Warranty', 'years', true),
    num('collectorWarrantyYears', 'Collector warranty', 'years'),
  ],
  'Solar Collector': [
    num('collectorM2', 'Collector area', 'm2', true),
    text('collectorType', 'Collector type'),
    num('efficiencyPct', 'Efficiency', '%'),
    num('emptyWeightKg', 'Empty weight', 'kg', true),
    text('certificate', 'Test certificate (file name or reference)'),
    num('warrantyYears', 'Warranty', 'years', true),
  ],
  'Hot Water Part': [
    { key: 'partType', label: 'Part type', unit: '', type: 'choice', options: ['tank', 'pump_station', 'valve', 'vessel', 'pipe', 'heater'], needed: true },
    num('size', 'Size', '', true),
    text('sizeUnit', 'Size unit'),
  ],
};

function num(key, label, unit, needed = false) {
  return { key, label, unit, required: false, positive: true, needed };
}
function text(key, label) {
  return { key, label, unit: '', required: false, type: 'text' };
}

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

/** Labels of the data a calculation reads that is not entered. Information only: never blocks use by hand. */
function neededSpecs(category, attrs) {
  const a = attrs || {};
  return (ENGINE_SPECS[category] || []).filter(f => f.needed && !validValue(f, a[f.key])).map(f => f.label);
}

/** Nothing is left to enter for the engines: what a PLACEHOLDER item needs to become Available. */
const completeSpecs = (category, attrs) => !!ENGINE_SPECS[category] && !missingSpecs(category, attrs).length && !neededSpecs(category, attrs).length;

const optionOf = (field, v) => field.options.find(o => o.toLowerCase().replace(/[^a-z0-9]/g, '') === String(v).toLowerCase().replace(/[^a-z0-9]/g, '')) || null;

/** "relief valve; mixing_valve" or an array -> known options, or null when one is not known. "none" = []. */
function listValue(field, raw) {
  const parts = (Array.isArray(raw) ? raw : String(raw).split(/[;,|+]/)).map(s => String(s).trim()).filter(s => s && s.toLowerCase() !== 'none');
  const found = parts.map(s => optionOf(field, s));
  return found.includes(null) ? null : [...new Set(found)];
}

function validValue(field, v) {
  if (field.type === 'text') return typeof v === 'string' && v.trim() !== '';
  if (field.type === 'choice') return field.options.includes(v);
  if (field.type === 'list') return Array.isArray(v);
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
    if (field.type === 'choice' || field.type === 'list') {
      const value = field.type === 'choice' ? optionOf(field, raw) : listValue(field, raw);
      if (value === null) errors.push(`${field.label} must be one of: ${field.options.join(', ')}.`);
      else out[k] = value;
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

module.exports = { ENGINE_SPECS, missingSpecs, neededSpecs, completeSpecs, cleanSpecPatch };
