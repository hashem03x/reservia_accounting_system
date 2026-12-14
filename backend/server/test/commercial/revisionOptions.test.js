const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// Deal Engine Change Request DE-CR-OPT-01 (14 Dec 2026), Part 1 - multiple proposal options (A/B/C)
// inside one revision. Fixture pattern copied from calculateDeal.test.js (Hybrid category - the
// smallest real Price Book + engine combination already proven to work against this local DB).
// Self-skips without TEST_DB_URI, like every other DB-backed suite in this repo. No transactions
// anywhere in this path, so a plain standalone Mongo is enough.

const DB_URI = process.env.TEST_DB_URI;
const RUN = !!DB_URI;
const maybeTest = RUN ? test : test.skip;

let MaterialItem, RatesConfig, User, CommercialProject, CommercialRevision, PricingConfig, revisionService, revisionOptions, approvalService, approvalFingerprint, ratesMatrix;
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
  revisionOptions = require('../../services/commercial/revisionOptions');
  approvalService = require('../../services/commercial/approvalService');
  approvalFingerprint = require('../../utils/commercial/approvalFingerprint');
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

const HYBRID_MANDATORY_INPUTS = {
  dailyEnergyKwh: 100, peakLoadKw: 15, dataSource: 'Bills', criticalLoadKw: 9, nightSharePct: 30, siteType: 'Commercial site',
  dieselPriceEgpPerLitre: 20, generatorLitresPerKwh: 0.3, generatorSizeKva: 20, availableAreaM2: 1000,
};

async function seedCatalog(code) {
  await RatesConfig.create(ratesMatrix.referenceMatrix('Egypt'));
  const NOW = new Date();
  const mk = (category, brand, model, unitPrice, attrs) => MaterialItem.create({ category, brand, model, spec: '', unit: 'pcs', unitPrice, attrs, sourceWorkbook: 't', sourceSheet: 't', key: `${brand} | ${model} | ${code}`, effectiveDate: NOW, referenceCheckedAt: NOW });
  const inverter = await mk('Hybrid Inverter', 'Deye', 'SUN-12K-SG04LP3', 85000, { ratedKw: 12 });
  const battery = await mk('Lithium Batteries', 'Pylontech', 'US5000', 42000, { voltageV: 48, capacityAh: 100, ratedDischargeKw: 4.8 });
  return { input: { ...HYBRID_MANDATORY_INPUTS, hybridInverterKey: inverter.key, batteryKey: battery.key } };
}

async function seedProject(code) {
  await PricingConfig.create({ key: 'default', version: 1, pricingMethod: 'gp', levers: { overheadPct: 0.34, contingencyPct: 0.02, profitPct: 0.1, salesBonusPct: 0.08, engineeringIncentivePct: 0.02, categoryAdditionPct: 0, discountPct: 0, supplierDiscountPct: 0 }, salesLimits: { categoryAdditionDefaultPct: 0 }, note: 'seed' });
  const { input } = await seedCatalog(code);
  const customer = await User.create({ name: 'Option Test Customer', email: `opt.${code}.${Date.now()}@reservia.test`, password: 'x', type: 'online' });
  const project = await CommercialProject.create({ projectCode: `HYB-${code}`, name: 'Option Test Hybrid', customer: customer._id, country: 'Egypt', region: REGION, category: 'Hybrid', dealNumber: `DEAL-HYB-${code}` });
  const revision = await revisionService.createRevision(project._id, input, {});
  return { project, revision, input };
}

maybeTest('a single-option (legacy) revision is completely unaffected: getOptions synthesizes one option, no `options` field is written', async () => {
  const { revision } = await seedProject('100001');
  assert.equal(revision.options.length, 0, 'the schema array default - nothing was ever started');
  assert.equal(revision.optionSetActive, false);
  const opts = revisionOptions.getOptions(revision);
  assert.equal(opts.length, 1);
  assert.equal(opts[0].key, 'A');
  assert.equal(opts[0].boqTotal, revision.boqTotal, 'the synthesized option mirrors the legacy top-level fields exactly');
  assert.equal(opts[0].pricing.netExclVat, revision.pricing.netExclVat);
});

maybeTest('duplicating Option A to create Option B: independent copy, same data at the moment of duplication', async () => {
  const { revision } = await seedProject('100002');
  const { revision: updated, option: b } = await revisionService.addOption(revision._id, { fromKey: 'A', name: 'Recommended' });
  assert.equal(updated.options.length, 2);
  assert.equal(updated.optionSetActive, true);
  assert.equal(b.key, 'B');
  assert.equal(b.name, 'Recommended');
  assert.equal(b.isRecommended, false, 'only one option starts Recommended (A, set when the set began)');
  assert.equal(updated.options.find(o => o.key === 'A').isRecommended, true);
  assert.equal(b.boqTotal, updated.options.find(o => o.key === 'A').boqTotal, 'B starts as an exact copy of A');
  assert.equal(b.pricing.netExclVat, updated.options.find(o => o.key === 'A').pricing.netExclVat);
});

maybeTest('modifying Option B\'s engineering input never changes Option A (or C) - independent BOQ, pricing and feasibility', async () => {
  const { revision, input } = await seedProject('100003');
  await revisionService.addOption(revision._id, { fromKey: 'A', name: 'Recommended' });
  await revisionService.addOption(revision._id, { fromKey: 'A', name: 'Plus' });

  const before = await CommercialRevision.findById(revision._id);
  const [aBefore, bBefore, cBefore] = ['A', 'B', 'C'].map(k => revisionOptions.getOption(before, k));

  // Double the load on Option B only - a materially different Hybrid sizing (more battery/inverter capacity).
  const biggerInput = { ...input, dailyEnergyKwh: 220, peakLoadKw: 30, criticalLoadKw: 18 };
  const updated = await revisionService.recomputeOption(revision._id, 'B', biggerInput, {});

  const aAfter = revisionOptions.getOption(updated, 'A');
  const bAfter = revisionOptions.getOption(updated, 'B');
  const cAfter = revisionOptions.getOption(updated, 'C');

  // A and C: byte-identical to before - B's recompute never touched them.
  assert.equal(aAfter.boqTotal, aBefore.boqTotal, 'Option A BOQ total unchanged');
  assert.equal(aAfter.pricing.netExclVat, aBefore.pricing.netExclVat, 'Option A price unchanged');
  assert.deepEqual(aAfter.engineeringInput, aBefore.engineeringInput, 'Option A engineering input unchanged');
  assert.equal(cAfter.boqTotal, cBefore.boqTotal, 'Option C BOQ total unchanged');
  assert.equal(cAfter.pricing.netExclVat, cBefore.pricing.netExclVat, 'Option C price unchanged');

  // B: genuinely recalculated with the new input - different from what it started as (a copy of A).
  assert.equal(bAfter.engineeringInput.dailyEnergyKwh, 220);
  assert.notEqual(bAfter.boqTotal, bBefore.boqTotal, 'Option B BOQ total changed after its own recompute');
  assert.ok(bAfter.feasibility, 'Option B has its own independently computed feasibility');
});

maybeTest('the shared approval tier uses the LOWEST GP% across all live options', async () => {
  const { revision, input } = await seedProject('100004');
  await revisionService.addOption(revision._id, { fromKey: 'A', name: 'Recommended' });
  let current = await CommercialRevision.findById(revision._id);

  // Force Option B's category addition/markup down via a direct, deterministic pricing override on
  // the option itself (bypassing the engine) so its GP% is unambiguously lower than A's.
  const bIdx = current.options.findIndex(o => o.key === 'B');
  current.options[bIdx].pricing.cogs = current.options[bIdx].pricing.netExclVat * 0.97; // near break-even -> low GP%
  current.options[bIdx].pricing.grossProfit = current.options[bIdx].pricing.netExclVat - current.options[bIdx].pricing.cogs;
  current.options[bIdx].pricing.grossProfitPct = current.options[bIdx].pricing.grossProfit / current.options[bIdx].pricing.netExclVat;
  current.markModified('options');
  await current.save();
  current = await CommercialRevision.findById(revision._id);

  const aGp = current.options.find(o => o.key === 'A').pricing.grossProfitPct;
  const bGp = current.options.find(o => o.key === 'B').pricing.grossProfitPct;
  assert.ok(bGp < aGp, 'the test setup really did make B the lower-GP option');
  assert.equal(approvalService.gpPctOf(current), Math.min(aGp, bGp), 'gpPctOf reports the minimum across options, not Option A alone');
});

maybeTest('MD sign-off is required when ANY option exceeds the EGP 1.5M net threshold, not only the option being viewed', async () => {
  const { revision } = await seedProject('100005');
  await revisionService.addOption(revision._id, { fromKey: 'A', name: 'Recommended' });
  let current = await CommercialRevision.findById(revision._id);
  assert.ok((current.options[0].pricing.netExclVat || 0) < 1500000, 'sanity: the seeded deal starts well under the MD threshold');

  const bIdx = current.options.findIndex(o => o.key === 'B');
  current.options[bIdx].pricing.netExclVat = 2000000; // push only Option B over the MD threshold
  current.markModified('options');
  await current.save();
  current = await CommercialRevision.findById(revision._id);

  const reasons = approvalService.mdSignoffReasons(current);
  assert.ok(reasons.some(r => /above EGP/.test(r)), 'a reason names the net-threshold breach');
  assert.ok(reasons.some(r => /Option B/.test(r)), 'the reason identifies WHICH option tripped it');
});

maybeTest('changing any option after sign-off resets the WHOLE option set\'s shared approval (combined fingerprint changes)', async () => {
  const { revision, input } = await seedProject('100006');
  await revisionService.addOption(revision._id, { fromKey: 'A', name: 'Recommended' });
  const before = await CommercialRevision.findById(revision._id);
  const basisBefore = approvalFingerprint.fingerprints(before);

  await revisionService.recomputeOption(revision._id, 'B', { ...input, dailyEnergyKwh: 180, peakLoadKw: 25, criticalLoadKw: 15 }, {});
  const after = await CommercialRevision.findById(revision._id);
  const basisAfter = approvalFingerprint.fingerprints(after);

  assert.notEqual(basisBefore.technical, basisAfter.technical, 'the combined fingerprint changed because Option B changed, even though A did not');
  const changed = approvalFingerprint.changedParts(basisBefore, basisAfter);
  assert.ok(changed.technical, 'invalidateForChanges would reset every stage - a technical change resets the whole revision under workflow 3');
});

maybeTest('a new revision copies the ENTIRE option set: B and C carried forward unchanged, A recalculated fresh', async () => {
  const { revision, input } = await seedProject('100007');
  await revisionService.addOption(revision._id, { fromKey: 'A', name: 'Recommended' });
  await revisionService.addOption(revision._id, { fromKey: 'A', name: 'Plus' });
  await revisionService.setOptionRecommended(revision._id, 'B');
  const prior = await CommercialRevision.findById(revision._id);
  const [priorB, priorC] = ['B', 'C'].map(k => prior.options.find(o => o.key === k));

  const newRevision = await revisionService.createRevision(prior.project, { ...input, dailyEnergyKwh: 150, peakLoadKw: 20, criticalLoadKw: 12 }, {});
  assert.equal(newRevision.revisionNumber, 2);
  assert.equal(newRevision.options.length, 3, 'all 3 options came forward onto the new revision');
  const newB = newRevision.options.find(o => o.key === 'B');
  const newC = newRevision.options.find(o => o.key === 'C');
  const newA = newRevision.options.find(o => o.key === 'A');
  assert.equal(newB.boqTotal, priorB.boqTotal, 'Option B carried forward unchanged');
  assert.equal(newC.boqTotal, priorC.boqTotal, 'Option C carried forward unchanged');
  assert.equal(newB.isRecommended, true, 'the Recommended flag was preserved across the new revision');
  assert.equal(newA.engineeringInput.dailyEnergyKwh, 150, 'Option A is the fresh calculation the new revision was created with');

  // The OLD revision is untouched - a frozen historical snapshot, same guarantee as before Options existed.
  const oldAgain = await CommercialRevision.findById(prior._id);
  assert.equal(oldAgain.isCurrent, false);
  assert.equal(oldAgain.options.find(o => o.key === 'B').boqTotal, priorB.boqTotal);
});

maybeTest('at most 3 options; removing an option requires at least one to remain; renaming and Recommended are validated', async () => {
  const { revision } = await seedProject('100008');
  await revisionService.addOption(revision._id, { fromKey: 'A' });
  await revisionService.addOption(revision._id, { fromKey: 'A' });
  await assert.rejects(() => revisionService.addOption(revision._id, { fromKey: 'A' }), /at most 3/);

  await revisionService.renameRevisionOption(revision._id, 'C', 'Premium');
  const renamed = await CommercialRevision.findById(revision._id);
  assert.equal(renamed.options.find(o => o.key === 'C').name, 'Premium');

  await assert.rejects(() => revisionService.renameRevisionOption(revision._id, 'Z', 'x'), /not found/);

  await revisionService.removeRevisionOption(revision._id, 'C');
  await revisionService.removeRevisionOption(revision._id, 'B');
  await assert.rejects(() => revisionService.removeRevisionOption(revision._id, 'A'), /at least one/);
});
