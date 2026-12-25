const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');

// DE-CR-CAT-01 Rev 03, the margin floor, locked lines and line-edit permissions, and the less used paths, through the real routes (LOCAL Mongo, TEST_DB_URI).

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

const basicProject = async (category = 'Solar Lighting') => {
  const customer = await customerFor();
  const body = { startMode: 'basic', name: 'Guarded job', customer: customer._id, region: REGION, category, oneLineScope: 'Yard', owner: team.sales._id, crmLead: { channel: 'phone', source: 'Referral' } };
  return (await ok(api('POST', '/projects', { user: team.md, body }))).project;
};
const addLine = (projectId, line) => ok(api('POST', `/projects/${projectId}/manual-lines`, { user: team.md, body: line }));
const LINE = { component: 'Lamp', section: 'lights', unit: 'pc', qty: 1, unitPrice: 553100, ownWork: true };
const sign = (user, id, stage) => api('PATCH', `/approvals/${id}/${stage}`, { user, body: { status: 'Approved', note: '' } });
const generated = (id, component, body, user = team.tech) => api('PATCH', `/revisions/${id}/generated-lines/${encodeURIComponent(component)}`, { user, body });
const lineOf = (revision, component) => revision.boqLines.find(l => l.component === component);

async function lightingRevision() {
  const project = await engineeringProject('Solar Lighting');
  const r = await calculate(project, JOB47);
  assert.equal(r.status, 201, r.text);
  return { project, revision: r.data, id: r.data._id };
}

maybeTest('a target GP of exactly 35% does not need the MD', async () => {
  const project = await basicProject();
  let revision = await addLine(project._id, LINE);
  const id = revision._id;
  const line = revision.boqLines[0].manualLineId;
  // Floating point puts some costs a hair under 0.35; take one of those.
  for (let extra = 0; extra < 40; extra += 1) {
    await ok(api('PATCH', `/revisions/${id}/manual-lines/${line}`, { user: team.md, body: { unitPrice: 553100 + extra } }));
    revision = await ok(api('PUT', `/revisions/${id}/target-price`, { user: team.md, body: { gpPct: 0.35 } }));
    if (revision.pricing.grossProfitPct < 0.35) break;
  }
  assert.ok(revision.pricing.grossProfitPct < 0.35, 'a cost with the rounding case');
  await ok(sign(team.tech, id, 'STAGE1'));
  await ok(sign(team.bdm, id, 'STAGE2'));
  await ok(sign(team.cd, id, 'STAGE2'));
  assert.equal((await stored(id)).releaseStatus, 'APPROVED FOR ISSUE');
});

maybeTest('a locked line cannot be zeroed through manualOverrides, on the revision, an option or a new revision', async () => {
  const project = await engineeringProject('Solar Water Heating');
  const made = await calculate(project, VILLA);
  assert.equal(made.status, 201, made.text);
  const id = made.data._id;
  const locked = made.data.boqLines.find(l => l.locked && l.qty > 0);
  assert.ok(locked);
  for (const override of [{ qty: 0 }, { unitPrice: 0 }]) {
    const manualOverrides = { [locked.component]: override };
    for (const r of [
      await api('PATCH', `/revisions/${id}`, { user: team.md, body: { manualOverrides } }),
      await api('POST', `/revisions/project/${project._id}`, { user: team.md, body: { engineeringInput: VILLA, manualOverrides } }),
    ]) {
      assert.equal(r.status, 400, r.text);
      assert.match(r.body.message, /locked/);
    }
  }
  assert.equal(await CommercialRevision.countDocuments({ project: project._id }), 1);
  await ok(api('POST', `/revisions/${id}/options`, { user: team.md, body: { fromKey: 'A' } }));
  const option = await api('PATCH', `/revisions/${id}?option=B`, { user: team.md, body: { manualOverrides: { [locked.component]: { qty: 0 } } } });
  assert.equal(option.status, 400, option.text);
  await ok(api('PATCH', `/revisions/${id}`, { user: team.md, body: { manualOverrides: { [locked.component]: { qty: locked.qty + 1 } } } }));
});

maybeTest('a locked line is not dropped by a line decision', async () => {
  const project = await basicProject('Solar Water Heating');
  const basic = await addLine(project._id, { component: 'Typed valve', section: 'safety', unit: 'pc', qty: 1, unitPrice: 100, ownWork: true });
  const { pairs } = await ok(api('POST', `/projects/${project._id}/engineering/clashes`, { user: team.tech, body: { engineeringInput: VILLA } }));
  const locked = pairs.find(p => p.section === 'safety').generated.find(g => /relief/i.test(g.component));
  const next = await ok(api('POST', `/revisions/project/${project._id}`, { user: team.md, body: { engineeringInput: VILLA, lineDecisions: [{ manualLineId: basic.boqLines[0].manualLineId, component: locked.component, decision: 'manual' }] } }));
  assert.ok(lineOf(next, locked.component));
});

maybeTest('a zero cost reason needs a cost editor; edits of other fields keep it', async () => {
  const { revision, id } = await lightingRevision();
  const target = revision.boqLines.find(l => l.qty > 0 && !l.locked && l.unitPrice !== 0);
  const zero = { action: 'edit', zeroCostReason: 'Free issue' };
  assert.equal((await generated(id, target.component, zero, team.cd)).status, 403);
  await ok(generated(id, target.component, { action: 'edit', byClient: true }, team.cd));
  let next = await ok(generated(id, target.component, { action: 'edit', customerDescription: 'Client supplies it' }, team.cd));
  assert.equal(lineOf(next, target.component).byClient, true);
  next = await ok(generated(id, target.component, { action: 'edit', byClient: false, showToCustomer: false }, team.cd));
  assert.notEqual(lineOf(next, target.component).byClient, true);
  assert.equal(lineOf(next, target.component).customerDescription, 'Client supplies it');
  await ok(generated(id, target.component, zero));
  next = await ok(generated(id, target.component, { action: 'edit', internalNote: 'checked' }));
  const line = lineOf(next, target.component);
  assert.deepEqual([line.zeroCostReason, line.unitPrice, line.showToCustomer, line.internalNote], ['Free issue', 0, false, 'checked']);
  next = await ok(generated(id, target.component, { action: 'edit', zeroCostReason: '', showToCustomer: true, customerDescription: null }));
  const cleared = lineOf(next, target.component);
  assert.deepEqual([cleared.zeroCostReason, cleared.showToCustomer, cleared.unitPrice], [undefined, undefined, target.unitPrice]);
});

maybeTest('a scope with a line in a purchase request is not removed; names stay unique', async () => {
  const project = await engineeringProject('On-Grid C&I');
  const alone = await ok(calculate(project, PV));
  const id = alone._id;
  const combined = await ok(api('PUT', `/revisions/${id}/scopes/lighting`, { user: team.tech, body: { engineeringInput: JOB47 } }));
  const names = combined.boqLines.map(l => l.component);
  assert.equal(new Set(names).size, names.length);
  const shared = combined.boqLines.filter(l => l.scopeKey === 'lighting' && / \(lighting\)$/.test(l.component));
  const mine = combined.boqLines.find(l => l.scopeKey === 'lighting' && l.qty > 0);
  await CommercialRevision.updateOne({ _id: id, 'boqLines.component': mine.component }, { $set: { 'boqLines.$.orderedQty': 1 } });
  const refused = await api('DELETE', `/revisions/${id}/scopes/lighting`, { user: team.tech });
  assert.equal(refused.status, 400, refused.text);
  assert.match(refused.body.message, /purchase request/);
  for (const l of shared) assert.ok(names.includes(l.component.replace(/ \(lighting\)$/, '')), l.component);
});

maybeTest('restore-all brings every removed line back', async () => {
  const { revision, id } = await lightingRevision();
  const targets = revision.boqLines.filter(l => l.qty > 0 && !l.locked).slice(0, 2);
  for (const t of targets) await ok(generated(id, t.component, { action: 'remove' }));
  const next = await ok(api('POST', `/revisions/${id}/generated-lines/restore-all`, { user: team.tech }));
  for (const t of targets) assert.ok(lineOf(next, t.component), t.component);
  assert.equal(next.boqLines.length, revision.boqLines.length);
});

maybeTest('engineering status reaches Complete once the engine reports no error', async () => {
  const { project } = await lightingRevision();
  const r = await api('PATCH', `/projects/${project._id}/engineering-status`, { user: team.tech, body: { status: 'Complete' } });
  assert.equal(r.status, 200, r.text);
  assert.equal((await ok(api('GET', `/projects/${project._id}`, { user: team.md }))).state.engineeringStatus, 'Complete');
});

maybeTest('in a scope: a warning reason and a typed yearly O&M price survive a recalculation', async () => {
  const project = await engineeringProject('On-Grid C&I');
  const id = (await ok(calculate(project, PV)))._id;
  const scope = () => ok(api('PUT', `/revisions/${id}/scopes/lighting`, { user: team.tech, body: { engineeringInput: JOB47 } }));
  let next = await scope();
  const warned = next.engineeringWarnings.find(w => w.scopeKey === 'lighting' && w.needsReason !== false);
  assert.ok(warned);
  await ok(api('PATCH', `/revisions/${id}/warnings/${warned.code}`, { user: team.tech, body: { reason: 'accepted', scopeKey: 'lighting' } }));
  const om = next.omBuild.lines.find(l => l.qty > 0);
  await ok(generated(id, om.component, { action: 'edit', unitPrice: 777, scopeKey: 'lighting' }));
  next = await scope();
  assert.equal(next.engineeringWarnings.find(w => w.code === warned.code && w.scopeKey === 'lighting').reason, 'accepted');
  assert.equal(next.omBuild.lines.find(l => l.component === om.component).unitPrice, 777);
});

maybeTest('a basic project is duplicated with its lines, still in basic mode', async () => {
  const project = await basicProject();
  await addLine(project._id, LINE);
  const copy = await ok(api('POST', `/projects/${project._id}/duplicate`, { user: team.md }));
  assert.equal(copy.revision.engineeringMode, 'basic');
  assert.deepEqual(copy.revision.boqLines.map(l => [l.component, l.qty, l.unitPrice]), [['Lamp', 1, 553100]]);
  assert.notEqual(copy.project.projectCode, project.projectCode);
});

maybeTest('the category of a revision with no lines left can still change', async () => {
  const project = await basicProject();
  const revision = await addLine(project._id, LINE);
  await ok(api('DELETE', `/revisions/${revision._id}/manual-lines/${revision.boqLines[0].manualLineId}`, { user: team.md }));
  const moved = await ok(api('PATCH', `/projects/${project._id}`, { user: team.md, body: { category: 'Solar Water Heating' } }));
  assert.equal(moved.category, 'Solar Water Heating');
  const next = await addLine(project._id, { ...LINE, section: 'solar' });
  assert.equal(next.boqLines.length, 1);
});

maybeTest('a quote file of this project is attached; another project\'s is refused', async () => {
  const Attachment = require('../../models/system/attachmentModel');
  const project = await basicProject();
  const fileFor = owner => Attachment.create({ ownerType: 'CommercialProject', owner, originalName: 'quote.pdf', fileName: 'quote.pdf', storedName: `q-${owner}.pdf`, storageKey: `q-${owner}.pdf`, path: `q-${owner}.pdf`, mimeType: 'application/pdf', size: 1, sha256: String(owner), file: new mongoose.Types.ObjectId() });
  const other = await fileFor(new mongoose.Types.ObjectId());
  const refused = await api('POST', `/projects/${project._id}/manual-lines`, { user: team.md, body: { ...LINE, quoteFile: { attachmentId: other._id } } });
  assert.equal(refused.status, 400, refused.text);
  const mine = await fileFor(project._id);
  const revision = await addLine(project._id, { ...LINE, quoteFile: { attachmentId: mine._id } });
  assert.deepEqual(revision.boqLines[0].quoteFile, { attachmentId: String(mine._id), name: 'quote.pdf' });
});

maybeTest('an xlsx file is parsed, dates included', async () => {
  const xlsx = require('xlsx');
  const project = await basicProject();
  const book = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet([['Section', 'Item', 'Unit', 'Qty', 'Unit cost', 'VAT basis', 'Quote date'], ['lights', 'Lamp', 'pc', 47, 1140, 'incl.', new Date(Date.UTC(2026, 11, 1, 12))]], { cellDates: true }), 'Lines');
  const form = new FormData();
  form.append('file', new Blob([xlsx.write(book, { type: 'buffer', bookType: 'xlsx' })]), 'lines.xlsx');
  const res = await fetch(`${baseUrl}/api/v1/commercial/projects/${project._id}/manual-lines/parse`, { method: 'POST', headers: { 'x-test-user': String(team.md._id) }, body: form });
  const [row] = (await res.json()).data.rows;
  assert.deepEqual(row.errors, []);
  assert.deepEqual([row.line.qty, row.line.unitPrice, row.line.vatBasis, row.line.quoteDate], [47, 1140, 'incl', '2026-12-01']);
});

maybeTest('section 5: an engineering start with no calculation and no line yet is at stage Basic', async () => {
  const project = await engineeringProject('Solar Water Heating');
  const state = () => ok(api('GET', `/projects/${project._id}`, { user: team.md })).then(p => p.state);
  assert.deepEqual([(await state()).stage, (await state()).basic], ['Basic', false]);
  assert.equal((await calculate(project, VILLA)).status, 201);
  assert.notEqual((await state()).stage, 'Basic');
});

maybeTest('options: scopes and project lines refuse B; calculated lines of option B change B only', async () => {
  const project = await engineeringProject('On-Grid C&I');
  const id = (await ok(calculate(project, PV)))._id;
  await ok(api('POST', `/revisions/${id}/options`, { user: team.md, body: { fromKey: 'A' } }));
  for (const r of [
    await api('PUT', `/revisions/${id}/scopes/lighting?option=B`, { user: team.tech, body: { engineeringInput: JOB47 } }),
    await api('POST', `/projects/${project._id}/manual-lines?option=C`, { user: team.md, body: LINE }),
  ]) {
    assert.equal(r.status, 400, r.text);
    assert.match(r.body.message, /option A only/);
  }
  const a = await ok(api('GET', `/revisions/${id}`, { user: team.md }));
  const target = a.boqLines.find(l => l.qty > 0 && !l.locked);
  const b = await ok(api('PATCH', `/revisions/${id}/generated-lines/${encodeURIComponent(target.component)}?option=B`, { user: team.tech, body: { action: 'remove' } }));
  assert.ok(!lineOf(b, target.component));
  assert.ok(lineOf(await ok(api('GET', `/revisions/${id}`, { user: team.md })), target.component), 'option A keeps the line');
  assert.ok(!lineOf(await ok(api('GET', `/revisions/${id}?option=B`, { user: team.md })), target.component));
});

const LOOP = { ...HOTEL, distanceKm: 150, returnLoopM: 40 };
const { returnLoopM, ...NO_LOOP } = LOOP;
const statusOf = async project => (await ok(api('GET', `/projects/${project._id}`, { user: team.md }))).state.engineeringStatus;
const budgetOffer = async id => (await require('../../services/commercial/proposalService').releaseCheck(id)).budgetOffer;

maybeTest('B-15: an open completion item leaves engineering In progress and makes a budget offer', async () => {
  const project = await engineeringProject('Solar Water Heating');
  const made = await calculate(project, NO_LOOP);
  assert.equal(made.status, 201, made.text);
  const id = made.data._id;
  assert.deepEqual(made.data.engineeringResult.openItems.map(i => i.field), ['returnLoopM']);
  assert.equal(await statusOf(project), 'In progress');
  assert.equal(await budgetOffer(id), true);

  await ok(api('PATCH', `/revisions/${id}`, { user: team.md, body: { engineeringInput: LOOP } }));
  assert.equal(await statusOf(project), 'Complete');
  assert.equal(await budgetOffer(id), false);

  // A stored "Complete" does not outlive new open items; the history entry stays.
  await ok(api('PATCH', `/projects/${project._id}/engineering-status`, { user: team.tech, body: { status: 'Complete' } }));
  await ok(api('PATCH', `/revisions/${id}`, { user: team.md, body: { engineeringInput: NO_LOOP } }));
  assert.equal(await statusOf(project), 'In progress');
  assert.equal(await budgetOffer(id), true);
  const seen = await ok(api('GET', `/projects/${project._id}`, { user: team.md }));
  assert.ok(seen.editHistory.some(h => h.changes.some(c => c.field === 'engineeringStatus' && c.to === 'Complete')));

  await ok(api('PATCH', `/projects/${project._id}/engineering-status`, { user: team.tech, body: { status: 'Not needed', reason: 'Client design' } }));
  assert.equal(await statusOf(project), 'Not needed');
  assert.equal(await budgetOffer(id), false);

  // A revision saved before the open items were kept.
  await mongoose.model('CommercialProject').updateOne({ _id: project._id }, { $unset: { engineeringStatus: 1 } });
  await CommercialRevision.updateOne({ _id: id }, { $unset: { 'engineeringResult.openItems': 1 } });
  assert.equal(await statusOf(project), 'Complete');
  assert.equal(await budgetOffer(id), false);
});

maybeTest('B-15: an open item in a scope added to PV does the same', async () => {
  const project = await engineeringProject('On-Grid C&I');
  const id = (await ok(calculate(project, PV)))._id;
  assert.equal(await budgetOffer(id), false);
  const next = await ok(api('PUT', `/revisions/${id}/scopes/water_heating`, { user: team.tech, body: { engineeringInput: NO_LOOP } }));
  assert.deepEqual(next.extraScopes[0].engineeringResult.openItems.map(i => i.field), ['returnLoopM']);
  assert.equal(await statusOf(project), 'In progress');
  assert.equal(await budgetOffer(id), true);
  await ok(api('PUT', `/revisions/${id}/scopes/water_heating`, { user: team.tech, body: { engineeringInput: LOOP } }));
  assert.equal(await statusOf(project), 'Complete');
  assert.equal(await budgetOffer(id), false);
});

maybeTest('5.2: the project state carries the quote-file limit, as set on Pricing Config', async () => {
  const project = await basicProject();
  const limit = async () => (await ok(api('GET', `/projects/${project._id}`, { user: team.md }))).state.quoteFileAboveEgp;
  assert.equal(await limit(), 50000);
  const PricingConfig = mongoose.model('CommercialPricingConfig');
  await PricingConfig.updateOne({ key: 'default' }, { $set: { 'scopes.shared.quoteFileAboveEgp': 80000 } });
  assert.equal(await limit(), 80000);
  await PricingConfig.updateOne({ key: 'default' }, { $unset: { 'scopes.shared': 1 } });
});
