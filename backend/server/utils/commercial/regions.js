'use strict';

// Reservia Commercial - the controlled list of Egyptian installation/transport regions (QA finding
// B2). The first eight strings are the original Rates matrix keys (On_Grid.xlsx Material Price
// List!A105:A123, Developer Brief section 3.2) exactly as the Managing Director listed them; a
// project's region must be one of the list for an Egyptian project, or the engine cannot price
// installation and transport.
const LEGACY_REGIONS = [
  'Cairo - 10th of Ramadan',
  'Sharqia - Ismailia',
  'Banha - Tanta - Menoufia',
  'Damanhour - Kafr El Sheikh - Mansoura',
  'Fayoum - Beni Suef',
  'Minya - Sohag - Assiut',
  'Qena - Luxor - Aswan',
  'Kharga - Dakhla - Farafra Oases',
];

// Region Management (18 Dec 2026): the regions added alongside the original eight (MD decision: add,
// not replace). Giza is priced at Cairo rates; the others are priced by distance band.
const ADDED_REGIONS = [
  'Giza',
  'Cairo-Alexandria Desert Road',
  'Alexandria',
  'North Coast',
  'Suez',
  'Port Said - Damietta',
  'Red Sea',
  'South Sinai',
];

const EGYPT_REGIONS = [...LEGACY_REGIONS, ...ADDED_REGIONS];

/**
 * Region Management (18 Dec 2026) - every region's areas and pricing basis. ONE table, read by the
 * project form (via GET /commercial/projects/form-options), the BOQ rate resolver
 * (services/commercial/siteRates.js), the yield resolver and Pricing Config.
 *
 *  - transportBasis 'cairo': transport (and no travel) at the Cairo row - Cairo itself and Giza.
 *    'distance': transport by the Near / Medium / Far band of the area's distance from Cairo.
 *  - installFrom: a region added on 18 Dec 2026 has no installation row of its own in a stored Rates
 *    Matrix version until the MD saves one; until then it uses the row its locations were priced on
 *    before (MD decision: "row used today"), so no installation price changes.
 *  - yieldFrom: the region whose yield applies until this region's own is set (Giza follows Cairo).
 *  - areas[].distanceKm: INITIAL road distances from central Cairo (Tahrir), rounded, for the band
 *    only. They are estimates to be verified, editable in Pricing Config -> Regions & Yield.
 */
const REGION_DEFINITIONS = {
  'Cairo - 10th of Ramadan': { transportBasis: 'cairo', areas: [['Cairo', 0], ['New Cairo', 25], ['Obour', 35], ['10th of Ramadan City', 55]] },
  'Sharqia - Ismailia': { transportBasis: 'distance', areas: [['Zagazig', 85], ['Ismailia', 130]] },
  'Banha - Tanta - Menoufia': { transportBasis: 'distance', areas: [['Banha', 50], ['Shebin El Kom', 85], ['Tanta', 95]] },
  'Damanhour - Kafr El Sheikh - Mansoura': { transportBasis: 'distance', areas: [['Mansoura', 125], ['Kafr El Sheikh', 135], ['Damanhour', 160]] },
  'Fayoum - Beni Suef': { transportBasis: 'distance', areas: [['Fayoum', 100], ['Beni Suef', 125]] },
  'Minya - Sohag - Assiut': { transportBasis: 'distance', areas: [['Minya', 245], ['Assiut', 375], ['Sohag', 470]] },
  'Qena - Luxor - Aswan': { transportBasis: 'distance', areas: [['Qena', 600], ['Luxor', 660], ['Aswan', 880]] },
  'Kharga - Dakhla - Farafra Oases': { transportBasis: 'distance', areas: [['Kharga', 600], ['Farafra', 630], ['Dakhla', 790]] },
  Giza: { transportBasis: 'cairo', installFrom: 'Cairo - 10th of Ramadan', yieldFrom: 'Cairo - 10th of Ramadan', areas: [['6th of October', 35], ['Sheikh Zayed', 30]] },
  'Cairo-Alexandria Desert Road': { transportBasis: 'distance', installFrom: 'Damanhour - Kafr El Sheikh - Mansoura', areas: [['Sadat City', 95], ['Wadi El Natrun', 100], ['Nubaria', 140]] },
  Alexandria: { transportBasis: 'distance', installFrom: 'Damanhour - Kafr El Sheikh - Mansoura', areas: [['Alexandria', 220], ['Borg El Arab', 210]] },
  'North Coast': { transportBasis: 'distance', installFrom: 'Damanhour - Kafr El Sheikh - Mansoura', areas: [['El Alamein', 250], ['Matrouh', 520]] },
  Suez: { transportBasis: 'distance', installFrom: 'Sharqia - Ismailia', areas: [['Suez', 135], ['Ain Sokhna', 125]] },
  'Port Said - Damietta': { transportBasis: 'distance', installFrom: 'Sharqia - Ismailia', areas: [['Port Said', 200], ['Damietta', 200]] },
  'Red Sea': { transportBasis: 'distance', installFrom: 'Qena - Luxor - Aswan', areas: [['Hurghada', 460], ['El Gouna', 440], ['Marsa Alam', 730]] },
  'South Sinai': { transportBasis: 'distance', installFrom: 'Qena - Luxor - Aswan', areas: [['Sharm El Sheikh', 500], ['Dahab', 590]] },
};

const DISTANCE_BANDS = ['Near', 'Medium', 'Far'];
// 0-150 km Near, above 150 up to 400 km Medium, above 400 km Far (150 is Near, 400 is Medium).
const DEFAULT_BAND_LIMITS = { nearMaxKm: 150, mediumMaxKm: 400 };

/** The distance band for a road distance from Cairo (km), or null when the distance is unknown. */
function distanceBand(km, limits = DEFAULT_BAND_LIMITS) {
  if (km === null || km === undefined || km === '' || !Number.isFinite(Number(km)) || Number(km) < 0) return null;
  const d = Number(km);
  const near = Number(limits?.nearMaxKm ?? DEFAULT_BAND_LIMITS.nearMaxKm);
  const medium = Number(limits?.mediumMaxKm ?? DEFAULT_BAND_LIMITS.mediumMaxKm);
  if (d <= near) return 'Near';
  if (d <= medium) return 'Medium';
  return 'Far';
}

/** A region's definition (alias-aware), or null. */
function regionDefinition(region) {
  const key = canonicalRegion(region);
  return key ? { region: key, ...REGION_DEFINITIONS[key] } : null;
}

/** The default areas of a region as [{ name, distanceKm }]. */
function defaultAreas(region) {
  const def = regionDefinition(region);
  return def ? def.areas.map(([name, distanceKm]) => ({ name, distanceKm })) : [];
}

/**
 * A region's areas in force: the Pricing Config's own list for the region (engine.regionAreas, set
 * by the MD) when there is one, else the defaults above.
 */
function regionAreas(region, settings) {
  const key = canonicalRegion(region);
  if (!key) return [];
  const own = settings && settings.regionAreas && Array.isArray(settings.regionAreas[key]) ? settings.regionAreas[key] : null;
  return own && own.length ? own.map(a => ({ name: a.name, distanceKm: a.distanceKm ?? null })) : defaultAreas(key);
}

/** The area record of a region by name (case- and space-insensitive), or null. */
function findArea(region, area, settings) {
  if (!area) return null;
  const want = String(area).trim().replace(/\s+/g, ' ').toLowerCase();
  return regionAreas(region, settings).find(a => a.name.toLowerCase() === want) || null;
}

/** The band limits in force (engine.distanceBands), defaulting to 150 / 400 km. */
const bandLimits = settings => ({ ...DEFAULT_BAND_LIMITS, ...((settings && settings.distanceBands) || {}) });

/**
 * Where a region/area sits: { distanceKm, band, bandSource } - the area's own distance, else (no
 * area chosen) the band every area of the region shares, else null band (the area decides it).
 */
function locate(region, area, settings) {
  const limits = bandLimits(settings);
  const hit = findArea(region, area, settings);
  if (hit && hit.distanceKm !== null && hit.distanceKm !== undefined) return { area: hit.name, distanceKm: hit.distanceKm, band: distanceBand(hit.distanceKm, limits), bandSource: 'area' };
  const bands = [...new Set(regionAreas(region, settings).map(a => distanceBand(a.distanceKm, limits)).filter(Boolean))];
  return { area: hit ? hit.name : null, distanceKm: null, band: bands.length === 1 ? bands[0] : null, bandSource: bands.length === 1 ? 'region' : null, bandsInRegion: bands };
}

/**
 * Validates a project's area for its region (create and edit). An Egyptian region with areas needs
 * one of them when `required`; an area outside the region is always refused.
 */
function resolveProjectArea(country, region, area, { settings = null, required = false } = {}) {
  if (!RATES_MATRIX_COUNTRIES.includes(canonicalCountry(country) || country)) return { area: null };
  const blank = area === undefined || area === null || String(area).trim() === '';
  const areas = regionAreas(region, settings);
  if (blank) {
    if (required && areas.length) return { error: `Choose the area in ${region}: ${areas.map(a => a.name).join(', ')}.` };
    return { area: null };
  }
  const hit = findArea(region, area, settings);
  if (!hit) return { error: `"${String(area).trim().slice(0, 80)}" is not an area of ${region}. Choose one of: ${areas.map(a => a.name).join(', ')}.` };
  return { area: hit.name };
}

// Spellings already stored in existing data that denote the SAME rates row. The seeded Rates matrix
// (scripts/seedCommercialMaterials.js, from catalogData/onGridCatalog.js) carries the workbook's long
// label for row 4; it resolves to the canonical key above so lookups match exactly, and nothing new is
// ever saved under an alias (only the canonical value is accepted from the form).
const REGION_ALIASES = {
  'Damanhour - Kafr El Sheikh - Mansoura - Wadi El Natrun - Alexandria': 'Damanhour - Kafr El Sheikh - Mansoura',
};

const GREATER_CAIRO = 'Cairo - 10th of Ramadan';

/** The canonical region for a stored/legacy value (alias-aware), or null when it is not a Rates matrix region. */
function canonicalRegion(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (EGYPT_REGIONS.includes(v)) return v;
  return REGION_ALIASES[v] || null;
}

/** Countries whose projects are priced with the Egypt Rates matrix (region mandatory). */
const RATES_MATRIX_COUNTRIES = ['Egypt'];

/**
 * The Deal Engine's project countries - the same list the project form offers
 * (frontend/src/types/commercial.ts COMMERCIAL_COUNTRIES). One spelling everywhere: the Rates
 * matrix lookup, the region rule, VAT by country and the stored project all use the canonical name.
 */
const COMMERCIAL_COUNTRIES = ['Egypt', 'Saudi Arabia', 'United Arab Emirates', 'South Africa', 'Europe', 'Other Country'];

/**
 * The canonical spelling of a country, matched case- and space-insensitively ("egypt", " EGYPT "
 * -> "Egypt"); null when it is not a Deal Engine country. Before this, "egypt" typed through the API
 * silently skipped the Rates matrix and the region rule, because every check compared to 'Egypt'.
 */
function canonicalCountry(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim().replace(/\s+/g, ' ').toLowerCase();
  if (!v) return null;
  return COMMERCIAL_COUNTRIES.find(c => c.toLowerCase() === v) || null;
}

/** True when a project in this country is priced with a Rates matrix. */
const usesRatesMatrix = country => RATES_MATRIX_COUNTRIES.includes(canonicalCountry(country));

/**
 * Validates a project's country/region pair for create AND edit. Returns the canonical region to
 * store (or the trimmed free-text region for a country without a Rates matrix), or throws a message.
 */
function resolveProjectRegion(rawCountry, region) {
  const country = canonicalCountry(rawCountry) || rawCountry;
  if (RATES_MATRIX_COUNTRIES.includes(country)) {
    if (region === undefined || region === null || String(region).trim() === '') {
      return { error: `Region is required for projects in ${country}. Choose one of the ${EGYPT_REGIONS.length} Rates matrix regions.` };
    }
    // Only the exact canonical keys are accepted from a form - an alias is valid in stored data only.
    if (!EGYPT_REGIONS.includes(String(region).trim())) {
      return { error: `Region "${region}" is not in the installation Rates matrix. Choose one of: ${EGYPT_REGIONS.join('; ')}.` };
    }
    return { region: String(region).trim() };
  }
  // Other countries keep their existing behaviour: optional free-text location (no Rates matrix).
  const r = region === undefined || region === null ? null : String(region).trim().slice(0, 150) || null;
  return { region: r };
}

// CRM governorate (utils/crm/constants.js GOVERNORATES) -> Rates matrix region, for the CRM ->
// Commercial handoff. Follows the browser reference build's city->region table
// (reservia_deal_engine.html CITY_REGION). `nearest: true` marks governorates with no rates row of
// their own (the reference build's NEAREST_CITIES) - the handoff uses the nearest region and says
// so on the project, so the estimator confirms install/transport rates.
// Region Management (18 Dec 2026): the governorates the new regions cover map to them; `previous`
// keeps the region they mapped to before, used only by the public website estimator
// (utils/commercial/publicEstimatorInput.js), which has no area and must keep pricing while the
// Near / Medium / Far transport rates are still blank.
const GOVERNORATE_TO_REGION = {
  Cairo: { region: 'Cairo - 10th of Ramadan' },
  Giza: { region: 'Cairo - 10th of Ramadan' },
  Qalyubia: { region: 'Banha - Tanta - Menoufia' },
  Sharqia: { region: 'Sharqia - Ismailia' },
  Ismailia: { region: 'Sharqia - Ismailia' },
  Suez: { region: 'Suez', previous: 'Sharqia - Ismailia' },
  'Port Said': { region: 'Port Said - Damietta', previous: 'Sharqia - Ismailia' },
  'North Sinai': { region: 'Sharqia - Ismailia', nearest: true },
  Gharbia: { region: 'Banha - Tanta - Menoufia' },
  Menoufia: { region: 'Banha - Tanta - Menoufia' },
  Alexandria: { region: 'Alexandria', previous: 'Damanhour - Kafr El Sheikh - Mansoura' },
  Beheira: { region: 'Damanhour - Kafr El Sheikh - Mansoura' },
  'Kafr El Sheikh': { region: 'Damanhour - Kafr El Sheikh - Mansoura' },
  Dakahlia: { region: 'Damanhour - Kafr El Sheikh - Mansoura' },
  Damietta: { region: 'Port Said - Damietta', previous: 'Damanhour - Kafr El Sheikh - Mansoura' },
  Matrouh: { region: 'North Coast', previous: 'Damanhour - Kafr El Sheikh - Mansoura' },
  Fayoum: { region: 'Fayoum - Beni Suef' },
  'Beni Suef': { region: 'Fayoum - Beni Suef' },
  Minya: { region: 'Minya - Sohag - Assiut' },
  Assiut: { region: 'Minya - Sohag - Assiut' },
  Sohag: { region: 'Minya - Sohag - Assiut' },
  Qena: { region: 'Qena - Luxor - Aswan' },
  Luxor: { region: 'Qena - Luxor - Aswan' },
  Aswan: { region: 'Qena - Luxor - Aswan' },
  'Red Sea': { region: 'Red Sea', previous: 'Qena - Luxor - Aswan' },
  'South Sinai': { region: 'South Sinai', previous: 'Qena - Luxor - Aswan' },
  'New Valley': { region: 'Kharga - Dakhla - Farafra Oases' },
};

/** { region, nearest } for a CRM governorate (case-insensitive), or null if unknown/blank. */
function regionForGovernorate(governorate) {
  if (!governorate) return null;
  const key = Object.keys(GOVERNORATE_TO_REGION).find(g => g.toLowerCase() === String(governorate).trim().toLowerCase());
  return key ? GOVERNORATE_TO_REGION[key] : null;
}

module.exports = {
  EGYPT_REGIONS,
  LEGACY_REGIONS,
  ADDED_REGIONS,
  REGION_DEFINITIONS,
  DISTANCE_BANDS,
  DEFAULT_BAND_LIMITS,
  distanceBand,
  regionDefinition,
  defaultAreas,
  regionAreas,
  findArea,
  bandLimits,
  locate,
  resolveProjectArea,
  REGION_ALIASES,
  GREATER_CAIRO,
  RATES_MATRIX_COUNTRIES,
  COMMERCIAL_COUNTRIES,
  canonicalCountry,
  usesRatesMatrix,
  canonicalRegion,
  resolveProjectRegion,
  GOVERNORATE_TO_REGION,
  regionForGovernorate,
};
