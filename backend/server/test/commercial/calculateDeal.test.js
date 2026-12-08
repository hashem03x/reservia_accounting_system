const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// MD Project Sandbox / Public Project Estimator (Deal Engine simulation features, 8 Dec 2026) -
// Phase 2 (Shared Calculation Core). `revisionService.js#calculateDeal` is the one function both
// the MD Sandbox and the Public Estimator will call - a thin wrapper around the SAME
// `computeAndSave` a real project's createRevision/recomputeCurrentRevision already use, given a
// plain {category, country, region} object instead of a real, saved CommercialProject. This test
// proves that wrapper actually produces an IDENTICAL calculation to a real revision for identical
// inputs - the whole point of "one shared calculation core, never a second implementation."
// Needs a real database (Price Book, Rates Matrix, Pricing Config) - self-skips without
// TEST_DB_URI, like every other DB-backed suite in this repo. No transactions anywhere in this
// path (confirmed by reading revisionService.js), so a plain standalone Mongo is enough.

const DB_URI = process.env.TEST_DB_URI;
const RUN = !!DB_URI;
const maybeTest = RUN ? test : test.skip;

let MaterialItem, RatesConfig, User, CommercialProject, CommercialRevision, PricingConfig, revisionService, ratesMatrix;
const REGION = 'Cairo - 10th of Ramadan';

before(async () => {
  if (!RUN) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  MaterialItem = require('../../models/commercial/materialItemModel');
  RatesConfig = require('../../models/commercial/ratesConfigModel');
  User = require('../../models/userModel');
  CommercialProject = require('../../models/commercial/commercialProjectModel');
  CommercialRevision = require('../../models/commercial/commercialRevisionModel');
  PricingConfig = require('../../models/commercial/pricingConfigModel');
  revisionService = require('../../services/commercial/revisionService');
  ratesMatrix = require('../../services/commercial/ratesMatrix');
  await Promise.all([MaterialItem, RatesConfig, User, CommercialProject, CommercialRevision, PricingConfig, PricingConfig.Audit].map(m => m.init()));
});

after(async () => {
  if (!RUN) return;
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  if (!RUN) return;
  const names = (await mongoose.connection.db.listCollections().toArray()).map(c => c.name);
  await Promise.all(names.map(n => mongoose.connection.collection(n).deleteMany({})));
});

// The full mandatory Hybrid input set (hybridLifecycle.test.js#HYBRID_MANDATORY_INPUTS) - quantities
// are sized by hybridSizingEngine.js from these, never typed, so a partial input set (just the
// equipment keys) is rejected by assertHybridInputs before the engine ever runs.
const HYBRID_MANDATORY_INPUTS = {
  dailyEnergyKwh: 100, peakLoadKw: 15, dataSource: 'Bills', criticalLoadKw: 9, nightSharePct: 30, siteType: 'Commercial site',
  dieselPriceEgpPerLitre: 20, generatorLitresPerKwh: 0.3, generatorSizeKva: 20, availableAreaM2: 1000,
};

/** A small Hybrid Price Book, the same shape as supplierDiscountIntegration.test.js#seedProject. */
async function seedCatalog(code) {
  await RatesConfig.create(ratesMatrix.referenceMatrix('Egypt'));
  const NOW = new Date();
  const mk = (category, brand, model, unitPrice, attrs) => MaterialItem.create({ category, brand, model, spec: '', unit: 'pcs', unitPrice, attrs, sourceWorkbook: 't', sourceSheet: 't', key: `${brand} | ${model} | ${code}`, effectiveDate: NOW, referenceCheckedAt: NOW });
  const inverter = await mk('Hybrid Inverter', 'Deye', 'SUN-12K-SG04LP3', 85000, { ratedKw: 12 });
  const battery = await mk('Lithium Batteries', 'Pylontech', 'US5000', 42000, { voltageV: 48, capacityAh: 100, ratedDischargeKw: 4.8 });
  return { input: { ...HYBRID_MANDATORY_INPUTS, hybridInverterKey: inverter.key, batteryKey: battery.key } };
}

maybeTest('calculateDeal produces an identical calculation to a real revision for identical inputs', async () => {
  await PricingConfig.create({ key: 'default', version: 1, pricingMethod: 'gp', levers: { overheadPct: 0.34, contingencyPct: 0.02, profitPct: 0.1, salesBonusPct: 0.08, engineeringIncentivePct: 0.02, categoryAdditionPct: 0, discountPct: 0, supplierDiscountPct: 0.05 }, salesLimits: { categoryAdditionDefaultPct: 0 }, note: 'seed' });
  const { input } = await seedCatalog('CONSIST');

  // The real path: a real project, a real revision, real persistence.
  const customer = await User.create({ name: 'Real Customer', email: `real.${Date.now()}@reservia.test`, password: 'x', type: 'online' });
  const project = await CommercialProject.create({ projectCode: 'HYB-800001', name: 'Real Hybrid Villa', customer: customer._id, country: 'Egypt', region: REGION, category: 'Hybrid', dealNumber: 'DEAL-HYB-800001' });
  const revision = await revisionService.createRevision(project._id, input, {});

  // The sandbox/estimator path: no project, no revision, nothing saved.
  const simulated = await revisionService.calculateDeal({ category: 'Hybrid', country: 'Egypt', region: REGION, engineeringInput: input });

  // The core numbers must match exactly - this is the entire point of sharing one calculation core.
  assert.equal(simulated.boqTotal, revision.boqTotal, 'BOQ total matches');
  assert.equal(simulated.pricing.netExclVat, revision.pricing.netExclVat, 'net selling price matches');
  assert.equal(simulated.pricing.grossInclVat, revision.pricing.grossInclVat, 'gross selling price matches');
  assert.equal(simulated.pricing.cogs, revision.pricing.cogs, 'COGS matches');
  assert.equal(simulated.pricing.grossProfit, revision.pricing.grossProfit, 'gross profit matches');
  assert.equal(simulated.pricing.grossProfitPct, revision.pricing.grossProfitPct, 'gross margin matches');
  assert.equal(simulated.boqLines.length, revision.boqLines.length, 'same number of BOQ lines');
  assert.deepEqual(simulated.boqLines.map(l => l.component).sort(), revision.boqLines.toObject().map(l => l.component).sort(), 'same BOQ line components');
  assert.ok(simulated.feasibility, 'feasibility is computed, same as a real revision');

  // And nothing from the sandbox/estimator call touched the database at all.
  assert.equal(await CommercialProject.countDocuments(), 1, 'still only the one real project');
  assert.equal(await CommercialRevision.countDocuments(), 1, 'still only the one real revision');
});

maybeTest('calculateDeal: an unconfigured country (no VAT rate) throws clearly, exactly like a real revision would', async () => {
  await PricingConfig.create({ key: 'default', version: 1, pricingMethod: 'gp', levers: { overheadPct: 0.34, contingencyPct: 0.02, profitPct: 0.1, salesBonusPct: 0.08, engineeringIncentivePct: 0.02, categoryAdditionPct: 0, discountPct: 0, supplierDiscountPct: 0 }, note: 'seed' });
  const { input } = await seedCatalog('NOVAT');
  await assert.rejects(
    () => revisionService.calculateDeal({ category: 'Hybrid', country: 'Not A Real Country', region: REGION, engineeringInput: input }),
    /not a Deal Engine country|VAT/i
  );
});
