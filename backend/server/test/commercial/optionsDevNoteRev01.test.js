const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// Developer Note Rev 01 (15 Dec 2026), Part B - proposal options P1-P6 and P8, against a real local
// database (self-skips without TEST_DB_URI). Fixture pattern from revisionOptions.test.js (Hybrid -
// the smallest real Price Book + engine combination).

const DB_URI = process.env.TEST_DB_URI;
const RUN = !!DB_URI;
const maybeTest = RUN ? test : test.skip;

let MaterialItem, RatesConfig, User, CommercialProject, CommercialRevision, PricingConfig, revisionService, revisionOptions, approvalService, ratesMatrix;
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

async function seedProject(code) {
  await PricingConfig.create({ key: 'default', version: 1, pricingMethod: 'gp', levers: { overheadPct: 0.34, contingencyPct: 0.02, profitPct: 0.1, salesBonusPct: 0.08, engineeringIncentivePct: 0.02, categoryAdditionPct: 0, discountPct: 0, supplierDiscountPct: 0 }, salesLimits: { categoryAdditionDefaultPct: 0 }, note: 'seed' });
  await RatesConfig.create(ratesMatrix.referenceMatrix('Egypt'));
  const NOW = new Date();
  const mk = (category, brand, model, unitPrice, attrs) => MaterialItem.create({ category, brand, model, spec: '', unit: 'pcs', unitPrice, attrs, sourceWorkbook: 't', sourceSheet: 't', key: `${brand} | ${model} | ${code}`, effectiveDate: NOW, referenceCheckedAt: NOW });
  const inverter = await mk('Hybrid Inverter', 'Deye', 'SUN-12K-SG04LP3', 85000, { ratedKw: 12 });
  const battery = await mk('Lithium Batteries', 'Pylontech', 'US5000', 42000, { voltageV: 48, capacityAh: 100, ratedDischargeKw: 4.8 });
  const input = { ...HYBRID_MANDATORY_INPUTS, hybridInverterKey: inverter.key, batteryKey: battery.key };
  const customer = await User.create({ name: 'Rev01 Customer', email: `rev01.${code}.${Date.now()}@reservia.test`, password: 'x', type: 'online' });
  const project = await CommercialProject.create({ projectCode: `HYB-${code}`, name: 'Rev01 Hybrid', customer: customer._id, country: 'Egypt', region: REGION, category: 'Hybrid', dealNumber: `DEAL-R01-${code}` });
  const revision = await revisionService.createRevision(project._id, input, {});
  return { project, revision, input };
}

/** A revision with options A, B, C (B and C copies of A). */
async function seedThreeOptions(code) {
  const seeded = await seedProject(code);
  await revisionService.addOption(seeded.revision._id, { fromKey: 'A', name: 'Recommended' });
  await revisionService.addOption(seeded.revision._id, { fromKey: 'A', name: 'Plus' });
  return seeded;
}

const stored = id => CommercialRevision.findById(id).lean();
const storedOption = (rev, key) => rev.options.find(o => o.key === key);
const pricedComponent = opt => (opt.boqLines.find(l => typeof l.total === 'number' && l.total > 0) || {}).component;
const inScope = (key, fn) => revisionOptions.runInOptionScope(key, fn);

// ------------------------------------------------------------------ P2: option-scoped editing

maybeTest('P2: a recalculation while editing option B changes B only - A (and the stored top level) and C are untouched', async () => {
  const { revision, input } = await seedThreeOptions('200001');
  const before = await stored(revision._id);
  const bigger = { ...input, dailyEnergyKwh: 220, peakLoadKw: 30, criticalLoadKw: 18 };
  const returned = await inScope('B', () => revisionService.recomputeCurrentRevision(revision._id, bigger, {}));
  assert.equal(returned.engineeringInput.dailyEnergyKwh, 220, 'the response shows the edited option (B)');
  assert.equal(returned.$locals.optionView, 'B');

  const after = await stored(revision._id);
  assert.equal(storedOption(after, 'B').engineeringInput.dailyEnergyKwh, 220, 'B was recalculated');
  assert.notEqual(storedOption(after, 'B').boqTotal, storedOption(before, 'B').boqTotal);
  assert.equal(storedOption(after, 'A').boqTotal, storedOption(before, 'A').boqTotal, 'A unchanged');
  assert.equal(storedOption(after, 'C').boqTotal, storedOption(before, 'C').boqTotal, 'C unchanged');
  assert.equal(after.engineeringInput.dailyEnergyKwh, 100, 'the stored top level is still Option A');
  assert.equal(after.boqTotal, storedOption(after, 'A').boqTotal);
});

maybeTest('P2: line pricing (an override) while editing option C lands on C only; switching back and forth never overwrites another option', async () => {
  const { revision } = await seedThreeOptions('200002');
  const before = await stored(revision._id);
  const component = pricedComponent(storedOption(before, 'C'));
  await inScope('C', () => revisionService.setLinePricing(revision._id, [{ component, categoryAdditionPct: 0.12 }], { roles: ['md'] }));
  // Now edit A (no option named = A, as before) and B, in turn.
  await revisionService.setLinePricing(revision._id, [{ component, discountPct: 0.03 }], { roles: ['md'] });
  await inScope('B', () => revisionService.setLinePricing(revision._id, [{ component, categoryAdditionPct: 0.07 }], { roles: ['md'] }));

  const after = await stored(revision._id);
  const line = (k, c = component) => storedOption(after, k).boqLines.find(l => l.component === c);
  assert.equal(line('C').categoryAdditionPct, 0.12, 'C kept its own edit');
  assert.equal(line('C').discountPct ?? 0, 0, 'A\'s discount did not reach C');
  assert.equal(line('A').discountPct, 0.03, 'A has its own edit');
  assert.notEqual(line('A').categoryAdditionPct, 0.12, 'C\'s edit did not reach A');
  assert.equal(line('B').categoryAdditionPct, 0.07, 'B has its own edit');
  assert.equal(line('B').discountPct ?? 0, 0);
  assert.equal(after.boqLines.find(l => l.component === component).discountPct, 0.03, 'stored top level = Option A');
  assert.notEqual(storedOption(after, 'B').pricing.netExclVat, storedOption(after, 'C').pricing.netExclVat, 'B and C now priced differently');
});

maybeTest('P2: reading the revision while viewing option B returns B on the top level, without writing anything', async () => {
  const { revision, input } = await seedThreeOptions('200003');
  await inScope('B', () => revisionService.recomputeCurrentRevision(revision._id, { ...input, dailyEnergyKwh: 150 }, {}));
  const viewB = await inScope('B', async () => await CommercialRevision.findById(revision._id));
  assert.equal(viewB.engineeringInput.dailyEnergyKwh, 150);
  const viewA = await CommercialRevision.findById(revision._id);
  assert.equal(viewA.engineeringInput.dailyEnergyKwh, 100);
  assert.equal((await stored(revision._id)).engineeringInput.dailyEnergyKwh, 100);
});

maybeTest('P2: "Calculate & Create Revision" while editing option B puts the new calculation in B; A and C carry forward', async () => {
  const { project, revision, input } = await seedThreeOptions('200004');
  const prev = await stored(revision._id);
  const created = await inScope('B', () => revisionService.createRevision(project._id, { ...input, dailyEnergyKwh: 180 }, {}));
  const next = await stored(created._id);
  assert.equal(next.revisionNumber, 2);
  assert.deepEqual(next.options.map(o => o.key), ['A', 'B', 'C']);
  assert.equal(storedOption(next, 'B').engineeringInput.dailyEnergyKwh, 180);
  assert.equal(storedOption(next, 'B').name, 'Recommended', 'B keeps its name');
  assert.equal(storedOption(next, 'A').boqTotal, storedOption(prev, 'A').boqTotal, 'A carried forward');
  assert.equal(next.engineeringInput.dailyEnergyKwh, 100, 'stored top level = A');
  assert.equal(created.engineeringInput.dailyEnergyKwh, 180, 'the response shows B');
});

// ------------------------------------------------------------------ P3 / P5 / P1 include

maybeTest('P3: the Recommended option, the accepted option and the last option can not be removed; another one can', async () => {
  const { project, revision } = await seedThreeOptions('200005');
  await assert.rejects(() => revisionService.removeRevisionOption(revision._id, 'A', {}), /Recommended option and can not be removed/);
  await CommercialProject.updateOne({ _id: project._id }, { $set: { selectedOptionKey: 'C' } });
  await assert.rejects(() => revisionService.removeRevisionOption(revision._id, 'C', {}), /customer accepted and can not be removed/);
  const after = await revisionService.removeRevisionOption(revision._id, 'B', {});
  assert.deepEqual(after.options.map(o => o.key), ['A', 'C']);
  await CommercialProject.updateOne({ _id: project._id }, { $set: { selectedOptionKey: null } });
  await revisionService.setOptionRecommended(revision._id, 'C');
  await revisionService.removeRevisionOption(revision._id, 'A', {});
  await assert.rejects(() => revisionService.removeRevisionOption(revision._id, 'C', {}), /last option can not be removed|Recommended/);
  const last = await stored(revision._id);
  assert.deepEqual(last.options.map(o => o.key), ['C']);
  assert.equal(last.boqTotal, last.options[0].boqTotal, 'removing A re-pointed the stored top level to the remaining option');
});

maybeTest('P5: exactly one option is Recommended; the Recommended option is always in the proposal', async () => {
  const { revision } = await seedThreeOptions('200006');
  await revisionService.setOptionIncludeInProposal(revision._id, 'C', false);
  await revisionService.setOptionRecommended(revision._id, 'C');
  const after = await stored(revision._id);
  assert.deepEqual(after.options.filter(o => o.isRecommended).map(o => o.key), ['C']);
  assert.equal(storedOption(after, 'C').includeInProposal, true, 'setting C Recommended includes it');
});

maybeTest('P1: "Include in proposal" - at least one option stays ticked and the Recommended one can not be left out', async () => {
  const { revision } = await seedThreeOptions('200007');
  await assert.rejects(() => revisionService.setOptionIncludeInProposal(revision._id, 'A', false), /Recommended option - it is always in the proposal/);
  await revisionService.setOptionIncludeInProposal(revision._id, 'B', false);
  await revisionService.setOptionIncludeInProposal(revision._id, 'C', false);
  const after = await CommercialRevision.findById(revision._id);
  assert.deepEqual(revisionOptions.proposalOptions(after).map(o => o.key), ['A']);
  // A is the only one left: with B Recommended, A could be left out but then B must stay.
  await revisionService.setOptionIncludeInProposal(revision._id, 'B', true);
  await revisionService.setOptionRecommended(revision._id, 'B');
  await revisionService.setOptionIncludeInProposal(revision._id, 'A', false);
  assert.deepEqual(revisionOptions.proposalOptions(await CommercialRevision.findById(revision._id)).map(o => o.key), ['B']);
});

// ------------------------------------------------------------------ P4

maybeTest('P4: each option reports its own design kWp and (hybrid) battery kWh', async () => {
  const { revision, input } = await seedThreeOptions('200008');
  await inScope('C', () => revisionService.recomputeCurrentRevision(revision._id, { ...input, dailyEnergyKwh: 260, peakLoadKw: 35, criticalLoadKw: 20 }, {}));
  const rev = await CommercialRevision.findById(revision._id);
  const capA = revisionOptions.optionCapacity(revisionOptions.getOption(rev, 'A'));
  const capC = revisionOptions.optionCapacity(revisionOptions.getOption(rev, 'C'));
  // This fixture's Price Book has no PV module, so the hybrid design kWp is honestly unknown (null, shown "-").
  assert.equal(capA.designKwp, null);
  assert.ok(capA.batteryKwh > 0, 'a hybrid option has battery kWh');
  assert.ok(capC.batteryKwh > capA.batteryKwh, 'C (bigger load) has its own, larger battery');
  // The design kWp is read from the option's own pricing first (on-grid / any priced option).
  assert.deepEqual(revisionOptions.optionCapacity({ pricing: { designKwp: 50.456 }, engineeringResult: {} }), { designKwp: 50.46, batteryKwh: null });
  assert.equal(revisionOptions.optionCapacity({ engineeringResult: { pv: { kWp: 12.3 } } }).designKwp, 12.3);
});

// ------------------------------------------------------------------ P6

maybeTest('P6: the tier is set by the lowest-GP option, named with its GP; GP hidden from non-selling roles; any edit to any option resets the set', async () => {
  const { revision } = await seedThreeOptions('200009');
  const component = pricedComponent(storedOption(await stored(revision._id), 'C'));
  await inScope('C', () => revisionService.setLinePricing(revision._id, [{ component, discountPct: 0.2 }], { roles: ['md'] }));
  const rev = await CommercialRevision.findById(revision._id);
  const summary = approvalService.optionTierSummary(rev);
  assert.equal(summary.setBy.key, 'C', 'the discounted option has the lowest GP');
  const gpC = summary.perOption.find(p => p.key === 'C').gpPct;
  assert.equal(summary.text, `Tier set by option C, GP ${(gpC * 100).toFixed(1)}%`);
  assert.ok(summary.perOption.every(p => p.key === 'C' || p.gpPct > gpC));
  assert.equal(approvalService.gpPctOf(rev), gpC, 'the approval uses the same lowest GP');
  const tech = approvalService.optionTierSummaryForRole(rev, ['technical']);
  assert.equal(tech.setBy.gpPct, undefined);
  assert.equal(tech.text, 'Tier set by option C (lowest gross profit)');
  assert.ok(tech.perOption.every(p => p.gpPct === undefined));

  // A signed Stage 1 is reset by an edit to option B (one approval for the whole set).
  await CommercialRevision.updateOne({ _id: revision._id }, { $set: { stage1: { status: 'Approved', approverName: 'Tester', decidedAt: new Date() } } });
  await inScope('B', () => revisionService.setLinePricing(revision._id, [{ component, categoryAdditionPct: 0.05 }], { roles: ['md'] }));
  assert.equal((await stored(revision._id)).stage1.status, 'Pending', 'editing B reset the set\'s Stage 1');
});

// ------------------------------------------------------------------ P8

maybeTest('P8: the accepted option becomes the stored top level (Create PR / exports read it); no option is overwritten', async () => {
  const { revision, input } = await seedThreeOptions('200010');
  await inScope('B', () => revisionService.recomputeCurrentRevision(revision._id, { ...input, dailyEnergyKwh: 200 }, {}));
  const before = await stored(revision._id);
  const rev = await CommercialRevision.findById(revision._id);
  revisionOptions.setAcceptedOption(rev, 'B');
  await rev.save();
  const after = await stored(revision._id);
  assert.equal(after.selectedOptionKey, 'B');
  assert.equal(after.engineeringInput.dailyEnergyKwh, 200, 'top level = accepted option B');
  assert.equal(after.boqTotal, storedOption(before, 'B').boqTotal);
  assert.equal(storedOption(after, 'A').boqTotal, storedOption(before, 'A').boqTotal, 'A kept');
  assert.equal(storedOption(after, 'A').engineeringInput.dailyEnergyKwh, 100);
  // Editing A afterwards (option view) still never touches B.
  const component = pricedComponent(storedOption(after, 'A'));
  await inScope('A', () => revisionService.setLinePricing(revision._id, [{ component, discountPct: 0.02 }], { roles: ['md'] }));
  const last = await stored(revision._id);
  assert.equal(storedOption(last, 'A').boqLines.find(l => l.component === component).discountPct, 0.02);
  assert.equal((storedOption(last, 'B').boqLines.find(l => l.component === component).discountPct ?? 0), 0);
  assert.equal(last.engineeringInput.dailyEnergyKwh, 200, 'stored top level still B');
});

maybeTest('P1: the Executive Review shows the options side by side for a deal above EGP 1.5M - selling roles only', async () => {
  const { revision } = await seedThreeOptions('200011');
  const rev = await CommercialRevision.findById(revision._id);
  const net = revisionOptions.getOption(rev, 'B').pricing.netExclVat;
  assert.equal(approvalService.executiveReview(rev, ['md']), null, 'below the threshold: no executive review');
  rev.mdThresholdOverride = Math.max(1, Math.floor(net / 2)); // in-memory only: the deal is now "above the threshold"
  const review = approvalService.executiveReview(rev, ['md']);
  assert.deepEqual(review.options.map(o => o.key), ['A', 'B', 'C']);
  assert.ok(review.options.every(o => typeof o.grossProfitPct === 'number' && o.tier), 'GP and tier per option');
  assert.equal(approvalService.executiveReview(rev, ['technical']), null, 'never for a non-selling role');
});

// ------------------------------------------------------------------ P9: missing technical data names the field per item

maybeTest('P9: a pinned battery with missing technical data names EVERY missing field and the item key (never fabricated)', async () => {
  const { project, input } = await seedProject('200901');
  const NOW = new Date();
  const bad = await MaterialItem.create({ category: 'Lithium Batteries', brand: 'NoData', model: 'B1', spec: '', unit: 'pcs', unitPrice: 30000, attrs: { voltageV: 51.2 }, sourceWorkbook: 't', sourceSheet: 't', key: 'NoData | B1 | 200901', effectiveDate: NOW, referenceCheckedAt: NOW });
  await assert.rejects(
    () => revisionService.createRevision(project._id, { ...input, batteryKey: bad.key }, {}),
    err => {
      assert.match(err.message, /"NoData \| B1 \| 200901"/);
      assert.match(err.message, /capacity \(Ah\)/);
      assert.match(err.message, /rated discharge power \(kW\)/);
      assert.doesNotMatch(err.message, /nominal voltage/, 'the voltage IS present, so it is not named');
      assert.deepEqual(err.details.missingTechnicalData, [{ key: bad.key, id: String(bad._id), category: 'Lithium Batteries', fields: ['capacityAh', 'ratedDischargeKw'] }]);
      return true;
    }
  );
});

maybeTest('P9: auto-selection failure lists each incomplete battery with its own missing fields', async () => {
  const { project, input } = await seedProject('200902');
  await MaterialItem.deleteMany({ category: 'Lithium Batteries' });
  const NOW = new Date();
  await MaterialItem.create({ category: 'Lithium Batteries', brand: 'NoData', model: 'B2', spec: '', unit: 'pcs', unitPrice: 30000, attrs: { capacityAh: 100 }, sourceWorkbook: 't', sourceSheet: 't', key: 'NoData | B2', effectiveDate: NOW, referenceCheckedAt: NOW });
  const { batteryKey, ...auto } = input;
  await assert.rejects(
    () => revisionService.createRevision(project._id, auto, {}),
    err => {
      assert.match(err.message, /Price Book item "NoData \| B2": missing technical data: nominal voltage \(V\)[^;]*; rated discharge power \(kW\)/);
      assert.deepEqual(err.details.missingTechnicalData.map(d => [d.key, d.fields]), [['NoData | B2', ['voltageV', 'ratedDischargeKw']]]);
      return true;
    }
  );
});
