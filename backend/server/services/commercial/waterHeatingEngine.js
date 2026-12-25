'use strict';

// DE-CR-CAT-01 Rev 03, section 4 - solar water heating: inputs, WC-01 to WC-11, the WB-01 to WB-39
// BOQ lines and the WM-01 to WM-08 yearly O&M lines. Pure: no database, no prices. Defaults come
// from settings.waterHeating / settings.shared (utils/commercial/scopeDefaults.js).

const SHARED_REASON = 'Shared with PV'; // LB-38
const INCLUDED_REASON = 'Included in the unit'; // WB-40
const MIN_CREW = 2; // 4.7: at least two people are needed to lift a packaged unit
const SUMMER_MONTHS = [6, 7, 8];
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

const OPTIONS = {
  systemType: ['packaged', 'central'],
  buildingType: ['Home', 'Hotel', 'Hospital', 'Factory', 'Office', 'School'],
  demandBasis: ['calculated', 'measured'],
  collectorType: ['flat_plate', 'vacuum_tube'],
  backupHeater: ['electric', 'existing', 'heat_pump', 'gas', 'none'],
  roofType: ['flat_concrete', 'steel_sheet', 'tiled', 'ground'],
  waterHardness: ['normal', 'hard', 'unknown'],
  waterPressure: ['roof_tank', 'mains', 'booster'],
  usePattern: ['morning_evening', 'daytime', 'all_day'],
  existingHeaterType: ['none', 'electric', 'gas', 'diesel_boiler', 'gas_boiler', 'heat_pump'],
  powerSupply: ['1-phase', '3-phase', 'none'],
  certificate: ['shamci', 'solar_keymark', 'other', 'none'],
  workingLimits: ['day', 'occupied_hotel', 'night', 'permit_area'],
};

// [code, section, component, unit, price]: `rate:` a 6.1 rate, `unit` the chosen Price Book item,
// `manual` a Price Book part or typed price, `pct` a share of other sections.
const WB = [
  ['WB-01', 'survey', 'Site survey, roof check and water test', 'visit', 'rate:survey_visit'],
  ['WB-02', 'survey', 'System design, pipe drawing and roof load report', 'person-day', 'rate:engineer'],
  ['WB-03', 'solar', 'Packaged solar water heater, with its stand', 'set', 'unit'],
  ['WB-04', 'solar', 'Solar collector', 'pc', 'unit'],
  ['WB-05', 'solar', 'Collector supports, galvanised or stainless', 'm²', 'manual'],
  ['WB-06', 'solar', 'Solar storage tank, insulated', 'L', 'manual'],
  ['WB-07', 'solar', 'Pump station, controller and sensors', 'set', 'manual'],
  ['WB-08', 'safety', 'Temperature and pressure relief valve', 'pc', 'manual'],
  ['WB-09', 'safety', 'Mixing valve, tap water at or below 49°C', 'pc', 'manual'],
  ['WB-10', 'safety', 'Expansion vessel', 'pc', 'manual'],
  ['WB-11', 'safety', 'Antifreeze and heat exchanger', 'set', 'manual'],
  ['WB-12', 'safety', 'Scale treatment and spare tank anode', 'set', 'manual'],
  ['WB-13', 'safety', 'Heat meter, temperature and pressure gauges', 'set', 'manual'],
  ['WB-14', 'pipework', 'Solar loop pipe, collectors to tank and back', 'm', 'manual'],
  ['WB-15', 'pipework', 'Hot water pipe and return loop', 'm', 'manual'],
  ['WB-16', 'pipework', 'Hot water return pump', 'pc', 'manual'],
  ['WB-17', 'pipework', 'Pipe insulation with sun-proof cover', 'm', 'manual'],
  ['WB-18', 'pipework', 'Shut-off valves, check valve, air vents, strainer, joints between unlike metals', 'set', 'manual'],
  ['WB-19', 'pipework', 'Roof bases, waterproofing and pipe openings', 'base', 'rate:roof_base'],
  ['WB-20', 'pipework', 'Backup heater', 'set', 'manual'],
  ['WB-21', 'pipework', 'Connection to the existing heater or boiler', 'lot', 'manual'],
  ['WB-22', 'pipework', 'Power supply, earth-leakage breaker and earthing', 'set', 'manual'],
  ['WB-23', 'pipework', 'Removal of the old heater', 'lot', 'manual'],
  ['WB-24', 'labour', 'Plumber and helper', 'person-day', 'rate:plumber'],
  ['WB-25', 'labour', 'Fitter: supports, collectors, tank', 'person-day', 'rate:fitter'],
  ['WB-26', 'labour', 'Mason: bases, openings, waterproofing', 'person-day', 'rate:mason'],
  ['WB-27', 'labour', 'Electrician: controls, power, earthing', 'person-day', 'rate:electrician'],
  ['WB-28', 'labour', 'Commissioning engineer and technician', 'person-day', 'rate:commissioning_technician'],
  ['WB-29', 'labour', 'Site supervisor and safety', 'person-day', 'rate:supervisor'],
  ['WB-30', 'transport', 'Crane, with driver', 'day', 'rate:crane'],
  ['WB-31', 'transport', 'Roof safety gear, scaffold and tools', 'day', 'rate:scaffold'],
  ['WB-32', 'transport', 'Truck to site', 'trip', 'rate:truck'],
  ['WB-33', 'transport', 'Loading, unloading and breakage cover for glass', 'trip', 'rate:loading'],
  ['WB-34', 'transport', 'Crew travel and vehicle', 'day', 'rate:vehicle'],
  ['WB-35', 'transport', 'Accommodation and meals', 'person-night', 'rate:accommodation'],
  ['WB-36', 'handover', 'Flush, pressure test, fill, vent and balance', 'lot', 'rate:pressure_test'],
  ['WB-37', 'handover', '60°C storage test, as-built drawing, manual and client training', 'lot', 'rate:handover'],
  ['WB-38', 'handover', 'Warranty visits in the first year', 'visit', 'rate:repair_callout'],
  ['WB-39', 'handover', 'Contingency', 'lot', 'pct'],
];

const WM = [
  ['WM-01', 'Service crew: 2 people', 'person-day', 'rate:service_technician'],
  ['WM-02', 'Collector washing: 2 people', 'person-day', 'rate:service_technician'],
  ['WM-03', 'Service vehicle and travel', 'day', 'rate:vehicle'],
  ['WM-04', 'Tank anode, seals, strainer and small parts', 'set', 'manual'],
  ['WM-05', 'Scale removal', 'lot', 'rate:scale_removal'],
  ['WM-06', 'Repair call-outs', 'visit', 'rate:repair_callout'],
  ['WM-07', 'Parts reserve: pump, sensors, controller', 'year', 'pct'],
  ['WM-08', 'Yearly report from the heat meter', 'lot', 'manual'],
];

const priceFields = price => {
  if (price.startsWith('rate:')) return { rateKey: price.slice(5) };
  if (price === 'manual') return { priceSource: 'manual' };
  return {};
};
const templateRow = ([templateCode, section, component, unit, price]) => ({
  templateCode, section, component, customerDescription: component, unit, rateKey: priceFields(price).rateKey || null,
});
const TEMPLATE = WB.map(templateRow);

const num = v => {
  if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const text = v => (typeof v === 'string' ? v.trim() : '');
const yes = v => v === true || v === 'true' || v === 'yes';
const round = (v, dp = 2) => (v === null || !Number.isFinite(v) ? null : Math.round(v * 10 ** dp) / 10 ** dp);
// Guards against 300.00000000000006 / 300 counting as 2.
const ceil = v => (v === null || !Number.isFinite(v) ? null : Math.ceil(v - 1e-9));
/** null as soon as one part is unknown: a quantity nobody can work out stays blank, never 0. */
const calc = (fn, ...values) => (values.some(v => v === null) ? null : fn(...values));
const sum = (...values) => calc((...v) => v.reduce((a, b) => a + b, 0), ...values);

/** The starting values of a new form. Values that depend on the system or building type are left out. */
function DEFAULT_INPUT(settings, region) {
  const s = settings.waterHeating;
  return {
    buildingType: 'Home', demandBasis: 'calculated', otherUseLPerDay: 0, guestsPerRoom: s.guestsPerRoom,
    hotC: s.hotC, coldC: s.coldC, sunKwhM2Day: region?.sun?.value ?? settings.shared.sun.yearlyDefault,
    collectorType: 'flat_plate', collectorEfficiencyPct: s.collectorEfficiencyPct, backupHeater: 'electric',
    roofType: 'flat_concrete', roofLoadChecked: false, pipeToUseM: s.tankToUseM, waterHardness: 'unknown',
    waterPressure: 'roof_tank', usePattern: 'morning_evening', closedMonths: [], existingHeaterType: 'none',
    offSouthDeg: 0, shading: false, lowestNightC: s.lowestNightC, floors: 2, liftAccess: true, powerSupply: '1-phase',
    distanceKm: region?.distanceKm ?? null, workingLimits: 'day', offerOm: false, omYears: 1, clientDoes: {},
  };
}

function calculate(input, { settings, unit = null, region = null, combinedWithPv = false } = {}) {
  const raw = input || {};
  const s = settings.waterHeating;
  const warnings = [];
  const errors = [];
  const warn = (code, message, needsReason = true) => warnings.push({ code, message, needsReason });
  const fail = (field, message) => errors.push({ field, message });
  // Stops "Complete" only; the calculation still runs.
  const incomplete = (field, message) => errors.push({ field, message, completionOnly: true });

  const choice = (field, fallback) => {
    const v = raw[field];
    if (v === undefined || v === null || v === '') return fallback;
    if (OPTIONS[field].includes(v)) return v;
    fail(field, `"${String(v).slice(0, 40)}" is not one of the choices.`);
    return fallback;
  };
  /** A number inside [min, max]; blank takes the fallback; anything else is an error and counts as unknown. */
  const ranged = (field, label, min, max, fallback = null) => {
    const given = raw[field];
    if (given === undefined || given === null || given === '') return fallback;
    const n = num(given);
    if (n === null || n < min || n > max) {
      fail(field, max === Infinity ? `${label} must be ${min} or more.` : `${label} must be between ${min} and ${max}.`);
      return null;
    }
    return n;
  };
  const required = (field, label, min, max, fallback = null) => {
    const v = ranged(field, label, min, max, fallback);
    if (v === null && (raw[field] === undefined || raw[field] === null || raw[field] === '')) fail(field, `Enter ${label.toLowerCase()}.`);
    return v;
  };

  // Demand (WI-01 to WI-07, WC-01)
  const buildingType = choice('buildingType', 'Home');
  const systemType = choice('systemType', buildingType === 'Home' ? 'packaged' : 'central');
  const central = systemType === 'central';
  const demandBasis = choice('demandBasis', 'calculated');
  const measured = demandBasis === 'measured';
  const hotel = buildingType === 'Hotel';

  let persons = null;
  let rooms = null;
  let guestsPerRoom = null;
  let occupancyPct = null;
  let litresPerPerson = null;
  let otherUseLPerDay = null;
  let dailyLitres = null;
  if (measured) {
    dailyLitres = required('measuredLitresPerDay', 'Measured litres per day', 1, Infinity);
  } else {
    if (hotel) {
      rooms = required('rooms', 'Number of rooms', 1, Infinity);
      guestsPerRoom = ranged('guestsPerRoom', 'Guests per room', 1, 20, s.guestsPerRoom);
      persons = calc((a, b) => a * b, rooms, guestsPerRoom);
    } else {
      persons = required('people', buildingType === 'Hospital' ? 'Number of beds' : 'Number of people', 1, Infinity);
    }
    occupancyPct = ranged('occupancyPct', 'Occupancy', 1, 100, hotel ? s.occupancyHotelPct : s.occupancyOtherPct);
    litresPerPerson = ranged('litresPerPerson', 'Litres per person per day', 5, 300, s.litresPerPerson[buildingType]);
    otherUseLPerDay = ranged('otherUseLPerDay', 'Kitchen, laundry or process use', 0, Infinity, 0);
    dailyLitres = calc((p, o, l, extra) => (p * o * l) / 100 + extra, persons, occupancyPct, litresPerPerson, otherUseLPerDay);
  }

  // Temperatures and sun (WI-08 to WI-11)
  const hotC = ranged('hotC', 'Hot water storage temperature', 30, s.maxHotC, s.hotC);
  if (hotC !== null && hotC < s.minCentralHotC) {
    if (central) fail('hotC', `A central system can not store water below ${s.minCentralHotC}°C (Legionella).`);
    else warn('STORAGE_BELOW_60', `Storage below ${s.minCentralHotC}°C carries a Legionella risk.`);
  }
  let coldC = ranged('coldC', 'Cold water temperature', 5, 35, s.coldC);
  if (coldC !== null && hotC !== null && coldC >= hotC) {
    fail('coldC', 'Cold water temperature must be below the storage temperature.');
    coldC = null;
  }
  const sunGiven = raw.sunKwhM2Day !== undefined && raw.sunKwhM2Day !== null && raw.sunKwhM2Day !== '';
  const sun = ranged('sunKwhM2Day', 'Average yearly sun', 2, 8, region?.sun?.value ?? settings.shared.sun.yearlyDefault);
  if (!region?.sun?.entered && (!sunGiven || sun === region?.sun?.value)) warn('SUN_NOT_ENTERED', `Regional sun value not entered: ${sun} kWh/m²/day (Cairo) is used.`, false);
  const solarFractionPct = ranged('solarFractionPct', 'Target solar fraction', 20, 90, central ? s.solarFractionCentralPct : s.solarFractionPackagedPct);
  if (solarFractionPct > 80) warn('TARGET_ABOVE_80', 'A target solar fraction above 80% risks overheating in summer.');
  const efficiencyPct = ranged('collectorEfficiencyPct', 'Collector efficiency', 10, 60, s.collectorEfficiencyPct);
  const heat = calc((l, h, c) => (l / 1000) * (h - c) * s.heatFactor, dailyLitres, hotC, coldC);

  // Equipment (WI-12 to WI-15)
  const collectorType = choice('collectorType', 'flat_plate');
  const attrs = unit?.attrs || {};
  const unitArea = num(attrs.collectorM2) > 0 ? num(attrs.collectorM2) : null;
  const unitTank = num(attrs.tankLitres) > 0 ? num(attrs.tankLitres) : null;
  const unitWeight = num(attrs.emptyWeightKg) > 0 ? num(attrs.emptyWeightKg) : null;
  if (!unit) fail('unitKey', central ? 'Choose a collector model.' : 'Choose a packaged unit model.');
  else {
    if (unitArea === null) fail('unitKey', 'The chosen model has no collector area in the Price Book.');
    if (!central && unitTank === null) fail('unitKey', 'The chosen model has no tank litres in the Price Book.');
    if (unitWeight === null) incomplete('unitKey', 'The chosen model has no empty weight in the Price Book.');
    const own = String(attrs.collectorType || '').toLowerCase();
    if (own && own.includes('vac') !== (collectorType === 'vacuum_tube')) warn('COLLECTOR_TYPE_DIFFERS', `The chosen model is "${attrs.collectorType}", not the collector type selected.`, false);
  }

  // WC-02 to WC-07
  const areaNeeded = calc((h, f, sn, e) => (h * (f / 100)) / (sn * (e / 100)), heat, solarFractionPct, sun, efficiencyPct);
  const units = central ? 0 : calc((l, t) => ceil(l / t), dailyLitres, unitTank);
  const collectors = central ? calc((a, m) => ceil(a / m), areaNeeded, unitArea) : units;
  const area = calc((n, m) => n * m, collectors, unitArea);
  const reached = calc((a, sn, e, h) => (h > 0 ? Math.min(1, (a * sn * (e / 100)) / h) : null), area, sun, efficiencyPct, heat);
  if (reached !== null && reached * 100 < solarFractionPct - 1e-9) {
    warn('SOLAR_FRACTION_BELOW_TARGET', `Solar fraction reached is ${(reached * 100).toFixed(1)}%, below the ${solarFractionPct}% target.`);
  }
  const tankLitres = central ? calc(a => a * s.tankLitresPerM2, area) : calc((n, t) => n * t, units, unitTank);
  const tanks = central ? ceil(ranged('tankCount', 'Number of tanks', 1, 50, 1)) : units;
  const roofArea = calc(a => a * s.roofAreaFactor, area);

  // Site (WI-16 to WI-21)
  const freeRoof = ranged('freeRoofAreaM2', 'Free roof area', 0, Infinity);
  if (freeRoof === null) incomplete('freeRoofAreaM2', 'Enter the free roof area.');
  else if (roofArea !== null && roofArea > freeRoof) warn('ROOF_AREA_SHORT', `The system needs ${round(roofArea)} m² of roof; ${freeRoof} m² is free.`);
  const roofType = choice('roofType', 'flat_concrete');
  const roofLoadChecked = yes(raw.roofLoadChecked);
  if (!roofLoadChecked) {
    if (central) incomplete('roofLoadChecked', 'An engineer must check the roof load before the engineering is complete.');
    else warn('ROOF_LOAD_UNCHECKED', 'The roof load has not been checked by an engineer.');
  }
  const pipeToUse = ranged('pipeToUseM', 'Pipe run, tank to use point', 1, 500, s.tankToUseM);
  const hardness = choice('waterHardness', 'unknown');
  if (hardness === 'unknown') warn('TEST_WATER', 'Water hardness unknown: test the water.', false);
  const pressure = choice('waterPressure', 'roof_tank');
  const pressureBar = ranged('waterPressureBar', 'Water pressure', 0, 30);
  const rated = num(attrs.ratedPressureBar);
  if (!central && unit) {
    if (pressureBar !== null && rated !== null && pressureBar > rated) warn('PRESSURE_ABOVE_RATED', `Water pressure ${pressureBar} bar is above the model's rated ${rated} bar.`);
    else if (pressure !== 'roof_tank' && rated === null) warn('PRESSURE_NOT_RATED', 'The model has no rated pressure: check it suits mains or booster pressure.');
  }

  // Use pattern and existing heater (WI-22 to WI-27)
  const usePattern = choice('usePattern', 'morning_evening');
  if (usePattern === 'daytime') warn('REVIEW_TANK_DAYTIME', 'Daytime use can take a smaller tank: the engineer reviews the tank size.');
  const closedMonths = [...new Set((Array.isArray(raw.closedMonths) ? raw.closedMonths : []).map(num).filter(m => Number.isInteger(m) && m >= 1 && m <= 12))];
  if (closedMonths.some(m => SUMMER_MONTHS.includes(m))) warn('CLOSED_IN_SUMMER', 'Closed or half empty in summer: the system may overheat.');
  const openDays = 365 - closedMonths.reduce((t, m) => t + DAYS_IN_MONTH[m - 1], 0);
  const heatSaved = calc((h, f) => h * f * openDays, heat, reached);

  const backup = choice('backupHeater', 'electric');
  const backupReason = text(raw.backupReason);
  if (backup === 'none') {
    if (!backupReason) fail('backupReason', 'Type why there is no backup heater.');
    else warn('NO_BACKUP', `No backup heater: ${backupReason.slice(0, 200)}`, false);
  }
  const existingType = choice('existingHeaterType', 'none');
  const existingStays = backup === 'existing' || (existingType !== 'none' && yes(raw.existingHeaterStays));
  const defaultEfficiency = existingType === 'electric' ? s.electricHeaterEfficiencyPct
    : ['gas', 'gas_boiler', 'diesel_boiler'].includes(existingType) ? s.boilerEfficiencyPct : null;
  const heaterEfficiency = ranged('existingHeaterEfficiencyPct', 'Existing heater efficiency', 1, 600, defaultEfficiency);

  const price = ranged('tariffPrice', 'Tariff or fuel price', 0, Infinity);
  const electricHeat = existingType === 'electric' || existingType === 'heat_pump';
  const kwhPerUnit = ranged('tariffKwhPerUnit', 'kWh in one unit of fuel', 0.01, 100000, electricHeat ? 1 : null);
  let savings = null;
  if (price !== null) {
    const date = text(raw.tariffDate);
    const source = text(raw.tariffSource);
    if (!date || !source) warn('SAVINGS_NEED_DATE_AND_SOURCE', 'No savings are shown until the price has a date and a source.', false);
    else if (heaterEfficiency === null || kwhPerUnit === null) warn('SAVINGS_NEED_HEATER', 'No savings are shown until the existing heater, its efficiency and the kWh in one unit of its fuel are known.', false);
    else if (heatSaved !== null) {
      const energyKwh = heatSaved / (heaterEfficiency / 100);
      savings = { yearlyEgp: round((energyKwh / kwhPerUnit) * price), energyKwhPerYear: round(energyKwh), price, kwhPerUnit, date, source };
    }
  }

  const returnLoop = raw.returnLoop === undefined || raw.returnLoop === null || raw.returnLoop === '' ? hotel : yes(raw.returnLoop);
  const returnLoopM = returnLoop ? ranged('returnLoopM', 'Return loop length', 0, 5000) : 0;
  if (returnLoop && returnLoopM === null) incomplete('returnLoopM', 'Measure the return loop: its pipe is not in the quantities yet.');

  // Roof, layout and climate (WI-28 to WI-35)
  const collectorsToTank = central ? ranged('collectorsToTankM', 'Pipe run, collectors to tank', 1, 300, s.collectorsToTankM) : 0;
  const offSouth = ranged('offSouthDeg', 'Degrees off south', 0, 180, 0);
  const tiltDeg = ranged('tiltDeg', 'Tilt', 0, 90);
  if (offSouth > s.maxTiltOffSouthDeg) warn('OFF_SOUTH', `Collectors face more than ${s.maxTiltOffSouthDeg}° off south.`);
  if (yes(raw.shading)) warn('SHADING', 'Shading between 9:00 and 15:00: attach a photo of the shading.');
  const lowestNight = ranged('lowestNightC', 'Lowest night temperature', -30, 40, s.lowestNightC);
  const antifreeze = lowestNight !== null && lowestNight < s.antifreezeBelowC;
  if (antifreeze) warn('ANTIFREEZE', `Nights below ${s.antifreezeBelowC}°C: a closed loop with antifreeze is needed.`, false);
  const seaKm = ranged('distanceToSeaKm', 'Distance to the sea', 0, Infinity);
  if (seaKm === null) incomplete('distanceToSeaKm', 'Enter the distance to the sea.');
  const coastal = seaKm !== null && seaKm < settings.shared.coastalKm;
  if (coastal) warn('COASTAL', `Within ${settings.shared.coastalKm} km of the sea: use corrosion-proof supports.`);
  const floors = ranged('floors', 'Building height in floors', 0, 200, 2);
  const liftAccess = raw.liftAccess === undefined || raw.liftAccess === null || raw.liftAccess === '' ? true : yes(raw.liftAccess);
  const tankRoomSpace = central ? ranged('tankRoomSpaceM', 'Tank room free space', 0, 1000) : null;
  const doorWidth = central ? ranged('doorWidthM', 'Door width', 0, 20) : null;
  if (central && (tankRoomSpace === null || doorWidth === null)) incomplete('tankRoomSpaceM', 'Enter the tank room free space and door width.');
  const powerSupply = choice('powerSupply', '1-phase');
  if (powerSupply === 'none') warn('NO_POWER_SUPPLY', 'No power near the tank: add the cable run by hand.', false);

  // Quality, distance, service and scope (WI-36 to WI-42)
  const ownCertificate = String(attrs.certificate || '').toLowerCase();
  const certificate = choice('certificate', ownCertificate.includes('shamci') ? 'shamci' : ownCertificate.includes('keymark') ? 'solar_keymark' : 'none');
  if (certificate === 'none') warn('NO_CERTIFICATE', 'No SHAMCI or Solar Keymark certificate for the chosen product.');
  const heatMeter = raw.heatMeter === undefined || raw.heatMeter === null || raw.heatMeter === '' ? central : yes(raw.heatMeter);
  const distanceKm = ranged('distanceKm', 'Distance from our store', 0, 5000, num(region?.distanceKm));
  if (distanceKm === null) incomplete('distanceKm', 'Enter the distance from our store.');
  const workingLimits = choice('workingLimits', 'day');
  const slow = workingLimits === 'day' ? 1 : settings.shared.slowerWorkFactor;
  const offerOm = yes(raw.offerOm);
  const omYears = offerOm ? ceil(ranged('omYears', 'O&M years', 1, 5, 1)) : null;
  const visits = offerOm ? ceil(ranged('visitsPerYear', 'Service visits a year', 1, 52, central ? s.om.visitsCentral : s.om.visitsPackaged)) : null;
  const clientDoes = raw.clientDoes || {};

  // Labour (4.7)
  const each = central
    ? calc(a => ceil(a * s.centralPersonDaysPerM2 * 0.25 * slow), area)
    : null;
  const perUnit = days => calc(n => n * days * slow, units);
  const trades = central
    ? [each, each, each, each]
    : [perUnit(s.packagedPlumberDays), perUnit(0), perUnit(s.packagedMasonDays), perUnit(s.packagedElectricianDays)];
  const tradeDays = sum(...trades);
  const siteDays = calc(t => ceil(t / (central ? s.centralCrew : Math.max(MIN_CREW, s.packagedCrew))), tradeDays);
  const commissioningDays = central ? ceil(s.commissioningDays * slow) : 0;
  const commissioning = commissioningDays * s.commissioningCrew;
  const supervisor = central ? sum(siteDays, commissioningDays) : 0;
  const personDays = sum(tradeDays, commissioning, supervisor);
  const personNights = distanceKm === null ? null : distanceKm > settings.shared.accommodationAboveKm ? personDays : 0;
  const trucks = central ? calc(a => ceil(a / s.centralM2PerTruck), area) : calc(n => ceil(n / s.packagedUnitsPerTruck), units);
  const crane = central ? 1 : floors > s.craneAboveFloors || !liftAccess ? 1 : 0;

  const loopPipe = calc(m => 2 * m * s.pipeAllowance, collectorsToTank);
  // An unmeasured return loop is left out of the metres (and flagged) rather than blanking the run.
  const hotPipe = calc(m => (m + (returnLoopM ?? 0)) * s.pipeAllowance, pipeToUse);
  const elementKw = num(attrs.elementKw);
  // WB-20: an electric element already in a packaged tank is the suitable heater that exists.
  const newBackup = !existingStays && backup !== 'none' && !(!central && backup === 'electric' && elementKw > 0);
  const backupKw = calc(h => h / s.reheatHours, heat);
  if (!central && backup === 'electric' && elementKw > 0 && units > 0 && backupKw > elementKw * units + 1e-9) {
    warn('ELEMENT_TOO_SMALL', `The tank element gives ${round(elementKw * units)} kW; ${round(backupKw, 1)} kW is needed to cover the full demand.`);
  }

  const qty = {
    'WB-01': central ? 2 : 1,
    'WB-02': central ? calc(a => s.designBaseDays + ceil(a / s.designM2PerExtraDay), area) : 0,
    'WB-03': central ? 0 : units,
    'WB-04': central ? collectors : 0,
    'WB-05': central ? area : 0,
    'WB-06': central ? tankLitres : 0,
    'WB-07': central ? 1 : 0,
    'WB-08': tanks,
    'WB-09': 1,
    'WB-10': central || pressure !== 'roof_tank' ? tanks : 0,
    'WB-11': antifreeze ? 1 : 0,
    'WB-12': hardness === 'hard' ? 1 : 0,
    'WB-13': heatMeter ? 1 : 0,
    'WB-14': loopPipe,
    'WB-15': hotPipe,
    'WB-16': returnLoop ? 1 : 0,
    'WB-17': sum(loopPipe, hotPipe),
    'WB-18': central ? calc((t, n) => t + ceil(n / s.collectorsPerValveSet), tanks, collectors) : tanks,
    'WB-19': central ? calc(a => ceil(a / s.m2PerRoofBase), area) : 1,
    'WB-20': newBackup ? 1 : 0,
    'WB-21': existingStays ? 1 : 0,
    'WB-22': central || backup === 'electric' ? 1 : 0,
    'WB-23': yes(raw.removeOldHeater) ? 1 : 0,
    'WB-24': trades[0],
    'WB-25': trades[1],
    'WB-26': trades[2],
    'WB-27': trades[3],
    'WB-28': commissioning,
    'WB-29': supervisor,
    'WB-30': crane,
    'WB-31': siteDays,
    'WB-32': trucks,
    'WB-33': calc(t => t * 2, trucks),
    'WB-34': siteDays,
    'WB-35': personNights,
    'WB-36': 1,
    'WB-37': 1,
    'WB-38': offerOm ? 0 : central ? s.warrantyVisitsCentral : s.warrantyVisitsPackaged,
    'WB-39': 1,
  };

  const clientLines = { 'WB-19': 'roofBases', 'WB-30': 'crane', 'WB-23': 'removeOldHeater', 'WB-12': 'waterTreatment', 'WB-22': 'powerSupply' };
  const included = [].concat(attrs.safetyIncluded || []).join(',').split(',').map(v => v.trim().toLowerCase());
  const includedLines = { 'WB-08': 'relief_valve', 'WB-09': 'mixing_valve', 'WB-10': 'expansion_vessel' };
  const sharedLines = ['WB-29', 'WB-34', 'WB-35'];
  const notes = {
    'WB-05': coastal ? 'Coastal site: corrosion-proof supports.' : null,
    'WB-07': central && area !== null ? `Size for ${round(area * s.pumpFlowLPerMinPerM2, 1)} L/min.` : null,
    'WB-20': backupKw !== null && newBackup ? `${round(backupKw, 1)} kW covers the full demand.` : null,
    'WB-22': powerSupply === 'none' ? 'No power near the tank: add the cable run by hand.' : null,
  };

  const build = ([templateCode, section, component, unitName, priceKind], quantity) => {
    const line = {
      templateCode, section, component, customerDescription: component, unit: unitName,
      qty: round(quantity), byClient: false, locked: false, zeroCostReason: null, internalNote: notes[templateCode] || null,
      ...priceFields(priceKind),
    };
    if (priceKind === 'unit') {
      // The chosen item is one kind of equipment: the other system type's line never takes its price.
      if (unit?.key && templateCode === (central ? 'WB-04' : 'WB-03')) line.materialItemKey = unit.key;
      else line.priceSource = 'manual';
    }
    return line;
  };
  const lines = WB.map(row => {
    const code = row[0];
    const line = build(row, qty[code]);
    const supplied = line.qty === null || line.qty > 0;
    line.locked = code === 'WB-08' || code === 'WB-09' || (code === 'WB-10' && supplied);
    // Marked whatever the quantity, so the exclusion still prints (boqLineRules reads byClient first).
    if (clientLines[code] && yes(clientDoes[clientLines[code]])) line.byClient = true;
    if (!central && includedLines[code] && included.includes(includedLines[code]) && supplied) line.zeroCostReason = INCLUDED_REASON;
    if (combinedWithPv && sharedLines.includes(code) && supplied) line.zeroCostReason = SHARED_REASON;
    if (code === 'WB-39') Object.assign(line, { contingencyOf: ['pipework', 'labour', 'transport'], contingencyPct: settings.shared.contingencyPct });
    return line;
  });

  let om = null;
  if (offerOm) {
    const crew = s.om.crew;
    const service = central ? calc(v => v * crew, visits) : calc((v, n) => ceil((v * n * crew) / s.om.packagedUnitsPerVisitDay), visits, units);
    const washing = central ? calc(a => s.om.washesPerYear * ceil(a / s.om.m2WashedPerDay) * crew, area) : 0;
    const omQty = {
      'WM-01': service,
      'WM-02': washing,
      'WM-03': sum(calc(v => ceil(v / crew), service), calc(v => ceil(v / crew), washing)),
      'WM-04': tanks,
      'WM-05': hardness === 'hard' ? tanks : 0, // the 6.1 rate is per tank
      'WM-06': central ? s.om.callOutsCentral : s.om.callOutsPackaged,
      'WM-07': 1,
      'WM-08': heatMeter ? 1 : 0,
    };
    om = {
      lines: WM.map(([code, component, unitName, priceKind]) => {
        const line = build([code, 'handover', component, unitName, priceKind], omQty[code]);
        if (code === 'WM-07') Object.assign(line, { contingencyOf: ['solar'], contingencyPct: s.om.partsReservePct });
        return line;
      }),
      tasks: [
        { task: "Controller display, pump running, relief valve dry (client's own staff)", frequency: 'Weekly' },
        { task: 'Leaks, rust, fixings, roof openings', frequency: 'Monthly' },
        { task: 'Insulation, scale, pump flow, tank leaks', frequency: 'Every 3 months' },
        { task: 'Wash collectors, clean strainers, drain sediment from tanks', frequency: 'Twice a year' },
        { task: 'Tank anode, sensors, electrical checks, pump service', frequency: 'Once a year' },
        ...(antifreeze ? [{ task: 'Antifreeze test', frequency: 'Once a year' }] : []),
      ],
      visitsPerYear: visits,
      years: omYears,
      repairHours: null,
      priceShareMin: s.om.priceShareMin,
      priceShareMax: s.om.priceShareMax,
    };
  }

  const r = v => round(v, 4);
  const result = {
    systemType, buildingType, demandBasis,
    persons: r(persons),
    dailyLitres: r(dailyLitres),
    hotC, coldC,
    dailyHeatKwh: r(heat),
    collectorAreaNeededM2: r(areaNeeded),
    units: central ? 0 : units,
    collectors: central ? collectors : 0,
    collectorAreaM2: r(area),
    solarFractionPct: reached === null ? null : r(reached * 100),
    targetSolarFractionPct: solarFractionPct,
    tankLitres: r(tankLitres),
    tankCount: tanks,
    roofAreaM2: r(roofArea),
    waterKg: r(tankLitres), // 1 litre weighs 1 kg
    collectorWeightKg: central ? calc((n, w) => r(n * w), collectors, unitWeight) : null,
    // Central tanks have their own data sheet, so only packaged units have a known filled weight.
    filledWeightKg: central ? null : calc((n, w, t) => r(n * (w + t)), units, unitWeight, unitTank),
    backupKw: r(backupKw),
    heatSavedKwhPerYear: r(heatSaved),
    pumpFlowLPerMin: central ? calc(a => r(a * s.pumpFlowLPerMinPerM2), area) : null,
    siteDays,
    personDays: r(personDays),
    trucks,
    personNights: r(personNights),
    savings,
    clientDoes: Object.keys(clientDoes).filter(k => yes(clientDoes[k])),
    unit: unit ? { key: unit.key ?? null, brand: unit.brand ?? null, model: unit.model ?? null } : null,
    // The values in force, defaults included: the form shows them in fields left untouched.
    applied: {
      systemType, buildingType, demandBasis, guestsPerRoom, occupancyPct, litresPerPerson, otherUseLPerDay, hotC, coldC,
      sunKwhM2Day: sun, solarFractionPct, collectorType, collectorEfficiencyPct: efficiencyPct, backupHeater: backup, roofType,
      pipeToUseM: pipeToUse, waterHardness: hardness, waterPressure: pressure, usePattern, existingHeaterType: existingType,
      existingHeaterEfficiencyPct: heaterEfficiency, returnLoop, collectorsToTankM: central ? collectorsToTank : null,
      offSouthDeg: offSouth, tiltDeg, lowestNightC: lowestNight, floors, liftAccess, tankCount: central ? tanks : null, powerSupply,
      certificate, heatMeter, distanceKm, workingLimits, omYears, visitsPerYear: visits,
    },
  };

  return { result, warnings, errors, lines, om };
}

module.exports = { calculate, TEMPLATE, DEFAULT_INPUT, OPTIONS };
