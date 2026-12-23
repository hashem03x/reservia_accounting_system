const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const os = require('os');
const path = require('path');
const fs = require('fs').promises;
const xlsx = require('xlsx');

// Reservia CRM Contacts tab (Developer Request, 22 Dec 2026, section 3: "Upload from Excel") -
// exercises the DEDICATED Contacts import pipeline (services/crm/contactImportService.js), which is
// intentionally separate from services/csvImport/csvImportRunner.js (see that file's own header
// comment for why). Covers: .csv AND .xlsx, column mapping, validation errors, duplicate detection
// (mobile/email) with skip/merge/update resolution, and the orphan-company-safety guard.

const DB_URI = process.env.TEST_DB_URI;
const RUN = !!DB_URI;
const maybeTest = RUN ? test : test.skip;

let Contact, Company, ContactImportLog, importService, categoryService;

before(async () => {
  if (!RUN) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  Contact = require('../../models/crm/contactModel');
  Company = require('../../models/crm/companyModel');
  ContactImportLog = require('../../models/crm/contactImportLogModel');
  importService = require('../../services/crm/contactImportService');
  categoryService = require('../../services/crm/contactCategoryService');
  await Contact.init();
  await Company.init();
  await categoryService.listCategories(); // seed the default category list once
});

after(async () => {
  if (!RUN) return;
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  if (!RUN) return;
  await Promise.all([Contact.deleteMany({}), Company.deleteMany({}), ContactImportLog.deleteMany({})]);
});

const MAPPING = { nameEn: 'NameEN', company: 'Company', category: 'Category', mobile: 'Mobile', email: 'Email', governorate: 'Governorate', leadSource: 'LeadSource', tags: 'Tags' };

async function writeTempCsv(content) {
  const file = path.join(os.tmpdir(), `crm-contact-import-test-${Date.now()}-${Math.random().toString(36).slice(2)}.csv`);
  await fs.writeFile(file, Buffer.from(content, 'utf8'));
  return { path: file, originalname: 'contacts.csv' };
}

async function writeTempXlsx(rows) {
  const ws = xlsx.utils.json_to_sheet(rows);
  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb, ws, 'Contacts');
  const file = path.join(os.tmpdir(), `crm-contact-import-test-${Date.now()}-${Math.random().toString(36).slice(2)}.xlsx`);
  xlsx.writeFile(wb, file);
  return { path: file, originalname: 'contacts.xlsx' };
}

const THREE_CONTACTS_CSV =
  'NameEN,Company,Category,Mobile,Email,Governorate,LeadSource,Tags\n' +
  'Ahmed Samir,Delta Solar Partners,Client,01011111111,ahmed@example.com,Giza,Referral,"VIP, Rooftop"\n' +
  'Mona Khaled,Delta Solar Partners,Supplier,01022222222,mona@example.com,Cairo,Website,\n' +
  'عمر حسن,,Prospect,01033333333,,Fayoum,Event,\n';

maybeTest('suggestMapping: guesses the column mapping from common header spellings', () => {
  const mapping = importService.suggestMapping(['Name', 'Company Name', 'Mobile Number', 'Email Address', 'Governorate']);
  assert.equal(mapping.nameEn, 'Name');
  assert.equal(mapping.company, 'Company Name');
  assert.equal(mapping.mobile, 'Mobile Number');
  assert.equal(mapping.email, 'Email Address');
  assert.equal(mapping.governorate, 'Governorate');
  assert.equal(mapping.linkedin, null, 'an unmapped field is reported as null, never guessed wrong');
});

maybeTest('parseFile: reads a .csv file into headers + row objects', async () => {
  const file = await writeTempCsv(THREE_CONTACTS_CSV);
  const { headers, rows } = await importService.parseFile(file);
  assert.deepEqual(headers, ['NameEN', 'Company', 'Category', 'Mobile', 'Email', 'Governorate', 'LeadSource', 'Tags']);
  assert.equal(rows.length, 3);
  await fs.unlink(file.path);
});

maybeTest('parseFile: reads a .xlsx workbook into the SAME shape as a .csv file', async () => {
  const file = await writeTempXlsx([
    { NameEN: 'Ahmed Samir', Mobile: '01011111111', Email: 'ahmed@example.com' },
    { NameEN: 'Mona Khaled', Mobile: '01022222222', Email: 'mona@example.com' },
  ]);
  const { headers, rows } = await importService.parseFile(file);
  assert.ok(headers.includes('NameEN') && headers.includes('Mobile'));
  assert.equal(rows.length, 2);
  assert.equal(rows[0].NameEN, 'Ahmed Samir');
  await fs.unlink(file.path);
});

maybeTest('previewContactImport: a well-formed 3-row file (including an Arabic name and a blank company/email) previews with all 3 valid, no duplicates', async () => {
  const file = await writeTempCsv(THREE_CONTACTS_CSV);
  const result = await importService.previewContactImport(file, MAPPING);
  assert.equal(result.totalRows, 3);
  assert.equal(result.validCount, 3);
  assert.equal(result.invalidCount, 0);
  assert.equal(result.duplicateCount, 0);
  await fs.unlink(file.path);
});

maybeTest('previewContactImport: flags a missing name, a bad email and a bad phone format with row/column errors', async () => {
  const csv = 'NameEN,Mobile,Email\n,01011111111,ahmed@example.com\nHas Name,not-a-phone,\nAnother Name,,bad-email\n';
  const file = await writeTempCsv(csv);
  const result = await importService.previewContactImport(file, { nameEn: 'NameEN', mobile: 'Mobile', email: 'Email' });
  assert.equal(result.invalidCount, 3);
  assert.ok(result.errors[0].errors.some(e => /[Nn]ame/.test(e.message)));
  assert.ok(result.errors[1].errors.some(e => /mobile/i.test(e.message)));
  assert.ok(result.errors[2].errors.some(e => /email/i.test(e.message)));
  await fs.unlink(file.path);
});

maybeTest('previewContactImport: an unknown Category or Governorate is rejected with the current valid list in the message', async () => {
  const csv = 'NameEN,Mobile,Category,Governorate\nTest,01011111111,Not A Category,Atlantis\n';
  const file = await writeTempCsv(csv);
  const result = await importService.previewContactImport(file, { nameEn: 'NameEN', mobile: 'Mobile', category: 'Category', governorate: 'Governorate' });
  assert.equal(result.invalidCount, 1);
  const cols = result.errors[0].errors.map(e => e.column);
  assert.ok(cols.includes('Category'));
  assert.ok(cols.includes('Governorate'));
  await fs.unlink(file.path);
});

maybeTest('previewContactImport: detects a duplicate against an EXISTING contact (by mobile) without writing anything', async () => {
  await Contact.create({ nameEn: 'Already Here', mobileE164: '+201011111111' });
  const file = await writeTempCsv(THREE_CONTACTS_CSV);
  const result = await importService.previewContactImport(file, MAPPING);
  assert.equal(result.duplicateCount, 1);
  assert.equal(result.previewRows[0].duplicate.source, 'existing');
  assert.equal(await Contact.countDocuments({}), 1, 'preview never writes');
  await fs.unlink(file.path);
});

maybeTest('previewContactImport: detects a duplicate WITHIN the same file (two rows, same mobile)', async () => {
  const csv = 'NameEN,Mobile\nFirst Row,01099988877\nSecond Row (same number),01099988877\n';
  const file = await writeTempCsv(csv);
  const result = await importService.previewContactImport(file, { nameEn: 'NameEN', mobile: 'Mobile' });
  assert.equal(result.duplicateCount, 1);
  assert.equal(result.previewRows[1].duplicate.source, 'row');
  await fs.unlink(file.path);
});

// ===================== Commit: create, company dedup, duplicate resolution =====================

maybeTest('commitContactImport: creates exactly 3 contacts; "Delta Solar Partners" is linked to ONE company record, not two', async () => {
  const file = await writeTempCsv(THREE_CONTACTS_CSV);
  const { created, updated, skipped, failed } = await importService.commitContactImport(file, MAPPING, { duplicateResolution: 'skip' });
  assert.equal(created.length, 3);
  assert.equal(updated.length, 0);
  assert.equal(skipped.length, 0);
  assert.equal(failed.length, 0);
  assert.equal(await Contact.countDocuments({}), 3);
  assert.equal(await Company.countDocuments({}), 1);
  const ahmed = await Contact.findOne({ mobileE164: '+201011111111' });
  assert.equal(ahmed.category, 'client');
  assert.deepEqual(ahmed.tags, ['VIP', 'Rooftop']);
  await fs.unlink(file.path);

  const log = await ContactImportLog.findOne({});
  assert.equal(log.createdCount, 3);
  assert.equal(log.totalRows, 3);
});

maybeTest('commitContactImport ("skip"): a row duplicating an existing contact is skipped, nothing overwritten', async () => {
  const original = await Contact.create({ nameEn: 'Original Name', mobileE164: '+201011111111', jobTitle: 'Keep Me' });
  const file = await writeTempCsv(THREE_CONTACTS_CSV);
  const { created, skipped } = await importService.commitContactImport(file, MAPPING, { duplicateResolution: 'skip' });
  assert.equal(created.length, 2);
  assert.equal(skipped.length, 1);
  const stillOriginal = await Contact.findById(original._id);
  assert.equal(stillOriginal.nameEn, 'Original Name');
  assert.equal(stillOriginal.jobTitle, 'Keep Me');
  await fs.unlink(file.path);
});

maybeTest('commitContactImport ("update"): a row duplicating an existing contact OVERWRITES every mapped field', async () => {
  const original = await Contact.create({ nameEn: 'Old Name', mobileE164: '+201011111111', jobTitle: 'Old Title', category: 'other' });
  const file = await writeTempCsv(THREE_CONTACTS_CSV);
  const { created, updated } = await importService.commitContactImport(file, MAPPING, { duplicateResolution: 'update' });
  assert.equal(created.length, 2);
  assert.equal(updated.length, 1);
  const refreshed = await Contact.findById(original._id);
  assert.equal(refreshed.nameEn, 'Ahmed Samir');
  assert.equal(refreshed.category, 'client');
  await fs.unlink(file.path);
});

maybeTest('commitContactImport ("merge"): only fills fields that are currently EMPTY - existing good data is never overwritten', async () => {
  const original = await Contact.create({ nameEn: 'Keep This Name', mobileE164: '+201011111111', jobTitle: null });
  const file = await writeTempCsv(THREE_CONTACTS_CSV);
  const { updated } = await importService.commitContactImport(file, MAPPING, { duplicateResolution: 'merge' });
  assert.equal(updated.length, 1);
  const refreshed = await Contact.findById(original._id);
  assert.equal(refreshed.nameEn, 'Keep This Name', 'name already set - merge never overwrites it');
  assert.equal(refreshed.category, 'client', 'category was empty - merge fills it in');
  await fs.unlink(file.path);
});

// ===================== Per-row duplicate-resolution override (gap-fill, 23 Dec 2026) =====================
//
// Independent review (23 Dec 2026): previewContactImport no longer accepts duplicateResolution/
// overrides or returns a per-row `resolution` field - the wizard never sent them on the initial
// preview call (nothing to override before a preview exists), so two tests that exercised that
// dead parameter were removed here. Preview-time duplicate detection (which rows ARE duplicates)
// is unaffected and still fully covered above; the one place resolution must be correct - commit -
// is covered by the test below, unchanged.

maybeTest('commitContactImport: a per-row override applies ONLY to that row - every other duplicate row still uses the global default', async () => {
  const ahmed = await Contact.create({ nameEn: 'Old Ahmed', mobileE164: '+201011111111', jobTitle: 'Old Title' });
  const mona = await Contact.create({ nameEn: 'Old Mona', mobileE164: '+201022222222', jobTitle: 'Old Title' });
  const file = await writeTempCsv(THREE_CONTACTS_CSV);
  // Global default is 'skip' - row 2 (Ahmed, line 2) is overridden to 'update'; row 3 (Mona) is not,
  // so it must still be skipped exactly like without any override at all.
  const { created, updated, skipped } = await importService.commitContactImport(file, MAPPING, { duplicateResolution: 'skip', overrides: { 2: 'update' } });
  assert.equal(created.length, 1, 'only the third row (عمر حسن, no duplicate) is created');
  assert.equal(updated.length, 1);
  assert.equal(skipped.length, 1);

  const refreshedAhmed = await Contact.findById(ahmed._id);
  assert.equal(refreshedAhmed.nameEn, 'Ahmed Samir', 'row 2 was overridden to update - it IS overwritten');

  const refreshedMona = await Contact.findById(mona._id);
  assert.equal(refreshedMona.nameEn, 'Old Mona', 'row 3 had no override - the global "skip" default still applies');

  const log = await ContactImportLog.findOne({});
  assert.equal(log.duplicateResolution, 'skip', 'the log keeps recording the GLOBAL choice');
  assert.equal(log.overrideCount, 1, 'exactly one duplicate row used a per-row override');
});

maybeTest('commitContactImport: overrides keyed by a row with NO duplicate are simply ignored (nothing to override)', async () => {
  const file = await writeTempCsv(THREE_CONTACTS_CSV);
  const { created, failed } = await importService.commitContactImport(file, MAPPING, { duplicateResolution: 'skip', overrides: { 2: 'update' } });
  assert.equal(created.length, 3, 'no pre-existing contacts at all - every row is a fresh create regardless of the override map');
  assert.equal(failed.length, 0);
});

maybeTest('commitContactImport: a REJECTED duplicateResolution value (not one of skip/merge/update) is refused up front, exactly as before this change', async () => {
  const file = await writeTempCsv(THREE_CONTACTS_CSV);
  await assert.rejects(() => importService.commitContactImport(file, MAPPING, { duplicateResolution: 'destroy-everything' }), /Invalid duplicate-resolution/);
  await fs.unlink(file.path);
});

maybeTest('commitContactImport: a row that repeats a mobile number WITHIN the file merges into the row written just before it (chained, like the Lead CSV importer)', async () => {
  const csv = 'NameEN,Mobile,JobTitle\nFirst Contact,01099988877,Buyer\nSecond Contact (same number),01099988877,Senior Buyer\n';
  const file = await writeTempCsv(csv);
  const { created, updated } = await importService.commitContactImport(file, { nameEn: 'NameEN', mobile: 'Mobile', jobTitle: 'JobTitle' }, { duplicateResolution: 'update' });
  assert.equal(created.length, 1);
  assert.equal(updated.length, 1);
  assert.equal(await Contact.countDocuments({ mobileE164: '+201099988877' }), 1);
  const only = await Contact.findOne({ mobileE164: '+201099988877' });
  assert.equal(only.jobTitle, 'Senior Buyer');
  await fs.unlink(file.path);
});

maybeTest('commitContactImport: an invalid row is reported as failed; valid rows in the same file still import (partial success is normal)', async () => {
  const csv = 'NameEN,Mobile\nGood Row,01011111111\n,not-a-name-or-phone-row\n';
  const file = await writeTempCsv(csv);
  const { created, failed } = await importService.commitContactImport(file, { nameEn: 'NameEN', mobile: 'Mobile' }, { duplicateResolution: 'skip' });
  assert.equal(created.length, 1);
  assert.equal(failed.length, 1);
  await fs.unlink(file.path);
});

maybeTest('commitContactImport: never leaves an orphan Company when the Contact write for that row fails', async () => {
  const file = await writeTempCsv('NameEN,Company,Mobile\nWill Fail,Brand New Orphan Co,01011111111\n');
  const ContactModel = Contact;
  const originalCreate = ContactModel.create;
  ContactModel.create = async () => {
    throw new Error('simulated contact write failure');
  };
  try {
    const { created, failed } = await importService.commitContactImport(file, { nameEn: 'NameEN', company: 'Company', mobile: 'Mobile' }, { duplicateResolution: 'skip' });
    assert.equal(created.length, 0);
    assert.equal(failed.length, 1);
  } finally {
    ContactModel.create = originalCreate;
  }
  assert.equal(await Company.countDocuments({ name: 'Brand New Orphan Co' }), 0, 'the company this row created must be cleaned up, not left orphaned');
  await fs.unlink(file.path);
});

maybeTest('importHistory: a completed commit is recorded (added/updated/rejected), a preview never is', async () => {
  const file1 = await writeTempCsv(THREE_CONTACTS_CSV);
  await importService.previewContactImport(file1, MAPPING);
  await fs.unlink(file1.path);
  assert.equal(await ContactImportLog.countDocuments({}), 0, 'preview writes no log entry');

  const file2 = await writeTempCsv(THREE_CONTACTS_CSV);
  await importService.commitContactImport(file2, MAPPING, { duplicateResolution: 'skip', fileName: 'contacts.csv' });
  await fs.unlink(file2.path);

  const history = await importService.importHistory();
  assert.equal(history.length, 1);
  assert.equal(history[0].createdCount, 3);
  assert.equal(history[0].fileName, 'contacts.csv');
});
