const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// Client retest feedback on ONG-000005 (18 Dec 2026) - the fixes behind it:
//   M-T2 O&M rate segment (a C&I project got the Home rate), missing BOQ prices / placeholders, C&I
//   payment terms 70/20/10, O&M rows in the option comparison, warranty per option, P7 Size and
//   Equipment-tier templates, and the hybrid annual->daily yield conversion found in the yield review.
// Pure parts run without a database; the template test needs the LOCAL MongoDB (TEST_DB_URI).

const sendEmailPath = require.resolve('../../utils/sendEmail');
require.cache[sendEmailPath] = { id: sendEmailPath, filename: sendEmailPath, loaded: true, exports: async () => {} };

const { omSegmentBasis, omSegmentFor, OM_DEFAULTS } = require('../../utils/commercial/omPolicy');
const { omOfferFor } = require('../../services/commercial/omSection');
const settingsLib = require('../../services/commercial/dealEngineSettings');
const proposalService = require('../../services/commercial/proposalService');
const { selectAcDistributionBoard } = require('../../services/commercial/onGridEngine');

const DB_URI = process.env.TEST_DB_URI;
const RUN = !!DB_URI;
const maybeTest = RUN ? test : test.skip;

// ------------------------------------------------------------------ M-T2: O&M rate segment

test('M-T2 root cause: the segment comes from the category / exact sub-type first - a C&I factory never gets the Home rate because its free text mentions a villa', () => {
  assert.equal(omSegmentFor({ category: 'On-Grid C&I', subCategory: 'Factory' }), 'commercial');
  assert.equal(omSegmentFor({ category: 'On-Grid C&I', subCategory: 'Factory near the villas compound' }), 'commercial', 'free text with a commercial word stays commercial');
  assert.equal(omSegmentFor({ category: 'On-Grid C&I', subCategory: 'Office / Mall / Retail' }), 'commercial');
  assert.equal(omSegmentFor({ category: 'On-Grid C&I', subCategory: 'Villa / Building' }), 'home');
  assert.equal(omSegmentFor({ category: 'On-Grid C&I', subCategory: null }), 'commercial');
  assert.equal(omSegmentFor({ category: 'Agriculture Pumping', subCategory: 'Villa / Building' }), 'farm', 'pumping is always farm');
  const b = omSegmentBasis({ category: 'On-Grid C&I', subCategory: 'Factory' });
  assert.equal(b.segment, 'commercial');
  assert.ok(b.basis, 'the reason is returned so the BOQ card can show it');
});

test('M-T2: 100 kWp factory, Standard, 3 years = 100 x EGP 400 = 40,000 < 60,000 minimum -> EGP 60,000 a year, EGP 180,000 before escalation; the segment chosen on the offer wins', () => {
  const option = { omSection: { enabled: true, tier: 'standard', termYears: 3 }, pricing: { designKwp: 100 } };
  const project = { category: 'On-Grid C&I', subCategory: 'Factory' };
  const offer = omOfferFor(option, project, OM_DEFAULTS);
  assert.equal(offer.segment, 'commercial');
  assert.equal(offer.segmentSource, 'project');
  assert.equal(offer.ratePerKwpYear, 400);
  assert.equal(offer.rateFee, 40000);
  assert.equal(offer.minimumFee, 60000);
  assert.equal(offer.minimumFeeApplied, true);
  assert.equal(offer.yearlyFee, 60000);
  assert.equal(offer.contractValue, 180000);
  assert.match(offer.minimumFeeNote, /EGP 40,000 is below the EGP 60,000 minimum/);
  assert.equal(offer.escalationPct, 0.1, 'the existing 10% escalation policy is unchanged');
  const home = omOfferFor({ ...option, omSection: { ...option.omSection, segment: 'home' } }, project, OM_DEFAULTS);
  assert.equal(home.segmentSource, 'chosen');
  assert.equal(home.ratePerKwpYear, 650);
  assert.equal(home.minimumFee, 14500, 'the minimum fee follows the same segment as the rate');
});

// ------------------------------------------------------------------ C&I payment terms

test('C&I payment terms are 70/20/10 even when the stored standard terms say 90/10; other categories keep the standard terms', () => {
  const settings = settingsLib.proposalSettings({ proposal: { paymentTerms: { standard: '90% with order, 10% on commissioning.' } } });
  const ci = settingsLib.paymentTermsFor(settings, 'On-Grid C&I');
  assert.match(ci.standard, /^70% with order, 20% .*10% on commissioning/);
  assert.equal(ci.small, settings.paymentTerms.small, 'the small-deal rule is unchanged');
  assert.equal(settingsLib.paymentTermsFor(settings, 'Off-Grid').standard, '90% with order, 10% on commissioning.');
  assert.equal(settingsLib.paymentTermsFor(settings, 'Hybrid').standard, '90% with order, 10% on commissioning.');
});

test('C&I payment terms are editable per category; an unknown category is refused; empty falls back to the standard terms', () => {
  const current = settingsLib.proposalSettings(null);
  const next = settingsLib.validateProposal({ paymentTerms: { byCategory: { 'On-Grid C&I': '60% with order, 30% on delivery, 10% on commissioning.' } } }, current);
  assert.equal(next.paymentTerms.byCategory['On-Grid C&I'], '60% with order, 30% on delivery, 10% on commissioning.');
  assert.throws(() => settingsLib.validateProposal({ paymentTerms: { byCategory: { Spaceship: 'x' } } }, current), /Unknown Deal Engine category/);
  const cleared = settingsLib.validateProposal({ paymentTerms: { byCategory: { 'On-Grid C&I': '' } } }, current);
  assert.equal(settingsLib.paymentTermsFor(cleared, 'On-Grid C&I').standard, current.paymentTerms.standard);
});

// ------------------------------------------------------------------ missing BOQ prices

test('missing prices: an AC distribution board beyond the Price Book is a priced-nothing line with an internal flag - never a "PRICE / SIZE NOT AVAILABLE" description', () => {
  const adb = selectAcDistributionBoard({ selectedCapacityKwp: 293, boards: [{ maxPvKwp: 50, dimensionsCm: '60x40', price: 10000 }, { maxPvKwp: 100, dimensionsCm: '80x60', price: 20000 }] });
  assert.equal(adb.missing, true);
  assert.equal(adb.unitPrice, null);
  assert.equal(adb.totalCost, null);
  assert.match(adb.flag, /No AC distribution board in the Price Book covers 293 kWp \(the largest is for 100 kWp\)/);
  assert.ok(!/NOT AVAILABLE/.test(JSON.stringify(adb)));
});

test('missing prices: every unpriced line of every printed option is listed (qty 0 = not needed is fine); the customer copy is blocked', () => {
  const line = (component, unitPrice, total, qty = 1) => ({ component, unitPrice, total, qty });
  const revision = {
    optionSetActive: true,
    options: [
      { key: 'A', name: 'Base', isRecommended: true, includeInProposal: true, boqLines: [line('PV Modules', 100, 100), line('AC Distribution Board', null, null), line('Spare', null, null, 0)] },
      { key: 'B', name: 'Plus', includeInProposal: true, boqLines: [line('AC Cable', 5, null), line('DC Circuit Breaker', null, null)] },
      { key: 'C', name: 'Not printed', includeInProposal: false, boqLines: [line('Anything', null, null)] },
    ],
  };
  const missing = proposalService.unpricedProposalLines(revision);
  assert.deepEqual(missing.map(m => `${m.optionKey}:${m.component}`), ['A:AC Distribution Board', 'B:AC Cable', 'B:DC Circuit Breaker']);
  assert.deepEqual(proposalService.unpricedProposalLines({ boqLines: [line('PV Modules', 1, 1)] }), []);
});

// ------------------------------------------------------------------ O&M in the option comparison

test('option comparison: the O&M rows per option (included / tier / duration / yearly fee / contract value), separate from the EPC price', () => {
  assert.deepEqual(proposalService.omComparisonFields(null), { omIncluded: false, omTier: null, omTermYears: null, omYearlyFee: null, omContractValue: null, omEscalationPct: null });
  const offer = omOfferFor({ omSection: { enabled: true, tier: 'standard', termYears: 3 }, pricing: { designKwp: 100 } }, { category: 'On-Grid C&I' }, OM_DEFAULTS);
  const row = proposalService.comparisonRow({ key: 'C', name: 'With O&M', isRecommended: false, pricing: { netExclVat: 5000000, grossInclVat: 5700000 }, engineering: { designKwp: 100 }, omOffer: offer });
  assert.equal(row.netPrice, 5000000, 'the EPC price is not changed by the O&M fee');
  assert.equal(row.finalPrice, 5700000);
  assert.equal(row.omIncluded, true);
  assert.equal(row.omTier, 'Standard');
  assert.equal(row.omTermYears, 3);
  assert.equal(row.omYearlyFee, 60000);
  assert.equal(row.omContractValue, 180000);
  assert.equal(proposalService.comparisonRow({ key: 'A', pricing: {}, engineering: {} }).omIncluded, false);
});

// ------------------------------------------------------------------ warranty per option

test('warranty: per option, only the equipment it contains, with the selected brand; no battery duration is invented - it is reported as a gap', () => {
  const settings = settingsLib.proposalSettings(null);
  const option = { boqLines: [{ component: 'PV Modules', qty: 100 }, { component: 'Solar Inverters', qty: 1 }, { component: 'Battery Bank', qty: 4 }, { component: 'Mounting Structure', qty: 1 }] };
  const w = proposalService.optionWarranty(option, settings, { moduleBrand: 'Jinko', inverterBrand: 'Huawei' });
  assert.deepEqual(w.items.map(i => i.key), ['modules', 'inverter', 'workmanship']);
  assert.equal(w.items[0].brand, 'Jinko');
  assert.match(w.headline, /^Modules \(Jinko\): 12-year product and 25-year linear performance/);
  assert.match(w.headline, /Inverter \(Huawei\): 5-year manufacturer warranty, extendable/);
  assert.match(w.headline, /Workmanship: 2 years by Reservia/);
  assert.deepEqual(w.gaps, ['battery'], 'battery present, no configured warranty -> a gap, nothing printed for it');
  assert.ok(!/Battery/.test(w.headline));
  const onGrid = proposalService.optionWarranty({ boqLines: [{ component: 'PV Modules', qty: 10 }, { component: 'Solar Inverters', qty: 1 }] }, settings, {});
  assert.deepEqual(onGrid.gaps, []);
  assert.equal(proposalService.optionWarranty({ boqLines: [], warrantyHeadline: 'Own text' }, settings).headline, 'Own text', 'an option\'s own text still wins');
  const withBattery = settingsLib.validateProposal({ warrantyByEquipment: { battery: '10-year manufacturer warranty' } }, settings);
  assert.deepEqual(proposalService.optionWarranty(option, withBattery, {}).gaps, []);
});

test('warranty gaps are listed per printed option for the Proposal tab', () => {
  const settings = settingsLib.proposalSettings(null);
  const revision = { optionSetActive: true, options: [
    { key: 'A', name: 'On-grid', isRecommended: true, includeInProposal: true, boqLines: [{ component: 'PV Modules', qty: 1 }] },
    { key: 'B', name: 'With storage', includeInProposal: true, boqLines: [{ component: 'PV Modules', qty: 1 }, { component: 'Battery Bank', qty: 2 }] },
  ] };
  assert.deepEqual(proposalService.warrantyGapsOf(revision, settings), [{ optionKey: 'B', optionName: 'With storage', equipment: 'Battery' }]);
});

// ------------------------------------------------------------------ P7 option templates

test('P7: option templates are Pricing Config data - 30/50/70% of consumption by default, equipment tiers empty until the MD sets them; validated', () => {
  const engine = settingsLib.engineSettings(null);
  assert.deepEqual(engine.optionTemplates, { sizePctOfConsumption: [30, 50, 70], equipmentTiers: [] });
  const next = settingsLib.validateEngine({ optionTemplates: { sizePctOfConsumption: [70, 50, 50], equipmentTiers: [{ name: 'Premium', pvModuleKey: 'Jinko | X | 1', inverterKey: '' }] } }, engine);
  assert.deepEqual(next.optionTemplates.sizePctOfConsumption, [50, 70]);
  assert.deepEqual(next.optionTemplates.equipmentTiers, [{ name: 'Premium', pvModuleKey: 'Jinko | X | 1', pvModuleModel: null, inverterKey: null, inverterModel: null }]);
  assert.throws(() => settingsLib.validateEngine({ optionTemplates: { sizePctOfConsumption: [0] } }, engine), /Size template percentage/);
  assert.throws(() => settingsLib.validateEngine({ optionTemplates: { equipmentTiers: [{ name: 'No module' }] } }, engine), /needs a PV module/);
  // A stored list replaces the default list (never merged element by element).
  const stored = settingsLib.engineSettings({ engine: { optionTemplates: { sizePctOfConsumption: [40] } } });
  assert.deepEqual(stored.optionTemplates.sizePctOfConsumption, [40]);
});

test('P7 Size template: kWp = % x yearly consumption / the design yield (the feasibility yield); no consumption = refused, nothing guessed', () => {
  const { templateInput } = require('../../services/commercial/revisionService');
  const settings = settingsLib.engineSettings(null);
  const base = { key: 'A', engineeringInput: { kWp: 80, pvModuleModel: 'M', annualConsumptionKwh: 155000 } };
  const made = templateInput({ template: 'size', base, settings, region: 'Cairo - 10th of Ramadan', sizePct: 50 });
  assert.equal(made.ei.kWp, Math.round((0.5 * 155000 / 1734) * 100) / 100); // 44.7
  assert.equal(made.ei.pvModuleModel, 'M', 'everything else is the base option\'s input');
  assert.match(made.note, /roof/);
  const site = templateInput({ template: 'size', base: { ...base, engineeringInput: { ...base.engineeringInput, yieldKwhPerKwp: 1800 } }, settings, region: null, sizePct: 30 });
  assert.equal(site.ei.kWp, Math.round((0.3 * 155000 / 1800) * 100) / 100, 'a site yield override is used, as in the feasibility');
  assert.throws(() => templateInput({ template: 'size', base: { key: 'A', engineeringInput: { kWp: 80 } }, settings, sizePct: 50 }), /no annual consumption/);
  assert.throws(() => templateInput({ template: 'size', base, settings, sizePct: 45 }), /not one of the Pricing Config percentages/);
  assert.throws(() => templateInput({ template: 'equipment', base, settings, tierIndex: 0 }), /No such equipment tier/);
  const tiered = settingsLib.validateEngine({ optionTemplates: { equipmentTiers: [{ name: 'Premium', pvModuleKey: 'K1', pvModuleModel: 'Model 1', inverterKey: 'I1', inverterModel: 'Inv 1' }] } }, settings);
  const eq = templateInput({ template: 'equipment', base, settings: tiered, tierIndex: 0 });
  assert.equal(eq.ei.pvModuleKey, 'K1');
  assert.equal(eq.ei.pvModuleModel, 'Model 1');
  assert.equal(eq.ei.inverterKey, 'I1');
  assert.equal(eq.ei.kWp, 80, 'the size is unchanged');
  assert.equal(eq.name, 'Premium');
});

// ------------------------------------------------------------------ yield review: hybrid daily yield

test('yield review: the hybrid PV target uses the design yield as a DAILY value (1,734 / 365 = 4.75), not the annual figure', async () => {
  const src = require('fs').readFileSync(require.resolve('../../services/commercial/boqService'), 'utf8');
  assert.match(src, /annualToDailyYield\(dealEngineSettings\.resolveYield\(engineSettings, region, null\)\?\.kwhPerKwp\)/);
  const { pvSizeBeforeAreaCapKwp } = require('../../services/commercial/hybridSizingEngine');
  const daily = Math.round((1734 / 365) * 10000) / 10000;
  assert.equal(daily, 4.7507);
  assert.equal(Math.round(pvSizeBeforeAreaCapKwp({ dailyPvTargetKwh: 106, dailyYieldKwhPerKwpPerDay: daily }) * 100) / 100, 22.31, 'the same ~22.3 kWp as the 4.75 rule default');
});

// ------------------------------------------------------------------ DB: P7 Size template end to end

let User; let CommercialProject; let CommercialRevision; let revisionService;
before(async () => {
  if (!RUN) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  CommercialProject = require('../../models/commercial/commercialProjectModel');
  CommercialRevision = require('../../models/commercial/commercialRevisionModel');
  revisionService = require('../../services/commercial/revisionService');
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
  const { seedCommercialMaterials } = require('../../scripts/seedCommercialMaterials');
  const log = console.log;
  console.log = () => {};
  try {
    await seedCommercialMaterials({ dryRun: false, connect: false });
  } finally {
    console.log = log;
  }
});

maybeTest('P7 Size template end to end: "50% of consumption" adds Option B sized from the consumption and calculates it through the normal engine; a bad template adds nothing', async () => {
  const customer = await User.create({ name: 'Template Customer', email: `tpl.${Date.now()}@reservia.test`, password: 'x', type: 'online', phone: '01000900001' });
  const project = await CommercialProject.create({ projectCode: 'ONG-T1', name: 'Template', customer: customer._id, country: 'Egypt', region: 'Cairo - 10th of Ramadan', category: 'On-Grid C&I', subCategory: 'Factory', dealNumber: 'DEAL-2026-900001' });
  const input = { kWp: 80, pvModuleModel: 'JKM475M-7RL3', structureType: 'Hangar Roof', acLengthM: 20, acPricePerMOverride: 1195, annualConsumptionKwh: 155000 };
  const revision = await revisionService.createRevision(project._id, input, {});
  await assert.rejects(() => revisionService.addOptionFromTemplate(revision._id, { template: 'size', fromKey: 'A', sizePct: 45 }), /not one of the Pricing Config percentages/);
  assert.ok(!(await CommercialRevision.findById(revision._id).lean()).options?.length, 'nothing was added');

  const out = await revisionService.addOptionFromTemplate(revision._id, { template: 'size', fromKey: 'A', sizePct: 50 });
  assert.equal(out.$locals.templateOptionKey, 'B');
  const stored = await CommercialRevision.findById(revision._id).lean();
  const b = stored.options.find(o => o.key === 'B');
  const expectedKwp = Math.round((0.5 * 155000 / 1734) * 100) / 100;
  assert.equal(b.name, '50% of consumption');
  assert.equal(b.engineeringInput.kWp, expectedKwp);
  assert.ok(b.pricing.netExclVat > 0, 'calculated through the normal engine');
  assert.ok(b.pricing.designKwp >= expectedKwp && b.pricing.designKwp < expectedKwp + 1, `design kWp ${b.pricing.designKwp} follows the module count for ${expectedKwp} kWp`);
  assert.equal(stored.options.find(o => o.key === 'A').engineeringInput.kWp, 80, 'Option A unchanged');

  const r2 = await revisionService.addOptionFromTemplate(revision._id, { template: 'size', fromKey: 'A', sizePct: 30 });
  assert.equal(r2.$locals.templateOptionKey, 'C');
  await assert.rejects(() => revisionService.addOptionFromTemplate(revision._id, { template: 'size', fromKey: 'A', sizePct: 70 }), /at most 3 options/);
});

maybeTest('P7 templates are On-Grid C&I and Utility Scale only (the categories with a typed kWp)', async () => {
  const customer = await User.create({ name: 'Hybrid Customer', email: `tplh.${Date.now()}@reservia.test`, password: 'x', type: 'online', phone: '01000900002' });
  const project = await CommercialProject.create({ projectCode: 'HYB-T1', name: 'Hybrid', customer: customer._id, country: 'Egypt', region: 'Cairo - 10th of Ramadan', category: 'Hybrid', dealNumber: 'DEAL-2026-900002' });
  const revision = await CommercialRevision.create({ project: project._id, revisionNumber: 1, isCurrent: true, engineeringInput: { annualConsumptionKwh: 1000 } });
  await assert.rejects(() => revisionService.addOptionFromTemplate(revision._id, { template: 'size', fromKey: 'A', sizePct: 50 }), /for On-Grid C&I and Utility Scale projects/);
});

// ------------------------------------------------------------------ L5: estimated vs design capacity

test('L5 (L-T6): estimate 50 kWp, design 80 kWp = +60% -> flagged; per option; updates with the design', async () => {
  const { capacityCheckFor } = require('../../controller/commercial/projectController');
  const revision = { optionSetActive: true, options: [
    { key: 'A', name: 'Base', isRecommended: true, pricing: { designKwp: 80 } },
    { key: 'B', name: 'Smaller', pricing: { designKwp: 55 } },
  ], pricing: { designKwp: 80 } };
  const c = await capacityCheckFor({ estimatedKwp: 50 }, revision);
  assert.equal(c.estimatedKwp, 50);
  assert.equal(c.designKwp, 80);
  assert.equal(c.gapPct, 0.6);
  assert.equal(c.flag, true);
  assert.equal(c.estimateSource, 'project');
  assert.deepEqual(c.options.map(o => [o.key, o.gapPct, o.flag]), [['A', 0.6, true], ['B', 0.1, false]]);
  assert.equal(c.anyFlag, true);
  const redesigned = await capacityCheckFor({ estimatedKwp: 50 }, { pricing: { designKwp: 60 } });
  assert.equal(redesigned.gapPct, 0.2);
  assert.equal(redesigned.flag, false, 'within 30% once the design changes');
  const none = await capacityCheckFor({}, { pricing: { designKwp: 60 } });
  assert.equal(none.estimatedKwp, null);
  assert.equal(none.flag, false, 'no estimate, no flag (the row says "not entered on the CRM lead")');
});

maybeTest('L5: with no estimate on the project, the CRM lead\'s size is used', async () => {
  const { capacityCheckFor } = require('../../controller/commercial/projectController');
  const Lead = require('../../models/crm/leadModel');
  const lead = await Lead.collection.insertOne({ name: 'L5 lead', systemSizeKwp: 40, createdAt: new Date() });
  const c = await capacityCheckFor({ crmLead: lead.insertedId }, { pricing: { designKwp: 80 } });
  assert.equal(c.estimatedKwp, 40);
  assert.equal(c.estimateSource, 'lead');
  assert.equal(c.gapPct, 1);
  assert.equal(c.flag, true);
});
