const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// Reservia CRM Contacts tab (Developer Request, 22 Dec 2026) - exercises services/crm/contactService.js,
// companyService.js and contactCategoryService.js against a REAL MongoDB connection. Deliberately
// does NOT touch services/crm/leadService.js#intakeLead (which needs a real replica set - see
// test/crm/leadService.test.js's own header comment; this repo's local dev Mongo is a non-replica-set
// standalone, so that path is not exercisable here) - "linked leads/deals" below are proven instead
// by creating a CrmLead directly with Lead.create() (no transaction involved) and checking the
// derived-at-read-time join.

const DB_URI = process.env.TEST_DB_URI;
const RUN = !!DB_URI;
const maybeTest = RUN ? test : test.skip;

let User, Lead, Contact, Company, ContactCategory, contactService, companyService, categoryService;

before(async () => {
  if (!RUN) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  Lead = require('../../models/crm/leadModel');
  Contact = require('../../models/crm/contactModel');
  Company = require('../../models/crm/companyModel');
  ContactCategory = require('../../models/crm/contactCategoryModel');
  contactService = require('../../services/crm/contactService');
  companyService = require('../../services/crm/companyService');
  categoryService = require('../../services/crm/contactCategoryService');
  await Contact.init();
  await Company.init();
  await ContactCategory.init();
});

after(async () => {
  if (!RUN) return;
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  if (!RUN) return;
  await Promise.all([Contact.deleteMany({}), Company.deleteMany({}), ContactCategory.deleteMany({}), Lead.deleteMany({}), User.deleteMany({})]);
});

function crmUser(name, role = 'sales') {
  return User.create({
    name,
    email: `${name.toLowerCase().replace(/\s+/g, '.')}@reservia.test`,
    password: 'x',
    role: 'operator',
    type: 'online',
    systemMemberships: [{ system: 'CRM', role, isActive: true }],
  });
}

// ===================== Category service (admin-editable list) =====================

maybeTest('ensureSeeded: an empty collection is seeded with the request\'s own 9 default categories', async () => {
  const categories = await categoryService.listCategories();
  assert.equal(categories.length, 9);
  assert.ok(categories.some(c => c.key === 'client'));
  assert.ok(categories.some(c => c.key === 'dealer_well_driller'));
  assert.ok(categories.every(c => c.system === true));
});

maybeTest('ensureSeeded: never re-seeds (and never duplicates) once categories already exist', async () => {
  await categoryService.listCategories();
  await categoryService.createCategory({ labelEn: 'VIP Partner' });
  await categoryService.listCategories();
  assert.equal(await ContactCategory.countDocuments({}), 10);
});

maybeTest('resolveCategoryKey: matches by key, English label or Arabic label, case-insensitively', async () => {
  await categoryService.listCategories();
  assert.equal(await categoryService.resolveCategoryKey('client'), 'client');
  assert.equal(await categoryService.resolveCategoryKey('CLIENT'), 'client');
  assert.equal(await categoryService.resolveCategoryKey('Dealer / Well Driller'), 'dealer_well_driller');
  assert.equal(await categoryService.resolveCategoryKey('عميل'), 'client');
  assert.equal(await categoryService.resolveCategoryKey('not-a-real-category'), null);
});

maybeTest('an admin can add a new category without a code deploy, and deactivate a default one', async () => {
  const created = await categoryService.createCategory({ labelEn: 'Installer', labelAr: 'مُركِّب' });
  assert.equal(created.key, 'installer');
  assert.equal(created.system, false);

  await categoryService.listCategories(); // ensure defaults exist
  const media = (await categoryService.listCategories()).find(c => c.key === 'media');
  await categoryService.updateCategory(media._id, { active: false });
  const activeOnly = await categoryService.listCategories({ includeInactive: false });
  assert.ok(!activeOnly.some(c => c.key === 'media'));
});

maybeTest('a retired (inactive) category is never deleted and can be reactivated', async () => {
  await categoryService.listCategories();
  const media = (await categoryService.listCategories()).find(c => c.key === 'media');
  await categoryService.updateCategory(media._id, { active: false });
  assert.equal(await ContactCategory.countDocuments({}), 9, 'retiring must never delete the document');

  const reactivated = await categoryService.updateCategory(media._id, { active: true });
  assert.equal(reactivated.active, true);
  const activeOnly = await categoryService.listCategories({ includeInactive: false });
  assert.ok(activeOnly.some(c => c.key === 'media'));
});

maybeTest('createCategory: refuses a duplicate name (case-insensitive), even against an already-retired category', async () => {
  await categoryService.listCategories();
  await assert.rejects(() => categoryService.createCategory({ labelEn: 'client' }), /already exists/);
  await assert.rejects(() => categoryService.createCategory({ labelEn: 'CLIENT' }), /already exists/);

  const other = (await categoryService.listCategories()).find(c => c.key === 'other');
  await categoryService.updateCategory(other._id, { active: false });
  await assert.rejects(() => categoryService.createCategory({ labelEn: 'Other' }), /already exists/, 'a retired category\'s name is still taken - it was never deleted');
});

maybeTest('updateCategory: refuses a rename that collides with ANOTHER category\'s name, but allows renaming to its own current name (no-op)', async () => {
  await categoryService.listCategories();
  const client = (await categoryService.listCategories()).find(c => c.key === 'client');
  const prospect = (await categoryService.listCategories()).find(c => c.key === 'prospect');

  await assert.rejects(() => categoryService.updateCategory(prospect._id, { labelEn: 'Client' }), /already exists/);

  const unchanged = await categoryService.updateCategory(client._id, { labelEn: 'Client', labelAr: 'عميل مهم' });
  assert.equal(unchanged.labelEn, 'Client');
  assert.equal(unchanged.labelAr, 'عميل مهم');
});

// ===================== Company service (find-or-create, avoid duplicates) =====================

maybeTest('findOrCreateCompany: the same name typed with different spacing/case resolves to ONE company record', async () => {
  const a = await companyService.findOrCreateCompany('Delta Solar Partners');
  const b = await companyService.findOrCreateCompany('  delta   solar partners ');
  assert.equal(String(a._id), String(b._id));
  assert.equal(await Company.countDocuments({}), 1);
});

maybeTest('findOrCreateCompany: two concurrent creates of a brand-new name never produce two company records', async () => {
  const [a, b] = await Promise.all([companyService.findOrCreateCompany('Brand New Co'), companyService.findOrCreateCompany('Brand New Co')]);
  assert.equal(String(a._id), String(b._id));
  assert.equal(await Company.countDocuments({}), 1);
});

// ===================== Contact CRUD =====================

maybeTest('createContact: requires a name (English or Arabic)', async () => {
  await assert.rejects(() => contactService.createContact({ mobile: '01012345678' }), /name/i);
});

maybeTest('createContact: validates the mobile/WhatsApp format and the email format', async () => {
  await assert.rejects(() => contactService.createContact({ nameEn: 'Bad Phone', mobile: '123' }), /valid mobile/i);
  await assert.rejects(() => contactService.createContact({ nameEn: 'Bad Email', email: 'not-an-email' }), /valid email/i);
});

maybeTest('createContact: an international number is saved with its country code and still catches duplicates', async () => {
  const contact = await contactService.createContact({ nameEn: 'Gulf Client', mobile: '00971 50 123 4567', companyName: 'Brand New Company' });
  assert.equal(contact.mobileE164, '+971501234567');
  assert.equal((await Company.findById(contact.company)).name, 'Brand New Company');
  await assert.rejects(() => contactService.createContact({ nameEn: 'Same Client', mobile: '+971501234567' }), /already exists/i);
});

maybeTest('createContact: a well-formed contact is created, mobile normalized to +20..., company resolved, region derived from governorate', async () => {
  const contact = await contactService.createContact({
    nameEn: 'Ahmed Samir',
    nameAr: 'أحمد سمير',
    mobile: '01012345678',
    email: 'Ahmed@Example.com',
    companyName: 'Delta Solar Partners',
    category: 'Client',
    governorate: 'Giza',
    leadSource: 'Referral',
  });
  assert.equal(contact.mobileE164, '+201012345678');
  assert.equal(contact.email, 'ahmed@example.com');
  assert.equal(contact.companyName, 'Delta Solar Partners');
  assert.ok(contact.company);
  assert.equal(contact.category, 'client');
  // Giza is priced at Cairo rates (utils/commercial/regions.js) - same regions as the Deal Engine.
  assert.equal(contact.region, 'Cairo - 10th of Ramadan');
});

maybeTest('createContact: refuses a duplicate mobile number (avoid duplicates), suggesting edit/import instead', async () => {
  await contactService.createContact({ nameEn: 'First', mobile: '01099988877' });
  await assert.rejects(() => contactService.createContact({ nameEn: 'Second (same number)', mobile: '01099988877' }), /already exists/i);
  assert.equal(await Contact.countDocuments({}), 1);
});

maybeTest('createContact: refuses a duplicate email even with a different mobile', async () => {
  await contactService.createContact({ nameEn: 'First', email: 'shared@example.com' });
  await assert.rejects(() => contactService.createContact({ nameEn: 'Second', mobile: '01011112222', email: 'shared@example.com' }), /already exists/i);
});

maybeTest('updateContact: inline-edit a single field without needing to resend every other field', async () => {
  const contact = await contactService.createContact({ nameEn: 'Mona Khaled', jobTitle: 'Buyer' });
  const updated = await contactService.updateContact(contact._id, { jobTitle: 'Procurement Manager' });
  assert.equal(updated.jobTitle, 'Procurement Manager');
  assert.equal(updated.nameEn, 'Mona Khaled');
});

maybeTest('updateContact: changing governorate re-derives region; clearing governorate clears region too', async () => {
  const contact = await contactService.createContact({ nameEn: 'Omar Hassan', governorate: 'Cairo' });
  assert.equal(contact.region, 'Cairo - 10th of Ramadan');
  const movedToAlex = await contactService.updateContact(contact._id, { governorate: 'Alexandria' });
  assert.equal(movedToAlex.region, 'Alexandria');
  const cleared = await contactService.updateContact(contact._id, { governorate: null });
  assert.equal(cleared.region, null);
});

maybeTest('archive/restore: soft deletion only, matching CrmLead\'s own convention; a reason is required to archive', async () => {
  const user = await crmUser('Admin One', 'admin');
  const contact = await contactService.createContact({ nameEn: 'To Delete' });
  await assert.rejects(() => contactService.setContactArchived(contact._id, true, { userId: user._id }), /reason is required/i);
  const archived = await contactService.setContactArchived(contact._id, true, { userId: user._id, reason: 'Duplicate of another record' });
  assert.equal(archived.archived, true);
  assert.equal(String(archived.archivedBy._id || archived.archivedBy), String(user._id));
  assert.ok(await Contact.findById(contact._id), 'the document itself is never deleted');
  const restored = await contactService.setContactArchived(contact._id, false, { userId: user._id });
  assert.equal(restored.archived, false);
});

// ===================== Linked leads and deals (derived at read time, no schema change to Lead) =====================

maybeTest('linkedLeadsAndDeals: a contact\'s linked leads are derived by matching phoneE164 - never stored on the contact', async () => {
  const contact = await contactService.createContact({ nameEn: 'Has A Lead', mobile: '01055512345' });
  // Created directly (not via leadService.intakeLead, which needs a replica set) - this is exactly
  // the shape intakeLead itself would produce; the point under test is the READ-time join, which
  // does not care how the lead was written.
  await Lead.create({
    refCode: 'RSV-2026-0001',
    phoneE164: '+201055512345',
    channel: 'phone',
    source: 'Direct',
    ampDeviceId: 'test-device-id-00000001',
    replyDueAt: new Date(),
  });
  const { leads, deals } = await contactService.linkedLeadsAndDeals(contact, { crmRole: 'md', userId: 'tester' });
  assert.equal(leads.length, 1);
  assert.equal(leads[0].refCode, 'RSV-2026-0001');
  assert.equal(deals.length, 0);

  // No schema change to leadModel.js - the join is a plain phone match, never a stored reference.
  assert.equal(Object.prototype.hasOwnProperty.call(Contact.schema.paths, 'linkedLeads'), false);
});

maybeTest('linkedLeadsAndDeals: a contact with no mobile has no linked leads (never throws, even with no viewer)', async () => {
  const contact = await contactService.createContact({ nameEn: 'No Phone At All' });
  const { leads, deals } = await contactService.linkedLeadsAndDeals(contact);
  assert.deepEqual(leads, []);
  assert.deepEqual(deals, []);
});

// Opus review (22 Dec 2026, finding 2): the contact card must not be a side door around
// leadController.js's own lead-visibility rules - an archived lead is hidden from everyone but the
// MD, and a `technical` viewer only sees leads with a technical task assigned to them.
maybeTest('linkedLeadsAndDeals: an archived lead is hidden from a non-MD viewer, visible to the MD - matching getLeadById\'s own rule', async () => {
  const contact = await contactService.createContact({ nameEn: 'Has An Archived Lead', mobile: '01055512346' });
  await Lead.create({
    refCode: 'RSV-2026-0002', phoneE164: '+201055512346', channel: 'phone', source: 'Direct',
    ampDeviceId: 'test-device-id-00000002', replyDueAt: new Date(), archived: true,
  });
  const asSales = await contactService.linkedLeadsAndDeals(contact, { crmRole: 'sales', userId: 'sales-user' });
  assert.equal(asSales.leads.length, 0);
  const asMd = await contactService.linkedLeadsAndDeals(contact, { crmRole: 'md', userId: 'md-user' });
  assert.equal(asMd.leads.length, 1);
  assert.equal(asMd.leads[0].refCode, 'RSV-2026-0002');
});

maybeTest('linkedLeadsAndDeals: a `technical` viewer only sees leads with a technical task assigned to them - matching assertCanViewLead', async () => {
  const contact = await contactService.createContact({ nameEn: 'Has A Technical Lead', mobile: '01055512347' });
  // Real User documents (not bare ObjectIds): leadModel.js's own pre(/^find/) hook auto-populates
  // technicalAssignee on every query against this model, including linkedLeadsAndDeals's - an id
  // with no matching User would populate to null, same as "unassigned", masking the bug this test
  // exists to catch.
  const assignedUser = await crmUser('Assigned Tech', 'technical');
  const otherUser = await crmUser('Other Tech', 'technical');
  await Lead.create({
    refCode: 'RSV-2026-0003', phoneE164: '+201055512347', channel: 'phone', source: 'Direct',
    ampDeviceId: 'test-device-id-00000003', replyDueAt: new Date(), technicalAssignee: assignedUser._id,
  });
  const assignedView = await contactService.linkedLeadsAndDeals(contact, { crmRole: 'technical', userId: assignedUser._id });
  assert.equal(assignedView.leads.length, 1);
  const otherView = await contactService.linkedLeadsAndDeals(contact, { crmRole: 'technical', userId: otherUser._id });
  assert.equal(otherView.leads.length, 0);
  // A non-technical role with no assignment restriction still sees it.
  const salesView = await contactService.linkedLeadsAndDeals(contact, { crmRole: 'sales', userId: otherUser._id });
  assert.equal(salesView.leads.length, 1);
});

// ===================== Create lead/deal from contact (guard clause only - see header comment) =====================

maybeTest('createLeadFromContact: refuses when the contact has no mobile/WhatsApp number (checked before any Lead write is attempted)', async () => {
  const contact = await contactService.createContact({ nameEn: 'No Phone' });
  await assert.rejects(() => contactService.createLeadFromContact(contact._id, {}), /no mobile\/WhatsApp number/i);
});
