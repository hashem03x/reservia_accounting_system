const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const fs = require('fs');
const path = require('path');

// Reservia CRM Contacts tab (Developer Request section 4: "Contacts from the website form and other
// lead sources appear here automatically") - services/crm/contactAutoCreateService.js.
//
// Full end-to-end coverage through services/crm/leadIntakeService.js#processIntake is possible for
// the MERGE (repeat-enquiry) branch only: services/crm/leadService.js#intakeLead only opens a
// session.withTransaction() for a BRAND-NEW phone number; an existing lead's repeat enquiry
// (mergeRepeatEnquiry) never touches a session at all, so it runs fine against this repo's local
// non-replica-set standalone Mongo (confirmed empirically - a brand-new intakeLead() call throws
// "Transaction numbers are only allowed on a replica set member or mongos" here, the same
// pre-existing constraint test/crm/leadService.test.js documents for its own tests). The test below
// exploits exactly that: it seeds an existing Lead directly (no transaction), then drives a REAL
// processIntake() call for the same phone number through the merge path, proving the hook is
// genuinely wired in, not just present in the source. The brand-new-lead branch and
// controller/crm/leadController.js#createLead's own call site are covered by direct unit tests of
// the hook itself, plus the source-text wiring guard, below.

const DB_URI = process.env.TEST_DB_URI;
const RUN = !!DB_URI;
const maybeTest = RUN ? test : test.skip;

let Contact, Lead, autoCreateContactFromLead, contactSourceForLead, leadIntakeService, whatsappService;

before(async () => {
  if (!RUN) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  // contactModel.js's own pre(/^find/) hook always populates owner/company/createdBy/updatedBy/
  // archivedBy, regardless of what the query itself asked for - both referenced models must be
  // registered in THIS process before any Contact.find*/findOne runs, or populate throws "Schema
  // hasn't been registered for model...".
  require('../../models/userModel');
  require('../../models/crm/companyModel');
  require('../../models/crm/activityModel');
  require('../../models/crm/stageHistoryModel');
  require('../../models/crm/intakeEventModel');
  Contact = require('../../models/crm/contactModel');
  Lead = require('../../models/crm/leadModel');
  leadIntakeService = require('../../services/crm/leadIntakeService');
  whatsappService = require('../../services/crm/whatsappService');
  ({ autoCreateContactFromLead } = require('../../services/crm/contactAutoCreateService'));
  ({ contactSourceForLead } = require('../../utils/crm/contactConstants'));
  await Contact.init();
});

after(async () => {
  if (!RUN) return;
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  if (!RUN) return;
  await Promise.all([
    Contact.deleteMany({}),
    Lead.deleteMany({}),
    mongoose.connection.collection('crmactivities').deleteMany({}),
    mongoose.connection.collection('crmintakeevents').deleteMany({}),
  ]);
});

const fakeLeadId = () => new mongoose.Types.ObjectId();

maybeTest('autoCreateContactFromLead: creates a new Contact from a lead with no prior contact, flagged autoCreated with provenance', async () => {
  const leadId = fakeLeadId();
  const lead = { _id: leadId, refCode: 'RSV-2026-0001', name: 'Ahmed Samir', phoneE164: '+201012345678', email: 'ahmed@example.com', channel: 'web_form', governorate: 'Cairo', owner: null };
  const contact = await autoCreateContactFromLead(lead);
  assert.ok(contact);
  assert.equal(contact.mobileE164, '+201012345678');
  assert.equal(contact.nameEn, 'Ahmed Samir');
  assert.equal(contact.autoCreated, true);
  assert.equal(String(contact.sourceLead), String(leadId));
  assert.equal(contact.leadSource, 'Website');
  assert.equal(await Contact.countDocuments({}), 1);
});

maybeTest('autoCreateContactFromLead: never creates a duplicate when a contact for this mobile already exists (match by mobile first)', async () => {
  await Contact.create({ nameEn: 'Existing Contact', mobileE164: '+201099988877' });
  const lead = { _id: fakeLeadId(), refCode: 'RSV-2026-0002', name: 'Someone Else', phoneE164: '+201099988877', channel: 'whatsapp' };
  const result = await autoCreateContactFromLead(lead);
  assert.equal(await Contact.countDocuments({}), 1);
  assert.equal(result.nameEn, 'Existing Contact', 'the EXISTING contact is returned, never overwritten');
});

maybeTest('autoCreateContactFromLead: matches by email when the mobile differs (e.g. a re-submitted enquiry from a new number)', async () => {
  await Contact.create({ nameEn: 'Existing By Email', email: 'same@example.com' });
  const lead = { _id: fakeLeadId(), refCode: 'RSV-2026-0003', phoneE164: '+201088877665', email: 'same@example.com', channel: 'phone' };
  await autoCreateContactFromLead(lead);
  assert.equal(await Contact.countDocuments({}), 1);
});

maybeTest('autoCreateContactFromLead: repeated calls for the SAME lead (e.g. a repeat enquiry merge) stay idempotent', async () => {
  const lead = { _id: fakeLeadId(), refCode: 'RSV-2026-0004', phoneE164: '+201077766554', channel: 'phone' };
  await autoCreateContactFromLead(lead);
  await autoCreateContactFromLead(lead);
  await autoCreateContactFromLead(lead);
  assert.equal(await Contact.countDocuments({}), 1);
});

maybeTest('autoCreateContactFromLead: a lead with no phone number is simply skipped (never throws)', async () => {
  const result = await autoCreateContactFromLead({ _id: fakeLeadId(), refCode: 'RSV-2026-0005' });
  assert.equal(result, null);
  assert.equal(await Contact.countDocuments({}), 0);
});

maybeTest('autoCreateContactFromLead: best-effort - a thrown error from the database layer is swallowed, never propagated', async () => {
  const original = Contact.findOne;
  Contact.findOne = () => { throw new Error('simulated DB failure'); };
  try {
    const result = await autoCreateContactFromLead({ _id: fakeLeadId(), refCode: 'RSV-2026-0006', phoneE164: '+201066655443', channel: 'phone' });
    assert.equal(result, null);
  } finally {
    Contact.findOne = original;
  }
});

// ===================== Real end-to-end wiring (the merge/no-transaction branch) =====================

maybeTest('END-TO-END: a real leadIntakeService.processIntake() call on a repeat enquiry (merge path, no transaction) auto-creates a Contact through the ACTUAL wired call site', async () => {
  const existingLead = await Lead.create({
    refCode: 'RSV-2026-0100',
    name: null,
    phoneE164: '+201091234567',
    channel: 'web_form',
    source: 'Direct',
    ampDeviceId: 'test-device-id-e2e-0001',
    replyDueAt: new Date(),
  });
  assert.equal(await Contact.countDocuments({}), 0, 'no contact yet - the lead above was seeded directly, bypassing intake');

  const result = await leadIntakeService.processIntake({
    channel: 'website',
    externalId: 'e2e-test-event-1',
    lead: { name: 'Samir Ahmed', phone: '01091234567', email: 'samir@example.com', channel: 'web_form', source: 'Direct' },
  });

  assert.equal(result.created, false, 'merged into the existing lead, not a new one');
  assert.equal(String(result.leadId), String(existingLead._id));

  const contact = await Contact.findOne({ mobileE164: '+201091234567' });
  assert.ok(contact, 'processIntake must have called the real auto-create-contact hook after the merge');
  assert.equal(contact.autoCreated, true);
  assert.equal(contact.leadSource, 'Website');
});

// WhatsApp wiring bug fix (23 Dec 2026): services/crm/whatsappService.js#handleInboundMessage
// calls services/crm/leadService.js#intakeLead DIRECTLY (it needs the created lead's _id to
// record the inbound message against, and skipRepeatNote isn't a processIntake option) - it never
// went through leadIntakeService.js#processIntake, which is the ONLY place besides
// leadController.js#createLead that called autoCreateContactFromLead. Every WhatsApp-originated
// lead therefore NEVER got a Contacts-tab companion record. Same merge/no-transaction trick as the
// website END-TO-END test above: pre-seed an existing lead so the inbound message takes
// leadService.js#mergeRepeatEnquiry (no session), which runs fine on a non-replica-set Mongo.
maybeTest('END-TO-END (bug fix): a real WhatsApp inbound message auto-creates a Contact through whatsappService.js\'s own call to the hook', async () => {
  const existingLead = await Lead.create({
    refCode: 'RSV-2026-0200',
    name: null,
    phoneE164: '+201091234568',
    channel: 'whatsapp',
    source: 'WhatsApp Direct',
    ampDeviceId: 'test-device-id-e2e-whatsapp-0001',
    replyDueAt: new Date(),
  });
  assert.equal(await Contact.countDocuments({}), 0, 'no contact yet - the lead above was seeded directly, bypassing intake');

  // Realistic WhatsApp Cloud API webhook payload shape (Meta's documented "messages" field).
  const payload = {
    entry: [
      {
        changes: [
          {
            value: {
              contacts: [{ wa_id: '201091234568', profile: { name: 'Samir Ahmed' } }],
              messages: [{ from: '201091234568', id: 'wamid.E2E-TEST-0001', timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'Hi, I need a quote' } }],
            },
          },
        ],
      },
    ],
  };
  const results = await whatsappService.processWebhookPayload(payload);
  assert.equal(results.length, 1);
  assert.equal(String(results[0].leadId), String(existingLead._id), 'merged into the existing lead, not a new one');

  const contact = await Contact.findOne({ mobileE164: '+201091234568' });
  assert.ok(contact, 'whatsappService.js#handleInboundMessage must call the real auto-create-contact hook (this failed before the 23 Dec 2026 fix)');
  assert.equal(contact.autoCreated, true);
  assert.equal(contact.leadSource, 'WhatsApp');
  assert.equal(String(contact.sourceLead), String(existingLead._id));
});

test('contactSourceForLead: maps each Lead channel/source onto the Contact\'s OWN leadSource vocabulary', () => {
  assert.equal(contactSourceForLeadSafe('whatsapp'), 'WhatsApp');
  assert.equal(contactSourceForLeadSafe('web_form'), 'Website');
  assert.equal(contactSourceForLeadSafe('landing_page'), 'Website');
  assert.equal(contactSourceForLeadSafe('referral'), 'Referral');
  assert.equal(contactSourceForLeadSafe('event'), 'Event');
  assert.equal(contactSourceForLeadSafe('ad_lead_form', 'Meta Ads'), 'Meta');
  assert.equal(contactSourceForLeadSafe('ad_lead_form', 'TikTok'), 'TikTok');
  assert.equal(contactSourceForLeadSafe('ad_lead_form', 'Google Ads'), 'Other');
  assert.equal(contactSourceForLeadSafe('phone'), 'Other');
  assert.equal(contactSourceForLeadSafe(undefined), 'Other');

  function contactSourceForLeadSafe(channel, source) {
    // Loads lazily so this pure-function test runs even when RUN is false (no DB needed at all).
    // eslint-disable-next-line global-require
    const fn = require('../../utils/crm/contactConstants').contactSourceForLead;
    return fn({ channel, source });
  }
});

// ===================== Wiring guard (no replica-set Mongo available to exercise this end-to-end here) =====================

test('wiring: leadIntakeService.js#processIntake calls the auto-create-contact hook after a successful intake (never inside leadService.js#intakeLead itself)', () => {
  const intakeServiceSrc = fs.readFileSync(path.join(__dirname, '../../services/crm/leadIntakeService.js'), 'utf8');
  assert.match(intakeServiceSrc, /require\(['"].\/contactAutoCreateService['"]\)/);
  assert.match(intakeServiceSrc, /autoCreateContactFromLead\(/);

  const leadServiceSrc = fs.readFileSync(path.join(__dirname, '../../services/crm/leadService.js'), 'utf8');
  assert.doesNotMatch(leadServiceSrc, /contactAutoCreateService/, 'leadService.js#intakeLead must never call the Contacts hook directly');
});

test('wiring: leadController.js#createLead calls the auto-create-contact hook after a successful manual lead creation', () => {
  const controllerSrc = fs.readFileSync(path.join(__dirname, '../../controller/crm/leadController.js'), 'utf8');
  assert.match(controllerSrc, /contactAutoCreateService/);
  assert.match(controllerSrc, /autoCreateContactFromLead\(/);
});

test('wiring: whatsappService.js#handleInboundMessage calls the auto-create-contact hook directly (it bypasses processIntake)', () => {
  const whatsappSrc = fs.readFileSync(path.join(__dirname, '../../services/crm/whatsappService.js'), 'utf8');
  assert.match(whatsappSrc, /require\(['"].\/contactAutoCreateService['"]\)/);
  assert.match(whatsappSrc, /autoCreateContactFromLead\(/);
});
