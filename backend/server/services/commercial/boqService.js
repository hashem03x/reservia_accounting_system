const ApiError = require('../../utils/apiError');
const onGrid = require('./onGridEngine');
const onGridFeasibility = require('./onGridFeasibility');
const utility = require('./utilityEngine');
const offGrid = require('./offGridEngine');
const offGridFeasibility = require('./offGridFeasibility');
const pumping = require('./pumpingEngine');
const onGridCatalogData = require('./catalogData/onGridCatalog');
const pumpingCatalogData = require('./catalogData/pumpingCatalog');
const pumpingExtras = require('./catalogData/pumpingExtras');
const priceBook = require('./priceBookLookup');
const dealEngineSettings = require('./dealEngineSettings');
const { linePriceFields } = require('./supplierPricing');
const { applySupplierSelections } = require('./boqSupplierSelection');
const { priceAcrossEquivalents } = require('./equivalentPricing');
const ratesMatrix = require('./ratesMatrix');
const { usesRatesMatrix, canonicalCountry } = require('../../utils/commercial/regions');
const pricingService = require('./commercialPricingService');
const { applyManualAndPickedLines } = require('./boqManualLines');

// Reservia Commercial - orchestrates "which engine(s) does this project category need, and how
// do their outputs become one priced BOQ." Pulls prices/specs from the live Price Book
// (priceBookLookup.js) and Rates Matrix (ratesMatrix.js) - never a hardcoded catalog - then hands
// the result to commercialPricingService.js for the commercial markup layer.
//
// Manual BOQ-line overrides are merged on top of the freshly auto-calculated lines by matching on
// `component`: an override replaces `qty`/`unitPrice` but the freshly recalculated auto values are
// kept alongside as `autoQty`/`autoUnitPrice` so an override is visible and never silently
// destroys the underlying calculation (the project's own explicit rule).
//
// Every *Engine.js module numbers its own lines with `no` (the ORIGINAL item number from that
// line's source BOQ sheet, e.g. On_Grid.xlsx's own 1,2,...,9,11,12,13,14 - note "10" is skipped
// on purpose there, matching the sheet's own blank/merged row; see onGridEngine.js's header
// comment). `CommercialRevision.boqLines` (models/commercial/commercialRevisionModel.js) stores
// that same number under the schema's required `lineNo` field instead - `no` is a plain-object
// convenience inside the engines, `lineNo` is the persisted/schema name. This is the ONE place
// that rename happens, since every category's lines flow through here before being handed to
// revisionService.js - fixing it anywhere else (or in each engine) would either miss a category
// or duplicate the mapping.
function applyManualOverrides(lines, overridesByComponent = {}) {
  return lines.map(({ no, ...line }) => {
    const lineNo = line.lineNo ?? no;
    const override = overridesByComponent[line.component];
    if (!override) return { ...line, lineNo, autoQty: null, autoUnitPrice: null, source: line.source || 'auto' };
    const qty = override.qty ?? line.qty;
    const unitPrice = override.unitPrice ?? line.unitPrice;
    const total = qty != null && unitPrice != null ? qty * unitPrice : null;
    return {
      ...line,
      // The manual DC Circuit Breaker line loses its "manual entry required" flag once it is complete.
      ...(line.component === onGrid.DC_BREAKER_COMPONENT && total != null ? { flag: null } : {}),
      lineNo,
      qty, unitPrice,
      total,
      autoQty: line.qty, autoUnitPrice: line.unitPrice,
      source: 'override', notes: override.notes || line.notes,
    };
  });
}

async function buildOnGridCatalog(country, region) {
  const [pvItems, invItems, dcItems, brkItems, adbItems, acItems, lugItems] = await Promise.all([
    priceBook.getItemsByCategory('PV Modules'),
    priceBook.getItemsByCategory('On-Grid Inverter'),
    priceBook.getItemsByCategory('DC Cable'),
    priceBook.getItemsByCategory('AC Breaker'),
    priceBook.getItemsByCategory('AC Distribution Board'),
    priceBook.getItemsByCategory('AC Cable'),
    priceBook.getItemsByCategory('Cable Lug'),
  ]);
  const rates = usesRatesMatrix(country) ? ratesMatrix.toEngineCatalogShape(await ratesMatrix.getActiveRatesConfig(country)) : {};
  return {
    PV_MODULES: priceBook.toPvModuleShape(pvItems),
    GRID_INVERTERS: priceBook.toGridInverterShape(invItems),
    DC_CABLES: priceBook.toDcCableShape(dcItems),
    AC_BREAKERS: priceBook.toAcBreakerShape(brkItems),
    AC_DISTRIBUTION_BOARDS: priceBook.toAcDistributionBoardShape(adbItems),
    // AC parallel-run sizing: Price Book AC cables with size + rated current + price are the
    // candidates (onGridEngine.js#acCableCandidates); without any, the reference table below is used.
    AC_CABLES: priceBook.toAcCableShape(acItems),
    CABLE_LUGS: priceBook.toCableLugShape(lugItems),
    // The AC-cable HP/length matrix and cable-tray roll prices have no per-project variability in
    // either source workbook (they're universal engineering reference tables, not a priced
    // catalog an admin edits item-by-item) - reused directly from the static extraction.
    AC_CABLE_SIZES: onGridCatalogData.AC_CABLE_SIZES,
    AC_CABLE_MAX_LENGTH_BY_HP: onGridCatalogData.AC_CABLE_MAX_LENGTH_BY_HP,
    AC_CABLE_PRICE_PER_M: onGridCatalogData.AC_CABLE_PRICE_PER_M,
    // Indicative ampacity is likewise a universal engineering reference table (not a priced
    // catalog) - the derating factor IS admin-configurable (Rates Matrix), defaulting to 0.8 (the
    // validated figure from the 2026 cable-breaker-protection engineering review) when a Rates
    // config predates this field. See onGridEngine.js#sizeAcCable.
    AC_CABLE_AMPACITY_A: onGridCatalogData.AC_CABLE_AMPACITY_A,
    AC_CABLE_DERATING_FACTOR: rates.AC_CABLE_DERATING_FACTOR ?? 0.8,
    CABLE_TRAY_ROLLS: onGridCatalogData.CABLE_TRAY_ROLLS,
    MC4_CONNECTOR_PRICE_PER_PIECE: onGridCatalogData.MC4_CONNECTOR_PRICE_PER_PIECE,
    MOUNTING_STRUCTURE_RATES: rates.MOUNTING_STRUCTURE_RATES || onGridCatalogData.MOUNTING_STRUCTURE_RATES,
    INSTALL_RATES_BY_REGION: rates.INSTALL_RATES_BY_REGION || {},
    TRANSPORT_RATES_BY_REGION: rates.TRANSPORT_RATES_BY_REGION || {},
    // Standing per-kWp rates stored on the Rates matrix (earthing, accessories, DC route allowance).
    EARTHING_RATE_EGP_PER_KWP: rates.EARTHING_RATE_EGP_PER_KWP ?? null,
    ACCESSORIES_RATE_EGP_PER_KWP: rates.ACCESSORIES_RATE_EGP_PER_KWP ?? null,
    DC_CABLE_ROUTE_M_PER_KWP: rates.DC_CABLE_ROUTE_M_PER_KWP ?? null,
  };
}

/**
 * The engineering input as it is calculated and stored: "AC Parallel Runs" normalised (blank ->
 * null = automatic, "3" -> 3) or refused (0, 7, negative, decimal, text). On-Grid / Utility only;
 * every other category's input is returned unchanged.
 */
function normalizeEngineeringInput(category, engineeringInput) {
  if (!(category === 'On-Grid C&I' || category === 'Utility Scale') || !engineeringInput || typeof engineeringInput !== 'object') return engineeringInput;
  if (!('acParallelRuns' in engineeringInput)) return engineeringInput;
  const parsed = onGrid.parseAcParallelRuns(engineeringInput.acParallelRuns);
  if (parsed.error) throw new ApiError(parsed.error, 400);
  return { ...engineeringInput, acParallelRuns: parsed.value };
}

async function runOnGridOrUtility({ category, engineeringInput: rawInput, country, region, manualOverrides, engineSettings = null }) {
  const engineeringInput = normalizeEngineeringInput(category, rawInput);
  const catalog = await buildOnGridCatalog(country, region);
  const module_ = await priceBook.resolvePvModule(catalog.PV_MODULES, engineeringInput.pvModuleModel, engineeringInput.pvModuleKey);
  const siteCosts = engineeringInput.siteCrew > 0 && engineeringInput.siteDays > 0
    ? {
      crew: engineeringInput.siteCrew,
      days: engineeringInput.siteDays,
      ...(engineeringInput.fareEgp > 0 ? { fareEgp: engineeringInput.fareEgp } : {}),
      ...(engineeringInput.hotelEgpPerRoomNight > 0 ? { hotelEgpPerRoomNight: engineeringInput.hotelEgpPerRoomNight } : {}),
      ...(engineeringInput.perDiemEgp > 0 ? { perDiemEgp: engineeringInput.perDiemEgp } : {}),
      ...(engineeringInput.allowanceEgpPerPersonDay > 0 ? { allowanceEgpPerPersonDay: engineeringInput.allowanceEgpPerPersonDay } : {}),
    }
    : null;
  const input = {
    ...engineeringInput,
    module: module_,
    inverterCandidates: catalog.GRID_INVERTERS,
    country,
    region,
    dcCableBrand: engineeringInput.dcCableBrand || null,
    siteCosts,
    // Deal Engine C1-C3 (pricing configuration) and an estimator-forced inverter (C3 acceptance).
    engineSettings,
    inverterModel: engineeringInput.inverterModel || null,
    // The forced inverter's Price Book key - sent by the form only when its model text alone does not
    // identify one item (null = by model, unchanged).
    inverterKey: engineeringInput.inverterKey || null,
  };
  const result = category === 'Utility Scale'
    ? utility.runUtilityScaleDesign(input, catalog, engineeringInput.manualAdders || {})
    : onGrid.runOnGridDesign(input, catalog);
  // Deal Engine C19/C23: each Price Book line records where its price came from (supplier or
  // Reference, flags, foreign price) - matched to the catalog item the engine actually chose.
  const d = result.design || {};
  const pick = (list, fn) => (Array.isArray(list) ? list.find(fn) : null);
  const sourceFor = {
    'PV Modules': module_,
    'Solar Inverters': d.inverter,
    'DC Solar Cable': d.dcCable && pick(catalog.DC_CABLES, c => c.brand === d.dcCable.brand && c.sizeMm2 === d.dcCable.cableSizeMm2),
    'AC Circuit Breaker': d.breaker && pick(catalog.AC_BREAKERS, b => b.ratingA === d.breaker.ratingA && b.type === d.breaker.type),
    'AC Distribution Board': d.adb && pick(catalog.AC_DISTRIBUTION_BOARDS, b => b.dimensionsCm === d.adb.dimensionsCm),
    // A Price Book cable (not the reference table); its price only when no per-metre override applies.
    'AC Cable': d.acCable && d.acCable.cableKey && !(engineeringInput.acPricePerMOverride > 0) ? pick(catalog.AC_CABLES, c => c.key === d.acCable.cableKey) : null,
    'AC Cable Lugs': d.acLugs && d.acLugs.lug ? pick(catalog.CABLE_LUGS, l => l.key === d.acLugs.lug.key) : null,
  };
  const priced = result.boq.lines.map(l => {
    const src = sourceFor[l.component];
    if (src && src.priceInfo) return { ...l, ...linePriceFields(src.priceInfo, src.key) };
    // Price Book cable priced by the per-metre override: still linked to its item (ERP product match).
    if (l.component === 'AC Cable' && d.acCable && d.acCable.cableKey) return { ...l, materialItemKey: d.acCable.cableKey };
    return l;
  });
  const lines = applyManualOverrides(priced, manualOverrides);
  const boqTotal = lines.reduce((s, l) => s + (l.total || 0), 0);
  // DESIGN kWp - the basis of the per-kWp lines and the price per kWp (QA finding section 4).
  const kWp = result.boq.designKwp ?? result.boq.finalCapacityKwp;

  // Feasibility is no longer computed here: its capex is the FINAL PRICE incl VAT (QA finding B4 /
  // brief 3.4), which only exists after pricing - see computeFeasibility() below.
  return { engineeringResult: result.design, lines, boqTotal, kWp };
}

/**
 * Customer feasibility for a priced revision (QA findings B4/U8, brief 3.4). On-Grid and Utility:
 * the brief 3.4 yield model with capex = final price incl VAT, 10% headline escalation, 3% and flat
 * sensitivities, no O&M deduction by default. Off-Grid: the Off_Grid.xlsx solar-vs-diesel model,
 * whose solar capex is likewise the revision's final price incl VAT. Agriculture Pumping: none
 * (Solar_Pumping3.xlsx has no financial sheet).
 *
 * Feasibility inputs on the engineering form (all optional): tariffEgpPerKwh, headlineEscalation,
 * sensitivityEscalations, yieldKwhPerKwp, degradationPct, discountRate, maintenancePctOfCapex,
 * annualConsumptionKwh. Legacy inputs from the R74 form (escalationScenario2/3) are honoured as
 * the two escalation values so an older revision recalculates sensibly.
 */
/**
 * Deal Engine C8: the year-1 tariff. With the bills entered (annual bill EGP and annual kWh), the
 * default is bill / kWh; an estimator-typed tariff that differs is kept with its note (the audit trail).
 * Without bills, a typed tariff is used, else the 2.80 reference value - flagged as a default.
 */
function resolveTariff(ei) {
  const billTariff = ei.annualBillEgp > 0 && ei.annualConsumptionKwh > 0 ? Math.round((ei.annualBillEgp / ei.annualConsumptionKwh) * 10000) / 10000 : null;
  const typed = typeof ei.tariffEgpPerKwh === 'number' && ei.tariffEgpPerKwh > 0 ? ei.tariffEgpPerKwh : null;
  if (billTariff !== null && (typed === null || Math.abs(typed - billTariff) < 0.005)) return { tariff: billTariff, source: 'bill', note: null };
  if (typed !== null) return { tariff: typed, source: billTariff !== null ? 'manual-override' : 'manual', note: ei.tariffNote || null, billTariff };
  return { tariff: 2.8, source: 'default', note: 'No bills entered - reference tariff 2.80 EGP/kWh used.' };
}

function computeFeasibility({ category, engineeringInput = {}, pricing, boqTotal, kWp, engineeringResult, engineSettings = null, region = null }) {
  if (category === 'On-Grid C&I' || category === 'Utility Scale') {
    const ei = engineeringInput;
    // C4 / C7 / C8 / C9 / discount rate from the Deal Engine settings (when supplied).
    const yieldPick = engineSettings ? dealEngineSettings.resolveYield(engineSettings, region, ei.yieldKwhPerKwp) : null;
    const tariffPick = engineSettings ? resolveTariff(ei) : null;
    const inv = engineeringResult && engineeringResult.inverter;
    const inverterReplacement =
      engineSettings && inv && inv.price > 0
        ? { year: ei.inverterReplacementYear > 0 ? ei.inverterReplacementYear : engineSettings.inverterReplacementYear, costEgp: Math.round(inv.price * (engineeringResult.inverterQty || 1) * 100) / 100 }
        : null;
    const legacyEsc = [ei.escalationScenario2, ei.escalationScenario3].filter(v => typeof v === 'number');
    const headlineEscalation = typeof ei.headlineEscalation === 'number' ? ei.headlineEscalation : legacyEsc.includes(0.1) ? 0.1 : undefined;
    const sensitivities = Array.isArray(ei.sensitivityEscalations) ? ei.sensitivityEscalations : undefined;
    return {
      feasibility: onGridFeasibility.runCustomerFeasibility({
        pricing,
        designKwp: kWp,
        boqCost: boqTotal,
        annualConsumptionKwh: ei.annualConsumptionKwh > 0 ? ei.annualConsumptionKwh : null,
        inputs: {
          tariffEgpPerKwh: tariffPick ? tariffPick.tariff : ei.tariffEgpPerKwh,
          headlineEscalation,
          sensitivityEscalations: sensitivities,
          yieldKwhPerKwp: yieldPick ? yieldPick.kwhPerKwp : ei.yieldKwhPerKwp,
          degradationPct: ei.degradationPct,
          discountRate: typeof ei.discountRate === 'number' ? ei.discountRate : engineSettings ? engineSettings.discountRate : undefined,
          maintenancePctOfCapex: ei.maintenancePctOfCapex,
          ...(engineSettings
            ? {
              yieldSource: yieldPick.source,
              yieldBasis: yieldPick.source === 'site' ? ei.yieldSourceNote || 'Site-specific value' : engineSettings.yield.basis,
              tariffSource: tariffPick.source,
              tariffNote: tariffPick.note,
              annualBillEgp: ei.annualBillEgp > 0 ? ei.annualBillEgp : null,
              inverterReplacement,
              twoPhaseEscalation: engineSettings.twoPhaseEscalation,
              annualIrradiationKwhPerM2: ei.annualIrradiationKwhPerM2 > 0 ? ei.annualIrradiationKwhPerM2 : null,
            }
            : {}),
        },
      }),
      dieselComparison: null,
    };
  }
  if (category === 'Off-Grid' && engineeringInput.generatorPurchasePrice > 0) {
    const r = engineeringResult || {};
    return {
      feasibility: null,
      dieselComparison: offGridFeasibility.runOffGridDieselFeasibility({
        dailyWh: r.load?.dailyWh || 0,
        generatorPurchasePrice: engineeringInput.generatorPurchasePrice,
        dieselPriceEgpPerL: engineeringInput.dieselPriceEgpPerL ?? 20,
        dieselTransportEgpPerL: engineeringInput.dieselTransportEgpPerL ?? 2,
        dieselAnnualEscalation: engineeringInput.dieselAnnualEscalation ?? 0.025,
        generatorSpecificFuelUseLPerKwh: engineeringInput.generatorSpecificFuelUseLPerKwh ?? 0.3,
        generatorMaintenancePct: engineeringInput.generatorMaintenancePct ?? 0.1,
        generatorReplacementIntervalYears: engineeringInput.generatorReplacementIntervalYears ?? 10,
        solarAnnualOmPct: engineeringInput.solarAnnualOmPct ?? 0.025,
        batteryReplacementIntervalYears: engineeringInput.batteryReplacementIntervalYears ?? 10,
        batteryReplacementCost: r.batteryLineTotal || 0,
        // The customer's real solar investment: the revision's final price incl VAT.
        solarInitialCapex: pricing.grossInclVat,
        discountRate: engineeringInput.discountRate ?? 0.1,
        analysisPeriodYears: engineeringInput.analysisPeriodYears ?? 25,
      }),
    };
  }
  return { feasibility: null, dieselComparison: null };
}

/**
 * QA finding U7: the Off-Grid module, battery and inverter are SELECTED from the Price Book (by key)
 * and priced from it - their ratings (module W, battery V/Ah, inverter kW) come from the same item -
 * and installation uses the Rates matrix [region, band] instead of the flat 650 EGP/kWp that used to
 * be typed in. The Rev05 sizing method itself (Load Assessment -> Design -> BOQ) is unchanged.
 *
 * Legacy revisions without keys keep their typed prices so they still recalculate, but those lines
 * are flagged so nobody mistakes them for Price Book prices.
 */
async function resolveOffGridInput(engineeringInput, country, region) {
  const ei = { ...engineeringInput };
  const keys = {};
  if (ei.moduleKey) {
    const it = await priceBook.getItemByKey(ei.moduleKey);
    ei.moduleWattage = it.attrs?.pmaxW || it.n1;
    ei.moduleUnitPrice = it.unitPrice;
    keys.module = it;
  }
  if (ei.batteryKey) {
    const it = await priceBook.getItemByKey(ei.batteryKey);
    ei.batteryUnitVoltage = it.attrs?.voltageV ?? it.n1;
    ei.batteryUnitAh = it.attrs?.capacityAh ?? it.n2;
    ei.batteryUnitPrice = it.unitPrice;
    keys.battery = it;
  }
  if (ei.inverterKey) {
    const it = await priceBook.getItemByKey(ei.inverterKey);
    const kw = it.attrs?.ratedKw ?? it.n1;
    if (!(kw > 0)) throw new ApiError(`Price Book inverter "${it.key}" has no kW rating - cannot size the Off-Grid inverter.`, 400);
    ei.inverterAcRatingW = kw * 1000;
    ei.inverterUnitPrice = it.unitPrice;
    keys.inverter = it;
  }
  for (const [field, label] of [['moduleUnitPrice', 'PV module'], ['batteryUnitPrice', 'battery'], ['inverterUnitPrice', 'inverter']]) {
    if (!(ei[field] >= 0)) throw new ApiError(`Select the ${label} from the Price Book.`, 400);
  }

  let installSource = 'manual';
  let installRates = null;
  if (usesRatesMatrix(country)) {
    installRates = ratesMatrix.toEngineCatalogShape(await ratesMatrix.getActiveRatesConfig(country));
    installSource = 'rates';
  }
  return { ei, keys, installRates, installSource };
}

async function runOffGrid({ engineeringInput, manualOverrides, country, region }) {
  const { ei, keys, installRates, installSource } = await resolveOffGridInput(engineeringInput, country, region);
  // Sizing never depends on prices, so a first pass gives the installed kWp the install band needs.
  let result = offGrid.runOffGridDesign({ ...ei, installationRatePerKwp: ei.installationRatePerKwp ?? 0 });
  let installBand = null;
  if (installRates) {
    installBand = onGrid.installationBand(result.installedKwp);
    ei.installationRatePerKwp = ratesMatrix.installRateFor(installRates, region, installBand);
    result = offGrid.runOffGridDesign(ei);
  }

  const keyByComponent = { 'Solar PV Modules': keys.module, 'Battery Bank': keys.battery, 'Off-Grid Inverter': keys.inverter };
  const tagged = result.lineItems.map(l => {
    if (l.component in keyByComponent) {
      const item = keyByComponent[l.component];
      return item
        ? { ...l, ...linePriceFields(item.priceInfo, item.key), description: `${item.brand} ${item.model} - ${item.spec}`.slice(0, 200) }
        : { ...l, flag: 'MANUAL PRICE - select the item from the Price Book' };
    }
    if (l.component === 'Installation & Testing') {
      return installSource === 'rates'
        ? { ...l, description: `Rates matrix: ${region}, band ${installBand}` }
        : { ...l, description: 'Manual rate (no Rates matrix outside Egypt)' };
    }
    return l;
  });
  const lines = applyManualOverrides(tagged, manualOverrides);
  const boqTotal = lines.reduce((s, l) => s + (l.total || 0), 0);

  return {
    engineeringResult: {
      pv: result.pv,
      battery: result.battery,
      inverter: result.inverter,
      load: result.load,
      installedKwp: result.installedKwp,
      installation: { source: installSource, band: installBand, ratePerKwp: ei.installationRatePerKwp },
      batteryLineTotal: lines.find(l => l.component === 'Battery Bank')?.total || 0,
      // The Rev05 workbook's own internal costing (contingency 2% + profit on cost) - reference only;
      // the revision is priced by the standard Commercial pricing stack.
      rev05InternalPricing: result.pricing,
    },
    lines,
    boqTotal,
    kWp: result.installedKwp,
  };
}

async function runAgriculturePumping({ engineeringInput, manualOverrides }) {
  const demand = pumping.computeWaterDemand(engineeringInput, { irrigationMethods: pumpingExtras.IRRIGATION_METHODS, treeTypes: pumpingExtras.TREE_TYPES });
  const pump = pumping.selectPump({ requiredFlowM3h: demand.totalFlowM3h, requiredHeadM: demand.totalHeadM, pumps: pumpingCatalogData.PUMPS });
  const motor = pumping.selectMotor({ pump, motors: pumpingCatalogData.MOTORS });
  if (!motor) throw new ApiError(`No motor in the Price Book matches pump "${pump.model}" (casing ${pump.casing}, ${pump.hp} HP) - flagged for manual selection.`, 400);

  const pvItems = await priceBook.getItemsByCategory('PV Modules');
  const pvModules = priceBook.toPvModuleShape(pvItems);
  const module_ = await priceBook.resolvePvModule(pvModules, engineeringInput.pvModuleModel || 'JKM670N-66QL6-BDV', engineeringInput.pvModuleKey);
  const pv = pumping.sizePvForMotor({ motorKw: motor.kw, module: module_ });
  const modulesPerString = engineeringInput.modulesPerString || pv.modulesRequired;
  const strings = pumping.sizeStrings({ modulesRequired: pv.modulesRequired, modulesPerString, module: module_ });
  const submersible = pumping.sizeSubmersibleCable({ motorHp: motor.hp, wellDepthM: engineeringInput.wellDepthM, catalog: pumpingExtras });
  const dcItems = await priceBook.getItemsByCategory('DC Cable');
  const dcCables = [...priceBook.toDcCableShape(dcItems), ...pumpingExtras.PUMPING_DC_CABLES];
  const dcCable = pumping.sizeDcCable({ installedKwp: strings.installedKwp, strings: strings.strings, module: module_, stringVmpStc: modulesPerString * module_.vmp, dcCables });

  // Priced from the live Price Book (supplier price lists, Materials edits), selected from the
  // engineering curves above - see priceBookLookup.js#findPricedItem.
  const [pumpItem, motorItem] = await Promise.all([
    priceBook.findPricedItem({ key: `Generic | ${pump.model} | ${pump.casing} casing`, categories: ['Submersible Pump', 'Solar Pump Drive'], model: pump.model }),
    priceBook.findPricedItem({ key: `Ferat/PMTech | ${motor.model} | ${motor.casing}in cast iron`, categories: ['Pump Motor'], model: motor.model }),
  ]);
  const dcSource = dcCables.find(c => c.priceInfo && c.sizeMm2 === dcCable.selectedSizeMm2 && c.pricePerM === dcCable.pricePerM) || null;
  const raw = buildPumpingBoqLines({ pump, motor, module_, strings, dcCable, submersible, demand, pumpQty: engineeringInput.pumpQty, pumpItem, motorItem, dcSource });
  const lines = applyManualOverrides(raw, manualOverrides);

  return {
    engineeringResult: { demand, pump, motor, pv, strings, submersible, dcCable },
    lines,
    boqTotal: lines.reduce((s, l) => s + (l.total || 0), 0),
    kWp: strings.installedKwp,
  };
}

/**
 * Builds the raw (pre-override) Agriculture Pumping BOQ lines. Extracted as its own pure
 * function (no DB access) so it is directly unit-testable - `runAgriculturePumping` above is the
 * only caller, after resolving `module_`/`dcCable` against the live Price Book.
 *
 * `no` on each line is the item number from Solar_Pumping3.xlsx's own `BOQ` sheet (A4:A21) -
 * preserved even though this engine only implements a subset of that sheet's 18 rows, so a line's
 * number always matches what the source workbook itself calls that component (1 Submersible Water
 * Pump, 2 Pump Motor, 3 Rising Main/Delivery Pipe, 4 Pump Drop Cable, 7 Solar PV Modules, 8 Solar
 * Pump Inverter, 10 DC Cables - rows 5/6/9/11-18 are not modeled here, see this file's own header
 * on Pipe/VFD selection being flagged rather than invented).
 */
function buildPumpingBoqLines({ pump, motor, module_, strings, dcCable, submersible, demand, pumpQty, pumpItem = null, motorItem = null, dcSource = null }) {
  const qty = pumpQty || 1;
  const NOT_IN_PRICE_BOOK = 'Not in the Price Book - priced from the Solar_Pumping3.xlsx reference list; add it on Materials to use supplier prices';
  // A Price Book item (with its effective supplier/reference price) when there is one; the reference
  // list price otherwise, flagged so it is never mistaken for a current supplier price.
  const priced = (item, refPrice) => (item
    ? { unitPrice: item.unitPrice, ...linePriceFields(item.priceInfo, item.key) }
    : { unitPrice: refPrice, flag: NOT_IN_PRICE_BOOK });
  const pumpP = priced(pumpItem, pump.price);
  const motorP = priced(motorItem, motor.castIronPrice);
  const modulePrice = module_.pricePerWatt * module_.pmaxW;
  return [
    { no: 1, component: 'Submersible Water Pump', description: `${pump.model} | ${pump.casing} | ${pump.hp} HP | ${pump.flowM3h} m3/h | ${pump.headM} m head`, unit: 'pcs', qty, ...pumpP, total: qty * pumpP.unitPrice },
    { no: 2, component: 'Pump Motor', description: `${motor.model} | ${motor.hp} HP | ${motor.kw} kW`, unit: 'pcs', qty: 1, ...motorP, total: motorP.unitPrice },
    { no: 7, component: 'Solar PV Modules', description: `${module_.brand} ${module_.model}`, unit: 'pcs', qty: strings.installedModules, unitPrice: modulePrice, total: strings.installedModules * modulePrice, ...(module_.priceInfo ? linePriceFields(module_.priceInfo, module_.key) : {}) },
    { no: 10, component: 'DC Cables', description: `${dcCable.selectedSizeMm2} mm2`, unit: 'm', qty: dcCable.totalLengthM, unitPrice: dcCable.pricePerM, total: dcCable.totalCost, ...(dcSource ? linePriceFields(dcSource.priceInfo, dcSource.key) : {}) },
    { no: 4, component: 'Submersible Drop Cable', description: submersible.size, unit: 'm', qty: submersible.cableLengthM, unitPrice: null, total: null, flag: 'Requires supplier quotation for this cable size' },
    { no: 3, component: 'Rising Main Pipe', description: `Diameter band ${pumping.pipeDiameterBand(demand.totalFlowM3h)}" (manual pipe/price selection - no selection formula in the source workbook)`, unit: 'pcs', qty: null, unitPrice: null, total: null, flag: 'Manual selection required' },
    { no: 8, component: 'Pump Inverter / VFD', description: 'Manual selection required - brand compatibility tables not yet modeled', unit: 'pcs', qty: null, unitPrice: null, total: null, flag: 'Manual selection required' },
  ];
}

/**
 * Hybrid (30 Nov 2026): a first-class system type, but there are NO approved hybrid sizing rules yet.
 * So nothing is sized or estimated here: the engineer picks the hybrid inverter and the lithium battery
 * (and optionally the PV modules) from the Price Book and enters every quantity; any other line
 * (mounting, cables, installation...) is typed by the engineer as a balance-of-system line. Prices come
 * from the Price Book exactly like every other category (supplier comparison included). An item with
 * no usable price refuses the calculation - a missing price is never treated as zero. Feasibility is
 * not calculated for Hybrid (computeFeasibility returns null) and the result says so.
 */
const HYBRID_PICKS = [
  { keyField: 'hybridInverterKey', qtyField: 'hybridInverterQty', component: 'Hybrid Inverter', categories: ['Hybrid Inverter'], label: 'hybrid inverter', required: true },
  { keyField: 'batteryKey', qtyField: 'batteryQty', component: 'Lithium Battery', categories: ['Lithium Batteries'], label: 'lithium battery', required: true },
  { keyField: 'pvModuleKey', qtyField: 'pvModuleQty', component: 'Solar PV Modules', categories: ['PV Modules'], label: 'PV module', required: false },
];
const MAX_HYBRID_BOS_LINES = 30;

function positiveQty(v) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null;
}

async function runHybrid({ engineeringInput = {}, manualOverrides }) {
  const ei = engineeringInput || {};
  const lines = [];
  const picked = {};
  let no = 1;
  for (const pick of HYBRID_PICKS) {
    const key = ei[pick.keyField];
    if (!key) {
      if (pick.required) throw new ApiError(`Select the ${pick.label} from the Price Book (Hybrid has no automatic sizing yet).`, 400);
      continue;
    }
    const qty = positiveQty(ei[pick.qtyField]);
    if (qty == null) throw new ApiError(`Enter the ${pick.label} quantity (a number above 0).`, 400);
    const item = await priceBook.getItemByKey(key);
    if (!pick.categories.includes(item.category)) throw new ApiError(`Price Book item "${item.key}" is a "${item.category}", not a ${pick.label}.`, 400);
    if (!(typeof item.unitPrice === 'number' && Number.isFinite(item.unitPrice) && item.unitPrice > 0)) {
      throw new ApiError(`Price Book item "${item.key}" (${pick.label}) has no valid price - add a supplier or reference price before calculating. A missing price is never taken as 0.`, 400);
    }
    picked[pick.component] = { item, qty };
    lines.push({
      no: no++, component: pick.component, unit: item.unit || 'pcs', qty, unitPrice: item.unitPrice, total: qty * item.unitPrice,
      ...linePriceFields(item.priceInfo, item.key),
      description: `${item.brand || ''} ${item.model || ''} - ${item.spec || ''}`.trim().slice(0, 200),
    });
  }

  const bos = Array.isArray(ei.balanceOfSystem) ? ei.balanceOfSystem : [];
  if (bos.length > MAX_HYBRID_BOS_LINES) throw new ApiError(`At most ${MAX_HYBRID_BOS_LINES} balance-of-system lines.`, 400);
  const seen = new Set(lines.map(l => l.component));
  for (const [i, raw] of bos.entries()) {
    const component = String(raw?.component || '').trim().slice(0, 120);
    if (!component) throw new ApiError(`Balance-of-system line ${i + 1}: enter a description.`, 400);
    if (seen.has(component)) throw new ApiError(`Balance-of-system line "${component}" is listed twice - each line needs its own name.`, 400);
    seen.add(component);
    const qty = positiveQty(raw.qty);
    if (qty == null) throw new ApiError(`Balance-of-system line "${component}": enter a quantity above 0.`, 400);
    const unitPrice = typeof raw.unitPrice === 'string' && raw.unitPrice.trim() !== '' ? Number(raw.unitPrice) : raw.unitPrice;
    if (!(typeof unitPrice === 'number' && Number.isFinite(unitPrice) && unitPrice > 0)) throw new ApiError(`Balance-of-system line "${component}": enter its unit price (above 0).`, 400);
    lines.push({ no: no++, component, unit: String(raw.unit || 'lot').slice(0, 20), qty, unitPrice, total: qty * unitPrice, source: 'manual', description: 'Entered by the engineer (no Hybrid sizing rule yet)' });
  }

  const finalLines = applyManualOverrides(lines, manualOverrides);
  const boqTotal = finalLines.reduce((s, l) => s + (l.total || 0), 0);
  const inv = picked['Hybrid Inverter'];
  const bat = picked['Lithium Battery'];
  const pv = picked['Solar PV Modules'];
  const pmaxW = pv ? pv.item.attrs?.pmaxW || pv.item.n1 || null : null;
  const pvKwp = pv && pmaxW > 0 ? Math.round(((pv.qty * pmaxW) / 1000) * 1000) / 1000 : null;
  const batteryV = bat.item.attrs?.voltageV ?? bat.item.n1 ?? null;
  const batteryAh = bat.item.attrs?.capacityAh ?? bat.item.n2 ?? null;
  return {
    engineeringResult: {
      method: 'manual-selection',
      sizingNote: 'No approved Hybrid sizing rules yet - the hybrid inverter, lithium battery and quantities were selected manually by the engineer. Nothing was calculated or estimated.',
      feasibilityNote: 'Feasibility (payback / savings) is not calculated for Hybrid systems until the Hybrid rules are approved.',
      inverter: { key: inv.item.key, qty: inv.qty, ratedKw: inv.item.attrs?.ratedKw ?? null, totalKw: inv.item.attrs?.ratedKw > 0 ? inv.item.attrs.ratedKw * inv.qty : null },
      battery: { key: bat.item.key, qty: bat.qty, voltageV: batteryV, capacityAh: batteryAh, totalKwh: batteryV > 0 && batteryAh > 0 ? Math.round(((batteryV * batteryAh * bat.qty) / 1000) * 100) / 100 : null },
      pv: pv ? { key: pv.item.key, qty: pv.qty, pmaxW, kWp: pvKwp } : null,
      batteryLineTotal: finalLines.find(l => l.component === 'Lithium Battery')?.total || 0,
    },
    lines: finalLines,
    boqTotal,
    kWp: pvKwp,
  };
}

async function buildBoq({ category, engineeringInput, country: rawCountry, region, manualOverrides = {}, engineSettings = null, supplierSelections = new Map(), manualLines = [], itemPicks = [] }) {
  // One spelling for every engine (onGridEngine compares to 'Egypt'): a project stored as "egypt" before
  // the country fix is priced exactly like an "Egypt" one.
  const country = canonicalCountry(rawCountry) || rawCountry;
  // Supplier selection (boqSupplierSelection.js), once for every category: a manual supplier choice
  // re-prices its line from that supplier's offer (under any typed override), then the BOQ total is
  // the sum of the lines as before.
  // A4 (D-5): AUTO lines of simple rated items take the lowest valid supplier price among every
  // Price Book item meeting the same requirement (equivalentPricing.js), before manual choices apply.
  const withSelections = async built => {
    // 1 Dec 2026: BOQ-tab lines and picked items are rebuilt into the BOQ on every calculation (boqManualLines.js).
    const withManual = await applyManualAndPickedLines(built.lines, { manualLines, itemPicks });
    const lines = applySupplierSelections(await priceAcrossEquivalents(withManual, supplierSelections), supplierSelections);
    return { ...built, lines, boqTotal: lines.reduce((s, l) => s + (l.total || 0), 0) };
  };
  if (category === 'On-Grid C&I' || category === 'Utility Scale') return withSelections(await runOnGridOrUtility({ category, engineeringInput, country, region, manualOverrides, engineSettings }));
  if (category === 'Off-Grid') return withSelections(await runOffGrid({ engineeringInput, manualOverrides, country, region }));
  if (category === 'Agriculture Pumping') return withSelections(await runAgriculturePumping({ engineeringInput, manualOverrides }));
  if (category === 'Hybrid') return withSelections(await runHybrid({ engineeringInput, manualOverrides }));
  // Street Lighting / Solar Water Heating: no complete engineering source in any of the three
  // workbooks (see the implementation plan) - flagged rather than faked.
  throw new ApiError(`Category "${category}" has no complete engineering/BOQ model yet - its source workbooks only have placeholder Price Book entries, not a sizing formula. Enter BOQ lines manually.`, 400);
}

/**
 * Prices a BOQ with an explicit set of levers (the caller - revisionService.js - resolves them from
 * the Finance configuration for a new revision, or from the revision's own stored levers on a
 * recalculation). There are no hidden defaults here: a lever not supplied is 0.
 */
function priceBoq({ boqTotal, kWp, vatPct, levers = {}, discountAuthorityPct = null, lines = null }) {
  // Part A3: with the lines (each with its own category addition / discount) the price is per line.
  const pricing = pricingService.priceCommercialRevision({ cogs: boqTotal, kWp, vatPct, ...pricingService.pickLevers(levers), lines });
  pricing.discountAboveAuthority = discountAuthorityPct != null && pricing.discountPct > discountAuthorityPct;
  return pricing;
}

/**
 * Server-side check of a revision's AC cable sizing before Stage 1 (approvalService.js): the stored
 * result must be a successful parallel-run sizing, reproduce exactly from the stored engineering
 * inputs with the CURRENT Pricing Config grouping factors, Rates derating and Price Book cables (so a
 * stale or hand-edited result cannot be approved), use a cable that still exists with a rating, clear
 * the breaker, and the BOQ must carry its quantities. Returns { applicable, ok, problems[] }.
 */
async function verifyAcCableSizing(revision, project) {
  const category = project && project.category;
  if (!(category === 'On-Grid C&I' || category === 'Utility Scale')) return { applicable: false, ok: true, problems: [] };
  const er = revision.engineeringResult || {};
  const ei = revision.engineeringInput || {};
  const ac = er.acCable;
  const fail = list => ({ applicable: true, ok: false, problems: list });
  if (!ac) return fail(['The revision has no AC cable sizing result - recalculate it on the Engineering Input tab.']);
  if (ac.sizingVersion !== onGrid.AC_SIZING_VERSION) return fail(['The revision was calculated before AC parallel-run sizing - recalculate it on the Engineering Input tab.']);
  const problems = [];
  if (ac.protectionOk === false || ac.error || !ac.cableSize) problems.push(`The AC cable sizing failed: ${ac.error || ac.flag || 'no cable selected'}`);
  if (!(ac.ampacityA > 0)) problems.push('The selected AC cable has no rated current.');
  if (ac.breakerRatingA > 0 && !(ac.effectiveCapacityA >= ac.breakerRatingA)) problems.push(`The AC cable's effective capacity (${ac.effectiveCapacityA} A) does not satisfy the ${ac.breakerRatingA} A breaker.`);
  if (problems.length) return fail(problems);

  const parsed = onGrid.parseAcParallelRuns(ei.acParallelRuns);
  if (parsed.error) return fail([parsed.error]);
  if ((parsed.value ?? null) !== (ac.requestedParallelRuns ?? null) || Number(ei.acLengthM) !== Number(ac.routeLengthM)) {
    problems.push('The AC cable sizing does not match the stored engineering inputs - recalculate.');
  }
  // eslint-disable-next-line global-require
  const settingsNow = dealEngineSettings.engineSettings(await require('./pricingConfigService').getActiveConfig());
  const catalog = await buildOnGridCatalog(canonicalCountry(project.country) || project.country, project.region);
  const redo = er.inverter && er.breaker
    ? onGrid.sizeAcCable({
      inverterRatedKw: er.inverter.ratedKw, acLengthM: ei.acLengthM, overridePricePerM: ei.acPricePerMOverride, catalog,
      breakerRatingA: er.breaker.ratingA, parallelRuns: parsed.value, groupingFactors: settingsNow.acCable && settingsNow.acCable.groupingFactors,
    })
    : null;
  if (!redo) problems.push('The revision has no inverter/breaker result to verify the AC cable against - recalculate.');
  else if (redo.protectionOk === false) problems.push(`With the current Pricing Config and Price Book the AC cable sizing fails: ${redo.error || redo.flag}`);
  else if (redo.parallelRuns !== ac.parallelRuns || redo.cableSize !== ac.cableSize || (redo.cableKey || null) !== (ac.cableKey || null) || redo.groupingFactor !== ac.groupingFactor || redo.effectiveCapacityA !== ac.effectiveCapacityA) {
    problems.push(`The stored AC cable sizing (${ac.parallelRuns} x ${ac.cableSize}, grouping factor ${ac.groupingFactor}) no longer matches the current grouping factors, derating or Price Book cables (now ${redo.parallelRuns} x ${redo.cableSize}, grouping factor ${redo.groupingFactor}) - recalculate.`);
  }
  if (ac.cableSource === 'priceBook') {
    const MaterialItem = require('../../models/commercial/materialItemModel'); // eslint-disable-line global-require
    if (!(await MaterialItem.exists({ key: ac.cableKey, archived: false }))) problems.push(`The selected AC cable (${ac.cableKey}) is no longer in the Price Book.`);
  } else if (!(catalog.AC_CABLE_SIZES || []).includes(ac.cableSize)) problems.push(`The selected AC cable (${ac.cableSize}) is not in the reference table.`);

  // The BOQ must carry the configuration: total metres (an override may add, never remove) and lugs.
  const circuits = ac.circuits || er.inverterQty || 1;
  const runsText = `${ei.acLengthM} m route x ${ac.parallelRuns} run${ac.parallelRuns > 1 ? 's' : ''}${circuits > 1 ? ` x ${circuits} circuits` : ''}`;
  const cableLine = (revision.boqLines || []).find(l => l.component === 'AC Cable');
  const expectedMetres = Math.round(Number(ei.acLengthM) * ac.parallelRuns * circuits * 1000) / 1000;
  if (!cableLine || !(cableLine.qty >= expectedMetres - 1e-6)) problems.push(`The BOQ AC Cable quantity (${cableLine ? cableLine.qty : 'missing'} m) is below the ${expectedMetres} m the sizing requires (${runsText}).`);
  const lugLine = (revision.boqLines || []).find(l => l.component === 'AC Cable Lugs');
  const expectedLugs = ac.parallelRuns * 2 * circuits;
  if (!lugLine || !(lugLine.qty >= expectedLugs)) problems.push(`The BOQ AC Cable Lugs quantity (${lugLine ? lugLine.qty : 'missing'}) is below the ${expectedLugs} lug sets the sizing requires.`);
  return { applicable: true, ok: !problems.length, problems };
}

module.exports = { buildBoq, runHybrid, priceBoq,computeFeasibility, applyManualOverrides, buildPumpingBoqLines, normalizeEngineeringInput, verifyAcCableSizing, buildOnGridCatalog };
