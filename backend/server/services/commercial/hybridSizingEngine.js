'use strict';

// Deal Engine Change: Hybrid Sizing and Feasibility Rules - approved by the MD on 6 December 2026,
// rule-set version 1. Pure calculation engine - no database, no Price Book lookups, no HTTP. Every
// function here takes plain numbers/objects and returns plain numbers/objects, so it can be unit-
// tested against the approved worked example directly and reused unchanged by boqService.js (the
// integration layer that fetches real Price Book candidates and feeds them in) and by the frontend's
// server-driven sizing-results panel (the backend is the only place these numbers are computed -
// nothing here is duplicated in React).
//
// Formulas (approved document, section-numbered to match this module's exports):
//   A. Backup hours        - default 4h (commercial site) / 12h (remote camp); engineer override needs a reason.
//   B. Battery usable kWh  = critical load (kW) x backup hours
//   C. DoD                 - read from the battery's own technical data; 80% when absent (never overwritten on the item).
//   D. Battery nameplate   = usable kWh / DoD (decimal)
//   E. Battery power check - selected units x rated discharge kW >= critical load kW; whole units, rounded up.
//   F. Hybrid inverter     = 1.25 x critical load kW (minimum); whole units from the Price Book.
//   G. PV/inverter ratio   - max DC/AC 1.3 on the hybrid inverter; overflow PV goes to an on-grid inverter.
//   H. Daily PV target     = daytime load + one battery charge (the USABLE capacity, not nameplate).
//   I. PV size              = daily PV target / daily yield per kWp; capped by available roof/ground area.
//   J. Generator            - always retained in the design; never removed by this engine.
//
// Feasibility gates (approved document):
//   PASS           - fits the area, DC/AC <= 1.3, simple payback <= 6 years.
//   PASS WITH FLAG - payback > 6 and <= 8 years, OR DC/AC > 1.3 and <= 1.5.
//   FAIL           - does not fit the area, OR DC/AC > 1.5, OR payback > 8 years.
// Every triggered condition is reported - a FAIL never hides a flag that would also apply, and vice versa.

const r2 = n => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 100) / 100 : null);
const r1 = n => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 10) / 10 : null);

/** Rule-set version 1 defaults (approved 6 Dec 2026). Every number here is also a HybridSizingConfig field - these are the document's own starting values, not invented ones. */
const DEFAULT_RULES = Object.freeze({
  backupHoursCommercial: 4,
  backupHoursRemoteCamp: 12,
  defaultDodPct: 80, // percentage (0-100) - converted to decimal before use, per the approved document.
  inverterSizingFactor: 1.25, // minimum hybrid inverter kW = critical load kW x this factor.
  maxDcAcRatio: 1.3, // the hybrid inverter's own PV allocation cap.
  dcAcRatioFlagCeiling: 1.5, // above this, FAIL regardless of anything else.
  paybackPassYears: 6,
  paybackFlagCeilingYears: 8,
  marketBenchmarkMeanYears: 5,
  marketBenchmarkMinYears: 4,
  marketBenchmarkMaxYears: 6,
});

const SITE_TYPES = ['Commercial site', 'Remote camp'];
const DATA_SOURCES = ['Bills', 'Diesel records', 'Load log'];

/** A. Backup hours default by site type - the engineer may override, but every override needs a reason (enforced by the caller, which stores original + override + reason). */
function defaultBackupHours(siteType, rules = DEFAULT_RULES) {
  if (siteType === 'Remote camp') return rules.backupHoursRemoteCamp;
  return rules.backupHoursCommercial; // 'Commercial site' and any other value default to the commercial figure.
}

/** B. Battery usable capacity (kWh) = critical load (kW) x backup hours. */
function batteryUsableCapacityKwh({ criticalLoadKw, backupHours }) {
  return criticalLoadKw * backupHours;
}

/** C/D. DoD (decimal, from the battery's own technical data, 80% default) and the resulting nameplate capacity. Never mutates the battery record - the default is applied here, in the calculation, only. */
function resolveDodPct(batteryDodPct, rules = DEFAULT_RULES) {
  const hasOwn = typeof batteryDodPct === 'number' && Number.isFinite(batteryDodPct) && batteryDodPct > 0 && batteryDodPct <= 100;
  return { dodPct: hasOwn ? batteryDodPct : rules.defaultDodPct, fromBatteryData: hasOwn };
}
function batteryNameplateCapacityKwh({ usableKwh, dodPct }) {
  return usableKwh / (dodPct / 100);
}

const hasValidPrice = c => typeof c.unitPrice === 'number' && Number.isFinite(c.unitPrice) && c.unitPrice > 0;
/** Deterministic tie-break (lowest key, lexicographic) - two candidates at the exact same total cost must always resolve to the same one, regardless of Price Book iteration order. */
const cheaperOrTieBreak = (candidate, best) => !best || candidate.totalCost < best.totalCost || (candidate.totalCost === best.totalCost && String(candidate.key) < String(best.key));

/**
 * E. Battery power + capacity check, over a list of REAL Price Book candidates (each
 * { key, unitPrice, capacityKwh, ratedDischargeKw }). Picks the CHEAPEST TOTAL CONFIGURATION (unit
 * price x the whole-unit quantity actually needed - never just the lowest unit price) whose
 * quantity (rounded UP) satisfies BOTH the nameplate capacity and the discharge-power requirement.
 * Rejects a candidate with no valid purchasing price (missing/zero/non-finite) or missing/invalid
 * capacity or discharge-power data - never a guessed selection. Returns null when nothing qualifies.
 */
function selectBattery({ candidates, nameplateKwh, criticalLoadKw }) {
  let best = null;
  for (const c of candidates || []) {
    if (!hasValidPrice(c) || !(c.capacityKwh > 0) || !(c.ratedDischargeKw > 0)) continue;
    const qtyForCapacity = Math.ceil(nameplateKwh / c.capacityKwh);
    const qtyForPower = Math.ceil(criticalLoadKw / c.ratedDischargeKw);
    const qty = Math.max(1, qtyForCapacity, qtyForPower);
    if (qty * c.ratedDischargeKw < criticalLoadKw - 1e-9) continue; // cannot meet the power check at any quantity actually offered
    const candidate = { ...c, qty, totalKwh: r2(qty * c.capacityKwh), totalDischargeKw: r2(qty * c.ratedDischargeKw), totalCost: r2(qty * c.unitPrice) };
    if (cheaperOrTieBreak(candidate, best)) best = candidate;
  }
  return best;
}

/** Why NO candidate in the list could be selected (selectBattery returned null) - one real reason per candidate, never a guess. Used to build the error message boqService.js shows the engineer. */
function explainBatteryRejection({ candidates }) {
  return (candidates || []).map(c => {
    if (!hasValidPrice(c)) return { key: c.key, reason: 'no valid supplier or reference price' };
    if (!(c.capacityKwh > 0)) return { key: c.key, reason: 'no usable capacity (voltage x Ah) in its technical data' };
    if (!(c.ratedDischargeKw > 0)) return { key: c.key, reason: 'no rated discharge power (kW) in its technical data' };
    return { key: c.key, reason: 'meets the requirement' };
  });
}

/** F. Minimum hybrid inverter capacity (kW) = critical load kW x the sizing factor (1.25 default). */
function minHybridInverterKw({ criticalLoadKw, rules = DEFAULT_RULES }) {
  return criticalLoadKw * rules.inverterSizingFactor;
}

/**
 * Whole hybrid-inverter units from real Price Book candidates ({ key, unitPrice, ratedKw }) -
 * cheapest TOTAL configuration (unit price x quantity actually needed, never just the lowest unit
 * price) that meets the minimum combined AC capacity; rejects a candidate with no valid price or
 * no rated AC power. Returns null when nothing qualifies.
 */
function selectHybridInverter({ candidates, minKw }) {
  let best = null;
  for (const c of candidates || []) {
    if (!hasValidPrice(c) || !(c.ratedKw > 0)) continue;
    const qty = Math.max(1, Math.ceil(minKw / c.ratedKw));
    const totalKw = qty * c.ratedKw;
    if (totalKw < minKw - 1e-9) continue;
    const candidate = { ...c, qty, totalKw: r2(totalKw), totalCost: r2(qty * c.unitPrice) };
    if (cheaperOrTieBreak(candidate, best)) best = candidate;
  }
  return best;
}

/** Why NO candidate in the list could be selected (selectHybridInverter returned null). */
function explainInverterRejection({ candidates }) {
  return (candidates || []).map(c => {
    if (!hasValidPrice(c)) return { key: c.key, reason: 'no valid supplier or reference price' };
    if (!(c.ratedKw > 0)) return { key: c.key, reason: 'no rated AC power (kW) in its technical data' };
    return { key: c.key, reason: 'meets the requirement' };
  });
}

/** H. Daily PV energy target = daytime load (daily energy x (1 - night share)) + one battery charge (the USABLE capacity). */
function dailyPvEnergyTargetKwh({ dailyEnergyKwh, nightSharePct, batteryUsableKwh }) {
  const daytimeKwh = dailyEnergyKwh * (1 - nightSharePct / 100);
  return { daytimeKwh, target: daytimeKwh + batteryUsableKwh };
}

/** I. PV size before any area cap = daily PV target / daily yield per kWp. */
function pvSizeBeforeAreaCapKwp({ dailyPvTargetKwh, dailyYieldKwhPerKwpPerDay }) {
  return dailyPvTargetKwh / dailyYieldKwhPerKwpPerDay;
}

/** Caps required PV kWp to the available roof/ground area; reports the shortfall when it does not fit. */
function applyAreaCap({ requiredPvKwp, availableAreaM2, m2PerKwp }) {
  if (!(availableAreaM2 > 0) || !(m2PerKwp > 0)) return { achievableKwp: requiredPvKwp, fits: true, shortfallKwp: 0, requiredAreaM2: null };
  const requiredAreaM2 = requiredPvKwp * m2PerKwp;
  const maxKwpByArea = availableAreaM2 / m2PerKwp;
  const fits = requiredAreaM2 <= availableAreaM2 + 1e-9;
  return { achievableKwp: fits ? requiredPvKwp : maxKwpByArea, fits, shortfallKwp: fits ? 0 : r2(requiredPvKwp - maxKwpByArea), requiredAreaM2 };
}

/**
 * G. PV allocation between the hybrid inverter (capped at maxDcAcRatio x its SELECTED AC capacity -
 * the actual product chosen, not the bare minimum) and an on-grid inverter for the remainder.
 */
function allocatePv({ totalPvKwp, selectedHybridInverterKw, rules = DEFAULT_RULES }) {
  const hybridCapKwp = selectedHybridInverterKw * rules.maxDcAcRatio;
  const hybridPvKwp = Math.min(totalPvKwp, hybridCapKwp);
  const onGridPvKwp = Math.max(0, r2(totalPvKwp - hybridPvKwp));
  const dcAcRatio = selectedHybridInverterKw > 0 ? hybridPvKwp / selectedHybridInverterKw : null;
  return { hybridPvKwp: r2(hybridPvKwp), onGridPvKwp, dcAcRatio: dcAcRatio != null ? Math.round(dcAcRatio * 1000) / 1000 : null };
}

/** Simple payback (years) = CAPEX (net price incl. VAT, as shown to the customer) / annual savings. Never invents savings when the inputs needed to compute them are missing. */
function simplePaybackYears({ capexInclVat, dieselLitresAvoidedPerYear = 0, dieselPriceEgpPerLitre = 0, gridKwhAvoidedPerYear = 0, gridTariffEgpPerKwh = 0 }) {
  const annualSavings = dieselLitresAvoidedPerYear * dieselPriceEgpPerLitre + gridKwhAvoidedPerYear * gridTariffEgpPerKwh;
  if (!(capexInclVat > 0)) return { years: null, annualSavings, reason: 'No CAPEX (net price incl. VAT) to compute payback from yet.' };
  if (!(annualSavings > 0)) return { years: null, annualSavings, reason: 'No diesel/grid savings data to compute payback from - required inputs are missing, not assumed zero.' };
  return { years: capexInclVat / annualSavings, annualSavings, reason: null };
}

/**
 * The feasibility gates - every condition is checked and every one that applies is reported; a
 * passing condition on one axis never hides a failing condition on another.
 */
function feasibilityGate({ fitsArea, areaShortfallKwp, dcAcRatio, paybackYears, rules = DEFAULT_RULES }) {
  const reasons = [];
  let status = 'PASS';
  const escalate = next => {
    if (next === 'FAIL') status = 'FAIL';
    else if (next === 'PASS WITH FLAG' && status !== 'FAIL') status = 'PASS WITH FLAG';
  };

  if (!fitsArea) {
    escalate('FAIL');
    reasons.push({ rule: 'Available area', level: 'FAIL', text: `Does not fit the available roof/ground area - short by ${r2(areaShortfallKwp)} kWp.` });
  }
  if (typeof dcAcRatio === 'number') {
    if (dcAcRatio > rules.dcAcRatioFlagCeiling) {
      escalate('FAIL');
      reasons.push({ rule: 'DC/AC ratio', level: 'FAIL', text: `DC/AC ratio ${dcAcRatio.toFixed(2)} exceeds ${rules.dcAcRatioFlagCeiling}.` });
    } else if (dcAcRatio > rules.maxDcAcRatio) {
      escalate('PASS WITH FLAG');
      reasons.push({ rule: 'DC/AC ratio', level: 'FLAG', text: `DC/AC ratio ${dcAcRatio.toFixed(2)} is above ${rules.maxDcAcRatio} (up to ${rules.dcAcRatioFlagCeiling}).` });
    }
  }
  if (typeof paybackYears === 'number') {
    if (paybackYears > rules.paybackFlagCeilingYears) {
      escalate('FAIL');
      reasons.push({ rule: 'Simple payback', level: 'FAIL', text: `Simple payback ${paybackYears.toFixed(1)} years exceeds ${rules.paybackFlagCeilingYears} years.` });
    } else if (paybackYears > rules.paybackPassYears) {
      escalate('PASS WITH FLAG');
      reasons.push({ rule: 'Simple payback', level: 'FLAG', text: `Simple payback ${paybackYears.toFixed(1)} years is over ${rules.paybackPassYears} and up to ${rules.paybackFlagCeilingYears} years.` });
    }
  }
  return { status, reasons };
}

/**
 * One call that runs the whole rule-set (A, B, D, F, H, I + area cap + PV allocation + feasibility),
 * given the mandatory engineering inputs and the ALREADY-SELECTED battery/inverter (from Price Book
 * candidates, via selectBattery/selectHybridInverter). Pure - no I/O. This is what boqService.js and
 * the mandatory test case both call.
 */
function sizeHybridSystem({
  siteType, dailyEnergyKwh, peakLoadKw, criticalLoadKw, backupHours, batteryDodPct,
  nightSharePct, dailyYieldKwhPerKwpPerDay, availableAreaM2, m2PerKwp = null,
  selectedBatteryKw: selectedBatteryDischargeKw, selectedHybridInverterKw,
  capexInclVat = null, dieselLitresAvoidedPerYear = 0, dieselPriceEgpPerLitre = 0, gridKwhAvoidedPerYear = 0, gridTariffEgpPerKwh = 0,
  rules = DEFAULT_RULES,
}) {
  const effectiveBackupHours = typeof backupHours === 'number' && backupHours > 0 ? backupHours : defaultBackupHours(siteType, rules);
  const usableKwh = batteryUsableCapacityKwh({ criticalLoadKw, backupHours: effectiveBackupHours });
  const { dodPct, fromBatteryData } = resolveDodPct(batteryDodPct, rules);
  const nameplateKwh = batteryNameplateCapacityKwh({ usableKwh, dodPct });
  const minInverterKw = minHybridInverterKw({ criticalLoadKw, rules });
  const { daytimeKwh, target: pvTargetKwh } = dailyPvEnergyTargetKwh({ dailyEnergyKwh, nightSharePct, batteryUsableKwh: usableKwh });
  const pvBeforeAreaKwp = pvSizeBeforeAreaCapKwp({ dailyPvTargetKwh: pvTargetKwh, dailyYieldKwhPerKwpPerDay });
  const area = applyAreaCap({ requiredPvKwp: pvBeforeAreaKwp, availableAreaM2, m2PerKwp });
  const allocation = allocatePv({ totalPvKwp: area.achievableKwp, selectedHybridInverterKw, rules });
  const payback = simplePaybackYears({ capexInclVat, dieselLitresAvoidedPerYear, dieselPriceEgpPerLitre, gridKwhAvoidedPerYear, gridTariffEgpPerKwh });
  const feasibility = feasibilityGate({ fitsArea: area.fits, areaShortfallKwp: area.shortfallKwp, dcAcRatio: allocation.dcAcRatio, paybackYears: payback.years, rules });
  const batteryPowerOk = typeof selectedBatteryDischargeKw === 'number' ? selectedBatteryDischargeKw >= criticalLoadKw - 1e-9 : null;

  return {
    ruleSetVersion: 1,
    backupHours: { used: effectiveBackupHours, default: defaultBackupHours(siteType, rules), overridden: effectiveBackupHours !== defaultBackupHours(siteType, rules) },
    dod: { pctUsed: dodPct, fromBatteryData, default: rules.defaultDodPct },
    battery: { usableKwh: r2(usableKwh), nameplateKwh: r2(nameplateKwh), powerCheckOk: batteryPowerOk },
    inverter: { minKw: r1(minInverterKw) },
    pv: {
      daytimeKwh: r2(daytimeKwh), dailyTargetKwh: r2(pvTargetKwh), requiredKwpBeforeAreaCap: r1(pvBeforeAreaKwp),
      achievableKwp: r1(area.achievableKwp), fitsArea: area.fits, areaShortfallKwp: area.shortfallKwp, requiredAreaM2: area.requiredAreaM2 != null ? r2(area.requiredAreaM2) : null,
      hybridPvKwp: allocation.hybridPvKwp, onGridPvKwp: allocation.onGridPvKwp, dcAcRatio: allocation.dcAcRatio,
    },
    payback: { years: payback.years != null ? r2(payback.years) : null, annualSavings: r2(payback.annualSavings), reason: payback.reason, marketBenchmark: { meanYears: rules.marketBenchmarkMeanYears, minYears: rules.marketBenchmarkMinYears, maxYears: rules.marketBenchmarkMaxYears } },
    feasibility,
    generatorRetained: true, // J - the generator is NEVER removed by this engine, regardless of any other result.
  };
}

module.exports = {
  DEFAULT_RULES, SITE_TYPES, DATA_SOURCES,
  defaultBackupHours, batteryUsableCapacityKwh, resolveDodPct, batteryNameplateCapacityKwh,
  selectBattery, explainBatteryRejection, minHybridInverterKw, selectHybridInverter, explainInverterRejection,
  cheaperOrTieBreak, hasValidPrice,
  dailyPvEnergyTargetKwh, pvSizeBeforeAreaCapKwp,
  applyAreaCap, allocatePv, simplePaybackYears, feasibilityGate, sizeHybridSystem,
};
