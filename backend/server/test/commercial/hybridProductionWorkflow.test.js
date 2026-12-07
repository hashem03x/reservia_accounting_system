const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// Hybrid Deal Engine completion (6 Dec 2026): project-specific Hybrid Sizing and Feasibility Rules
// (inheritance, versioning, MD-only, audit), automatic cheapest-valid battery/inverter selection
// wired into the REAL production boqService.buildBoq/revisionService.createRevision workflow (never
// just the pure engine), and the full end-to-end production sequence. Local standalone MongoDB (no
// transactions needed for the config/selection paths; createRevision's own transaction needs a
// replica set, so TEST_DB_URI should point at one for the full-workflow tests - they self-skip
// without it).

const DB_URI = process.env.TEST_DB_URI || 'mongodb://127.0.0.1:27017/reversia_test_hybrid_production_workflow';
if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(DB_URI)) throw new Error(`Refusing to run against a non-local database: ${DB_URI}`);
const RUN_FULL = !!process.env.TEST_DB_URI; // createRevision uses a session/transaction - needs a real replica set.
const maybeTest = RUN_FULL ? test : test.skip;

let MaterialItem, RatesConfig, User, CommercialProject, boqService, hybridSizing, hybridSizingConfig, ratesMatrix, revisionService;

before(async () => {
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  MaterialItem = require('../../models/commercial/materialItemModel');
  RatesConfig = require('../../models/commercial/ratesConfigModel');
  User = require('../../models/userModel');
  CommercialProject = require('../../models/commercial/commercialProjectModel');
  require('../../models/commercial/commercialRevisionModel');
  boqService = require('../../services/commercial/boqService');
  hybridSizing = require('../../services/commercial/hybridSizingEngine');
  hybridSizingConfig = require('../../services/commercial/hybridSizingConfigService');
  ratesMatrix = require('../../services/commercial/ratesMatrix');
  revisionService = require('../../services/commercial/revisionService');
  await Promise.all([MaterialItem.init(), User.init(), CommercialProject.init()]);
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  const names = (await mongoose.connection.db.listCollections().toArray()).map(c => c.name);
  await Promise.all(names.map(n => mongoose.connection.collection(n).deleteMany({})));
  await RatesConfig.create(ratesMatrix.referenceMatrix('Egypt'));
});

let seq = 0;
const material = (category, brand, model, unitPrice, attrs = {}, extra = {}) => {
  seq++;
  return MaterialItem.create({ category, brand, model, spec: '', unit: 'pcs', unitPrice, attrs, sourceWorkbook: 'test', sourceSheet: 'test', key: `${brand} | ${model} | ${seq}`, ...extra });
};
const mkUser = (role) => {
  seq++;
  return User.create({ name: `Test ${role || 'user'} ${seq}`, email: `hyb.prod.${seq}@reservia.test`, password: 'x', type: 'online', role: 'operator', systemMemberships: role ? [{ system: 'COMMERCIAL', role, isActive: true }] : [] });
};
const REGION = 'Cairo - 10th of Ramadan'; // a real Rates Matrix region (installationRatesByRegion), matching the other Hybrid test files' convention.
const mkProject = async (extra = {}) => {
  seq++;
  const customer = await User.create({ name: `Cust ${seq}`, email: `cust.hyb.${seq}@reservia.test`, password: 'x', type: 'online' });
  return CommercialProject.create({ projectCode: `HYB-PW-${seq}`, name: `Hybrid Prod Workflow ${seq}`, customer: customer._id, country: 'Egypt', region: REGION, category: 'Hybrid', dealNumber: `DEAL-HYB-PW-${seq}`, ...extra });
};

const MANDATORY_EI = {
  dailyEnergyKwh: 100, peakLoadKw: 15, dataSource: 'Bills', criticalLoadKw: 9, nightSharePct: 30, siteType: 'Commercial site',
  dieselPriceEgpPerLitre: 20, generatorLitresPerKwh: 0.3, generatorSizeKva: 20, availableAreaM2: 1000,
};

/* ============================= Project-specific Hybrid Rules ============================= */

test('Project config: global defaults are inherited when no project override exists', async () => {
  const project = await mkProject();
  const effective = await hybridSizingConfig.getEffectiveConfig(project._id);
  assert.deepEqual(effective.rules, hybridSizing.DEFAULT_RULES);
  assert.equal(effective.scope.overrides.length, 0);
});

test('Project config: an override takes precedence for THIS project only; other projects and the global record are untouched', async () => {
  const projectA = await mkProject();
  const projectB = await mkProject();
  const md = await mkUser('md');
  await hybridSizingConfig.updateProjectConfig(projectA._id, { maxDcAcRatio: 1.4 }, { user: md, userId: md._id, userName: md.name, note: 'Pilot approved a wider ratio for this one site' });

  const effectiveA = await hybridSizingConfig.getEffectiveConfig(projectA._id);
  assert.equal(effectiveA.rules.maxDcAcRatio, 1.4);
  assert.equal(effectiveA.rules.backupHoursCommercial, 4, 'every other rule still inherits the global default');

  const effectiveB = await hybridSizingConfig.getEffectiveConfig(projectB._id);
  assert.equal(effectiveB.rules.maxDcAcRatio, 1.3, 'project B never sees project A\'s override');

  const global = await hybridSizingConfig.getActiveConfig();
  assert.equal(global.rules.maxDcAcRatio, 1.3, 'the global record itself is untouched');
});

test('Project config: a later global change reaches a project WITHOUT an override, but never overwrites a project that DOES have one', async () => {
  const withOverride = await mkProject();
  const withoutOverride = await mkProject();
  const md = await mkUser('md');
  await hybridSizingConfig.updateProjectConfig(withOverride._id, { backupHoursCommercial: 6 }, { user: md, userId: md._id, userName: md.name, note: 'Site-specific backup requirement' });

  await hybridSizingConfig.updateConfig({ backupHoursCommercial: 5 }, { user: md, userId: md._id, userName: md.name, note: 'Revised company-wide commercial default' });

  const effectiveWith = await hybridSizingConfig.getEffectiveConfig(withOverride._id);
  assert.equal(effectiveWith.rules.backupHoursCommercial, 6, 'the project\'s own override is never overwritten by a later global change');

  const effectiveWithout = await hybridSizingConfig.getEffectiveConfig(withoutOverride._id);
  assert.equal(effectiveWithout.rules.backupHoursCommercial, 5, 'a project with no override picks up the new global value for future calculations');
});

test('Project config: only the MD can modify project rules - backend-enforced, not a frontend-only restriction', async () => {
  const project = await mkProject();
  const sales = await mkUser('sales');
  const commercialDirector = await mkUser('commercial_director');
  await assert.rejects(() => hybridSizingConfig.updateProjectConfig(project._id, { maxDcAcRatio: 1.4 }, { user: sales, userId: sales._id, userName: sales.name, note: 'trying anyway' }), /Only the MD/);
  await assert.rejects(() => hybridSizingConfig.updateProjectConfig(project._id, { maxDcAcRatio: 1.4 }, { user: commercialDirector, userId: commercialDirector._id, userName: commercialDirector.name, note: 'trying anyway' }), /Only the MD/);
  await assert.rejects(() => hybridSizingConfig.resetProjectConfig(project._id, { user: sales, userId: sales._id, userName: sales.name, note: 'trying anyway', ruleKeys: ['maxDcAcRatio'] }), /Only the MD/);
});

test('Project config: every change records project id, before/after values, who, when, reason and version - and versions are never skipped or reused', async () => {
  const project = await mkProject();
  const md = await mkUser('md');
  await hybridSizingConfig.updateProjectConfig(project._id, { maxDcAcRatio: 1.4 }, { user: md, userId: md._id, userName: md.name, note: 'First override' });
  await hybridSizingConfig.updateProjectConfig(project._id, { paybackPassYears: 7 }, { user: md, userId: md._id, userName: md.name, note: 'Second override' });

  const history = await hybridSizingConfig.getProjectHistory(project._id);
  assert.equal(history.length, 2);
  assert.deepEqual(history.map(h => h.version), [2, 1]); // newest first, no gaps
  assert.equal(history[0].note, 'Second override');
  assert.equal(history[0].changedByName, md.name);
  assert.ok(history[0].changedAt || history[0].createdAt);
  assert.equal(history[1].after.changed[0], 'maxDcAcRatio');

  const view = await hybridSizingConfig.getProjectConfigView(project._id);
  assert.equal(view.overrides.length, 2);
  const ratio = view.overrides.find(o => o.key === 'maxDcAcRatio');
  assert.equal(ratio.value, 1.4);
  assert.equal(ratio.globalValue, 1.3, 'the global value is shown alongside the override for comparison');
});

/* ============================= Automatic battery/inverter selection, wired into production ============================= */

test('Production workflow: boqService.buildBoq auto-selects the cheapest VALID battery among several real candidates - rejects a cheaper-but-invalid or a pricier-but-valid alternative', async () => {
  const cheapButInvalid = await material('Lithium Batteries', 'Cheap', 'NoSpecs', 10000); // no capacity/discharge data at all
  const pricierValid = await material('Lithium Batteries', 'Pricier', 'Valid200', 90000, { voltageV: 48, capacityAh: 200, ratedDischargeKw: 20, dodPct: 80 });
  const cheapestValid = await material('Lithium Batteries', 'Cheapest', 'Valid100', 42000, { voltageV: 48, capacityAh: 100, ratedDischargeKw: 15, dodPct: 80 });
  const inverter = await material('Hybrid Inverter', 'Deye', 'SUN-40K', 85000, { ratedKw: 40 });

  const built = await boqService.buildBoq({
    category: 'Hybrid',
    engineeringInput: { ...MANDATORY_EI, hybridInverterKey: inverter.key }, // no batteryKey - auto-select
    country: 'Egypt', region: 'Cairo',
  });
  assert.equal(built.engineeringResult.battery.key, cheapestValid.key, `expected the cheapest VALID battery, got ${built.engineeringResult.battery.key}`);
  assert.equal(built.engineeringResult.battery.selectionMethod, 'auto');
  assert.notEqual(built.engineeringResult.battery.key, cheapButInvalid.key, 'the invalid (no technical data) candidate must never be selected just for being cheap');
  assert.notEqual(built.engineeringResult.battery.key, pricierValid.key, 'a pricier valid alternative must lose to a cheaper valid one');
});

test('Production workflow: cheapest UNIT price does not determine the cheapest TOTAL configuration - a candidate needing many more units can cost more overall', async () => {
  // Nameplate requirement ~45 kWh, critical load 9 kW (MANDATORY_EI criticalLoadKw=9, backup 4h -> usable 36kWh, dod 80% -> nameplate 45kWh).
  // smallUnit: 1000/unit, 5 kWh/unit -> needs 9 units -> 9,000 total.
  // bigUnit: 7000/unit, 50 kWh/unit -> needs 1 unit -> 7,000 total - CHEAPER overall despite the higher unit price.
  const smallUnit = await material('Lithium Batteries', 'Small', 'Cheap5kWh', 1000, { voltageV: 48, capacityAh: 104.2, ratedDischargeKw: 15, dodPct: 80 }); // ~5 kWh/unit
  const bigUnit = await material('Lithium Batteries', 'Big', 'Pricier50kWh', 7000, { voltageV: 48, capacityAh: 1042, ratedDischargeKw: 15, dodPct: 80 }); // ~50 kWh/unit
  const inverter = await material('Hybrid Inverter', 'Deye', 'SUN-40K', 85000, { ratedKw: 40 });

  const built = await boqService.buildBoq({ category: 'Hybrid', engineeringInput: { ...MANDATORY_EI, hybridInverterKey: inverter.key }, country: 'Egypt', region: 'Cairo' });
  assert.equal(built.engineeringResult.battery.key, bigUnit.key, `expected the cheaper TOTAL configuration (bigUnit), got ${built.engineeringResult.battery.key} - cheapest unit price must never win on its own`);
  const batteryLine = built.lines.find(l => l.component === 'Lithium Battery');
  assert.equal(batteryLine.qty, 1);
  assert.equal(batteryLine.total, 7000);
});

test('Production workflow: DoD fallback (80% default) is applied per real candidate when its own technical data has none, and changes which battery is cheapest', async () => {
  // noDod: no dodPct -> falls back to 80% -> nameplate 45kWh -> needs ceil(45/40)=2 units -> 2 x 40000 = 80000.
  // withDod: dodPct 95% (less derating needed) -> nameplate 36/0.95=37.9kWh -> needs ceil(37.9/40)=1 unit -> 40000. Cheaper.
  const noDod = await material('Lithium Batteries', 'NoDod', 'Model1', 40000, { voltageV: 48, capacityAh: 833, ratedDischargeKw: 15 }); // ~40 kWh/unit, no dodPct
  const withDod = await material('Lithium Batteries', 'WithDod', 'Model2', 41000, { voltageV: 48, capacityAh: 833, ratedDischargeKw: 15, dodPct: 95 });
  const inverter = await material('Hybrid Inverter', 'Deye', 'SUN-40K', 85000, { ratedKw: 40 });

  const built = await boqService.buildBoq({ category: 'Hybrid', engineeringInput: { ...MANDATORY_EI, hybridInverterKey: inverter.key }, country: 'Egypt', region: 'Cairo' });
  assert.equal(built.engineeringResult.battery.key, withDod.key, 'the battery with its OWN higher DoD needs fewer units and wins on total cost, even at a higher unit price');
  assert.equal(built.engineeringResult.battery.dodFromBatteryData, true);
});

test('Production workflow: no technically valid AND commercially priced battery -> a clear error naming the requirement, nothing created', async () => {
  await material('Lithium Batteries', 'NoPrice', 'Model1', 0, { voltageV: 48, capacityAh: 100, ratedDischargeKw: 15 }); // no valid price
  await material('Lithium Batteries', 'NoSpecs', 'Model2', 40000); // no technical data
  const inverter = await material('Hybrid Inverter', 'Deye', 'SUN-40K', 85000, { ratedKw: 40 });

  await assert.rejects(
    () => boqService.buildBoq({ category: 'Hybrid', engineeringInput: { ...MANDATORY_EI, hybridInverterKey: inverter.key }, country: 'Egypt', region: 'Cairo' }),
    err => {
      assert.match(err.message, /No lithium battery in the Price Book can meet/);
      assert.match(err.message, /usable capacity/);
      return true;
    }
  );
  assert.equal(await mongoose.connection.collection('commercialrevisions').countDocuments({}), 0, 'nothing was ever created from a failed selection');
});

test('Production workflow: hybrid inverter auto-selection picks the cheapest valid TOTAL configuration, not the lowest unit price, and the selected combined capacity (never the bare minimum) is actually used for PV allocation', async () => {
  // criticalLoadKw 9 -> minKw = 9 x 1.25 = 11.25.
  // smallCheaperPerKw: 3 kW/unit needs ceil(11.25/3)=4 units @ 3,000 = 12,000 total.
  // bigger: 40 kW/unit needs 1 unit @ 10,000 = 10,000 total - CHEAPER overall despite the higher unit price.
  const smallCheaperPerKw = await material('Hybrid Inverter', 'Small', 'Model1', 3000, { ratedKw: 3 });
  const bigger = await material('Hybrid Inverter', 'Bigger', 'Model2', 10000, { ratedKw: 40 });
  const battery = await material('Lithium Batteries', 'Pylontech', 'US5000', 42000, { voltageV: 48, capacityAh: 100, ratedDischargeKw: 15, dodPct: 80 });

  // A bigger dailyEnergyKwh pushes the required PV past what the WRONG "bare minimum" (11.25 kW x
  // 1.3 = 14.625 kWp cap) could allocate, so this test can tell "used the actual 40kW selection"
  // apart from "used the 11.25kW minimum by mistake" - daytime 210 + usable 36 = 246 kWh / 4.75 = 51.8 kWp.
  const ei = { ...MANDATORY_EI, dailyEnergyKwh: 300, batteryKey: battery.key };
  const built = await boqService.buildBoq({ category: 'Hybrid', engineeringInput: ei, country: 'Egypt', region: 'Cairo' });
  assert.equal(built.engineeringResult.inverter.key, bigger.key, `expected the cheaper TOTAL configuration, got ${built.engineeringResult.inverter.key}`);
  assert.equal(built.engineeringResult.inverter.qty, 1);
  assert.equal(built.engineeringResult.inverter.totalCost, 10000);
  const pv = built.engineeringResult.hybridSizing.pv;
  assert.ok(pv.hybridPvKwp > 20, `the hybrid-side PV allocation (${pv.hybridPvKwp} kWp) must reflect the ACTUAL selected 40kW capacity (cap 52 kWp) - the wrong 11.25kW minimum would cap it at only 14.625 kWp`);
  assert.ok(pv.hybridPvKwp <= 40 * 1.3 + 1e-6);
  assert.ok(pv.dcAcRatio <= 1.3 + 1e-6);
});

test('Production workflow: no technically valid hybrid inverter -> a clear error, nothing created', async () => {
  await material('Hybrid Inverter', 'Broken', 'Model1', 85000, { ratedKw: 0 }); // no usable rating
  const battery = await material('Lithium Batteries', 'Pylontech', 'US5000', 42000, { voltageV: 48, capacityAh: 100, ratedDischargeKw: 15, dodPct: 80 });
  await assert.rejects(
    () => boqService.buildBoq({ category: 'Hybrid', engineeringInput: { ...MANDATORY_EI, batteryKey: battery.key }, country: 'Egypt', region: 'Cairo' }),
    /No hybrid inverter in the Price Book can meet/
  );
});

/* ============================= Full end-to-end production sequence (section 6) ============================= */

maybeTest('Full production workflow: create project -> project-specific config override -> engineering inputs -> auto-select battery AND inverter -> PV allocation -> BOQ -> COGS -> feasibility -> revision, with everything preserved', async () => {
  const project = await mkProject();
  const md = await mkUser('md');
  // Step 2: a project-specific override (wider DC/AC ratio approved for this one site).
  await hybridSizingConfig.updateProjectConfig(project._id, { maxDcAcRatio: 1.4 }, { user: md, userId: md._id, userName: md.name, note: 'Pilot site approval' });

  // Price Book: multiple real candidates for battery and inverter, so auto-selection has a genuine choice.
  const battery = await material('Lithium Batteries', 'Pylontech', 'US5000', 42000, { voltageV: 48, capacityAh: 100, ratedDischargeKw: 15, dodPct: 80 });
  await material('Lithium Batteries', 'PricierBattery', 'AltModel', 90000, { voltageV: 48, capacityAh: 200, ratedDischargeKw: 20, dodPct: 80 });
  const inverter = await material('Hybrid Inverter', 'Deye', 'SUN-40K', 85000, { ratedKw: 40 });
  await material('Hybrid Inverter', 'PricierInverter', 'AltModel', 150000, { ratedKw: 50 });
  const pvModule = await material('PV Modules', 'JA Solar', 'JAM72S30', 5000, { pmaxW: 550 });

  const revision = await revisionService.createRevision(project._id, {
    ...MANDATORY_EI, pvModuleKey: pvModule.key, // battery/inverter NOT pinned - automatic selection
  }, { userId: md._id });

  // Steps 4-7: battery and inverter were auto-selected and sized.
  const hs = revision.engineeringResult.hybridSizing;
  assert.equal(revision.engineeringResult.battery.key, battery.key, 'the cheaper valid battery was auto-selected');
  assert.equal(revision.engineeringResult.battery.selectionMethod, 'auto');
  assert.equal(revision.engineeringResult.inverter.key, inverter.key, 'the cheaper valid inverter was auto-selected');
  assert.equal(revision.engineeringResult.inverter.selectionMethod, 'auto');
  // Step 8-9: PV allocation used the project's OWN overridden ratio (1.4), not the global 1.3.
  assert.equal(hs.rules.maxDcAcRatio, 1.4);
  assert.ok(hs.pv.hybridPvKwp <= 40 * 1.4 + 1e-6);
  // Step 10: BOQ contains the automatically selected products with real quantities and prices.
  const batteryLine = revision.boqLines.find(l => l.component === 'Lithium Battery');
  const inverterLine = revision.boqLines.find(l => l.component === 'Hybrid Inverter');
  assert.equal(batteryLine.materialItemKey, battery.key);
  assert.equal(inverterLine.materialItemKey, inverter.key);
  assert.ok(batteryLine.total > 0 && inverterLine.total > 0);
  // Step 11-12: COGS and feasibility are computed from the real selected configuration.
  const costed = revision.boqLines.reduce((s, l) => s + (l.total || 0), 0);
  assert.equal(Math.round(revision.pricing.cogs), Math.round(costed));
  assert.equal(revision.feasibility?.type, 'hybrid');
  assert.ok(['PASS', 'PASS WITH FLAG', 'FAIL'].includes(revision.feasibility.status));
  // Step 13-14: the exact effective configuration (global version + project override) is snapshotted
  // on the revision - never re-derived from the live configuration later.
  assert.equal(hs.projectConfigVersion, 1);
  assert.deepEqual(hs.overriddenRules, ['maxDcAcRatio']);

  // A later global OR project change must never alter this already-saved revision.
  await hybridSizingConfig.updateConfig({ paybackPassYears: 3 }, { user: md, userId: md._id, userName: md.name, note: 'Tightened company-wide payback policy' });
  const reloaded = await mongoose.connection.collection('commercialrevisions').findOne({ _id: revision._id });
  assert.equal(reloaded.engineeringResult.hybridSizing.rules.paybackPassYears, 6, 'the SAVED revision keeps the rule value it was actually sized with, untouched by the later global change');
});
