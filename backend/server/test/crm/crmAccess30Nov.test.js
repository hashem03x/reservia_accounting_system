const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');

// 30 Nov 2026 developer requirements - CRM (Part A1, B2, E): mandatory "Handled by", "Request Proposal",
// stage hand-offs (Sales on leads they handle; Technical on an assigned technical task), Sales edits
// only assigned leads, Technical sees only assigned leads, Performance / Integrations / Dashboard
// access, Won above EGP 1.5M needs the MD. Needs a LOCAL replica-set Mongo (TEST_DB_URI).

const { evaluateStageTransition, STAGE_LABELS } = require('../../utils/crm/stageRules');

const DB_URI = process.env.TEST_DB_URI;
const RUN = !!DB_URI;
const maybeTest = RUN ? test : test.skip;

// ------------------------------------------------------------------ pure rules

test('A1: no "Handled by" -> blocked with the exact message (403), for every role', () => {
  for (const role of ['md', 'bdm', 'sales', 'marketing']) {
    const v = evaluateStageTransition({ from: 'new', to: 'contacted', role, actorId: 'u1', ownerId: null, technicalAssigneeId: null });
    const h = v.find(x => x.code === 'HANDLED_BY_REQUIRED');
    assert.ok(h, role);
    assert.equal(h.message, 'Assign Handled by before moving this lead.');
    assert.equal(h.status, 403);
    assert.equal(h.overridable, false);
  }
  // older pure callers (no ownerId key) are unaffected
  assert.deepEqual(evaluateStageTransition({ from: 'new', to: 'contacted', role: 'sales' }), []);
});

test('A1: "Proposal Sent" is shown as "Request Proposal" (key unchanged)', () => {
  assert.equal(STAGE_LABELS.proposal_sent, 'Request Proposal');
});

test('B2: Sales moves only leads they handle and never into Site Visit / Request Proposal; Technical only on its assigned task', () => {
  const base = { role: 'sales', ownerId: 'sales1', technicalAssigneeId: 'tech1' };
  assert.deepEqual(evaluateStageTransition({ ...base, from: 'new', to: 'contacted', actorId: 'sales1' }), []);
  assert.ok(evaluateStageTransition({ ...base, from: 'new', to: 'contacted', actorId: 'sales2' }).some(v => v.code === 'SALES_NOT_ASSIGNED'));
  assert.ok(evaluateStageTransition({ ...base, from: 'qualified', to: 'site_survey', actorId: 'sales1', followUpAt: '2030-01-01' }).some(v => v.code === 'SALES_STAGE_RESTRICTED'));
  const tech = { ...base, role: 'technical', followUpAt: '2030-01-01' };
  assert.deepEqual(evaluateStageTransition({ ...tech, from: 'qualified', to: 'site_survey', actorId: 'tech1' }), []);
  assert.ok(evaluateStageTransition({ ...tech, from: 'qualified', to: 'site_survey', actorId: 'tech2' }).some(v => v.code === 'TECHNICAL_NOT_ASSIGNED'));
  assert.ok(evaluateStageTransition({ ...tech, from: 'proposal_sent', to: 'negotiation', actorId: 'tech1' }).some(v => v.code === 'TECHNICAL_RESTRICTED'), 'hands back after Request Proposal');
  // Marketing has the BDM's rights, Won included
  assert.ok(!evaluateStageTransition({ ...base, role: 'marketing', from: 'negotiation', to: 'won', actorId: 'm1', valueEgp: 1000 }).some(v => v.code === 'WON_ROLE_RESTRICTED'));
  // Won above EGP 1.5M net waits for the MD
  assert.ok(evaluateStageTransition({ ...base, from: 'negotiation', to: 'won', actorId: 'sales1', valueEgp: 1600000, mdApproved: false }).some(v => v.code === 'MD_APPROVAL_REQUIRED'));
  assert.ok(!evaluateStageTransition({ ...base, role: 'md', from: 'negotiation', to: 'won', actorId: 'md1', valueEgp: 1600000, mdApproved: true }).some(v => v.code === 'MD_APPROVAL_REQUIRED'));
});

// ------------------------------------------------------------------ routes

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

let User, Lead, StageHistory, AuditLog, leadService;
let server, baseUrl;

before(async () => {
  if (!RUN) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  Lead = require('../../models/crm/leadModel');
  require('../../models/crm/activityModel');
  StageHistory = require('../../models/crm/stageHistoryModel');
  require('../../models/crm/intakeEventModel');
  require('../../models/crm/integrationKeyModel');
  require('../../models/crm/waRefCodeModel');
  AuditLog = require('../../models/system/auditLogModel');
  await Lead.init();
  leadService = require('../../services/crm/leadService');
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/v1/crm/leads', require('../../routes/crm/leadRoute'));
  app.use('/api/v1/crm/integrations', require('../../routes/crm/integrationRoute'));
  app.use('/api/v1/crm/reports', require('../../routes/crm/reportRoute'));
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
});

let seq = 0;
async function makeUser(name, crmRole) {
  seq += 1;
  return User.create({ name, email: `${name.toLowerCase().replace(/\s+/g, '.')}.${seq}@reservia.test`, password: 'x', role: 'operator', type: 'online', systemMemberships: [{ system: 'CRM', role: crmRole, isActive: true }] });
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
    md: await makeUser('Ahmed MD', 'md'),
    bdm: await makeUser('Hany BDM', 'bdm'),
    mkt: await makeUser('Menna Marketing', 'marketing'),
    sales: await makeUser('Omar Sales', 'sales'),
    sales2: await makeUser('Yasser Sales', 'sales'),
    tech: await makeUser('Tarek Tech', 'technical'),
    tech2: await makeUser('Abdullah Tech', 'technical'),
  };
}
async function lead(owner, extra = {}) {
  seq += 1;
  const { lead: l } = await leadService.intakeLead({ governorate: 'Cairo', systemSizeKwp: 10, phone: `0101111${String(seq).padStart(4, '0')}`, channel: 'phone', source: 'Referral', name: `Lead ${seq}` }, { userId: owner ? owner._id : null });
  await Lead.updateOne({ _id: l._id }, { $set: { owner: owner ? owner._id : null, ...extra } });
  return Lead.findById(l._id).lean();
}
const move = (user, id, body) => api('PATCH', `/api/v1/crm/leads/${id}/stage`, { user, body });
const FOLLOW = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);

maybeTest('E: moving a lead with no "Handled by" from New to Contacted is refused (403) with the message; existing unassigned leads appear in the BDM list and stay where they are', async () => {
  const t = await team();
  const l = await lead(null);
  const r = await move(t.bdm, l._id, { to: 'contacted' });
  assert.equal(r.status, 403, r.text);
  assert.equal(r.body.message, 'Assign Handled by before moving this lead.');
  assert.equal((await Lead.findById(l._id).lean()).stage, 'new');
  const list = await api('GET', '/api/v1/crm/leads?unassigned=1', { user: t.bdm });
  assert.equal(list.status, 200, list.text);
  assert.ok(list.body.data.some(x => String(x._id) === String(l._id)));
  assert.equal((await api('GET', '/api/v1/crm/leads?unassigned=1', { user: t.sales })).status, 403, 'Sales does not assign');
  // "Handled by" can't be cleared
  const owned = await lead(t.sales);
  assert.equal((await api('PATCH', `/api/v1/crm/leads/${owned._id}/owner`, { user: t.bdm, body: { owner: null } })).status, 400);
  // assigning it is audited
  const a = await api('PATCH', `/api/v1/crm/leads/${l._id}/owner`, { user: t.mkt, body: { owner: String(t.sales._id) } });
  assert.equal(a.status, 200, a.text);
  const audit = await AuditLog.findOne({ entity: 'CrmLead', entityId: String(l._id), action: 'lead.handledBy.change' }).lean();
  assert.equal(audit.after.owner, String(t.sales._id));
  assert.equal(audit.userLogin, t.mkt.email);
});

maybeTest('E: "Request Proposal" everywhere; an old lead in that stage keeps its history (same key)', async () => {
  const t = await team();
  const l = await lead(t.sales, { stage: 'proposal_sent', governorate: 'Cairo', followUpAt: FOLLOW });
  await StageHistory.create({ lead: l._id, from: 'site_survey', to: 'proposal_sent', changedBy: t.md._id });
  const got = await api('GET', `/api/v1/crm/leads/${l._id}`, { user: t.md });
  assert.equal(got.body.data.lead.stage, 'proposal_sent');
  assert.ok(got.body.data.stageHistory.some(h => h.to === 'proposal_sent' && h.from === 'site_survey'), 'its history is kept');
  assert.equal(STAGE_LABELS[got.body.data.lead.stage], 'Request Proposal');
});

maybeTest('E: a Sales Engineer edits only leads they handle', async () => {
  const t = await team();
  const mine = await lead(t.sales);
  const theirs = await lead(t.sales2);
  const no = await api('PATCH', `/api/v1/crm/leads/${theirs._id}`, { user: t.sales, body: { governorate: 'Giza' } });
  assert.equal(no.status, 403, no.text);
  const yes = await api('PATCH', `/api/v1/crm/leads/${mine._id}`, { user: t.sales, body: { governorate: 'Giza' } });
  assert.equal(yes.status, 200, yes.text);
  assert.equal((await move(t.sales, theirs._id, { to: 'contacted' })).status, 403);
  assert.equal((await move(t.sales, mine._id, { to: 'contacted' })).status, 200);
  // Sales still VIEWS every lead
  assert.equal((await api('GET', `/api/v1/crm/leads/${theirs._id}`, { user: t.sales })).status, 200);
});

maybeTest('E: Sales moving an assigned lead into Site Visit / Request Proposal is refused; the Technical Engineer on an assigned task saves it', async () => {
  const t = await team();
  const l = await lead(t.sales, { stage: 'qualified', governorate: 'Cairo', followUpAt: FOLLOW });
  assert.equal((await move(t.sales, l._id, { to: 'site_survey', followUpAt: FOLLOW })).status, 403);
  // no technical task yet: refused for the Technical Engineer too
  assert.equal((await move(t.tech, l._id, { to: 'site_survey', followUpAt: FOLLOW })).status, 403);
  const assign = await api('PATCH', `/api/v1/crm/leads/${l._id}/technical-assignee`, { user: t.bdm, body: { technicalAssignee: String(t.tech._id) } });
  assert.equal(assign.status, 200, assign.text);
  assert.equal((await move(t.tech2, l._id, { to: 'site_survey', followUpAt: FOLLOW })).status, 403, 'another Technical Engineer');
  const ok = await move(t.tech, l._id, { to: 'site_survey', followUpAt: FOLLOW });
  assert.equal(ok.status, 200, ok.text);
  const ok2 = await move(t.tech, l._id, { to: 'proposal_sent', followUpAt: FOLLOW });
  assert.ok([200, 400].includes(ok2.status), ok2.text); // the Deal Engine handoff may refuse without a full setup; the permission passed
  assert.ok(ok2.status === 200 || !/Technical|handle|Assign Handled by/.test(ok2.body.message), ok2.text);
  // Sales cannot assign technical tasks
  assert.equal((await api('PATCH', `/api/v1/crm/leads/${l._id}/technical-assignee`, { user: t.sales, body: { technicalAssignee: String(t.tech._id) } })).status, 403);
  // the stage change is audited
  assert.ok(await AuditLog.findOne({ entity: 'CrmLead', entityId: String(l._id), action: 'lead.stage.change', 'after.stage': 'site_survey' }).lean());
});

maybeTest('E: the Technical Engineer sees only leads with a task assigned to them', async () => {
  const t = await team();
  const assigned = await lead(t.sales, { technicalAssignee: null });
  const other = await lead(t.sales);
  await api('PATCH', `/api/v1/crm/leads/${assigned._id}/technical-assignee`, { user: t.md, body: { technicalAssignee: String(t.tech._id) } });
  assert.equal((await api('GET', `/api/v1/crm/leads/${other._id}`, { user: t.tech })).status, 403);
  assert.equal((await api('GET', `/api/v1/crm/leads/${assigned._id}`, { user: t.tech })).status, 200);
  const list = await api('GET', '/api/v1/crm/leads', { user: t.tech });
  assert.equal(list.status, 200, list.text);
  assert.deepEqual(list.body.data.map(x => String(x._id)), [String(assigned._id)]);
  const board = await api('GET', '/api/v1/crm/leads/pipeline', { user: t.tech });
  assert.equal(board.body.data.reduce((s, r) => s + r.count, 0), 1);
  assert.equal((await api('GET', `/api/v1/crm/leads/${other._id}/commercial-sync`, { user: t.tech })).status, 403);
});

maybeTest('E: Sales and Technical can not open Performance or Integrations; BDM and Marketing can not open Integrations; Technical has no Dashboard', async () => {
  const t = await team();
  for (const r of ['sales', 'tech']) {
    assert.equal((await api('GET', '/api/v1/crm/reports/performance?month=2026-11', { user: t[r] })).status, 403, `${r} performance`);
    assert.equal((await api('GET', '/api/v1/crm/integrations/status', { user: t[r] })).status, 403, `${r} integrations`);
  }
  for (const r of ['bdm', 'mkt']) {
    assert.equal((await api('GET', '/api/v1/crm/integrations/status', { user: t[r] })).status, 403, `${r} integrations`);
    assert.equal((await api('GET', '/api/v1/crm/reports/performance?month=2026-11', { user: t[r] })).status, 200, `${r} performance`);
  }
  assert.equal((await api('GET', '/api/v1/crm/integrations/status', { user: t.md })).status, 200);
  assert.equal((await api('GET', '/api/v1/crm/reports/dashboard?month=2026-11', { user: t.tech })).status, 403);
  assert.equal((await api('GET', '/api/v1/crm/reports/dashboard?month=2026-11', { user: t.sales })).status, 200);
});

maybeTest('E: a Sales Engineer setting Won above EGP 1.5M net waits for MD sign-off', async () => {
  const t = await team();
  const l = await lead(t.sales, { stage: 'negotiation', governorate: 'Cairo', followUpAt: FOLLOW });
  const r = await move(t.sales, l._id, { to: 'won', valueEgp: 1600000 });
  assert.equal(r.status, 400, r.text);
  assert.match(r.body.message, /EGP 1,500,000 need MD approval/);
  assert.equal((await Lead.findById(l._id).lean()).stage, 'negotiation');
});

// 1 Dec 2026 (Deal Engine & CRM requirements, item 3): a Sales user ('sales') moves the leads they
// handle - direct API requests included; another Sales user's lead is refused; a stage change never
// changes the owner; the change is recorded (user who applied it, from, to, time).
maybeTest('1 Dec: Sales moves its own lead through valid stages; another Sales user cannot (direct API); no ownership change; audit recorded', async () => {
  const t = await team();
  const mine = await lead(t.sales);
  const r1 = await move(t.sales, mine._id, { to: 'contacted' });
  assert.equal(r1.status, 200, r1.text);
  const r2 = await move(t.sales, mine._id, { to: 'qualified', followUpAt: FOLLOW });
  assert.equal(r2.status, 200, r2.text);
  let now = await Lead.findById(mine._id).lean();
  assert.equal(now.stage, 'qualified');
  assert.equal(String(now.owner?._id || now.owner), String(t.sales._id));

  // the other Sales user: refused, nothing changes, no history row
  const before = await StageHistory.countDocuments({ lead: mine._id });
  const other = await move(t.sales2, mine._id, { to: 'contacted' });
  assert.equal(other.status, 403, other.text);
  assert.match(other.body.message, /only move leads you handle/);
  // ... and "Handled by" in the request does not let them in, nor change the owner
  const sneaky = await move(t.sales2, mine._id, { to: 'contacted', handledBy: String(t.sales2._id) });
  assert.equal(sneaky.status, 403);
  now = await Lead.findById(mine._id).lean();
  assert.equal(now.stage, 'qualified');
  assert.equal(String(now.owner?._id || now.owner), String(t.sales._id));
  assert.equal(await StageHistory.countDocuments({ lead: mine._id }), before);

  // the owner naming someone else as "Handled by" on the stage form does not change the owner either;
  // the history keeps who applied it
  const back = await move(t.sales, mine._id, { to: 'contacted', handledBy: String(t.sales2._id) });
  assert.equal(back.status, 200, back.text);
  now = await Lead.findById(mine._id).lean();
  assert.equal(String(now.owner?._id || now.owner), String(t.sales._id), 'owner unchanged');
  const rows = await StageHistory.find({ lead: mine._id }).sort({ createdAt: 1 }).lean();
  const last = rows[rows.length - 1];
  assert.equal(last.from, 'qualified');
  assert.equal(last.to, 'contacted');
  assert.equal(String(last.appliedBy), String(t.sales._id), 'the user who applied the change');
  assert.ok(last.createdAt);

  // existing validations still apply to the owner (no skipping, Site Visit stays the Technical task)
  assert.equal((await move(t.sales, mine._id, { to: 'site_survey', followUpAt: FOLLOW })).status, 403);
  // a Sales user cannot reassign through the owner endpoint
  assert.equal((await api('PATCH', `/api/v1/crm/leads/${mine._id}/owner`, { user: t.sales2, body: { owner: String(t.sales2._id) } })).status, 403);
  // sales_viewer is unchanged: still view-only
  const viewer = await makeUser('Sara Viewer', 'sales_viewer');
  const theirs = await lead(viewer);
  const v = await move(viewer, theirs._id, { to: 'contacted' });
  assert.ok([400, 403].includes(v.status), v.text);
  assert.equal((await Lead.findById(theirs._id).lean()).stage, 'new');
});
