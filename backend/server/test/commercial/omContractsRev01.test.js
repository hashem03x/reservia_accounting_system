const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// Developer Note Rev 01, Part A (DE-CR-OM-01, 17 Dec 2026) - O&M contracts, acceptance tests M-T1 to
// M-T8 plus the rules behind them (M4 section, M5/M6 records, M7/M8 cost build and price, M9 approval,
// M10 PDF, M11 service contract, M12 reporting). Pure parts run without a database; the rest need the
// LOCAL MongoDB replica set (TEST_DB_URI) and self-skip without it.

const sendEmailPath = require.resolve('../../utils/sendEmail');
require.cache[sendEmailPath] = { id: sendEmailPath, filename: sendEmailPath, loaded: true, exports: async () => {} };

const { tierPrice, priceContract, costLine, OM_DEFAULTS, validateOm, omSegmentFor } = require('../../utils/commercial/omPolicy');
const { markupMultiplier } = require('../../services/commercial/commercialPricingService');

const DB_URI = process.env.TEST_DB_URI;
const RUN = !!DB_URI;
const maybeTest = RUN ? test : test.skip;
const REGION = 'Cairo - 10th of Ramadan';
const V13 = { overheadPct: 0.34, contingencyPct: 0.02, profitPct: 0.1, salesBonusPct: 0.08, engineeringIncentivePct: 0.02 };

// ------------------------------------------------------------------ pure: the O&M price policy

test('M-T3: a small home 5 kWp Essential pays the minimum fee EGP 14,500, not 5 x 400', () => {
  const p = tierPrice({ kwp: 5, tier: 'essential', segment: 'home', termYears: 1 });
  assert.equal(p.rateFee, 2000);
  assert.equal(p.yearlyFee, 14500);
  assert.equal(p.minimumFeeApplied, true);
});

test('M4 rule: quantity = design kWp, EGP per kWp a year from the policy, minimum fee applied (M-T2, MD decision 17 Dec 2026: 100 kWp x 400 = 40,000 is below the EGP 60,000 commercial minimum)', () => {
  const p = tierPrice({ kwp: 100, tier: 'standard', segment: 'commercial', termYears: 3 });
  assert.equal(p.ratePerKwpYear, 400);
  assert.equal(p.rateFee, 40000);
  assert.equal(p.yearlyFee, 60000, 'the section A2 minimum annual fee for a commercial site applies');
  assert.equal(p.contractValue, 180000);
  // Above the minimum the fee is exactly kWp x rate x years.
  const big = tierPrice({ kwp: 200, tier: 'standard', segment: 'commercial', termYears: 3 });
  assert.equal(big.yearlyFee, 80000);
  assert.equal(big.contractValue, 240000);
  assert.equal(big.minimumFeeApplied, false);
});

test('the policy is the note\'s section A2 table; nothing priced from a missing size, tier or segment', () => {
  assert.deepEqual(OM_DEFAULTS.ratesEgpPerKwpYear, { essential: { home: 400, commercial: 230, farm: 200 }, standard: { home: 650, commercial: 400, farm: 350 }, premium: { home: 950, commercial: 600, farm: 500 } });
  assert.deepEqual(OM_DEFAULTS.minimumFeeEgp, { home: 14500, commercial: 60000, farm: 60000 });
  assert.equal(OM_DEFAULTS.escalationPct, 0.1, 'A7 MD decision 17 Dec 2026: a fixed 10% a year, editable in Pricing Config');
  assert.equal(OM_DEFAULTS.levers, null, 'M8 - the EPC levers apply until the MD sets an O&M policy');
  assert.equal(tierPrice({ kwp: 0, tier: 'standard', segment: 'home' }), null);
  assert.equal(tierPrice({ kwp: 10, tier: null, segment: 'home' }), null);
  assert.equal(omSegmentFor({ category: 'Agriculture Pumping' }), 'farm');
  assert.equal(omSegmentFor({ segment: 'villa' }), 'home');
  assert.equal(omSegmentFor({ category: 'On-Grid C&I' }), 'commercial');
});

test('the MD edits the policy as data (validated); bad values are refused', () => {
  const next = validateOm({ ratesEgpPerKwpYear: { standard: { commercial: 420 } }, minimumFeeEgp: { home: 15000 }, escalationPct: 0.07 }, OM_DEFAULTS);
  assert.equal(next.ratesEgpPerKwpYear.standard.commercial, 420);
  assert.equal(next.ratesEgpPerKwpYear.standard.home, 650, 'untouched values stay');
  assert.equal(next.minimumFeeEgp.home, 15000);
  assert.equal(next.escalationPct, 0.07);
  assert.throws(() => validateOm({ ratesEgpPerKwpYear: { premium: { farm: -1 } } }, OM_DEFAULTS), /between 0 and/);
  assert.throws(() => validateOm({ levers: { ...V13, salesBonusPct: 0.6, engineeringIncentivePct: 0.5 } }, OM_DEFAULTS), /below 100%/);
});

test('M7 / M8 / M-T6 (pure): price = cost x O&M markup (at least the minimum fee); a cost build above the tier price is a red flag needing the MD', () => {
  const lines = [costLine({ type: 'personnel', qty: 200, unit: 'h', rate: 300 }), costLine({ type: 'subcontract', qty: 4, rate: 9000 }), costLine({ type: 'transportation', qty: 8, rate: 1500, region: REGION })];
  const yearlyCost = 200 * 300 + 4 * 9000 + 8 * 1500; // 108,000
  const r = priceContract({ kwp: 100, tier: 'standard', segment: 'commercial', termYears: 1, costLines: lines }, { levers: V13, method: 'gp', markupMultiplier });
  assert.equal(r.yearlyCost, yearlyCost);
  const m = markupMultiplier(V13, 'gp');
  assert.equal(r.markupPrice, Math.round(yearlyCost * (1 + m) * 100) / 100);
  assert.equal(r.yearlyFee, r.markupPrice, 'above the minimum fee, the markup price is the fee');
  assert.ok(r.flags.some(f => f.code === 'COST_ABOVE_TIER_PRICE'), 'cost 108,000 > tier price 60,000');
  assert.equal(r.redFlag, true);
  assert.equal(r.mdRequired, true);
  // A cheap cost build is lifted to the minimum fee and is not flagged.
  const cheap = priceContract({ kwp: 100, tier: 'standard', segment: 'commercial', termYears: 3, costLines: [costLine({ type: 'monitoring', qty: 1, rate: 5000 })] }, { levers: V13, method: 'gp', markupMultiplier });
  assert.equal(cheap.yearlyFee, 60000);
  assert.equal(cheap.redFlag, false);
  assert.equal(cheap.mdRequired, false);
  // "Insurance and other" needs a reason.
  assert.throws(() => costLine({ type: 'other', qty: 1, rate: 100 }), /needs a reason/);
});

test('M9: MD sign-off when the contract value (yearly fee x years) is above EGP 1.5M', () => {
  const r = priceContract({ kwp: 1000, tier: 'premium', segment: 'commercial', termYears: 5, costLines: [costLine({ type: 'personnel', qty: 1, rate: 400000 })] }, { levers: V13, method: 'gp', markupMultiplier });
  assert.equal(r.yearlyFee, r.markupPrice);
  assert.equal(r.contractValue, Math.round(r.yearlyFee * 5 * 100) / 100);
  assert.ok(r.contractValue > 1500000);
  assert.ok(r.mdReasons.some(x => /Contract value above EGP 1,500,000/.test(x)));
});

// ------------------------------------------------------------------ database

let MaterialItem, RatesConfig, User, CommercialProject, CommercialRevision, PricingConfig, OmContract, Lead, Activity;
let revisionService, revisionOptions, ratesMatrix, omContractService, proposalService, handoff, leadService;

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
  OmContract = require('../../models/commercial/commercialOmContractModel');
  Lead = require('../../models/crm/leadModel');
  Activity = require('../../models/crm/activityModel');
  require('../../models/crm/stageHistoryModel');
  require('../../models/commercial/commercialProposalModel');
  revisionService = require('../../services/commercial/revisionService');
  revisionOptions = require('../../services/commercial/revisionOptions');
  ratesMatrix = require('../../services/commercial/ratesMatrix');
  omContractService = require('../../services/commercial/omContractService');
  proposalService = require('../../services/commercial/proposalService');
  handoff = require('../../services/crm/commercialHandoffService');
  leadService = require('../../services/crm/leadService');
  await Promise.all([MaterialItem, RatesConfig, User, CommercialProject, CommercialRevision, PricingConfig, OmContract, Lead, Activity].map(m => m.init()));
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
  await PricingConfig.create({ key: 'default', version: 1, pricingMethod: 'gp', levers: { ...V13, categoryAdditionPct: 0, discountPct: 0, supplierDiscountPct: 0 }, salesLimits: { categoryAdditionDefaultPct: 0 }, note: 'seed' });
  await RatesConfig.create(ratesMatrix.referenceMatrix('Egypt'));
  const NOW = new Date();
  const mk = (category, brand, model, unitPrice, attrs) => MaterialItem.create({ category, brand, model, spec: '', unit: 'pcs', unitPrice, attrs, sourceWorkbook: 't', sourceSheet: 't', key: `${brand} | ${model} | ${code}`, effectiveDate: NOW, referenceCheckedAt: NOW });
  const inverter = await mk('Hybrid Inverter', 'Deye', 'SUN-12K-SG04LP3', 85000, { ratedKw: 12 });
  const battery = await mk('Lithium Batteries', 'Pylontech', 'US5000', 42000, { voltageV: 48, capacityAh: 100, ratedDischargeKw: 4.8 });
  const input = { ...HYBRID_MANDATORY_INPUTS, hybridInverterKey: inverter.key, batteryKey: battery.key };
  const customer = await User.create({ name: 'OM Customer', email: `om.${code}.${Date.now()}@reservia.test`, password: 'x', type: 'online', phone: `0100${code}` });
  const project = await CommercialProject.create({ projectCode: `HYB-${code}`, name: 'OM Hybrid', customer: customer._id, country: 'Egypt', region: REGION, category: 'Hybrid', dealNumber: `DEAL-2026-${code}` });
  const revision = await revisionService.createRevision(project._id, input, {});
  return { project, revision, input, customer };
}

const MD = { user: { _id: new mongoose.Types.ObjectId(), name: 'Maha MD' }, roles: ['md'] };
const BDM = { user: { _id: new mongoose.Types.ObjectId(), name: 'Bassem BDM' }, roles: ['bdm'] };
const SALES = { user: { _id: new mongoose.Types.ObjectId(), name: 'Sara Sales' }, roles: ['sales'] };

maybeTest('M-T2 / M4: the O&M section is off by default; 100 kWp factory Standard 3 years = EGP 60,000 a year (minimum fee applied, noted on the BOQ line) x 3 = 180,000 - EPC net, GP and approvals unchanged; it carries into the proposal data', async () => {
  const { project, revision } = await seedProject('300001');
  const before = await CommercialRevision.findById(revision._id).lean();
  assert.ok(!before.omSection, 'off by default');
  await revisionService.setOmSection(revision._id, { enabled: true, tier: 'standard', termYears: 3 }, { roles: ['bdm'] });
  const after = await CommercialRevision.findById(revision._id).lean();
  assert.deepEqual(after.omSection, { enabled: true, tier: 'standard', termYears: 3, segment: null });
  assert.equal(after.pricing.netExclVat, before.pricing.netExclVat, 'EPC net unchanged');
  assert.equal(after.pricing.grossInclVat, before.pricing.grossInclVat);
  assert.equal(after.pricing.cogs, before.pricing.cogs);
  assert.deepEqual(after.approvalBasis, before.approvalBasis, 'the EPC approval basis is not touched');
  const { omOfferFor } = require('../../services/commercial/omSection');
  if (!revisionOptions.optionCapacity(after).designKwp) {
    // This hybrid fixture's result carries no design kWp: the fee is NOT priced from a guess.
    assert.equal(omOfferFor(after, project, OM_DEFAULTS).incomplete, true);
  }
  // M-T2: a 100 kWp factory.
  await CommercialRevision.updateOne({ _id: revision._id }, { $set: { 'pricing.designKwp': 100 } });
  const priced = await CommercialRevision.findById(revision._id).lean();
  const offer = omOfferFor(priced, project, OM_DEFAULTS);
  assert.equal(revisionOptions.optionCapacity(priced).designKwp, 100);
  assert.equal(offer.kwp, 100, 'quantity = design kWp');
  assert.equal(offer.ratePerKwpYear, 400, 'factory / commercial Standard rate');
  assert.equal(offer.rateFee, 40000);
  assert.equal(offer.minimumFeeApplied, true);
  assert.equal(offer.yearlyFee, 60000, 'the EGP 60,000 minimum annual fee applies');
  assert.equal(offer.contractValue, 180000, '60,000 a year x 3 years');
  assert.equal(offer.minimumFeeNote, 'Minimum annual fee applied: 100 kWp x EGP 400 = EGP 40,000 is below the EGP 60,000 minimum, so the yearly fee is EGP 60,000.');
  assert.equal(offer.escalationPct, 0.1);
  // The proposal: the O&M fee beside the EPC price, never in it.
  const proj = await CommercialProject.findById(project._id).populate('customer', 'name');
  const rev = await CommercialRevision.findById(revision._id);
  const data = proposalService.buildProposalData({ project: proj, revision: rev, proposalNumber: 'P-1', issueDate: new Date(), settings: require('../../services/commercial/dealEngineSettings').proposalSettings({}), omPolicy: OM_DEFAULTS });
  assert.equal(data.pricing.netExclVat, before.pricing.netExclVat, 'the EPC price in the proposal is unchanged');
  assert.equal(data.omOffer.yearlyFee, 60000, 'the O&M fee is printed separately under it');
  assert.equal(data.omOffer.contractValue, 180000);
  assert.ok(data.omOffer.minimumFeeNote);
  const { renderProposalPdf } = require('../../services/commercial/proposalPdf');
  const pdf = await renderProposalPdf({ ...data, ...{ } }, { copy: 'customer', draft: true });
  assert.ok(pdf.length > 1000);
  // Switched off again: gone.
  await revisionService.setOmSection(revision._id, { enabled: false }, { roles: ['md'] });
  assert.equal(omOfferFor(await CommercialRevision.findById(revision._id).lean(), project, OM_DEFAULTS), null);
  // Technical (no proposal edit) can not set it.
  await assert.rejects(() => revisionService.setOmSection(revision._id, { enabled: true, tier: 'essential', termYears: 1 }, { roles: ['technical'] }), /set by the MD, the S&C Director, the BDM or Sales/);
});

maybeTest('M4: the O&M section can be on one proposal option only (e.g. option C "with 3-year O&M")', async () => {
  const { revision } = await seedProject('300002');
  await revisionService.addOption(revision._id, { fromKey: 'A', name: 'Plus' });
  await revisionService.addOption(revision._id, { fromKey: 'A', name: 'With O&M' });
  await revisionOptions.runInOptionScope('C', () => revisionService.setOmSection(revision._id, { enabled: true, tier: 'standard', termYears: 3 }, { roles: ['bdm'] }));
  const stored = await CommercialRevision.findById(revision._id).lean();
  const opt = k => stored.options.find(o => o.key === k);
  assert.equal(opt('C').omSection.enabled, true);
  assert.ok(!opt('A').omSection?.enabled, 'A unchanged');
  assert.ok(!opt('B').omSection?.enabled, 'B unchanged');
  assert.ok(!stored.omSection?.enabled, 'the stored top level (Option A) unchanged');
});

maybeTest('P7 (Scope template C "with O&M"): an option added with an O&M section starts as a copy with the section on; a bad choice adds nothing', async () => {
  const { revision } = await seedProject('300012');
  await assert.rejects(() => revisionService.addOption(revision._id, { fromKey: 'A', name: 'With O&M', omSection: { enabled: true, tier: 'gold', termYears: 3 } }), /Choose the O&M tier/);
  assert.ok(!(await CommercialRevision.findById(revision._id).lean()).options?.length, 'nothing was added');
  await revisionService.addOption(revision._id, { fromKey: 'A', name: 'With 3-year O&M', omSection: { enabled: true, tier: 'standard', termYears: 3 } });
  const stored = await CommercialRevision.findById(revision._id).lean();
  const b = stored.options.find(o => o.key === 'B');
  assert.equal(b.name, 'With 3-year O&M');
  assert.deepEqual(b.omSection, { enabled: true, tier: 'standard', termYears: 3, segment: null });
  assert.equal(b.pricing.netExclVat, stored.options.find(o => o.key === 'A').pricing.netExclVat, 'same EPC price as the option it copies');
});

maybeTest('M-T4 / M5: "Add O&M contract" on a Won project creates DEAL-xxx-OM1 (then OM2); the EPC project and revision are unchanged; only Won projects; sales can not', async () => {
  const { project, revision } = await seedProject('300003');
  await assert.rejects(() => omContractService.createFromProject(project._id, {}, MD), /for a Won project/);
  await CommercialProject.updateOne({ _id: project._id }, { $set: { outcome: 'Won', estimatedKwp: 25 } });
  const projBefore = await CommercialProject.findById(project._id).lean();
  const revBefore = await CommercialRevision.findById(revision._id).lean();
  await assert.rejects(() => omContractService.createFromProject(project._id, {}, SALES), /MD, the S&C Director or the BDM/);
  const om1 = await omContractService.createFromProject(project._id, { tier: 'standard', termYears: 3 }, BDM);
  assert.equal(om1.dealNumber, 'DEAL-2026-300003-OM1');
  assert.equal(om1.category, 'O&M Services');
  assert.match(om1.code, /^OMS-\d{6}$/);
  assert.equal(om1.sites[0].kwp, revisionOptions.optionCapacity(revBefore).designKwp || 25, 'the installed size: the accepted revision design kWp, else the project estimated capacity');
  assert.equal(om1.sites[0].builtByReservia, true);
  assert.equal(om1.conditionSurvey.required, false);
  const om2 = await omContractService.createFromProject(project._id, {}, MD);
  assert.equal(om2.dealNumber, 'DEAL-2026-300003-OM2');
  assert.deepEqual(await CommercialProject.findById(project._id).lean(), projBefore, 'the EPC project is untouched');
  assert.deepEqual(await CommercialRevision.findById(revision._id).lean(), revBefore, 'its revision (and approvals) untouched');
});

maybeTest('M-T5 / M6: a standalone O&M project for a third-party system is category O&M Services, code OMS-000001, and needs a condition survey before pricing', async () => {
  const customer = await User.create({ name: 'Third Party Farm', email: `tp.${Date.now()}@reservia.test`, password: 'x', type: 'online' });
  const c = await omContractService.createStandalone({ customer: customer._id, segment: 'farm', tier: 'essential', termYears: 1, sites: [{ name: 'Farm pump', kwp: 41.8, inverterBrand: 'Growatt', commissioningYear: 2022, builtByReservia: false }] }, MD);
  assert.equal(c.code, 'OMS-000001');
  assert.equal(c.category, 'O&M Services');
  assert.equal(c.origin, 'standalone');
  assert.equal(c.conditionSurvey.required, true);
  await omContractService.update(c._id, { costLines: [{ type: 'monitoring', qty: 1, rate: 3000 }] }, MD);
  await assert.rejects(() => omContractService.approve(c._id, {}, MD), /condition survey before pricing/);
  await omContractService.update(c._id, { conditionSurvey: { done: true, note: 'Strings and inverter checked' } }, MD);
  const approved = await omContractService.approve(c._id, {}, MD);
  assert.equal(approved.status, 'Approved');
  await assert.rejects(() => omContractService.createStandalone({ customer: customer._id, sites: [] }, MD), /at least one installed system/);
});

maybeTest('M-T6 / M9: a cost build above the tier price is flagged red; release is blocked until the MD approves with a reason; a later price change resets the approval', async () => {
  const customer = await User.create({ name: 'Factory Co', email: `fc.${Date.now()}@reservia.test`, password: 'x', type: 'online' });
  const c = await omContractService.createStandalone({ customer: customer._id, segment: 'commercial', tier: 'standard', termYears: 1, sites: [{ name: 'Roof', kwp: 100, builtByReservia: true }] }, BDM);
  const priced = await omContractService.update(c._id, { costLines: [{ type: 'personnel', qty: 200, unit: 'h', rate: 300 }, { type: 'subcontract', qty: 4, rate: 9000 }] }, BDM);
  assert.ok(priced.pricing.flags.some(f => f.code === 'COST_ABOVE_TIER_PRICE'));
  assert.equal(priced.pricing.redFlag, true);
  await assert.rejects(() => omContractService.issue(c._id, BDM), /Only an approved/);
  await assert.rejects(() => omContractService.approve(c._id, { reason: 'ok' }, BDM), err => err.statusCode === 403 && /MD approval required/.test(err.message));
  await assert.rejects(() => omContractService.approve(c._id, {}, MD), /Give the reason/);
  const ok = await omContractService.approve(c._id, { reason: 'Strategic client - accepted below tier' }, MD);
  assert.equal(ok.status, 'Approved');
  assert.equal(ok.approval.reason, 'Strategic client - accepted below tier');
  // A changed cost build after approval resets it.
  const changed = await omContractService.update(c._id, { costLines: [{ type: 'personnel', qty: 210, unit: 'h', rate: 300 }, { type: 'subcontract', qty: 4, rate: 9000 }] }, BDM);
  assert.equal(changed.status, 'Draft');
  assert.equal(changed.approval.approvedAt, null);
});

maybeTest('M-T7 / M11: Won creates the service contract - quarterly invoices in advance, visit / cleaning work orders, renewal reminder 60 days before expiry (on the CRM lead too)', async () => {
  const customer = await User.create({ name: 'Villa Owner', email: `vo.${Date.now()}@reservia.test`, password: 'x', type: 'online' });
  const { lead } = await leadService.intakeLead({ phone: '01055500011', channel: 'phone', source: 'Referral', dealType: 'om_contract', systemSizeKwp: 10 });
  const c = await omContractService.createStandalone({ customer: customer._id, segment: 'home', tier: 'standard', termYears: 3, sites: [{ name: 'Villa', kwp: 10, builtByReservia: true }] }, MD);
  await OmContract.updateOne({ _id: c._id }, { $set: { crmLead: lead._id } });
  await omContractService.update(c._id, { costLines: [{ type: 'personnel', qty: 16, unit: 'h', rate: 300 }] }, MD);
  await omContractService.approve(c._id, {}, MD);
  await assert.rejects(() => omContractService.markWon(c._id, {}, MD), /Only an issued/);
  await omContractService.issue(c._id, MD);
  const won = await omContractService.markWon(c._id, { startDate: '2027-01-01' }, MD);
  assert.equal(won.status, 'Won');
  const sc = won.serviceContract;
  assert.equal(sc.startDate, '2027-01-01');
  assert.equal(sc.endDate, '2029-12-31');
  const invoices = sc.schedule.filter(s => s.kind === 'invoice');
  assert.equal(invoices.length, 12, 'quarterly over 3 years');
  assert.equal(invoices[0].dueDate, '2027-01-01', 'in advance - at the start of each quarter');
  assert.equal(Math.round(invoices.reduce((s, i) => s + i.amountEgp, 0) * 100) / 100, won.pricing.yearlyFee * 3);
  assert.equal(sc.schedule.filter(s => s.kind === 'visit').length, 2 * 3, 'Standard: 2 visits a year');
  assert.equal(sc.schedule.filter(s => s.kind === 'cleaning').length, 4 * 3, 'Standard: 4 cleanings a year');
  assert.equal(sc.renewalReminderAt, '2029-11-01', '60 days before 2029-12-31');
  const note = await Activity.findOne({ lead: lead._id, type: 'system', body: /Renewal reminder: 2029-11-01/ });
  assert.ok(note, 'the renewal reminder is on the CRM lead timeline');
  assert.equal((await omContractService.renewalsDue('2029-11-01')).length, 1);
  assert.equal((await omContractService.renewalsDue('2029-10-31')).length, 0);
});

maybeTest('M-T1 / M1-M3: an O&M lead for an existing customer opens an O&M record at Request Proposal - linked to that customer, no duplicate customer, no solar project', async () => {
  const existing = await User.create({ name: 'Existing Customer', email: `ex.${Date.now()}@reservia.test`, password: 'x', type: 'online', role: 'user', phone: '01066600077' });
  const usersBefore = await User.countDocuments();
  const { lead } = await leadService.intakeLead({ phone: '01066600077', channel: 'phone', source: 'Referral', name: 'Existing Customer', governorate: 'Cairo', dealType: 'om_contract', systemSizeKwp: 50, omInverterBrand: 'SMA', omCommissioningYear: 2021, omBuiltByReservia: false, customer: String(existing._id) });
  const stored = await Lead.findById(lead._id).lean();
  assert.equal(stored.dealType, 'om_contract');
  assert.equal(stored.om.inverterBrand, 'SMA');
  assert.equal(String(stored.customer), String(existing._id));
  const result = await handoff.syncLeadEvent(lead._id, 'proposal', {});
  assert.equal(result.ok, true);
  const c = result.omContract;
  assert.equal(String(c.customer), String(existing._id), 'linked to the existing customer');
  assert.equal(c.origin, 'lead');
  assert.equal(c.sites[0].kwp, 50);
  assert.equal(c.sites[0].inverterBrand, 'SMA');
  assert.equal(c.conditionSurvey.required, true, 'third-party system');
  assert.equal(await User.countDocuments(), usersBefore, 'no duplicate customer');
  assert.equal(await CommercialProject.countDocuments(), 0, 'no solar project opened');
  // Idempotent - a retry returns the same record.
  const again = await handoff.syncLeadEvent(lead._id, 'proposal', {});
  assert.equal(String(again.omContract._id), String(c._id));
  // Won in the CRM is gated on the O&M contract being issued.
  assert.match(await handoff.wonGateBlockerFor(await Lead.findById(lead._id)), /approve and issue it/);
});

maybeTest('M-T8 / M12: recurring O&M revenue is reported separately from EPC', async () => {
  const customer = await User.create({ name: 'Rev Co', email: `rv.${Date.now()}@reservia.test`, password: 'x', type: 'online' });
  const c = await omContractService.createStandalone({ customer: customer._id, segment: 'commercial', tier: 'essential', termYears: 5, sites: [{ name: 'Plant', kwp: 500, builtByReservia: true }] }, MD);
  const priced = await omContractService.update(c._id, { costLines: [{ type: 'personnel', qty: 40, unit: 'h', rate: 300 }] }, MD);
  // 500 kWp Essential commercial = 115,000 tier price; cost x markup is far below it -> flagged (M8), so the MD signs with a reason.
  assert.ok(priced.pricing.flags.some(f => f.code === 'BELOW_TIER_RATE'));
  await omContractService.approve(c._id, { reason: 'Pilot contract - price agreed' }, MD);
  await omContractService.issue(c._id, MD);
  const won = await omContractService.markWon(c._id, { startDate: '2026-12-01' }, MD);
  const summary = await omContractService.omSummary();
  assert.equal(summary.wonContracts, 1);
  assert.equal(summary.activeContracts, 1);
  assert.equal(summary.annualRecurringRevenueEgp, won.pricing.yearlyFee);
  assert.equal(summary.totalContractValueEgp, won.pricing.yearlyFee * 5);
  assert.equal(await CommercialProject.countDocuments(), 0, 'nothing written into the EPC projects the EPC KPIs read');
  // Non-selling roles never see the fee.
  const shaped = omContractService.shapeForRole(await omContractService.get(c._id), false);
  assert.equal(shaped.pricing, undefined);
  assert.equal(shaped.costLines, undefined);
  assert.ok(shaped.serviceContract.schedule.every(s => s.kind !== 'invoice'));
});

maybeTest('M10: the O&M proposal PDF renders on the letterhead (draft until issued)', async () => {
  const customer = await User.create({ name: 'Pdf Co', email: `pdf.${Date.now()}@reservia.test`, password: 'x', type: 'online' });
  const c = await omContractService.createStandalone({ customer: customer._id, segment: 'home', tier: 'premium', termYears: 1, sites: [{ name: 'Villa', kwp: 12, builtByReservia: true }] }, MD);
  await omContractService.update(c._id, { costLines: [{ type: 'consumables', qty: 12, rate: 200 }] }, MD);
  const { omProposalData, renderOmProposalPdf } = require('../../services/commercial/omProposalPdf');
  const { proposalSettings } = require('../../services/commercial/dealEngineSettings');
  const data = omProposalData(await omContractService.get(c._id), { settings: proposalSettings({}), policy: OM_DEFAULTS, customerName: 'Pdf Co' });
  assert.equal(data.yearlyFee, 14500, 'a 12 kWp Premium home is 11,400 a year at the rate - the minimum fee applies');
  assert.equal(data.escalationPct, 0.1, 'A7: the fixed 10% a year is printed on the O&M proposal');
  assert.equal(omProposalData(await omContractService.get(c._id), { settings: proposalSettings({}), policy: { ...OM_DEFAULTS, escalationPct: null }, customerName: 'Pdf Co' }).escalationPct, null);
  assert.equal(data.paymentTerms, 'Quarterly in advance');
  const pdf = await renderOmProposalPdf(data, { draft: true });
  assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
});
