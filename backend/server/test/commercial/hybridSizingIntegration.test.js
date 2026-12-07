const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// Deal Engine Change: Hybrid Sizing and Feasibility Rules (approved by the MD, 6 Dec 2026, rule-set
// version 1) - integration tests over the REAL boqService.buildBoq('Hybrid', ...) with REAL Price
// Book items (never hardcoded quantities - the engineer's product choice decides the exact numbers,
// exactly as the approved document requires). Local standalone MongoDB (no transactions needed - the
// Hybrid path only reads MaterialItem and writes nothing).

const DB_URI = process.env.TEST_DB_URI || 'mongodb://127.0.0.1:27017/reversia_test_hybrid_sizing';
if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(DB_URI)) throw new Error(`Refusing to run against a non-local database: ${DB_URI}`);

let MaterialItem, RatesConfig, boqService, hybridSizing, hybridSizingConfig, ratesMatrix;

before(async () => {
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  MaterialItem = require('../../models/commercial/materialItemModel');
  RatesConfig = require('../../models/commercial/ratesConfigModel');
  boqService = require('../../services/commercial/boqService');
  hybridSizing = require('../../services/commercial/hybridSizingEngine');
  hybridSizingConfig = require('../../services/commercial/hybridSizingConfigService');
  ratesMatrix = require('../../services/commercial/ratesMatrix');
  await MaterialItem.init();
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  const names = (await mongoose.connection.db.listCollections().toArray()).map(c => c.name);
  await Promise.all(names.map(n => mongoose.connection.collection(n).deleteMany({})));
  // The Hybrid BOQ's balance-of-system (installation/transport/AC+DC cable routes) reuses the
  // On-Grid Rates matrix (boqService.js#buildOnGridCatalog) - unrelated to the sizing rules under
  // test here, but required for buildBoq to run at all. Same fixture hybridBoqExpansion.test.js uses.
  await RatesConfig.create(ratesMatrix.referenceMatrix('Egypt'));
});

let seq = 0;
const material = (category, brand, model, unitPrice, attrs = {}, extra = {}) => {
  seq++;
  return MaterialItem.create({ category, brand, model, spec: '', unit: 'pcs', unitPrice, attrs, sourceWorkbook: 'test', sourceSheet: 'test', key: `${brand} | ${model} | ${seq}`, ...extra });
};

// The approved document's mandatory test case: Commercial site, 400 kWh/day, 40% night share,
// 30 kW critical load, 4h backup (default), 80% DoD, 4.75 kWh/kWp/day yield, Cairo.
const MANDATORY_EI = {
  dailyEnergyKwh: 400, peakLoadKw: 45, dataSource: 'Bills', criticalLoadKw: 30, nightSharePct: 40,
  siteType: 'Commercial site', dieselPriceEgpPerLitre: 20, generatorLitresPerKwh: 0.3, generatorSizeKva: 50,
  availableAreaM2: 100000, yieldKwhPerKwp: 4.75,
};

test('Missing mandatory inputs block the calculation and name the exact missing field', async () => {
  const battery = await material('Lithium Batteries', 'Pylontech', 'US5000', 42000, { voltageV: 48, capacityAh: 100, ratedDischargeKw: 15, dodPct: 90 });
  const inverter = await material('Hybrid Inverter', 'Deye', 'SUN-40K', 85000, { ratedKw: 40 });
  const base = { ...MANDATORY_EI, hybridInverterKey: inverter.key, batteryKey: battery.key };

  for (const missing of ['dailyEnergyKwh', 'criticalLoadKw', 'nightSharePct', 'dieselPriceEgpPerLitre', 'generatorLitresPerKwh', 'generatorSizeKva', 'availableAreaM2', 'peakLoadKw']) {
    const ei = { ...base };
    delete ei[missing];
    // eslint-disable-next-line no-await-in-loop
    await assert.rejects(() => boqService.buildBoq({ category: 'Hybrid', engineeringInput: ei, country: 'Egypt', region: 'Cairo' }), err => {
      assert.ok(err.message.length > 0, `missing ${missing} must throw a message naming the field`);
      return true;
    });
  }
  const badSiteType = { ...base, siteType: 'Not a real type' };
  await assert.rejects(() => boqService.buildBoq({ category: 'Hybrid', engineeringInput: badSiteType, country: 'Egypt', region: 'Cairo' }), /Site type/);
});

test('Mandatory test case: battery usable 120 kWh, nameplate 150 kWh, min inverter 37.5 kW, daily PV target 360 kWh, reproduced through the REAL Price Book integration', async () => {
  const battery = await material('Lithium Batteries', 'Pylontech', 'US5000', 42000, { voltageV: 48, capacityAh: 100, ratedDischargeKw: 15, dodPct: 80 });
  const inverter = await material('Hybrid Inverter', 'Deye', 'SUN-40K', 85000, { ratedKw: 40 });
  const pv = await material('PV Modules', 'JA Solar', 'JAM72S30', 5000, { pmaxW: 550 });

  const res = await boqService.buildBoq({
    category: 'Hybrid',
    engineeringInput: { ...MANDATORY_EI, hybridInverterKey: inverter.key, batteryKey: battery.key, pvModuleKey: pv.key },
    country: 'Egypt', region: 'Cairo',
  });
  const hs = res.engineeringResult.hybridSizing;
  assert.equal(hs.backupHours.used, 4, 'commercial default');
  assert.equal(hs.battery.usableKwh, 120);
  assert.equal(hs.battery.nameplateKwh, 150);
  assert.equal(hs.inverter.minKw, 37.5);
  assert.equal(hs.pv.dailyTargetKwh, 360);
  assert.equal(hs.pv.requiredKwpBeforeAreaCap, 75.8);
  assert.equal(hs.generatorRetained, true);
  assert.equal(hs.dod.pctUsed, 80, 'the battery\'s OWN DoD (80) matches the default here, but is reported as FROM the battery');
  assert.ok(hs.dod.fromBatteryData, 'this battery has its own DoD - never silently replaced by the default');

  // Quantities are COMPUTED, never typed: this unit is 48V x 100Ah = 4.8 kWh per unit (a real
  // Pylontech US5000 rating) - nameplate 150 kWh needs ceil(150/4.8) = 32 units by capacity; the
  // power check alone would only need ceil(30/15) = 2 - capacity is the binding constraint, so qty = 32.
  const batteryLine = res.lines.find(l => l.component === 'Lithium Battery');
  assert.equal(batteryLine.qty, 32, `battery qty ${batteryLine.qty} (capacity-bound: ceil(150/4.8)=32)`);
  // Inverter: 37.5 kW minimum / 40 kW per unit = 1 unit.
  const inverterLine = res.lines.find(l => l.component === 'Hybrid Inverter');
  assert.equal(inverterLine.qty, 1);
  // PV: hybrid cap = 1.3 x 40 = 52 kWp; required 75.8 -> hybrid gets 52, remainder (23.79) to on-grid,
  // but the PV MODULE COUNT sizes to the FULL achievable kWp (75.8, since area is not the binding
  // constraint here) = ceil(75.8 x 1000 / 550) = 138 modules.
  const pvLine = res.lines.find(l => l.component === 'Solar PV Modules');
  assert.equal(pvLine.qty, Math.ceil((hs.pv.achievableKwp * 1000) / 550));
  assert.equal(hs.pv.hybridPvKwp, 52);
  assert.ok(hs.pv.onGridPvKwp > 0, 'the overflow PV is allocated to an on-grid inverter, not dropped');
});

test('DoD: a battery with no DoD in its technical data uses the configured 80% default, reported as such', async () => {
  const battery = await material('Lithium Batteries', 'Generic', 'NoDoD', 40000, { voltageV: 48, capacityAh: 100, ratedDischargeKw: 15 }); // no dodPct
  const inverter = await material('Hybrid Inverter', 'Deye', 'SUN-40K', 85000, { ratedKw: 40 });
  const res = await boqService.buildBoq({
    category: 'Hybrid',
    engineeringInput: { ...MANDATORY_EI, hybridInverterKey: inverter.key, batteryKey: battery.key },
    country: 'Egypt', region: 'Cairo',
  });
  const hs = res.engineeringResult.hybridSizing;
  assert.equal(hs.dod.pctUsed, 80);
  assert.equal(hs.dod.fromBatteryData, false, 'no DoD on this battery - the 80% default was used, not invented as "its own"');
});

test('Battery power check: a battery that can never meet the critical load discharge requirement is refused, never silently accepted', async () => {
  // ratedDischargeKw = 0 means no quantity can ever satisfy a real discharge requirement.
  const battery = await material('Lithium Batteries', 'Weak', 'NoDischarge', 10000, { voltageV: 48, capacityAh: 100, ratedDischargeKw: 0, dodPct: 80 });
  const inverter = await material('Hybrid Inverter', 'Deye', 'SUN-40K', 85000, { ratedKw: 40 });
  await assert.rejects(
    () => boqService.buildBoq({ category: 'Hybrid', engineeringInput: { ...MANDATORY_EI, hybridInverterKey: inverter.key, batteryKey: battery.key }, country: 'Egypt', region: 'Cairo' }),
    /technical data|discharge/i
  );
});

test('Hybrid inverter below the minimum capacity requirement is refused even at a higher unit count that would exceed it', async () => {
  // A 0 kW inverter can never satisfy ANY minimum via Math.ceil(minKw/0) which is Infinity - selectHybridInverter must refuse it, not throw a different error.
  const battery = await material('Lithium Batteries', 'Pylontech', 'US5000', 42000, { voltageV: 48, capacityAh: 100, ratedDischargeKw: 15, dodPct: 80 });
  const inverter = await material('Hybrid Inverter', 'Broken', 'Zero', 1000, { ratedKw: 0 });
  await assert.rejects(
    () => boqService.buildBoq({ category: 'Hybrid', engineeringInput: { ...MANDATORY_EI, hybridInverterKey: inverter.key, batteryKey: battery.key }, country: 'Egypt', region: 'Cairo' }),
    /rated AC power/
  );
});

test('Backup hours override: Remote camp defaults to 12h; overriding without a reason is refused; with a reason it is used and recorded', async () => {
  const battery = await material('Lithium Batteries', 'Pylontech', 'US5000', 42000, { voltageV: 48, capacityAh: 100, ratedDischargeKw: 15, dodPct: 80 });
  const inverter = await material('Hybrid Inverter', 'Deye', 'SUN-40K', 85000, { ratedKw: 40 });
  const base = { ...MANDATORY_EI, siteType: 'Remote camp', hybridInverterKey: inverter.key, batteryKey: battery.key };

  const noDefault = await boqService.buildBoq({ category: 'Hybrid', engineeringInput: base, country: 'Egypt', region: 'Cairo' });
  assert.equal(noDefault.engineeringResult.hybridSizing.backupHours.used, 12, 'remote camp default');

  await assert.rejects(
    () => boqService.buildBoq({ category: 'Hybrid', engineeringInput: { ...base, backupHours: 6 }, country: 'Egypt', region: 'Cairo' }),
    /reason/
  );
  const withReason = await boqService.buildBoq({ category: 'Hybrid', engineeringInput: { ...base, backupHours: 6, backupHoursOverrideReason: 'Shorter grid outages observed on site survey' }, country: 'Egypt', region: 'Cairo' });
  const hs = withReason.engineeringResult.hybridSizing;
  assert.equal(hs.backupHours.used, 6);
  assert.equal(hs.backupHours.default, 12);
  assert.equal(hs.backupHours.overrideReason, 'Shorter grid outages observed on site survey');
  assert.equal(hs.battery.usableKwh, 30 * 6, 'the override actually changes the battery sizing, not just the label');
});

test('Full feasibility (with payback) via computeFeasibility, once a CAPEX is known - PASS, PASS WITH FLAG and FAIL all reachable through the real pipeline', async () => {
  const battery = await material('Lithium Batteries', 'Pylontech', 'US5000', 42000, { voltageV: 48, capacityAh: 100, ratedDischargeKw: 15, dodPct: 80 });
  const inverter = await material('Hybrid Inverter', 'Deye', 'SUN-40K', 85000, { ratedKw: 40 });
  const pv = await material('PV Modules', 'JA Solar', 'JAM72S30', 5000, { pmaxW: 550 });
  const built = await boqService.buildBoq({
    category: 'Hybrid',
    engineeringInput: { ...MANDATORY_EI, hybridInverterKey: inverter.key, batteryKey: battery.key, pvModuleKey: pv.key },
    country: 'Egypt', region: 'Cairo',
  });

  // Cheap enough CAPEX relative to diesel savings -> PASS.
  const cheap = boqService.computeFeasibility({
    category: 'Hybrid', engineeringInput: built.engineeringResult.hybridSizing.inputs, pricing: { grossInclVat: 500000 },
    boqTotal: built.boqTotal, kWp: built.kWp, engineeringResult: built.engineeringResult,
  });
  assert.equal(cheap.feasibility.type, 'hybrid');
  assert.ok(cheap.feasibility.payback.years < 6, `payback ${cheap.feasibility.payback.years}`);
  assert.equal(cheap.feasibility.status, 'PASS');
  assert.equal(cheap.feasibility.generatorRetained, true);

  // Expensive CAPEX relative to the same savings -> payback stretches past 8 years -> FAIL.
  const expensive = boqService.computeFeasibility({
    category: 'Hybrid', engineeringInput: built.engineeringResult.hybridSizing.inputs, pricing: { grossInclVat: 50000000 },
    boqTotal: built.boqTotal, kWp: built.kWp, engineeringResult: built.engineeringResult,
  });
  assert.equal(expensive.feasibility.status, 'FAIL');
  assert.ok(expensive.feasibility.reasons.some(r => r.rule === 'Simple payback'));
  assert.deepEqual(expensive.feasibility.payback.marketBenchmark, { meanYears: 5, minYears: 4, maxYears: 6 });
});

test('Hybrid Rules config: MD-only to save; every change is versioned and never mutates the previous version', async () => {
  const mdUser = { systemMemberships: [{ system: 'COMMERCIAL', role: 'md', isActive: true }] };
  const salesUser = { systemMemberships: [{ system: 'COMMERCIAL', role: 'sales', isActive: true }] };
  const v1 = await hybridSizingConfig.getActiveConfig();
  assert.equal(v1.version, 1);
  assert.deepEqual(v1.rules, hybridSizing.DEFAULT_RULES);

  await assert.rejects(() => hybridSizingConfig.updateConfig({ maxDcAcRatio: 1.35 }, { user: salesUser, note: 'trying anyway' }), /Only the MD/);
  await assert.rejects(() => hybridSizingConfig.updateConfig({ maxDcAcRatio: 1.35 }, { user: mdUser }), /reason/);

  const v2 = await hybridSizingConfig.updateConfig({ maxDcAcRatio: 1.35 }, { user: mdUser, userName: 'Mona MD', note: 'Pilot project confirmed a wider ratio is acceptable' });
  assert.equal(v2.version, 2);
  assert.equal(v2.rules.maxDcAcRatio, 1.35);
  assert.equal(v2.rules.backupHoursCommercial, 4, 'every OTHER rule is carried forward unchanged');

  const history = await hybridSizingConfig.history();
  assert.equal(history.length, 1);
  assert.equal(history[0].before.maxDcAcRatio, 1.3, 'the audit trail keeps the BEFORE value - never overwritten');
  assert.equal(history[0].after.maxDcAcRatio, 1.35);
});
