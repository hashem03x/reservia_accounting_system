'use strict';

// DE-CR-CAT-01 Rev 03, section 3 - solar lighting: inputs LI-01..42, rules LC-01..08, BOQ lines
// LB-01..37 and O&M LM-01..07. Pure: no database and no prices. A blank quantity (null) means it
// cannot be calculated yet, never "none".
const { scopeSettings, regionSun } = require('../../utils/commercial/scopeDefaults');

const EPS = 1e-9;
const COLOUR_TEMPS = [3000, 4000, 5000, 6500];

const ENUMS = {
  areaType: ['internal_road', 'public_road', 'car_park', 'pathway', 'perimeter', 'garden'],
  quantityBasis: ['calculated', 'client'],
  arrangement: ['one_side', 'both_sides', 'staggered', 'area_grid'],
  lightingClass: ['P1', 'P2', 'P3', 'P4', 'P5', 'P6'],
  systemType: ['all_in_one', 'split'],
  mounting: ['new_pole', 'existing_pole', 'wall_bracket'],
  foundationType: ['precast', 'cast', 'client'],
  dust: ['normal', 'heavy'],
  soil: ['sand', 'clay', 'rock', 'filled', 'unknown'],
  buried: ['none', 'marked', 'not_checked'],
  surfaceType: ['none', 'asphalt', 'tiles', 'concrete'],
  poleType: ['galvanised', 'galvanised_painted', 'aluminium', 'client'],
  workingLimits: ['day', 'night', 'permit'],
};
const EXTRAS = {
  motion_sensor: 'Motion sensor',
  remote_monitoring: 'Remote monitoring',
  anti_theft_bolts: 'Anti-theft bolts',
  anti_climb: 'Anti-climb',
};
const DUTIES = ['foundations', 'lifting', 'permits', 'surfaceRepair', 'storage', 'training'];

// templateCode, section, component, customer wording, unit, rate key (null = Price Book, manual or crew mix)
const ROWS = [
  ['LB-01', 'survey', 'Site survey, pole marking and shading check', 'Site survey and design', 'person-day', 'engineer'],
  ['LB-02', 'survey', 'Lighting layout, foundation design and drawings', 'Lighting layout and drawings', 'person-day', 'engineer'],
  ['LB-03', 'survey', 'Soil check', 'Soil check', 'lot', null],
  ['LB-04', 'survey', 'Permits and tracing of buried cables and pipes', 'Permits and tracing of buried services', 'lot', null],
  ['LB-05', 'survey', 'Sample light for client approval (transport only)', 'Sample light for approval', 'pc', 'truck'],
  ['LB-06', 'lights', 'Solar light', 'Solar light', 'pc', null],
  ['LB-07', 'lights', 'Separate panel, battery, controller and box set', 'Panel, battery and controller set', 'pc', null],
  ['LB-08', 'lights', 'Extras: sensor, monitoring, anti-theft bolts', 'Light accessories', 'pc', null],
  ['LB-09', 'lights', 'Cable, conduit and connectors', 'Cable, conduit and connectors', 'm', null],
  ['LB-10', 'poles', 'Pole', 'Light pole', 'pc', null],
  ['LB-11', 'poles', 'Bracket or arm', 'Bracket or arm', 'pc', null],
  ['LB-12', 'poles', 'Anchor bolts, base plate and setting frame', 'Anchor bolts and base plate', 'set', null],
  ['LB-13', 'poles', 'Excavation', 'Excavation', 'm³', 'excavation'],
  ['LB-14', 'poles', 'Concrete, cast on site', 'Concrete foundations', 'm³', 'concrete'],
  ['LB-15', 'poles', 'Reinforcing steel', 'Reinforcing steel', 'kg', 'reinforcing_steel'],
  ['LB-16', 'poles', 'Precast foundation', 'Precast foundations', 'pc', null],
  ['LB-17', 'poles', 'Formwork, conduit bend, backfill and soil removal', 'Backfill and soil removal', 'pole', 'formwork_backfill'],
  ['LB-18', 'poles', 'Surface repair', 'Surface repair', 'm²', 'surface_asphalt'],
  ['LB-19', 'labour', 'Civil crew: 1 mason and 2 helpers', 'Civil works', 'person-day', null],
  ['LB-20', 'labour', 'Erection crew: 2 fitters and 2 helpers', 'Pole and light installation', 'person-day', null],
  ['LB-21', 'labour', 'Electrician', 'Electrical connection', 'person-day', 'electrician'],
  ['LB-22', 'labour', 'Night test crew: 2 people', 'Night testing', 'person-day', 'commissioning_technician'],
  ['LB-23', 'labour', 'Site supervisor and safety', 'Site supervision and safety', 'person-day', 'supervisor'],
  ['LB-24', 'lifting', 'Crane or lifting truck, with driver', 'Lifting', 'day', 'crane'],
  ['LB-25', 'lifting', 'Digger, auger or rock breaker', 'Excavation plant', 'day', 'digger'],
  ['LB-26', 'lifting', 'Generator, mixer, small tools and safety gear', 'Tools and safety equipment', 'day', 'small_tools'],
  ['LB-27', 'transport', 'Supplier to our store, or straight to site', 'Delivery', 'trip', 'truck'],
  ['LB-28', 'transport', 'Truck to site: poles and lights', 'Delivery to site', 'trip', 'truck'],
  ['LB-29', 'transport', 'Loading and unloading', 'Loading and unloading', 'trip', 'loading'],
  ['LB-30', 'transport', 'Crew travel', 'Crew travel', 'round trip', 'crew_travel'],
  ['LB-31', 'transport', 'Vehicle on site', 'Vehicle on site', 'day', 'vehicle'],
  ['LB-32', 'transport', 'Accommodation and meals', 'Accommodation and meals', 'person-night', 'accommodation'],
  ['LB-33', 'transport', 'Storage and guarding', 'Storage and guarding', 'week', 'guarded_store'],
  ['LB-34', 'handover', 'Lux readings, as-built drawing, manual and client training', 'Testing, handover documents and training', 'lot', 'handover'],
  ['LB-35', 'handover', 'Spare lights or batteries', 'Spare parts', 'pc', null],
  ['LB-36', 'handover', 'Warranty visits in the first year', 'Warranty visits in the first year', 'visit', 'repair_callout'],
  ['LB-37', 'handover', 'Contingency', 'Contingency', 'lot', null],
];

// Mixed crews: unit price = sum of (rate x perUnit); blank when any of those rates is blank.
const CREW_MIX = {
  'LB-19': [{ rateKey: 'mason', perUnit: 1 / 3 }, { rateKey: 'helper', perUnit: 2 / 3 }],
  'LB-20': [{ rateKey: 'fitter', perUnit: 0.5 }, { rateKey: 'helper', perUnit: 0.5 }],
};
const CONTINGENCY_OF = ['poles', 'labour', 'lifting', 'transport'];

const TEMPLATE = ROWS.map(([templateCode, section, component, customerDescription, unit, rateKey]) => ({
  templateCode,
  section,
  component,
  customerDescription,
  unit,
  rateKey,
  ...(CREW_MIX[templateCode] ? { rateMix: CREW_MIX[templateCode] } : {}),
  ...(templateCode === 'LB-37' ? { contingencyOf: CONTINGENCY_OF } : {}),
}));

const isBlank = v => v === undefined || v === null || v === '';
const r2 = v => (v === null ? null : Math.round((v + Number.EPSILON) * 100) / 100);
const r1 = v => (v === null ? null : Math.round((v + Number.EPSILON) * 10) / 10);
const r0 = v => (v === null ? null : Math.round(v + EPS));
const ceil = v => (v === null ? null : Math.ceil(v - EPS) + 0); // + 0: never -0
const known = (...v) => v.every(x => typeof x === 'number' && Number.isFinite(x));
const positive = v => {
  const n = isBlank(v) ? NaN : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

function DEFAULT_INPUT(settings = scopeSettings(), region = null) {
  const s = settings.lighting;
  return {
    areaType: 'internal_road', quantityBasis: 'calculated', arrangement: 'one_side', lightingClass: s.defaultClass,
    systemType: 'all_in_one', mounting: 'new_pole',
    hoursFull: s.hoursFull, hoursDimmed: s.hoursDimmed, dimmedPct: s.dimmedPct, autonomyNights: s.autonomyNights,
    foundationType: 'precast', liftingAccess: true, shading: false, extras: [],
    windKmh: s.designWindKmh, hottestAirC: s.hottestAirC, dust: 'normal', soil: 'unknown', highGroundwater: false,
    buried: 'not_checked', surfaceType: 'none', poleType: 'galvanised', colourTempK: 4000,
    distanceKm: region && !isBlank(region.distanceKm) ? region.distanceKm : null,
    workingLimits: 'day', hasPower: true, hasWater: true, hasStore: true,
    offerOm: false, omYears: 1, visitsPerYear: s.om.visitsPerYear, repairHours: s.om.repairHours,
    batteryLifeYears: s.om.batteryLifeYears, batteryReserve: s.om.batteryReserve,
    responsibilities: Object.fromEntries(DUTIES.map(k => [k, 'reservia'])),
    sparePct: s.sparePct, supplierCount: 1, priceDelivered: false, bracketIncluded: false,
  };
}

/** Reads the inputs over their defaults; an invalid value is reported by field and treated as blank. */
function readInput(raw, settings, region) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const def = DEFAULT_INPUT(settings, region);
  const errors = [];
  const fail = (field, message) => errors.push({ field, message });
  const get = k => (isBlank(input[k]) ? def[k] : input[k]);
  const out = {};

  for (const [k, values] of Object.entries(ENUMS)) {
    const v = get(k);
    if (values.includes(v)) out[k] = v;
    else {
      fail(k, `Choose one of: ${values.join(', ')}.`);
      out[k] = def[k];
    }
  }

  const num = (k, { min = -Infinity, max = Infinity, above = null, integer = false } = {}) => {
    const v = get(k);
    if (isBlank(v)) return null;
    const n = Number(v);
    const ok = Number.isFinite(n) && n >= min && n <= max && (above === null || n > above) && (!integer || Number.isInteger(n));
    if (ok) return n;
    const range = above !== null ? `above ${above}` : max === Infinity ? `${min} or more` : `${min} to ${max}`;
    fail(k, `Enter ${integer ? 'a whole number' : 'a number'} ${range}.`);
    return null;
  };
  out.lengthM = num('lengthM', { above: 0 });
  out.areaM2 = num('areaM2', { above: 0 });
  out.widthM = num('widthM', { min: 1, max: 50 });
  out.clientQty = num('clientQty', { min: 1, integer: true });
  out.studyQty = num('studyQty', { min: 1, integer: true });
  out.quantityOverride = num('quantityOverride', { min: 1, integer: true });
  out.mountingHeightM = num('mountingHeightM', { above: 0 });
  out.poleSpacingM = num('poleSpacingM', { above: 0 });
  out.hoursFull = num('hoursFull', { min: 0, max: 14 });
  out.hoursDimmed = num('hoursDimmed', { min: 0, max: 14 });
  out.dimmedPct = num('dimmedPct', { min: 10, max: 100 });
  out.autonomyNights = num('autonomyNights', { min: 1, max: 7, integer: true });
  out.sunKwhM2 = num('sunKwhM2', { min: 1, max: 8 });
  out.seaDistanceKm = num('seaDistanceKm', { min: 0 });
  out.windKmh = num('windKmh', { above: 0 });
  out.hottestAirC = num('hottestAirC', { min: -20, max: 70 });
  out.surfaceM2 = num('surfaceM2', { min: 0 });
  out.armLengthM = num('armLengthM', { min: 0 });
  out.tiltDeg = num('tiltDeg', { min: 0, max: 90 });
  out.foundationLengthM = num('foundationLengthM', { above: 0 });
  out.foundationWidthM = num('foundationWidthM', { above: 0 });
  out.foundationDepthM = num('foundationDepthM', { above: 0 });
  out.distanceKm = num('distanceKm', { min: 0 });
  out.omYears = num('omYears', { min: 1, max: 5, integer: true });
  out.visitsPerYear = num('visitsPerYear', { min: 1, max: 12, integer: true });
  out.repairHours = num('repairHours', { above: 0 });
  out.batteryLifeYears = num('batteryLifeYears', { min: 5, max: 10 });
  out.sparePct = num('sparePct', { min: 0, max: 100 });
  out.supplierCount = num('supplierCount', { min: 1, integer: true });

  const colour = Number(get('colourTempK'));
  out.colourTempK = COLOUR_TEMPS.includes(colour) ? colour : null;
  if (out.colourTempK === null) fail('colourTempK', `Choose one of: ${COLOUR_TEMPS.join(', ')} K.`);

  for (const k of ['liftingAccess', 'shading', 'highGroundwater', 'hasPower', 'hasWater', 'hasStore', 'offerOm', 'batteryReserve', 'priceDelivered', 'bracketIncluded']) {
    out[k] = get(k) === true || get(k) === 'true';
  }
  out.extras = Array.isArray(input.extras) ? Object.keys(EXTRAS).filter(k => input.extras.includes(k)) : [];
  const duties = input.responsibilities || {};
  out.client = Object.fromEntries(DUTIES.map(k => [k, duties[k] === 'client']));
  out.files = Array.isArray(input.files) ? input.files.filter(Boolean) : [];
  out.studyFile = input.studyFile || null;
  out.poleKey = input.poleKey || null;
  out.quantityOverrideReason = String(input.quantityOverrideReason || '').trim();
  return { in: out, errors, fail };
}

function calculate(input, { settings = scopeSettings(), light = null, region = null, combinedWithPv = false } = {}) {
  const s = settings.lighting;
  const shared = settings.shared;
  const { in: v, errors, fail } = readInput(input, settings, region);
  const warnings = [];
  const warn = (code, message, needsReason = true) => warnings.push({ code, message, needsReason });
  const attrs = (light && light.attrs) || {};

  const yard = v.areaType === 'car_park';
  const publicRoad = v.areaType === 'public_road';
  const client = v.quantityBasis === 'client';
  const arrangement = yard ? 'area_grid' : v.arrangement;
  const usesArea = yard || (arrangement === 'area_grid' && v.areaM2 !== null);
  const area = usesArea ? v.areaM2 : known(v.lengthM, v.widthM) ? v.lengthM * v.widthM : null;
  const newPole = v.mounting === 'new_pole';

  // Light data
  const lumens = positive(attrs.lumens);
  const panelWp = positive(attrs.panelWp);
  const batteryWh = positive(attrs.batteryWh);
  const statedW = positive(attrs.inputW);
  const powerAssumed = !!light && statedW === null && lumens !== null;
  const inputW = statedW !== null ? statedW : lumens !== null ? lumens / s.lumensPerWatt : null;
  if (!light) fail('lightKey', 'Choose the light model.');
  else {
    for (const [value, label] of [[lumens, 'lumens'], [panelWp, 'panel Wp'], [batteryWh, 'battery Wh']]) {
      if (value === null) fail('lightKey', `The light model has no ${label}. Add it in the Price Book.`);
    }
  }
  if (powerAssumed) warn('power_assumed', `Power assumed: ${r1(inputW)} W from ${lumens} lm / ${s.lumensPerWatt}.`, false);

  const middle = (a, b) => (positive(a) !== null && positive(b) !== null ? (positive(a) + positive(b)) / 2 : positive(a) || positive(b));
  const height = v.mountingHeightM !== null ? v.mountingHeightM : middle(attrs.heightMinM, attrs.heightMaxM);
  const spacing = v.poleSpacingM !== null ? v.poleSpacingM : middle(attrs.spacingMinM, attrs.spacingMaxM);

  // LC-01 to LC-03
  const classLux = s.classes[v.lightingClass].averageLux;
  const perLight = lumens !== null ? lumens * s.utilisationFactor * s.maintenanceFactor : null;
  const qtyByLight = known(area, perLight) ? ceil((classLux * area) / perLight) : null;
  let qtyBySpacing = null;
  if (arrangement !== 'area_grid' && known(v.lengthM, spacing)) {
    qtyBySpacing = (ceil(v.lengthM / spacing) + 1) * (arrangement === 'both_sides' ? 2 : 1);
  }

  let calculated = null;
  let quantitySource = null;
  if (client) {
    if (v.clientQty === null) fail('clientQty', 'Enter the client quantity (1 or more).');
    calculated = v.clientQty;
    quantitySource = 'client';
  } else if (publicRoad) {
    // 3.2: public roads are designed on classes M or C, so the quantity comes from the study.
    if (v.studyQty === null) fail('studyQty', 'Enter the number of lights from the lighting study.');
    if (!v.studyFile) fail('studyFile', 'Upload the lighting study for a public road.');
    calculated = v.studyQty;
    quantitySource = 'study';
  } else {
    if (usesArea) {
      if (v.areaM2 === null) fail('areaM2', 'Enter the area to light.');
    } else {
      if (v.lengthM === null) fail('lengthM', 'Enter the length.');
      if (v.widthM === null) fail('widthM', 'Enter the width to light (1 to 50 m).');
    }
    const needsSpacing = arrangement !== 'area_grid';
    if (needsSpacing && spacing === null) fail('poleSpacingM', 'Enter the pole spacing.');
    if (qtyByLight !== null && (!needsSpacing || qtyBySpacing !== null)) {
      calculated = Math.max(qtyByLight, qtyBySpacing || 0);
      quantitySource = qtyBySpacing !== null && qtyBySpacing > qtyByLight ? 'spacing' : 'light';
    }
  }
  let N = calculated;
  if (v.quantityOverride !== null) {
    if (!v.quantityOverrideReason) fail('quantityOverrideReason', 'Give a reason for overriding the quantity.');
    else {
      N = v.quantityOverride;
      quantitySource = 'override';
    }
  }
  if ((newPole || v.systemType === 'split') && height === null) fail('mountingHeightM', 'Enter the mounting height.');

  // LC-04 to LC-08
  const avgLux = known(N, area, perLight) ? (N * perLight) / area : null;
  if (avgLux !== null && !publicRoad && avgLux < classLux - EPS) {
    warn('lux_below_class', `Average ${r2(avgLux)} lux is below class ${v.lightingClass} (${classLux} lux).`);
  }
  if (known(v.hoursFull, v.hoursDimmed) && v.hoursFull + v.hoursDimmed > 14) fail('hoursDimmed', 'Full hours plus dimmed hours must be 14 or less.');
  const energy = known(inputW, v.hoursFull, v.hoursDimmed, v.dimmedPct) ? inputW * (v.hoursFull + (v.hoursDimmed * v.dimmedPct) / 100) : null;
  const dod = attrs.batteryChemistry === 'Lead-acid' ? s.dodLeadAcid : s.dodLithium;
  if (light && !attrs.batteryChemistry) warn('chemistry_assumed', 'Battery chemistry is not in the Price Book: LiFePO4 assumed.', false);
  const batteryNeeded = known(energy, v.autonomyNights) ? (energy * v.autonomyNights) / dod : null;
  const nights = known(energy, batteryWh) && energy > 0 ? (batteryWh * dod) / energy : null;
  if (known(nights, v.autonomyNights) && nights < v.autonomyNights - EPS) {
    warn('nights_below_autonomy', `The battery covers ${r1(nights)} night(s), below ${v.autonomyNights}.`);
  }
  if (v.autonomyNights !== null && v.autonomyNights < s.autonomyNights) {
    warn('autonomy_below_minimum', `Autonomy of ${v.autonomyNights} night(s) is below ${s.autonomyNights}.`);
  }
  const regional = region && region.sun ? region.sun : regionSun(settings, region && region.name, 'worst');
  const sun = v.sunKwhM2 !== null ? v.sunKwhM2 : positive(regional.value);
  const sunEntered = v.sunKwhM2 !== null || regional.entered === true;
  if (!sunEntered) warn('sun_regional', `Regional value not entered: worst-month sun ${sun} kWh/m²/day used.`, false);
  const panelNeeded = known(energy, sun) ? (energy * s.panelMargin) / (sun * s.systemEfficiency) : null;
  if (known(panelNeeded, panelWp) && panelWp < panelNeeded - EPS) {
    warn('panel_below_needed', `${r0(panelNeeded)} Wp panel needed, ${panelWp} Wp fitted.`);
  }

  // Site checks
  if (height !== null && ((positive(attrs.heightMinM) && height < attrs.heightMinM) || (positive(attrs.heightMaxM) && height > attrs.heightMaxM))) {
    warn('height_out_of_range', `Mounting height ${height} m is outside the model's range.`);
  }
  if (spacing !== null && positive(attrs.spacingMaxM) && spacing > Number(attrs.spacingMaxM)) {
    warn('spacing_above_max', `Pole spacing ${spacing} m is above the model's maximum of ${attrs.spacingMaxM} m.`);
  }
  if (known(v.hottestAirC) && positive(attrs.maxAirTempC) && v.hottestAirC >= Number(attrs.maxAirTempC)) {
    warn('air_temperature', `Hottest air ${v.hottestAirC} °C is not below the light's maximum of ${attrs.maxAirTempC} °C.`);
  }
  if (light && positive(attrs.colourTempK) && Number(attrs.colourTempK) !== v.colourTempK) {
    warn('colour_temperature', `The model is listed at ${attrs.colourTempK} K, not ${v.colourTempK} K.`);
  }
  if (v.windKmh !== null && v.windKmh > s.designWindKmh) {
    warn('wind_above_design', `Wind ${v.windKmh} km/h is above ${s.designWindKmh}: the structural engineer confirms pole and foundation.`);
  }
  if (v.shading) warn('shading', 'Shaded poles: a shaded all-in-one light will not recharge fully.');
  if (!v.liftingAccess) warn('installation_method', 'No lifting access: check installation method.', false);
  if (v.distanceKm === null) fail('distanceKm', 'Enter the distance from our store.');
  if (v.seaDistanceKm === null) fail('seaDistanceKm', 'Enter the distance to the sea.');
  const coastal = v.seaDistanceKm !== null && v.seaDistanceKm < shared.coastalKm;
  if (coastal) warn('coastal', `Coastal site: paint coat over the galvanising and a yearly rust check.`, false);

  // Poles and foundation
  const P = !newPole ? 0 : N;
  const row = height === null ? null : s.foundations.find(f => height <= f.maxHeightM + EPS) || null;
  const typed = [v.foundationLengthM, v.foundationWidthM, v.foundationDepthM];
  let size = row ? { lengthM: row.lengthM, widthM: row.widthM, depthM: row.depthM, bolts: row.bolts } : null;
  if (typed.every(x => x !== null)) {
    size = { lengthM: typed[0], widthM: typed[1], depthM: typed[2], bolts: (input && input.anchorBolts) || (row ? row.bolts : 'By engineer') };
  } else if (typed.some(x => x !== null)) {
    fail('foundationLengthM', 'Enter length, width and depth of the foundation, or none of them.');
  }
  if (newPole && height !== null && !size) fail('foundationLengthM', 'Above the foundation table: the engineer types the size.');
  if (newPole && row && row === s.foundations[s.foundations.length - 1]) warn('bolts_by_engineer', 'The engineer gives the anchor bolt count for this height.', false);
  if (publicRoad && newPole && !v.files.length) warn('drawing_required', 'A drawing is required before release on a public site.', false);
  const volume = size ? size.lengthM * size.widthM * size.depthM : null;

  // Labour (3.5 D): a crew works whole days.
  const byClientCivil = newPole && (v.client.foundations || v.foundationType === 'client');
  const slower = v.workingLimits === 'day' ? 1 : shared.slowerWorkFactor;
  const testNights = N === null ? null : ceil(N / s.lightsTestedPerNight);
  const erectionDays = N === null ? null : ceil(N / s.lightsPerDay);
  const split = v.systemType === 'split';

  /** Every quantity that moves with the foundation type, so both types can be shown side by side. */
  const site = (type, clientCivil) => {
    const civilDays = P === null ? null : ceil(P / (type === 'precast' ? s.foundationsPerDayPrecast : s.foundationsPerDayCast));
    const ownCivil = clientCivil ? 0 : civilDays;
    const have = known(ownCivil, erectionDays, testNights);
    const civilPd = civilDays === null ? null : r2(civilDays * s.civilCrew * slower);
    const erectionPd = erectionDays === null ? null : r2(erectionDays * s.erectionCrew * slower);
    const electricianPd = N === null ? null : split ? r2(erectionDays * slower) : 0;
    const testPd = testNights === null ? null : r2(testNights * s.testCrew * slower);
    const supervisorPd = have ? r2((ownCivil + erectionDays + testNights) * slower) : null;
    const labour = have && civilPd !== null ? r2((clientCivil ? 0 : civilPd) + erectionPd + electricianPd + testPd + supervisorPd) : null;
    const siteDays = have ? ownCivil + erectionDays + testNights : null;
    return {
      type, civilDays, ownCivil, civilPd, erectionPd, electricianPd, testPd, supervisorPd, labour, siteDays,
      toolDays: known(ownCivil, erectionDays) ? ownCivil + erectionDays : null,
      // Concrete must set before the poles stand, so a cast foundation costs a second trip.
      crewTrips: N === null ? null : type !== 'precast' && !clientCivil && P > 0 ? 2 : 1,
      nights: v.distanceKm === null || labour === null ? null : v.distanceKm > shared.accommodationAboveKm ? labour : 0,
    };
  };
  const chosen = site(v.foundationType, byClientCivil);
  const precast = v.foundationType === 'precast';
  const truckTrips = N === null ? null : ceil((P || N) / s.polesPerTruck);
  const craneDays = erectionDays;
  const siteWeeks = chosen.siteDays === null ? null : ceil(chosen.siteDays / shared.siteDaysPerWeek);
  const excavation = P === null ? null : P === 0 ? 0 : volume === null ? null : P * volume;
  const times = (x, f) => (x === null ? null : x * f);

  // BOQ lines
  const lines = [];
  const add = (code, qty, extra = {}) => {
    const t = TEMPLATE.find(x => x.templateCode === code);
    const line = { ...t, qty, byClient: false, locked: false, ...extra };
    if (line.rateKey === null) {
      delete line.rateKey;
      if (!line.materialItemKey && !line.rateMix && !line.contingencyOf) line.priceSource = 'manual';
    }
    if (line.materialItemKey === null) delete line.materialItemKey;
    lines.push(line);
  };
  const book = key => (key ? { materialItemKey: key } : { priceSource: 'manual' });
  const lightKey = (light && light.key) || null;
  const lightName = light ? [light.brand, light.model].filter(Boolean).join(' ') : '';

  add('LB-01', N === null ? null : ceil(N / s.surveyLightsPerDay));
  add('LB-02', N === null ? null : s.designBaseDays + ceil(N / s.designLightsPerExtraDay));
  const poorSoil = v.soil === 'filled' || v.soil === 'unknown';
  add('LB-03', newPole && poorSoil && height !== null && height >= s.soilCheckFromHeightM ? 1 : 0);
  add('LB-04', publicRoad || v.buried === 'not_checked' ? 1 : 0, { byClient: v.client.permits });
  add('LB-05', N === null ? null : N >= s.sampleFromLights ? 1 : 0, { internalNote: 'Transport of the sample only: the light is installed later as one of the N lights.' });

  add('LB-06', N, { ...book(lightKey), customerDescription: lightName ? `Solar light ${lightName}` : 'Solar light', brandModel: lightName || undefined });
  add('LB-07', split ? N : 0);
  if (v.extras.length) {
    for (const key of v.extras) add('LB-08', N, { component: `Extra: ${EXTRAS[key].toLowerCase()}`, customerDescription: EXTRAS[key] });
  } else add('LB-08', 0);
  add('LB-09', !split ? 0 : known(N, height) ? r2(N * (height + s.splitCableExtraM)) : null);

  const poleByClient = v.poleType === 'client';
  const poleWords = { galvanised: 'galvanised steel', galvanised_painted: 'galvanised and painted steel', aluminium: 'aluminium', client: 'supplied by the client' };
  add('LB-10', P, {
    ...book(v.poleKey),
    customerDescription: `Light pole${height === null ? '' : ` ${height} m`}, ${poleWords[v.poleType]}`,
    byClient: poleByClient,
    ...(coastal ? { internalNote: 'Coastal site: add a paint coat over the galvanising.' } : {}),
  });
  add('LB-11', v.bracketIncluded ? 0 : N, { byClient: poleByClient, ...(v.bracketIncluded ? { internalNote: 'Included with the pole.' } : {}) });
  add('LB-12', P, size ? { internalNote: `Anchor bolts ${size.bolts}.` } : {});
  const civil = { byClient: byClientCivil };
  add('LB-13', r2(excavation), civil);
  add('LB-14', precast ? 0 : r2(times(excavation, s.concreteAllowance)), civil);
  add('LB-15', precast ? 0 : r0(times(excavation, s.steelKgPerM3)), civil);
  add('LB-16', precast ? P : 0, civil);
  add('LB-17', P, civil);
  const surface = v.surfaceType !== 'none';
  if (surface && v.surfaceM2 === null) fail('surfaceM2', 'Enter the surface area to repair.');
  add('LB-18', surface ? v.surfaceM2 : 0, { ...(surface ? { rateKey: `surface_${v.surfaceType}` } : {}), byClient: surface && v.client.surfaceRepair });

  add('LB-19', chosen.civilPd, civil);
  add('LB-20', chosen.erectionPd);
  add('LB-21', chosen.electricianPd);
  add('LB-22', chosen.testPd);
  const sharedCost = combinedWithPv ? { zeroCostReason: 'Shared with PV' } : {};
  add('LB-23', chosen.supervisorPd, sharedCost);

  add('LB-24', craneDays, { byClient: v.client.lifting });
  const rock = v.soil === 'rock';
  add('LB-25', P === null ? null : P >= s.diggerFromPoles || rock ? chosen.civilDays : 0, { ...civil, ...(rock ? { rateKey: 'rock_breaker', customerDescription: 'Rock breaking plant' } : {}) });
  add('LB-26', chosen.toolDays, v.hasPower ? {} : {
    rateKey: null,
    rateMix: [{ rateKey: 'small_tools', perUnit: 1 }, { rateKey: 'generator', perUnit: 1 }],
    internalNote: 'No power on site: a generator is included.',
  });

  add('LB-27', v.priceDelivered ? 0 : v.supplierCount);
  add('LB-28', truckTrips);
  add('LB-29', times(truckTrips, 2));
  add('LB-30', chosen.crewTrips, sharedCost);
  add('LB-31', chosen.siteDays, sharedCost);
  add('LB-32', chosen.nights, sharedCost);
  add('LB-33', v.client.storage || !v.hasStore ? siteWeeks : 0, { byClient: v.client.storage, ...sharedCost });

  add('LB-34', 1, v.client.training ? { component: 'Lux readings, as-built drawing and manual', customerDescription: 'Testing and handover documents' } : {});
  add('LB-35', N === null || v.sparePct === null ? null : ceil((N * v.sparePct) / 100), book(lightKey));
  add('LB-36', v.offerOm ? 0 : s.warrantyVisits);
  add('LB-37', 1, { contingencyPct: shared.contingencyPct });

  // Lines outside the template that an input asks for.
  const extraLine = (templateCode, section, component, extra = {}) =>
    lines.push({ templateCode, section, component, customerDescription: component, unit: 'lot', qty: 1, priceSource: 'manual', byClient: false, locked: false, ...extra });
  if (v.highGroundwater && newPole) {
    extraLine('LI-28-PUMP', 'poles', 'Pumping out groundwater', civil);
    extraLine('LI-28-CEMENT', 'poles', 'Sulphate-resistant cement', civil);
  }
  if (!v.hasWater) extraLine('LI-37-WATER', 'lifting', 'Water tank for site works');
  if (v.client.training) extraLine('LI-42-TRAINING', 'handover', 'Client training', { byClient: true });

  // 3.7 O&M
  let om = null;
  if (v.offerOm) {
    const visits = v.visitsPerYear === null ? null : v.visitsPerYear * (v.dust === 'heavy' ? 2 : 1);
    const serviceDays = N === null ? null : ceil(N / s.om.lightsServicedPerDay);
    const crewDays = known(visits, serviceDays) ? visits * serviceDays : null;
    const lift = height === null ? null : height > s.om.liftAboveHeightM ? crewDays : 0;
    const batteries = !v.batteryReserve ? 0 : known(N, v.batteryLifeYears) ? r2(N / v.batteryLifeYears) : null;
    const line = (templateCode, component, unit, qty, extra) => ({ templateCode, section: 'handover', component, customerDescription: component, unit, qty, byClient: false, locked: false, ...extra });
    om = {
      lines: [
        line('LM-01', 'Service crew: 2 people', 'person-day', times(crewDays, s.om.crew), { rateKey: 'service_technician' }),
        line('LM-02', 'Vehicle and travel', 'day', crewDays, { rateKey: 'vehicle' }),
        line('LM-03', 'Lift or ladder truck', 'day', lift, { rateKey: 'crane' }),
        line('LM-04', 'Water, cleaning and small parts', 'light-visit', known(N, visits) ? N * visits : null, { rateKey: 'cleaning_materials' }),
        line('LM-05', 'Repair call-outs', 'visit', serviceDays, { rateKey: 'repair_callout' }),
        line('LM-06', 'Battery reserve', 'pc', batteries, {
          priceSource: 'manual',
          ...(v.batteryReserve ? {} : { customerDescription: 'Battery replacement is charged separately' }),
        }),
        line('LM-07', 'Yearly report with a night test', 'lot', 1, { rateKey: 'night_test' }),
      ],
      tasks: [
        { task: 'Wash the panel, check that nothing shades it', frequency: 'Every visit' },
        { task: 'Night check: lamp, dimming, sensor, hours run', frequency: 'Every visit' },
        { task: 'Controller, connectors and seals', frequency: 'Twice a year' },
        { task: 'Bolts, brackets, tilt, rust and foundation cracks', frequency: coastal ? 'Twice a year' : 'Once a year' },
        { task: 'Battery capacity test on a sample of 5%', frequency: 'Once a year' },
        { task: 'Battery replacement', frequency: 'Every 5 to 10 years' },
      ],
      visitsPerYear: visits,
      years: v.omYears,
      repairHours: v.repairHours,
    };
  }

  // Precast against cast on site, for the same job done by Reservia.
  const option = type => {
    const o = site(type, false);
    return { type, civilPersonDays: o.civilPd, supervisorPersonDays: o.supervisorPd, labourPersonDays: o.labour, crewTrips: o.crewTrips, accommodationNights: o.nights };
  };

  const result = {
    // What applies where nothing was typed (Pricing Config values), for the form to prefill.
    defaults: DEFAULT_INPUT(settings, region),
    quantity: N,
    quantitySource,
    qtyByLight,
    qtyBySpacing,
    areaM2: r2(area),
    classLux,
    avgLux: r2(avgLux),
    inputW: r2(inputW),
    powerAssumed,
    energyWh: r0(energy),
    batteryNeededWh: r0(batteryNeeded),
    batteryWh,
    nightsCovered: r1(nights),
    panelNeededWp: r0(panelNeeded),
    panelWp,
    sunKwhM2: sun,
    sunEntered,
    mountingHeightM: height,
    poleSpacingM: spacing,
    poles: P,
    foundation: newPole && size ? { ...size, volumeM3: Math.round(volume * 1000) / 1000 } : null,
    coastal,
    distanceKm: v.distanceKm,
    civilDays: chosen.civilDays,
    erectionDays,
    testNights,
    labourPersonDays: chosen.labour,
    craneDays,
    truckTrips,
    crewTrips: chosen.crewTrips,
    accommodationNights: chosen.nights,
    lightsPerDay: s.lightsPerDay,
    spareCapacity: N === null ? null : { truckLights: truckTrips * s.polesPerTruck - (P || N), craneLights: erectionDays * s.lightsPerDay - N },
    foundationOptions: newPole && N !== null ? [option('precast'), option('cast')] : [],
  };

  return { result, warnings, errors, lines, om };
}

module.exports = { calculate, TEMPLATE, DEFAULT_INPUT, EXTRAS };
