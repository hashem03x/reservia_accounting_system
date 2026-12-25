const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');

// DE-CR-CAT-01 Rev 03, lighting and water heating scopes and prices, through the real routes (LOCAL Mongo, TEST_DB_URI).

const DB_URI = process.env.TEST_DB_URI;
const maybeTest = DB_URI ? test : test.skip;

const sendEmailPath = require.resolve('../../utils/sendEmail');
require.cache[sendEmailPath] = { id: sendEmailPath, filename: sendEmailPath, loaded: true, exports: async () => {} };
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
    forgotPassword: (req, res) => res.status(200).json({}),
  },
};

let server, baseUrl, User, CommercialRevision, CommercialProject, Lead, team;
const REGION = 'Cairo - 10th of Ramadan';
const INPUT = { kWp: 30, pvModuleModel: 'JKM475M-7RL3', structureType: 'Hangar Roof', acLengthM: 20, annualConsumptionKwh: 60000 };

async function api(method, url, { user, body } = {}) {
  const res = await fetch(`${baseUrl}/api/v1/commercial${url}`, { method, headers: { ...(user ? { 'x-test-user': String(user._id) } : {}), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = await res.json();
  return { status: res.status, body: json, data: json.data, text: JSON.stringify(json) };
}
async function ok(promise) {
  const r = await promise;
  assert.ok(r.status < 300, r.text);
  return r.data;
}
let seq = 0;
async function makeUser(name, role) {
  seq += 1;
  return User.create({ name, email: `u${seq}@reservia.test`, password: 'x', role: 'operator', type: 'online', systemMemberships: [{ system: 'COMMERCIAL', role, isActive: true }] });
}
const customerFor = () => User.create({ name: `Customer ${++seq}`, phone: `0100000${String(seq).padStart(4, '0')}`, role: 'user', type: 'offline', isOffline: true });
const stored = id => CommercialRevision.findById(id).lean();

before(async () => {
  if (!DB_URI) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  CommercialRevision = require('../../models/commercial/commercialRevisionModel');
  require('../../models/inventory/productModel');
  require('../../models/categoryModel');
  CommercialProject = require('../../models/commercial/commercialProjectModel');
  Lead = require('../../models/crm/leadModel');
  await User.init();
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/v1/commercial/projects', require('../../routes/commercial/projectRoute'));
  app.use('/api/v1/commercial/revisions', require('../../routes/commercial/revisionRoute'));
  app.use('/api/v1/commercial/approvals', require('../../routes/commercial/approvalRoute'));
  app.use(require('../../middleware/errorMiddleware'));
  server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const log = console.log;
  console.log = () => {};
  try {
    await require('../../scripts/seedCommercialMaterials').seedCommercialMaterials({ dryRun: false, connect: false });
  } finally {
    console.log = log;
  }
  team = { md: await makeUser('Md', 'md'), cd: await makeUser('Cd', 'commercial_director'), bdm: await makeUser('Bdm', 'bdm'), tech: await makeUser('Tech', 'technical'), sales: await makeUser('Sales', 'sales'), proc: await makeUser('Proc', 'procurement') };
  await addItems();
});

after(async () => {
  if (!DB_URI) return;
  await new Promise(r => server.close(r));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

const ITEMS = [
  ['Solar Light', 'L200', 9000, { lumens: 5600, panelWp: 105, batteryWh: 256, batteryChemistry: 'LiFePO4', heightMinM: 6, heightMaxM: 8, spacingMinM: 25, spacingMaxM: 35 }],
  ['Solar Water Heater', 'H300', 30000, { tankLitres: 300, collectorM2: 4, emptyWeightKg: 100, certificate: 'SHAMCI' }],
  ['Solar Collector', 'C2', 12000, { collectorM2: 2, emptyWeightKg: 40, certificate: 'Solar Keymark' }],
];
const keyOf = model => `Test|${model}|`;
const lightKey = keyOf('L200');
const ROAD = { distanceKm: 150, lengthM: 1000, widthM: 6, poleSpacingM: 35, seaDistanceKm: 200, lightKey };
const JOB47 = { lightKey, quantityBasis: 'client', clientQty: 47, mountingHeightM: 8, foundationType: 'cast', soil: 'sand', distanceKm: 150, seaDistanceKm: 200, offerOm: true };
const VILLA = { buildingType: 'Home', people: 6, freeRoofAreaM2: 50, distanceToSeaKm: 20, unitKey: keyOf('H300') };
const HOTEL = { unitKey: keyOf('C2'), buildingType: 'Hotel', rooms: 100, freeRoofAreaM2: 500, distanceToSeaKm: 20, roofLoadChecked: true, tankRoomSpaceM: 4, doorWidthM: 1, returnLoopM: 0 };
const PV = { kWp: 30, pvModuleModel: 'JKM475M-7RL3', structureType: 'Hangar Roof', acLengthM: 20, annualConsumptionKwh: 60000 };

async function addItems() {
  const MaterialItem = require('../../models/commercial/materialItemModel');
  for (const [category, model, unitPrice, attrs] of ITEMS) {
    await MaterialItem.create({ key: keyOf(model), category, brand: 'Test', model, unit: 'pc', unitPrice, attrs, sourceWorkbook: 'test', sourceSheet: 'test' });
  }
}

async function engineeringProject(category) {
  const customer = await customerFor();
  const body = { name: `${category} job`, customer: customer._id, country: 'Egypt', region: REGION, category, estimatedSize: 47, crmLead: { channel: 'phone', source: 'Referral' } };
  return (await ok(api('POST', '/projects', { user: team.md, body }))).project;
}
const calculate = (project, engineeringInput) => api('POST', `/revisions/project/${project._id}`, { user: team.md, body: { engineeringInput } });
const qty = (lines, code) => lines.find(l => l.templateCode === code)?.qty;

maybeTest('the four worked examples: preview saves nothing, the revision carries the engine lines', async () => {
  for (const [category, input, check] of [
    ['Solar Lighting', ROAD, r => assert.ok(r.boqLines.length >= 37)],
    ['Solar Lighting', JOB47, r => assert.deepEqual([qty(r.boqLines, 'LB-06'), qty(r.boqLines, 'LB-10')], [47, 47])],
    ['Solar Water Heating', VILLA, r => assert.equal(r.engineeringResult.dailyLitres, 300)],
    ['Solar Water Heating', HOTEL, r => assert.equal(r.engineeringResult.dailyLitres, 12600)],
  ]) {
    const project = await engineeringProject(category);
    const seen = await ok(api('POST', `/projects/${project._id}/engineering/preview`, { user: team.tech, body: { engineeringInput: input } }));
    assert.ok(seen.lines.length > 10);
    assert.equal(await CommercialRevision.countDocuments({ project: project._id }), 0);
    const r = await calculate(project, input);
    assert.equal(r.status, 201, `${category}: ${r.text}`);
    assert.doesNotMatch(r.text, /NaN/);
    check(r.body.data);
    assert.equal(r.body.data.pricingConfigApplied.levers.gpFloorPct, 0.35);
    const template = await ok(api('GET', `/projects/${project._id}/boq-template`, { user: team.md }));
    assert.ok(template.lines.length > 30);
    const hidden = await api('GET', `/revisions/${r.body.data._id}`, { user: team.proc });
    assert.doesNotMatch(hidden.text, /"unitPrice"|yearlyPrice|yearlyCost|netExclVat/);
  }
});

maybeTest('F-02: calculated lines are removed, edited and stay so after a recalculation', async () => {
  const project = await engineeringProject('Solar Lighting');
  let revision = await ok(calculate(project, JOB47));
  const id = revision._id;
  const target = revision.boqLines.find(l => l.qty > 0 && !l.locked);
  const patch = body => api('PATCH', `/revisions/${id}/generated-lines/${encodeURIComponent(target.component)}`, { user: team.tech, body });
  const recalculate = () => ok(api('PATCH', `/revisions/${id}`, { user: team.md, body: { engineeringInput: JOB47 } }));
  revision = await ok(patch({ action: 'remove', reason: 'client has it' }));
  assert.ok(!revision.boqLines.some(l => l.component === target.component));
  revision = await recalculate();
  assert.ok(!revision.boqLines.some(l => l.component === target.component), 'removal survives a recalculation');
  revision = await ok(patch({ action: 'restore' }));
  assert.ok(revision.boqLines.some(l => l.component === target.component));
  await ok(patch({ action: 'edit', unitPrice: 123, customerDescription: 'As agreed' }));
  revision = await recalculate();
  const line = revision.boqLines.find(l => l.component === target.component);
  assert.deepEqual([line.unitPrice, line.customerDescription], [123, 'As agreed']);
  assert.ok(revision.omBuild.lines.length, 'the yearly O&M is built');
  const warned = revision.engineeringWarnings.find(w => w.needsReason !== false);
  assert.ok(warned);
  await ok(api('PATCH', `/revisions/${id}/warnings/${warned.code}`, { user: team.tech, body: { reason: 'accepted', scopeKey: 'main' } }));
  revision = await recalculate();
  assert.equal(revision.engineeringWarnings.find(w => w.code === warned.code).reason, 'accepted');
});

maybeTest('C-04 / C-05: a scope leaves the PV figures unchanged to the cent; removing it restores the total', async () => {
  const project = await engineeringProject('On-Grid C&I');
  const alone = await ok(calculate(project, PV));
  const id = alone._id;
  const view = () => ok(api('GET', `/revisions/${id}`, { user: team.md }));
  const before = await view();
  const pvLines = r => r.boqLines.filter(l => !l.scopeKey).map(l => [l.component, l.qty, l.unitPrice, l.total]);
  await ok(api('PUT', `/revisions/${id}/scopes/lighting`, { user: team.tech, body: { engineeringInput: JOB47 } }));
  const full = await view();
  assert.deepEqual(pvLines(full), pvLines(before));
  assert.deepEqual(full.scopeTotals.map(t => t.key), ['main', 'lighting']);
  assert.equal(full.scopeTotals[0].netExclVat, before.pricing.netExclVat);
  for (const k of ['designKwp', 'pricePerKwp', 'netPerKwp']) assert.equal(full.pricing[k], before.pricing[k], k);
  assert.deepEqual(full.feasibility, before.feasibility);
  assert.ok(full.boqLines.some(l => l.scopeKey === 'lighting' && l.zeroCostReason === 'Shared with PV'));

  const hidden = await api('GET', `/revisions/${id}`, { user: team.proc });
  assert.doesNotMatch(hidden.text, /netExclVat|"unitPrice"|yearlyPrice|yearlyCost|"cogs"/);

  await ok(api('DELETE', `/revisions/${id}/scopes/lighting`, { user: team.tech }));
  const back = await view();
  assert.ok(!back.boqLines.some(l => l.scopeKey === 'lighting'));
  assert.equal(back.pricing.netExclVat, before.pricing.netExclVat);
});

// The fingerprint as it was before the new line fields and scopes: an existing PV revision must give
// these bytes, or every signature on it would be reset.
function earlierFingerprints(r) {
  const crypto = require('crypto');
  const { stable } = require('../../utils/commercial/approvalFingerprint');
  const { CUSTOMER_INPUT_KEYS, PRICE_INPUT_KEYS, scrubMoneyText } = require('../../utils/commercial/dealEnginePermissions');
  const hash = v => crypto.createHash('sha1').update(stable(v)).digest('hex').slice(0, 16);
  const round = n => (typeof n === 'number' ? Math.round(n * 100) / 100 : n ?? null);
  const only = keep => Object.fromEntries(Object.entries(r.engineeringInput).filter(([k]) => keep(k)));
  return {
    technical: hash({ input: only(k => !CUSTOMER_INPUT_KEYS.includes(k) && !PRICE_INPUT_KEYS.includes(k)), lines: r.boqLines.map(l => ({ c: l.component, d: scrubMoneyText(l.description || ''), u: l.unit, q: round(l.qty) })) }),
    customer: hash(only(k => CUSTOMER_INPUT_KEYS.includes(k))),
    commercial: hash({
      prices: only(k => PRICE_INPUT_KEYS.includes(k)),
      lines: r.boqLines.map(l => ({ c: l.component, p: round(l.unitPrice), t: round(l.total), s: l.priceSource || null, sc: l.supplierCode || null })),
      pricing: Object.fromEntries(Object.entries(r.pricing || {}).map(([k, v]) => [k, round(v)])),
    }),
  };
}

maybeTest('C-05: an existing PV revision keeps byte-identical approval fingerprints', async () => {
  const { fingerprints } = require('../../utils/commercial/approvalFingerprint');
  const project = await engineeringProject('On-Grid C&I');
  const revision = await ok(calculate(project, PV));
  const doc = await stored(revision._id);
  assert.deepEqual(fingerprints(doc), earlierFingerprints(doc));
});

maybeTest('B-16 / B-17: a typed line that meets calculated lines is reported and decided', async () => {
  const customer = await customerFor();
  const project = (await ok(api('POST', '/projects', { user: team.md, body: { startMode: 'basic', name: 'Yard', customer: customer._id, region: REGION, category: 'Solar Lighting', oneLineScope: 'Yard', owner: team.sales._id, crmLead: { channel: 'phone', source: 'Referral' } } }))).project;
  const basic = await ok(api('POST', `/projects/${project._id}/manual-lines`, { user: team.md, body: { component: 'Typed lamps', section: 'lights', unit: 'pc', qty: 47, unitPrice: 9000, ownWork: true } }));
  const { pairs } = await ok(api('POST', `/projects/${project._id}/engineering/clashes`, { user: team.tech, body: { engineeringInput: JOB47 } }));
  assert.equal(pairs[0].section, 'lights');
  assert.equal(pairs[0].manual[0].component, 'Typed lamps');
  const lineDecisions = [{ manualLineId: basic.boqLines[0].manualLineId, component: pairs[0].generated[0].component, decision: 'generated' }];
  const next = await ok(api('POST', `/revisions/project/${project._id}`, { user: team.md, body: { engineeringInput: JOB47, lineDecisions } }));
  assert.ok(!next.boqLines.some(l => l.component === 'Typed lamps'));
});
