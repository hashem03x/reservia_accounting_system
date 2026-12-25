const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');
const priceAllLines = require('./priceAllLines');

// Approval workflow 3 (30 Nov 2026 developer requirements, Part C; Part E acceptance tests):
//   Stage 1 = Sales Engineer (own deal) OR Technical Engineer, one signature
//   Stage 2 = BDM AND S&C Director (two signatures)
//   MD sign-off only when required (net above EGP 1.5M, discount below cost, GP below floor)
//   one person can't sign two stages; any change resets all sign-offs; every decision is audited.
// Needs a LOCAL replica-set Mongo (TEST_DB_URI - never the cluster in backend/.env).

const DB_URI = process.env.TEST_DB_URI;
const RUN = !!DB_URI;
const maybeTest = RUN ? test : test.skip;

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

let User, CommercialRevision, AuditLog;
let server, baseUrl;
const REGION = 'Cairo - 10th of Ramadan';
const INPUT = { kWp: 30, pvModuleModel: 'JKM475M-7RL3', structureType: 'Hangar Roof', acLengthM: 20, annualConsumptionKwh: 60000 };

before(async () => {
  if (!RUN) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  CommercialRevision = require('../../models/commercial/commercialRevisionModel');
  AuditLog = require('../../models/system/auditLogModel');
  require('../../models/commercial/materialItemModel');
  require('../../models/inventory/productModel');
  require('../../models/categoryModel');
  await User.init();
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/v1/commercial/projects', require('../../routes/commercial/projectRoute'));
  app.use('/api/v1/commercial/revisions', require('../../routes/commercial/revisionRoute'));
  app.use('/api/v1/commercial/approvals', require('../../routes/commercial/approvalRoute'));
  app.use('/api/v1/audit-log', require('../../routes/portal/auditLogRoute'));
  app.use(require('../../middleware/errorMiddleware'));
  server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (!RUN) return;
  await new Promise(r => server.close(r));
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

let seq = 0;
const m = (system, role) => ({ system, role, isActive: true });
async function makeUser(name, roles) {
  seq += 1;
  return User.create({ name, email: `${name.toLowerCase().replace(/\s+/g, '.')}.${seq}@reservia.test`, password: 'x', role: 'operator', type: 'online', systemMemberships: roles.map(r => m('COMMERCIAL', r)) });
}
async function api(method, url, { user, body } = {}) {
  const res = await fetch(`${baseUrl}${url}`, { method, headers: { ...(user ? { 'x-test-user': String(user._id) } : {}), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, body: json, text };
}
async function team() {
  return {
    md: await makeUser('Ahmed MD', ['md']),
    cd: await makeUser('Sara Director', ['commercial_director']),
    bdm: await makeUser('Hany BDM', ['bdm']),
    sales: await makeUser('Omar Sales', ['sales']),
    tech: await makeUser('Tarek Tech', ['technical']),
    mkt: await makeUser('Menna Marketing', ['marketing']),
  };
}
async function deal(t, owner) {
  const customer = await User.create({ name: `Customer ${++seq}`, phone: `0100000${String(seq).padStart(4, '0')}`, role: 'user', type: 'offline', isOffline: true });
  const p = await api('POST', '/api/v1/commercial/projects', { user: t.md, body: { crmLead: { estimatedKwp: 80, channel: 'phone', source: 'Referral' }, name: 'Workflow 3 deal', customer: customer._id, country: 'Egypt', region: REGION, category: 'On-Grid C&I', scope: 'Supply & Installation', ...(owner ? { owner: owner._id } : {}) } });
  assert.equal(p.status, 201, p.text);
  const r = await api('POST', `/api/v1/commercial/revisions/project/${p.body.data.project._id}`, { user: t.md, body: { engineeringInput: INPUT } });
  assert.equal(r.status, 201, r.text);
  await priceAllLines(api, t.md, r.body.data._id);
  if (owner) await mongoose.model('CommercialProject').updateOne({ _id: p.body.data.project._id }, { $set: { owner: owner._id } });
  // keep the deal below every MD reason (GP floor too) unless a test sets one
  await CommercialRevision.updateOne({ _id: r.body.data._id }, { $set: { 'pricing.grossProfitPct': 0.3 } });
  return { project: p.body.data.project, revisionId: r.body.data._id };
}
const sign = (user, id, stage, status = 'Approved', note = '') => api('PATCH', `/api/v1/commercial/approvals/${id}/${stage}`, { user, body: { status, note } });
const stored = id => CommercialRevision.findById(id).lean();

maybeTest('a new calculation is on workflow 3', async () => {
  const t = await team();
  const { revisionId } = await deal(t);
  assert.equal((await stored(revisionId)).approvalWorkflow, 3);
});

maybeTest('Stage 1: a Sales Engineer alone (own deal) completes it; a Technical Engineer alone on another revision completes it', async () => {
  const t = await team();
  const a = await deal(t, t.sales);
  const s = await sign(t.sales, a.revisionId, 'STAGE1');
  assert.equal(s.status, 200, s.text);
  assert.equal((await stored(a.revisionId)).stage1.status, 'Approved');
  const b = await deal(t);
  const tt = await sign(t.tech, b.revisionId, 'STAGE1');
  assert.equal(tt.status, 200, tt.text);
  assert.equal((await stored(b.revisionId)).stage1.status, 'Approved');
});

maybeTest('Stage 1: a Sales Engineer cannot sign a deal they do not own; BDM, S&C Director, MD and Marketing cannot sign Stage 1', async () => {
  const t = await team();
  const { revisionId } = await deal(t);
  assert.equal((await sign(t.sales, revisionId, 'STAGE1')).status, 403);
  for (const r of ['bdm', 'cd', 'md', 'mkt']) assert.equal((await sign(t[r], revisionId, 'STAGE1')).status, 403, r);
});

maybeTest('Stage 2: Sales or Technical Engineer refused; BDM AND S&C Director both needed - one signature leaves it pending', async () => {
  const t = await team();
  const { revisionId } = await deal(t);
  assert.equal((await sign(t.tech, revisionId, 'STAGE1')).status, 200);
  assert.equal((await sign(t.sales, revisionId, 'STAGE2')).status, 403);
  assert.equal((await sign(t.tech, revisionId, 'STAGE2')).status, 403);
  assert.equal((await sign(t.md, revisionId, 'STAGE2')).status, 403, 'the MD does not sign Stage 2');
  const b = await sign(t.bdm, revisionId, 'STAGE2');
  assert.equal(b.status, 200, b.text);
  let rev = await stored(revisionId);
  assert.equal(rev.stage2.status, 'Pending');
  assert.deepEqual(rev.stage2.signatures.map(s => s.role), ['bdm']);
  assert.equal(rev.releaseStatus, 'NOT RELEASED');
  // the BDM can't sign twice
  assert.equal((await sign(t.bdm, revisionId, 'STAGE2')).status, 409);
  const wf = await api('GET', `/api/v1/commercial/approvals/${revisionId}/workflow`, { user: t.cd });
  const st2 = wf.body.data.stages.find(s => s.key === 'STAGE2');
  assert.deepEqual(st2.missingSigners, ['S&C Director'].map(x => st2.missingSigners.find(y => /Director/.test(y)) || x));
  assert.equal(st2.canAct, true);
  const c = await sign(t.cd, revisionId, 'STAGE2');
  assert.equal(c.status, 200, c.text);
  rev = await stored(revisionId);
  assert.equal(rev.stage2.status, 'Approved');
  assert.equal(rev.stage2.signatures.length, 2);
  // below every MD reason: fully approved after Stage 2, no MD stage
  assert.equal(rev.releaseStatus, 'APPROVED FOR ISSUE');
  assert.ok(rev.finalApproval.approvedAt);
  assert.equal((await sign(t.md, revisionId, 'STAGE3')).status, 400, 'MD sign-off not required');
});

maybeTest('the same person cannot sign two stages of one revision (even holding both roles)', async () => {
  const t = await team();
  const dual = await makeUser('Dual Role', ['technical', 'bdm']);
  const { revisionId } = await deal(t);
  assert.equal((await sign(dual, revisionId, 'STAGE1')).status, 200);
  const r = await sign(dual, revisionId, 'STAGE2');
  assert.equal(r.status, 403);
  assert.match(r.body.message, /different person/);
});

maybeTest('MD sign-off: required above EGP 1.5M net; only the MD signs it; release waits for it', async () => {
  const t = await team();
  const { revisionId } = await deal(t);
  await CommercialRevision.updateOne({ _id: revisionId }, { $set: { 'pricing.netExclVat': 2000000 } });
  assert.equal((await sign(t.tech, revisionId, 'STAGE1')).status, 200);
  assert.equal((await sign(t.bdm, revisionId, 'STAGE2')).status, 200);
  assert.equal((await sign(t.cd, revisionId, 'STAGE2')).status, 200);
  let rev = await stored(revisionId);
  assert.equal(rev.stage2.status, 'Approved');
  assert.equal(rev.releaseStatus, 'NOT RELEASED');
  const wf = await api('GET', `/api/v1/commercial/approvals/${revisionId}/workflow`, { user: t.md });
  const md = wf.body.data.stages.find(s => s.key === 'MD');
  assert.ok(md, 'the MD stage is shown');
  assert.match(md.reasons.join(), /Net price above/);
  assert.equal((await sign(t.cd, revisionId, 'STAGE3')).status, 403, 'S&C Director is not the MD');
  assert.equal((await sign(t.md, revisionId, 'STAGE3')).status, 200);
  rev = await stored(revisionId);
  assert.equal(rev.releaseStatus, 'APPROVED FOR ISSUE');
});

maybeTest('gross profit below the floor needs the MD (decision D-7)', async () => {
  const t = await team();
  const { revisionId } = await deal(t);
  await CommercialRevision.updateOne({ _id: revisionId }, { $set: { 'pricing.grossProfitPct': 0.05 } });
  await sign(t.tech, revisionId, 'STAGE1');
  await sign(t.bdm, revisionId, 'STAGE2');
  await sign(t.cd, revisionId, 'STAGE2');
  assert.equal((await stored(revisionId)).releaseStatus, 'NOT RELEASED');
  assert.equal((await sign(t.md, revisionId, 'STAGE3')).status, 200);
  assert.equal((await stored(revisionId)).releaseStatus, 'APPROVED FOR ISSUE');
});

maybeTest('a returned Stage 2 needs a reason; any change to a signed revision resets all sign-offs', async () => {
  const t = await team();
  const { revisionId } = await deal(t);
  await sign(t.tech, revisionId, 'STAGE1');
  await sign(t.bdm, revisionId, 'STAGE2');
  assert.equal((await sign(t.cd, revisionId, 'STAGE2', 'Rejected', '')).status, 400);
  const back = await sign(t.cd, revisionId, 'STAGE2', 'Rejected', 'Discount too high');
  assert.equal(back.status, 200, back.text);
  assert.equal((await stored(revisionId)).stage2.status, 'Rejected');
  // a price-only change (a manual unit price override) resets Stage 1 as well
  const r = await api('PATCH', `/api/v1/commercial/revisions/${revisionId}`, { user: t.md, body: { engineeringInput: INPUT, manualOverrides: { 'MC4 Connectors': { unitPrice: 55 } } } });
  assert.equal(r.status, 200, r.text);
  const rev = await stored(revisionId);
  assert.equal(rev.stage1.status, 'Pending');
  assert.equal(rev.stage1.requiresReapproval, true);
  assert.equal(rev.stage2.status, 'Pending');
  assert.deepEqual(rev.stage2.signatures, []);
});

maybeTest('a revision signed under workflow 2 moves to workflow 3 (sign-offs reset) on its next recalculation', async () => {
  const t = await team();
  const { revisionId } = await deal(t);
  await CommercialRevision.updateOne({ _id: revisionId }, { $set: { approvalWorkflow: 2, 'stage1.status': 'Approved', 'stage1.approver': t.tech._id } });
  const r = await api('PATCH', `/api/v1/commercial/revisions/${revisionId}`, { user: t.md, body: { engineeringInput: INPUT } });
  assert.equal(r.status, 200, r.text);
  const rev = await stored(revisionId);
  assert.equal(rev.approvalWorkflow, 3);
  assert.equal(rev.stage1.status, 'Pending');
});

maybeTest('every decision is in the audit log (user, login, time, old and new value); only the MD reads it', async () => {
  const t = await team();
  const { revisionId } = await deal(t);
  await sign(t.tech, revisionId, 'STAGE1');
  await sign(t.bdm, revisionId, 'STAGE2');
  const rows = await AuditLog.find({ entity: 'CommercialRevision', entityId: String(revisionId) }).sort({ at: 1 }).lean();
  assert.deepEqual(rows.map(r => r.action), ['approval.stage1.approved', 'approval.stage2.approved']);
  const r = rows[1];
  assert.equal(String(r.user), String(t.bdm._id));
  assert.equal(r.userLogin, t.bdm.email);
  assert.ok(r.at instanceof Date);
  assert.equal(r.before.status, 'Pending');
  assert.equal(r.after.status, 'Pending');
  assert.deepEqual(r.after.signatures.map(s => s.role), ['bdm']);
  const asMd = await api('GET', `/api/v1/audit-log?entity=CommercialRevision&entityId=${revisionId}`, { user: t.md });
  assert.equal(asMd.status, 200, asMd.text);
  assert.equal(asMd.body.data.total, 2);
  for (const who of ['bdm', 'sales', 'tech', 'cd']) assert.equal((await api('GET', '/api/v1/audit-log', { user: t[who] })).status, 403, who);
  // append-only
  await assert.rejects(() => AuditLog.updateOne({ _id: r._id }, { $set: { action: 'x' } }), /append-only/);
});
