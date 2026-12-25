'use strict';

// DE-CR-CAT-01 Rev 03 - every default the change request gives for solar lighting, solar water heating
// and the work around them (3.1-3.7, 4.2-4.8, 5.2, 6.1, 10). Editable on Pricing Config: stored sparse
// in the configuration's `scopes` block, merged over these on read. Most are PROPOSAL values that
// Reservia's engineers still confirm (section 10).
//
// Kept apart from the PV `engine` block on purpose: PV revisions record the engine settings they were
// calculated with, and these never apply to them.
const ApiError = require('../apiError');
const { EGYPT_REGIONS, canonicalRegion } = require('./regions');

const CAIRO = 'Cairo - 10th of Ramadan';

const SCOPE_DEFAULTS = Object.freeze({
  shared: {
    quoteFileAboveEgp: 50000, // 5.2: a line above this with no quote file is flagged to the approver
    accommodationAboveKm: 100,
    siteDaysPerWeek: 6, // turns site days into guarded-store weeks (LB-33)
    slowerWorkFactor: 1.25, // labour, for night / permit / occupied sites
    contingencyPct: 0.05,
    coastalKm: 1.6,
    // PB-08: the two sun columns of the region table, kWh/m2/day. A region without a value falls back
    // to Cairo and is flagged "regional value not entered".
    sun: { worstMonthDefault: 3.4, yearlyDefault: 5.1, worstMonthByRegion: { [CAIRO]: 3.4 }, yearlyByRegion: { [CAIRO]: 5.1 } },
  },
  lighting: {
    defaultClass: 'P3',
    classes: {
      P1: { averageLux: 15, minimumLux: 3 }, P2: { averageLux: 10, minimumLux: 2 }, P3: { averageLux: 7.5, minimumLux: 1.5 },
      P4: { averageLux: 5, minimumLux: 1 }, P5: { averageLux: 3, minimumLux: 0.6 }, P6: { averageLux: 2, minimumLux: 0.4 },
    },
    utilisationFactor: 0.4,
    maintenanceFactor: 0.8,
    lumensPerWatt: 160,
    hoursFull: 5,
    hoursDimmed: 8,
    dimmedPct: 30,
    autonomyNights: 3,
    dodLithium: 0.8,
    dodLeadAcid: 0.5,
    panelMargin: 1.3,
    systemEfficiency: 0.75,
    designWindKmh: 150,
    hottestAirC: 45,
    // Pole height -> pit size and bolts (table in 3.5). The last row needs an engineer's bolt count.
    foundations: [
      { maxHeightM: 6, lengthM: 0.4, widthM: 0.4, depthM: 0.6, bolts: '4 x M16' },
      { maxHeightM: 8, lengthM: 0.6, widthM: 0.6, depthM: 1.0, bolts: '4 x M18' },
      { maxHeightM: 10, lengthM: 1.0, widthM: 1.0, depthM: 1.5, bolts: '6 or more, by engineer' },
    ],
    surveyLightsPerDay: 50,
    designBaseDays: 2,
    designLightsPerExtraDay: 100,
    soilCheckFromHeightM: 8,
    sampleFromLights: 20,
    splitCableExtraM: 2,
    concreteAllowance: 1.05,
    steelKgPerM3: 60,
    foundationsPerDayCast: 6,
    foundationsPerDayPrecast: 12,
    civilCrew: 3,
    lightsPerDay: 12,
    erectionCrew: 4,
    lightsTestedPerNight: 50,
    testCrew: 2,
    diggerFromPoles: 20,
    polesPerTruck: 24,
    sparePct: 0,
    warrantyVisits: 2,
    om: { visitsPerYear: 4, repairHours: 72, batteryLifeYears: 5, lightsServicedPerDay: 25, crew: 2, liftAboveHeightM: 6, batteryReserve: true, priceShareMin: 0.01, priceShareMax: 0.05 },
  },
  waterHeating: {
    litresPerPerson: { Home: 50, Hotel: 90, Hospital: 160, Factory: 22, Office: 22, School: 15 },
    guestsPerRoom: 2,
    occupancyHotelPct: 70,
    occupancyOtherPct: 100,
    hotC: 60,
    minCentralHotC: 60,
    maxHotC: 85,
    coldC: 20,
    solarFractionPackagedPct: 70,
    solarFractionCentralPct: 60,
    collectorEfficiencyPct: 45,
    heatFactor: 1.163,
    tankLitresPerM2: 40,
    roofAreaFactor: 2,
    reheatHours: 6,
    pumpFlowLPerMinPerM2: 0.3,
    tankToUseM: 15,
    collectorsToTankM: 30,
    pipeAllowance: 1.1,
    lowestNightC: 5,
    antifreezeBelowC: 3,
    maxTiltOffSouthDeg: 45,
    craneAboveFloors: 3,
    electricHeaterEfficiencyPct: 90,
    boilerEfficiencyPct: 80,
    designBaseDays: 3,
    designM2PerExtraDay: 100,
    collectorsPerValveSet: 20,
    m2PerRoofBase: 4,
    packagedPlumberDays: 2,
    packagedMasonDays: 0.5,
    packagedElectricianDays: 0.5,
    centralPersonDaysPerM2: 0.8,
    packagedCrew: 2,
    centralCrew: 8,
    commissioningDays: 2,
    commissioningCrew: 2,
    packagedUnitsPerTruck: 8,
    centralM2PerTruck: 100,
    warrantyVisitsPackaged: 1,
    warrantyVisitsCentral: 2,
    om: { visitsPackaged: 1, visitsCentral: 4, crew: 2, packagedUnitsPerVisitDay: 4, washesPerYear: 2, m2WashedPerDay: 80, callOutsPackaged: 1, callOutsCentral: 2, partsReservePct: 0.01, priceShareMin: 0.005, priceShareMax: 0.02 },
  },
});

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = v => JSON.parse(JSON.stringify(v));
// Tables whose keys are data: the stored table replaces the default one.
const REPLACED = ['worstMonthByRegion', 'yearlyByRegion'];

function merge(defaults, stored) {
  const out = clone(defaults);
  if (!isObj(stored)) return out;
  for (const k of Object.keys(out)) {
    if (stored[k] === undefined || stored[k] === null) continue;
    out[k] = isObj(out[k]) && isObj(stored[k]) && !REPLACED.includes(k) ? merge(out[k], stored[k]) : clone(stored[k]);
  }
  return out;
}

/** The scope settings in force for a pricing configuration (stored values over the defaults). */
const scopeSettings = config => merge(SCOPE_DEFAULTS, config && config.scopes);

// Limits by setting name; anything not listed only has to be a number of 0 or more.
const isFraction = k => /^(utilisationFactor|maintenanceFactor|dodLithium|dodLeadAcid|systemEfficiency|contingencyPct|partsReservePct|priceShareMin|priceShareMax)$/.test(k);
const isPercent = k => /Pct$/.test(k) && !isFraction(k);
// Divisors: a 0 would make a quantity infinite.
const mustBePositive = k => /(PerDay|PerDayCast|PerDayPrecast|PerExtraDay|PerTruck|PerNight|PerWatt|PerRoofBase|PerValveSet|PerVisitDay|PerWeek)$/.test(k) || ['utilisationFactor', 'maintenanceFactor', 'dodLithium', 'dodLeadAcid', 'systemEfficiency', 'reheatHours', 'batteryLifeYears', 'packagedCrew', 'centralCrew', 'worstMonthDefault', 'yearlyDefault', 'collectorEfficiencyPct', 'slowerWorkFactor'].includes(k);

function validateNumber(path, k, v) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) throw new ApiError(`${path} must be a number of 0 or more.`, 400);
  if (mustBePositive(k) && n === 0) throw new ApiError(`${path} must be above 0.`, 400);
  if (isFraction(k) && n > 1) throw new ApiError(`${path} must be between 0 and 1.`, 400);
  if (isPercent(k) && n > 100) throw new ApiError(`${path} must be between 0 and 100.`, 400);
  return n;
}

function validateFoundations(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 10) throw new ApiError('Foundation sizes need 1 to 10 rows.', 400);
  let last = 0;
  return rows.map((r, i) => {
    const row = { bolts: String((r && r.bolts) || '').trim().slice(0, 60) };
    for (const k of ['maxHeightM', 'lengthM', 'widthM', 'depthM']) {
      row[k] = validateNumber(`Foundation size ${i + 1}, ${k}`, k, r && r[k]);
      if (!(row[k] > 0)) throw new ApiError(`Foundation size ${i + 1}: ${k} must be above 0.`, 400);
    }
    if (row.maxHeightM <= last) throw new ApiError('Foundation sizes must be listed by rising pole height.', 400);
    last = row.maxHeightM;
    return row;
  });
}

function validateSunTable(path, table) {
  if (!isObj(table)) throw new ApiError(`${path} must be given per region.`, 400);
  const out = {};
  for (const [region, v] of Object.entries(table)) {
    const key = canonicalRegion(region);
    if (!key || !EGYPT_REGIONS.includes(key)) throw new ApiError(`Unknown region "${region}".`, 400);
    if (v === null || v === '') continue; // blank = falls back to Cairo, flagged
    const n = Number(v);
    if (!Number.isFinite(n) || n < 1 || n > 8) throw new ApiError(`${path}, ${key}: enter a value between 1 and 8 kWh/m2/day.`, 400);
    out[key] = n;
  }
  return out;
}

/** Validates a `scopes` patch against the current settings; returns the next settings. Unknown keys are refused. */
function validateScopes(patch, current, path = 'Settings') {
  const next = clone(current);
  if (!isObj(patch)) return next;
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in next)) throw new ApiError(`${path}: "${k}" is not a setting.`, 400);
    const at = `${path} > ${k}`;
    if (REPLACED.includes(k)) next[k] = validateSunTable(at, v);
    else if (k === 'foundations') next[k] = validateFoundations(v);
    else if (isObj(next[k])) next[k] = validateScopes(v, next[k], at);
    else if (typeof next[k] === 'boolean') next[k] = v === true;
    else if (k === 'defaultClass') {
      if (!(v in SCOPE_DEFAULTS.lighting.classes)) throw new ApiError(`${at}: choose P1 to P6.`, 400);
      next[k] = v;
    } else next[k] = validateNumber(at, k, v);
  }
  return next;
}

/** PB-08: a region's sun value. `entered: false` = no value of its own, Cairo's is used and shown as such. */
function regionSun(settings, region, kind) {
  const sun = settings.shared.sun;
  const table = kind === 'worst' ? sun.worstMonthByRegion : sun.yearlyByRegion;
  const key = canonicalRegion(region) || region;
  if (key && typeof table[key] === 'number') return { value: table[key], entered: true };
  return { value: kind === 'worst' ? sun.worstMonthDefault : sun.yearlyDefault, entered: false };
}

module.exports = { SCOPE_DEFAULTS, scopeSettings, validateScopes, regionSun };
