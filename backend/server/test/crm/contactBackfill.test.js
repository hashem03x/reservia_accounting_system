const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// Reservia CRM Contacts tab (Developer Request, 22 Dec 2026, section 4) - scripts/
// backfillContactsFromLeads.js. Exercised directly via its exported function with `connect:false`
// (reuses this test's own DB connection), the same technique test/portal/migration.test.js uses for
// scripts/backfillErpSystemMemberships.js.

const DB_URI = process.env.TEST_DB_URI;
const RUN = !!DB_URI;
const maybeTest = RUN ? test : test.skip;

let Lead, Contact, backfillContactsFromLeads;

before(async () => {
  if (!RUN) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  // contactModel.js's own pre(/^find/) hook always populates owner/company/createdBy/updatedBy/
  // archivedBy - both referenced models must be registered before any Contact.find*/findOne runs.
  require('../../models/userModel');
  require('../../models/crm/companyModel');
  Lead = require('../../models/crm/leadModel');
  Contact = require('../../models/crm/contactModel');
  ({ backfillContactsFromLeads } = require('../../scripts/backfillContactsFromLeads'));
  await Contact.init();
});

after(async () => {
  if (!RUN) return;
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  if (!RUN) return;
  await Promise.all([Contact.deleteMany({}), Lead.deleteMany({})]);
});

let seq = 0;
function makeLead(overrides = {}) {
  seq += 1;
  return Lead.create({
    refCode: `RSV-2026-BF${String(seq).padStart(4, '0')}`,
    name: `Backfill Lead ${seq}`,
    phoneE164: `+2010${String(10000000 + seq).slice(-8)}`,
    channel: 'web_form',
    source: 'Direct',
    ampDeviceId: `test-device-backfill-${seq}`,
    replyDueAt: new Date(),
    archived: false,
    ...overrides,
  });
}

maybeTest('creates a new Contact for a pre-existing lead that has none yet, with provenance pointing back at the lead', async () => {
  const lead = await makeLead({ name: 'Ahmed Samir', email: 'ahmed-bf@example.com', governorate: 'Cairo' });

  const result = await backfillContactsFromLeads({ connect: false, apply: true });
  assert.equal(result.created, 1);
  assert.equal(result.linkedExisting, 0);
  assert.equal(result.alreadyLinked, 0);
  assert.equal(result.skipped, 0);

  const contact = await Contact.findOne({ mobileE164: lead.phoneE164 });
  assert.ok(contact, 'a Contact must now exist for this lead');
  assert.equal(contact.autoCreated, true);
  assert.equal(String(contact.sourceLead), String(lead._id));
  assert.equal(contact.nameEn, 'Ahmed Samir');
});

maybeTest('report-only (apply: false, the default) never writes, but still reports the correct counts', async () => {
  await makeLead();

  const result = await backfillContactsFromLeads({ connect: false });
  assert.equal(result.apply, false);
  assert.equal(result.created, 1);
  assert.equal(await Contact.countDocuments({}), 0, 'a report-only run must never write');
});

maybeTest('is idempotent: running --yes twice creates nothing new the second time (already-linked, not a duplicate)', async () => {
  await makeLead();

  const first = await backfillContactsFromLeads({ connect: false, apply: true });
  assert.equal(first.created, 1);
  assert.equal(await Contact.countDocuments({}), 1);

  const second = await backfillContactsFromLeads({ connect: false, apply: true });
  assert.equal(second.created, 0);
  assert.equal(second.alreadyLinked, 1);
  assert.equal(await Contact.countDocuments({}), 1, 'the second run must never create a duplicate contact');
});

maybeTest('a lead matching an EXISTING (e.g. manually-created) contact by mobile links against it rather than duplicating', async () => {
  const lead = await makeLead();
  const existing = await Contact.create({ nameEn: 'Existing Manual Contact', mobileE164: lead.phoneE164 });

  const result = await backfillContactsFromLeads({ connect: false, apply: true });
  assert.equal(result.created, 0);
  assert.equal(result.linkedExisting, 1);
  assert.equal(await Contact.countDocuments({}), 1);

  const reloaded = await Contact.findById(existing._id);
  assert.equal(reloaded.nameEn, 'Existing Manual Contact', 'the pre-existing contact must never be overwritten');
});

maybeTest('a lead with no phone number is skipped, never throws', async () => {
  // phoneE164 is `required: true` on the schema, so a real persisted CrmLead can never actually
  // lack one - bypass Mongoose validation via the raw driver to exercise the backfill's OWN guard
  // (the same one autoCreateContactFromLead itself has) rather than the database's.
  await Lead.collection.insertOne({ _id: new mongoose.Types.ObjectId(), refCode: 'RSV-2026-BFNOPHONE', archived: false });

  const result = await backfillContactsFromLeads({ connect: false, apply: true });
  assert.equal(result.skipped, 1);
  assert.equal(result.created, 0);
  assert.equal(await Contact.countDocuments({}), 0);
});

maybeTest('archived leads are never processed', async () => {
  await makeLead({ archived: true });
  const result = await backfillContactsFromLeads({ connect: false, apply: true });
  assert.equal(result.totalLeads, 0);
  assert.equal(await Contact.countDocuments({}), 0);
});

maybeTest('within one run, two pre-existing leads sharing an email (different phone numbers) resolve to ONE contact, not two', async () => {
  const leadA = await makeLead({ email: 'shared-bf@example.com' });
  const leadB = await makeLead({ email: 'shared-bf@example.com' });

  const result = await backfillContactsFromLeads({ connect: false, apply: true });
  assert.equal(result.created, 1, 'only the FIRST lead processed should create a contact');
  assert.equal(result.linkedExisting, 1, 'the SECOND lead must link to the contact the first one just created, not create a second one');
  assert.equal(await Contact.countDocuments({}), 1);

  const contact = await Contact.findOne({ email: 'shared-bf@example.com' });
  assert.equal(String(contact.sourceLead), String(leadA._id), 'provenance stays with whichever lead was processed first');
  void leadB;
});

maybeTest('a report-only run predicts the same within-run collision a real run would resolve', async () => {
  await makeLead({ email: 'shared-dryrun@example.com' });
  await makeLead({ email: 'shared-dryrun@example.com' });

  const result = await backfillContactsFromLeads({ connect: false, apply: false });
  assert.equal(result.created, 1);
  assert.equal(result.linkedExisting, 1);
  assert.equal(await Contact.countDocuments({}), 0, 'still a report only - nothing written');
});
