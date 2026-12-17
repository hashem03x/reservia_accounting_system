const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// Exercises services/crm/leadService.js against a REAL MongoDB connection - intakeLead and
// changeStage run inside session.withTransaction(), which requires an actual replica set (even a
// single-node one); a plain standalone mongod rejects `startTransaction` outright. This file must
// be run with TEST_DB_URI pointed at a replica-set member (see
// scripts/run-crm-transactional-tests.js, or any ad hoc single-node `--replSet` mongod) - it is
// skipped automatically otherwise so the rest of the suite stays runnable on a standalone dev DB,
// mirroring test/cashflow/cashFlowForecast.test.js's own note on this exact limitation.

const DB_URI = process.env.TEST_DB_URI;
const RUN = !!DB_URI;

let Lead, Activity, StageHistory, User, CommercialProject, leadService;

before(async () => {
  if (!RUN) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  Lead = require('../../models/crm/leadModel');
  Activity = require('../../models/crm/activityModel');
  StageHistory = require('../../models/crm/stageHistoryModel');
  CommercialProject = require('../../models/commercial/commercialProjectModel');
  leadService = require('../../services/crm/leadService');
  await Lead.init();
  await Activity.init();
  await StageHistory.init();
});

after(async () => {
  if (!RUN) return;
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  if (!RUN) return;
  await Promise.all([Lead.deleteMany({}), Activity.deleteMany({}), StageHistory.deleteMany({}), User.deleteMany({}), CommercialProject.deleteMany({})]);
});

function crmUser(name, role = 'sales', overrides = {}) {
  return User.create({
    name,
    email: `${name.toLowerCase().replace(/\s+/g, '.')}@reservia.test`,
    password: 'x',
    role: 'operator',
    type: 'online',
    systemMemberships: [{ system: 'CRM', role, isActive: true }],
    ...overrides,
  });
}

const maybeTest = RUN ? test : test.skip;

maybeTest('intakeLead: a brand-new phone number creates exactly one lead, "new" stage, a system activity and a stage-history row', async () => {
  const { lead, created } = await leadService.intakeLead({ governorate: 'Cairo', systemSizeKwp: 10, phone: '01012345678', channel: 'phone', name: 'Ahmed Samir' });
  assert.equal(created, true);
  assert.equal(lead.phoneE164, '+201012345678');
  assert.equal(lead.stage, 'new');
  assert.match(lead.refCode, /^RSV-\d{4}-\d{4}$/);
  assert.ok(lead.replyDueAt);

  const activities = await Activity.find({ lead: lead._id }).lean();
  assert.equal(activities.length, 1);
  assert.equal(activities[0].type, 'system');

  const history = await StageHistory.find({ lead: lead._id }).lean();
  assert.equal(history.length, 1);
  assert.equal(history[0].to, 'new');
});

maybeTest('intakeLead: a repeat enquiry on the SAME phone number (different formatting) merges into the existing lead, never creates a second one', async () => {
  const first = await leadService.intakeLead({ governorate: 'Cairo', systemSizeKwp: 10, phone: '01012345678', channel: 'phone' });
  const second = await leadService.intakeLead({ governorate: 'Cairo', systemSizeKwp: 10, phone: '00201012345678', channel: 'whatsapp' });

  assert.equal(second.created, false);
  assert.equal(String(second.lead._id), String(first.lead._id));
  assert.equal(await Lead.countDocuments({ phoneE164: '+201012345678' }), 1);

  const activities = await Activity.find({ lead: first.lead._id }).sort({ createdAt: 1 }).lean();
  assert.equal(activities.length, 2);
  assert.match(activities[1].body, /Repeat enquiry via whatsapp/);
});

maybeTest('intakeLead: two concurrent requests for the same brand-new number never create two leads (the unique-index race is handled, not just the pre-check)', async () => {
  const phone = '01098765432';
  const [a, b] = await Promise.all([
    leadService.intakeLead({ governorate: 'Cairo', systemSizeKwp: 10, phone, channel: 'phone' }),
    leadService.intakeLead({ governorate: 'Cairo', systemSizeKwp: 10, phone, channel: 'whatsapp' }),
  ]);
  assert.equal(await Lead.countDocuments({ phoneE164: '+201098765432' }), 1);
  assert.equal(String(a.lead._id), String(b.lead._id));
  // Exactly one of the two calls is the creator; the other observed it as a merge.
  assert.equal([a.created, b.created].filter(Boolean).length, 1);
});

maybeTest('recordActivity: an inbound WhatsApp message never counts as the first human reply; an outbound one does', async () => {
  const { lead } = await leadService.intakeLead({ governorate: 'Cairo', systemSizeKwp: 10, phone: '01111111111', channel: 'whatsapp' });
  await leadService.recordActivity(lead._id, { type: 'whatsapp_in', body: 'Hi, how much for a 5kWp system?' });
  let fresh = await Lead.findById(lead._id).lean();
  assert.equal(fresh.firstReplyAt, null);

  await leadService.recordActivity(lead._id, { type: 'whatsapp_out', body: 'Hello! Sending you our price list now.' });
  fresh = await Lead.findById(lead._id).lean();
  assert.ok(fresh.firstReplyAt);
});

maybeTest('recordActivity: the same WhatsApp message id delivered twice (Meta retry) is only ever recorded once', async () => {
  const { lead } = await leadService.intakeLead({ governorate: 'Cairo', systemSizeKwp: 10, phone: '01122233344', channel: 'whatsapp' });
  await leadService.recordActivity(lead._id, { type: 'whatsapp_in', body: 'Hello', whatsappMessageId: 'wamid.ABC123' });
  await leadService.recordActivity(lead._id, { type: 'whatsapp_in', body: 'Hello', whatsappMessageId: 'wamid.ABC123' });
  const count = await Activity.countDocuments({ whatsappMessageId: 'wamid.ABC123' });
  assert.equal(count, 1);
});

maybeTest('changeStage: a lead can only move back one stage at a time', async () => {
  // 30 Nov 2026: the lead has a "Handled by" (the Sales Engineer); Site survey is the BDM's / a
  // Technical Engineer's move, so the BDM walks it there.
  const sales = await crmUser('Back Sales');
  const bdm = await crmUser('Back BDM', 'bdm');
  const { lead } = await leadService.intakeLead({ governorate: 'Cairo', systemSizeKwp: 10, phone: '01233445566', channel: 'phone' }, { userId: sales._id });
  await Lead.updateOne({ _id: lead._id }, { $set: { owner: sales._id } });
  await leadService.changeStage(lead._id, { to: 'contacted', followUpAt: null }, { role: 'sales', userId: sales._id });
  await leadService.changeStage(lead._id, { to: 'qualified', followUpAt: new Date() }, { role: 'sales', userId: sales._id });
  await leadService.changeStage(lead._id, { to: 'site_survey', followUpAt: new Date() }, { role: 'bdm', userId: bdm._id });

  await assert.rejects(
    () => leadService.changeStage(lead._id, { to: 'new' }, { role: 'sales', userId: sales._id }),
    err => /one stage at a time/.test(err.message)
  );
});

maybeTest('changeStage: Won above EGP 1M requires MD approval - rejected for a sales rep, accepted for the MD role', async () => {
  const { lead } = await leadService.intakeLead({ governorate: 'Cairo', systemSizeKwp: 10, name: 'Big Deal Co', phone: '01244455566', channel: 'phone' });
  await leadService.changeStage(lead._id, { to: 'contacted', followUpAt: null }, { role: 'sales' });
  await leadService.changeStage(lead._id, { to: 'qualified', followUpAt: new Date() }, { role: 'sales' });
  await leadService.changeStage(lead._id, { to: 'site_survey', followUpAt: new Date() }, { role: 'sales' });
  await leadService.changeStage(lead._id, { to: 'proposal_sent', followUpAt: new Date() }, { role: 'sales' });

  await assert.rejects(
    () => leadService.changeStage(lead._id, { to: 'won', valueEgp: 1_500_000 }, { role: 'sales' }),
    err => /MD approval/.test(err.message)
  );

  const won = await leadService.changeStage(lead._id, { to: 'won', valueEgp: 1_500_000 }, { role: 'md' });
  assert.equal(won.stage, 'won');
  assert.equal(won.mdApproved, true);

  const history = await StageHistory.findOne({ lead: lead._id, to: 'won' }).lean();
  assert.equal(history.valueEgpAtChange, 1_500_000);
});

maybeTest('SECURITY: a sales rep cannot self-approve a >EGP 1M deal by sending mdApproved: true in the request', async () => {
  // Regression test for a real vulnerability caught during acceptance audit: changeStage used to
  // compute `ctx.mdApproved = input.mdApproved || lead.mdApproved || role === 'md'`, trusting
  // whatever the CLIENT sent in the request body. Any authenticated CRM user (sales/technical)
  // could self-approve a >1M deal just by including `mdApproved: true` in their own PATCH, with
  // no actual MD ever involved. A request body is never proof of approval - only the ACTING
  // ROLE (loaded server-side from the database, never the client) can satisfy this rule.
  const { lead } = await leadService.intakeLead({ governorate: 'Cairo', systemSizeKwp: 10, phone: '01244455567', channel: 'phone' });
  await leadService.changeStage(lead._id, { to: 'contacted', followUpAt: null }, { role: 'sales' });
  await leadService.changeStage(lead._id, { to: 'qualified', followUpAt: new Date() }, { role: 'sales' });
  await leadService.changeStage(lead._id, { to: 'site_survey', followUpAt: new Date() }, { role: 'sales' });
  await leadService.changeStage(lead._id, { to: 'proposal_sent', followUpAt: new Date() }, { role: 'sales' });

  await assert.rejects(
    () => leadService.changeStage(lead._id, { to: 'won', valueEgp: 1_500_000, mdApproved: true }, { role: 'sales' }),
    err => /MD approval/.test(err.message),
    'a forged mdApproved flag in the request body must never bypass the check'
  );

  const stillOpen = await Lead.findById(lead._id).lean();
  assert.equal(stillOpen.stage, 'proposal_sent', 'the forged approval must not have moved the lead at all');
  assert.equal(stillOpen.mdApproved, false);
});

maybeTest('changeStage: a lost lead can only be reopened by Admin or the MD', async () => {
  const sales = await crmUser('Lost Sales');
  const { lead } = await leadService.intakeLead({ governorate: 'Cairo', systemSizeKwp: 10, phone: '01255566677', channel: 'phone' }, { userId: sales._id });
  await Lead.updateOne({ _id: lead._id }, { $set: { owner: sales._id } });
  await leadService.changeStage(lead._id, { to: 'lost', lostReason: 'Price' }, { role: 'sales', userId: sales._id });

  await assert.rejects(
    () => leadService.changeStage(lead._id, { to: 'contacted' }, { role: 'sales', userId: sales._id }),
    err => /Only Admin or the MD/.test(err.message)
  );

  const reopened = await leadService.changeStage(lead._id, { to: 'contacted' }, { role: 'admin' });
  assert.equal(reopened.stage, 'contacted');
});

// ---------------------------------------------------------------- Pending Fixes (19 Nov 2026)

maybeTest('changeStage: "Handled by" attributes the stage change to the named team member, not the logged-in actor', async () => {
  const actor = await crmUser('Logged In Admin', 'admin');
  const handler = await crmUser('Mona Khaled', 'sales');
  const { lead } = await leadService.intakeLead({ governorate: 'Cairo', systemSizeKwp: 10, phone: '01011112222', channel: 'phone' });

  await leadService.changeStage(lead._id, { to: 'contacted', followUpAt: null, handledBy: handler._id }, { userId: actor._id, role: 'admin' });

  const history = await StageHistory.find({ lead: lead._id }).sort({ createdAt: 1 }).lean();
  assert.equal(history.length, 2);
  assert.equal(String(history[1].changedBy), String(handler._id), 'StageHistory.changedBy must be the named handler, not the acting admin');
});

maybeTest('changeStage: omitting "Handled by" still attributes the change to whoever is logged in (unchanged default)', async () => {
  const actor = await crmUser('Logged In Sales', 'sales');
  const { lead } = await leadService.intakeLead({ governorate: 'Cairo', systemSizeKwp: 10, phone: '01011113333', channel: 'phone' });

  await leadService.changeStage(lead._id, { to: 'contacted', followUpAt: null }, { userId: actor._id, role: 'sales' });

  const history = await StageHistory.find({ lead: lead._id }).sort({ createdAt: 1 }).lean();
  assert.equal(String(history[1].changedBy), String(actor._id));
});

maybeTest('updateLeadDetails: renaming a lead with a linked Deal Engine project renames the project to match', async () => {
  const { lead } = await leadService.intakeLead({ governorate: 'Cairo', systemSizeKwp: 10, phone: '01011114444', channel: 'phone', name: 'Old Name' });
  const project = await CommercialProject.create({
    projectCode: 'ONG-TEST001',
    name: `Old Name - ${lead.refCode}`,
    customer: new mongoose.Types.ObjectId(),
    country: 'Egypt',
    category: 'On-Grid C&I',
    crmLead: lead._id,
    crmLeadRef: lead.refCode,
  });

  await leadService.updateLeadDetails(lead._id, { name: 'New Name' });

  const reloaded = await CommercialProject.findById(project._id).lean();
  assert.equal(reloaded.name, `New Name - ${lead.refCode}`);
});

maybeTest('updateLeadDetails: a lead with NO linked Deal Engine project is renamed without error (nothing to sync)', async () => {
  const { lead } = await leadService.intakeLead({ governorate: 'Cairo', systemSizeKwp: 10, phone: '01011115555', channel: 'phone', name: 'Solo Name' });
  const updated = await leadService.updateLeadDetails(lead._id, { name: 'Solo Renamed' });
  assert.equal(updated.name, 'Solo Renamed');
});

maybeTest('updateLeadDetails: renaming a field OTHER than name never touches the linked project (no spurious writes)', async () => {
  const { lead } = await leadService.intakeLead({ governorate: 'Cairo', systemSizeKwp: 10, phone: '01011116666', channel: 'phone', name: 'Steady Name' });
  const project = await CommercialProject.create({
    projectCode: 'ONG-TEST002',
    name: `Steady Name - ${lead.refCode}`,
    customer: new mongoose.Types.ObjectId(),
    country: 'Egypt',
    category: 'On-Grid C&I',
    crmLead: lead._id,
    crmLeadRef: lead.refCode,
  });

  await leadService.updateLeadDetails(lead._id, { email: 'new@example.com' });

  const reloaded = await CommercialProject.findById(project._id).lean();
  assert.equal(reloaded.name, `Steady Name - ${lead.refCode}`, 'project name must be untouched when the lead\'s name itself did not change');
});
