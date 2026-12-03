const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');
const mongoose = require('mongoose');

// Deal Engine - MD archive / restore / delete (2 Dec 2026, services/commercial/projectLifecycleService.js)
// over the REAL HTTP routes on a REAL MongoDB: MD-only (a platform admin without the Deal Engine md
// membership is refused), archive freezes the project and marks the CRM lead, restore brings back the
// same project / Deal Number / CRM link, delete is allowed only without ERP or financial dependencies
// (otherwise refused with the reasons and "archive instead"), ERP and CRM records are never deleted,
// and every action is audited. Local database only.

const DB_URI = process.env.TEST_DB_URI || 'mongodb://127.0.0.1:27017/reversia_test_commercial_project_lifecycle?replicaSet=testset';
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

let User, CommercialProject, Lead, Activity, LifecycleLog, attachmentService, handoff;
let server, baseUrl;
let seq = 0;
const db = () => mongoose.connection.db;

before(async () => {
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  CommercialProject = require('../../models/commercial/commercialProjectModel');
  require('../../models/commercial/commercialRevisionModel');
  Lead = require('../../models/crm/leadModel');
  Activity = require('../../models/crm/activityModel');
  LifecycleLog = require('../../models/commercial/commercialProjectLifecycleLogModel');
  attachmentService = require('../../services/files/attachmentService');
  handoff = require('../../services/crm/commercialHandoffService');
  await Promise.all([User.init(), CommercialProject.init(), Lead.init(), LifecycleLog.init(), require('../../models/system/attachmentModel').init()]);
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/v1/commercial/projects', require('../../routes/commercial/projectRoute'));
  app.use('/api/v1/commercial/revisions', require('../../routes/commercial/revisionRoute'));
  app.use('/api/v1/commercial/approvals', require('../../routes/commercial/approvalRoute'));
  app.use('/api/v1/commercial/proposals', require('../../routes/commercial/proposalRoute'));
  app.use('/api/v1/commercial/dashboard', require('../../routes/commercial/dashboardRoute'));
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
  const names = (await db().listCollections().toArray()).map(c => c.name);
  await Promise.all(names.map(n => db().collection(n).deleteMany({})));
});

async function api(method, url, { user, body } = {}) {
  const res = await fetch(`${baseUrl}/api/v1/commercial${url}`, { method, headers: { ...(user ? { 'x-test-user': String(user._id) } : {}), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
}
function mkUser(name, { commercial = null, admin = false } = {}) {
  seq++;
  return User.create({
    name, email: `${name.toLowerCase().replace(/\s+/g, '.')}.${seq}@reservia.test`, password: 'x', type: 'online', role: admin ? 'admin' : 'operator',
    ...(admin ? { isPlatformAdmin: true, globalSuperAdmin: true } : {}),
    systemMemberships: commercial ? [{ system: 'COMMERCIAL', role: commercial, isActive: true }] : admin ? [{ system: 'ERP', role: 'admin', isActive: true }] : [],
  });
}
const hash = docs => crypto.createHash('sha256').update(JSON.stringify(docs)).digest('hex');

/** A deal with its CRM lead, a revision, an approval, a proposal and a stored document. */
async function seedDeal({ n = 1, outcome = 'Open', erp = false, requisition = false } = {}) {
  seq++;
  const customer = await User.create({ name: `Customer ${n}`, email: `cust${n}.${seq}@reservia.test`, password: 'x', type: 'online' });
  const leadId = new mongoose.Types.ObjectId();
  const projectId = new mongoose.Types.ObjectId();
  const dealNumber = `DEAL-2026-00${n}`;
  await db().collection('crmleads').insertOne({
    _id: leadId, refCode: `RSV-0112-000${n}`, name: `Customer ${n}`, phoneE164: `+20100000000${n}`, channel: 'phone', source: 'Organic', stage: 'proposal_sent',
    owner: null, replyDueAt: new Date(), ampDeviceId: `dev-${n}-xxxxxxxx`, archived: false,
    commercial: { project: projectId, projectCode: `ONG-00000${n}`, dealNumber, proposalNumber: `${dealNumber}-P01`, proposedErpProjectNumber: `${dealNumber}-PRJ`, erpProjectNumber: null, syncStatus: 'synced', lastEvent: 'proposal', lastSyncAt: new Date(), lastError: null, attempts: 1 },
    createdAt: new Date(), updatedAt: new Date(),
  });
  let erpProject = null;
  if (erp) {
    erpProject = new mongoose.Types.ObjectId();
    await db().collection('projects').insertOne({ _id: erpProject, projectNumber: `PRJ-2026-00${n}`, name: `ERP ${n}`, dealNumber });
    await db().collection('journalentries').insertOne({ entryNumber: 100000 + n, status: 'posted', project: erpProject, lines: [{ account: new mongoose.Types.ObjectId(), debit: 100, credit: 0, project: erpProject }, { account: new mongoose.Types.ObjectId(), debit: 0, credit: 100, project: erpProject }] });
    await db().collection('purchaseorders').insertOne({ number: `PO-${n}`, project: erpProject });
  }
  const revisionId = new mongoose.Types.ObjectId();
  await db().collection('commercialprojects').insertOne({
    _id: projectId, projectCode: `ONG-00000${n}`, dealNumber, proposalNumber: `${dealNumber}-P01`, proposedErpProjectNumber: `${dealNumber}-PRJ`,
    name: `Customer ${n} - RSV-0112-000${n}`, customer: customer._id, country: 'Egypt', region: 'Cairo - 10th of Ramadan', category: 'On-Grid C&I', currency: 'EGP',
    currentRevision: revisionId, outcome, archived: false, crmLead: leadId, crmLeadRef: `RSV-0112-000${n}`,
    erpProject, erpProjectNumber: erp ? `PRJ-2026-00${n}` : null, createdAt: new Date(), updatedAt: new Date(),
  });
  await db().collection('commercialrevisions').insertOne({ _id: revisionId, project: projectId, revisionNumber: 1, status: 'Calculated', boqLines: [{ component: 'PV Modules', qty: 10, unitPrice: 5000, total: 50000 }], pricing: { netExclVat: 70000 } });
  await db().collection('commercialapprovals').insertOne({ revision: revisionId, project: projectId, stage: 'stage1', status: 'APPROVED', at: new Date() });
  await db().collection('commercialproposals').insertOne({ project: projectId, revision: revisionId, proposalNumber: `${dealNumber}-P01`, version: 1, issuedAt: new Date() });
  if (requisition) await db().collection('requisitions').insertOne({ requisitionNumber: `PR-${n}`, dealEngineSource: { commercialProject: projectId, revision: revisionId, boqComponent: 'PV Modules' } });
  await attachmentService.uploadAttachments({ ownerKey: 'commercial-projects', ownerId: projectId, files: [{ originalname: `quote-${n}.pdf`, mimetype: 'application/pdf', buffer: Buffer.concat([Buffer.from('%PDF-1.4\n'), crypto.randomBytes(300)]) }], userId: customer._id });
  return { projectId, leadId, revisionId, dealNumber, erpProject };
}

async function team() {
  return {
    md: await mkUser('Mona MD', { commercial: 'md' }),
    director: await mkUser('Dina Director', { commercial: 'commercial_director' }),
    bdm: await mkUser('Bassem BDM', { commercial: 'bdm' }),
    admin: await mkUser('Pat Platform Admin', { admin: true }),
    adminInDealEngine: await mkUser('Sam Super', { commercial: 'commercial_director' }),
  };
}

test('MD only: other Deal Engine roles and a platform administrator without the md membership are refused', async () => {
  const t = await team();
  const d = await seedDeal();
  const body = { reason: 'test reason', confirm: d.dealNumber };
  for (const who of [t.director, t.bdm, t.adminInDealEngine]) {
    for (const [m, u] of [['PATCH', `/projects/${d.projectId}/archive`], ['PATCH', `/projects/${d.projectId}/restore`], ['GET', `/projects/${d.projectId}/delete-check`], ['DELETE', `/projects/${d.projectId}`]]) {
      // eslint-disable-next-line no-await-in-loop
      const r = await api(m, u, { user: who, body: m === 'GET' ? undefined : body });
      assert.equal(r.status, 403, `${who.name} ${m} ${u}: ${JSON.stringify(r.body)}`);
    }
  }
  assert.equal((await api('PATCH', `/projects/${d.projectId}/archive`, { user: t.admin, body })).status, 403, 'platform admin with no Deal Engine membership');
  assert.equal((await db().collection('commercialprojects').findOne({ _id: d.projectId })).archived, false, 'nothing changed');
});

test('archive (no ERP): reason required; leaves the active list, appears in Archived; frozen; CRM lead marked; audited', async () => {
  const t = await team();
  const d = await seedDeal();
  const other = await seedDeal({ n: 2 });
  assert.equal((await api('PATCH', `/projects/${d.projectId}/archive`, { user: t.md, body: {} })).status, 400, 'a reason is required');
  const r = await api('PATCH', `/projects/${d.projectId}/archive`, { user: t.md, body: { reason: 'Customer postponed indefinitely' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const p = await db().collection('commercialprojects').findOne({ _id: d.projectId });
  assert.equal(p.archived, true);
  assert.equal(String(p.archivedBy), String(t.md._id));
  assert.equal(p.archiveReason, 'Customer postponed indefinitely');
  assert.equal(p.lifecycle.length, 1);
  assert.equal(p.dealNumber, d.dealNumber, 'Deal Number kept');
  // Everything is preserved.
  assert.equal(await db().collection('commercialrevisions').countDocuments({ project: d.projectId }), 1);
  assert.equal(await db().collection('commercialapprovals').countDocuments({ project: d.projectId }), 1);
  assert.equal(await db().collection('commercialproposals').countDocuments({ project: d.projectId }), 1);
  assert.equal(await db().collection('attachments').countDocuments({ owner: d.projectId }), 1);
  // Views.
  const active = (await api('GET', '/projects', { user: t.bdm })).body.data.map(x => x._id);
  const archived = (await api('GET', '/projects?archived=true', { user: t.bdm })).body.data.map(x => x._id);
  assert.deepEqual(active, [String(other.projectId)]);
  assert.deepEqual(archived, [String(d.projectId)]);
  assert.equal((await api('GET', `/projects/${d.projectId}`, { user: t.bdm })).status, 200, 'an archived project can still be inspected');
  // Frozen: revision, approval, proposal, new revision, edit, second archive.
  for (const [m, u, b] of [
    ['PATCH', `/revisions/${d.revisionId}`, {}],
    ['PATCH', `/revisions/${d.revisionId}/line-pricing`, { lines: [] }],
    ['POST', `/revisions/${d.revisionId}/boq-lines/PV%20Modules/create-pr`, {}],
    ['POST', `/revisions/project/${d.projectId}`, {}],
    ['PATCH', `/approvals/${d.revisionId}/stage1`, { status: 'APPROVED' }],
    ['POST', `/proposals/revision/${d.revisionId}`, {}],
  ]) {
    // eslint-disable-next-line no-await-in-loop
    const x = await api(m, u, { user: t.md, body: b });
    assert.equal(x.status, 409, `${m} ${u}: ${JSON.stringify(x.body)}`);
    assert.match(x.body.message, /is archived - it cannot be changed, approved, proposed or converted/);
  }
  assert.equal((await api('PATCH', `/projects/${d.projectId}`, { user: t.md, body: { name: 'x' } })).status, 400, 'edit refused');
  assert.equal((await api('PATCH', `/projects/${d.projectId}/archive`, { user: t.md, body: { reason: 'again' } })).status, 409);
  // CRM: lead kept and linked, marked archived, timeline entry.
  const lead = await db().collection('crmleads').findOne({ _id: d.leadId });
  assert.equal(String(lead.commercial.project), String(d.projectId));
  assert.equal(lead.commercial.dealState, 'archived');
  assert.equal(lead.stage, 'proposal_sent', 'stage untouched');
  assert.ok(await Activity.exists({ lead: d.leadId, body: /archived by Mona MD\. Reason: Customer postponed indefinitely/ }));
  // CRM cannot push the archived deal forward (Won gate) nor change it via a sync, nor create a 2nd deal.
  assert.match(await handoff.wonGateBlockerFor(await Lead.findById(d.leadId)), /is archived - the MD must restore it/);
  const before = hash(await db().collection('commercialprojects').find({}).sort({ _id: 1 }).toArray());
  for (const ev of ['won', 'lost', 'proposal']) {
    // eslint-disable-next-line no-await-in-loop
    const s = await handoff.syncLeadEvent(d.leadId, ev, {});
    assert.equal(s.ok, false, ev);
    assert.equal(s.archived, true, ev);
  }
  assert.equal(hash(await db().collection('commercialprojects').find({}).sort({ _id: 1 }).toArray()), before, 'projects untouched; no new deal created');
  // Audit.
  const log = await LifecycleLog.findOne({ project: d.projectId, action: 'archive' }).lean();
  assert.equal(String(log.actor), String(t.md._id));
  assert.equal(log.dealNumber, d.dealNumber);
  assert.equal(log.reason, 'Customer postponed indefinitely');
  assert.ok(log.at instanceof Date);
});

test('restore: the same project, Deal Number and CRM link come back; no duplicates; workflows open again; audited', async () => {
  const t = await team();
  const d = await seedDeal();
  await api('PATCH', `/projects/${d.projectId}/archive`, { user: t.md, body: { reason: 'pause' } });
  const counts = async () => ({ projects: await db().collection('commercialprojects').countDocuments(), leads: await db().collection('crmleads').countDocuments() });
  const c0 = await counts();
  assert.equal((await api('PATCH', `/projects/${d.projectId}/restore`, { user: t.md, body: {} })).status, 400, 'a reason is required');
  const r = await api('PATCH', `/projects/${d.projectId}/restore`, { user: t.md, body: { reason: 'Customer is back' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(await counts(), c0, 'nothing created');
  const p = await db().collection('commercialprojects').findOne({ _id: d.projectId });
  assert.equal(p.archived, false);
  assert.equal(p.archiveReason, undefined);
  assert.deepEqual(p.lifecycle.map(x => x.action), ['archived', 'restored']);
  assert.equal(p.dealNumber, d.dealNumber);
  assert.equal(String(p.crmLead), String(d.leadId));
  const lead = await db().collection('crmleads').findOne({ _id: d.leadId });
  assert.equal(String(lead.commercial.project), String(d.projectId));
  assert.equal(lead.commercial.dealNumber, d.dealNumber);
  assert.equal(lead.commercial.dealState, undefined, 'active again');
  assert.equal((await api('GET', '/projects', { user: t.bdm })).body.data.length, 1, 'back in the active list');
  // The archive guard no longer blocks (the request reaches its own validation).
  const x = await api('PATCH', `/approvals/${d.revisionId}/stage1`, { user: t.md, body: {} });
  assert.notEqual(x.status, 409);
  assert.doesNotMatch((await handoff.wonGateBlockerFor(await Lead.findById(d.leadId))) || '', /archived/);
  assert.equal((await api('PATCH', `/projects/${d.projectId}/restore`, { user: t.md, body: { reason: 'again' } })).status, 409, 'not archived');
  assert.ok(await LifecycleLog.exists({ project: d.projectId, action: 'restore', reason: 'Customer is back' }));
  const life = await api('GET', `/projects/${d.projectId}/lifecycle`, { user: t.bdm });
  assert.deepEqual(life.body.data.map(x => x.action), ['restore', 'archive']);
});

test('archive a project WITH ERP transactions: allowed; the ERP project, journal entries and orders are untouched', async () => {
  const t = await team();
  const d = await seedDeal({ erp: true });
  const erpBefore = hash(await Promise.all(['projects', 'journalentries', 'purchaseorders'].map(c => db().collection(c).find({}).sort({ _id: 1 }).toArray())));
  const r = await api('PATCH', `/projects/${d.projectId}/archive`, { user: t.md, body: { reason: 'Closed out' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.erp.project.projectNumber, 'PRJ-2026-001');
  assert.equal(hash(await Promise.all(['projects', 'journalentries', 'purchaseorders'].map(c => db().collection(c).find({}).sort({ _id: 1 }).toArray()))), erpBefore);
  const p = await db().collection('commercialprojects').findOne({ _id: d.projectId });
  assert.equal(String(p.erpProject), String(d.erpProject), 'ERP reference kept');
});

test('delete without dependencies: check, typed confirmation, then the project and its own records go; CRM lead kept and unlinked; snapshot audited', async () => {
  const t = await team();
  const d = await seedDeal();
  const other = await seedDeal({ n: 2 });
  const otherBefore = hash(await db().collection('commercialprojects').find({ _id: other.projectId }).toArray());
  const check = await api('GET', `/projects/${d.projectId}/delete-check`, { user: t.md });
  assert.equal(check.status, 200);
  assert.equal(check.body.data.canDelete, true);
  assert.deepEqual(check.body.data.blockers, []);
  assert.deepEqual([check.body.data.dealEngine.revisions, check.body.data.dealEngine.approvals, check.body.data.dealEngine.proposals, check.body.data.dealEngine.documents], [1, 1, 1, 1]);
  assert.equal(check.body.data.crm.refCode, 'RSV-0112-0001');
  assert.equal((await api('DELETE', `/projects/${d.projectId}`, { user: t.md, body: { reason: 'Duplicate entry', confirm: 'DEAL-2026-999' } })).status, 400, 'wrong confirmation');
  assert.equal((await api('DELETE', `/projects/${d.projectId}`, { user: t.md, body: { confirm: d.dealNumber } })).status, 400, 'no reason');
  const del = await api('DELETE', `/projects/${d.projectId}`, { user: t.md, body: { reason: 'Duplicate entry', confirm: d.dealNumber } });
  assert.equal(del.status, 200, JSON.stringify(del.body));
  for (const [c, q] of [['commercialprojects', { _id: d.projectId }], ['commercialrevisions', { project: d.projectId }], ['commercialapprovals', { project: d.projectId }], ['commercialproposals', { project: d.projectId }], ['attachments', { owner: d.projectId }]]) {
    // eslint-disable-next-line no-await-in-loop
    assert.equal(await db().collection(c).countDocuments(q), 0, c);
  }
  assert.equal(await db().collection('attachmentfiles.files').countDocuments({ 'metadata.owner': d.projectId }), 0);
  assert.equal(hash(await db().collection('commercialprojects').find({ _id: other.projectId }).toArray()), otherBefore, 'another project untouched');
  // CRM: lead kept with stage/owner/history; link cleared; identifiers kept as history; timeline entry.
  const lead = await db().collection('crmleads').findOne({ _id: d.leadId });
  assert.ok(lead, 'the CRM lead is never deleted');
  assert.equal(lead.stage, 'proposal_sent');
  assert.equal(lead.commercial.project, null, 'no link to a nonexistent project');
  assert.equal(lead.commercial.dealState, 'deleted');
  assert.equal(lead.commercial.dealNumber, d.dealNumber, 'the Deal Number stays as history');
  assert.ok(await Activity.exists({ lead: d.leadId, body: /permanently deleted by Mona MD\. Reason: Duplicate entry/ }));
  // Audit with the full snapshot.
  const log = await LifecycleLog.findOne({ project: d.projectId, action: 'delete' }).lean();
  assert.equal(log.dealNumber, d.dealNumber);
  assert.equal(log.reason, 'Duplicate entry');
  assert.equal(String(log.actor), String(t.md._id));
  assert.equal(log.snapshot.revisions.length, 1);
  assert.equal(log.snapshot.approvals.length, 1);
  assert.equal(log.snapshot.proposals[0].proposalNumber, `${d.dealNumber}-P01`);
  assert.equal(log.snapshot.documents[0].originalName, 'quote-1.pdf');
  assert.equal(String(log.snapshot.project.crmLead), String(d.leadId));
  assert.equal((await api('DELETE', `/projects/${d.projectId}`, { user: t.md, body: { reason: 'again', confirm: d.dealNumber } })).status, 404);
});

test('unsafe deletion is blocked (ERP project with posted entries / purchase requisition from the BOQ / Won): nothing deleted, archive offered, refusal audited', async () => {
  const t = await team();
  const erp = await seedDeal({ n: 1, erp: true });
  const pr = await seedDeal({ n: 2, requisition: true });
  const won = await seedDeal({ n: 3, outcome: 'Won' });
  const all = async () => hash(await Promise.all(['commercialprojects', 'commercialrevisions', 'commercialapprovals', 'commercialproposals', 'attachments', 'crmleads', 'projects', 'journalentries', 'purchaseorders', 'requisitions'].map(c => db().collection(c).find({}).sort({ _id: 1 }).toArray())));
  const before = await all();
  for (const [d, re] of [[erp, /linked to ERP project PRJ-2026-001 \(1 purchase orders, 1 journal entries\)/], [pr, /1 purchase requisition\(s\) were created from its BOQ/], [won, /the deal is Won/]]) {
    // eslint-disable-next-line no-await-in-loop
    const check = (await api('GET', `/projects/${d.projectId}/delete-check`, { user: t.md })).body.data;
    assert.equal(check.canDelete, false);
    assert.match(check.blockers.join(' '), re);
    // eslint-disable-next-line no-await-in-loop
    const del = await api('DELETE', `/projects/${d.projectId}`, { user: t.md, body: { reason: 'Try delete', confirm: d.dealNumber } });
    assert.equal(del.status, 409, JSON.stringify(del.body));
    assert.match(del.body.message, /cannot be permanently deleted: .*Archive it instead/);
    assert.match(del.body.blockers.join(' '), re);
    assert.equal(del.body.canArchive, true);
  }
  assert.equal(await all(), before, 'nothing in the Deal Engine, CRM or ERP changed');
  assert.equal(await LifecycleLog.countDocuments({ action: 'delete_blocked' }), 3, 'each refusal audited');
  // Archiving instead works for the blocked project.
  assert.equal((await api('PATCH', `/projects/${erp.projectId}/archive`, { user: t.md, body: { reason: 'Archive instead of delete' } })).status, 200);
});

test('dashboard: an archived project leaves the Estimated Project Value (and the other money KPIs); restore brings it back', async () => {
  const t = await team();
  const a = await seedDeal({ n: 1 });
  const b = await seedDeal({ n: 2 });
  const gross = { [String(a.revisionId)]: 1140000, [String(b.revisionId)]: 570000 };
  for (const d of [a, b]) {
    // eslint-disable-next-line no-await-in-loop
    await db().collection('commercialrevisions').updateOne({ _id: d.revisionId }, { $set: { isCurrent: true, boqTotal: 50000, pricing: { netExclVat: gross[String(d.revisionId)] / 1.14, grossInclVat: gross[String(d.revisionId)] } } });
  }
  const kpis = async () => (await api('GET', '/dashboard', { user: t.md })).body.data;
  let k = await kpis();
  assert.equal(k.totalProjects, 2);
  assert.equal(k.totalEstimatedProjectValue, 1710000);
  assert.equal(k.totalEstimatedMaterialCost, 100000);

  assert.equal((await api('PATCH', `/projects/${a.projectId}/archive`, { user: t.md, body: { reason: 'Customer postponed' } })).status, 200);
  k = await kpis();
  assert.equal(k.totalProjects, 1);
  assert.equal(k.totalEstimatedProjectValue, 570000, 'the archived deal is no longer in the Estimated Project Value');
  assert.equal(k.totalEstimatedMaterialCost, 50000);

  assert.equal((await api('PATCH', `/projects/${a.projectId}/restore`, { user: t.md, body: { reason: 'Back on' } })).status, 200);
  k = await kpis();
  assert.equal(k.totalEstimatedProjectValue, 1710000, 'restored: counted again');
});
