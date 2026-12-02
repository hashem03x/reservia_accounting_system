const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// "Deal Engine Change: GP, Bonus and EBITDA Pricing" (2 Dec 2026, Config v13) - the document's
// acceptance tests and the mandatory worked example (HYB-000001's COGS 243,793), plus the method
// switch over a real revision (historical revisions keep their v12 pricing), the ERP handover budget
// and planned margin, the GP floor and the customer proposal. Local database only.

const DB_URI = process.env.TEST_DB_URI || 'mongodb://127.0.0.1:27017/reversia_test_pricing_v13?replicaSet=testset';
if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(DB_URI)) throw new Error(`Refusing to run against a non-local database: ${DB_URI}`);

const P = require('../../services/commercial/commercialPricingService');

let MaterialItem, RatesConfig, User, CommercialProject, CommercialRevision, PricingConfig, cfg, revisionService, boqService, ratesMatrix, wonToErp, approvals, perms, migrateV13;
const REGION = 'Cairo - 10th of Ramadan';

before(async () => {
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  MaterialItem = require('../../models/commercial/materialItemModel');
  RatesConfig = require('../../models/commercial/ratesConfigModel');
  User = require('../../models/userModel');
  CommercialProject = require('../../models/commercial/commercialProjectModel');
  CommercialRevision = require('../../models/commercial/commercialRevisionModel');
  PricingConfig = require('../../models/commercial/pricingConfigModel');
  cfg = require('../../services/commercial/pricingConfigService');
  revisionService = require('../../services/commercial/revisionService');
  boqService = require('../../services/commercial/boqService');
  ratesMatrix = require('../../services/commercial/ratesMatrix');
  wonToErp = require('../../services/crm/wonToErpService');
  approvals = require('../../services/commercial/approvalService');
  perms = require('../../utils/commercial/dealEnginePermissions');
  ({ migratePricingConfigV13: migrateV13 } = require('../../scripts/migratePricingConfigV13'));
  await Promise.all([MaterialItem, RatesConfig, User, CommercialProject, CommercialRevision, PricingConfig, PricingConfig.Audit].map(m => m.init()));
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  const names = (await mongoose.connection.db.listCollections().toArray()).map(c => c.name);
  await Promise.all(names.map(n => mongoose.connection.collection(n).deleteMany({})));
});

const r2 = n => Math.round(n * 100) / 100;
const V13 = { ...P.V13_DEFAULT_LEVERS, pricingMethod: 'gp' };
const COGS = 243793;
const quiet = () => {};

/** The worked example as priced by the SAME function a revision uses (boqService.priceBoq), one BOQ line. */
const worked = (extra = {}) => boqService.priceBoq({ boqTotal: COGS, kWp: 5, vatPct: 0.14, levers: V13, lines: [{ component: 'BOQ', qty: 1, total: COGS, categoryAdditionPct: 0, discountPct: 0, ...extra }] });

test('worked example (HYB-000001 COGS 243,793, OH 34 / C 2 / P 10 / SB 8 / EI 2, VAT 14%): every figure of the document', () => {
  const p = worked();
  assert.equal(p.pricingMethod, 'gp');
  assert.ok(Math.abs(p.markupMultiplier - 0.46 / 0.9) < 1e-12, 'm = 0.46 / 0.90 = 0.5111...');
  const expected = { cogs: 243793.0, grossProfit: 124605.31, salesBonusAmt: 9968.42, engineeringIncentiveAmt: 2492.11, overheadAmt: 82889.62, contingencyAmt: 4875.86, ebitda: 24379.3, netExclVat: 368398.31, grossInclVat: 419974.07 };
  for (const [k, v] of Object.entries(expected)) assert.equal(r2(p[k]), v, k);
  assert.equal(Math.round(p.grossProfitPct * 1000) / 10, 33.8, 'GP 33.8% of net');
  assert.equal(r2(p.vatAmt), r2(p.netExclVat * 0.14), 'VAT 14% of net');
  assert.equal(r2(p.ebitda), r2(p.profitAmt), 'with no category addition or discount, EBITDA = the profit lever');
  assert.equal(r2(p.ebitdaPctOfNet * 100), r2(24379.3 / 368398.31 * 100));
  assert.equal(r2(p.ebitdaPctOfGp * 100), r2(24379.3 / 124605.31 * 100));
  // The v12 column of the same document (markup-pool method) still reproduces.
  const v12 = P.priceCommercialRevision({ cogs: COGS, ...P.V13_DEFAULT_LEVERS, vatPct: 0.14 });
  assert.deepEqual([r2(v12.grossProfit), r2(v12.salesBonusAmt), r2(v12.engineeringIncentiveAmt), r2(v12.netExclVat)], [123359.26, 8971.58, 2242.9, 367152.26]);
});

test('BOQ line allocation: each line sells at cost x (1 + m); line GP = selling - cost; the lines reconcile with the project GP and net', () => {
  const lines = [
    { component: 'Inverter', qty: 1, total: 120000 },
    { component: 'Battery', qty: 2, total: 100000 },
    { component: 'Installation', qty: 1, total: 23793 },
  ].map(l => ({ ...l, categoryAdditionPct: 0, discountPct: 0 }));
  const priced = P.priceLines(lines, V13);
  const m = 0.46 / 0.9;
  priced.forEach((l, i) => {
    assert.ok(Math.abs(l.lineSellingTotal - lines[i].total * (1 + m)) < 1e-6, `${l.component} selling`);
    assert.ok(Math.abs(l.markupAmt - lines[i].total * m) < 1e-6, `${l.component} markup = m x cost`);
    assert.ok(Math.abs(l.lineMargin - (l.lineSellingTotal - lines[i].total)) < 1e-9, `${l.component} line GP`);
  });
  const p = boqService.priceBoq({ boqTotal: COGS, kWp: 5, vatPct: 0.14, levers: V13, lines });
  assert.equal(r2(priced.reduce((s, l) => s + l.lineSellingTotal, 0)), r2(p.netExclVat), 'sum of line selling = net');
  assert.equal(r2(priced.reduce((s, l) => s + l.lineMargin, 0)), r2(p.grossProfit), 'sum of line GP = project GP');
  assert.equal(r2(p.netExclVat), 368398.31);
});

test('category addition: 5% on one line raises GP by exactly that amount and the bonuses (SB + EI) by 10% of it; EBITDA follows', () => {
  const lines = [{ component: 'Inverter', qty: 1, total: 143793 }, { component: 'Battery', qty: 1, total: 100000 }].map(l => ({ ...l, categoryAdditionPct: 0, discountPct: 0 }));
  const base = boqService.priceBoq({ boqTotal: COGS, kWp: 5, vatPct: 0.14, levers: V13, lines });
  const withCa = boqService.priceBoq({ boqTotal: COGS, kWp: 5, vatPct: 0.14, levers: V13, lines: [{ ...lines[0], categoryAdditionPct: 0.05 }, lines[1]] });
  const ca = 143793 * 0.05;
  assert.ok(Math.abs(withCa.grossProfit - base.grossProfit - ca) < 1e-6, 'GP + CA');
  assert.ok(Math.abs(withCa.netExclVat - base.netExclVat - ca) < 1e-6, 'net + CA');
  const bonus = p => p.salesBonusAmt + p.engineeringIncentiveAmt;
  assert.ok(Math.abs(bonus(withCa) - bonus(base) - ca * 0.1) < 1e-6, 'bonuses + 10% of CA');
  assert.ok(Math.abs(withCa.salesBonusAmt - base.salesBonusAmt - ca * 0.08) < 1e-6, 'sales bonus + 8% of CA');
  assert.ok(Math.abs(withCa.ebitda - base.ebitda - ca * 0.9) < 1e-6, 'EBITDA + 90% of CA');
  assert.ok(Math.abs(withCa.overheadAmt - base.overheadAmt) < 1e-9 && Math.abs(withCa.contingencyAmt - base.contingencyAmt) < 1e-9, 'overhead and contingency stay on COGS');
});

test('discount: lowers GP by the discount and the bonuses by 10% of it', () => {
  const base = worked();
  const disc = worked({ discountPct: 0.03 });
  const d = COGS * 0.03;
  assert.ok(Math.abs(base.grossProfit - disc.grossProfit - d) < 1e-6);
  assert.ok(Math.abs((base.salesBonusAmt + base.engineeringIncentiveAmt) - (disc.salesBonusAmt + disc.engineeringIncentiveAmt) - d * 0.1) < 1e-6);
  assert.ok(Math.abs(base.ebitda - disc.ebitda - d * 0.9) < 1e-6);
});

test('GP floor: tested against the new GP (net - COGS); a discount that takes it below the floor is refused; approvals use the same GP', () => {
  const salesLimits = { categoryAdditionDefaultPct: 0, categoryAdditionMinPct: null, categoryAdditionMaxPct: null, discountMaxPct: 0.2, concessionCeilingPct: null, gpFloorPct: 0.31 };
  const p = worked();
  // GP 33.8% passes a 31% floor (the old "GP after bonus" would have been (124,605 - 12,461) / 368,398 = 30.4% - below it).
  assert.doesNotThrow(() => perms.assertSalesPricingWithinLimits(['sales'], p, salesLimits));
  const deep = worked({ discountPct: 0.1 });
  assert.ok(deep.grossProfitPct < 0.31);
  assert.throws(() => perms.assertSalesPricingWithinLimits(['sales'], deep, salesLimits), /below the 31% floor/);
  // Approvals (MD sign-off reasons): the same GP definition - 33.8% clears the 15% default floor.
  const rev = { pricing: { ...p }, boqLines: [], stage1: {}, stage2: {} };
  assert.ok(!approvals.mdSignoffReasons(rev).some(r => /Gross profit below/.test(r)));
  const losing = { pricing: { ...p, netExclVat: COGS * 1.1 }, boqLines: [], stage1: {}, stage2: {} };
  assert.ok(approvals.mdSignoffReasons(losing).some(r => /Gross profit below/.test(r)), 'GP 9.1% (net - COGS) is below the floor');
});

test('invalid configuration: SB + EI >= 100% is refused on save (levers and category overrides), in the preview and in the engine', async () => {
  await cfg.getActiveConfig();
  await assert.rejects(() => cfg.updateConfig({ note: 'x', levers: { salesBonusPct: 0.5, engineeringIncentivePct: 0.5 } }, {}), /must be below 100%/);
  // Category overrides are not taken any more (any value is refused, an invalid one included).
  await assert.rejects(() => cfg.updateConfig({ note: 'x', categoryOverrides: { Hybrid: { salesBonusPct: 0.5, engineeringIncentivePct: 0.5 } } }, {}), /Per-category pricing overrides are no longer used/);
  assert.equal((await cfg.getActiveConfig()).version, 1, 'nothing saved');
  assert.match(cfg.previewLevers({ salesBonusPct: 0.6, engineeringIncentivePct: 0.4 }).error, /below 100%/);
  assert.throws(() => P.priceCommercialRevision({ cogs: 1, vatPct: 0.14, salesBonusPct: 0.7, engineeringIncentivePct: 0.3, pricingMethod: 'gp' }), err => err.statusCode === 400);
  await assert.rejects(() => cfg.updateConfig({ note: 'x', pricingMethod: 'pool' }, {}), /cannot be switched back/);
});

test('Config v13: the activation saves a NEW version (GP method, OH 34 / C 2 / P 10 / SB 8 / EI 2, resulting GP 33.8%); earlier versions and audit history kept; a second run changes nothing', async () => {
  // A v12 record as production has it (no pricingMethod = markup-pool method).
  await PricingConfig.create({ key: 'default', version: 12, levers: { overheadPct: 0.32, contingencyPct: 0.02, profitPct: 0.1, salesBonusPct: 0.075, engineeringIncentivePct: 0.015, categoryAdditionPct: 0, discountPct: 0 }, salesLimits: { categoryAdditionDefaultPct: 0 }, note: 'v12' });
  await PricingConfig.Audit.create({ configKey: 'default', version: 12, before: null, after: { levers: { overheadPct: 0.32 } }, note: 'v12' });
  const v12 = await cfg.getActiveConfig();
  assert.equal(v12.pricingMethod, 'pool');
  const dry = await migrateV13({ dryRun: true, connect: false, log: quiet });
  assert.equal(dry.plannedVersion, 13);
  assert.equal((await cfg.getActiveConfig()).version, 12, 'dry run wrote nothing');
  const res = await migrateV13({ dryRun: false, connect: false, log: quiet });
  assert.equal(res.version, 13);
  const v13 = await cfg.getActiveConfig();
  assert.equal(v13.pricingMethod, 'gp');
  assert.deepEqual(v13.levers, { ...P.V13_DEFAULT_LEVERS });
  assert.equal(Math.round(v13.resultingGpPct * 1000) / 10, 33.8, 'Resulting GP % with no category addition or discount');
  const audits = await PricingConfig.Audit.find({ configKey: 'default' }).sort({ version: 1 }).lean();
  assert.deepEqual(audits.map(a => a.version), [12, 13], 'v12 audit row kept, v13 appended');
  assert.equal(audits[1].before.pricingMethod, 'pool');
  assert.equal(audits[1].after.pricingMethod, 'gp');
  assert.equal((await migrateV13({ dryRun: false, connect: false, log: quiet })).changed, false);
  // All values stay editable on the new method.
  const edited = await cfg.updateConfig({ note: 'edit', levers: { overheadPct: 0.36 } }, {});
  assert.deepEqual([edited.version, edited.pricingMethod, edited.levers.overheadPct], [14, 'gp', 0.36]);
});

/** A small Hybrid Price Book and a project - enough for real revisions. */
async function seedProject() {
  await RatesConfig.create(ratesMatrix.referenceMatrix('Egypt'));
  const NOW = new Date();
  const mk = (category, brand, model, unitPrice, attrs) => MaterialItem.create({ category, brand, model, spec: '', unit: 'pcs', unitPrice, attrs, sourceWorkbook: 't', sourceSheet: 't', key: `${brand} | ${model} | `, effectiveDate: NOW, referenceCheckedAt: NOW });
  const inverter = await mk('Hybrid Inverter', 'Deye', 'SUN-12K-SG04LP3', 85000, { ratedKw: 12 });
  const battery = await mk('Lithium Batteries', 'Pylontech', 'US5000', 42000, { voltageV: 48, capacityAh: 100 });
  const customer = await User.create({ name: 'Villa', email: `v.${Date.now()}@reservia.test`, password: 'x', type: 'online' });
  const project = await CommercialProject.create({ projectCode: 'HYB-000001', name: 'Hybrid Villa', customer: customer._id, country: 'Egypt', region: REGION, category: 'Hybrid', dealNumber: 'DEAL-2026-006' });
  return { project, input: { hybridInverterKey: inverter.key, hybridInverterQty: 1, batteryKey: battery.key, batteryQty: 2 } };
}

test('historical revisions: a revision priced on v12 keeps every stored figure through the v13 activation and a recalculation; a NEW revision uses v13', async () => {
  await PricingConfig.create({ key: 'default', version: 12, levers: { overheadPct: 0.32, contingencyPct: 0.02, profitPct: 0.1, salesBonusPct: 0.075, engineeringIncentivePct: 0.015, categoryAdditionPct: 0, discountPct: 0 }, salesLimits: { categoryAdditionDefaultPct: 0 }, note: 'v12' });
  const { project, input } = await seedProject();
  const rev1 = await revisionService.createRevision(project._id, input, {});
  assert.equal(rev1.pricing.pricingMethod, 'pool', 'priced with the v12 method');
  const stored = await CommercialRevision.collection.findOne({ _id: rev1._id });
  // HYB-000001 shape: net = COGS x (1 + 0.44 x 1.09), EBITDA = profit.
  assert.equal(r2(stored.pricing.netExclVat), r2(stored.pricing.cogs * (1 + 0.44 * 1.09)));
  assert.equal(r2(stored.pricing.ebitda), r2(stored.pricing.profitAmt));

  await migrateV13({ dryRun: false, connect: false, log: quiet });
  assert.deepEqual(await CommercialRevision.collection.findOne({ _id: rev1._id }), stored, 'the activation touches no revision');

  // Recalculating revision 1 keeps its v12 method and levers - the same figures.
  const recalc = await revisionService.recomputeCurrentRevision(rev1._id, input, {});
  assert.equal(recalc.pricing.pricingMethod, 'pool');
  for (const k of ['netExclVat', 'grossProfit', 'salesBonusAmt', 'engineeringIncentiveAmt', 'ebitda', 'grossInclVat']) assert.equal(r2(recalc.pricing[k]), r2(stored.pricing[k]), k);
  // Its line prices are reproduced by the breakdown with ITS method (pricingLeversOf).
  const lines = P.priceLines(recalc.boqLines.map(l => l.toObject ? l.toObject() : l), P.pricingLeversOf(recalc.pricing));
  assert.equal(r2(lines.reduce((s, l) => s + l.lineSellingTotal, 0)), r2(recalc.pricing.netExclVat));

  // A new revision of the project is priced with Config v13.
  const rev2 = await revisionService.createRevision(project._id, input, {});
  assert.equal(rev2.pricing.pricingMethod, 'gp');
  assert.equal(rev2.pricingConfigApplied.pricingMethod, 'gp');
  assert.ok(Math.abs(rev2.pricing.netExclVat - rev2.pricing.cogs * (1 + 0.46 / 0.9)) < 0.01, 'net = COGS x (1 + m)');
  assert.ok(Math.abs(rev2.pricing.salesBonusAmt - 0.08 * rev2.pricing.grossProfit) < 1e-6, 'bonus 8% of GP');
  assert.ok(Math.abs(rev2.pricing.ebitda - rev2.pricing.profitAmt) < 0.01, 'EBITDA = profit lever');
  assert.deepEqual(await CommercialRevision.collection.findOne({ _id: rev1._id }).then(r => r2(r.pricing.netExclVat)), r2(stored.pricing.netExclVat), 'revision 1 still on its own figures');
});

test('"apply the current configuration" on a v12 revision is the explicit way to re-price it with Config v13 (never automatic)', async () => {
  await PricingConfig.create({ key: 'default', version: 12, levers: { overheadPct: 0.32, contingencyPct: 0.02, profitPct: 0.1, salesBonusPct: 0.075, engineeringIncentivePct: 0.015, categoryAdditionPct: 0, discountPct: 0 }, salesLimits: { categoryAdditionDefaultPct: 0 }, note: 'v12' });
  const { project, input } = await seedProject();
  const rev = await revisionService.createRevision(project._id, input, {});
  await migrateV13({ dryRun: false, connect: false, log: quiet });
  assert.equal((await CommercialRevision.findById(rev._id).lean()).pricing.pricingMethod, 'pool', 'not re-priced by the activation');
  const applied = await revisionService.recomputeCurrentRevision(rev._id, input, { applyCurrentConfig: true });
  assert.deepEqual([applied.pricing.pricingMethod, applied.pricing.overheadPct, applied.pricing.salesBonusPct], ['gp', 0.34, 0.08]);
  assert.ok(Math.abs(applied.pricing.netExclVat - applied.pricing.cogs * (1 + 0.46 / 0.9)) < 0.01);
});

test('the production activation as decided: live levers kept (OH 36%), GP method, the Agriculture Pumping override cleared; category overrides never applied; per-project levers via the project Pricing Config', async () => {
  // Production as found: v14, pool method, OH 36 / C 2 / P 10 / SB 8 / EI 2, an Agriculture Pumping override.
  await PricingConfig.create({ key: 'default', version: 14, levers: { overheadPct: 0.36, contingencyPct: 0.02, profitPct: 0.1, salesBonusPct: 0.08, engineeringIncentivePct: 0.02, categoryAdditionPct: 0, discountPct: 0 }, categoryOverrides: { 'Agriculture Pumping': { overheadPct: 0.38, salesBonusPct: 0.055, engineeringIncentivePct: 0.05, categoryAdditionPct: 0.06 } }, salesLimits: { categoryAdditionDefaultPct: 0, gpFloorPct: 0.33 }, note: 'v14' });
  const live = await cfg.getActiveConfig();
  assert.equal(cfg.leversFor(live, 'Agriculture Pumping').overheadPct, 0.36, 'an override is not taken even before it is cleared');
  const res = await migrateV13({ dryRun: false, keepCurrentLevers: true, connect: false, log: quiet });
  assert.equal(res.version, 15);
  const v = await cfg.getActiveConfig();
  assert.deepEqual([v.pricingMethod, v.levers.overheadPct, v.levers.salesBonusPct, v.levers.engineeringIncentivePct, v.salesLimits.gpFloorPct], ['gp', 0.36, 0.08, 0.02, 0.33]);
  assert.deepEqual(v.categoryOverrides, {}, 'Agriculture override cleared');
  // m = 0.48 / 0.90 = 0.5333; resulting GP = m / (1 + m) = 34.8%.
  assert.ok(Math.abs(v.resultingGpPct - (0.48 / 0.9) / (1 + 0.48 / 0.9)) < 1e-12);
  assert.equal(Math.round(v.resultingGpPct * 1000) / 10, 34.8);
  // Overhead stays editable at any time.
  const edited = await cfg.updateConfig({ note: 'OH', levers: { overheadPct: 0.35 } }, {});
  assert.deepEqual([edited.version, edited.levers.overheadPct, edited.pricingMethod], [16, 0.35, 'gp']);
  // Agriculture levers per project: the project's own Pricing Config.
  const customer = await User.create({ name: 'Farm', email: `f.${Date.now()}@reservia.test`, password: 'x', type: 'online' });
  const farm = await CommercialProject.create({ projectCode: 'AGR-000001', name: 'Farm pump', customer: customer._id, country: 'Egypt', region: REGION, category: 'Agriculture Pumping', dealNumber: 'DEAL-2026-901' });
  await cfg.updateProjectConfig(farm._id, { note: 'farm levers', levers: { overheadPct: 0.38 } }, {});
  const eff = await cfg.getEffectiveConfig(farm._id);
  assert.equal(cfg.leversFor(eff, 'Agriculture Pumping').overheadPct, 0.38);
  assert.equal(eff.pricingMethod, 'gp');
});

test('ERP handover: budget = COGS + overhead + contingency + sales bonus + engineering incentive; planned margin = EBITDA; check row = 0', async () => {
  const p = worked({ categoryAdditionPct: 0.05 });
  const ChartOfAccount = require('../../models/accounting/chartOfAccountModel');
  await ChartOfAccount.init();
  await ChartOfAccount.create([
    { code: 'C-RM', name: 'Raw Materials', type: 'cogs' }, { code: 'C-OH', name: 'Project Overhead Allocation', type: 'cogs' }, { code: 'C-CT', name: 'Contingency', type: 'cogs' },
    { code: 'C-SB', name: 'Sales Bonus', type: 'cogs' }, { code: 'C-EI', name: 'Engineering Incentive', type: 'cogs' },
  ]);
  const revision = { boqLines: [{ component: 'BOQ equipment', total: COGS }], pricing: p };
  const config = { erpCostAccountCodes: { overhead: 'C-OH', contingency: 'C-CT', salesBonus: 'C-SB', engineeringIncentive: 'C-EI' } };
  const { lines, warnings } = await wonToErp.buildAverageCostLines(revision, config, null);
  assert.deepEqual(warnings, []);
  const budget = lines.reduce((s, l) => s + l.amount, 0);
  assert.equal(r2(budget), r2(COGS + p.overheadAmt + p.contingencyAmt + p.salesBonusAmt + p.engineeringIncentiveAmt), 'budget = COGS + OH + C + SB + EI');
  const check = wonToErp.computeBudgetCheck({ contractValue: p.netExclVat, totalAverageCost: budget, pricing: p });
  assert.equal(check.plannedMargin, r2(p.ebitda), 'planned margin = EBITDA');
  assert.equal(check.balanced, true);
  assert.ok(Math.abs(check.difference) < 0.02, `check row = 0 (${check.difference})`);
  assert.equal(check.details.budget.total, r2(budget));
  // The worked example without CA: planned margin = the profit lever 24,379.30.
  assert.equal(wonToErp.computeBudgetCheck({ contractValue: worked().netExclVat, totalAverageCost: 0, pricing: worked() }).plannedMargin, 24379.3);
});

test('customer proposal shows only net, VAT and final price - no COGS, GP, EBITDA, overhead, contingency, profit, bonus, incentive, markup, category addition or discount; the internal copy has the v13 stack', async () => {
  const PDFDocument = require('pdfkit');
  const { proposalSettings } = require('../../services/commercial/dealEngineSettings');
  const { buildProposalData } = require('../../services/commercial/proposalService');
  const { renderProposalPdf } = require('../../services/commercial/proposalPdf');
  const lines = [{ component: 'PV Modules', description: 'x', qty: 10, unit: 'pcs', unitPrice: 24379.3, total: COGS, categoryAdditionPct: 0.05, discountPct: 0.01 }];
  const priced = P.priceLines(lines, V13);
  const boqLines = lines.map((l, i) => ({ ...l, ...priced[i] }));
  const pricing = boqService.priceBoq({ boqTotal: COGS, kWp: 5, vatPct: 0.14, levers: V13, lines: boqLines });
  const render = async copy => {
    const seen = [];
    const orig = PDFDocument.prototype.text;
    PDFDocument.prototype.text = function (t, ...rest) { if (t != null) seen.push(String(t)); return orig.call(this, t, ...rest); };
    try {
      const data = buildProposalData({ project: { category: 'Hybrid', region: 'Cairo', country: 'Egypt' }, revision: { boqLines, pricing, revisionNumber: 1 }, proposalNumber: 'P-T', issueDate: new Date(), settings: proposalSettings({}) });
      await renderProposalPdf(data, { copy });
    } finally {
      PDFDocument.prototype.text = orig;
    }
    return seen.join(' | ');
  };
  const customer = await render('customer');
  const money = v => Math.round(v).toLocaleString('en-US');
  assert.ok(customer.includes(money(pricing.netExclVat)) && customer.includes(money(pricing.grossInclVat)) && customer.includes(money(pricing.vatAmt)), 'net, VAT and final price shown');
  for (const word of ['COGS', 'Gross profit', 'EBITDA', 'Overhead', 'Contingency', 'Sales bonus', 'Engineering incentive', 'markup', 'Markup', 'Category addition', 'Discount', 'Profit (']) assert.ok(!customer.includes(word), `customer copy must not show "${word}"`);
  for (const v of [pricing.cogs, pricing.grossProfit, pricing.ebitda, pricing.overheadAmt, pricing.salesBonusAmt, pricing.categoryAdditionAmt]) assert.ok(!customer.includes(money(v)), `no internal amount ${money(v)}`);
  const internal = await render('internal');
  for (const word of ['Gross profit (net - COGS)', 'Sales bonus (of GP)', 'Engineering incentive (of GP)', 'EBITDA (% of net)', 'EBITDA (% of GP)']) assert.ok(internal.includes(word), `internal copy shows "${word}"`);
  assert.ok(!internal.includes('Base price'), 'no "Base price" line any more');
});
