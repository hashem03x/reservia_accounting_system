const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');

// DE-CR-CAT-01 Rev 03, basic mode (B-01 to B-18, C-06, T-03 to T-06), through the real routes (LOCAL Mongo, TEST_DB_URI).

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
async function basicProject(category = 'Solar Lighting', over = {}) {
  const customer = await customerFor();
  const body = { startMode: 'basic', name: `${category} job`, customer: customer._id, region: REGION, category, oneLineScope: '47 yard lights', owner: team.sales._id, crmLead: { channel: 'phone', source: 'Referral' }, ...over };
  return (await ok(api('POST', '/projects', { user: team.md, body }))).project;
}
const addLine = (projectId, line, user = team.md) => api('POST', `/projects/${projectId}/manual-lines`, { user, body: line });
const LINE = { component: 'Solar light 60 W', section: 'lights', unit: 'pc', qty: 47, unitPrice: 9000, supplierNameTyped: 'Nile Lights' };
const sign = (user, id, stage) => api('PATCH', `/approvals/${id}/${stage}`, { user, body: { status: 'Approved', note: '' } });
const cents = n => Math.round(n * 100) / 100;
const getProject = id => ok(api('GET', `/projects/${id}`, { user: team.md }));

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
});

after(async () => {
  if (!DB_URI) return;
  await new Promise(r => server.close(r));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

maybeTest('B-03 / B-04: basic start with and without an existing CRM lead', async () => {
  const known = await customerFor();
  await Lead.create({ refCode: 'L-900001', name: known.name, phone: known.phone, phoneE164: `+2${known.phone}`, channel: 'phone', source: 'Referral', ampDeviceId: 'test-known', replyDueAt: new Date() });
  const base = { startMode: 'basic', name: 'Known customer', customer: known._id, region: REGION, category: 'Solar Lighting', oneLineScope: 'Yard lights', owner: team.sales._id };
  const made = await ok(api('POST', '/projects', { user: team.md, body: base }));
  assert.match(made.project.projectCode, /^SLT-/);
  assert.equal(made.crmLead.mode, 'linked');

  const fresh = await customerFor();
  const before = await CommercialProject.countDocuments();
  const refused = await api('POST', '/projects', { user: team.md, body: { ...base, customer: fresh._id } });
  assert.equal(refused.status, 400, refused.text);
  assert.equal(await CommercialProject.countDocuments(), before);
  const next = await ok(api('POST', '/projects', { user: team.md, body: { ...base, customer: fresh._id, crmLead: { channel: 'phone', source: 'Referral' } } }));
  assert.equal(Number(next.project.projectCode.slice(4)), Number(made.project.projectCode.slice(4)) + 1, 'a refused start uses no number');

  const missing = await api('POST', '/projects', { user: team.md, body: { startMode: 'basic', name: 'x', customer: fresh._id, category: 'Solar Lighting' } });
  assert.equal(missing.status, 400);
  assert.match(missing.body.message, /region.*scope.*owns/is);
});

maybeTest('B-02 / C-06: an empty basic project has no price, and its category changes until the first line', async () => {
  const project = await basicProject();
  const got = await getProject(project._id);
  assert.equal(got.currentRevision, null);
  assert.equal(got.state.stage, 'Basic');
  assert.equal(got.state.categoryLocked, false);
  assert.doesNotMatch(JSON.stringify(got), /NaN/);

  const moved = await ok(api('PATCH', `/projects/${project._id}`, { user: team.md, body: { category: 'Solar Water Heating' } }));
  assert.equal(moved.category, 'Solar Water Heating');
  assert.equal(moved.projectCode, project.projectCode);
  assert.equal((await Lead.findById(moved.crmLead)).category, 'Solar Water Heating');

  await ok(addLine(project._id, { ...LINE, section: 'solar' }));
  const locked = await api('PATCH', `/projects/${project._id}`, { user: team.md, body: { category: 'Solar Lighting' } });
  assert.equal(locked.status, 400, locked.text);
});

maybeTest('B-05 to B-10: the first line creates revision 1; validation, VAT basis, permissions', async () => {
  const project = await basicProject();
  for (const [bad, message] of [[{ unit: 'box' }, /unit/i], [{ qty: 1.5 }, /whole/i], [{ unitPrice: 0 }, /reason/i], [{ section: 'solar' }, /section/i]]) {
    const r = await addLine(project._id, { ...LINE, ...bad });
    assert.equal(r.status, 400, r.text);
    assert.match(r.body.message, message);
  }
  assert.equal(await CommercialRevision.countDocuments({ project: project._id }), 0);
  const typedBySales = await addLine(project._id, LINE, team.sales);
  assert.equal(typedBySales.status, 403, typedBySales.text);
  const revision = await ok(addLine(project._id, { ...LINE, unitPrice: undefined }, team.sales));
  assert.equal(revision.revisionNumber, 1);
  assert.equal(revision.engineeringMode, 'basic');
  assert.equal((await getProject(project._id)).state.stage, 'BOQ in progress');

  const incl = await ok(addLine(project._id, { component: 'Pole 8 m', section: 'poles', unit: 'pc', qty: 47, typedUnitCost: 1140, vatBasis: 'incl', ownWork: true }));
  const pole = incl.boqLines.find(l => l.component === 'Pole 8 m');
  assert.equal(pole.unitPrice, 1000);
  assert.equal(pole.typedUnitCost, 1140);
});

maybeTest('T-03, T-04, T-05: target price, margin floor and the MD', async () => {
  const project = await basicProject();
  let revision = await ok(addLine(project._id, { component: 'Supply and install', section: 'lights', unit: 'lot', qty: 1, unitPrice: 553100 }));
  const id = revision._id;
  const blocked = await sign(team.tech, id, 'STAGE1');
  assert.equal(blocked.status, 400, blocked.text);
  assert.match(blocked.body.message, /"Supply and install" has no supplier/);
  revision = await ok(api('PATCH', `/revisions/${id}/manual-lines/${revision.boqLines[0].manualLineId}`, { user: team.md, body: { supplierNameTyped: 'Nile Lights' } }));
  assert.equal((await getProject(project._id)).state.stage, 'Ready for pricing');
  assert.equal(cents(revision.pricing.netExclVat), 892096.77);
  assert.equal(cents(revision.pricing.vatAmt), 124893.55);
  assert.equal(cents(revision.pricing.grossInclVat), 1016990.32);

  revision = await ok(api('PUT', `/revisions/${id}/target-price`, { user: team.md, body: { netExclVat: 850000 } }));
  assert.equal(revision.pricing.netExclVat, 850000);
  assert.equal(Math.round(revision.pricing.grossProfitPct * 1000) / 10, 34.9);
  await ok(sign(team.tech, id, 'STAGE1'));
  await ok(sign(team.bdm, id, 'STAGE2'));
  await ok(sign(team.cd, id, 'STAGE2'));
  assert.notEqual((await stored(id)).releaseStatus, 'APPROVED FOR ISSUE');
  await ok(sign(team.md, id, 'MD'));
  assert.equal((await stored(id)).releaseStatus, 'APPROVED FOR ISSUE');
  assert.equal((await getProject(project._id)).state.stage, 'Released');

  const reset = await ok(api('PUT', `/revisions/${id}/target-price`, { user: team.md, body: { reset: true } }));
  assert.equal(cents(reset.pricing.netExclVat), 892096.77);
  const tooHigh = await api('PUT', `/revisions/${id}/target-price`, { user: team.md, body: { gpPct: 0.95 } });
  assert.equal(tooHigh.status, 400, tooHigh.text);
});

maybeTest('T-06: history names who changed 47 to 48; copy, reorder, delete; costs stay hidden', async () => {
  const project = await basicProject();
  const revision = await ok(addLine(project._id, { ...LINE, internalNote: 'quoted by phone' }));
  const id = revision._id;
  const lineId = revision.boqLines[0].manualLineId;
  await ok(api('PATCH', `/revisions/${id}/manual-lines/${lineId}`, { user: team.md, body: { qty: 48, unitPrice: 9100 } }));
  const history = (await getProject(project._id)).editHistory.flatMap(h => h.changes.map(c => ({ ...c, by: h.byName, at: h.at })));
  const change = history.find(c => c.field === 'BOQ line "Solar light 60 W" - quantity');
  assert.deepEqual([change.from, change.to, change.by], [47, 48, 'Md']);
  assert.ok(change.at);

  const copied = await ok(api('POST', `/revisions/${id}/manual-lines/${lineId}/copy`, { user: team.md }));
  assert.equal(copied.boqLines.length, 2);
  const ids = copied.boqLines.map(l => l.manualLineId);
  const reordered = await ok(api('PATCH', `/revisions/${id}/manual-lines/reorder`, { user: team.md, body: { order: [ids[1], ids[0]] } }));
  assert.deepEqual(reordered.boqLines.map(l => l.manualLineId), [ids[1], ids[0]]);
  await ok(api('DELETE', `/revisions/${id}/manual-lines/${ids[1]}`, { user: team.md }));

  for (const path of [`/revisions/${id}`, `/projects/${project._id}`]) {
    const seen = await api('GET', path, { user: team.proc });
    assert.equal(seen.status, 200, seen.text);
    assert.doesNotMatch(seen.text, /9100|Nile Lights|quoted by phone|"unitPrice"|netExclVat/, path);
  }
});

maybeTest('B-09: bulk loads the good rows and lists the bad ones; parse saves nothing', async () => {
  const project = await basicProject();
  const form = new FormData();
  form.append('file', new Blob(['Section,Item,Unit,Qty,Unit cost\nPoles and foundations,Pole,pc,47,1000\nlights,Lamp,box,1,5\n'], { type: 'text/csv' }), 'lines.csv');
  const parsed = await (await fetch(`${baseUrl}/api/v1/commercial/projects/${project._id}/manual-lines/parse`, { method: 'POST', headers: { 'x-test-user': String(team.md._id) }, body: form })).json();
  assert.equal(parsed.data?.rows.length, 2, JSON.stringify(parsed));
  assert.deepEqual([parsed.data.rows[0].errors.length, parsed.data.rows[1].errors.length], [0, 1]);
  assert.equal(parsed.data.rows[0].line.section, 'poles');
  assert.equal(await CommercialRevision.countDocuments({ project: project._id }), 0);

  const bulk = await ok(api('POST', `/projects/${project._id}/manual-lines/bulk`, { user: team.md, body: { lines: parsed.data.rows.map(r => r.line) } }));
  assert.equal(bulk.added, 1);
  assert.equal(bulk.rejected[0].row, 2);
  assert.equal(bulk.revision.boqLines.length, 1);
});

maybeTest('B-18: adding engineering to a basic project makes a new revision and leaves the first as it was', async () => {
  const project = await basicProject('On-Grid C&I', { estimatedSize: 30 });
  const first = await ok(addLine(project._id, { component: 'Site survey', unit: 'lot', qty: 1, unitPrice: 1000, ownWork: true }));
  const earlier = await stored(first._id);
  const next = await ok(api('POST', `/revisions/project/${project._id}`, { user: team.tech, body: { engineeringInput: { kWp: 30, pvModuleModel: 'JKM475M-7RL3', structureType: 'Hangar Roof', acLengthM: 20, annualConsumptionKwh: 60000 } } }));
  assert.equal(next.revisionNumber, 2);
  assert.equal(next.engineeringMode, 'engineered');
  assert.ok(next.boqLines.some(l => l.component === 'Site survey'));
  const later = await stored(first._id);
  assert.deepEqual({ lines: later.boqLines, pricing: later.pricing }, { lines: earlier.boqLines, pricing: earlier.pricing });
});

maybeTest('the engineering status: Not needed needs an engineer and a reason', async () => {
  const project = await basicProject();
  const patch = (user, body) => api('PATCH', `/projects/${project._id}/engineering-status`, { user, body });
  assert.equal((await patch(team.bdm, { status: 'Not needed', reason: 'x' })).status, 403);
  assert.equal((await patch(team.tech, { status: 'Not needed' })).status, 400);
  assert.equal((await patch(team.tech, { status: 'Complete' })).status, 400);
  await ok(patch(team.tech, { status: 'Not needed', reason: 'Supply only' }));
  assert.equal((await getProject(project._id)).state.engineeringStatus, 'Not needed');
});

maybeTest('a basic revision recalculates; save to Price Book, job actuals and form options answer', async () => {
  const project = await basicProject();
  const revision = await ok(addLine(project._id, { ...LINE, brandModel: 'Nile NL-60' }));
  const again = await ok(api('PATCH', `/revisions/${revision._id}`, { user: team.md, body: {} }));
  assert.equal(again.engineeringMode, 'basic');
  assert.equal(again.boqLines.length, 1);
  const save = () => api('POST', `/revisions/${revision._id}/manual-lines/${revision.boqLines[0].manualLineId}/save-to-price-book`, { user: team.md, body: { updateExisting: false } });
  assert.equal((await ok(save())).status, 'created');
  assert.equal((await ok(save())).status, 'exists');
  const actuals = await ok(api('PUT', `/projects/${project._id}/job-actuals`, { user: team.tech, body: { personDays: 12, trips: 3 } }));
  assert.equal(actuals.actual.personDays, 12);
  const { jobs, items } = await require('../../services/commercial/jobActuals').averages(5);
  assert.equal(jobs, 1);
  assert.ok(items.some(i => i.key === 'personDays_actual' && i.value === 12));
  const options = await ok(api('GET', '/projects/form-options', { user: team.md }));
  assert.ok(options.categoryDetails.length && options.boqUnits.length);
  const listed = await api('GET', '/projects?category=Solar%20Lighting', { user: team.md });
  assert.ok(listed.body.results > 0, listed.text);
});
