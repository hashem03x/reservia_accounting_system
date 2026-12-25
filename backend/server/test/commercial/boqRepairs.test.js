const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');

// DE-CR-CAT-01 Rev 03, F-03 to F-07 on engineered PV, through the real routes (LOCAL Mongo, TEST_DB_URI).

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

let server, baseUrl, User, CommercialRevision, team;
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
async function deal() {
  const customer = await User.create({ name: `Customer ${++seq}`, phone: `0100000${String(seq).padStart(4, '0')}`, role: 'user', type: 'offline', isOffline: true });
  const project = (await ok(api('POST', '/projects', { user: team.md, body: { crmLead: { estimatedKwp: 80, channel: 'phone', source: 'Referral' }, name: 'F-03 deal', customer: customer._id, country: 'Egypt', region: REGION, category: 'On-Grid C&I', scope: 'Supply & Installation' } }))).project;
  const revision = await ok(api('POST', `/revisions/project/${project._id}`, { user: team.md, body: { engineeringInput: INPUT } }));
  return { project, id: revision._id, revision };
}
const stored = id => CommercialRevision.findById(id).lean();
const PRICES = { 'AC Cable Lugs': { unitPrice: 150 }, 'DC Circuit Breaker': { qty: 4, unitPrice: 750 } };
const price = (id, manualOverrides = PRICES) => ok(api('PATCH', `/revisions/${id}`, { user: team.md, body: { manualOverrides } }));
const sign = (user, id, stage) => api('PATCH', `/approvals/${id}/${stage}`, { user, body: { status: 'Approved', note: '' } });
async function release(id) {
  await ok(sign(team.tech, id, 'STAGE1'));
  await ok(sign(team.bdm, id, 'STAGE2'));
  await ok(sign(team.cd, id, 'STAGE2'));
  const s = await stored(id);
  if (s.releaseStatus !== 'APPROVED FOR ISSUE') await ok(sign(team.md, id, 'MD'));
  assert.equal((await stored(id)).releaseStatus, 'APPROVED FOR ISSUE');
}

before(async () => {
  if (!DB_URI) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  CommercialRevision = require('../../models/commercial/commercialRevisionModel');
  require('../../models/inventory/productModel');
  require('../../models/categoryModel');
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
  team = { md: await makeUser('Md', 'md'), cd: await makeUser('Cd', 'commercial_director'), bdm: await makeUser('Bdm', 'bdm'), tech: await makeUser('Tech', 'technical') };
});

after(async () => {
  if (!DB_URI) return;
  await new Promise(r => server.close(r));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

maybeTest('F-03: approval is refused and names every line without a price', async () => {
  const { id } = await deal();
  const r = await sign(team.tech, id, 'STAGE1');
  assert.equal(r.status, 400, r.text);
  assert.match(r.body.message, /"AC Cable Lugs" has no price/);
  assert.match(r.body.message, /"DC Circuit Breaker" has no price/);
  await price(id);
  await release(id);
});

maybeTest('F-03 / T-26: a released revision with an old blank line stays released until it changes', async () => {
  const { id } = await deal();
  await price(id);
  await release(id);
  const signed = await stored(id);
  // A release made before this rule: the line is blank, and the sign-offs stand on it.
  await price(id, { 'AC Cable Lugs': null });
  const { stage1, stage2, md, finalApproval, releaseStatus } = signed;
  await CommercialRevision.updateOne({ _id: id }, { $set: { stage1, stage2, md, finalApproval, releaseStatus } });
  const before = await stored(id);
  assert.equal(before.boqLines.find(l => l.component === 'AC Cable Lugs').unitPrice, null);
  await ok(api('PATCH', `/revisions/${id}`, { user: team.md, body: {} }));
  const same = await stored(id);
  assert.equal(same.releaseStatus, 'APPROVED FOR ISSUE');
  assert.equal(same.stage1.status, before.stage1.status);

  await ok(api('PATCH', `/revisions/${id}`, { user: team.md, body: { engineeringInput: { ...INPUT, acLengthM: 35 } } }));
  const changed = await stored(id);
  assert.equal(changed.releaseStatus, 'NOT RELEASED');
  assert.equal(changed.stage1.status, 'Pending');
  const r = await sign(team.tech, id, 'STAGE1');
  assert.equal(r.status, 400, r.text);
  assert.match(r.body.message, /"AC Cable Lugs" has no price/);
});
