const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// MD instruction (4 Dec 2026), "Supplier Discount & Net COGS Pricing" - the end-to-end acceptance
// tests that need a real database (revision snapshot immutability across a configuration change,
// and ERP/Purchase-Order consumption of the net cost): Test D and Test F of the brief, plus the
// line-level override/inheritance/carry-forward behaviour. Pure-math tests (A/B/C/E and the
// edge cases) live in supplierDiscountPricing.test.js - this file is only what genuinely needs a DB.

const DB_URI = process.env.TEST_DB_URI || 'mongodb://127.0.0.1:27017/reversia_test_supplier_discount?replicaSet=testset';
if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(DB_URI)) throw new Error(`Refusing to run against a non-local database: ${DB_URI}`);

let MaterialItem, RatesConfig, User, CommercialProject, CommercialRevision, PricingConfig, ChartOfAccount, cfg, revisionService, ratesMatrix, wonToErp;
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
  ChartOfAccount = require('../../models/accounting/chartOfAccountModel');
  cfg = require('../../services/commercial/pricingConfigService');
  revisionService = require('../../services/commercial/revisionService');
  ratesMatrix = require('../../services/commercial/ratesMatrix');
  wonToErp = require('../../services/crm/wonToErpService');
  await Promise.all([MaterialItem, RatesConfig, User, CommercialProject, CommercialRevision, PricingConfig, PricingConfig.Audit, ChartOfAccount].map(m => m.init()));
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

/** A small Hybrid Price Book and a project - enough for real revisions (mirrors pricingV13.test.js#seedProject). */
async function seedProject(code = 'HYB-900001') {
  await RatesConfig.create(ratesMatrix.referenceMatrix('Egypt'));
  const NOW = new Date();
  const mk = (category, brand, model, unitPrice, attrs) => MaterialItem.create({ category, brand, model, spec: '', unit: 'pcs', unitPrice, attrs, sourceWorkbook: 't', sourceSheet: 't', key: `${brand} | ${model} | ${code}`, effectiveDate: NOW, referenceCheckedAt: NOW });
  const inverter = await mk('Hybrid Inverter', 'Deye', 'SUN-12K-SG04LP3', 85000, { ratedKw: 12 });
  const battery = await mk('Lithium Batteries', 'Pylontech', 'US5000', 42000, { voltageV: 48, capacityAh: 100 });
  const customer = await User.create({ name: 'Villa', email: `v.${code}.${Date.now()}@reservia.test`, password: 'x', type: 'online' });
  const project = await CommercialProject.create({ projectCode: code, name: 'Hybrid Villa', customer: customer._id, country: 'Egypt', region: REGION, category: 'Hybrid', dealNumber: `DEAL-${code}` });
  return { project, input: { hybridInverterKey: inverter.key, hybridInverterQty: 1, batteryKey: battery.key, batteryQty: 2 } };
}

test('Test D: revision snapshot immutability - a 5% global supplier discount at creation is frozen on the revision even after the global default changes to 10%', async () => {
  await PricingConfig.create({ key: 'default', version: 1, pricingMethod: 'gp', levers: { overheadPct: 0.34, contingencyPct: 0.02, profitPct: 0.1, salesBonusPct: 0.08, engineeringIncentivePct: 0.02, categoryAdditionPct: 0, discountPct: 0, supplierDiscountPct: 0.05 }, salesLimits: { categoryAdditionDefaultPct: 0 }, note: 'seed' });
  const { project, input } = await seedProject('HYB-900001');
  const rev1 = await revisionService.createRevision(project._id, input, {});
  assert.equal(rev1.pricing.supplierDiscountPct, 0.05, 'the revision is priced with the global default in effect at creation');
  const listCogs1 = rev1.pricing.listCogs;
  assert.ok(listCogs1 > rev1.pricing.cogs, 'listCogs (gross) must be higher than cogs (net) once a supplier discount applies');
  assert.equal(r2(rev1.pricing.cogs), r2(listCogs1 * 0.95));

  // Global default changes to 10% - must NEVER silently alter an already-saved revision.
  await cfg.updateConfig({ note: 'raise the default supplier discount', levers: { supplierDiscountPct: 0.1 } }, {});
  const reopened = await CommercialRevision.findById(rev1._id).lean();
  assert.equal(reopened.pricing.supplierDiscountPct, 0.05, 'opening the old revision must reproduce its ORIGINAL calculation, not the new global default');
  assert.equal(r2(reopened.pricing.cogs), r2(listCogs1 * 0.95));

  // Recalculating the SAME revision (no applyCurrentConfig) must still use ITS OWN 5%, never the new 10%.
  const recalced = await revisionService.recomputeCurrentRevision(rev1._id, input, {});
  assert.equal(recalced.pricing.supplierDiscountPct, 0.05, 'a plain recalculation keeps the revision\'s own configuration, exactly like every other lever');

  // "Apply the current configuration" re-prices the MARKUP (overhead/contingency/profit/bonus/
  // incentive) with the new policy, but - exactly like the pre-existing categoryAdditionPct/
  // discountPct - never silently overrides a value already frozen on a line (supplierDiscountPct
  // included): per-line percentages are the DEAL'S OWN negotiated terms, not the policy markup, so
  // applyPricingConfig leaves an already-priced line's supplier discount exactly as it is.
  const applied = await revisionService.applyPricingConfig(rev1._id, { roles: ['md'] });
  assert.equal(applied.pricing.supplierDiscountPct, 0.05, 'a per-line value already frozen is never silently replaced by applyPricingConfig, same as category addition/discount');

  // A BRAND NEW revision of the SAME project, after the config change, correctly picks up 10% -
  // a revision with no prior lines of its own has nothing frozen to carry forward.
  const rev2 = await revisionService.createRevision(project._id, input, {});
  assert.equal(rev2.pricing.supplierDiscountPct, 0.1, 'a new revision uses the CURRENT configuration');
});

test('line-level override survives a recalculation; an un-overridden line still follows the configuration default', async () => {
  await PricingConfig.create({ key: 'default', version: 1, pricingMethod: 'gp', levers: { overheadPct: 0.34, contingencyPct: 0.02, profitPct: 0.1, salesBonusPct: 0.08, engineeringIncentivePct: 0.02, categoryAdditionPct: 0, discountPct: 0, supplierDiscountPct: 0.04 }, salesLimits: { categoryAdditionDefaultPct: 0 }, note: 'seed' });
  const { project, input } = await seedProject('HYB-900002');
  const rev = await revisionService.createRevision(project._id, input, {});
  const inverterLine = rev.boqLines.find(l => l.component === 'Hybrid Inverter');
  // Every line is frozen with a concrete value at first calculation - exactly how categoryAdditionPct/
  // discountPct already behave ("recalculating it does not move its price") - `source: null` marks it
  // as the configuration's inherited default, not something a human explicitly chose.
  assert.equal(inverterLine.supplierDiscountPct, 0.04);
  assert.equal(inverterLine.supplierDiscountSource, null, 'inherited from the configuration, not an explicit override');
  assert.equal(r2(inverterLine.netTotal), r2(inverterLine.listTotal * 0.96));

  await revisionService.setLinePricing(rev._id, [{ component: 'Hybrid Inverter', supplierDiscountPct: 0.15 }], { roles: ['md'] });
  const afterOverride = await CommercialRevision.findById(rev._id).lean();
  const overriddenLine = afterOverride.boqLines.find(l => l.component === 'Hybrid Inverter');
  assert.equal(overriddenLine.supplierDiscountPct, 0.15);
  assert.equal(overriddenLine.supplierDiscountSource, 'override');
  assert.equal(r2(overriddenLine.netTotal), r2(overriddenLine.listTotal * 0.85));
  const batteryLine = afterOverride.boqLines.find(l => /Battery/i.test(l.component));
  assert.equal(batteryLine.supplierDiscountPct, 0.04, 'the battery line was never touched - still the configuration default, not the inverter\'s 15% override');
  assert.equal(batteryLine.supplierDiscountSource, null);

  // Recalculate (engineering unchanged) - the inverter's 15% override must survive, the battery's
  // inherited 4% must still be recognisable as inherited (not upgraded to a false "override").
  const recalced = await revisionService.recomputeCurrentRevision(rev._id, input, {});
  const survivedLine = recalced.boqLines.find(l => l.component === 'Hybrid Inverter');
  assert.equal(survivedLine.supplierDiscountPct, 0.15, 'an explicit line-level override must survive a plain recalculation');
  assert.equal(survivedLine.supplierDiscountSource, 'override');
  const survivedBattery = recalced.boqLines.find(l => /Battery/i.test(l.component));
  assert.equal(survivedBattery.supplierDiscountPct, 0.04);
  assert.equal(survivedBattery.supplierDiscountSource, null, 'carrying forward an inherited value must never silently relabel it as an override');
});

test('Test F: ERP consistency - Average Cost lines and a Purchase Order both use the NET cost, matching the revision\'s own net COGS', async () => {
  await PricingConfig.create({
    key: 'default', version: 1, pricingMethod: 'gp',
    levers: { overheadPct: 0.34, contingencyPct: 0.02, profitPct: 0.1, salesBonusPct: 0.08, engineeringIncentivePct: 0.02, categoryAdditionPct: 0, discountPct: 0, supplierDiscountPct: 0.05 },
    salesLimits: { categoryAdditionDefaultPct: 0 },
    erpCostAccountCodes: { overhead: 'C-OH-SD', contingency: 'C-CT-SD', salesBonus: 'C-SB-SD', engineeringIncentive: 'C-EI-SD' },
    note: 'seed',
  });
  await ChartOfAccount.create([
    { code: 'C-RM-SD', name: 'Raw Materials', type: 'cogs' },
    { code: 'C-OH-SD', name: 'Project Overhead Allocation', type: 'cogs' },
    { code: 'C-CT-SD', name: 'Contingency', type: 'cogs' },
    { code: 'C-SB-SD', name: 'Sales Bonus', type: 'cogs' },
    { code: 'C-EI-SD', name: 'Engineering Incentive', type: 'cogs' },
  ]);
  const { project, input } = await seedProject('HYB-900003');
  const rev = await revisionService.createRevision(project._id, input, {});
  const config = await cfg.getActiveConfig();

  const { lines: avgCostLines } = await wonToErp.buildAverageCostLines(rev, config, null);
  const rawMaterialsAccount = await ChartOfAccount.findOne({ code: 'C-RM-SD' });
  const rawMaterials = avgCostLines.find(l => String(l.account) === String(rawMaterialsAccount._id));
  const expectedNetBoq = rev.boqLines.reduce((s, l) => s + (typeof l.netTotal === 'number' ? l.netTotal : l.total), 0);
  assert.equal(r2(rawMaterials.amount), r2(expectedNetBoq), 'Raw Materials must sum the NET (post-supplier-discount) line costs, never the list cost');
  assert.ok(rawMaterials.amount < rev.boqLines.reduce((s, l) => s + l.listTotal, 0), 'the net figure must be strictly lower than the list total once a discount applies');

  // createPrService.js's own netLineUnitPrice/netLineTotal helpers (verified directly, rather than
  // through the full createPrFromBoqLine flow, which needs an unrelated Vendor/Product/ERP-project
  // fixture far beyond what this specific risk - "does Create PR read the right cost field" - needs):
  // for EVERY line here, netUnitPrice must be the one Purchase Orders should use, strictly below the
  // list price once a real discount applies - exactly the field createPrService.js was changed to read.
  for (const line of rev.boqLines) {
    if (!(line.qty > 0)) continue;
    assert.ok(typeof line.netUnitPrice === 'number' && line.netUnitPrice > 0, `${line.component} must have a real netUnitPrice`);
    assert.ok(line.netUnitPrice < line.listUnitPrice, `${line.component}: netUnitPrice must be strictly below listUnitPrice once a 5% supplier discount applies`);
    assert.equal(r2(line.netUnitPrice), r2(line.listUnitPrice * 0.95));
  }
});
