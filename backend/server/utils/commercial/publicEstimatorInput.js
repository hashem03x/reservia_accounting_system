const ApiError = require('../apiError');
const { regionForGovernorate } = require('./regions');
const pumpingExtras = require('../../services/commercial/catalogData/pumpingExtras');
const { pickCheapestPvModuleKey, pickCheapestOffGridBatteryKey, pickCheapestOffGridInverterKey } = require('./publicEstimatorCatalogPicks');
const offGridEngine = require('../../services/commercial/offGridEngine');
const priceBook = require('../../services/commercial/priceBookLookup');

// Public Project Estimator - maps a small, retail-friendly customer input to the full
// `engineeringInput` shape each Deal Engine category's real engine expects (boqService.js /
// onGridEngine.js / offGridEngine.js / hybridSizingEngine.js / pumpingEngine.js - none of them
// modified). Non-customer-facing engineering constants are filled with the SAME default values the
// real internal Engineering Input forms use (frontend/.../off-grid-form.tsx), never invented here -
// see each branch below for the exact source. Catalog item picks (PV module / Off-Grid battery /
// Off-Grid inverter) use publicEstimatorCatalogPicks.js's cheapest-valid selection instead of asking
// an anonymous visitor to browse the internal Price Book.

// The four retail-sized categories the public site exposes (Utility Scale / Street Lighting / Solar
// Water Heating stay internal-only - negotiated B2B/municipal work, not a self-serve estimate).
const PUBLIC_CATEGORIES = ['On-Grid C&I', 'Off-Grid', 'Hybrid', 'Agriculture Pumping'];

const STRUCTURE_TYPES = ['Rooftop', 'Ground Mounted', 'Hangar Roof'];
const HYBRID_SITE_TYPES = ['Commercial site', 'Remote camp'];
const HYBRID_DATA_SOURCES = ['Bills', 'Diesel records', 'Load log'];
const IRRIGATION_METHOD_LABELS = Object.entries(pumpingExtras.IRRIGATION_METHODS).map(([code, m]) => ({ code: Number(code), label: m.name }));
const TREE_TYPE_LABELS = Object.entries(pumpingExtras.TREE_TYPES).map(([code, t]) => ({ code: Number(code), label: t.name }));

function assertCategory(category) {
  if (!PUBLIC_CATEGORIES.includes(category)) throw new ApiError(`"${category}" is not available for a public estimate. Choose one of: ${PUBLIC_CATEGORIES.join(', ')}.`, 400);
}

/** Egypt-only for v1 (matches the site's EGP-only audience); every public category needs a Rates matrix region except Agriculture Pumping. */
function resolveRegion(category, governorate) {
  if (category === 'Agriculture Pumping') return null;
  const match = regionForGovernorate(governorate);
  if (!match) throw new ApiError('Choose a valid Egyptian governorate.', 400);
  // Region Management (18 Dec 2026): a governorate moved to an added region keeps the region it was
  // priced on before - the public estimate has no area, and the added regions' Near / Medium / Far
  // transport rates are blank until the MD enters them (the Deal Engine itself uses the new regions).
  return match.previous || match.region;
}

async function buildOnGridInput(customerInput) {
  const { targetKwp, structureType, annualConsumptionKwh } = customerInput;
  if (!(targetKwp > 0)) throw new ApiError('Enter the desired system capacity (kWp).', 400);
  if (!STRUCTURE_TYPES.includes(structureType)) throw new ApiError(`Structure type must be one of: ${STRUCTURE_TYPES.join(', ')}.`, 400);
  const pvModuleKey = await pickCheapestPvModuleKey();
  return {
    kWp: targetKwp,
    pvModuleKey,
    structureType,
    // Fixed BOS assumption, same default the internal Off-Grid form uses for its own AC run length -
    // a public estimate has no confirmed site layout yet to size this from.
    acLengthM: 20,
    ...(annualConsumptionKwh > 0 ? { annualConsumptionKwh } : {}),
  };
}

async function buildOffGridInput(customerInput) {
  const { appliances, autonomyNights } = customerInput;
  if (!Array.isArray(appliances) || !appliances.length) throw new ApiError('Add at least one appliance.', 400);
  const nights = autonomyNights > 0 ? autonomyNights : 1;
  // peakSunHours/performanceFactor/depthOfDischarge/systemEfficiency/simultaneityFactor/safetyMargin/
  // maxPvInputW and every BOS rate below are the real internal Off-Grid Engineering Input form's own
  // default values (frontend/src/pages/commercial/projects/[id]/_components/off-grid-form.tsx) -
  // copied, not invented, since a public visitor is never shown this form to confirm them.
  const peakSunHours = 5.5;
  const performanceFactor = 0.8;
  const depthOfDischarge = 1;
  const systemEfficiency = 0.9;
  const simultaneityFactor = 1;
  const safetyMargin = 0.25;
  const maxPvInputW = 12000;

  const load = offGridEngine.computeLoadTotals(appliances);
  const pvModuleKey = await pickCheapestPvModuleKey();
  // Needed to size the battery/inverter picks below against a real module's own pmaxW (for the PV
  // leg) before calculateDeal resolves the same key again - cheap and pure, no DB write.
  const pvItems = await priceBook.getItemsByCategory('PV Modules');
  const moduleShape = priceBook.toPvModuleShape(pvItems).find(m => m.key === pvModuleKey);
  const pv = offGridEngine.sizePv({ dailyWh: load.dailyWh, peakSunHours, performanceFactor, moduleWattage: moduleShape.pmaxW });

  const [batteryKey, inverterKey] = await Promise.all([
    pickCheapestOffGridBatteryKey({ nightWh: load.nightWh, autonomyNights: nights, depthOfDischarge, systemEfficiency }),
    pickCheapestOffGridInverterKey({ connectedW: load.connectedW, simultaneityFactor, safetyMargin, installedPvW: pv.installedW, maxPvInputW }),
  ]);

  return {
    appliances, peakSunHours, performanceFactor, moduleKey: pvModuleKey, batteryKey, inverterKey,
    autonomyNights: nights, depthOfDischarge, systemEfficiency, simultaneityFactor, safetyMargin, maxPvInputW,
    dcCablePricePerM: 51, acLengthM: 20, acCablePricePerM: 110, mc4Pairs: 4, mc4PricePerPair: 90, dcProtectionPrice: 2500,
    mountingStructureRatePerKwp: 2200, earthingRatePerKwp: 100, miscRatePerKwp: { cableTrayPerM: 70, accessoriesPerKwp: 150 },
    transportationRatePerKwp: 500, contingencyRate: 0.02, profitMarginRate: 0.1, vatRate: 0.14,
    // Diesel-vs-solar comparison assumptions (customer value-prop content) - real form defaults;
    // generatorPurchasePrice is left blank exactly as the real form's own default state does, so the
    // diesel comparison is simply omitted from the result when it's not supplied (never guessed).
    dieselPriceEgpPerL: 20, dieselTransportEgpPerL: 2, dieselAnnualEscalation: 0.025,
    generatorSpecificFuelUseLPerKwh: 0.3, generatorMaintenancePct: 0.1, generatorReplacementIntervalYears: 10,
    solarAnnualOmPct: 0.025, batteryReplacementIntervalYears: 10, analysisPeriodYears: 25, discountRate: 0.1,
    // installationRatePerKwp omitted on purpose - Egypt prices installation from the Rates matrix.
  };
}

async function buildHybridInput(customerInput) {
  const { dailyEnergyKwh, peakLoadKw, dataSource, criticalLoadKw, nightSharePct, siteType, dieselPriceEgpPerLitre, generatorLitresPerKwh, generatorSizeKva, availableAreaM2 } = customerInput;
  if (!HYBRID_DATA_SOURCES.includes(dataSource)) throw new ApiError(`Data source must be one of: ${HYBRID_DATA_SOURCES.join(', ')}.`, 400);
  if (!HYBRID_SITE_TYPES.includes(siteType)) throw new ApiError(`Site type must be one of: ${HYBRID_SITE_TYPES.join(', ')}.`, 400);
  const pvModuleKey = await pickCheapestPvModuleKey();
  return {
    dailyEnergyKwh, peakLoadKw, dataSource, criticalLoadKw, nightSharePct, siteType,
    dieselPriceEgpPerLitre, generatorLitresPerKwh, generatorSizeKva, availableAreaM2,
    pvModuleKey,
    // Sensible, clearly-scoped v1 defaults for the balance-of-system choices the real form leaves
    // to the engineer - never exposed to the public customer; batteryKey/hybridInverterKey are
    // deliberately omitted so the engine's own existing auto-select-cheapest-valid path runs
    // (resolveBatteryPick/resolveInverterPick in boqService.js - unmodified).
    acPhases: 3,
    structureType: 'Rooftop',
  };
}

function buildPumpingInput(customerInput) {
  const { fieldCropRows = [], treeRows = [], waterLevelM, wellDepthM } = customerInput;
  if (!fieldCropRows.length && !treeRows.length) throw new ApiError('Add at least one field/crop or tree area.', 400);
  if (!(waterLevelM > 0)) throw new ApiError('Enter the water level (m).', 400);
  if (!(wellDepthM > 0)) throw new ApiError('Enter the well depth (m).', 400);
  const validIrrigation = new Set(IRRIGATION_METHOD_LABELS.map(m => m.code));
  const validTree = new Set(TREE_TYPE_LABELS.map(t => t.code));
  for (const r of fieldCropRows) {
    if (!(r.areaFeddan > 0)) throw new ApiError('Each field/crop row needs an area (feddan) above 0.', 400);
    if (!validIrrigation.has(r.irrigationCode)) throw new ApiError(`Irrigation method must be one of: ${IRRIGATION_METHOD_LABELS.map(m => m.label).join(', ')}.`, 400);
  }
  for (const r of treeRows) {
    if (!(r.areaFeddan > 0)) throw new ApiError('Each tree row needs an area (feddan) above 0.', 400);
    if (!validTree.has(r.treeCode)) throw new ApiError(`Tree type must be one of: ${TREE_TYPE_LABELS.map(t => t.label).join(', ')}.`, 400);
  }
  return {
    fieldCropRows: fieldCropRows.map(r => ({ areaFeddan: r.areaFeddan, irrigationCode: r.irrigationCode, intervalDays: r.intervalDays || 1, sunHours: r.sunHours || 5 })),
    treeRows: treeRows.map(r => ({ areaFeddan: r.areaFeddan, treeCode: r.treeCode, intervalDays: r.intervalDays || 1 })),
    waterLevelM,
    // A standard pressure-allowance safety margin (matches the real form's own default) - not asked
    // of a retail customer who has no basis to judge it.
    safetyAllowanceM: 5,
    wellDepthM,
    pumpQty: 1,
    // pvModuleModel omitted - boqService.js#runAgriculturePumping already falls back to a sensible
    // default PV module when it is not given (its own existing behaviour, not invented here).
  };
}

/** @returns {Promise<{ category: string, country: string, region: string|null, engineeringInput: object }>} */
async function buildEngineeringInput(category, customerInput, governorate) {
  assertCategory(category);
  const region = resolveRegion(category, governorate);
  const builders = { 'On-Grid C&I': buildOnGridInput, 'Off-Grid': buildOffGridInput, Hybrid: buildHybridInput, 'Agriculture Pumping': buildPumpingInput };
  const engineeringInput = await builders[category](customerInput || {});
  return { category, country: 'Egypt', region, engineeringInput };
}

module.exports = { PUBLIC_CATEGORIES, STRUCTURE_TYPES, HYBRID_SITE_TYPES, HYBRID_DATA_SOURCES, IRRIGATION_METHOD_LABELS, TREE_TYPE_LABELS, buildEngineeringInput };
