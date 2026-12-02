const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');

// Project-level Pricing Config (2 Dec 2026): the global configuration's settings, overridden for ONE
// project. Only overridden settings are stored; the rest follows the global configuration; overridden
// ones never move with it; the same validation and pricing engine; MD only (real routes, one
// authenticated user per role). Test 1-7 of the brief. Local database only.

const DB_URI = process.env.TEST_DB_URI || 'mongodb://127.0.0.1:27017/reversia_test_project_pricing_config?replicaSet=testset';
if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(DB_URI)) throw new Error(`Refusing to run against a non-local database: ${DB_URI}`);

const ApiError = require('../../utils/apiError');
const authPath = require.resolve('../../controller/user/authController');
require.cache[authPath] = {
  id: authPath, filename: authPath, loaded: true,
  exports: {
    protect: async (req, res, next) => {
      const id = req.header('x-test-user');
      if (!id) return next(new ApiError('You are not logged in.', 401));
      req.user = await mongoose.model('User').findById(id);
      return req.user ? next() : next(new ApiError('Unknown user.', 401));
    },
    allowedTo: () => (req, res, next) => next(),
  },
};

let MaterialItem, RatesConfig, User, CommercialProject, CommercialRevision, PricingConfig, ProjectPricingConfig, cfg, revisionService, ratesMatrix, priceBookLookup;
let server, baseUrl;
let seq = 0;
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
  ProjectPricingConfig = require('../../models/commercial/projectPricingConfigModel');
  cfg = require('../../services/commercial/pricingConfigService');
  revisionService = require('../../services/commercial/revisionService');
  ratesMatrix = require('../../services/commercial/ratesMatrix');
  priceBookLookup = require('../../services/commercial/priceBookLookup');
  await Promise.all([MaterialItem, RatesConfig, User, CommercialProject, CommercialRevision, PricingConfig, PricingConfig.Audit, ProjectPricingConfig].map(m => m.init()));
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/v1/commercial/projects', require('../../routes/commercial/projectRoute'));
  app.use(require('../../middleware/errorMiddleware'));
  server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise(r => server.close(r));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  const names = (await mongoose.connection.db.listCollections().toArray()).map(c => c.name);
  await Promise.all(names.map(n => mongoose.connection.collection(n).deleteMany({})));
});

const api = async (method, url, user, body) => {
  const res = await fetch(`${baseUrl}/api/v1/commercial/projects${url}`, { method, headers: { 'content-type': 'application/json', ...(user ? { 'x-test-user': String(user._id) } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
};
function mkUser(name, memberships = [], extra = {}) {
  seq++;
  return User.create({ name, email: `u${seq}.${Date.now()}@reservia.test`, password: 'x', type: 'online', role: 'operator', systemMemberships: memberships, ...extra });
}
const deal = role => [{ system: 'COMMERCIAL', role, isActive: true }];

const NOW = new Date();
const material = (category, brand, model, unitPrice, attrs = {}, extra = {}) =>
  MaterialItem.create({ category, brand, model, spec: extra.spec || '', unit: extra.unit || 'pcs', unitPrice, attrs, sourceWorkbook: 'test', sourceSheet: 'test', key: `${brand} | ${model} | ${extra.spec || ''}`, effectiveDate: NOW, referenceCheckedAt: NOW, ...extra });

/** A small Hybrid Price Book (enough for a priced revision) and two projects, A and B. */
async function seed() {
  await RatesConfig.create(ratesMatrix.referenceMatrix('Egypt'));
  const pb = {
    inverter: await material('Hybrid Inverter', 'Deye', 'SUN-12K-SG04LP3', 85000, { ratedKw: 12 }),
    battery: await material('Lithium Batteries', 'Pylontech', 'US5000', 42000, { voltageV: 48, capacityAh: 100 }),
  };
  const customer = await mkUser('Customer');
  const mk = (code, n) => CommercialProject.create({ projectCode: code, name: `Project ${n}`, customer: customer._id, country: 'Egypt', region: REGION, category: 'Hybrid', dealNumber: `DEAL-2026-0${n}` });
  const [A, B] = [await mk('HYB-000101', 17), await mk('HYB-000102', 18)];
  await cfg.getActiveConfig(); // seeds the global defaults
  return { pb, A, B, input: { hybridInverterKey: pb.inverter.key, hybridInverterQty: 1, batteryKey: pb.battery.key, batteryQty: 2 } };
}
const md = () => ({ userId: null, userName: 'Mona MD' });
const globalSave = patch => cfg.updateConfig({ note: 'test', ...patch }, md());
const projectSave = (p, patch) => cfg.updateProjectConfig(p._id, { note: 'test', ...patch }, md());

test('Test 1 - global configuration: a change updates the global record and new projects receive it', async () => {
  const { A, input } = await seed();
  await globalSave({ levers: { profitPct: 0.12 } });
  assert.equal((await cfg.getActiveConfig()).levers.profitPct, 0.12);
  assert.equal((await cfg.getEffectiveConfig(A._id)).levers.profitPct, 0.12, 'a project without its own configuration inherits it');
  const rev = await revisionService.createRevision(A._id, input, {});
  assert.equal(rev.pricing.profitPct, 0.12, 'a new revision is priced with it');
  assert.equal(rev.pricingConfigApplied.projectConfigVersion, null, 'no project configuration involved');
});

test('Test 2 + 3 - project A\'s markup changes only project A; project B and the global configuration are untouched', async () => {
  const { A, B, input } = await seed();
  const g0 = await cfg.getActiveConfig();
  await projectSave(A, { levers: { profitPct: 0.2, overheadPct: 0.4 } });
  const effA = await cfg.getEffectiveConfig(A._id);
  assert.deepEqual([effA.levers.profitPct, effA.levers.overheadPct], [0.2, 0.4]);
  assert.deepEqual(effA.scope.overrides.sort(), ['levers.overheadPct', 'levers.profitPct']);
  const g1 = await cfg.getActiveConfig();
  assert.deepEqual([g1.levers, g1.version], [g0.levers, g0.version], 'global configuration unchanged (same values, same version)');
  const effB = await cfg.getEffectiveConfig(B._id);
  assert.deepEqual(effB.levers, g0.levers, 'project B unchanged');
  assert.deepEqual(effB.scope.overrides, []);
  // The same pricing engine, with each project's own configuration.
  const [revA, revB] = [await revisionService.createRevision(A._id, input, {}), await revisionService.createRevision(B._id, input, {})];
  assert.deepEqual([revA.pricing.profitPct, revA.pricing.overheadPct], [0.2, 0.4]);
  assert.deepEqual([revB.pricing.profitPct, revB.pricing.overheadPct], [g0.levers.profitPct, g0.levers.overheadPct]);
  assert.equal(revA.pricingConfigApplied.projectConfigVersion, 1);
  assert.ok(revA.pricing.netExclVat > revB.pricing.netExclVat, 'A is priced higher than B on the same BOQ');
  assert.equal(Math.round(revA.pricing.cogs), Math.round(revB.pricing.cogs), 'same cost');
  // Only A has a record; its audit row is A's.
  assert.equal(await ProjectPricingConfig.countDocuments(), 1);
  assert.equal(await PricingConfig.Audit.countDocuments({ configKey: `project:${A._id}` }), 1);
  assert.equal(await PricingConfig.Audit.countDocuments({ configKey: 'default' }), 0);
});

test('Test 4 - a global change flows into inherited settings; an overridden project setting keeps its project value', async () => {
  const { A } = await seed();
  await projectSave(A, { levers: { profitPct: 0.2 } });
  await globalSave({ levers: { profitPct: 0.08, overheadPct: 0.12 }, salesLimits: { gpFloorPct: 0.2 } });
  const effA = await cfg.getEffectiveConfig(A._id);
  assert.equal(effA.levers.profitPct, 0.2, 'overridden: unchanged');
  assert.equal(effA.levers.overheadPct, 0.12, 'inherited: follows the global change');
  assert.equal(cfg.salesLimitsFor(effA, 'Hybrid').gpFloorPct, 0.2, 'inherited sales limit follows too');
  // Saving the same project page again (the whole form) does not turn inherited values into overrides.
  await projectSave(A, { levers: { ...effA.levers }, salesLimits: { ...effA.salesLimits } });
  assert.deepEqual((await cfg.getEffectiveConfig(A._id)).scope.overrides, ['levers.profitPct']);
  // Deep settings too: an engine setting and a VAT rate.
  await projectSave(A, { engine: { mc4: { rule: 'modulePairs', unitPriceEgp: 95 } }, vatPctByCountry: { Egypt: 0.1 } });
  const v = await cfg.getProjectConfigView(A._id);
  assert.deepEqual(v.overrides.map(o => o.key).sort(), ['engine.mc4.rule', 'engine.mc4.unitPriceEgp', 'levers.profitPct', 'vatPctByCountry.Egypt']);
  assert.equal(cfg.vatFor(await cfg.getEffectiveConfig(A._id), 'Egypt'), 0.1);
  assert.equal(v.overrides.find(o => o.key === 'vatPctByCountry.Egypt').globalValue, 0.14, 'the global value is reported beside the project value');
});

test('Test 5 - reset one setting, then the whole project, back to the CURRENT global defaults', async () => {
  const { A } = await seed();
  await projectSave(A, { levers: { profitPct: 0.2, overheadPct: 0.15 }, salesLimits: { discountMaxPct: 0.1 } });
  await globalSave({ levers: { profitPct: 0.09 } });
  await cfg.resetProjectConfig(A._id, { paths: ['levers.profitPct'], note: 'back to policy' });
  let eff = await cfg.getEffectiveConfig(A._id);
  assert.equal(eff.levers.profitPct, 0.09, 'inherits the current global value');
  assert.equal(eff.levers.overheadPct, 0.15, 'the other override stays');
  await assert.rejects(() => cfg.resetProjectConfig(A._id, { paths: ['levers.overheadPct'] }), /reason is required/);
  await cfg.resetProjectConfig(A._id, { paths: null, note: 'reset all' });
  eff = await cfg.getEffectiveConfig(A._id);
  const g = await cfg.getActiveConfig();
  assert.deepEqual(eff.scope.overrides, []);
  assert.deepEqual([eff.levers, eff.salesLimits], [g.levers, g.salesLimits], 'every setting back on the global defaults');
  assert.equal(await PricingConfig.Audit.countDocuments({ configKey: `project:${A._id}` }), 3, 'save + reset one + reset all audited');
});

test('Test 6 - existing revisions are never re-priced by a configuration change; only an explicit re-price uses the project configuration', async () => {
  const { A, input } = await seed();
  const rev = await revisionService.createRevision(A._id, input, {});
  const stored = JSON.stringify((await CommercialRevision.findById(rev._id).lean()).pricing);
  await projectSave(A, { levers: { profitPct: 0.25 } });
  await globalSave({ levers: { overheadPct: 0.2 } });
  assert.equal(JSON.stringify((await CommercialRevision.findById(rev._id).lean()).pricing), stored, 'stored pricing untouched');
  // A recalculation keeps the revision's own rates...
  const recalc = await revisionService.recomputeCurrentRevision(rev._id, input, {});
  assert.equal(recalc.pricing.profitPct, rev.pricing.profitPct);
  // ...and "apply the current configuration" re-prices it with the PROJECT's configuration.
  const applied = await revisionService.recomputeCurrentRevision(rev._id, input, { applyCurrentConfig: true });
  assert.deepEqual([applied.pricing.profitPct, applied.pricing.overheadPct], [0.25, 0.2]);
});

test('re-price with the project Pricing Config works for a project created BEFORE it (v12 revision, Price Book items since removed): stored BOQ re-priced with the project levers and the GP method; never for another role or an issued revision', async () => {
  // A deal priced on the v12 configuration, as the projects created before this feature were.
  await PricingConfig.create({ key: 'default', version: 12, levers: { overheadPct: 0.32, contingencyPct: 0.02, profitPct: 0.1, salesBonusPct: 0.075, engineeringIncentivePct: 0.015, categoryAdditionPct: 0, discountPct: 0 }, salesLimits: { categoryAdditionDefaultPct: 0 }, note: 'v12' });
  const { A, input } = await seed();
  const rev = await revisionService.createRevision(A._id, input, {});
  assert.equal(rev.pricing.pricingMethod, 'pool');
  const storedLines = rev.boqLines.map(l => [l.component, l.qty, l.total]);
  await cfg.updateConfig({ note: 'v13', pricingMethod: 'gp', levers: { overheadPct: 0.36, salesBonusPct: 0.08, engineeringIncentivePct: 0.02 } }, md());
  // Its Price Book items no longer exist: the full engineering recalculation refuses (the bug).
  await MaterialItem.deleteMany({});
  await assert.rejects(() => revisionService.recomputeCurrentRevision(rev._id, input, { applyCurrentConfig: true }), /Price Book/);
  // The project's own configuration, then re-price.
  await projectSave(A, { levers: { profitPct: 0.2 } });
  await assert.rejects(() => revisionService.applyPricingConfig(rev._id, { roles: ['bdm'] }), /for the MD/);
  const out = await revisionService.applyPricingConfig(rev._id, { roles: ['md'], userName: 'Mona MD' });
  assert.deepEqual([out.pricing.pricingMethod, out.pricing.overheadPct, out.pricing.profitPct, out.pricing.salesBonusPct], ['gp', 0.36, 0.2, 0.08]);
  assert.deepEqual(out.boqLines.map(l => [l.component, l.qty, l.total]), storedLines, 'costs and quantities exactly as stored');
  const m = (0.36 + 0.02 + 0.2) / (1 - 0.08 - 0.02);
  assert.ok(Math.abs(out.pricing.netExclVat - out.pricing.cogs * (1 + m)) < 0.01, 'net = COGS x (1 + m)');
  assert.ok(Math.abs(out.pricing.salesBonusAmt - 0.08 * out.pricing.grossProfit) < 1e-6);
  assert.deepEqual([out.pricingConfigApplied.configVersion, out.pricingConfigApplied.projectConfigVersion, out.pricingConfigApplied.pricingMethod, out.pricingConfigApplied.source], [13, 1, 'gp', 'config']);
  const saved = await CommercialRevision.findById(rev._id).lean();
  assert.equal(saved.pricing.pricingMethod, 'gp');
  // An issued revision never changes.
  await mongoose.connection.db.collection('commercialproposals').insertOne({ revision: rev._id, project: A._id, version: 1 });
  await assert.rejects(() => revisionService.applyPricingConfig(rev._id, { roles: ['md'] }), /already issued to the client/);
});

test('validation: the global rules apply to a project change; a reason is required; nothing changed is not a new version', async () => {
  const { A } = await seed();
  await assert.rejects(() => projectSave(A, { levers: { profitPct: 0.9 } }), /profitPct must be a percentage between 0% and 50%/);
  await assert.rejects(() => cfg.updateProjectConfig(A._id, { levers: { profitPct: 0.2 } }, md()), /reason is required/);
  await assert.rejects(() => projectSave(A, { salesLimits: { categoryAdditionMinPct: 0.3, categoryAdditionMaxPct: 0.1 } }), /minimum cannot be above the maximum/);
  await assert.rejects(() => cfg.updateProjectConfig('nope', { note: 'x' }, md()), /Invalid project id/);
  await assert.rejects(() => cfg.updateProjectConfig(new mongoose.Types.ObjectId(), { note: 'x' }, md()), /not found/);
  const g = await cfg.getActiveConfig();
  await projectSave(A, { levers: { ...g.levers } });
  assert.equal(await ProjectPricingConfig.countDocuments(), 0, 'no change, no record');
});

test('the project\'s exchange rates are used inside its calculation (Price Book lookups), the global ones elsewhere', async () => {
  const { A } = await seed();
  await globalSave({ engine: { fxRatesEgp: { USD: 50 } } });
  await projectSave(A, { engine: { fxRatesEgp: { USD: 48.5 } } });
  assert.equal((await priceBookLookup.currentFxRates()).USD, 50, 'outside a project: global');
  const inA = await cfg.withConfigScope(await cfg.getEffectiveConfig(A._id), () => priceBookLookup.currentFxRates());
  assert.equal(inA.USD, 48.5, 'inside project A: its own rate');
});

test('Test 7 - permissions over the real routes: MD only (read and write); others, a platform admin without the MD role, and an archived project are refused; one project never touches another', async () => {
  const { A, B } = await seed();
  const mdUser = await mkUser('Mona MD', deal('md'));
  const others = [
    ['Commercial Director', await mkUser('Director', deal('commercial_director'))],
    ['BDM', await mkUser('BDM', deal('bdm'))],
    ['Technical', await mkUser('Tech', deal('technical'))],
    ['Sales', await mkUser('Sales', deal('sales'))],
    ['Platform admin with a BDM role', await mkUser('Admin', deal('bdm'), { role: 'admin' })],
    ['Platform admin, no Deal Engine role', await mkUser('Admin2', [], { role: 'admin' })],
  ];
  for (const [who, u] of others) {
    assert.equal((await api('GET', `/${A._id}/pricing-config`, u)).status, 403, `${who} read`);
    assert.equal((await api('PUT', `/${A._id}/pricing-config`, u, { note: 'x', levers: { profitPct: 0.3 } })).status, 403, `${who} write`);
    assert.equal((await api('POST', `/${A._id}/pricing-config/reset`, u, { all: true, note: 'x' })).status, 403, `${who} reset`);
    assert.equal((await api('GET', `/${A._id}/pricing-config/history`, u)).status, 403, `${who} history`);
  }
  assert.equal((await api('GET', `/${A._id}/pricing-config`)).status, 401, 'not signed in');
  assert.equal(await ProjectPricingConfig.countDocuments(), 0, 'nothing written by any refused request');

  // The MD: read, save, reset - for A only.
  const r0 = await api('GET', `/${A._id}/pricing-config`, mdUser);
  assert.equal(r0.status, 200);
  assert.deepEqual([r0.body.data.project.dealNumber, r0.body.data.canManage, r0.body.data.overrides], ['DEAL-2026-017', true, []]);
  const r1 = await api('PUT', `/${A._id}/pricing-config`, mdUser, { note: 'A only', levers: { profitPct: 0.3 } });
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  assert.deepEqual(r1.body.data.overrides.map(o => [o.key, o.value, o.globalValue]), [['levers.profitPct', 0.3, 0.1]]);
  assert.equal((await api('GET', `/${B._id}/pricing-config`, mdUser)).body.data.levers.profitPct, 0.1, 'B unchanged');
  assert.equal((await cfg.getActiveConfig()).levers.profitPct, 0.1, 'global unchanged');
  assert.equal((await api('PUT', `/${A._id}/pricing-config`, mdUser, { levers: { profitPct: 0.31 } })).status, 400, 'reason required');
  assert.equal((await api('GET', '/not-an-id/pricing-config', mdUser)).status, 400);
  assert.equal((await api('GET', `/${new mongoose.Types.ObjectId()}/pricing-config`, mdUser)).status, 404);
  const hist = await api('GET', `/${A._id}/pricing-config/history`, mdUser);
  assert.equal(hist.body.data.length, 1);
  const reset = await api('POST', `/${A._id}/pricing-config/reset`, mdUser, { all: true, note: 'reset' });
  assert.equal(reset.status, 200);
  assert.deepEqual(reset.body.data.overrides, []);

  // An archived project is read-only.
  await CommercialProject.updateOne({ _id: A._id }, { archived: true });
  assert.equal((await api('PUT', `/${A._id}/pricing-config`, mdUser, { note: 'x', levers: { profitPct: 0.3 } })).status, 409);
  assert.equal((await api('GET', `/${A._id}/pricing-config`, mdUser)).body.data.canManage, false);
});
