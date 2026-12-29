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
const { usesRatesMatrix, canonicalCountry, locate } = require('../../utils/commercial/regions');
const { scopeSettings } = require('../../utils/commercial/scopeDefaults');
const { inBase } = require('../../utils/commercial/boqLineRules');
const siteRates = require('./siteRates');
const pricingService = require('./commercialPricingService');
const { applyManualAndPickedLines } = require('./boqManualLines');
const scopeEngine = require('./scopeEngine');
const hybridSizing = require('./hybridSizingEngine');
const hybridSizingConfig = require('./hybridSizingConfigService');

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
      // Likewise every Hybrid line listed for the engineer (boqService.js#runHybrid) once completed.
      ...((line.component === onGrid.DC_BREAKER_COMPONENT || line.placeholder) && total != null ? { flag: null } : {}),
      lineNo,
      qty, unitPrice,
      total,
      autoQty: line.qty, autoUnitPrice: line.unitPrice,
      source: 'override', notes: override.notes || line.notes,
    };
  });
}

async function buildOnGridCatalog(country, region, { area = null, engineSettings = null } = {}) {
  const [pvItems, invItems, dcItems, brkItems, adbItems, acItems, lugItems] = await Promise.all([
    priceBook.getItemsByCategory('PV Modules'),
    priceBook.getItemsByCategory('On-Grid Inverter'),
    priceBook.getItemsByCategory('DC Cable'),
    priceBook.getItemsByCategory('AC Breaker'),
    priceBook.getItemsByCategory('AC Distribution Board'),
    priceBook.getItemsByCategory('AC Cable'),
    priceBook.getItemsByCategory('Cable Lug'),
  ]);
  // Region Management (18 Dec 2026): the project's installation row and its transport row (Cairo row,
  // distance band, or the region's own row) are resolved once here (siteRates.js).
  let rates = {};
  let site = null;
  if (usesRatesMatrix(country)) {
    const shape = ratesMatrix.toEngineCatalogShape(await ratesMatrix.getActiveRatesConfig(country));
    site = siteRates.resolveSiteRates(shape, { region, area, settings: engineSettings });
    rates = siteRates.applySiteRates(shape, site);
  }
  return {
    SITE: site,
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

/**
 * Region Management (18 Dec 2026): what the feasibility says about the yield it used - the region's
 * own value, the region it follows (Giza follows Cairo), or the Egypt default when the region has no
 * value yet. The configured basis text describes the Cairo reference only.
 */
function yieldBasisText(pick, region, ei, settings) {
  if (pick.source === 'site') return ei.yieldSourceNote || 'Site-specific value';
  const cairo = 'Cairo - 10th of Ramadan';
  if (pick.source === 'region' && (region === cairo || pick.followsRegion === cairo)) return pick.followsRegion ? `${region}: follows the Cairo yield - ${settings.yield.basis}` : settings.yield.basis;
  if (pick.source === 'region') return pick.followsRegion ? `${region}: follows the ${pick.followsRegion} yield (Pricing Config)` : `${region} yield (Pricing Config)`;
  return region ? `No yield set for ${region} - Egypt default ${settings.yield.defaultKwhPerKwp} kWh/kWp used (Pricing Config)` : settings.yield.basis;
}

/** Site travel inputs: the engineer's own fare wins, else the distance band's fare; Cairo/Giza travel nothing. */
function siteTravel(ei, site) {
  if (!(ei.siteCrew > 0 && ei.siteDays > 0)) return null;
  return {
    crew: ei.siteCrew,
    days: ei.siteDays,
    ...(ei.fareEgp > 0 ? { fareEgp: ei.fareEgp } : site && site.travelFareEgp != null ? { fareEgp: site.travelFareEgp } : {}),
    ...(ei.hotelEgpPerRoomNight > 0 ? { hotelEgpPerRoomNight: ei.hotelEgpPerRoomNight } : {}),
    ...(ei.perDiemEgp > 0 ? { perDiemEgp: ei.perDiemEgp } : {}),
    ...(ei.allowanceEgpPerPersonDay > 0 ? { allowanceEgpPerPersonDay: ei.allowanceEgpPerPersonDay } : {}),
    ...(site && !site.unknown ? { local: site.local } : {}),
  };
}

/** The transport line names where its rate came from (Cairo rates / band and distance / region row). */
function withSiteDescriptions(lines, site) {
  const text = siteRates.transportDescription(site);
  if (!text) return lines;
  return lines.map(l => (l.component === 'Transportation' && l.total != null ? { ...l, description: text } : l));
}

async function runOnGridOrUtility({ category, engineeringInput: rawInput, country, region, area = null, manualOverrides, engineSettings = null }) {
  const engineeringInput = normalizeEngineeringInput(category, rawInput);
  const catalog = await buildOnGridCatalog(country, region, { area, engineSettings });
  // A site that cannot be priced (area needed, band rates not entered) stops with the reason.
  if (catalog.SITE && catalog.SITE.problem) throw new ApiError(catalog.SITE.problem, 400);
  const module_ = await priceBook.resolvePvModule(catalog.PV_MODULES, engineeringInput.pvModuleModel, engineeringInput.pvModuleKey);
  priceBook.assertUsablePvModulePrice(module_);
  const siteCosts = siteTravel(engineeringInput, catalog.SITE);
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
  const lines = applyManualOverrides(withSiteDescriptions(priced, catalog.SITE), manualOverrides);
  const boqTotal = lines.reduce((s, l) => s + (l.total || 0), 0);
  // DESIGN kWp - the basis of the per-kWp lines and the price per kWp (QA finding section 4).
  const kWp = result.boq.designKwp ?? result.boq.finalCapacityKwp;

  // Feasibility is no longer computed here: its capex is the FINAL PRICE incl VAT (QA finding B4 /
  // brief 3.4), which only exists after pricing - see computeFeasibility() below.
  return { engineeringResult: result.design, lines, boqTotal, kWp, siteRates: siteRates.siteSummary(catalog.SITE) };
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
              yieldBasis: yieldBasisText(yieldPick, region, ei, engineSettings),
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
  if (category === 'Hybrid' && engineeringResult?.hybridSizing) {
    // Deal Engine Change: Hybrid Sizing and Feasibility Rules (6 Dec 2026) - the FULL feasibility
    // gate, completed now that the revision's priced CAPEX (incl. VAT) is known. Area fit and DC/AC
    // ratio were already computed at BOQ-build time (runHybrid) and are carried forward UNCHANGED
    // here - only the payback leg (which needs pricing) is computed in this call, through the SAME
    // hybridSizingEngine.feasibilityGate/simplePaybackYears functions, never a second formula.
    const hs = engineeringResult.hybridSizing;
    const ei = engineeringInput || {};
    const generatorLitresPerKwh = ei.generatorLitresPerKwh > 0 ? ei.generatorLitresPerKwh : null;
    const dailyEnergyKwh = hs.inputs?.dailyEnergyKwh;
    const dieselLitresAvoidedPerYear = generatorLitresPerKwh && dailyEnergyKwh > 0 ? generatorLitresPerKwh * dailyEnergyKwh * 365 : 0;
    const payback = hybridSizing.simplePaybackYears({
      capexInclVat: pricing.grossInclVat, dieselLitresAvoidedPerYear,
      dieselPriceEgpPerLitre: hs.inputs?.dieselPriceEgpPerLitre || 0,
      gridKwhAvoidedPerYear: ei.gridKwhAvoidedPerYear || 0, gridTariffEgpPerKwh: ei.gridTariffEgpPerKwh || 0,
    });
    const rules = hs.rules || hybridSizing.DEFAULT_RULES;
    const gate = hybridSizing.feasibilityGate({ fitsArea: hs.pv.fitsArea, areaShortfallKwp: hs.pv.areaShortfallKwp, dcAcRatio: hs.pv.dcAcRatio, paybackYears: payback.years, rules });
    return {
      feasibility: {
        type: 'hybrid',
        status: gate.status, reasons: gate.reasons,
        payback: {
          years: payback.years != null ? Math.round(payback.years * 100) / 100 : null, annualSavings: Math.round(payback.annualSavings * 100) / 100, reason: payback.reason,
          marketBenchmark: { meanYears: rules.marketBenchmarkMeanYears, minYears: rules.marketBenchmarkMinYears, maxYears: rules.marketBenchmarkMaxYears },
        },
        pv: hs.pv, battery: hs.battery, inverter: hs.inverter, generatorRetained: hs.generatorRetained,
        capexInclVat: pricing.grossInclVat,
      },
      dieselComparison: null,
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
async function resolveOffGridInput(engineeringInput, country, region, { area = null, engineSettings = null } = {}) {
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
  let site = null;
  if (usesRatesMatrix(country)) {
    const shape = ratesMatrix.toEngineCatalogShape(await ratesMatrix.getActiveRatesConfig(country));
    // Region Management (18 Dec 2026): installation only (Off-Grid has no transport line) - an added
    // region's "row used today" until its own row is saved.
    site = siteRates.resolveSiteRates(shape, { region, area, settings: engineSettings });
    installRates = siteRates.applySiteRates(shape, site);
    installSource = 'rates';
  }
  return { ei, keys, installRates, installSource, site };
}

async function runOffGrid({ engineeringInput, manualOverrides, country, region, area = null, engineSettings = null }) {
  const { ei, keys, installRates, installSource, site } = await resolveOffGridInput(engineeringInput, country, region, { area, engineSettings });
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
    siteRates: siteRates.siteSummary(site),
    engineeringResult: {
      pv: result.pv,
      battery: result.battery,
      inverter: result.inverter,
      load: result.load,
      installedKwp: result.installedKwp,
      installation: { source: installSource, band: installBand, ratePerKwp: ei.installationRatePerKwp, ...(site && site.installFrom ? { rowUsedToday: site.installFrom } : {}) },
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
  priceBook.assertUsablePvModulePrice(module_);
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
 * Hybrid BOQ (30 Nov 2026, expanded 2 Dec 2026).
 *
 * There is still NO approved Hybrid SIZING rule (no Hybrid workbook exists; Off_Grid.xlsx and
 * On_Grid.xlsx have none), so the main equipment is not sized: the engineer picks the hybrid inverter,
 * the lithium battery and (optionally) the PV modules from the Price Book with their quantities.
 *
 * Everything that DOES have an approved rule is derived from those picks with the existing engines -
 * never a default quantity:
 *   PV side (when PV is picked): DC solar cable (module Isc + Rates-matrix route m/kWp), mounting
 *     structure (structure type x kWp rate), MC4 connectors (Pricing Configuration rule: strings x 2 + 4
 *     from the modules per string, or ceil(modules / 2)), DC circuit breaker (the On-Grid manual line),
 *     earthing and accessories (per kWp), installation and transportation (Rates matrix, region + size band).
 *   AC side (three-phase inverters): AC circuit breaker and AC cable per inverter circuit (On-Grid
 *     sizing on the inverter's rated kW and the route length), cable tray, AC distribution board.
 *     A single-phase inverter is NOT sized with the three-phase tables - its AC lines are listed for the
 *     engineer instead.
 *   Site: travel / accommodation and site personnel from crew x days (same as On-Grid).
 * 2 Dec 2026 (rebuild): the Hybrid BOQ is the UNION of the existing On-Grid BOQ (On_Grid.xlsx "BOQ
 * On-Grid Design", onGridEngine.js) and Off-Grid BOQ (Off_Grid.xlsx "BOQ", offGridEngine.js) item
 * definitions, each common item once (HYBRID_BOQ_STRUCTURE below says where every line comes from):
 *   both     - PV modules, inverter (-> hybrid inverter), mounting, DC cable, AC cable, MC4, cable tray,
 *              earthing, accessories (Off-Grid "Miscellaneous"), installation, transportation
 *   Off-Grid - battery bank (-> lithium battery), DC protection / combiner (one set at the rate input,
 *              exactly as Off-Grid prices it)
 *   On-Grid  - AC circuit breaker, DC circuit breaker (manual line), AC distribution board, travel and
 *              site personnel
 * Items in neither workbook are not added automatically; the engineer adds them with "Add BOQ line"
 * (Price Book item with supplier comparison, or a typed cost) or as a balance-of-system line.
 * Prices come from the Price Book (supplier comparison included); an item without a usable price is
 * never taken as 0. Engineer-typed balance-of-system lines are kept; one named like an automatic line
 * (same name, or starting with it) REPLACES it (never both). Feasibility is not calculated for Hybrid.
 */
const MAX_HYBRID_BOS_LINES = 30;
const HYBRID_STRUCTURE_TYPES = ['Rooftop', 'Ground Mounted', 'Hangar Roof'];
/** Where each Hybrid BOQ line comes from (reported on engineeringResult.structure; tested against both engines). */
const HYBRID_BOQ_STRUCTURE = {
  'Solar PV Modules': { onGrid: 'PV Modules', offGrid: 'Solar PV Modules' },
  'Hybrid Inverter': { onGrid: 'Solar Inverters', offGrid: 'Off-Grid Inverter' },
  'Lithium Battery': { offGrid: 'Battery Bank' },
  'DC Solar Cable': { onGrid: 'DC Solar Cable', offGrid: 'DC Cables' },
  'Mounting Structure': { onGrid: 'Mounting Structure', offGrid: 'Mounting Structure' },
  'MC4 Connectors': { onGrid: 'MC4 Connectors', offGrid: 'MC4 Connectors' },
  'DC Circuit Breaker': { onGrid: 'DC Circuit Breaker' },
  'DC Protection / Combiner': { offGrid: 'DC Protection / Combiner' },
  'AC Circuit Breaker': { onGrid: 'AC Circuit Breaker' },
  'AC Cable': { onGrid: 'AC Cable', offGrid: 'AC Cables' },
  'Cable Tray': { onGrid: 'Cable Tray', offGrid: 'Cable Trays' },
  'AC Distribution Board': { onGrid: 'AC Distribution Board' },
  Earthing: { onGrid: 'Earthing', offGrid: 'Earthing System' },
  Accessories: { onGrid: 'Accessories', offGrid: 'Miscellaneous' },
  Installation: { onGrid: 'Installation', offGrid: 'Installation & Testing' },
  Transportation: { onGrid: 'Transportation', offGrid: 'Transportation' },
  'Travel & Accommodation': { onGrid: 'Travel & Accommodation' },
  'Site Personnel Allowance': { onGrid: 'Site Personnel Allowance' },
};

function positiveQty(v) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null;
}
const round2 = n => Math.round(n * 100) / 100;

/** Candidate shapes for hybridSizingEngine's selection functions, from a real Price Book item. */
const batteryCandidate = item => {
  const capacityKwh = (item.attrs?.voltageV ?? item.n1) > 0 && (item.attrs?.capacityAh ?? item.n2) > 0 ? ((item.attrs?.voltageV ?? item.n1) * (item.attrs?.capacityAh ?? item.n2)) / 1000 : null;
  return { key: item.key, unitPrice: item.unitPrice, capacityKwh, ratedDischargeKw: item.attrs?.ratedDischargeKw ?? null };
};
/**
 * Developer Note Rev 01, P9 (17 Dec 2026): exactly which technical-data fields a lithium battery
 * item is missing - named per field (never "capacity or discharge"), so Procurement knows what to
 * complete on Materials. Nothing is ever filled in or assumed here.
 */
function missingBatteryData(item) {
  const missing = [];
  if (!((item.attrs?.voltageV ?? item.n1) > 0)) missing.push({ field: 'voltageV', label: 'nominal voltage (V) - needed for the usable kWh' });
  if (!((item.attrs?.capacityAh ?? item.n2) > 0)) missing.push({ field: 'capacityAh', label: 'capacity (Ah) - needed for the usable kWh' });
  if (!(item.attrs?.ratedDischargeKw > 0)) missing.push({ field: 'ratedDischargeKw', label: 'rated discharge power (kW)' });
  return missing;
}
const missingDetail = (item, missing) => ({ key: item.key, id: item._id ? String(item._id) : null, category: item.category, fields: missing.map(m => m.field) });
const inverterCandidate = item => ({ key: item.key, unitPrice: item.unitPrice, ratedKw: item.attrs?.ratedKw ?? item.n1 ?? null });

/**
 * Battery (Hybrid Deal Engine completion, section 2): the engineer may PIN a specific Price Book
 * model (ei.batteryKey) - validated against the requirement, exactly as before. WITHOUT a pin, the
 * system AUTOMATICALLY selects the cheapest technically valid configuration from every real
 * "Lithium Batteries" Price Book item - never a guess, never just the lowest unit price. Each
 * candidate is evaluated against its OWN resolved DoD (a battery with its own DoD value needs a
 * genuinely different nameplate capacity than one falling back to the rule's default), so the
 * comparison calls hybridSizingEngine.selectBattery once per candidate (the SAME pure function the
 * manual-pin path and every unit test use - no second selection formula) and keeps the cheapest.
 */
async function resolveBatteryPick({ ei, usableKwh, rules }) {
  const criticalLoadKw = Number(ei.criticalLoadKw);
  if (ei.batteryKey) {
    const item = await priceBook.getItemByKey(ei.batteryKey);
    if (item.category !== 'Lithium Batteries') throw new ApiError(`Price Book item "${item.key}" is a "${item.category}", not a lithium battery.`, 400);
    if (!(typeof item.unitPrice === 'number' && Number.isFinite(item.unitPrice) && item.unitPrice > 0)) {
      throw new ApiError(`Price Book item "${item.key}" (lithium battery) has no valid price - add a supplier or reference price before calculating. A missing price is never taken as 0.`, 400);
    }
    const c = batteryCandidate(item);
    if (!(c.capacityKwh > 0) || !(c.ratedDischargeKw > 0)) {
      const missing = missingBatteryData(item);
      throw new ApiError(
        `Price Book item "${item.key}" (lithium battery) is missing technical data: ${missing.map(m => m.label).join('; ')}. Complete it on Materials (technical data) before calculating. A missing value is never taken as 0 or ignored.`,
        400,
        { missingTechnicalData: [missingDetail(item, missing)] }
      );
    }
    const dod = hybridSizing.resolveDodPct(item.attrs?.dodPct, rules);
    const nameplateKwh = hybridSizing.batteryNameplateCapacityKwh({ usableKwh, dodPct: dod.dodPct });
    const selected = hybridSizing.selectBattery({ candidates: [c], nameplateKwh, criticalLoadKw });
    if (!selected) throw new ApiError(`Price Book item "${item.key}" (lithium battery) cannot meet the ${criticalLoadKw} kW critical load discharge requirement at any quantity. Choose a different battery.`, 400);
    return { item, qty: selected.qty, dod, selectionMethod: 'manual', totalCost: selected.totalCost, nameplateKwh };
  }

  const items = await priceBook.getItemsByCategory('Lithium Batteries');
  let best = null;
  let bestDod = null;
  let bestNameplateKwh = null;
  const allCandidates = [];
  for (const item of items) {
    const c = batteryCandidate(item);
    allCandidates.push(c);
    const dod = hybridSizing.resolveDodPct(item.attrs?.dodPct, rules);
    const nameplateKwh = hybridSizing.batteryNameplateCapacityKwh({ usableKwh, dodPct: dod.dodPct });
    const selected = hybridSizing.selectBattery({ candidates: [c], nameplateKwh, criticalLoadKw });
    if (selected && hybridSizing.cheaperOrTieBreak(selected, best)) {
      best = selected;
      bestDod = dod;
      bestNameplateKwh = nameplateKwh;
    }
  }
  if (!best) {
    const reasons = hybridSizing.explainBatteryRejection({ candidates: allCandidates });
    // P9: an item rejected for missing technical data names EVERY missing field (and is linked by key).
    const incomplete = items.map(it => ({ it, missing: missingBatteryData(it) })).filter(x => x.missing.length);
    const reasonFor = r => {
      const inc = incomplete.find(x => x.it.key === r.key);
      return inc && r.reason !== 'no valid supplier or reference price' ? `missing technical data: ${inc.missing.map(m => m.label).join('; ')}` : r.reason;
    };
    const detail = reasons.length ? reasons.map(r => `Price Book item "${r.key}": ${reasonFor(r)}`).join('; ') : 'no "Lithium Batteries" items exist in the Price Book at all';
    throw new ApiError(
      `No lithium battery in the Price Book can meet the required ${Math.round(usableKwh)} kWh usable capacity and ${criticalLoadKw} kW critical load discharge requirement. Checked: ${detail}.`,
      400,
      incomplete.length ? { missingTechnicalData: incomplete.map(x => missingDetail(x.it, x.missing)) } : null
    );
  }
  const item = items.find(it => it.key === best.key);
  return { item, qty: best.qty, dod: bestDod, selectionMethod: 'auto', totalCost: best.totalCost, nameplateKwh: bestNameplateKwh };
}

/**
 * Hybrid inverter (section 3): same PIN-or-auto-select pattern as the battery above. The minimum
 * required capacity (1.25 x critical load, configurable) is the SAME for every candidate, so this
 * can call hybridSizingEngine.selectHybridInverter once with every real candidate together.
 */
async function resolveInverterPick({ ei, rules }) {
  const criticalLoadKw = Number(ei.criticalLoadKw);
  const minKw = hybridSizing.minHybridInverterKw({ criticalLoadKw, rules });
  if (ei.hybridInverterKey) {
    const item = await priceBook.getItemByKey(ei.hybridInverterKey);
    if (item.category !== 'Hybrid Inverter') throw new ApiError(`Price Book item "${item.key}" is a "${item.category}", not a hybrid inverter.`, 400);
    if (!(typeof item.unitPrice === 'number' && Number.isFinite(item.unitPrice) && item.unitPrice > 0)) {
      throw new ApiError(`Price Book item "${item.key}" (hybrid inverter) has no valid price - add a supplier or reference price before calculating. A missing price is never taken as 0.`, 400);
    }
    const c = inverterCandidate(item);
    if (!(c.ratedKw > 0)) throw new ApiError(`Price Book item "${item.key}" (hybrid inverter) has no rated AC power (kW) in its technical data - complete it before calculating.`, 400);
    const selected = hybridSizing.selectHybridInverter({ candidates: [c], minKw });
    if (!selected) throw new ApiError(`Price Book item "${item.key}" (hybrid inverter) is below the minimum required capacity (${minKw.toFixed(1)} kW = ${rules.inverterSizingFactor} x the ${criticalLoadKw} kW critical load) even at a higher quantity. Choose a different inverter.`, 400);
    return { item, qty: selected.qty, selectionMethod: 'manual', totalCost: selected.totalCost, minKw };
  }

  const items = await priceBook.getItemsByCategory('Hybrid Inverter');
  const candidates = items.map(inverterCandidate);
  const best = hybridSizing.selectHybridInverter({ candidates, minKw });
  if (!best) {
    const reasons = hybridSizing.explainInverterRejection({ candidates });
    const detail = reasons.length ? reasons.map(r => `"${r.key}": ${r.reason}`).join('; ') : 'no "Hybrid Inverter" items exist in the Price Book at all';
    throw new ApiError(`No hybrid inverter in the Price Book can meet the required ${minKw.toFixed(1)} kW minimum capacity (${rules.inverterSizingFactor} x the ${criticalLoadKw} kW critical load). Checked: ${detail}.`, 400);
  }
  const item = items.find(it => it.key === best.key);
  return { item, qty: best.qty, selectionMethod: 'auto', totalCost: best.totalCost, minKw };
}

// Deal Engine Change: Hybrid Sizing and Feasibility Rules, approved by the MD on 6 Dec 2026 (rule-set
// version 1, hybridSizingEngine.js). Section 13's mandatory engineering inputs - missing ANY of
// these blocks the calculation, naming the exact field (same validation experience as the AC cable
// inputs already do below). `peakLoadKw` and `dataSource` are captured for the record (the approved
// document lists them as mandatory inputs) even though no approved formula consumes them yet.
const HYBRID_REQUIRED_INPUTS = [
  { field: 'dailyEnergyKwh', label: 'Daily energy use (kWh)' },
  { field: 'peakLoadKw', label: 'Peak load (kW)' },
  { field: 'dataSource', label: 'Source of daily energy and load data (Bills, Diesel records or Load log)', enum: hybridSizing.DATA_SOURCES },
  { field: 'criticalLoadKw', label: 'Critical load (kW)' },
  { field: 'nightSharePct', label: 'Night share of load (%)', max: 100 },
  { field: 'siteType', label: 'Site type (Commercial site or Remote camp)', enum: hybridSizing.SITE_TYPES },
  { field: 'dieselPriceEgpPerLitre', label: 'Diesel price per litre' },
  { field: 'generatorLitresPerKwh', label: 'Generator litres per kWh (from generator records)' },
  { field: 'generatorSizeKva', label: 'Generator size (kVA)' },
  { field: 'availableAreaM2', label: 'Available roof or ground area (m2)' },
];
function assertHybridInputs(ei) {
  for (const r of HYBRID_REQUIRED_INPUTS) {
    const v = ei[r.field];
    if (r.enum) {
      if (!r.enum.includes(v)) throw new ApiError(`${r.label} is required and must be one of: ${r.enum.join(', ')}.`, 400);
      continue;
    }
    const n = positiveQty(v);
    if (n == null || (r.max != null && n > r.max)) throw new ApiError(`${r.label} is required (a positive number${r.max != null ? ` up to ${r.max}` : ''}).`, 400);
  }
  // Backup hours (section 14.A): optional override of the site-type default - but an override needs
  // a reason (the original default and the override are both kept, never silently swapped).
  if (ei.backupHours != null && positiveQty(ei.backupHours) == null) throw new ApiError('Backup hours must be a positive number when overriding the default.', 400);
}

/** kWh/kWp/year -> kWh/kWp/day (null when not a positive number). */
function annualToDailyYield(annual) {
  return annual > 0 ? Math.round((annual / 365) * 10000) / 10000 : null;
}

async function runHybrid({ engineeringInput = {}, manualOverrides, country = 'Egypt', region = null, area = null, engineSettings = null, projectId = null }) {
  const ei = engineeringInput || {};
  assertHybridInputs(ei);
  const effective = await hybridSizingConfig.getEffectiveConfig(projectId);
  const rules = effective.rules;
  const defaultBackup = hybridSizing.defaultBackupHours(ei.siteType, rules);
  const backupHoursOverridden = ei.backupHours != null && positiveQty(ei.backupHours) !== defaultBackup;
  if (backupHoursOverridden && !String(ei.backupHoursOverrideReason || '').trim()) {
    throw new ApiError(`Backup hours were overridden from the ${ei.siteType} default (${defaultBackup}h) to ${ei.backupHours}h - give a reason for the override.`, 400);
  }
  const usableKwh = hybridSizing.batteryUsableCapacityKwh({ criticalLoadKw: Number(ei.criticalLoadKw), backupHours: positiveQty(ei.backupHours) || defaultBackup });

  // Battery and hybrid inverter (Hybrid Deal Engine completion, sections 2-3): the engineer may pin
  // a specific Price Book model, or let the system automatically select the cheapest technically
  // valid configuration - see resolveBatteryPick/resolveInverterPick above. Never a typed quantity.
  const batteryPick = await resolveBatteryPick({ ei, usableKwh, rules });
  const inverterPick = await resolveInverterPick({ ei, rules });
  const picks = [];
  const picked = {};
  const lineFor = (component, pick) => ({
    component, unit: pick.item.unit || 'pcs', qty: pick.qty, unitPrice: pick.item.unitPrice, total: pick.qty * pick.item.unitPrice,
    ...linePriceFields(pick.item.priceInfo, pick.item.key),
    description: `${pick.item.brand || ''} ${pick.item.model || ''} - ${pick.item.spec || ''}`.trim().slice(0, 200),
  });
  picked['Hybrid Inverter'] = inverterPick;
  picked['Lithium Battery'] = batteryPick;
  picks.push(lineFor('Hybrid Inverter', inverterPick), lineFor('Lithium Battery', batteryPick));

  // PV modules: still an OPTIONAL manual pick (no approved rule to auto-select a module brand/model) -
  // sized from the PV target below, once the inverter capacity (for the DC/AC allocation) is known.
  let pv = null;
  if (ei.pvModuleKey) {
    const item = await priceBook.getItemByKey(ei.pvModuleKey);
    if (item.category !== 'PV Modules') throw new ApiError(`Price Book item "${item.key}" is a "${item.category}", not a PV module.`, 400);
    if (!(typeof item.unitPrice === 'number' && Number.isFinite(item.unitPrice) && item.unitPrice > 0)) {
      throw new ApiError(`Price Book item "${item.key}" (PV module) has no valid price - add a supplier or reference price before calculating. A missing price is never taken as 0.`, 400);
    }
    pv = { item, qty: 1 }; // placeholder; replaced once the target PV kWp is known.
    picked['Solar PV Modules'] = pv;
    picks.push(lineFor('Solar PV Modules', pv));
  }
  const inv = picked['Hybrid Inverter'];
  const bat = picked['Lithium Battery'];
  const invKw = inv.item.attrs?.ratedKw ?? inv.item.n1 ?? null;
  const invQty = Math.round(inv.qty);

  // ---- Hybrid Sizing and Feasibility Rules (approved 6 Dec 2026) - PV target, area cap and allocation.
  const sizingSoFar = hybridSizing.sizeHybridSystem({
    siteType: ei.siteType, dailyEnergyKwh: Number(ei.dailyEnergyKwh), peakLoadKw: Number(ei.peakLoadKw), criticalLoadKw: Number(ei.criticalLoadKw),
    // The RAW battery attribute (never the already-resolved value) - resolveDodPct runs exactly once
    // here so `fromBatteryData` genuinely reflects whether the battery's OWN technical data had it,
    // not whether an earlier, already-defaulted number happened to look valid on a second pass.
    backupHours: positiveQty(ei.backupHours), batteryDodPct: bat.item.attrs?.dodPct ?? null, nightSharePct: Number(ei.nightSharePct),
    // A partial/hand-built engineSettings (missing .yield entirely) must fall back to the 4.75
    // default, never throw - only a fully-merged engineSettings (dealEngineSettings.js's own
    // getSettings(), what every real caller passes) has a resolvable yield table.
    // Client retest 18 Dec 2026 (yield investigation): the Pricing Config design yield is ANNUAL
    // (kWh/kWp/YEAR, e.g. 1,734 for Cairo); the hybrid rule needs a DAILY yield (kWh/kWp/DAY). It was
    // passed unconverted, so a hybrid PV array came out ~365x too small whenever the full settings were
    // supplied. 1,734 / 365 = 4.75 - the hybrid rule-set's own default - so the two values agree.
    dailyYieldKwhPerKwpPerDay: ei.yieldKwhPerKwp > 0 ? Number(ei.yieldKwhPerKwp) : (engineSettings?.yield ? annualToDailyYield(dealEngineSettings.resolveYield(engineSettings, region, null)?.kwhPerKwp) : null) || 4.75,
    availableAreaM2: Number(ei.availableAreaM2), m2PerKwp: ei.m2PerKwp > 0 ? Number(ei.m2PerKwp) : null,
    selectedHybridInverterKw: invKw * invQty, rules,
  });
  // PV modules are sized to the HYBRID side's own allocation plus whatever goes to the on-grid side -
  // i.e. the full achievable PV kWp (section 14.I) - never a typed quantity.
  if (pv) {
    const pmaxW = pv.item.attrs?.pmaxW || pv.item.n1 || null;
    if (!(pmaxW > 0)) throw new ApiError(`Price Book item "${pv.item.key}" (PV module) has no rated power (Wp) in its technical data - complete it before calculating.`, 400);
    const targetKwp = sizingSoFar.pv.achievableKwp;
    const qty = Math.max(1, Math.ceil((targetKwp * 1000) / pmaxW));
    pv = { ...pv, qty };
    picked['Solar PV Modules'] = pv;
    const idx = picks.findIndex(l => l.component === 'Solar PV Modules');
    if (idx >= 0) picks[idx] = { ...picks[idx], qty, total: qty * picks[idx].unitPrice };
  }
  const pmaxW = pv ? pv.item.attrs?.pmaxW || pv.item.n1 || null : null;
  const pvKwp = pv && pmaxW > 0 ? Math.round(((pv.qty * pmaxW) / 1000) * 1000) / 1000 : null;

  // Engineering inputs of the balance of system (all optional - a missing one lists its line instead).
  const acPhases = [1, 3].includes(Number(ei.acPhases)) ? Number(ei.acPhases) : null;
  const acLengthM = positiveQty(ei.acLengthM);
  const structureType = HYBRID_STRUCTURE_TYPES.includes(ei.structureType) ? ei.structureType : null;
  const modulesPerString = positiveQty(ei.modulesPerString) ? Math.round(Number(ei.modulesPerString)) : null;
  const strings = pv && modulesPerString ? Math.ceil(pv.qty / modulesPerString) : null;

  const catalog = await buildOnGridCatalog(country, region, { area, engineSettings });
  const auto = [];
  const open = (component, description, unit, flag) => auto.push({ component, description, unit, qty: null, unitPrice: null, total: null, flag, placeholder: true });
  const priced = (src) => (src && src.priceInfo ? linePriceFields(src.priceInfo, src.key) : {});

  // ---- PV side
  let dcLengthM = null;
  if (pv) {
    const moduleShape = priceBook.toPvModuleShape([pv.item])[0];
    const routeMPerKwp = catalog.DC_CABLE_ROUTE_M_PER_KWP > 0 ? catalog.DC_CABLE_ROUTE_M_PER_KWP : 8;
    if (!(moduleShape.isc > 0)) {
      open('DC Solar Cable', 'PV DC solar cable', 'm', `The PV module "${pv.item.key}" has no short-circuit current (Isc) in the Price Book - complete its technical data, or enter the cable on the BOQ tab.`);
    } else {
      try {
        const dc = onGrid.sizeDcCable({ module: moduleShape, finalModules: pv.qty, cables: catalog.DC_CABLES, designKwp: pvKwp, routeMPerKwp, brand: ei.dcCableBrand || null });
        dcLengthM = dc.lengthM;
        auto.push({ component: 'DC Solar Cable', description: `${dc.brand} ${dc.cableSizeMm2} mm2 - ${routeMPerKwp} m per kWp`, unit: 'm', qty: dc.lengthM, unitPrice: dc.pricePerM, total: dc.totalCost, ...priced(catalog.DC_CABLES.find(c => c.brand === dc.brand && c.sizeMm2 === dc.cableSizeMm2)) });
      } catch (err) {
        open('DC Solar Cable', 'PV DC solar cable', 'm', `${err.message} - add it to the Price Book or enter the cable on the BOQ tab.`);
      }
    }
    if (!structureType) {
      open('Mounting Structure', 'PV mounting structure', 'kWp', 'Choose the mounting structure type on the Engineering Input tab.');
    } else {
      try {
        const s = onGrid.sizeMountingStructure({ finalModules: pv.qty, module: moduleShape, structureType, structureRates: catalog.MOUNTING_STRUCTURE_RATES, capacityKwp: pvKwp });
        auto.push({ component: 'Mounting Structure', description: structureType, unit: 'kWp', qty: s.capacityKwp, unitPrice: s.ratePerKwp, total: s.totalCost });
      } catch (err) {
        open('Mounting Structure', `PV mounting structure - ${structureType}`, 'kWp', `${err.message} - set the rate in the Rates matrix or enter it on the BOQ tab.`);
      }
    }
    const mc4Rule = engineSettings?.mc4?.rule || 'strings';
    const mc4Price = engineSettings?.mc4?.unitPriceEgp ?? catalog.MC4_CONNECTOR_PRICE_PER_PIECE;
    if (mc4Rule !== 'modulePairs' && !strings) {
      open('MC4 Connectors', 'MC4 PV Connector', 'pcs', 'Enter the modules per string on the Engineering Input tab (MC4 = strings x 2 + 4).');
    } else {
      const mc4 = onGrid.sizeMc4({ totalStrings: strings || 0, modules: pv.qty, rule: mc4Rule, pricePerPiece: mc4Price });
      auto.push({ component: 'MC4 Connectors', description: mc4.rule === 'modulePairs' ? 'MC4 PV Connector pairs - ceil(modules / 2)' : `MC4 PV Connector - ${strings} strings x 2 + 4`, unit: mc4.unit, qty: mc4.quantity, unitPrice: mc4.unitPrice, total: mc4.totalCost });
    }
    auto.push({ component: onGrid.DC_BREAKER_COMPONENT, description: 'DC circuit breaker', matchText: 'DC circuit breaker', unit: 'pcs', qty: null, unitPrice: null, total: null, flag: onGrid.DC_BREAKER_FLAG, placeholder: true });
    // Off-Grid BOQ line 8 (Off_Grid.xlsx BOQ, offGridEngine.js): DC protection / combiner, one set at the
    // DC protection price input - the same definition Off-Grid uses.
    const dcProtectionPrice = positiveQty(ei.dcProtectionPrice);
    if (dcProtectionPrice) auto.push({ component: 'DC Protection / Combiner', description: 'DC protection and combiner (Off-Grid BOQ item) - one set', unit: 'set', qty: 1, unitPrice: dcProtectionPrice, total: dcProtectionPrice });
    else open('DC Protection / Combiner', 'DC protection and combiner (Off-Grid BOQ item) - one set', 'set', 'Enter the DC protection / combiner price on the Engineering Input tab (Off-Grid BOQ item, one set), or 0 and 0 on the BOQ tab if not needed.');
  }

  // ---- AC side (each inverter on its own breaker-protected circuit, as On-Grid)
  let acRouteM = null;
  const acNote = !(invKw > 0)
    ? `The hybrid inverter "${inv.item.key}" has no rated AC power (kW) in the Price Book - complete its technical data, or enter the line on the BOQ tab.`
    : acPhases == null
      ? 'Choose single- or three-phase for the inverter output on the Engineering Input tab.'
      : acPhases === 1
        ? 'Single-phase inverter: the AC cable and breaker tables cover three-phase 400 V circuits only - enter this line on the BOQ tab.'
        : null;
  if (acNote) {
    open('AC Circuit Breaker', 'Inverter AC output circuit breaker', 'pcs', acNote);
    open('AC Cable', 'Inverter AC output / grid connection cable', 'm', acNote);
  } else {
    let breaker = null;
    try {
      breaker = onGrid.selectAcBreaker({ inverterRatedKw: invKw, inverterQty: invQty, breakers: catalog.AC_BREAKERS });
      auto.push({ component: 'AC Circuit Breaker', description: `${breaker.ratingA} A ${breaker.type}`, unit: 'pcs', qty: invQty, unitPrice: breaker.unitPrice, total: breaker.totalCost, ...priced(catalog.AC_BREAKERS.find(b => b.ratingA === breaker.ratingA && b.type === breaker.type)) });
    } catch (err) {
      open('AC Circuit Breaker', 'Inverter AC output circuit breaker', 'pcs', `${err.message} - add one to the Price Book or enter it on the BOQ tab.`);
    }
    if (!acLengthM) {
      open('AC Cable', 'Inverter AC output / grid connection cable', 'm', 'Enter the AC cable route length (m) on the Engineering Input tab.');
    } else {
      const unit = onGrid.sizeAcCable({ inverterRatedKw: invKw, acLengthM, catalog, breakerRatingA: breaker?.ratingA ?? null });
      acRouteM = acLengthM * invQty;
      const lengthM = unit.lengthM != null ? unit.lengthM * invQty : null;
      const totalCost = unit.totalCost != null ? round2(unit.totalCost * invQty) : null;
      auto.push({
        component: 'AC Cable', description: unit.cableSize ? `${unit.cableSize} - ${acLengthM} m${invQty > 1 ? ` x ${invQty} inverter circuits` : ''}` : 'Inverter AC output cable', matchText: unit.cableSize || undefined,
        unit: 'm', qty: lengthM, unitPrice: unit.pricePerM, total: totalCost, flag: unit.flag || null, ...(unit.cableKey ? priced(catalog.AC_CABLES.find(c => c.key === unit.cableKey)) : {}),
      });
    }
  }
  if (acRouteM != null || dcLengthM != null) {
    const tray = onGrid.sizeCableTray({ dcCableLengthM: dcLengthM || 0, acCableLengthM: acRouteM || 0, rolls: catalog.CABLE_TRAY_ROLLS });
    if (tray.totalRolls > 0) auto.push({ component: 'Cable Tray', description: tray.description, unit: 'roll', qty: tray.totalRolls, unitPrice: round2(tray.totalCost / tray.totalRolls), total: tray.totalCost });
  }
  if (pvKwp > 0) {
    const adb = onGrid.selectAcDistributionBoard({ selectedCapacityKwp: pvKwp, boards: catalog.AC_DISTRIBUTION_BOARDS });
    if (adb.unitPrice != null) auto.push({ component: 'AC Distribution Board', description: adb.dimensionsCm, unit: 'pcs', qty: adb.quantity ?? 1, unitPrice: adb.unitPrice, total: adb.totalCost, ...priced(catalog.AC_DISTRIBUTION_BOARDS.find(b => b.dimensionsCm === adb.dimensionsCm)) });
    else open('AC Distribution Board', 'AC distribution board', 'pcs', `No AC distribution board for ${pvKwp} kWp in the Price Book - add one or enter it on the BOQ tab.`);
  } else {
    open('AC Distribution Board', 'AC distribution board', 'pcs', 'No PV array: the board is chosen by PV kWp - enter it on the BOQ tab.');
  }


  // ---- Per-kWp works, installation and transport (PV kWp, as On-Grid)
  const isEgypt = country === 'Egypt';
  if (pvKwp > 0) {
    const earthingRate = catalog.EARTHING_RATE_EGP_PER_KWP > 0 ? catalog.EARTHING_RATE_EGP_PER_KWP : 100;
    const accessoriesRate = engineSettings?.accessoriesRateEgpPerKwp > 0 ? engineSettings.accessoriesRateEgpPerKwp : catalog.ACCESSORIES_RATE_EGP_PER_KWP > 0 ? catalog.ACCESSORIES_RATE_EGP_PER_KWP : 85;
    auto.push({ component: 'Earthing', description: `Earthing works - ${earthingRate} EGP per kWp`, unit: 'kWp', qty: pvKwp, unitPrice: earthingRate, total: round2(pvKwp * earthingRate) });
    auto.push({ component: 'Accessories', description: `PV system accessories - ${accessoriesRate} EGP per kWp`, unit: 'kWp', qty: pvKwp, unitPrice: accessoriesRate, total: round2(pvKwp * accessoriesRate) });
    if (isEgypt) {
      const iBand = onGrid.installationBand(pvKwp);
      const iRate = catalog.INSTALL_RATES_BY_REGION[region]?.[iBand - 1];
      if (iRate == null) open('Installation', 'Installation labor', 'kWp', `Region "${region}" is not in the installation Rates matrix - enter the rate on the BOQ tab.`);
      else auto.push({ component: 'Installation', description: `Installation labor - Rates matrix: ${region}, band ${iBand}`, unit: 'kWp', qty: pvKwp, unitPrice: iRate, total: round2(pvKwp * iRate) });
      const tBand = onGrid.transportBand(pvKwp);
      const tRate = catalog.TRANSPORT_RATES_BY_REGION[region]?.[tBand - 1];
      if (tRate == null) open('Transportation', 'Transportation', 'lot', catalog.SITE && catalog.SITE.problem ? `${catalog.SITE.problem} Or enter it on the BOQ tab.` : `Region "${region}" is not in the transport Rates matrix - enter it on the BOQ tab.`);
      else auto.push({ component: 'Transportation', description: `${siteRates.transportDescription(catalog.SITE) || region} - Rates matrix band ${tBand}`, unit: 'lot', qty: 1, unitPrice: tRate, total: round2(tRate) });
    } else {
      open('Installation', 'Installation labor', 'kWp', 'Outside Egypt there is no Rates matrix - enter the installation rate on the BOQ tab.');
      open('Transportation', 'Transportation - quote required outside Egypt', 'lot', 'Outside Egypt there is no Rates matrix - enter the transport cost on the BOQ tab.');
    }
  } else {
    open('Installation', 'Installation labor', 'lot', 'No PV array: there is no kWp basis for the Rates matrix - enter the installation on the BOQ tab.');
    open('Transportation', 'Transportation', 'lot', 'No PV array: there is no kWp basis for the Rates matrix - enter the transport on the BOQ tab.');
  }
  const siteIn = siteTravel(ei, catalog.SITE);
  const site = siteIn ? onGrid.computeSiteCosts({ region, ...siteIn }) : null;
  if (site && site.travel > 0) auto.push({ component: 'Travel & Accommodation', description: `Fares ${site.fares} + hotels ${site.roomNights} room-nights + per diem (crew ${site.crew}, ${site.days} days)`, unit: 'lot', qty: 1, unitPrice: round2(site.travel), total: round2(site.travel), costGroup: 'Site' });
  if (site && site.personnel > 0) auto.push({ component: 'Site Personnel Allowance', description: `${site.crew} crew x ${site.days} days x ${site.rates.allowanceEgpPerPersonDay} EGP`, unit: 'person-day', qty: site.crew * site.days, unitPrice: site.rates.allowanceEgpPerPersonDay, total: round2(site.personnel), costGroup: 'Site' });

  // ---- Engineer-typed balance-of-system lines: kept; one named like an automatic line replaces it.
  const bos = Array.isArray(ei.balanceOfSystem) ? ei.balanceOfSystem : [];
  if (bos.length > MAX_HYBRID_BOS_LINES) throw new ApiError(`At most ${MAX_HYBRID_BOS_LINES} balance-of-system lines.`, 400);
  const pickedNames = new Set(picks.map(l => l.component.toLowerCase()));
  const seen = new Set();
  const manual = [];
  for (const [i, raw] of bos.entries()) {
    const component = String(raw?.component || '').trim().slice(0, 120);
    if (!component) throw new ApiError(`Balance-of-system line ${i + 1}: enter a description.`, 400);
    const k = component.toLowerCase();
    if (seen.has(k) || pickedNames.has(k)) throw new ApiError(`Balance-of-system line "${component}" is listed twice - each line needs its own name.`, 400);
    seen.add(k);
    const qty = positiveQty(raw.qty);
    if (qty == null) throw new ApiError(`Balance-of-system line "${component}": enter a quantity above 0.`, 400);
    const unitPrice = typeof raw.unitPrice === 'string' && raw.unitPrice.trim() !== '' ? Number(raw.unitPrice) : raw.unitPrice;
    if (!(typeof unitPrice === 'number' && Number.isFinite(unitPrice) && unitPrice > 0)) throw new ApiError(`Balance-of-system line "${component}": enter its unit price (above 0).`, 400);
    manual.push({ component, unit: String(raw.unit || 'lot').slice(0, 20), qty, unitPrice, total: qty * unitPrice, source: 'manual', description: 'Entered by the engineer' });
  }
  // An engineer line whose name starts with an automatic line's name ("Installation & Testing" ->
  // "Installation", "AC Cable 4x16 mm2" -> "AC Cable") is that line, priced by the engineer: the
  // automatic one is dropped so the BOQ never carries both.
  const isReplaced = l => manual.some(m => m.component.toLowerCase().startsWith(l.component.toLowerCase()));
  const replacedByEngineer = auto.filter(isReplaced).map(l => l.component);
  const ordered = [...picks, ...auto.filter(l => !isReplaced(l)), ...manual].map((l, i) => ({ no: i + 1, ...l }));

  const finalLines = applyManualOverrides(ordered, manualOverrides);
  const boqTotal = finalLines.reduce((s, l) => s + (l.total || 0), 0);
  const batteryV = bat.item.attrs?.voltageV ?? bat.item.n1 ?? null;
  const batteryAh = bat.item.attrs?.capacityAh ?? bat.item.n2 ?? null;
  return {
    siteRates: siteRates.siteSummary(catalog.SITE),
    engineeringResult: {
      method: 'hybrid-sizing-rules-v1',
      sizingNote: 'The hybrid inverter, lithium battery and PV module MODELS are chosen from the Price Book; their QUANTITIES are sized automatically from the approved Hybrid Sizing and Feasibility Rules (6 Dec 2026, rule-set version 1). The BOQ combines the On-Grid and Off-Grid BOQ items (each common item once); the balance of system is derived from the selections with the existing rules (Price Book, Rates matrix, Pricing Configuration, Off-Grid DC protection rate).',
      structure: Object.fromEntries(finalLines.map(l => [l.component, HYBRID_BOQ_STRUCTURE[l.component] || { engineer: true }])),
      feasibilityNote: 'Simple payback needs the revision\'s priced CAPEX (incl. VAT) - computed once the revision is priced (commercialPricingService), not at BOQ-build time; area fit and DC/AC ratio are already known here.',
      inverter: {
        key: inv.item.key, brand: inv.item.brand, model: inv.item.model, qty: inv.qty, ratedKw: invKw, totalKw: invKw > 0 ? invKw * inv.qty : null, acPhases,
        unitPrice: inv.item.unitPrice, totalCost: inv.totalCost, minKwRequired: inv.minKw,
        selectionMethod: inv.selectionMethod, supplierCode: inv.item.priceInfo?.supplierCode || null, supplierName: inv.item.priceInfo?.supplierName || null,
      },
      battery: {
        key: bat.item.key, brand: bat.item.brand, model: bat.item.model, qty: bat.qty, voltageV: batteryV, capacityAh: batteryAh,
        totalKwh: batteryV > 0 && batteryAh > 0 ? Math.round(((batteryV * batteryAh * bat.qty) / 1000) * 100) / 100 : null,
        dodPctUsed: bat.dod?.dodPct ?? null, dodFromBatteryData: bat.dod?.fromBatteryData ?? false, nameplateKwhRequired: bat.nameplateKwh,
        unitPrice: bat.item.unitPrice, totalCost: bat.totalCost,
        selectionMethod: bat.selectionMethod, supplierCode: bat.item.priceInfo?.supplierCode || null, supplierName: bat.item.priceInfo?.supplierName || null,
      },
      pv: pv ? { key: pv.item.key, qty: pv.qty, pmaxW, kWp: pvKwp, modulesPerString, strings } : null,
      balanceOfSystem: { structureType, acLengthM, acPhases, dcLengthM, acRouteM, openLines: finalLines.filter(l => l.total == null).map(l => l.component), replacedByEngineer },
      batteryLineTotal: finalLines.find(l => l.component === 'Lithium Battery')?.total || 0,
      // Everything the Hybrid Sizing and Feasibility Rules computed - area fit, DC/AC ratio and the
      // PARTIAL feasibility gate (payback not yet known here). revisionService.js re-derives the FULL
      // feasibility (with payback) once pricing exists, feeding this same block back in.
      hybridSizing: {
        ruleSetVersion: sizingSoFar.ruleSetVersion,
        // The exact rule thresholds used, carried forward so computeFeasibility() (sync, called after
        // pricing - no second database read) can complete the feasibility gate with the now-known
        // CAPEX without re-fetching the config and risking a different version mid-calculation.
        rules,
        // The exact configuration SNAPSHOT this revision was sized with (project-specific Hybrid
        // Rules, 6 Dec 2026 completion): the global version, and - when this project has its own
        // overrides - which rules were overridden and the project's own config version. A later
        // change to either never alters an already-saved revision (same convention as
        // pricingConfigApplied on the commercial pricing side).
        configVersion: effective.version,
        projectConfigVersion: effective.scope?.projectVersion || null,
        overriddenRules: effective.scope?.overrides || [],
        backupHours: { ...sizingSoFar.backupHours, overrideReason: backupHoursOverridden ? String(ei.backupHoursOverrideReason || '').trim() : null },
        dod: sizingSoFar.dod,
        battery: sizingSoFar.battery,
        inverter: sizingSoFar.inverter,
        pv: sizingSoFar.pv,
        feasibility: sizingSoFar.feasibility,
        generatorRetained: sizingSoFar.generatorRetained,
        inputs: {
          siteType: ei.siteType, dailyEnergyKwh: Number(ei.dailyEnergyKwh), peakLoadKw: Number(ei.peakLoadKw), dataSource: ei.dataSource,
          criticalLoadKw: Number(ei.criticalLoadKw), nightSharePct: Number(ei.nightSharePct),
          dieselPriceEgpPerLitre: Number(ei.dieselPriceEgpPerLitre), generatorLitresPerKwh: Number(ei.generatorLitresPerKwh), generatorSizeKva: Number(ei.generatorSizeKva),
          availableAreaM2: Number(ei.availableAreaM2),
        },
      },
    },
    lines: finalLines,
    boqTotal,
    kWp: pvKwp,
  };
}

const scopeOf = l => l.scopeKey || 'main';
const sameLine = (entry, line) => entry.component === line.component && (entry.scopeKey || 'main') === scopeOf(line);

/** F-02: lines the user removed stay removed, and a scale-down stays, through every calculation. */
function applyLineChoices(lines, removedLines = [], lineEdits = []) {
  if (!removedLines.length && !lineEdits.length) return lines;
  // A locked line (WB-40) leaves only through the locked-line action, which records it as locked.
  return lines.filter(l => !removedLines.some(r => sameLine(r, l) && (!l.locked || r.locked))).map(line => {
    const edit = lineEdits.find(e => sameLine(e, line));
    if (!edit) return line;
    const out = { ...line };
    for (const k of ['customerDescription', 'internalNote', 'zeroCostReason']) if (edit[k]) out[k] = edit[k];
    if (edit.showToCustomer === false) out.showToCustomer = false;
    if (edit.classification && edit.classification !== 'included') out.classification = edit.classification;
    if (edit.byClient === true) Object.assign(out, { byClient: true, unitPrice: 0, total: 0, flag: null });
    else {
      if (edit.byClient === false) delete out.byClient;
      if (edit.zeroCostReason && out.source !== 'override') Object.assign(out, { unitPrice: 0, total: 0, flag: null });
    }
    return out;
  });
}

async function buildBoq({ category, engineeringInput, country: rawCountry, region, area = null, manualOverrides = {}, engineSettings = null, supplierSelections = new Map(), manualLines = [], itemPicks = [], projectId = null, engineeringMode = null, scopes = null, extraScopes = [], removedLines = [], lineEdits = [] }) {
  // One spelling for every engine (onGridEngine compares to 'Egypt'): a project stored as "egypt" before
  // the country fix is priced exactly like an "Egypt" one.
  const country = canonicalCountry(rawCountry) || rawCountry;
  const project = { country, region, area };
  const engineContext = { project, scopes: scopes || scopeSettings(null), areaSettings: engineSettings };
  // Supplier selection (boqSupplierSelection.js), once for every category: a manual supplier choice
  // re-prices its line from that supplier's offer (under any typed override), then the BOQ total is
  // the sum of the lines as before.
  // A4 (D-5): AUTO lines of simple rated items take the lowest valid supplier price among every
  // Price Book item meeting the same requirement (equivalentPricing.js), before manual choices apply.
  const withSelections = async built => {
    const taken = new Set(built.lines.map(l => l.component));
    const extras = [];
    const extraLines = [];
    const warnings = [...(built.warnings || [])];
    const oms = built.om ? [{ scopeKey: 'main', om: built.om }] : [];
    for (const scope of extraScopes) {
      // eslint-disable-next-line no-await-in-loop
      const s = await scopeEngine.buildScope(scope.category, scope.engineeringInput, { ...engineContext, combinedWithPv: true, scopeKey: scope.key });
      const named = s.lines.map(l => (taken.has(l.component) ? { ...l, component: `${l.component} (${scopeEngine.SCOPE_WORDS[scope.key]})` } : l));
      named.forEach(l => taken.add(l.component));
      extraLines.push(...applyManualOverrides(named, manualOverrides));
      extras.push({ key: scope.key, category: scope.category, engineeringInput: scope.engineeringInput, engineeringResult: resultWithOpenItems(s) });
      warnings.push(...s.warnings);
      if (s.om) oms.push({ scopeKey: scope.key, om: s.om });
    }
    const chosen = applyLineChoices([...built.lines, ...extraLines], removedLines, lineEdits);
    // 1 Dec 2026: BOQ-tab lines and picked items are rebuilt into the BOQ on every calculation (boqManualLines.js).
    const needsRates = manualLines.some(m => m.rateKey && typeof m.unitPrice !== 'number');
    const rates = needsRates ? await scopeEngine.ratesFor(project, ratesSite(project, engineSettings)) : null;
    const withManual = await applyManualAndPickedLines(chosen, { manualLines, itemPicks, rates });
    const lines = scopeEngine.applyContingency(applySupplierSelections(await priceAcrossEquivalents(withManual, supplierSelections), supplierSelections));
    return { ...built, lines, boqTotal: lines.filter(inBase).reduce((s, l) => s + (l.total || 0), 0), extraScopes: extras, warnings, oms };
  };
  // B-05: a basic-mode BOQ is the typed lines only - no engine runs and nothing is sized.
  if (engineeringMode === 'basic') return withSelections({ engineeringResult: {}, lines: [], kWp: null });
  if (category === 'On-Grid C&I' || category === 'Utility Scale') return withSelections(await runOnGridOrUtility({ category, engineeringInput, country, region, area, manualOverrides, engineSettings }));
  if (category === 'Off-Grid') return withSelections(await runOffGrid({ engineeringInput, manualOverrides, country, region, area, engineSettings }));
  if (category === 'Agriculture Pumping') return withSelections(await runAgriculturePumping({ engineeringInput, manualOverrides }));
  if (category === 'Hybrid') return withSelections(await runHybrid({ engineeringInput, manualOverrides, country, region, area, engineSettings, projectId }));
  if (scopeEngine.engineFor(category)) {
    const s = await scopeEngine.buildScope(category, engineeringInput, engineContext);
    return withSelections({ engineeringResult: resultWithOpenItems(s), lines: applyManualOverrides(s.lines, manualOverrides), kWp: null, warnings: s.warnings, om: s.om });
  }
  throw new ApiError(`Category "${category}" has no engineering calculation - price it with BOQ lines.`, 400);
}

// B-15: what still stops "Complete" is kept with the result, so reading a project never re-runs an engine.
function resultWithOpenItems({ result, errors }) {
  const openItems = errors.filter(e => e.completionOnly).map(({ field, message }) => ({ field, message }));
  return openItems.length ? { ...result, openItems } : result;
}

const ratesSite = (project, settings) => locate(project.region, project.area || null, settings);

/**
 * Prices a BOQ with an explicit set of levers (the caller - revisionService.js - resolves them from
 * the Finance configuration for a new revision, or from the revision's own stored levers on a
 * recalculation). There are no hidden defaults here: a lever not supplied is 0.
 */
function priceBoq({ boqTotal, kWp, vatPct, levers = {}, discountAuthorityPct = null, lines = null }) {
  // Part A3: with the lines (each with its own category addition / discount) the price is per line.
  // The method travels with the levers (pricingService.pricingLeversOf / the configuration), never from a request.
  const pricing = pricingService.priceCommercialRevision({ cogs: boqTotal, kWp, vatPct, ...pricingService.pickLevers(levers), pricingMethod: levers.pricingMethod, lines });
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
  // B-18: a basic-mode BOQ is typed by hand - there is no calculated feeder to verify.
  if (revision.engineeringMode === 'basic' || !(category === 'On-Grid C&I' || category === 'Utility Scale')) return { applicable: false, ok: true, problems: [] };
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
  const settingsNow = dealEngineSettings.engineSettings(await require('./pricingConfigService').getEffectiveConfig(project._id));
  const catalog = await buildOnGridCatalog(canonicalCountry(project.country) || project.country, project.region, { area: project.area || null, engineSettings: settingsNow });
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

/**
 * Final numeric gate before a revision's BOQ lines are persisted (createRevision/
 * recomputeCurrentRevision in revisionService.js both run every line through this). A line that is
 * genuinely not yet priced carries `unitPrice: null` with a `flag` explaining why (every engine in
 * this file uses that exact convention for a manual-entry placeholder) - that is allowed. What must
 * NEVER reach MongoDB is NaN, Infinity, undefined, or any other non-finite value: those mean a
 * calculation produced garbage, not that pricing is honestly pending, and Mongoose's own response to
 * them (a bare "Cast to Number failed for value NaN") names neither the product nor the reason.
 * Collects every bad line in one pass - Phase 4's "validate all of them before committing the revision",
 * not a fail-fast-on-the-first-one that hides the rest.
 */
function assertValidBoqLinePrices(lines) {
  const bad = (lines || []).filter(l => l.unitPrice !== null && !(typeof l.unitPrice === 'number' && Number.isFinite(l.unitPrice) && l.unitPrice >= 0));
  if (!bad.length) return;
  const detail = bad.map(l => `${l.component || l.description || 'a BOQ line'} (${l.unitPrice})`).join('; ');
  throw new ApiError(
    `Unable to calculate pricing: ${bad.length} BOQ line${bad.length > 1 ? 's have' : ' has'} no valid price - ${detail}. Please update the supplier Price Book or configure a reference price for the affected item${bad.length > 1 ? 's' : ''}.`,
    400,
    { invalidBoqLines: bad.map(l => ({ component: l.component || null, materialItemKey: l.materialItemKey || null, unitPrice: l.unitPrice })) }
  );
}

module.exports = {
  missingBatteryData, HYBRID_BOQ_STRUCTURE, buildBoq, runHybrid, priceBoq, computeFeasibility, applyManualOverrides, buildPumpingBoqLines, normalizeEngineeringInput, verifyAcCableSizing, buildOnGridCatalog, assertValidBoqLinePrices };
