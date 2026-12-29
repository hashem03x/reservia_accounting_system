const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');
const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');

// Included / Optional / Excluded lines: what the documents print and what the ERP receives, through the
// real routes (LOCAL Mongo, TEST_DB_URI).

const DB_URI = process.env.TEST_DB_URI;
const maybeTest = DB_URI ? test : test.skip;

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

let server, baseUrl, User, CommercialRevision, CommercialProject, Lead, team;
const REGION = 'Cairo - 10th of Ramadan';
const PV = { kWp: 30, pvModuleModel: 'JKM475M-7RL3', structureType: 'Hangar Roof', acLengthM: 20, annualConsumptionKwh: 60000 };
const NOTE = 'Optional items are not included in the base proposal price unless explicitly selected and agreed.';
const NEW_SECTIONS = ['Optional Items & Separate Pricing', 'Commercial Summary', 'Excluded Scope', NOTE];

const raw = (method, url, { user, body } = {}) => fetch(`${baseUrl}/api/v1/commercial${url}`, { method, headers: { ...(user ? { 'x-test-user': String(user._id) } : {}), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
async function api(method, url, opts) {
  const res = await raw(method, url, opts);
  const json = await res.json();
  return { status: res.status, body: json, data: json.data, text: JSON.stringify(json) };
}
async function ok(promise) {
  const r = await promise;
  assert.ok(r.status < 300, r.text);
  return r.data;
}
let seq = 0;
async function makeUser(name, role) {
  seq += 1;
  return User.create({ name, email: `u${seq}@reservia.test`, password: 'x', role: 'operator', type: 'online', systemMemberships: [{ system: 'COMMERCIAL', role, isActive: true }] });
}
const customerFor = () => User.create({ name: `Customer ${++seq}`, phone: `0100000${String(seq).padStart(4, '0')}`, role: 'user', type: 'offline', isOffline: true });
const stored = id => CommercialRevision.findById(id).lean();
const cents = n => Math.round(n * 100) / 100;
const byName = (revision, name) => revision.boqLines.find(l => l.component === name);
const includedSum = (revision, key) => cents(revision.boqLines.filter(l => !l.classification).reduce((s, l) => s + (l[key] || 0), 0));
const classify = (id, component, classification, query = '') => api('PATCH', `/revisions/${id}/boq-lines/${encodeURIComponent(component)}/classification${query}`, { user: team.md, body: { classification } });
const view = (id, user = team.md) => ok(api('GET', `/revisions/${id}`, { user }));

/** The text a customer (or internal) copy prints, caught at the PDF writer. */
async function pdfText(url) {
  const seen = [];
  const orig = PDFDocument.prototype.text;
  PDFDocument.prototype.text = function (t, ...rest) { if (t != null) seen.push(String(t)); return orig.call(this, t, ...rest); };
  try {
    const res = await raw('GET', url, { user: team.md });
    assert.equal(res.status, 200, await res.clone().text());
    await res.arrayBuffer();
  } finally {
    PDFDocument.prototype.text = orig;
  }
  return seen.join(' | ');
}
const preview = (id, copy = 'customer') => pdfText(`/proposals/revision/${id}/preview?copy=${copy}`);
const money = v => Math.round(v).toLocaleString('en-US');

const LINES = [
  { component: 'Solar light 60 W', section: 'lights', unit: 'pc', qty: 10, unitPrice: 9137, supplierNameTyped: 'Nile Lights' },
  { component: 'Pole 8 m', section: 'poles', unit: 'pc', qty: 10, unitPrice: 4211, supplierNameTyped: 'Delta Poles', customerDescription: 'Steel pole, 8 m' },
  { component: 'Crane hire', section: 'transport', unit: 'day', qty: 2, unitPrice: 7373, supplierNameTyped: 'Cranes Co', customerDescription: 'Crane for erection', internalNote: 'SECRETNOTE' },
];

async function basicRevision() {
  const customer = await customerFor();
  const body = { startMode: 'basic', name: 'Yard lights', customer: customer._id, region: REGION, category: 'Solar Lighting', oneLineScope: 'Yard lights', owner: team.sales._id, crmLead: { channel: 'phone', source: 'Referral' } };
  const { project } = await ok(api('POST', '/projects', { user: team.md, body }));
  let revision;
  for (const line of LINES) revision = await ok(api('POST', `/projects/${project._id}/manual-lines`, { user: team.md, body: line }));
  return { project, id: revision._id, revision };
}

async function sheetRows(id, user = team.md) {
  const res = await raw('GET', `/revisions/${id}/boq-export?format=xlsx`, { user });
  assert.equal(res.status, 200);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(Buffer.from(await res.arrayBuffer()));
  const rows = name => {
    const out = [];
    book.getWorksheet(name).eachRow(r => out.push(r.values.slice(1).map(v => v ?? '')));
    return out;
  };
  const boq = book.getWorksheet('BOQ');
  const header = boq.getRow(4).values.slice(1);
  const cell = (label, column) => {
    let found = null;
    boq.eachRow(r => { if (r.getCell(1).value === label) found = r.getCell(header.indexOf(column) + 1).value; });
    return found;
  };
  return { header, cell, boq: rows('BOQ'), summary: rows('Summary').map(r => r.join(' | ')) };
}

before(async () => {
  if (!DB_URI) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  CommercialRevision = require('../../models/commercial/commercialRevisionModel');
  require('../../models/inventory/productModel');
  require('../../models/categoryModel');
  CommercialProject = require('../../models/commercial/commercialProjectModel');
  Lead = require('../../models/crm/leadModel');
  await User.init();
  const express = require('express');
  const app = express();
  app.use(express.json());
  for (const [path, router] of [['projects', 'projectRoute'], ['revisions', 'revisionRoute'], ['approvals', 'approvalRoute'], ['proposals', 'proposalRoute']]) app.use(`/api/v1/commercial/${path}`, require(`../../routes/commercial/${router}`));
  app.use(require('../../middleware/errorMiddleware'));
  server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const log = console.log;
  console.log = () => {};
  try {
    await require('../../scripts/seedCommercialMaterials').seedCommercialMaterials({ dryRun: false, connect: false });
  } finally {
    console.log = log;
  }
  team = { md: await makeUser('Md', 'md'), cd: await makeUser('Cd', 'commercial_director'), bdm: await makeUser('Bdm', 'bdm'), tech: await makeUser('Tech', 'technical'), sales: await makeUser('Sales', 'sales'), proc: await makeUser('Proc', 'procurement') };
});

after(async () => {
  if (!DB_URI) return;
  await new Promise(r => server.close(r));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

maybeTest('all lines included: documents carry no new section, and an explicit "included" changes nothing', async () => {
  const { id, revision } = await basicRevision();
  const text = await preview(id);
  for (const s of NEW_SECTIONS) assert.ok(!text.includes(s), s);
  await ok(classify(id, 'Pole 8 m', 'included'));
  const same = await view(id);
  assert.equal(same.pricing.netExclVat, revision.pricing.netExclVat);
  assert.equal(same.offerTotals, undefined);
  const x = await sheetRows(id);
  assert.ok(x.header.includes('Classification'));
  assert.ok(!x.boq.some(r => ['OPTIONAL TOTAL', 'TOTAL WITH ALL OPTIONS', 'EXCLUDED (in no total)'].includes(r[0])));
  assert.ok(!x.summary.some(l => l.startsWith('Offer totals')));
  const breakdown = await ok(api('GET', `/revisions/${id}/pricing-breakdown`, { user: team.md }));
  assert.equal(breakdown.totals.optional, undefined);
});

maybeTest('mixed offer: recalculation and new revision keep it; PDF, export and breakdown reconcile', async () => {
  const { id, revision: all } = await basicRevision();
  await ok(classify(id, 'Pole 8 m', 'optional'));
  await ok(classify(id, 'Crane hire', 'optional'));
  await ok(classify(id, 'Crane hire', 'excluded'));
  let revision = await view(id);
  const pole = byName(revision, 'Pole 8 m');
  assert.equal(byName(revision, 'Crane hire').lineSellingTotal ?? null, null);
  assert.ok(revision.pricing.netExclVat < all.pricing.netExclVat);
  assert.equal(revision.offerTotals.optional.netExclVat, cents(pole.lineSellingTotal));
  assert.equal(revision.boqTotal, includedSum(revision, 'total'));

  revision = await ok(api('PATCH', `/revisions/${id}`, { user: team.md, body: { engineeringInput: revision.engineeringInput || {} } }));
  assert.deepEqual(revision.boqLines.map(l => l.classification || 'included'), ['included', 'optional', 'excluded']);

  // A discount on the optional line moves its price only; VAT follows.
  const base = revision.pricing.netExclVat;
  await ok(api('PATCH', `/revisions/${id}/line-pricing`, { user: team.md, body: { lines: [{ component: 'Pole 8 m', discountPct: 0.05 }] } }));
  revision = await view(id);
  assert.equal(revision.pricing.netExclVat, base);
  const t = revision.offerTotals;
  assert.ok(t.optional.netExclVat < pole.lineSellingTotal);
  assert.equal(t.optional.vatAmt, cents(t.optional.netExclVat * revision.pricing.vatPct));
  assert.equal(t.withAllOptions.grossInclVat, cents(revision.pricing.grossInclVat + t.optional.grossInclVat));

  const text = await preview(id);
  for (const s of NEW_SECTIONS) assert.ok(text.includes(s), s);
  for (const s of ['Base Proposal Price', 'Optional Items Total', 'Total with All Optional Items', 'Steel pole, 8 m', 'Crane for erection']) assert.ok(text.includes(s), s);
  for (const v of [base, t.optional.netExclVat, t.withAllOptions.netExclVat, t.withAllOptions.grossInclVat]) assert.ok(text.includes(money(v)), money(v));
  for (const s of ['SECRETNOTE', 'Gross profit', 'COGS', 'GP %', '9,137', '4,211', '7,373', 'Delta Poles']) assert.ok(!text.includes(s), s);
  const internal = await preview(id, 'internal');
  assert.ok(internal.includes('Pole 8 m (Optional)') && internal.includes('Crane hire (Excluded)'));
  assert.ok(internal.includes('BOQ total (cost / net selling, excl. VAT), included lines'));

  const x = await sheetRows(id);
  assert.equal(x.cell('BOQ TOTAL', 'Total Price'), revision.boqTotal);
  assert.equal(x.cell('OPTIONAL TOTAL', 'Total Price'), pole.total);
  assert.equal(x.cell('OPTIONAL TOTAL', 'Price after Discount (final, excl. VAT)'), t.optional.netExclVat);
  assert.equal(x.cell('TOTAL WITH ALL OPTIONS', 'Price after Discount (final, excl. VAT)'), t.withAllOptions.netExclVat);
  assert.equal(x.cell('EXCLUDED (in no total)', 'Total Price'), 14746);
  assert.ok(x.summary.some(l => l.startsWith('With all optional items')));
  const csv = await (await raw('GET', `/revisions/${id}/boq-export?format=csv`, { user: team.md })).text();
  for (const s of ['Classification', 'OPTIONAL TOTAL', 'EXCLUDED (in no total)', 'TOTAL WITH ALL OPTIONS']) assert.ok(csv.includes(s), s);
  const scope = await (await raw('GET', `/revisions/${id}/boq-export?format=csv&variant=customer`, { user: team.md })).text();
  if (scope.includes('Scope,Item')) assert.ok(scope.includes('Optional (priced separately)') && scope.includes('Excluded (not offered)') && !scope.includes('4211'));

  const b = await ok(api('GET', `/revisions/${id}/pricing-breakdown`, { user: team.md }));
  assert.ok(Math.abs(b.totals.sellingTotal - revision.pricing.netExclVat) < 0.05);
  assert.ok(Math.abs(b.totals.lineCost - revision.pricing.cogs) < 0.05);
  assert.equal(b.totals.optional.sellingTotal, t.optional.netExclVat);
  assert.equal(b.totals.excluded.lineCost, 14746);
  assert.equal(b.lines.find(l => l.component === 'Crane hire').sellingTotal, null);

  for (const user of [team.tech, team.proc]) {
    const seen = await api('GET', `/revisions/${id}`, { user });
    assert.doesNotMatch(seen.text, /offerTotals|netExclVat|lineSellingTotal":\d/);
    const own = await sheetRows(id, user);
    assert.ok(!own.header.some(h => /Price after|Selling/.test(h)));
    assert.ok(!own.summary.some(l => l.startsWith('Offer totals')));
    if (user === team.proc) assert.ok(!own.boq.some(r => r[0] === 'BOQ TOTAL'));
  }

  // A new line typed as optional, then a new revision: the choices travel with it.
  await ok(api('POST', `/revisions/${id}/manual-lines`, { user: team.md, body: { component: 'Spare battery', section: 'lights', unit: 'pc', qty: 1, unitPrice: 3000, supplierNameTyped: 'Nile Lights', classification: 'optional' } }));
  assert.equal((await view(id)).pricing.netExclVat, base);
  const next = await ok(api('POST', `/revisions/project/${revision.project._id || revision.project}`, { user: team.md, body: { engineeringInput: {} } }));
  assert.deepEqual(next.boqLines.map(l => l.classification || 'included'), ['included', 'optional', 'excluded', 'optional']);
  assert.equal(next.pricing.netExclVat, base);
});

maybeTest('editing a line keeps the classification rules, and a deal with nothing included can not be signed', async () => {
  const { id } = await basicRevision();
  const lineId = async name => String((await stored(id)).manualLines.find(m => m.component === name)._id);
  const edit = async (name, classification) => api('PATCH', `/revisions/${id}/manual-lines/${await lineId(name)}`, { user: team.md, body: { classification } });
  await ok(edit('Crane hire', 'excluded'));
  await ok(edit('Pole 8 m', 'optional'));
  const last = await edit('Solar light 60 W', 'optional');
  assert.equal(last.status, 400);
  assert.match(last.text, /At least one priced line must stay included/);
  await ok(api('DELETE', `/revisions/${id}/manual-lines/${await lineId('Solar light 60 W')}`, { user: team.md }));
  const signed = await api('PATCH', `/approvals/${id}/STAGE1`, { user: team.tech, body: { status: 'Approved', note: '' } });
  assert.equal(signed.status, 400);
  assert.match(signed.text, /no base offer/);
});

test('a battery that is only optional or excluded is not in the system size', () => {
  const { optionCapacity } = require('../../services/commercial/revisionOptions');
  const option = classification => ({ engineeringResult: { designKwp: 10, battery: { usableCapacityKwh: 20 } }, boqLines: [{ component: 'Battery Bank', qty: 2, classification }] });
  assert.deepEqual(['included', undefined, 'optional', 'excluded'].map(c => optionCapacity(option(c)).batteryKwh), [20, 20, null, null]);
});

maybeTest('a revision saved without the field reads, prices and edits as before', async () => {
  const { id, revision } = await basicRevision();
  await CommercialRevision.collection.updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $unset: { 'boqLines.$[].classification': '', 'manualLines.$[].classification': '' } });
  const again = await ok(api('PATCH', `/revisions/${id}`, { user: team.md, body: { engineeringInput: {} } }));
  assert.equal(again.pricing.netExclVat, revision.pricing.netExclVat);
  await ok(classify(id, 'Pole 8 m', 'optional'));
  await ok(classify(id, 'Pole 8 m', 'included'));
  assert.equal((await view(id)).pricing.netExclVat, revision.pricing.netExclVat);
});

maybeTest('engineered PV: optional and excluded generated lines print customer wording only, each option its own', async () => {
  const customer = await customerFor();
  const body = { name: 'PV job', customer: customer._id, country: 'Egypt', region: REGION, category: 'On-Grid C&I', estimatedSize: 30, crmLead: { channel: 'phone', source: 'Referral' } };
  const { project } = await ok(api('POST', '/projects', { user: team.md, body }));
  const id = (await ok(api('POST', `/revisions/project/${project._id}`, { user: team.md, body: { engineeringInput: PV } })))._id;
  // The engine's two placeholder lines have no price: taken off so a customer copy can be produced.
  for (const component of ['AC Cable Lugs', 'DC Circuit Breaker']) await api('PATCH', `/revisions/${id}/generated-lines/${encodeURIComponent(component)}`, { user: team.md, body: { action: 'remove', reason: 'not needed' } });
  const before = await preview(id);
  for (const s of NEW_SECTIONS) assert.ok(!before.includes(s), s);
  await ok(api('POST', `/revisions/${id}/options`, { user: team.md, body: {} }));
  await ok(classify(id, 'Installation', 'optional', '?option=B'));
  await ok(classify(id, 'Transportation', 'excluded', '?option=B'));
  const a = await ok(api('GET', `/revisions/${id}?option=A`, { user: team.md }));
  assert.equal(a.offerTotals, undefined);
  const b = await ok(api('GET', `/revisions/${id}?option=B`, { user: team.md }));
  const text = await preview(id);
  assert.equal(text.split('Optional Items & Separate Pricing').length - 1, 1, 'only option B');
  assert.ok(text.includes('Installation: Installation, testing and commissioning by Reservia crew'));
  assert.ok(text.includes('Transport: Delivery to site'));
  assert.ok(text.includes(money(b.offerTotals.withAllOptions.grossInclVat)));
  for (const s of ['per design kWp', 'Rates matrix', 'Installation labor', 'COGS']) assert.ok(!text.includes(s), s);
});

maybeTest('Won: the issued PDF is frozen, the ERP gets included lines only, the budget balances and a PR on an optional line is refused', async () => {
  const ChartOfAccount = require('../../models/accounting/chartOfAccountModel');
  const Sector = require('../../models/project/sectorModel');
  const PricingConfig = require('../../models/commercial/pricingConfigModel');
  const wonToErp = require('../../services/crm/wonToErpService');
  const { wonGateBlockerFor } = require('../../services/crm/commercialHandoffService');
  const codes = { overhead: 'T-OH', contingency: 'T-CT', salesBonus: 'T-SB', engineeringIncentive: 'T-EI' };
  await ChartOfAccount.create([['T-RM', 'Raw Materials'], ['T-OH', 'Overhead'], ['T-CT', 'Contingency'], ['T-SB', 'Sales Bonus'], ['T-EI', 'Engineering Incentive']].map(([code, name]) => ({ code, name, type: 'cogs' })));
  await PricingConfig.updateMany({}, { $set: { erpCostAccountCodes: codes } });
  await Sector.create({ name: 'Solar Lighting', isActive: true });

  const { project, id } = await basicRevision();
  await ok(classify(id, 'Pole 8 m', 'optional'));
  await ok(classify(id, 'Crane hire', 'excluded'));
  // An excluded line without a price never stands in the way.
  await CommercialRevision.updateOne({ _id: id }, { $set: { 'boqLines.$[l].total': null, 'boqLines.$[l].unitPrice': null } }, { arrayFilters: [{ 'l.component': 'Crane hire' }] });
  for (const [user, stage] of [[team.tech, 'STAGE1'], [team.bdm, 'STAGE2'], [team.cd, 'STAGE2'], [team.md, 'MD']]) await api('PATCH', `/approvals/${id}/${stage}`, { user, body: { status: 'Approved', note: '' } });
  assert.equal((await stored(id)).releaseStatus, 'APPROVED FOR ISSUE');
  const issued = await ok(api('POST', `/proposals/revision/${id}`, { user: team.md }));
  const frozen = await pdfText(`/proposals/${issued._id}/pdf?copy=internal`);
  assert.ok(frozen.includes('Optional Items & Separate Pricing'));

  const lead = await Lead.findById(project.crmLead);
  assert.equal(await wonGateBlockerFor(lead), null);
  await CommercialProject.updateOne({ _id: project._id }, { $set: { outcome: 'Won' } });
  const revision = await stored(id);
  const { erpProject } = await wonToErp.createErpProjectForWonDeal(project._id, { userId: team.md._id });
  assert.equal(erpProject.contractValue, revision.pricing.netExclVat);
  assert.deepEqual(erpProject.dealBoqLines.map(l => l.component), ['Solar light 60 W']);
  assert.equal(erpProject.budgetCheck.balanced, true, JSON.stringify(erpProject.budgetCheck));
  assert.equal(erpProject.budgetCheck.details.budget.cogs, 91370);

  for (const [component, kind] of [['Pole 8 m', /is Optional/], ['Crane hire', /is Excluded/]]) {
    const pr = await api('POST', `/revisions/${id}/boq-lines/${encodeURIComponent(component)}/create-pr`, { user: team.md, body: {} });
    assert.equal(pr.status, 400, pr.text);
    assert.match(pr.body.message, kind);
  }
  assert.equal(await pdfText(`/proposals/${issued._id}/pdf?copy=internal`), frozen);
});
