const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');
const priceAllLines = require('./priceAllLines');

// Overall GP adjustment (29 Dec 2026) through the real routes: 35% and above applies directly, below it
// the MD approves first. Needs a LOCAL replica-set Mongo (TEST_DB_URI).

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

let server, baseUrl, User, CommercialRevision, CommercialProject, GpRequest, Notification, AuditLog, team;
const REGION = 'Cairo - 10th of Ramadan';
const PV = { kWp: 30, pvModuleModel: 'JKM475M-7RL3', structureType: 'Hangar Roof', acLengthM: 20, annualConsumptionKwh: 60000 };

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
const near = (a, b, tol = 0.011) => assert.ok(Math.abs(a - b) <= tol, `${a} is not ${b}`);
const gpOf = p => (p.netExclVat - p.cogs) / p.netExclVat;
const priceFor = (cost, gp) => Math.ceil((cost / (1 - gp)) * 100 - 1e-6) / 100;
const mainOf = async id => {
  const r = await stored(id);
  return { pricing: r.pricing, lines: r.boqLines, revision: r };
};

before(async () => {
  if (!DB_URI) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  CommercialRevision = require('../../models/commercial/commercialRevisionModel');
  require('../../models/inventory/productModel');
  require('../../models/categoryModel');
  CommercialProject = require('../../models/commercial/commercialProjectModel');
  require('../../models/crm/leadModel');
  GpRequest = require('../../models/commercial/gpAdjustmentRequestModel');
  Notification = require('../../models/system/notificationModel');
  AuditLog = require('../../models/system/auditLogModel');
  await User.init();
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/v1/commercial/projects', require('../../routes/commercial/projectRoute'));
  app.use('/api/v1/commercial/revisions', require('../../routes/commercial/revisionRoute'));
  app.use('/api/v1/commercial/approvals', require('../../routes/commercial/approvalRoute'));
  app.use('/api/v1/commercial/proposals', require('../../routes/commercial/proposalRoute'));
  app.use('/api/v1/commercial/gp-adjustments', require('../../routes/commercial/gpAdjustmentRoute'));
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
  team = {
    md: await makeUser('Ahmed Md', 'md'), cd: await makeUser('Sara Cd', 'commercial_director'), bdm: await makeUser('Bdm', 'bdm'),
    tech: await makeUser('Tech', 'technical'), sales: await makeUser('Sales', 'sales'), proc: await makeUser('Proc', 'procurement'),
  };
  const MaterialItem = require('../../models/commercial/materialItemModel');
  await MaterialItem.create({ key: 'Test|L200|', category: 'Solar Light', brand: 'Test', model: 'L200', unit: 'pc', unitPrice: 9000, attrs: { lumens: 5600, panelWp: 105, batteryWh: 256, batteryChemistry: 'LiFePO4', heightMinM: 6, heightMaxM: 8, spacingMinM: 25, spacingMaxM: 35 }, sourceWorkbook: 'test', sourceSheet: 'test' });
});

after(async () => {
  if (!DB_URI) return;
  await new Promise(r => server.close(r));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

async function newProject(category) {
  const customer = await customerFor();
  const body = { name: `${category} ${++seq}`, customer: customer._id, country: 'Egypt', region: REGION, category, estimatedSize: 47, scope: 'Supply & Installation', crmLead: { channel: 'phone', source: 'Referral', estimatedKwp: 30 } };
  return (await ok(api('POST', '/projects', { user: team.md, body }))).project;
}
/** An engineered PV deal with a complete BOQ. */
async function pvDeal() {
  const project = await newProject('On-Grid C&I');
  const revision = await ok(api('POST', `/revisions/project/${project._id}`, { user: team.md, body: { engineeringInput: PV } }));
  await priceAllLines((m, url, o) => api(m, url.replace('/api/v1/commercial', ''), o), team.md, revision._id);
  return { project, id: revision._id };
}
const view = (user, id, q = '') => api('GET', `/gp-adjustments/revisions/${id}${q}`, { user });
const submit = (user, id, gpPct, extra = {}, q = '') => api('POST', `/gp-adjustments/revisions/${id}${q}`, { user, body: { gpPct, ...extra } });
const decide = (user, requestId, status, comment) => api('PATCH', `/gp-adjustments/requests/${requestId}`, { user, body: { status, comment } });
const withdraw = (user, requestId) => api('PATCH', `/gp-adjustments/requests/${requestId}/withdraw`, { user });
const tasksOf = async user => (await ok(api('GET', '/approvals/tasks', { user }))).tasks;
const gpTasks = async (user, id) => (await tasksOf(user)).filter(t => t.kind === 'gp' && String(t.revisionId) === String(id));
const sign = (user, id, stage) => api('PATCH', `/approvals/${id}/${stage}`, { user, body: { status: 'Approved', note: '' } });
const signAll = async id => {
  await ok(sign(team.tech, id, 'STAGE1'));
  await ok(sign(team.bdm, id, 'STAGE2'));
  await ok(sign(team.cd, id, 'STAGE2'));
};
const unchanged = async (id, before) => {
  const now = await stored(id);
  assert.deepEqual(now.pricing, before.pricing);
  assert.deepEqual(now.pricingConfigApplied, before.pricingConfigApplied);
};
const requestBelow = async (id, gp = 0.3, q = '') => (await ok(submit(team.cd, id, gp, {}, q))).request;

maybeTest('40%, exactly 35%: the S&C Director applies directly; costs stay and lines add up to the net', async () => {
  for (const gp of [0.4, 0.35]) {
    const { id } = await pvDeal();
    const before = await mainOf(id);
    const preview = await ok(api('POST', `/gp-adjustments/revisions/${id}/preview`, { user: team.cd, body: { gpPct: gp } }));
    await unchanged(id, before.revision);
    assert.equal(preview.figures.needsApproval, false);
    const done = await ok(submit(team.cd, id, gp));
    assert.equal(done.applied, true);
    const now = await mainOf(id);
    near(now.pricing.netExclVat, priceFor(before.pricing.cogs, gp));
    assert.equal(now.pricing.netExclVat >= preview.figures.adjustedPrice - 0.011, true);
    assert.ok(gpOf(now.pricing) >= gp - 1e-12);
    near(now.lines.reduce((s, l) => s + (l.lineSellingTotal || 0), 0), now.pricing.netExclVat, 0.05);
    near(now.pricing.cogs, before.pricing.cogs, 1e-6);
    assert.deepEqual(now.lines.map(l => [l.component, l.qty, l.unitPrice, l.total]), before.lines.map(l => [l.component, l.qty, l.unitPrice, l.total]));
    assert.equal(await GpRequest.countDocuments({ revision: id }), 0);
    const card = await ok(view(team.cd, id));
    assert.equal(card.adjustment.active, true);
    assert.equal(card.adjustment.targetGpPct, gp);
    assert.equal(await AuditLog.countDocuments({ action: 'gp-adjustment.applied', entityId: String(id) }), 1);
  }
});

maybeTest('34.99% creates a request, changes nothing, and tells the MD', async () => {
  const { id, project } = await pvDeal();
  const before = await stored(id);
  const r = await ok(submit(team.cd, id, 0.3499, { note: 'to win it' }));
  assert.equal(r.applied, false);
  assert.equal(r.request.status, 'pending');
  await unchanged(id, before);
  const request = await GpRequest.findById(r.request._id).lean();
  assert.equal(request.requestedByRole, 'commercial_director');
  assert.equal(request.optionKey, 'A');
  near(request.requestedPrice, priceFor(before.pricing.cogs, 0.3499));
  assert.equal(request.basis.cogs, before.pricing.cogs);

  const tasks = await gpTasks(team.md, id);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].requestedGpPct, 0.3499);
  assert.equal(tasks[0].currentPrice, request.currentPrice);
  assert.equal(String(tasks[0].projectId), String(project._id));
  assert.equal((await gpTasks(team.cd, id)).length, 0);
  assert.ok((await tasksOf(team.tech)).every(t => t.kind === undefined));
  const notice = await Notification.findOne({ user: team.md._id, type: 'commercial.gp.requested', entityId: String(project._id) });
  assert.equal(notice.entity, 'CommercialGpRequest');
  assert.equal(await AuditLog.countDocuments({ action: 'gp-adjustment.requested', entityId: String(id) }), 1);

  const wf = await ok(api('GET', `/approvals/${id}/workflow`, { user: team.md }));
  assert.equal(wf.gpRequests[0].canDecide, true);
  assert.equal(wf.gpRequests[0].requestedPrice, request.requestedPrice);
  const technical = await api('GET', `/approvals/${id}/workflow`, { user: team.tech });
  assert.equal(technical.data.gpRequests[0].status, 'pending');
  assert.doesNotMatch(JSON.stringify(technical.data.gpRequests), /Price|Gp|Cost|win it/);
  const hidden = await ok(view(team.tech, id));
  assert.equal(hidden.figures, null);
  assert.equal(hidden.canAdjust, false);
  assert.deepEqual(hidden.requests, []);
});

maybeTest('30% approved by the MD gives the exact figures and clears the task', async () => {
  const { id } = await pvDeal();
  const before = await mainOf(id);
  await signAll(id);
  const request = await requestBelow(id, 0.3);
  assert.equal((await stored(id)).stage1.status, 'Approved', 'a request alone resets nothing');
  const r = await ok(decide(team.md, request._id, 'approved', 'agreed'));
  assert.equal(r.request.status, 'approved');
  assert.ok(r.revision.recalcSummary.approvalsReset.length, 'sign-offs reset');
  const now = await mainOf(id);
  near(now.pricing.netExclVat, priceFor(before.pricing.cogs, 0.3));
  assert.ok(gpOf(now.pricing) >= 0.3 - 1e-12);
  near(now.pricing.cogs, before.pricing.cogs, 1e-6);
  near(now.lines.reduce((s, l) => s + (l.lineSellingTotal || 0), 0), now.pricing.netExclVat, 0.05);
  const levers = now.revision.pricingConfigApplied.levers;
  assert.equal(levers.gpApproval.byName, 'Ahmed Md');
  assert.equal(levers.gpApproval.cost, now.pricing.cogs);
  assert.equal(String(levers.gpApproval.requestId), String(request._id));
  assert.equal(now.revision.stage1.status, 'Pending');
  assert.equal(now.revision.stage2.status, 'Pending');
  assert.equal((await gpTasks(team.md, id)).length, 0);
  assert.equal(await Notification.countDocuments({ user: team.cd._id, type: 'commercial.gp.approved', dedupeKey: new RegExp(String(request._id)) }), 1);
  const audit = await AuditLog.findOne({ action: 'gp-adjustment.approved', entityId: String(id) }).lean();
  near(audit.before.netExclVat, before.pricing.netExclVat, 1e-6);
  near(audit.after.netExclVat, now.pricing.netExclVat, 1e-6);
  near(audit.after.cogs, before.pricing.cogs, 1e-6);
  // the normal stage sign-offs still follow
  await signAll(id);
  assert.equal((await stored(id)).releaseStatus, 'APPROVED FOR ISSUE');
});

maybeTest('the MD applies below 35% directly and records the approval as their own', async () => {
  const { id } = await pvDeal();
  const r = await ok(submit(team.md, id, 0.3));
  assert.equal(r.applied, true);
  const levers = (await stored(id)).pricingConfigApplied.levers;
  assert.equal(levers.gpApproval.byName, 'Ahmed Md');
  assert.equal(levers.gpApproval.requestId, null);
});

maybeTest('other roles are refused and a role in the body is ignored', async () => {
  const { id } = await pvDeal();
  const before = await stored(id);
  for (const role of ['bdm', 'sales', 'tech', 'proc']) {
    assert.equal((await submit(team[role], id, 0.4, { role: 'md', roles: ['md'] })).status, 403, role);
    assert.equal((await api('POST', `/gp-adjustments/revisions/${id}/preview`, { user: team[role], body: { gpPct: 0.4 } })).status, 403, role);
  }
  await unchanged(id, before);
  const request = await requestBelow(id);
  for (const role of ['cd', 'bdm', 'sales', 'tech', 'proc']) {
    const r = await api('PATCH', `/gp-adjustments/requests/${request._id}`, { user: team[role], body: { status: 'approved', role: 'md', roles: ['md'] } });
    assert.equal(r.status, 403, role);
  }
  assert.equal((await withdraw(team.md, request._id)).status, 403, 'only the requester withdraws');
  await unchanged(id, before);
});

maybeTest('reject needs a comment, keeps prices and allows a new request; withdraw too', async () => {
  const { id } = await pvDeal();
  const before = await stored(id);
  const first = await requestBelow(id);
  assert.equal((await submit(team.cd, id, 0.31)).status, 409, 'one open request');
  assert.equal((await submit(team.md, id, 0.4)).status, 409, 'a direct change waits for the request');
  assert.equal(await GpRequest.countDocuments({ revision: id }), 1);
  assert.equal((await decide(team.md, first._id, 'rejected', '  ')).status, 400);
  await ok(decide(team.md, first._id, 'rejected', 'too low'));
  await unchanged(id, before);
  assert.equal((await gpTasks(team.md, id)).length, 0);
  assert.equal((await decide(team.md, first._id, 'approved')).status, 409);
  const card = await ok(view(team.cd, id));
  assert.equal(card.openRequest, null);
  assert.equal(card.requests[0].comment, 'too low');
  const second = await requestBelow(id, 0.32);
  await ok(withdraw(team.cd, second._id));
  assert.equal((await decide(team.md, second._id, 'approved')).status, 409);
  await unchanged(id, before);
  for (const action of ['rejected', 'withdrawn']) assert.equal(await AuditLog.countDocuments({ action: `gp-adjustment.${action}`, entityId: String(id) }), 1, action);
});

maybeTest('two simultaneous approvals apply once; two simultaneous requests leave one', async () => {
  const { id } = await pvDeal();
  const before = await stored(id);
  const both = await Promise.all([submit(team.cd, id, 0.3), submit(team.cd, id, 0.3)]);
  assert.deepEqual(both.map(r => r.status).sort(), [200, 409]);
  const request = both.find(r => r.status === 200).data.request;
  const second = await makeUser('Second Md', 'md');
  const decisions = await Promise.all([decide(team.md, request._id, 'approved'), decide(second, request._id, 'approved')]);
  assert.deepEqual(decisions.map(r => r.status).sort(), [200, 409], decisions.map(r => r.text).join());
  assert.equal(await AuditLog.countDocuments({ action: 'gp-adjustment.approved', entityId: String(id) }), 1);
  near((await stored(id)).pricing.netExclVat, priceFor(before.pricing.cogs, 0.3));
  await User.updateOne({ _id: second._id }, { $set: { isActive: false } });
});

maybeTest('no active MD: the request is refused', async () => {
  const { id } = await pvDeal();
  await User.updateOne({ _id: team.md._id }, { $set: { isActive: false } });
  try {
    const r = await submit(team.cd, id, 0.3);
    assert.equal(r.status, 400);
    assert.match(r.body.message, /no active Managing Director/);
    assert.equal(await GpRequest.countDocuments({ revision: id }), 0);
  } finally {
    await User.updateOne({ _id: team.md._id }, { $set: { isActive: true } });
  }
});

maybeTest('BOQ or cost changed while pending: nothing is applied and the request is stale', async () => {
  for (const change of [{ qty: 6 }, { unitPrice: 900 }]) {
    const { id } = await pvDeal();
    const request = await requestBelow(id);
    await ok(api('PATCH', `/revisions/${id}`, { user: team.md, body: { manualOverrides: { 'DC Circuit Breaker': change } } }));
    const changed = await stored(id);
    assert.equal((await gpTasks(team.md, id)).length, 0);
    assert.ok((await ok(view(team.cd, id))).openRequest.outdated);
    const r = await decide(team.md, request._id, 'approved');
    assert.equal(r.status, 409, r.text);
    assert.match(r.body.message, /new request/);
    await unchanged(id, changed);
    assert.equal((await GpRequest.findById(request._id).lean()).status, 'stale');
    assert.equal(await AuditLog.countDocuments({ action: 'gp-adjustment.stale', entityId: String(id) }), 1);
    assert.equal(await Notification.countDocuments({ user: team.cd._id, type: 'commercial.gp.stale', dedupeKey: new RegExp(String(request._id)) }), 1);
    await requestBelow(id);
  }
});

maybeTest('an outdated request does not block the next one', async () => {
  const { id } = await pvDeal();
  const first = await requestBelow(id);
  await ok(api('PATCH', `/revisions/${id}`, { user: team.md, body: { manualOverrides: { 'DC Circuit Breaker': { unitPrice: 900 } } } }));
  await requestBelow(id, 0.31);
  assert.equal((await GpRequest.findById(first._id).lean()).status, 'stale');
});

maybeTest('a superseded or issued revision is refused and its pending request goes stale', async () => {
  const superseded = await pvDeal();
  const a = await requestBelow(superseded.id);
  await ok(api('POST', `/revisions/project/${superseded.project._id}`, { user: team.md, body: { engineeringInput: PV } }));
  assert.equal((await gpTasks(team.md, superseded.id)).length, 0);
  assert.equal((await decide(team.md, a._id, 'approved')).status, 409);
  assert.equal((await GpRequest.findById(a._id).lean()).status, 'stale');
  assert.equal((await submit(team.cd, superseded.id, 0.4)).status, 400);

  const issued = await pvDeal();
  const b = await requestBelow(issued.id);
  const before = await stored(issued.id);
  await mongoose.connection.collection('commercialproposals').insertOne({ revision: before._id, project: before.project, proposalNumber: `T-${++seq}`, version: 1 });
  assert.equal((await gpTasks(team.md, issued.id)).length, 0);
  assert.equal((await decide(team.md, b._id, 'approved')).status, 409);
  const r = await submit(team.md, issued.id, 0.4);
  assert.equal(r.status, 400);
  assert.match(r.body.message, /already issued/);
  await unchanged(issued.id, before);
});

maybeTest('optional and excluded lines stay out of the base GP and the optional price does not move', async () => {
  const { id } = await pvDeal();
  const priced = (await stored(id)).boqLines.filter(l => l.total > 0 && !l.locked && !l.byClient);
  const [optional, excluded] = priced.slice(-2).map(l => l.component);
  for (const [component, classification] of [[optional, 'optional'], [excluded, 'excluded']]) {
    await ok(api('PATCH', `/revisions/${id}/boq-lines/${encodeURIComponent(component)}/classification`, { user: team.md, body: { classification } }));
  }
  const before = await mainOf(id);
  const optionalPrice = before.lines.find(l => l.component === optional).lineSellingTotal;
  await ok(submit(team.cd, id, 0.45));
  const now = await mainOf(id);
  near(now.pricing.cogs, before.pricing.cogs, 1e-6);
  near(now.pricing.netExclVat, priceFor(before.pricing.cogs, 0.45));
  near(now.lines.find(l => l.component === optional).lineSellingTotal, optionalPrice, 1e-6);
  near(now.lines.filter(l => !l.classification || l.classification === 'included').reduce((s, l) => s + (l.lineSellingTotal || 0), 0), now.pricing.netExclVat, 0.05);
});

maybeTest('option B: the request and the approval change option B only, whatever the URL says', async () => {
  const { id } = await pvDeal();
  await ok(api('POST', `/revisions/${id}/options`, { user: team.md, body: { fromKey: 'A' } }));
  const before = await stored(id);
  const optionOf = (rev, key) => rev.options.find(o => o.key === key);
  const request = await requestBelow(id, 0.3, '?option=B');
  assert.equal(request.optionKey, 'B');
  assert.equal((await ok(view(team.cd, id))).openRequest, null);
  // A direct change of A leaves B's request standing.
  await ok(submit(team.cd, id, 0.4));
  await ok(api('PATCH', `/gp-adjustments/requests/${request._id}?option=A`, { user: team.md, body: { status: 'approved' } }));
  const now = await stored(id);
  near(optionOf(now, 'B').pricing.netExclVat, priceFor(optionOf(before, 'B').pricing.cogs, 0.3));
  near(optionOf(now, 'A').pricing.netExclVat, priceFor(optionOf(before, 'A').pricing.cogs, 0.4));
  near(now.pricing.netExclVat, optionOf(now, 'A').pricing.netExclVat, 1e-6);
  assert.equal(optionOf(now, 'B').pricingConfigApplied.levers.gpApproval.gpPct, 0.3);
  assert.equal((await view(team.cd, id, '?option=C')).status, 404);
  assert.equal((await submit(team.cd, id, 0.4, {}, '?option=C')).status, 404);
});

maybeTest('recalculation and a new revision keep the adjusted GP', async () => {
  const { id, project } = await pvDeal();
  await ok(submit(team.cd, id, 0.4));
  await ok(api('PATCH', `/revisions/${id}`, { user: team.md, body: { manualOverrides: { 'DC Circuit Breaker': { unitPrice: 900 } } } }));
  near(gpOf((await stored(id)).pricing), 0.4, 1e-4);
  const next = await ok(api('POST', `/revisions/project/${project._id}`, { user: team.md, body: { engineeringInput: PV } }));
  near(gpOf((await stored(next._id)).pricing), 0.4, 1e-4);
});

maybeTest('a cost change after a below-35% approval blocks sign-off and issue', async () => {
  const { id } = await pvDeal();
  const request = await requestBelow(id);
  await ok(decide(team.md, request._id, 'approved'));
  await signAll(id);
  await ok(api('PATCH', `/revisions/${id}`, { user: team.md, body: { manualOverrides: { 'DC Circuit Breaker': { unitPrice: 900 } } } }));
  const r = await sign(team.tech, id, 'STAGE1');
  assert.equal(r.status, 400, r.text);
  assert.match(r.body.message, /cost changed/);
  assert.equal((await stored(id)).releaseStatus, 'NOT RELEASED');
  const issue = await api('POST', `/proposals/revision/${id}`, { user: team.md, body: {} });
  assert.equal(issue.status, 400, issue.text);
  assert.ok((await ok(view(team.cd, id))).adjustment.problem);
});

maybeTest('the MD floor sign-off still applies after an approved adjustment', async () => {
  const project = await newProject('Solar Lighting');
  const input = { lightKey: 'Test|L200|', quantityBasis: 'client', clientQty: 47, mountingHeightM: 8, foundationType: 'cast', soil: 'sand', distanceKm: 150, seaDistanceKm: 200 };
  const revision = await ok(api('POST', `/revisions/project/${project._id}`, { user: team.md, body: { engineeringInput: input } }));
  const request = await requestBelow(revision._id);
  await ok(decide(team.md, request._id, 'approved'));
  const wf = await ok(api('GET', `/approvals/${revision._id}/workflow`, { user: team.md }));
  assert.ok(wf.mdSignoffReasons.some(x => /below the 35% floor/.test(x)), wf.mdSignoffReasons.join());
});

maybeTest('reset takes the adjustment off and returns the standard price', async () => {
  const { id } = await pvDeal();
  const before = await mainOf(id);
  await ok(submit(team.cd, id, 0.45));
  await ok(api('PUT', `/revisions/${id}/target-price`, { user: team.cd, body: { reset: true } }));
  near((await stored(id)).pricing.netExclVat, before.pricing.netExclVat);
  assert.equal((await ok(view(team.cd, id))).adjustment.active, false);
});

maybeTest('the older target-price route waits while a request is open', async () => {
  const { id } = await pvDeal();
  await ok(submit(team.cd, id, 0.45));
  const request = await requestBelow(id);
  const before = await stored(id);
  const reset = () => api('PUT', `/revisions/${id}/target-price`, { user: team.cd, body: { reset: true } });
  assert.equal((await reset()).status, 409);
  await unchanged(id, before);
  await ok(withdraw(team.cd, request._id));
  await ok(reset());
});

maybeTest('a stale calculation stamp is refused', async () => {
  const { id } = await pvDeal();
  const r = await submit(team.cd, id, 0.4, { expectedCalculatedAt: '2020-01-01T00:00:00.000Z' });
  assert.equal(r.status, 409);
  assert.equal((await submit(team.cd, id, 0.99)).status, 400);
  assert.equal((await submit(team.cd, id, 'abc')).status, 400);
});

maybeTest('a permitted project deletion removes its GP requests', async () => {
  const { id, project } = await pvDeal();
  await requestBelow(id);
  const p = await CommercialProject.findById(project._id).lean();
  await ok(api('DELETE', `/projects/${project._id}`, { user: team.md, body: { reason: 'test deal', confirm: p.dealNumber || p.projectCode } }));
  assert.equal(await GpRequest.countDocuments({ project: project._id }), 0);
});
