const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

const DB_URI = process.env.TEST_DB_URI;
const RUN = !!DB_URI;
const maybeTest = RUN ? test : test.skip;

let Lead, Quotation, leadService, quotationService;

before(async () => {
  if (!RUN) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  require('../../models/userModel');
  Lead = require('../../models/crm/leadModel');
  require('../../models/crm/activityModel');
  require('../../models/crm/stageHistoryModel');
  Quotation = require('../../models/crm/quotationModel');
  await Promise.all([Lead.init(), Quotation.init()]);
  leadService = require('../../services/crm/leadService');
  quotationService = require('../../services/crm/quotationService');
});

after(async () => {
  if (!RUN) return;
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  if (!RUN) return;
  await Promise.all([Lead.deleteMany({}), Quotation.deleteMany({})]);
});

maybeTest("createQuotation: a persisted single-line farm-package quote at 5% discount reconciles the brief's own EGP 1,072,071 acceptance figure", async () => {
  const { lead } = await leadService.intakeLead({ governorate: 'Cairo', systemSizeKwp: 10, phone: '01066677788', channel: 'phone', segment: 'farm' });
  const quotation = await quotationService.createQuotation(lead._id, {
    items: [{ description: 'Farm package', unitPriceEgp: 989908.59, quantity: 1, discountPercent: 5 }],
  });
  assert.equal(quotation.total, 1072071);
  assert.equal(quotation.version, 1);
  assert.equal(quotation.status, 'draft');
});

maybeTest('createQuotation: multi-line totals are the sum of each line, not a recomputation against the combined subtotal', async () => {
  const { lead } = await leadService.intakeLead({ governorate: 'Cairo', systemSizeKwp: 10, phone: '01077788899', channel: 'phone' });
  const quotation = await quotationService.createQuotation(lead._id, {
    items: [
      { description: 'Panels', unitPriceEgp: 50000, quantity: 2, discountPercent: 0 },
      { description: 'Inverter', unitPriceEgp: 20000, quantity: 1, discountPercent: 10 },
    ],
    vatPercent: 14,
  });
  // Panels: 100,000 -> 0 discount -> VAT 14,000 -> 114,000
  // Inverter: 20,000 -> 2,000 discount -> 18,000 -> VAT 2,520 -> 20,520
  assert.equal(quotation.subtotal, 120000);
  assert.equal(quotation.discountAmount, 2000);
  assert.equal(quotation.vatAmount, 16520);
  assert.equal(quotation.total, 134520);
});

// 30 Nov 2026 (Part A1 / B2, D-9): a lead has a "Handled by" (owner); Site Visit and Request Proposal are
// the assigned Technical Engineer's. Sending a quote moves the lead to Request Proposal only when the
// sender may make that move; a Sales Engineer's quote is still sent and the lead stays, with the reason.
let OWNER;
let TECH;
let MD;
let userSeq = 0;
async function person(role) {
  userSeq += 1;
  const u = await mongoose.model('User').create({ name: `${role} ${userSeq}`, email: `q.${role}.${userSeq}@reservia.test`, password: 'x', role: 'operator', type: 'online', systemMemberships: [{ system: 'CRM', role, isActive: true }] });
  return u._id;
}
async function ownedLead(phone) {
  require('../../models/userModel');
  OWNER = await person('sales');
  TECH = await person('technical');
  MD = await person('md');
  const { lead } = await leadService.intakeLead({ governorate: 'Cairo', systemSizeKwp: 10, phone, channel: 'phone' });
  await Lead.updateOne({ _id: lead._id }, { $set: { owner: OWNER, technicalAssignee: TECH } });
  return lead;
}

maybeTest('sendQuotation: the assigned Technical Engineer sending a quote moves a lead at Site survey to Request Proposal; a Sales Engineer quote leaves it there with the reason', async () => {
  const Activity = require('../../models/crm/activityModel');
  const lead = await ownedLead('01088899900');
  await leadService.changeStage(lead._id, { to: 'contacted' }, { role: 'md', userId: MD });
  await leadService.changeStage(lead._id, { to: 'qualified', followUpAt: new Date() }, { role: 'md', userId: MD });
  await leadService.changeStage(lead._id, { to: 'site_survey', followUpAt: '2026-12-01' }, { role: 'md', userId: MD });

  const q1 = await quotationService.createQuotation(lead._id, { items: [{ description: 'Kit', unitPriceEgp: 100000, quantity: 1 }] });
  await quotationService.sendQuotation(q1._id, { role: 'sales', userId: OWNER });
  assert.equal((await Lead.findById(lead._id).lean()).stage, 'site_survey', 'Sales does not move a lead into Request Proposal');
  assert.ok(await Activity.findOne({ lead: lead._id, body: /Technical Engineer/ }).lean(), 'the reason is on the timeline');

  const q2 = await quotationService.createQuotation(lead._id, { items: [{ description: 'Kit', unitPriceEgp: 100000, quantity: 1 }] });
  await quotationService.sendQuotation(q2._id, { role: 'technical', userId: TECH });
  assert.equal((await Lead.findById(lead._id).lean()).stage, 'proposal_sent');
});

maybeTest('Change Request 2: sending a quote never makes a lead skip stages - a Qualified lead stays Qualified and the timeline says why', async () => {
  const Activity = require('../../models/crm/activityModel');
  const lead = await ownedLead('01088899901');
  await leadService.changeStage(lead._id, { to: 'contacted' }, { role: 'md', userId: MD });
  await leadService.changeStage(lead._id, { to: 'qualified', followUpAt: '2026-12-01' }, { role: 'md', userId: MD });

  const quotation = await quotationService.createQuotation(lead._id, { items: [{ description: 'Kit', unitPriceEgp: 100000, quantity: 1 }] });
  const sent = await quotationService.sendQuotation(quotation._id, { role: 'sales' });

  assert.equal(sent.status, 'sent', 'the quotation itself is still sent');
  const fresh = await Lead.findById(lead._id).lean();
  assert.equal(fresh.stage, 'qualified');
  const notes = await Activity.find({ lead: lead._id, type: 'system' }).lean();
  assert.ok(notes.some(a => /Quotation v1 sent/.test(a.body) && /Site survey first/.test(a.body)));
});

maybeTest('acceptQuotation: accepting a quote sets the lead\'s valueEgp to the quoted total', async () => {
  const { lead } = await leadService.intakeLead({ governorate: 'Cairo', systemSizeKwp: 10, phone: '01099900011', channel: 'phone' });
  const quotation = await quotationService.createQuotation(lead._id, { items: [{ description: 'Kit', unitPriceEgp: 200000, quantity: 1 }] });
  await quotationService.acceptQuotation(quotation._id);

  const fresh = await Lead.findById(lead._id).lean();
  assert.equal(fresh.valueEgp, 228000); // 200,000 + 14% VAT
});
