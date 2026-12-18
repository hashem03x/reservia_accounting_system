// On-Grid / Utility-Scale engineering + BOQ engine.
//
// Ported formula-by-formula from On_Grid.xlsx, sheets `Estimator Input`, `On-Grid Design` and
// `BOQ On-Grid Design` (Utility-Scale BOQ reuses this same engine for equipment - see
// utilityEngine.js for its own manual adder lines). Every exported function cites the exact
// source cell(s) in a comment. Pure functions: no DB access, no HTTP - the catalog/rates data is
// always passed in, never hardcoded here (see catalogData/onGridCatalog.js for the literal Price
// List extraction, and services/commercial/priceBookLookup.js / ratesMatrix.js for the Mongo-backed
// adapters that supply this same shape in production).
//
// Known, deliberately-preserved quirks of the source workbook (see the implementation plan for the
// full discrepancy list) are called out inline rather than "fixed":
//   - the AC cable sizing is permanently self-flagged by the workbook as "VERIFY ENGINEERING";
//   - the installation-rate size band collapses bands 1 and 2 (harmless only because every Egypt
//     region's band-1 and band-2 rate happen to be identical in the live table);
//   - the AC Distribution Board selection sizes against the PRE-string-rounding "required" capacity
//     (Estimator/Design!G8-equivalent), while the mounting structure and DC cable size against the
//     POST-string-rounding "final installed" capacity (Design!D10-equivalent) - these are two
//     different capacity figures in the live workbook, not a bug introduced here.

'use strict';

const SQRT3 = Math.sqrt(3);

// The manual DC Circuit Breaker BOQ line (runOnGridDesign) - completed by the engineer, never sized here.
const DC_BREAKER_COMPONENT = 'DC Circuit Breaker';
const DC_BREAKER_FLAG = 'Manual entry required: enter the quantity and unit price on the BOQ tab (0 and 0 if no DC breaker is needed). There is no automatic DC breaker sizing rule yet.';

function ceil(n) {
  return Math.ceil(n);
}

function round(n, dp = 0) {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
}

/**
 * Estimator Input!B7:B9 and D12:D23 - area+bills kWp estimate and monthly production spread
 * across a 30 kWp reference system's seasonal shape (Estimator Input!E12:E23).
 * @param {{areaM2:number, areaPerKwp:number}} input
 * @param {Record<string,number>} monthlyReference30Kwp
 */
function estimateCapacityFromArea({ areaM2, areaPerKwp }, monthlyReference30Kwp) {
  if (!(areaM2 > 0) || !(areaPerKwp > 0)) return { kWp: 0, monthlyProductionKwh: {}, annualProductionKwh: 0 };
  const kWp = areaM2 / areaPerKwp; // Estimator Input!B9
  const monthlyProductionKwh = {};
  let annualProductionKwh = 0;
  for (const [month, ref30kwp] of Object.entries(monthlyReference30Kwp)) {
    // Estimator Input!D12 = ROUND(kWp/30 * E12, 0)
    const v = round((kWp / 30) * ref30kwp, 0);
    monthlyProductionKwh[month] = v;
    annualProductionKwh += v;
  }
  return { kWp, monthlyProductionKwh, annualProductionKwh };
}

/** On-Grid Design!C8/D8/G8 - PV module quantity, cost and "selected" (pre-string) capacity. */
function sizePvModules({ kWp, module }) {
  const modulesRequired = ceil((kWp * 1000) / module.pmaxW); // C8 = ROUNDUP(kWp*1000/moduleW,0)
  const totalModuleCost = round(modulesRequired * module.pmaxW * module.pricePerWatt, 2); // F8
  const selectedCapacityKwp = round((modulesRequired * module.pmaxW) / 1000, 6); // G8
  return { modulesRequired, totalModuleCost, selectedCapacityKwp, unitPrice: round(module.pmaxW * module.pricePerWatt, 4) };
}

/**
 * On-Grid Design!H10 - suggested max modules/string from inverter DC-voltage and MPPT-voltage
 * limits with cold/hot module voltage. Advisory only; `modulesPerString` stays a user input.
 */
function suggestModulesPerString({ modulesRequired, module, inverter, minCellTempC = 0 }) {
  if (!inverter.maxDcV || !inverter.mpptMaxV) return null; // data gap in the source catalog row - never fabricated
  const coldVoc = module.voc * (1 + (module.vocTempCoeffPctPerC / 100) * (minCellTempC - 25));
  const byMaxDcV = Math.trunc(inverter.maxDcV / coldVoc);
  const byMpptMaxV = Math.trunc(inverter.mpptMaxV / module.vmp);
  return Math.max(0, Math.min(modulesRequired, byMaxDcV, byMpptMaxV));
}

/**
 * On-Grid Design!A10:L10 string design. `modulesPerString` (A10) is a manual Reservia input in
 * the source sheet (default used in the reference scenario: 14) - never auto-derived; callers
 * should default it to `suggestModulesPerString` when the user hasn't chosen one yet.
 */
function sizeStrings({ modulesRequired, modulesPerString, module, minCellTempC = 0 }) {
  if (!(modulesPerString > 0)) return null;
  const parallelStrings = ceil(modulesRequired / modulesPerString); // B10
  const finalModules = modulesPerString * parallelStrings; // D10
  const unassignedModules = modulesRequired - finalModules; // E10
  const coldStringVoc = round(modulesPerString * module.voc * (1 + (module.vocTempCoeffPctPerC / 100) * (minCellTempC - 25)), 4); // I10
  const stringVmpSTC = round(modulesPerString * module.vmp, 4); // J10
  return { modulesPerString, parallelStrings, finalModules, unassignedModules, coldStringVoc, stringVmpSTC };
}

/**
 * On-Grid Design!C14 - nearest-kWp-match grid-tie inverter selection, clamped to the catalog's
 * own min/max. Catalog must be pre-sorted ascending by ratedKw (as in the source sheet).
 */
function selectGridInverter({ selectedCapacityKwp, inverters }) {
  if (!inverters.length) throw new Error('Grid inverter catalog is empty');
  const first = inverters[0];
  const last = inverters[inverters.length - 1];
  if (selectedCapacityKwp <= first.ratedKw) return first;
  if (selectedCapacityKwp >= last.ratedKw) return last;
  for (let i = 0; i < inverters.length - 1; i++) {
    const lower = inverters[i];
    const upper = inverters[i + 1];
    if (selectedCapacityKwp >= lower.ratedKw && selectedCapacityKwp <= upper.ratedKw) {
      // ties go to the lower one, matching the sheet's ABS(..)<=ABS(..) comparison
      return Math.abs(selectedCapacityKwp - lower.ratedKw) <= Math.abs(selectedCapacityKwp - upper.ratedKw) ? lower : upper;
    }
  }
  return last;
}

/**
 * On-Grid Design!A26:G26 - DC cable sizing from module Isc (NOT temperature-adjusted - the
 * workbook only temp-adjusts Voc for the string check, not Isc for cable sizing) and quantity from
 * installed kWp x 8 m/kWp (D26 - already covers both positive and negative conductors, no doubling
 * needed per the sheet's own note at A36).
 */
function sizeDcCable({ module, finalModules, cables, designKwp = null, routeMPerKwp = 8, brand = null }) {
  const designCurrentA = round(module.isc * 1.25, 6); // B26
  let cableSizeMm2;
  if (designCurrentA <= 30) cableSizeMm2 = 4;
  else if (designCurrentA <= 40) cableSizeMm2 = 6;
  else if (designCurrentA <= 55) cableSizeMm2 = 10;
  else if (designCurrentA <= 75) cableSizeMm2 = 16;
  else if (designCurrentA <= 100) cableSizeMm2 = 25;
  else if (designCurrentA <= 125) cableSizeMm2 = 35;
  else if (designCurrentA <= 150) cableSizeMm2 = 50;
  else if (designCurrentA <= 190) cableSizeMm2 = 70;
  else throw new Error(`DC design current ${designCurrentA}A exceeds the sizing table (ERROR: SIZE in the source sheet)`);

  // QA finding (section 4/5) + Developer Brief 3.1: "DC cable = kWp x 8 m/kWp route allowance" on
  // the DESIGN kWp (80 kWp -> 640 m). The R74 sheet's D26 sized it on the post-string-rounding
  // module count instead (650 m for 171 modules), which the QA rejects. `routeMPerKwp` comes from
  // the Rates matrix (dcCableRouteMPerKwp). Callers that pass no designKwp keep the old basis.
  const lengthM = designKwp > 0 ? ceil(designKwp * routeMPerKwp) : ceil(finalModules * module.pmaxW * 0.008); // D26
  const candidates = cables.filter(c => c.sizeMm2 === cableSizeMm2);
  if (!candidates.length) throw new Error(`No DC cable of ${cableSizeMm2} mm2 in the Price Book`);
  // An explicitly chosen brand wins (e.g. the reference deal's "HIS 4 mm2"); otherwise the cheapest
  // cable of the required size (E26/F26 = MINIFS by size, the R74 rule).
  const branded = brand ? candidates.filter(c => String(c.brand).toLowerCase() === String(brand).toLowerCase()) : [];
  if (brand && !branded.length) throw new Error(`No ${brand} DC cable of ${cableSizeMm2} mm2 in the Price Book`);
  const pool = branded.length ? branded : candidates;
  const cheapest = pool.reduce((a, b) => (b.pricePerM < a.pricePerM ? b : a));
  const totalCost = round(lengthM * cheapest.pricePerM, 2); // G26
  return { designCurrentA, cableSizeMm2, lengthM, brand: cheapest.brand, pricePerM: cheapest.pricePerM, totalCost };
}

/** On-Grid Design!A40:E40 - mounting structure cost against the FINAL (post-string) capacity. */
function sizeMountingStructure({ finalModules, module, structureType, structureRates, capacityKwp: basisKwp = null }) {
  // Brief 3.1: "Mounting structure = kWp x EGP/kWp by type" on the design kWp when given; the R74
  // post-string capacity otherwise (C40).
  const capacityKwp = basisKwp > 0 ? basisKwp : round((finalModules * module.pmaxW) / 1000, 6);
  const ratePerKwp = structureRates[structureType];
  if (ratePerKwp === undefined) throw new Error(`No mounting-structure rate for type "${structureType}"`);
  const totalCost = round(capacityKwp * ratePerKwp, 2); // E40
  return { capacityKwp, ratePerKwp, totalCost };
}

/**
 * On-Grid Design!A44:K44 - AC cable sizing. The length/voltage-drop table lookup (E44) is ported
 * faithfully from the source sheet, permanently self-flagged there as "REFERENCE TABLE SELECTION -
 * VERIFY ENGINEERING" (never presented as a fully verified number) - `acLengthM` is a
 * commercial/site input (no formula derives it in the source sheet either).
 *
 * 2026 engineering review finding: that length-based table pick alone is NOT sufficient - it says
 * nothing about whether the selected cable can safely carry the current of the breaker that
 * protects it (IEC 60364-433, In <= Iz: a protective device's rated current must not exceed the
 * cable's own permissible current-carrying capacity). A 60 kW inverter's design current (110.45 A)
 * selects a 125 A breaker (selectAcBreaker, below) while the length table alone selects 3x35mm2 -
 * 94 A indicative ampacity (AC_CABLE_AMPACITY_A) x 0.8 derating = ~75 A, well under the 125 A the
 * breaker could let through under fault conditions. Passing `breakerRatingA` (the engine now
 * resolves the breaker BEFORE the cable - see runOnGridDesign) adds that missing coordination
 * check: step up through the SAME ampacity-ordered AC_CABLE_SIZES table - which is monotonically
 * increasing, so a larger size never violates the length/voltage-drop requirement already
 * satisfied - until the derated ampacity clears the breaker rating. If no size in the Price Book's
 * table can do so at all, this returns `protectionOk: false, cableSize: null` rather than ship an
 * inadequate cable - see revisionService.js#computeAndSave for where that blocks a proposal.
 */
// AC parallel runs (Deal Engine, Nov 2026). Recorded on every result so a stored sizing decision can
// be reproduced and re-verified (approvalService.js -> boqService.js#verifyAcCableSizing).
const AC_SIZING_VERSION = 'AC-PARALLEL-RUNS-2026-11-29';
const AC_MAX_PARALLEL_RUNS = 6;
const AC_NO_CONFIGURATION_MESSAGE =
  'Unable to find a suitable AC cable configuration. No available cable size satisfies the required breaker rating within the maximum of 6 parallel runs. Please review the breaker rating, cable Price Book ratings, or engineering configuration.';

/** "3x50" -> { cores: 3, sizeMm2: 50 }; "3x1.5" -> 1.5. */
function parseCableDesignation(designation) {
  const m = String(designation || '').match(/^\s*(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)\s*$/i);
  return m ? { cores: Number(m[1]), sizeMm2: Number(m[2]) } : { cores: null, sizeMm2: null };
}

/** The workbook's reference table (On_Grid.xlsx Material Price List) as AC cable candidates. */
function referenceAcCables(catalog) {
  const ampacity = catalog.AC_CABLE_AMPACITY_A || {};
  const prices = catalog.AC_CABLE_PRICE_PER_M || {};
  return (catalog.AC_CABLE_SIZES || []).map(designation => ({ designation, ...parseCableDesignation(designation), ampacityA: ampacity[designation] ?? null, pricePerM: prices[designation] ?? null, key: null, source: 'reference' }));
}

/**
 * The AC cables a design may use, smallest cross-section first: the Price Book's AC Cable items
 * that carry a size, a RATED CURRENT and a price (priceBookLookup.js#toAcCableShape) - only those,
 * when there is at least one; otherwise the workbook reference table above (indicative ampacity,
 * flagged "VERIFY ENGINEERING" as before). Several items of one size: the cheapest (then key)
 * represents it, so the choice is deterministic. An item without a rating is never a candidate - a
 * missing rating cannot pass the breaker check by default.
 */
function acCableCandidates(catalog) {
  const priced = (catalog.AC_CABLES || []).filter(c => c.sizeMm2 > 0 && c.ampacityA > 0 && c.pricePerM > 0 && !(c.cores != null && c.cores < 3));
  const list = priced.length ? priced.map(c => ({ ...c, source: 'priceBook' })) : referenceAcCables(catalog).filter(c => c.sizeMm2 > 0);
  const bySize = new Map();
  for (const c of [...list].sort((a, b) => a.sizeMm2 - b.sizeMm2 || (a.pricePerM ?? Infinity) - (b.pricePerM ?? Infinity) || String(a.key || '').localeCompare(String(b.key || '')))) {
    if (!bySize.has(c.sizeMm2)) bySize.set(c.sizeMm2, c);
  }
  return [...bySize.values()];
}

/**
 * Normalises the "AC Parallel Runs" engineering input: blank/absent -> null (automatic sizing); an
 * integer 1..6 -> manual. Anything else (0, 7, negative, decimal, non-numeric) is rejected - 0 is
 * NOT automatic. Returns { value } or { error }.
 */
function parseAcParallelRuns(raw) {
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) return { value: null };
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\s*-?\d+(\.\d+)?\s*$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(n) || n < 1 || n > AC_MAX_PARALLEL_RUNS) {
    return { error: `AC Parallel Runs must be a whole number from 1 to ${AC_MAX_PARALLEL_RUNS}, or blank for automatic sizing (got "${raw}").` };
  }
  return { value: n };
}

const fmtA = n => (Math.round(n * 100) / 100).toString();

/** The human-readable sizing decision, generated from the calculation itself (Design checks). */
function explainAcSizing(r) {
  const derate = `${Math.round(r.deratingFactor * 100)}% derating`;
  if (r.protectionOk === false) {
    const tried = (r.attempts || []).map(a => `${a.runs} run${a.runs > 1 ? 's' : ''}: largest ${a.largestDesignation} gives ${fmtA(a.largestEffectiveA)} A`).join('; ');
    return `${r.error || r.flag}${tried ? ` (${tried}, against a ${r.breakerRatingA} A breaker after ${derate} and the grouping factor.)` : ''}`;
  }
  const config = `${r.parallelRuns} parallel run${r.parallelRuns > 1 ? 's' : ''} of ${r.cableSize} mm2 AC cable`;
  const capacity = `${r.parallelRuns} x ${fmtA(r.ampacityA)} A x ${r.deratingFactor} x ${r.groupingFactor} = ${fmtA(r.effectiveCapacityA)} A`;
  if (!(r.breakerRatingA > 0)) return `Selected ${config} (no breaker rating to coordinate with).`;
  if (r.sizingMode === 'manual') {
    return `Selected ${config}. The number of runs (${r.parallelRuns}) was specified by the engineer; ${r.cableSize} mm2 is the smallest available size that satisfies the ${r.breakerRatingA} A breaker rating with ${r.parallelRuns} run${r.parallelRuns > 1 ? 's' : ''} after ${derate} and grouping factor ${r.groupingFactor} (${capacity}).`;
  }
  const failed = (r.attempts || []).filter(a => !a.passed);
  const why = failed.length
    ? ` ${failed.map(a => `${a.runs} run${a.runs > 1 ? 's' : ''}`).join(' and ')} ${failed.length > 1 ? 'were' : 'was'} insufficient to satisfy the breaker rating after applying the ${derate} and grouping factor (largest available: ${failed.map(a => `${fmtA(a.largestEffectiveA)} A`).join(', ')}).`
    : '';
  return `Selected ${config}.${why} ${r.parallelRuns} run${r.parallelRuns > 1 ? 's' : ''} of ${r.cableSize} mm2 satisf${r.parallelRuns > 1 ? 'y' : 'ies'} the ${r.breakerRatingA} A breaker rating: ${capacity}.`;
}

/**
 * Automatic / manual AC parallel-run sizing (Deal Engine, Nov 2026) - the breaker coordination step
 * of sizeAcCable, extended:
 *
 *   n x cable rated current x derating (0.8, the Rates matrix value - applied ONCE, here) x
 *   grouping factor(n) (Pricing Config) >= breaker rating
 *
 * Automatic: n = 1, 2, ... 6 - the FIRST n with a passing size wins (fewer runs before a smaller
 * cable), and within it the smallest passing size. Manual: exactly the engineer's n, never more.
 * Every candidate is at least the length/voltage-drop table's size (the existing E44 rule - kept as
 * a per-run floor, conservative for n > 1 since each run then carries 1/n of the current).
 * Without `groupingFactors` (direct callers, the R74 port's tests) only n = 1 is tried with a
 * factor of 1 - exactly the earlier step-up behaviour.
 */
function sizeAcCable({ inverterRatedKw, acVoltage = 400, powerFactor = 0.98, acLengthM, overridePricePerM, catalog, breakerRatingA = null, parallelRuns = null, groupingFactors = null }) {
  const inverterCurrentA = round((inverterRatedKw * 1000) / (SQRT3 * acVoltage * powerFactor), 6); // C44
  const designCurrentA = round(inverterCurrentA * 1.25, 6); // D44
  const sizingMode = parallelRuns != null ? 'manual' : 'auto';
  const deratingFactor = catalog.AC_CABLE_DERATING_FACTOR > 0 ? catalog.AC_CABLE_DERATING_FACTOR : 0.8;
  const base = { inverterCurrentA, designCurrentA, breakerRatingA, deratingFactor, sizingMode, requestedParallelRuns: parallelRuns, routeLengthM: acLengthM, sizingVersion: AC_SIZING_VERSION };
  const failure = (flag, extra = {}) => {
    const out = { ...base, cableSize: null, sizeMm2: null, cores: null, cableKey: null, cableSource: null, parallelRuns: null, groupingFactor: null, pricePerM: null, lengthM: null, totalCost: null, ampacityA: null, deratedAmpacityA: null, effectiveCapacityA: null, protectionOk: false, flag, error: flag, ...extra };
    return { ...out, explanation: explainAcSizing(out) };
  };

  // J44 = LOOKUP(I44, A58:A81) - approximate match on an ascending array: the largest table HP <=
  // the inverter's own kW value used directly as the lookup key (I44 = C14).
  const rows = catalog.AC_CABLE_MAX_LENGTH_BY_HP;
  let matchedRow = null;
  for (const row of rows) {
    if (row.hp <= inverterRatedKw) matchedRow = row;
    else break;
  }
  if (!matchedRow) return failure('ERROR: NO SUITABLE CABLE (below HP table range)');
  let sizeIndex = -1;
  for (let i = 0; i < matchedRow.lengths.length; i++) {
    if (matchedRow.lengths[i] != null && matchedRow.lengths[i] >= acLengthM) { sizeIndex = i; break; }
  }
  if (sizeIndex === -1) return failure('ERROR: NO SUITABLE CABLE');
  const lengthBasedSize = catalog.AC_CABLE_SIZES[sizeIndex];
  const floorMm2 = parseCableDesignation(lengthBasedSize).sizeMm2 || 0;

  const maxRuns = groupingFactors ? AC_MAX_PARALLEL_RUNS : 1;
  if (parallelRuns != null && !(Number.isInteger(parallelRuns) && parallelRuns >= 1 && parallelRuns <= maxRuns)) {
    return failure(`AC Parallel Runs must be a whole number from 1 to ${maxRuns}, or blank for automatic sizing.`);
  }
  const factorFor = n => (groupingFactors ? Number(groupingFactors[n] ?? groupingFactors[String(n)]) : n === 1 ? 1 : NaN);
  const candidates = acCableCandidates(catalog).filter(c => c.sizeMm2 >= floorMm2);
  if (!candidates.length) return failure(`ERROR: NO AC CABLE OF AT LEAST ${lengthBasedSize} (the length/voltage-drop requirement) IS AVAILABLE`);
  const cableSource = candidates[0].source;

  let chosen = null;
  const attempts = [];
  const runsToTry = parallelRuns != null ? [parallelRuns] : Array.from({ length: maxRuns }, (_, i) => i + 1);
  for (const n of runsToTry) {
    const gf = factorFor(n);
    // A missing or invalid factor never sizes anything (Pricing Config validates all six).
    if (!(Number.isFinite(gf) && gf > 0 && gf <= 1)) return failure(`ERROR: THE GROUPING FACTOR FOR ${n} PARALLEL RUN${n > 1 ? 'S' : ''} IS NOT CONFIGURED (Deal Engine -> Pricing Config)`);
    const effective = c => round(n * c.ampacityA * deratingFactor * gf, 2);
    const pass = breakerRatingA > 0 ? candidates.find(c => c.ampacityA > 0 && effective(c) >= breakerRatingA) : candidates[0];
    const largest = candidates[candidates.length - 1];
    attempts.push({ runs: n, groupingFactor: gf, passed: !!pass, designation: pass ? pass.designation : null, effectiveA: pass ? effective(pass) : null, largestDesignation: largest.designation, largestEffectiveA: effective(largest) });
    if (pass) { chosen = { cable: pass, runs: n, gf }; break; }
  }
  if (!chosen) {
    const flag = parallelRuns != null
      ? `Unable to find a suitable AC cable configuration for the ${parallelRuns} parallel run${parallelRuns > 1 ? 's' : ''} specified by the engineer. No available cable size satisfies the ${breakerRatingA} A breaker rating with ${parallelRuns} run${parallelRuns > 1 ? 's' : ''}. Increase AC Parallel Runs, leave it blank for automatic sizing, or review the breaker rating and the cable Price Book ratings.`
      : maxRuns > 1
        ? AC_NO_CONFIGURATION_MESSAGE
        : `ERROR: NO CABLE IN THE PRICE BOOK PROTECTS A ${breakerRatingA} A BREAKER AFTER ${Math.round(deratingFactor * 100)}% DERATING (largest available is ${candidates[candidates.length - 1].designation}) - use parallel runs or add a larger cable size to the Price Book`;
    return failure(flag, { attempts, cableSource, lengthBasedSize });
  }

  const { cable, runs, gf } = chosen;
  const cableSize = cable.designation; // E44 (or stepped up for protection)
  const ampacityA = cable.ampacityA ?? null;
  const deratedAmpacityA = ampacityA != null ? round(ampacityA * deratingFactor, 2) : null; // one run, after derating
  const effectiveCapacityA = ampacityA != null ? round(runs * ampacityA * deratingFactor * gf, 2) : null;
  const protectionOk = breakerRatingA > 0 ? effectiveCapacityA >= breakerRatingA : null;
  const pricePerM = overridePricePerM > 0 ? overridePricePerM : cable.pricePerM; // G44 (override wins, per the Developer Brief's own "price = override if above 0, otherwise Price Book" rule for this exact line)
  const lengthM = acLengthM * runs; // total cable metres of this circuit = route length x runs
  const totalCost = round(pricePerM * lengthM, 2); // H44 (x runs)
  const verify = cableSource === 'reference' ? ' - REFERENCE TABLE SELECTION - VERIFY ENGINEERING' : '';
  let flag;
  if (runs > 1) flag = `${runs} PARALLEL RUNS OF ${cableSize} FOR BREAKER PROTECTION (In <= Iz after ${Math.round(deratingFactor * 100)}% derating and grouping factor ${gf})${verify}`;
  else if (cableSize !== lengthBasedSize) flag = `CABLE SIZE INCREASED FROM ${lengthBasedSize} TO ${cableSize} FOR BREAKER PROTECTION (In <= Iz after ${Math.round(deratingFactor * 100)}% derating)`;
  else flag = cableSource === 'reference' ? 'REFERENCE TABLE SELECTION - VERIFY ENGINEERING' : 'LENGTH TABLE SELECTION - VERIFY ENGINEERING';
  const out = {
    ...base,
    cableSize, sizeMm2: cable.sizeMm2, cores: cable.cores ?? null, cableKey: cable.key || null, cableSource, lengthBasedSize, outerDiameterMm: cable.outerDiameterMm ?? null,
    parallelRuns: runs, groupingFactor: gf, attempts,
    lengthM, pricePerM, totalCost, ampacityA, deratedAmpacityA, effectiveCapacityA, protectionOk, flag, error: null,
  };
  return { ...out, explanation: explainAcSizing(out) };
}

/** BOQ wording that keeps route length and total metres apart: "3 x 3x185 mm2, 100 m each". */
function acCableDescription(acCable, routeLengthM) {
  const runs = acCable.parallelRuns || 1;
  const circuits = acCable.circuits > 1 ? ` per inverter circuit, ${acCable.circuits} circuits` : '';
  return `${runs} x ${acCable.cableSize} mm2, ${routeLengthM} m each${circuits}`;
}

/** The proposal's AC feeder specification: "AC feeder: 3 x 185 mm2" (the cross-section per run). */
function acFeederSpec(acCable) {
  if (!acCable || !acCable.cableSize) return null;
  const size = acCable.sizeMm2 != null ? acCable.sizeMm2 : parseCableDesignation(acCable.cableSize).sizeMm2;
  return `${acCable.parallelRuns || 1} x ${size} mm2`;
}

/**
 * Cable lugs for the AC feeder: one lug set per run at EACH end of every inverter circuit, priced
 * from the Price Book's "Cable Lug" item for the selected cross-section (cheapest, then key). No
 * matching item: the quantity is still shown, unpriced and flagged - never a guessed price.
 */
function sizeAcCableLugs({ acCable, circuits, lugs = [] }) {
  if (!acCable || !acCable.cableSize || !(acCable.parallelRuns > 0)) return null;
  const qty = acCable.parallelRuns * 2 * circuits;
  const match = [...(lugs || [])]
    .filter(l => l.sizeMm2 === acCable.sizeMm2 && l.price > 0)
    .sort((a, b) => a.price - b.price || String(a.key || '').localeCompare(String(b.key || '')))[0] || null;
  return {
    qty,
    sizeMm2: acCable.sizeMm2,
    lug: match,
    unitPrice: match ? match.price : null,
    totalCost: match ? round(qty * match.price, 2) : null,
    flag: match ? null : `PRICE MISSING - no Cable Lug for ${acCable.sizeMm2} mm2 in the Price Book (add it on Deal Engine -> Materials, then recalculate)`,
  };
}

/**
 * The tray must hold every AC cable that shares it. Neither the Price Book nor the workbook gives a
 * tray width or a fill/spacing rule (the tray is priced by roll length only), so this never invents
 * one: it reports how many AC cables the tray carries and - when the selected Price Book cable has
 * an outer diameter - their side-by-side width, and flags the width for engineering review.
 */
function trayWidthCheck({ acCable, circuits }) {
  if (!acCable || !acCable.cableSize) return null;
  const cables = (acCable.parallelRuns || 1) * circuits;
  const diameterMm = acCable.outerDiameterMm > 0 ? acCable.outerDiameterMm : null;
  return {
    acCables: cables,
    outerDiameterMm: diameterMm,
    sideBySideWidthMm: diameterMm ? round(cables * diameterMm, 1) : null,
    verified: false,
    flag: `TRAY WIDTH NOT VERIFIED - the tray carries ${cables} AC cable${cables > 1 ? 's' : ''} (${acCable.cableSize})${diameterMm ? `, ${round(cables * diameterMm, 1)} mm side by side before spacing` : ', cable diameter not in the Price Book'}; no tray widths are in the Price Book. Engineering must confirm the tray width.`,
  };
}

/**
 * On-Grid Design!A48:G48 - required tray length then a greedy roll-combination: as many 50 m
 * rolls as fit, with the remainder covered by exactly one smaller roll.
 */
function sizeCableTray({ dcCableLengthM, acCableLengthM, rolls }) {
  const requiredLengthM = ceil(dcCableLengthM / 2 + 10 + acCableLengthM + 5); // D48
  if (!(requiredLengthM > 0)) return { requiredLengthM: 0, rolls: [], totalCost: 0 };
  const sorted = [...rolls].sort((a, b) => a.lengthM - b.lengthM);
  const biggest = sorted[sorted.length - 1];
  const fullBigRolls = Math.max(0, ceil(requiredLengthM / biggest.lengthM) - 1); // P101
  const remainder = requiredLengthM - fullBigRolls * biggest.lengthM;
  const selected = [];
  if (fullBigRolls > 0) selected.push({ lengthM: biggest.lengthM, qty: fullBigRolls });
  const fit = sorted.find(r => remainder <= r.lengthM) || biggest;
  const existing = selected.find(s => s.lengthM === fit.lengthM);
  if (existing) existing.qty += 1;
  else selected.push({ lengthM: fit.lengthM, qty: 1 });
  const totalRolls = selected.reduce((s, r) => s + r.qty, 0); // E48
  const totalCost = selected.reduce((s, r) => s + r.qty * sorted.find(x => x.lengthM === r.lengthM).pricePerRoll, 0); // F48
  const description = selected.map(r => `${r.qty} x ${r.lengthM} m roll`).join(' + '); // G48
  return { requiredLengthM, rolls: selected, totalRolls, totalCost: round(totalCost, 2), description };
}

/** On-Grid Design!A60:E60 - AC breaker selection by design current, same current formula as the AC cable. */
function selectAcBreaker({ inverterRatedKw, acVoltage = 400, powerFactor = 0.98, inverterQty, breakers }) {
  const designCurrentA = round(((inverterRatedKw * 1000) / (SQRT3 * acVoltage * powerFactor)) * 1.25, 6); // A60
  const sorted = [...breakers].sort((a, b) => a.ratingA - b.ratingA);
  const selected = sorted.find(b => b.ratingA >= designCurrentA);
  if (!selected) throw new Error(`No breaker rated >= ${designCurrentA} A in the Price Book`);
  const totalCost = round(selected.price * inverterQty, 2); // E60
  return { designCurrentA, ratingA: selected.ratingA, type: selected.type, unitPrice: selected.price, totalCost };
}

/**
 * MC4 connectors. Rule 'strings' = On-Grid Design!A66:D66, strings*2+4 pieces (R74 master - the
 * default); rule 'modulePairs' = ceil(modules / 2) pairs (Rev03 workbook). Deal Engine C1: the MD
 * chooses on the Pricing Configuration; the unit price comes from there too.
 */
function sizeMc4({ totalStrings, pricePerPiece, rule = 'strings', modules = 0 }) {
  if (rule === 'modulePairs') {
    const quantity = Math.ceil(modules / 2);
    return { quantity, unit: 'pair', rule, unitPrice: pricePerPiece, totalCost: round(quantity * pricePerPiece, 2) };
  }
  const quantity = totalStrings * 2 + 4; // B66
  const totalCost = round(quantity * pricePerPiece, 2); // D66
  return { quantity, unit: 'pcs', rule: 'strings', unitPrice: pricePerPiece, totalCost };
}

/**
 * Deal Engine C3 - inverter loading. Picks the SMALLEST Price Book inverter whose DC/AC ratio
 * (DC kWp / inverter kW) is inside [min, max] (default 1.10 to 1.30). When no inverter in the Price
 * Book lands inside the band, the one closest to it is used, preferring units inside the flag limits
 * (default 1.00 to 1.35) - and the check says so. Never silently returns an out-of-limit unit when a
 * better one exists.
 */
function scoreInvertersByLoading({ dcKwp, inverters, ratio }) {
  return inverters.map(inv => {
    const r = dcKwp / inv.ratedKw;
    const dist = r < ratio.min ? ratio.min - r : r > ratio.max ? r - ratio.max : 0;
    return { inv, r, dist, withinFlags: r >= ratio.flagBelow && r <= ratio.flagAbove };
  });
}

/**
 * Whether ANY Price Book inverter lands inside the target band for this DC capacity - used to
 * tell a genuine engineering ratio violation apart from "the Price Book simply has no inverter in
 * this capacity range" (see dcAcCheck's `reason` field below; 2026 review finding: these two were
 * being shown as the identical "outside-target" status, and the frontend hardcoded the "no Price
 * Book inverter fits it" message for every one of them, which is wrong when an operator FORCED a
 * specific inverter that happens to land outside the band on purpose).
 */
function hasInverterInLoadingBand({ dcKwp, inverters, ratio }) {
  return scoreInvertersByLoading({ dcKwp, inverters, ratio }).some(s => s.dist === 0);
}

/**
 * Deal Engine C3 - inverter loading. Picks the SMALLEST Price Book inverter whose DC/AC ratio
 * (DC kWp / inverter kW) is inside [min, max] (default 1.10 to 1.30). When no inverter in the Price
 * Book lands inside the band, the one closest to it is used, preferring units inside the flag limits
 * (default 1.00 to 1.35) - and the check says so. Never silently returns an out-of-limit unit when a
 * better one exists.
 */
function selectInverterByLoading({ dcKwp, inverters, ratio }) {
  if (!inverters.length) throw new Error('Grid inverter catalog is empty');
  const scored = scoreInvertersByLoading({ dcKwp, inverters, ratio });
  const inRange = scored.filter(s => s.dist === 0).sort((a, b) => a.inv.ratedKw - b.inv.ratedKw);
  if (inRange.length) return inRange[0].inv;
  const pool = scored.some(s => s.withinFlags) ? scored.filter(s => s.withinFlags) : scored;
  pool.sort((a, b) => a.dist - b.dist || a.inv.ratedKw - b.inv.ratedKw);
  return pool[0].inv;
}

/**
 * Deal Engine Rev 01 Test issue 1 / Pending Fixes (19 Nov 2026) item 10: "size the inverter count
 * from the design kWp and a DC/AC limit." The engine used to always pick exactly one inverter
 * (On-Grid Design!D14's "manual input, default 1") and select the single best-fit MODEL for it -
 * correct up to the Price Book's largest unit, then increasingly (and unsafely) oversized above
 * it: 293 kWp against one 150 kW inverter is a 1.96 ratio, well outside any sane 1.10-1.30 band.
 *
 * Hard safety rule, never relaxed: for ANY candidate model, qty is the SMALLEST integer that keeps
 * dcKwp / (ratedKw x qty) <= ratio.max - the array is NEVER sized to exceed the configured DC/AC
 * ceiling, no matter how many units that takes. This is a safety/warranty limit, not a cost
 * optimization - the function will not trade it away for a cheaper or simpler answer.
 *
 * Tie-break among models that land in-band at their safety-capped qty (an explicit heuristic, not
 * a client-specified rule - flag for engineering sign-off like the rest of this file's ASSUMPTION
 * markers): prefer the FEWEST total units (fewer AC circuits/breakers to install), then the
 * LARGER-rated single unit on a tie (mirrors selectGridInverter's existing "fewer, bigger units"
 * convention). When no model reaches the band even at its safety-capped qty (a genuine Price Book
 * coverage gap, not a ratio violation), falls back to the closest candidate - same two-case
 * distinction hasInverterInLoadingBand/dcAcCheck already draw for the single-unit path.
 */
function selectInverterSetByLoading({ dcKwp, inverters, ratio }) {
  if (!inverters.length) throw new Error('Grid inverter catalog is empty');
  const scored = inverters.map(inv => {
    const qty = Math.max(1, ceil(dcKwp / (inv.ratedKw * ratio.max)));
    const r = round(dcKwp / (inv.ratedKw * qty), 6);
    const dist = r < ratio.min ? ratio.min - r : r > ratio.max ? r - ratio.max : 0;
    return { inv, qty, r, dist, withinFlags: r >= ratio.flagBelow && r <= ratio.flagAbove };
  });
  const inRange = scored.filter(s => s.dist === 0).sort((a, b) => a.qty - b.qty || b.inv.ratedKw - a.inv.ratedKw);
  if (inRange.length) return inRange[0];
  const pool = scored.some(s => s.withinFlags) ? scored.filter(s => s.withinFlags) : scored;
  pool.sort((a, b) => a.dist - b.dist || a.qty - b.qty || b.inv.ratedKw - a.inv.ratedKw);
  return pool[0];
}

/** Whether ANY (model, safety-capped qty) combination lands inside the target band - the multi-unit analogue of hasInverterInLoadingBand. */
function hasInverterSetInLoadingBand({ dcKwp, inverters, ratio }) {
  return inverters.some(inv => {
    const qty = Math.max(1, ceil(dcKwp / (inv.ratedKw * ratio.max)));
    const r = dcKwp / (inv.ratedKw * qty);
    return r >= ratio.min && r <= ratio.max;
  });
}

/**
 * C3 Design-tab check for a DC/AC ratio: in the target band, outside it, or flagged below/above.
 * `reason` (2026 review fix) tells the frontend WHY a non-"in-range" status happened, so it never
 * has to guess from `status` alone:
 *   - 'forced'              the estimator forced a specific inverter (see `forced`) - whatever the
 *                           ratio says, this was a deliberate choice, not a Price Book gap.
 *   - 'no-candidate-in-band' auto-selection ran and genuinely found no inverter in [min, max] for
 *                           this DC capacity - a real Price Book coverage gap.
 *   - null                  status is 'in-range', or a candidate WAS in-band (so "outside-target"/
 *                           "below"/"above" here reflects a real ratio reading, not a missing size).
 */
function dcAcCheck(value, ratio, forced = false, hasInBandCandidate = null) {
  let status = 'in-range';
  if (value < ratio.flagBelow) status = 'below';
  else if (value > ratio.flagAbove) status = 'above';
  else if (value < ratio.min || value > ratio.max) status = 'outside-target';
  const reason = status === 'in-range' ? null : forced ? 'forced' : hasInBandCandidate === false ? 'no-candidate-in-band' : null;
  return { ratio: value, target: { min: ratio.min, max: ratio.max }, flagLimits: { below: ratio.flagBelow, above: ratio.flagAbove }, status, flagged: status === 'below' || status === 'above', forced, reason };
}

/**
 * On-Grid Design!A70:D70 - AC distribution board, selected against the PRE-string "selected"
 * capacity (selectedCapacityKwp from sizePvModules), not the post-string final capacity.
 */
function selectAcDistributionBoard({ selectedCapacityKwp, boards }) {
  const sorted = [...boards].sort((a, b) => a.maxPvKwp - b.maxPvKwp);
  const selected = sorted.find(b => b.maxPvKwp >= selectedCapacityKwp);
  // Client retest 18 Dec 2026: no board covers the capacity (the largest is for 100 kWp; ONG-000005 is
  // 293 kWp). Never a guessed board or price, and never an internal placeholder as the description (it
  // was "PRICE / SIZE NOT AVAILABLE" and reached the customer proposal): a plain description, no
  // price, and a flag telling the engineer to enter the board on the BOQ tab. The proposal is blocked
  // until it is priced (proposalService.js#unpricedProposalLines).
  if (!selected) {
    const largest = sorted.length ? sorted[sorted.length - 1].maxPvKwp : null;
    return {
      dimensionsCm: null, unitPrice: null, totalCost: null, missing: true,
      flag: `No AC distribution board in the Price Book covers ${round(selectedCapacityKwp, 2)} kWp${largest != null ? ` (the largest is for ${largest} kWp)` : ''} - enter the board and its price on the BOQ tab.`,
    };
  }
  return { dimensionsCm: selected.dimensionsCm, unitPrice: selected.price, totalCost: selected.price, quantity: 1 };
}

/**
 * BOQ On-Grid Design!F21 - installation rate size band. Faithfully reproduces the source
 * formula's own quirk: it never returns band 2 (anything <=30 kWp maps straight to band 1).
 * Only safe because every Egypt region's band-1 and band-2 installation rate are identical in the
 * live table (see onGridCatalog.js's header comment) - documented, not silently "corrected" to a
 * 5-way split.
 */
function installationBand(kWp) {
  if (kWp <= 30) return 1;
  if (kWp <= 50) return 3;
  if (kWp <= 100) return 4;
  return 5;
}

/** BOQ On-Grid Design!E22 formula - the correct 5-way size band, used for transport only. */
function transportBand(kWp) {
  if (kWp <= 15) return 1;
  if (kWp <= 30) return 2;
  if (kWp <= 50) return 3;
  if (kWp <= 100) return 4;
  return 5;
}

/**
 * Developer Brief 3.2 site costs: Greater Cairo has no travel, hotel or per diem; elsewhere
 * fares = crew x fare; room-nights = ceil(crew / 2) x days; hotels = room-nights x rate; per diem =
 * crew x days x EGP 250. Personnel allowance = crew x days x EGP 300 per person-day (ASSUMPTION
 * rates per brief section 9, overridable per project). Returns zeros when no crew/days are entered,
 * so a project without site-cost inputs prices exactly as before.
 */
function computeSiteCosts({ region, crew = 0, days = 0, fareEgp = 1200, hotelEgpPerRoomNight = 1800, perDiemEgp = 250, allowanceEgpPerPersonDay = 300, greaterCairo = 'Cairo - 10th of Ramadan', local = null }) {
  const c = Number(crew) || 0;
  const d = Number(days) || 0;
  if (!(c > 0 && d > 0)) return { crew: c, days: d, fares: 0, roomNights: 0, hotels: 0, perDiem: 0, travel: 0, personnel: 0 };
  // Region Management (18 Dec 2026): `local` (Cairo and Giza - Cairo rates, no travel) comes from the
  // region table; without it, the original rule (Greater Cairo only).
  const gc = local === null || local === undefined ? region === greaterCairo : !!local;
  const fares = gc ? 0 : c * fareEgp;
  const roomNights = gc ? 0 : Math.ceil(c / 2) * d;
  const hotels = roomNights * hotelEgpPerRoomNight;
  const perDiem = gc ? 0 : c * d * perDiemEgp;
  const personnel = c * d * allowanceEgpPerPersonDay;
  return { crew: c, days: d, fares, roomNights, hotels, perDiem, travel: fares + hotels + perDiem, personnel, rates: { fareEgp, hotelEgpPerRoomNight, perDiemEgp, allowanceEgpPerPersonDay } };
}

/**
 * Runs the full On-Grid Design chain for one set of inputs and returns both the raw design
 * results and the BOQ On-Grid Design line items + total, in the sheet's own row order.
 *
 * Commercial quantity basis (QA findings section 4 + Developer Brief 3.1/3.2): the BOQ bills
 * ceil(design kWp x 1000 / module W) modules (169 for the 80 kWp / 475 W reference), and every
 * per-kWp line (structure, DC-cable route, earthing, accessories, installation and its size band)
 * is measured on the DESIGN kWp. The string layout (modules per string x strings, 171 for the
 * reference) is an engineering CHECK only - reported in `design.layoutCheck` and on the PV line's
 * notes, never billed.
 */
function runOnGridDesign(input, catalog) {
  const {
    kWp, module, inverterCandidates, structureType, modulesPerStringOverride,
    acLengthM, acPricePerMOverride, country, region, minCellTempC = 0,
    dcCableBrand = null, siteCosts: siteCostInput = null,
    // Deal Engine settings (dealEngineSettings.js) - absent for the legacy R74 behaviour.
    engineSettings = null, inverterModel = null, inverterKey = null,
    // Pending Fixes item 10 / Rev 01 Test issue 1: an explicit manual quantity, same convention as
    // modulesPerStringOverride - the engine still auto-sizes qty (safely) whenever this is absent.
    inverterQtyOverride = null,
  } = input;

  const pv = sizePvModules({ kWp, module });
  // C3: with engine settings, the inverter (and now its quantity) is chosen by loading ratio, or
  // forced by the estimator to a specific model; without engine settings (older callers, the R74
  // port's own tests) the workbook's single-unit nearest-kWp rule applies unchanged.
  // A Price Book key, when given, names the exact item (two items can share a model text); otherwise
  // the model, as before.
  const forcedKey = typeof inverterKey === 'string' && inverterKey.trim() ? inverterKey : null;
  const forcedInverter = forcedKey ? inverterCandidates.find(i => i.key === forcedKey) : inverterModel ? inverterCandidates.find(i => i.model === inverterModel) : null;
  if ((forcedKey || inverterModel) && !forcedInverter) throw new Error(`Inverter "${inverterModel || forcedKey}" is not in the Price Book`);

  let inverter;
  let inverterQty;
  if (engineSettings) {
    const ratio = engineSettings.dcAcRatio;
    if (forcedInverter) {
      // Forcing a MODEL is a deliberate, complete override (existing, tested semantics - "forced"
      // means exactly this unit, not "this unit, but let the engine also decide how many") -
      // quantity stays 1 unless the estimator ALSO gives an explicit quantity. Auto-sizing qty is
      // for the auto-SELECTION path below, which is already deciding on the estimator's behalf.
      inverter = forcedInverter;
      inverterQty = inverterQtyOverride > 0 ? Math.round(inverterQtyOverride) : 1;
    } else {
      const picked = selectInverterSetByLoading({ dcKwp: pv.selectedCapacityKwp, inverters: inverterCandidates, ratio });
      inverter = picked.inv;
      inverterQty = inverterQtyOverride > 0 ? Math.round(inverterQtyOverride) : picked.qty;
    }
  } else {
    // Legacy path (no engine settings configured) - unchanged single-unit behaviour.
    inverter = forcedInverter || selectGridInverter({ selectedCapacityKwp: pv.selectedCapacityKwp, inverters: inverterCandidates });
    inverterQty = 1; // On-Grid Design!D14 - manual input, default 1 in the reference scenario
  }

  const modulesPerString = modulesPerStringOverride || suggestModulesPerString({
    modulesRequired: pv.modulesRequired, module, inverter, minCellTempC,
  }) || pv.modulesRequired;
  const strings = sizeStrings({ modulesRequired: pv.modulesRequired, modulesPerString, module, minCellTempC });
  const dcAcRatio = round(pv.selectedCapacityKwp / (inverter.ratedKw * inverterQty), 6); // G14
  // Whether the Price Book actually HAS a (model, safety-capped qty) candidate in the target band -
  // lets dcAcCheck tell a real Price Book coverage gap apart from a genuine ratio violation.
  const inBandCandidateExists = engineSettings && !forcedInverter
    ? hasInverterSetInLoadingBand({ dcKwp: pv.selectedCapacityKwp, inverters: inverterCandidates, ratio: engineSettings.dcAcRatio })
    : null;
  const dcAc = engineSettings ? dcAcCheck(dcAcRatio, engineSettings.dcAcRatio, !!forcedInverter, inBandCandidateExists) : null;

  const designKwp = kWp;
  const dcRoute = catalog.DC_CABLE_ROUTE_M_PER_KWP > 0 ? catalog.DC_CABLE_ROUTE_M_PER_KWP : 8;
  const dcCable = sizeDcCable({ module, finalModules: strings.finalModules, cables: catalog.DC_CABLES, designKwp, routeMPerKwp: dcRoute, brand: dcCableBrand });
  const structure = sizeMountingStructure({ finalModules: strings.finalModules, module, structureType, structureRates: catalog.MOUNTING_STRUCTURE_RATES, capacityKwp: designKwp });
  // Breaker before cable: the AC cable must be protected by the breaker that will actually be
  // installed (sizeAcCable's cable-breaker coordination check needs its rating), not just sized
  // against the raw design current in isolation.
  const breaker = selectAcBreaker({ inverterRatedKw: inverter.ratedKw, inverterQty, breakers: catalog.AC_BREAKERS });
  // Each inverter gets its OWN breaker-protected AC circuit back to the distribution board - with
  // more than one inverter (the multi-inverter fix above), that is `inverterQty` independent runs
  // of the same site-measured length, not one. Conservative by design: never silently underbills
  // the cable/tray a real multi-inverter installation needs (ASSUMPTION - no shared-trunking
  // discount is modelled; flag for engineering review like this file's other ASSUMPTION markers).
  // AC Parallel Runs (blank = automatic): per inverter circuit, with the Pricing Config grouping
  // factors. Without them (the R74 port's own callers) only one run is ever tried, as before.
  const acParallel = !!(engineSettings && engineSettings.acCable && engineSettings.acCable.groupingFactors);
  const acCableUnit = sizeAcCable({
    inverterRatedKw: inverter.ratedKw, acLengthM, overridePricePerM: acPricePerMOverride, catalog, breakerRatingA: breaker.ratingA,
    parallelRuns: acParallel ? input.acParallelRuns ?? null : null,
    groupingFactors: acParallel ? engineSettings.acCable.groupingFactors : null,
  });
  // Total cable metres = route length x runs (sizeAcCable) x inverter circuits. Multiplied ONCE each.
  const totalAcLengthM = acCableUnit.lengthM != null ? acCableUnit.lengthM * inverterQty : null;
  const acCable = { ...acCableUnit, circuits: inverterQty, lengthM: totalAcLengthM, totalCost: acCableUnit.totalCost != null ? round(acCableUnit.totalCost * inverterQty, 2) : null };
  // The tray follows the ROUTE (parallel runs lie in the same tray), never route x runs.
  const acRouteLengthM = acLengthM != null ? acLengthM * inverterQty : null;
  const tray = sizeCableTray({ dcCableLengthM: dcCable.lengthM, acCableLengthM: acRouteLengthM ?? acLengthM, rolls: catalog.CABLE_TRAY_ROLLS });
  const acLugs = acParallel ? sizeAcCableLugs({ acCable, circuits: inverterQty, lugs: catalog.CABLE_LUGS }) : null;
  if (acParallel) tray.widthCheck = trayWidthCheck({ acCable, circuits: inverterQty });
  const mc4 = sizeMc4({
    totalStrings: strings.parallelStrings,
    modules: pv.modulesRequired,
    rule: engineSettings?.mc4?.rule || 'strings',
    pricePerPiece: engineSettings?.mc4?.unitPriceEgp ?? catalog.MC4_CONNECTOR_PRICE_PER_PIECE,
  });
  const adb = selectAcDistributionBoard({ selectedCapacityKwp: pv.selectedCapacityKwp, boards: catalog.AC_DISTRIBUTION_BOARDS });

  const isEgypt = country === 'Egypt';
  // Standing per-kWp rates from the Rates matrix (Finance/admin-editable), defaulting to the R74
  // workbook's own values when a Rates config predates these fields.
  const earthingRate = catalog.EARTHING_RATE_EGP_PER_KWP > 0 ? catalog.EARTHING_RATE_EGP_PER_KWP : 100;
  // C2: the Pricing Configuration value wins when the MD sets one; else the Rates matrix value.
  const accessoriesRate = engineSettings?.accessoriesRateEgpPerKwp > 0 ? engineSettings.accessoriesRateEgpPerKwp : catalog.ACCESSORIES_RATE_EGP_PER_KWP > 0 ? catalog.ACCESSORIES_RATE_EGP_PER_KWP : 85;
  const earthing = { qty: designKwp, rate: earthingRate, total: round(designKwp * earthingRate, 2) }; // BOQ!E18/F18/G18
  const accessories = { qty: designKwp, rate: accessoriesRate, total: round(designKwp * accessoriesRate, 2) }; // BOQ!E19/F19/G19
  const installRate = isEgypt ? catalog.INSTALL_RATES_BY_REGION[region]?.[installationBand(designKwp) - 1] : null;
  if (isEgypt && installRate === undefined) throw new Error(`Region "${region}" is not in the installation Rates matrix`);
  const installation = { qty: designKwp, rate: installRate ?? null, total: installRate != null ? round(designKwp * installRate, 2) : null };
  const transportRate = isEgypt ? catalog.TRANSPORT_RATES_BY_REGION[region]?.[transportBand(designKwp) - 1] : null;
  if (isEgypt && transportRate === undefined) throw new Error(`Region "${region}" is not in the transport Rates matrix`);
  const transportation = { qty: isEgypt ? 1 : null, rate: isEgypt ? transportRate : null, total: isEgypt ? round(transportRate, 2) : null };
  const site = computeSiteCosts({ region, ...(siteCostInput || {}) });

  // String layout = engineering check only (QA: "keep 169 as BOQ qty and show the layout count as a check").
  const layoutCheck = {
    boqModules: pv.modulesRequired,
    layoutModules: strings.finalModules,
    modulesPerString: strings.modulesPerString,
    strings: strings.parallelStrings,
    difference: strings.finalModules - pv.modulesRequired,
    layoutCapacityKwp: round((strings.finalModules * module.pmaxW) / 1000, 6),
  };
  const layoutNote = layoutCheck.difference
    ? `Layout check: ${strings.parallelStrings} strings x ${strings.modulesPerString} = ${strings.finalModules} modules (${layoutCheck.difference > 0 ? '+' : ''}${layoutCheck.difference} vs BOQ). BOQ quantity stays ceil(design kWp / module W).`
    : '';

  const lines = [
    // QA finding section 4: the BOQ bills ceil(design kWp x 1000 / module W) modules - 169 for the
    // 80 kWp reference - not the string-rounded layout count (171). The layout is in the notes.
    { no: 1, component: 'PV Modules', description: module.model, unit: 'pcs', qty: pv.modulesRequired, unitPrice: pv.unitPrice, total: round(pv.modulesRequired * pv.unitPrice, 2), notes: layoutNote },
    { no: 2, component: 'Solar Inverters', description: inverter.model, unit: 'pcs', qty: inverterQty, unitPrice: inverter.price, total: round(inverterQty * inverter.price, 2) },
    { no: 3, component: 'DC Solar Cable', description: `${dcCable.brand} ${dcCable.cableSizeMm2} mm2`, unit: 'm', qty: dcCable.lengthM, unitPrice: dcCable.pricePerM, total: dcCable.totalCost },
    { no: 4, component: 'Mounting Structure', description: `${structureType}`, unit: 'kWp', qty: structure.capacityKwp, unitPrice: structure.ratePerKwp, total: structure.totalCost },
    // With parallel-run sizing: "n x 3x185 mm2, 100 m each" (route length vs the total metres in qty);
    // `matchText` keeps the bare cable designation the ERP product match has always used.
    acParallel && acCable.cableSize
      ? { no: 5, component: 'AC Cable', description: acCableDescription(acCable, acLengthM), matchText: acCable.cableSize, unit: 'm', qty: acCable.lengthM ?? null, unitPrice: acCable.pricePerM, total: acCable.totalCost, flag: acCable.flag, notes: acCable.explanation }
      : { no: 5, component: 'AC Cable', description: acCable.cableSize, unit: 'm', qty: acCable.lengthM ?? null, unitPrice: acCable.pricePerM, total: acCable.totalCost, flag: acCable.flag },
    ...(acLugs
      ? [{ no: '5.1', component: 'AC Cable Lugs', description: `Cable lug set for ${acCable.cableSize} mm2 - ${acCable.parallelRuns} run${acCable.parallelRuns > 1 ? 's' : ''} x 2 ends${inverterQty > 1 ? ` x ${inverterQty} inverter circuits` : ''}`, unit: 'set', qty: acLugs.qty, unitPrice: acLugs.unitPrice, total: acLugs.totalCost, flag: acLugs.flag }]
      : []),
    { no: 6, component: 'Cable Tray', description: tray.description, unit: 'roll', qty: tray.totalRolls, unitPrice: tray.totalRolls ? round(tray.totalCost / tray.totalRolls, 2) : null, total: tray.totalCost, ...(tray.widthCheck && acCable.parallelRuns > 1 ? { flag: tray.widthCheck.flag } : {}) },
    { no: 7, component: 'AC Circuit Breaker', description: `${breaker.ratingA} A ${breaker.type}`, unit: 'pcs', qty: inverterQty, unitPrice: breaker.unitPrice, total: breaker.totalCost },
    // DC Circuit Breaker (1 Dec 2026): directly below the AC breaker. There is no approved DC breaker
    // sizing rule and no DC breaker in the Price Book yet, so nothing is sized or priced here: the line
    // is a placeholder the engineer completes on the BOQ tab (quantity and unit price, as an override -
    // the same mechanism as every other line); category addition, discount, exports and proposals then
    // treat it like any other line. Until it is completed it has no price (shown as such, never taken as
    // 0 - a deal cannot be Won with an unpriced line); quantity 0 and price 0 = not needed.
    { no: '7.1', component: DC_BREAKER_COMPONENT, description: 'DC circuit breaker', matchText: 'DC circuit breaker', unit: 'pcs', qty: null, unitPrice: null, total: null, flag: DC_BREAKER_FLAG },
    { no: 8, component: 'MC4 Connectors', description: mc4.rule === 'modulePairs' ? 'MC4 PV Connector pairs - ceil(modules / 2)' : 'MC4 PV Connector', unit: mc4.unit, qty: mc4.quantity, unitPrice: mc4.unitPrice, total: mc4.totalCost },
    { no: 9, component: 'AC Distribution Board', description: adb.missing ? 'AC distribution board' : adb.dimensionsCm, unit: 'pcs', qty: adb.quantity ?? null, unitPrice: adb.unitPrice, total: adb.totalCost, ...(adb.flag ? { flag: adb.flag } : {}) },
    { no: 11, component: 'Earthing', description: `Earthing works - ${earthingRate} EGP per design kWp`, unit: 'kWp', qty: earthing.qty, unitPrice: earthing.rate, total: earthing.total },
    { no: 12, component: 'Accessories', description: `PV system accessories - ${accessoriesRate} EGP per design kWp`, unit: 'kWp', qty: accessories.qty, unitPrice: accessories.rate, total: accessories.total },
    { no: 13, component: 'Installation', description: 'Installation labor - automatic rate by location and capacity', unit: 'kWp', qty: installation.qty, unitPrice: installation.rate, total: installation.total },
    { no: 14, component: 'Transportation', description: isEgypt ? region : 'Transportation - quote required outside Egypt', unit: 'lot', qty: transportation.qty, unitPrice: transportation.rate, total: transportation.total },
  ];
  if (site.travel > 0) {
    lines.push({ no: 15, component: 'Travel & Accommodation', description: `Fares ${site.fares} + hotels ${site.roomNights} room-nights + per diem (crew ${site.crew}, ${site.days} days)`, unit: 'lot', qty: 1, unitPrice: round(site.travel, 2), total: round(site.travel, 2), costGroup: 'Site' });
  }
  if (site.personnel > 0) {
    lines.push({ no: 16, component: 'Site Personnel Allowance', description: `${site.crew} crew x ${site.days} days x ${site.rates.allowanceEgpPerPersonDay} EGP`, unit: 'person-day', qty: site.crew * site.days, unitPrice: site.rates.allowanceEgpPerPersonDay, total: round(site.personnel, 2), costGroup: 'Site' });
  }
  const total = round(lines.reduce((s, l) => s + (l.total || 0), 0), 2); // BOQ!G23
  const perKwp = designKwp ? round(total / designKwp, 10) : null; // BOQ!G24

  return {
    design: { pv, module: { brand: module.brand || null, model: module.model, pmaxW: module.pmaxW }, modulesPerString, strings, layoutCheck, inverter, inverterQty, dcAcRatio, dcAc, dcCable, structure, acCable, ...(acLugs ? { acLugs } : {}), tray, breaker, mc4, adb, siteCosts: site },
    // `finalCapacityKwp` keeps its name for API compatibility; it is now the DESIGN kWp (the basis
    // every per-kWp line and the price per kWp use). The string-layout capacity is in design.layoutCheck.
    boq: { lines, total, perKwp, finalCapacityKwp: designKwp, designKwp },
  };
}

module.exports = {
  selectInverterByLoading,
  hasInverterInLoadingBand,
  selectInverterSetByLoading,
  hasInverterSetInLoadingBand,
  dcAcCheck,
  estimateCapacityFromArea,
  sizePvModules,
  suggestModulesPerString,
  sizeStrings,
  selectGridInverter,
  sizeDcCable,
  sizeMountingStructure,
  sizeAcCable,
  sizeAcCableLugs,
  trayWidthCheck,
  acCableCandidates,
  parseAcParallelRuns,
  parseCableDesignation,
  explainAcSizing,
  acCableDescription,
  acFeederSpec,
  AC_SIZING_VERSION,
  AC_MAX_PARALLEL_RUNS,
  AC_NO_CONFIGURATION_MESSAGE,
  sizeCableTray,
  selectAcBreaker,
  sizeMc4,
  selectAcDistributionBoard,
  installationBand,
  transportBand,
  computeSiteCosts,
  runOnGridDesign,
  DC_BREAKER_COMPONENT,
  DC_BREAKER_FLAG,
};
