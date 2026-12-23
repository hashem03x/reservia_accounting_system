const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const ExcelJS = require('exceljs');

// Reservia CRM Contacts tab - gap-fill (23 Dec 2026): the .xlsx import template with real Excel
// dropdown validation and LIVE category/governorate/lead-source lists
// (services/crm/contactImportService.js#buildContactImportXlsxTemplate). The .csv template
// (controller/import/crmContactImportController.js#sampleCrmContacts) is untouched - not re-tested
// here, see test/import/csvImport.test.js / the existing contactImport.test.js coverage for that.

const DB_URI = process.env.TEST_DB_URI;
const RUN = !!DB_URI;
const maybeTest = RUN ? test : test.skip;

let ContactCategory, categoryService, buildContactImportXlsxTemplate, schema;

before(async () => {
  if (!RUN) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  ContactCategory = require('../../models/crm/contactCategoryModel');
  categoryService = require('../../services/crm/contactCategoryService');
  ({ buildContactImportXlsxTemplate } = require('../../services/crm/contactImportService'));
  schema = require('../../utils/validators/import/crmContactImportSchema');
});

after(async () => {
  if (!RUN) return;
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  if (!RUN) return;
  await ContactCategory.deleteMany({});
});

/** Loads the generated buffer back through exceljs - the only reliable way to assert on real OOXML
 * structure (headers, hidden sheet, dropdown ranges/formulae) rather than trusting our own writer. */
async function loadTemplate() {
  const buffer = await buildContactImportXlsxTemplate();
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  return workbook;
}

maybeTest('buildContactImportXlsxTemplate: the Contacts sheet has the SAME headers (and order) as the existing .csv template, plus the example row', async () => {
  const workbook = await loadTemplate();
  const sheet = workbook.getWorksheet('Contacts');
  assert.ok(sheet, 'a "Contacts" sheet must exist');
  const headerRow = sheet.getRow(1).values.slice(1); // exceljs 1-indexes row.values, [0] is always empty
  assert.deepEqual(headerRow, schema.headers);
  const exampleRow = sheet.getRow(2).values.slice(1);
  assert.deepEqual(exampleRow, schema.exampleRow);
});

maybeTest('buildContactImportXlsxTemplate: Category/Governorate/LeadSource each get a real "list" data validation, pointed at the hidden Lists sheet', async () => {
  const workbook = await loadTemplate();
  const sheet = workbook.getWorksheet('Contacts');
  const listsSheet = workbook.getWorksheet('Lists');
  assert.ok(listsSheet, 'a "Lists" sheet must exist to back the dropdowns');
  assert.equal(listsSheet.state, 'hidden', 'the backing list sheet is hidden, not deleted or left visible');

  for (const header of ['Category', 'Governorate', 'LeadSource']) {
    const colIndex = schema.headers.indexOf(header) + 1;
    const colLetter = sheet.getColumn(colIndex).letter;
    const validation = sheet.dataValidations.find(`${colLetter}2`);
    assert.ok(validation, `column ${header} (${colLetter}) must have a data validation on its first data row`);
    assert.equal(validation.type, 'list');
    assert.match(validation.formulae[0], /^Lists!\$[A-Z]+\$\d+:\$[A-Z]+\$\d+$/, 'points at a range on the Lists sheet, never an inline hardcoded string list');
  }

  // A column with no fixed vocabulary (e.g. Website) never gets a validation at all.
  const websiteCol = sheet.getColumn(schema.headers.indexOf('Website') + 1).letter;
  assert.equal(sheet.dataValidations.find(`${websiteCol}2`), undefined);
});

maybeTest('buildContactImportXlsxTemplate: the Category dropdown is the LIVE, active-only category list - a newly added category appears, a retired one does not', async () => {
  const before1 = await loadTemplate();
  const listsBefore = before1.getWorksheet('Lists');
  const namesBefore = [];
  for (let r = 2; listsBefore.getCell(r, 1).value; r += 1) namesBefore.push(listsBefore.getCell(r, 1).value);
  assert.ok(namesBefore.includes('Client'), 'the seeded default list must already be live');

  const created = await categoryService.createCategory({ labelEn: 'Brand New Template Category' });
  const media = (await categoryService.listCategories()).find(c => c.key === 'media');
  await categoryService.updateCategory(media._id, { active: false });

  const after1 = await loadTemplate();
  const listsAfter = after1.getWorksheet('Lists');
  const namesAfter = [];
  for (let r = 2; listsAfter.getCell(r, 1).value; r += 1) namesAfter.push(listsAfter.getCell(r, 1).value);
  assert.ok(namesAfter.includes(created.labelEn), 'a category added AFTER the first download appears in a fresh one');
  assert.ok(!namesAfter.includes('Media'), 'a retired category is no longer offered in the dropdown');
});

maybeTest('buildContactImportXlsxTemplate: the Governorate/LeadSource dropdowns mirror the SAME single-source-of-truth constants the live import validator checks rows against', async () => {
  const { GOVERNORATE_NAMES_EN } = require('../../utils/crm/constants');
  const { CONTACT_LEAD_SOURCES } = require('../../utils/crm/contactConstants');
  const workbook = await loadTemplate();
  const listsSheet = workbook.getWorksheet('Lists');

  const governorates = [];
  for (let r = 2; listsSheet.getCell(r, 2).value; r += 1) governorates.push(listsSheet.getCell(r, 2).value);
  assert.deepEqual(governorates, GOVERNORATE_NAMES_EN);

  const leadSources = [];
  for (let r = 2; listsSheet.getCell(r, 3).value; r += 1) leadSources.push(listsSheet.getCell(r, 3).value);
  assert.deepEqual(leadSources, CONTACT_LEAD_SOURCES);
});
