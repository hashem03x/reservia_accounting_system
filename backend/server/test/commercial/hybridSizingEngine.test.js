const { test } = require('node:test');
const assert = require('node:assert/strict');
const E = require('../../services/commercial/hybridSizingEngine');

// Deal Engine Change: Hybrid Sizing and Feasibility Rules, approved by the MD on 6 Dec 2026, rule-set
// version 1. Pure unit tests against the approved document's own mandatory test case, plus the
// explicit acceptance-criteria edge cases (DoD source, missing inputs, generator retention, every
// feasibility gate combination). No database needed.

const MANDATORY_CASE = {
  siteType: 'Commercial site',
  dailyEnergyKwh: 400,
  nightSharePct: 40,
  criticalLoadKw: 30,
  // backupHours intentionally omitted - must resolve to the commercial default (4h).
  batteryDodPct: 80,
  dailyYieldKwhPerKwpPerDay: 4.75,
  availableAreaM2: null, // no area cap in the mandatory case itself
};

test('Mandatory test case (approved document): battery usable 120 kWh, nameplate 150 kWh, min inverter 37.5 kW, daytime 240 kWh, PV target 360 kWh, PV before area cap 75.8 kWp', () => {
  const r = E.sizeHybridSystem({ ...MANDATORY_CASE, selectedHybridInverterKw: 40 });
  assert.equal(r.backupHours.used, 4, 'commercial default, no override given');
  assert.equal(r.backupHours.overridden, false);
  assert.equal(r.battery.usableKwh, 120);
  assert.equal(r.battery.nameplateKwh, 150);
  assert.equal(r.inverter.minKw, 37.5);
  assert.equal(r.pv.daytimeKwh, 240);
  assert.equal(r.pv.dailyTargetKwh, 360);
  assert.equal(r.pv.requiredKwpBeforeAreaCap, 75.8);
  assert.equal(r.generatorRetained, true, 'the generator is never removed');
});

test('PV allocation: PV up to 1.3 x the SELECTED hybrid inverter capacity goes to the hybrid side, the remainder to an on-grid inverter', () => {
  // Selected (real Price Book) hybrid inverter: 40 kW -> hybrid cap = 1.3 x 40 = 52 kWp.
  // Required PV (mandatory case) = 75.8 kWp -> hybrid gets 52, on-grid gets 23.8.
  const r = E.sizeHybridSystem({ ...MANDATORY_CASE, selectedHybridInverterKw: 40 });
  assert.equal(r.pv.hybridPvKwp, 52);
  // Required PV before any area cap is 75.789... kWp (360 / 4.75, unrounded) - the hybrid side takes
  // exactly the 52 kWp cap, so the remainder is 75.789... - 52 = 23.789..., rounded to 23.79.
  assert.equal(r.pv.onGridPvKwp, 23.79);
  assert.equal(r.pv.dcAcRatio, 1.3, 'hybrid side is exactly at the cap, never above it');
});

test('PV allocation: when the required PV fits entirely within the ratio, nothing goes to an on-grid inverter', () => {
  // A larger selected inverter (100 kW) easily covers the ~75.79 kWp requirement within the 1.3 ratio (cap = 130 kWp).
  const r = E.sizeHybridSystem({ ...MANDATORY_CASE, selectedHybridInverterKw: 100 });
  assert.equal(r.pv.hybridPvKwp, 75.79);
  assert.equal(r.pv.onGridPvKwp, 0);
  assert.ok(r.pv.dcAcRatio < 1.3);
});

test('Backup hours: remote camp defaults to 12h; an explicit override is used and flagged as overridden', () => {
  const remote = E.sizeHybridSystem({ ...MANDATORY_CASE, siteType: 'Remote camp', selectedHybridInverterKw: 40 });
  assert.equal(remote.backupHours.used, 12);
  assert.equal(remote.backupHours.default, 12);
  assert.equal(remote.backupHours.overridden, false);
  // Battery usable capacity scales with the longer backup window: 30kW x 12h = 360 kWh.
  assert.equal(remote.battery.usableKwh, 360);

  const overridden = E.sizeHybridSystem({ ...MANDATORY_CASE, backupHours: 6, selectedHybridInverterKw: 40 });
  assert.equal(overridden.backupHours.used, 6);
  assert.equal(overridden.backupHours.default, 4, 'the commercial default is still reported even when overridden');
  assert.equal(overridden.backupHours.overridden, true);
});

test('DoD: a battery with its own DoD uses that value; a battery with none uses the 80% default - both reported with their source', () => {
  const withOwn = E.resolveDodPct(90);
  assert.equal(withOwn.dodPct, 90);
  assert.equal(withOwn.fromBatteryData, true);
  const withNone = E.resolveDodPct(null);
  assert.equal(withNone.dodPct, 80);
  assert.equal(withNone.fromBatteryData, false);
  const withInvalid = E.resolveDodPct(0); // 0 is not a usable DoD - falls back to the default, never divides by zero.
  assert.equal(withInvalid.dodPct, 80);
});

test('Area cap: PV required exceeds the available area -> achievable kWp is capped, the shortfall and fit status are both reported, never silently satisfied', () => {
  // Required 75.8 kWp at (say) 7 m2/kWp = 530.6 m2 required; only 300 m2 available.
  const r = E.sizeHybridSystem({ ...MANDATORY_CASE, selectedHybridInverterKw: 40, availableAreaM2: 300, m2PerKwp: 7 });
  assert.equal(r.pv.fitsArea, false);
  assert.ok(r.pv.areaShortfallKwp > 0, `shortfall ${r.pv.areaShortfallKwp}`);
  assert.ok(r.pv.achievableKwp < r.pv.requiredKwpBeforeAreaCap);
  assert.equal(r.feasibility.status, 'FAIL');
  assert.ok(r.feasibility.reasons.some(x => x.rule === 'Available area'));
});

test('Area cap: when the area is sufficient, the achievable kWp equals the required kWp and nothing is flagged for area', () => {
  const r = E.sizeHybridSystem({ ...MANDATORY_CASE, selectedHybridInverterKw: 40, availableAreaM2: 10000, m2PerKwp: 7 });
  assert.equal(r.pv.fitsArea, true);
  assert.equal(r.pv.areaShortfallKwp, 0);
  assert.equal(r.pv.achievableKwp, r.pv.requiredKwpBeforeAreaCap);
});

test('Battery selection: picks the cheapest whole-unit candidate that meets BOTH nameplate capacity and the discharge power check; refuses a candidate that cannot meet power at any quantity', () => {
  const candidates = [
    { key: 'cheap-weak', unitPrice: 10000, capacityKwh: 50, ratedDischargeKw: 5 }, // needs 6 units for the 30kW power check (6*5=30) - still valid, just more units
    { key: 'pricier-strong', unitPrice: 30000, capacityKwh: 50, ratedDischargeKw: 15 }, // 3 units cover 150kWh AND (45kW >=) 30kW
  ];
  const nameplateKwh = 150;
  const criticalLoadKw = 30;
  const best = E.selectBattery({ candidates, nameplateKwh, criticalLoadKw });
  // pricier-strong: qty = max(ceil(150/50)=3, ceil(30/15)=2) = 3 -> cost 90000.
  // cheap-weak: qty = max(ceil(150/50)=3, ceil(30/5)=6) = 6 -> cost 60000. Cheaper overall.
  assert.equal(best.key, 'cheap-weak');
  assert.equal(best.qty, 6);
  assert.ok(best.totalDischargeKw >= criticalLoadKw);
  assert.ok(best.totalKwh >= nameplateKwh);

  const impossible = [{ key: 'no-power-ever', unitPrice: 1, capacityKwh: 1000, ratedDischargeKw: 0 }];
  assert.equal(E.selectBattery({ candidates: impossible, nameplateKwh, criticalLoadKw }), null, 'never a guessed selection when nothing can meet the power check');
  assert.equal(E.selectBattery({ candidates: [], nameplateKwh, criticalLoadKw }), null);
});

test('Hybrid inverter selection: cheapest whole-unit candidate meeting the minimum kW; never one below it', () => {
  const candidates = [
    { key: 'small-40', unitPrice: 50000, ratedKw: 40 },
    { key: 'big-50', unitPrice: 55000, ratedKw: 50 },
    { key: 'tiny-10', unitPrice: 5000, ratedKw: 10 }, // would need 4 units (40kW total) for the 37.5kW minimum
  ];
  const minKw = 37.5;
  const best = E.selectHybridInverter({ candidates, minKw });
  // small-40: qty=1, totalKw=40, cost 50000.
  // tiny-10: qty=ceil(37.5/10)=4, totalKw=40, cost 20000 - CHEAPER than small-40.
  assert.equal(best.key, 'tiny-10');
  assert.equal(best.qty, 4);
  assert.ok(best.totalKw >= minKw);
});

test('Simple payback: computed from real diesel/grid savings inputs, never invented when they are missing', () => {
  const withData = E.simplePaybackYears({ capexInclVat: 1000000, dieselLitresAvoidedPerYear: 20000, dieselPriceEgpPerLitre: 20 });
  assert.equal(withData.years, 2.5); // 1,000,000 / (20,000 x 20) = 2.5
  const noSavings = E.simplePaybackYears({ capexInclVat: 1000000 });
  assert.equal(noSavings.years, null);
  assert.ok(noSavings.reason);
  const noCapex = E.simplePaybackYears({ capexInclVat: 0, dieselLitresAvoidedPerYear: 20000, dieselPriceEgpPerLitre: 20 });
  assert.equal(noCapex.years, null);
});

test('Feasibility gates: PASS, PASS WITH FLAG and FAIL - and every applicable reason is reported, never just the first one', () => {
  const pass = E.feasibilityGate({ fitsArea: true, dcAcRatio: 1.1, paybackYears: 5 });
  assert.equal(pass.status, 'PASS');
  assert.equal(pass.reasons.length, 0);

  const flagPaybackOnly = E.feasibilityGate({ fitsArea: true, dcAcRatio: 1.1, paybackYears: 7 });
  assert.equal(flagPaybackOnly.status, 'PASS WITH FLAG');
  assert.equal(flagPaybackOnly.reasons.length, 1);

  const flagRatioOnly = E.feasibilityGate({ fitsArea: true, dcAcRatio: 1.4, paybackYears: 5 });
  assert.equal(flagRatioOnly.status, 'PASS WITH FLAG');

  const flagBoth = E.feasibilityGate({ fitsArea: true, dcAcRatio: 1.4, paybackYears: 7 });
  assert.equal(flagBoth.status, 'PASS WITH FLAG');
  assert.equal(flagBoth.reasons.length, 2, 'both flagged conditions are reported together');

  const failRatio = E.feasibilityGate({ fitsArea: true, dcAcRatio: 1.6, paybackYears: 5 });
  assert.equal(failRatio.status, 'FAIL');

  const failPayback = E.feasibilityGate({ fitsArea: true, dcAcRatio: 1.1, paybackYears: 9 });
  assert.equal(failPayback.status, 'FAIL');

  const failArea = E.feasibilityGate({ fitsArea: false, areaShortfallKwp: 10, dcAcRatio: 1.1, paybackYears: 5 });
  assert.equal(failArea.status, 'FAIL');

  // A FAIL on one axis must not hide a flag that would ALSO apply on another - every condition reported.
  const failAndFlagTogether = E.feasibilityGate({ fitsArea: false, areaShortfallKwp: 10, dcAcRatio: 1.4, paybackYears: 5 });
  assert.equal(failAndFlagTogether.status, 'FAIL', 'FAIL wins overall');
  assert.equal(failAndFlagTogether.reasons.length, 2, 'but the DC/AC flag is STILL reported alongside the area failure');
  assert.ok(failAndFlagTogether.reasons.some(x => x.rule === 'Available area' && x.level === 'FAIL'));
  assert.ok(failAndFlagTogether.reasons.some(x => x.rule === 'DC/AC ratio' && x.level === 'FLAG'));
});

test('Market benchmark for grid-tied projects is reported alongside the calculated payback, clearly separate from it', () => {
  const r = E.sizeHybridSystem({ ...MANDATORY_CASE, selectedHybridInverterKw: 40, capexInclVat: 1000000, dieselLitresAvoidedPerYear: 20000, dieselPriceEgpPerLitre: 20 });
  assert.equal(r.payback.years, 2.5);
  assert.deepEqual(r.payback.marketBenchmark, { meanYears: 5, minYears: 4, maxYears: 6 });
});
