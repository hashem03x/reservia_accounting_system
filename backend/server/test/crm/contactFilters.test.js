const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { Writable } = require('stream');

// Reservia CRM Contacts tab - gap-fill (23 Dec 2026): search/filter breadth. Extends
// controller/crm/contactController.js#getContacts / #exportContacts with explicit `mobile`,
// `email` and `city` filter params (CONTAINS semantics, never added to the model's own $text index
// - see that controller's own header comment for why). Exercises the REAL exported controller
// functions directly (a lightweight fake req/res, no Express/supertest needed - getContacts just
// needs {query, crmRole} and a res.status().json() to capture; exportContacts needs a writable
// stream for the piped CSV).

const DB_URI = process.env.TEST_DB_URI;
const RUN = !!DB_URI;
const maybeTest = RUN ? test : test.skip;

let Contact, contactController;

before(async () => {
  if (!RUN) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  require('../../models/userModel');
  require('../../models/crm/companyModel');
  Contact = require('../../models/crm/contactModel');
  contactController = require('../../controller/crm/contactController');
  await Contact.init();
});

after(async () => {
  if (!RUN) return;
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  if (!RUN) return;
  await Contact.deleteMany({});
});

/** Calls a (req,res,next)-shaped controller export directly and resolves with the JSON body it sent. */
function callJsonHandler(handler, query) {
  return new Promise((resolve, reject) => {
    const req = { query: { ...query }, crmRole: 'sales', headers: {} };
    const res = { status: () => ({ json: payload => resolve(payload) }) };
    const next = err => reject(err);
    Promise.resolve(handler(req, res, next)).catch(reject);
  });
}

/** Calls exportContacts (CSV, piped to a writable stream) and resolves with the full CSV text, or
 * rejects with whatever error object `next` received (ApiError, e.g. "No contacts match"). */
function callCsvHandler(handler, query) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const res = new Writable({ write(chunk, enc, cb) { chunks.push(Buffer.from(chunk)); cb(); } });
    res.setHeader = () => {};
    res.on('finish', () => resolve(Buffer.concat(chunks).toString('utf8')));
    const req = { query: { ...query }, crmRole: 'md' };
    const next = err => reject(err);
    Promise.resolve(handler(req, res, next)).catch(reject);
  });
}

maybeTest('getContacts: `mobile` filter matches regardless of how the number is typed (local 0-prefix, +20, bare digits, or a trailing fragment)', async () => {
  await Contact.create([
    { nameEn: 'Ahmed', mobileE164: '+201012345678' },
    { nameEn: 'Mona', mobileE164: '+201198765432' },
  ]);

  for (const typed of ['01012345678', '+201012345678', '201012345678', '1012345678', '5678']) {
    // eslint-disable-next-line no-await-in-loop
    const body = await callJsonHandler(contactController.getContacts, { mobile: typed });
    assert.equal(body.data.length, 1, `expected exactly one match for "${typed}"`);
    assert.equal(body.data[0].nameEn, 'Ahmed');
  }
});

maybeTest('getContacts: `mobile` filter with no digits at all matches nothing (never silently returns every contact)', async () => {
  await Contact.create({ nameEn: 'Ahmed', mobileE164: '+201012345678' });
  const body = await callJsonHandler(contactController.getContacts, { mobile: 'abc' });
  assert.equal(body.data.length, 0);
});

maybeTest('getContacts: `email` filter is a case-insensitive CONTAINS match', async () => {
  await Contact.create([
    { nameEn: 'Ahmed', email: 'ahmed.samir@delta-solar.com' },
    { nameEn: 'Mona', email: 'mona@example.com' },
  ]);
  const byFragment = await callJsonHandler(contactController.getContacts, { email: 'delta-solar' });
  assert.equal(byFragment.data.length, 1);
  assert.equal(byFragment.data[0].nameEn, 'Ahmed');

  const byCase = await callJsonHandler(contactController.getContacts, { email: 'MONA@EXAMPLE' });
  assert.equal(byCase.data.length, 1);
  assert.equal(byCase.data[0].nameEn, 'Mona');
});

maybeTest('getContacts: `city` filter is a case-insensitive CONTAINS match (city has no controlled vocabulary, unlike governorate)', async () => {
  await Contact.create([
    { nameEn: 'Ahmed', city: 'New Cairo' },
    { nameEn: 'Mona', city: 'Alexandria' },
  ]);
  const body = await callJsonHandler(contactController.getContacts, { city: 'cairo' });
  assert.equal(body.data.length, 1);
  assert.equal(body.data[0].nameEn, 'Ahmed');
});

maybeTest('getContacts: a regex special character in the filter value is treated literally, never as a broken/injected pattern', async () => {
  await Contact.create({ nameEn: 'Weird Email', email: 'a+test@example.com' });
  const body = await callJsonHandler(contactController.getContacts, { email: 'a+test' });
  assert.equal(body.data.length, 1);
});

maybeTest('exportContacts: the `mobile`/`email`/`city` filters narrow the exported CSV the same way they narrow the grid', async () => {
  await Contact.create([
    { nameEn: 'Ahmed', mobileE164: '+201012345678', email: 'ahmed@delta-solar.com', city: 'Cairo' },
    { nameEn: 'Mona', mobileE164: '+201198765432', email: 'mona@example.com', city: 'Alexandria' },
  ]);
  const csv = await callCsvHandler(contactController.exportContacts, { mobile: '01012345678', columns: 'NameEN' });
  assert.match(csv, /Ahmed/);
  assert.doesNotMatch(csv, /Mona/);
});
