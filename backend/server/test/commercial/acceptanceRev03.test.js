const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');
const PDFDocument = require('pdfkit');

// DE-CR-CAT-01 Rev 03 acceptance: T-01 to T-26 (section 8), F-01 to F-14 (1.1) and role checks on the
// new endpoints, through the real routes (LOCAL Mongo, TEST_DB_URI). All prices here are test figures.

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

let server, baseUrl, User, CommercialRevision, CommercialProject, Lead, MaterialItem, team;
const REGION = 'Cairo - 10th of Ramadan';
const PV = { kWp: 30, pvModuleModel: 'JKM475M-7RL3', structureType: 'Hangar Roof', acLengthM: 20, annualConsumptionKwh: 60000 };
const keyOf = model => `Test|${model}|`;
const ROAD = { areaType: 'internal_road', lengthM: 1000, widthM: 6, lightingClass: 'P3', poleSpacingM: 35, seaDistanceKm: 200, lightKey: keyOf('L200') };
const JOB47 = { quantityBasis: 'client', clientQty: 47, mountingHeightM: 8, foundationType: 'cast', soil: 'sand', distanceKm: 150, seaDistanceKm: 200, lightKey: keyOf('L200') };
const VILLA = { buildingType: 'Home', people: 6, freeRoofAreaM2: 50, distanceToSeaKm: 20, unitKey: keyOf('H300') };
const HOTEL = { buildingType: 'Hotel', rooms: 100, guestsPerRoom: 2, occupancyPct: 70, freeRoofAreaM2: 500, distanceToSeaKm: 20, roofLoadChecked: true, tankRoomSpaceM: 4, doorWidthM: 1, distanceKm: 150, unitKey: keyOf('C2') };

// ------------------------------------------------------------------ helpers

async function raw(method, url, { user, body } = {}) {
  const form = body instanceof FormData;
  return fetch(`${baseUrl}/api/v1${url}`, { method, headers: { ...(user ? { 'x-test-user': String(user._id) } : {}), ...(form ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : form ? body : JSON.stringify(body) });
}
async function call(method, url, opts) {
  const res = await raw(method, url, opts);
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* binary or csv */ }
  return { status: res.status, body: json, data: json.data, message: json.message, text };
}
const api = (method, url, opts) => call(method, `/commercial${url}`, opts);
async function ok(promise) {
  const r = await promise;
  assert.ok(r.status < 300, `${r.status} ${r.text.slice(0, 600)}`);
  return r.data;
}

let seq = 0;
async function makeUser(name, role) {
  seq += 1;
  return User.create({ name, email: `u${seq}@reservia.test`, password: 'x', role: 'operator', type: 'online', systemMemberships: [{ system: 'COMMERCIAL', role, isActive: true }, { system: 'CRM', role: role === 'md' ? 'md' : 'bdm', isActive: true }] });
}
const customerFor = () => User.create({ name: `Customer ${++seq}`, phone: `0100000${String(seq).padStart(4, '0')}`, role: 'user', type: 'offline', isOffline: true });
const stored = id => CommercialRevision.findById(id).lean();
const getRevision = id => ok(api('GET', `/revisions/${id}`, { user: team.md }));
const getProject = id => ok(api('GET', `/projects/${id}`, { user: team.md }));
const cents = n => Math.round(n * 100) / 100;
const lineOf = (lines, code) => lines.find(l => l.templateCode === code);
const qty = (lines, code) => lineOf(lines, code)?.qty;

async function basicProject(category = 'Solar Lighting', over = {}) {
  const customer = await customerFor();
  const body = { startMode: 'basic', name: `${category} job ${seq}`, customer: customer._id, region: REGION, category, oneLineScope: '47 yard lights', owner: team.sales._id, crmLead: { channel: 'phone', source: 'Referral' }, ...over };
  return (await ok(api('POST', '/projects', { user: team.md, body }))).project;
}
async function engineeringProject(category) {
  const customer = await customerFor();
  // The area gives LI-35 / WI-38 their "from region" distance (55 km).
  const body = { name: `${category} job ${seq}`, customer: customer._id, country: 'Egypt', region: REGION, area: '10th of Ramadan City', category, estimatedSize: category === 'On-Grid C&I' ? 30 : 47, crmLead: { channel: 'phone', source: 'Referral' } };
  return (await ok(api('POST', '/projects', { user: team.md, body }))).project;
}
async function engineered(category, input) {
  const project = await engineeringProject(category);
  let revision = await ok(api('POST', `/revisions/project/${project._id}`, { user: team.md, body: { engineeringInput: input } }));
  if (category === 'On-Grid C&I') {
    // The seeded Price Book has no cable lug or DC breaker price: give them a test price.
    const open = revision.boqLines.filter(l => l.qty !== 0 && l.unitPrice == null);
    if (open.length) revision = await ok(api('PATCH', `/revisions/${revision._id}`, { user: team.md, body: { manualOverrides: Object.fromEntries(open.map(l => [l.component, { qty: l.qty || 1, unitPrice: 100 }])) } }));
  }
  return { project, revision, id: revision._id };
}
const recalc = (id, engineeringInput) => ok(api('PATCH', `/revisions/${id}`, { user: team.md, body: engineeringInput ? { engineeringInput } : {} }));
const addLine = (projectId, line, user = team.md) => api('POST', `/projects/${projectId}/manual-lines`, { user, body: line });
const sign = (user, id, stage) => api('PATCH', `/approvals/${id}/${stage}`, { user, body: { status: 'Approved', note: '' } });
async function signBelowMd(id) {
  await ok(sign(team.tech, id, 'STAGE1'));
  await ok(sign(team.bdm, id, 'STAGE2'));
  await ok(sign(team.cd, id, 'STAGE2'));
}

// 5.5, typed exactly as the table gives it.
const SUPPLIER = 'Zeta Trading Secretco';
const NOTE = 'SECRET-NOTE quote of 12 Dec';
const SEVEN = [
  ['Solar light, all-in-one', 'lights', 'pc', 47, 5700, 'incl', 235000],
  ['Steel pole, 8 m', 'poles', 'pc', 47, 4000, 'not_stated', 188000],
  ['Foundation', 'poles', 'pc', 47, 1500, 'excl', 70500],
  ['Anchor bolt set', 'poles', 'set', 47, 300, 'excl', 14100],
  ['Installation labour', 'labour', 'pc', 47, 500, 'excl', 23500],
  ['Transport', 'transport', 'lot', 1, 17000, 'excl', 17000],
  ['Night test and handover', 'handover', 'lot', 1, 5000, 'excl', 5000],
];
const sevenLines = () => SEVEN.map(([component, section, unit, q, typedUnitCost, vatBasis]) => ({ component, section, unit, qty: q, typedUnitCost, vatBasis, supplierNameTyped: SUPPLIER, internalNote: NOTE, brandModel: component.startsWith('Steel pole') ? 'Acme Pole-8' : undefined }));

async function sevenLineProject() {
  const project = await basicProject();
  const data = await ok(api('POST', `/projects/${project._id}/manual-lines/bulk`, { user: team.md, body: { lines: sevenLines() } }));
  assert.equal(data.added, 7, JSON.stringify(data.rejected));
  return { project, revision: data.revision, id: data.revision._id };
}

/** Every string the customer PDF draws, in order; `page1` holds those drawn before the second page. */
async function customerPdf(id, user = team.md) {
  const seen = [];
  let pages = 0;
  let page1 = null;
  const { text, addPage } = PDFDocument.prototype;
  PDFDocument.prototype.text = function (t, ...rest) { if (t != null) seen.push(String(t)); return text.call(this, t, ...rest); };
  PDFDocument.prototype.addPage = function (...args) { pages += 1; if (pages === 2) page1 = seen.join('\n'); return addPage.apply(this, args); };
  let res;
  try {
    res = await raw('GET', `/commercial/proposals/revision/${id}/preview`, { user });
    const buffer = Buffer.from(await res.arrayBuffer());
    assert.equal(res.status, 200, buffer.toString().slice(0, 600));
    assert.equal(buffer.subarray(0, 4).toString(), '%PDF');
  } finally {
    PDFDocument.prototype.text = text;
    PDFDocument.prototype.addPage = addPage;
  }
  return { parts: seen, text: seen.join('\n'), page1: page1 || seen.join('\n') };
}
const INTERNAL_WORDS = [/\bcosts?\b/i, /gross profit/i, /\bGP\b/, /supplier/i, /Secretco/, /SECRET-NOTE/, /\bManual\b/, /\(manual\)/i, /undefined/, /\bNaN\b/, /\bnull\b/];
function assertClean(text, extra = []) {
  const bad = [...INTERNAL_WORDS, ...extra].filter(rx => rx.test(text)).map(rx => {
    const at = text.search(rx);
    return `${rx} -> "${text.slice(Math.max(0, at - 60), at + 60).replace(/\n/g, ' | ')}"`;
  });
  assert.deepEqual(bad, [], 'the customer copy prints internal wording');
}

let ratesDone = false;
async function enterRates() {
  if (ratesDone) return;
  const { RATE_KEYS } = require('../../utils/commercial/serviceRateKeys');
  const { DISTANCE_BANDS } = require('../../utils/commercial/regions');
  const rates = Object.entries(RATE_KEYS).flatMap(([key, d]) => (d.byBand ? DISTANCE_BANDS.map(band => ({ key, band, value: 100 })) : [{ key, value: 100 }]));
  await ok(api('POST', '/service-rates', { user: team.md, body: { rates, note: 'test figures' } }));
  ratesDone = true;
}
/** Types a test price on every calculated line (BOQ and yearly O&M) that still has none. */
async function priceAll(id) {
  let revision = await getRevision(id);
  const open = [...revision.boqLines.filter(l => l.source !== 'manual'), ...(revision.omBuild?.lines || [])]
    .filter(l => !l.byClient && l.qty !== 0 && l.unitPrice == null);
  for (const l of open) {
    revision = await ok(api('PATCH', `/revisions/${id}/generated-lines/${encodeURIComponent(l.component)}`, { user: team.md, body: { action: 'edit', unitPrice: 100, scopeKey: l.scopeKey || 'main' } }));
  }
  return revision;
}

const ITEMS = [
  ['Solar Light', 'L200', 9000, { lumens: 5600, panelWp: 105, batteryWh: 256, batteryChemistry: 'LiFePO4', heightMinM: 6, heightMaxM: 8, spacingMinM: 25, spacingMaxM: 35 }],
  ['Solar Water Heater', 'H300', 30000, { tankLitres: 300, collectorM2: 4, emptyWeightKg: 100, certificate: 'SHAMCI' }],
  ['Solar Water Heater', 'H150', 20000, { tankLitres: 150, collectorM2: 2, emptyWeightKg: 60 }],
  ['Solar Collector', 'C2', 12000, { collectorM2: 2, emptyWeightKg: 40, certificate: 'Solar Keymark' }],
];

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
  MaterialItem = require('../../models/commercial/materialItemModel');
  await Promise.all([User.init(), Lead.init(), CommercialProject.init()]);
  const express = require('express');
  const app = express();
  app.use(express.json());
  for (const [path, router] of [['projects', 'projectRoute'], ['revisions', 'revisionRoute'], ['approvals', 'approvalRoute'], ['proposals', 'proposalRoute'], ['materials', 'materialRoute'], ['categories', 'categoryRoute'], ['service-rates', 'serviceRatesRoute'], ['pricing-config', 'pricingConfigRoute']]) {
    app.use(`/api/v1/commercial/${path}`, require(`../../routes/commercial/${router}`));
  }
  app.use('/api/v1/crm/leads', require('../../routes/crm/leadRoute'));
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
  team = {
    md: await makeUser('Mdname', 'md'), cd: await makeUser('Cdname', 'commercial_director'), bdm: await makeUser('Bdmname', 'bdm'), tech: await makeUser('Techname', 'technical'),
    sales: await makeUser('Salesname', 'sales'), proc: await makeUser('Procname', 'procurement'), member: await makeUser('Membername', 'member'), mkt: await makeUser('Mktname', 'marketing'),
  };
  for (const [category, model, unitPrice, attrs] of ITEMS) {
    await MaterialItem.create({ key: keyOf(model), category, brand: 'Test', model, unit: 'pc', unitPrice, attrs, sourceWorkbook: 'test', sourceSheet: 'test' });
  }
});

after(async () => {
  if (!DB_URI) return;
  await new Promise(r => server.close(r));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

// ------------------------------------------------------------------ section 8

maybeTest('T-01 a lighting project with basics only and no size saves as Basic with an SLT number', async () => {
  const project = await basicProject();
  assert.match(project.projectCode, /^SLT-\d{6}$/);
  const got = await getProject(project._id);
  assert.equal(got.state.basic, true);
  assert.equal(got.state.stage, 'Basic');
  // No size is supplied; the screen words it "Size to be confirmed" (screen part, not covered by this test).
  assert.equal(got.state.sizeText, null);
  assert.equal(got.estimatedSize?.value ?? null, null);
  assert.equal(got.state.engineeringStatus, 'Not started');
  assert.equal(got.currentRevision, null);
  assert.doesNotMatch(JSON.stringify(got), /NaN/);
  // What the tabs need without a calculation (opening them is a screen matter).
  await ok(api('GET', `/projects/${project._id}/boq-template`, { user: team.md }));
  await ok(api('GET', `/proposals/project/${project._id}`, { user: team.md }));
  const revision = await ok(addLine(project._id, { component: 'First line', section: 'lights', unit: 'pc', qty: 1, unitPrice: 10, ownWork: true }));
  await ok(api('GET', `/proposals/revision/${revision._id}/release-check`, { user: team.md }));
});

maybeTest('T-02 a water heating lead with no kWp saves, in litres per day', async () => {
  const categories = await ok(call('GET', '/crm/leads/categories', { user: team.md }));
  const water = categories.find(c => c.name === 'Solar Water Heating');
  assert.match(`${water.sizeLabelEn} ${water.sizeUnit}`, /litres|L\/day/i);
  assert.doesNotMatch(`${water.sizeLabelEn} ${water.sizeUnit}`, /kwp/i);
  const r = await call('POST', '/crm/leads', { user: team.md, body: { name: 'Water lead', phone: '01055500001', channel: 'phone', source: 'Referral', category: 'Solar Water Heating', sizeValue: 500 } });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.data.category, 'Solar Water Heating');
  assert.equal(r.data.sizeValue, 500);
  assert.equal(r.data.systemSizeKwp ?? null, null);
});

maybeTest('T-03 the seven lines of 5.5 give 553,100.00 / 892,096.77 / 124,893.55 / 1,016,990.32', async () => {
  const { project, revision } = await sevenLineProject();
  assert.deepEqual(revision.boqLines.map(l => cents(l.total)), SEVEN.map(s => s[6]));
  assert.equal(cents(revision.boqLines[0].unitPrice), 5000, '5,700.00 incl. VAT is 5,000.00');
  assert.equal(cents(revision.boqTotal), 553100);
  assert.equal(cents(revision.pricing.cogs), 553100);
  assert.equal(cents(revision.pricing.netExclVat), 892096.77);
  assert.equal(cents(revision.pricing.vatAmt), 124893.55);
  assert.equal(cents(revision.pricing.grossInclVat), 1016990.32);
  assert.equal((await getProject(project._id)).state.stage, 'Ready for pricing');
});

maybeTest('T-04 a line with no cost stops Ready for pricing and the refusal names it', async () => {
  const { project, id } = await sevenLineProject();
  const r = await addLine(project._id, { component: 'Guard rail', section: 'poles', unit: 'pc', qty: 2, ownWork: true });
  assert.ok(r.status < 300, r.text);
  assert.notEqual((await getProject(project._id)).state.stage, 'Ready for pricing');
  const refused = await sign(team.tech, id, 'STAGE1');
  assert.equal(refused.status, 400, refused.text);
  assert.match(refused.message, /Guard rail/);
  const check = await ok(api('GET', `/proposals/revision/${id}/release-check`, { user: team.md }));
  assert.deepEqual(check.unpricedLines.map(l => l.component), ['Guard rail']);
  const preview = await api('GET', `/proposals/revision/${id}/preview`, { user: team.md });
  assert.equal(preview.status, 400, 'no customer draft with an unpriced line');
  assert.match(preview.message, /Guard rail/);
});

maybeTest('T-05 850,000.00 shows GP 34.9% and release waits for the MD', async () => {
  const { id } = await sevenLineProject();
  const revision = await ok(api('PUT', `/revisions/${id}/target-price`, { user: team.md, body: { netExclVat: 850000 } }));
  assert.equal(revision.pricing.netExclVat, 850000);
  assert.equal(Math.round(revision.pricing.grossProfitPct * 1000) / 10, 34.9);
  await signBelowMd(id);
  assert.equal((await stored(id)).releaseStatus, 'NOT RELEASED');
  const issue = await api('POST', `/proposals/revision/${id}`, { user: team.md });
  assert.equal(issue.status, 400, issue.text);
  await ok(sign(team.md, id, 'MD'));
  assert.equal((await stored(id)).releaseStatus, 'APPROVED FOR ISSUE');
  const issued = await api('POST', `/proposals/revision/${id}`, { user: team.md });
  assert.equal(issued.status, 201, issued.text.slice(0, 400));
});

maybeTest('T-05 (5.5 table) at 850,923.08 the team releases without the MD; one piastre less needs the MD', async () => {
  const at = await sevenLineProject();
  const floor = await ok(api('PUT', `/revisions/${at.id}/target-price`, { user: team.md, body: { netExclVat: 850923.08 } }));
  assert.equal(cents(floor.pricing.vatAmt), 119129.23);
  assert.equal(cents(floor.pricing.grossInclVat), 970052.31);
  await signBelowMd(at.id);
  assert.equal((await stored(at.id)).releaseStatus, 'APPROVED FOR ISSUE', 'the 35% floor price itself needs no MD');

  const below = await sevenLineProject();
  await ok(api('PUT', `/revisions/${below.id}/target-price`, { user: team.md, body: { netExclVat: 850923.07 } }));
  await signBelowMd(below.id);
  assert.equal((await stored(below.id)).releaseStatus, 'NOT RELEASED');
});

maybeTest('T-06 changing 47 to 48 after approval resets it and history keeps both, with name and time', async () => {
  const { project, revision, id } = await sevenLineProject();
  await signBelowMd(id);
  assert.equal((await stored(id)).releaseStatus, 'APPROVED FOR ISSUE');
  await ok(api('PATCH', `/revisions/${id}/manual-lines/${revision.boqLines[0].manualLineId}`, { user: team.cd, body: { qty: 48 } }));
  const after = await stored(id);
  assert.equal(after.releaseStatus, 'NOT RELEASED');
  assert.notEqual(after.stage1.status, 'Approved');
  assert.notEqual(after.stage2.status, 'Approved');
  const history = (await getProject(project._id)).editHistory.flatMap(h => h.changes.map(c => ({ ...c, by: h.byName, at: h.at })));
  const change = history.find(c => c.field === 'BOQ line "Solar light, all-in-one" - quantity');
  assert.deepEqual([change.from, change.to, change.by], [47, 48, 'Cdname']);
  assert.ok(!Number.isNaN(Date.parse(change.at)));
});

maybeTest('T-07 a pole saved to the Price Book waits for approval, then saving again offers an update', async () => {
  const { revision, id } = await sevenLineProject();
  const pole = revision.boqLines.find(l => l.component === 'Steel pole, 8 m');
  const save = (body = {}) => api('POST', `/revisions/${id}/manual-lines/${pole.manualLineId}/save-to-price-book`, { user: team.md, body });
  const made = await ok(save());
  assert.equal(made.status, 'created');
  assert.equal(made.item.waitingApproval, true);
  const other = await basicProject();
  const use = () => addLine(other._id, { component: 'Saved pole', section: 'poles', unit: 'pc', qty: 1, materialItemKey: made.item.key });
  const early = await use();
  if (early.status < 300) {
    const line = early.data.boqLines.find(l => l.component === 'Saved pole');
    assert.equal(line.unitPrice ?? null, null, 'an unapproved item must not price a line');
    await ok(api('DELETE', `/revisions/${early.data._id}/manual-lines/${line.manualLineId}`, { user: team.md }));
  }
  await ok(api('PATCH', `/materials/${made.item._id}/approved-for-pricing`, { user: team.md, body: { approved: true } }));
  const used = await ok(use());
  assert.equal(cents(used.boqLines.find(l => l.component === 'Saved pole').unitPrice), 4000);
  const again = await ok(save());
  assert.equal(again.status, 'exists', 'the screen offers "Update price" on this answer');
  assert.equal(await MaterialItem.countDocuments({ brand: 'Acme', model: 'Pole-8' }), 1);
  assert.equal((await ok(save({ updateExisting: true }))).status, 'updated');
  assert.equal(await MaterialItem.countDocuments({ brand: 'Acme', model: 'Pole-8' }), 1);
});

maybeTest('T-08 the customer copy of T-03 is a budget offer and shows no cost, GP, supplier, note or Manual tag', async () => {
  const { id } = await sevenLineProject();
  const pdf = await customerPdf(id);
  const survey = 'This offer is based on the quantities provided by the client. Final design, quantities and price are confirmed after a site survey.';
  assert.ok(pdf.text.replace(/\n/g, ' ').includes(survey), 'the survey text');
  assert.ok(/budget offer/i.test(pdf.page1) && pdf.page1.replace(/\n/g, ' ').includes(survey), 'said on page 1');
  assert.ok(pdf.text.includes('892,096') || pdf.text.includes('892,097'), 'the selling price prints');
  assertClean(pdf.text, [/553,100/, /235,000/, /188,000/, /70,500/, /5,700/, /38(\.0)?%/]);
});

maybeTest('T-09 the road example of 3.4: 30 lights, 8.96 lux, 259 Wh, 0.8 night, 132 Wp, two warnings and power assumed', async () => {
  const { revision } = await engineered('Solar Lighting', ROAD);
  const r = revision.engineeringResult;
  assert.equal(r.qtyByLight, 26);
  assert.equal(r.qtyBySpacing, 30);
  assert.equal(r.quantity, 30);
  assert.equal(r.avgLux, 8.96);
  assert.equal(r.energyWh, 259);
  assert.equal(r.batteryNeededWh, 971);
  assert.equal(r.nightsCovered, 0.8);
  assert.equal(r.panelNeededWp, 132);
  assert.equal(r.powerAssumed, true);
  const codes = revision.engineeringWarnings.map(w => w.code).sort();
  assert.deepEqual(codes, ['nights_below_autonomy', 'panel_below_needed', 'power_assumed']);
  assert.equal(qty(revision.boqLines, 'LB-06'), 30);
});

maybeTest('T-10 client quantity 47 with no area: 47 lights, no lux figure, no error', async () => {
  const input = { quantityBasis: 'client', clientQty: 47, lightKey: keyOf('L200'), seaDistanceKm: 200 };
  const project = await engineeringProject('Solar Lighting');
  const seen = await ok(api('POST', `/projects/${project._id}/engineering/preview`, { user: team.tech, body: { engineeringInput: input } }));
  assert.deepEqual(seen.errors, []);
  const revision = await ok(api('POST', `/revisions/project/${project._id}`, { user: team.tech, body: { engineeringInput: input } }));
  assert.equal(qty(revision.boqLines, 'LB-06'), 47);
  assert.equal(revision.engineeringResult.avgLux, null);
  assert.ok(!revision.engineeringWarnings.some(w => /lux/i.test(w.code)));
});

maybeTest('T-11 engineering added to the T-03 project: same number, new revision, clashes side by side, no typed line lost', async () => {
  await enterRates();
  const { project, id } = await sevenLineProject();
  const first = await stored(id);
  const { pairs } = await ok(api('POST', `/projects/${project._id}/engineering/clashes`, { user: team.tech, body: { engineeringInput: JOB47 } }));
  assert.deepEqual(pairs.map(p => p.section).sort(), ['handover', 'labour', 'lights', 'poles', 'transport']);
  assert.ok(pairs.every(p => p.manual.length && p.generated.length));
  assert.equal(pairs.flatMap(p => p.manual).length, 7);
  const next = await ok(api('POST', `/revisions/project/${project._id}`, { user: team.tech, body: { engineeringInput: JOB47 } }));
  assert.equal((await getProject(project._id)).projectCode, project.projectCode);
  assert.equal(next.revisionNumber, 2);
  const names = next.boqLines.map(l => l.component);
  for (const [component] of SEVEN) assert.ok(names.includes(component), `${component} was lost`);
  assert.ok(next.boqLines.some(l => l.templateCode === 'LB-06'));
  const earlier = await stored(id);
  assert.deepEqual({ lines: earlier.boqLines, pricing: earlier.pricing }, { lines: first.boqLines, pricing: first.pricing });
  const old = await getRevision(id);
  assert.equal(cents(old.pricing.netExclVat), 892096.77);
});

maybeTest('T-12 a lighting scope on a PV project leaves kWp figures, prints two subtotals, counts transport once', async () => {
  await enterRates();
  const { id } = await engineered('On-Grid C&I', PV);
  const alone = await getRevision(id);
  await ok(api('PUT', `/revisions/${id}/scopes/lighting`, { user: team.tech, body: { engineeringInput: JOB47 } }));
  const full = await priceAll(id);
  for (const k of ['designKwp', 'pricePerKwp', 'netPerKwp', 'perKwpExclVat', 'perKwpInclVat']) assert.equal(full.pricing[k], alone.pricing[k], k);
  assert.deepEqual(full.feasibility, alone.feasibility, 'yield and payback');
  assert.deepEqual(full.scopeTotals.map(t => t.key), ['main', 'lighting']);
  assert.equal(cents(full.scopeTotals.reduce((s, t) => s + t.netExclVat, 0)), cents(full.pricing.netExclVat));
  for (const code of ['LB-23', 'LB-30', 'LB-31', 'LB-32']) {
    const line = lineOf(full.boqLines, code);
    assert.deepEqual([line.total, line.zeroCostReason], [0, 'Shared with PV'], code);
  }
  const pdf = await customerPdf(id);
  const money = n => Math.round(n).toLocaleString('en-US');
  for (const t of full.scopeTotals) assert.ok(pdf.text.includes(money(t.netExclVat)), `subtotal of ${t.key} ${money(t.netExclVat)} is printed`);
  assert.ok(pdf.text.includes(money(full.pricing.netExclVat)), 'grand total');
});

maybeTest('T-13 the villa of 4.5: 1 unit, 65.8% with a warning, 400 kg', async () => {
  const { revision } = await engineered('Solar Water Heating', VILLA);
  const r = revision.engineeringResult;
  assert.equal(r.dailyLitres, 300);
  assert.equal(cents(r.dailyHeatKwh), 13.96);
  assert.equal(r.units, 1);
  assert.equal(Math.round(r.solarFractionPct * 10) / 10, 65.8);
  assert.equal(r.filledWeightKg, 400);
  assert.ok(revision.engineeringWarnings.some(w => w.code === 'SOLAR_FRACTION_BELOW_TARGET'));
  assert.equal(qty(revision.boqLines, 'WB-03'), 1);
});

maybeTest('T-14 the hotel of 4.5: 77 collectors, 154 m2, 6,160 L, 60.3%, 97.7 kW backup', async () => {
  const { revision } = await engineered('Solar Water Heating', HOTEL);
  const r = revision.engineeringResult;
  assert.equal(r.dailyLitres, 12600);
  assert.deepEqual([r.collectors, r.collectorAreaM2, r.tankLitres], [77, 154, 6160]);
  assert.equal(Math.round(r.solarFractionPct * 10) / 10, 60.3);
  assert.equal(Math.round(r.backupKw * 10) / 10, 97.7);
});

maybeTest('T-15 central storage at 55 C is refused; the relief valve line needs an engineer and a reason', async () => {
  const project = await engineeringProject('Solar Water Heating');
  const cold = await api('POST', `/revisions/project/${project._id}`, { user: team.tech, body: { engineeringInput: { ...HOTEL, hotC: 55 } } });
  assert.equal(cold.status, 400, cold.text);
  assert.match(cold.message, /hotC|55|60/);
  const revision = await ok(api('POST', `/revisions/project/${project._id}`, { user: team.tech, body: { engineeringInput: HOTEL } }));
  const again = await api('PATCH', `/revisions/${revision._id}`, { user: team.md, body: { engineeringInput: { ...HOTEL, hotC: 55 } } });
  assert.equal(again.status, 400, 'a saved system cannot be moved to 55 C either');
  const valve = lineOf(revision.boqLines, 'WB-08');
  assert.equal(valve.locked, true);
  const patch = (user, body) => api('PATCH', `/revisions/${revision._id}/generated-lines/${encodeURIComponent(valve.component)}`, { user, body });
  assert.equal((await patch(team.tech, { action: 'remove' })).status, 400, 'engineer without a reason');
  assert.equal((await patch(team.cd, { action: 'remove', reason: 'x' })).status, 403, 'not an engineer');
  assert.equal((await patch(team.cd, { action: 'edit', zeroCostReason: 'existing on site' })).status, 403);
  assert.equal((await patch(team.cd, { action: 'edit', unitPrice: 0, zeroCostReason: 'x' })).status, 403);
  const byQty = await api('PATCH', `/revisions/${revision._id}`, { user: team.cd, body: { manualOverrides: { [valve.component]: { qty: 0 } } } });
  const now = lineOf((await getRevision(revision._id)).boqLines, 'WB-08');
  assert.ok(now && now.qty > 0, `a locked line was set to 0 without a reason through manualOverrides (${byQty.status})`);
  const byTechQty = await api('PATCH', `/revisions/${revision._id}`, { user: team.tech, body: { manualOverrides: { [valve.component]: { qty: 0 } } } });
  assert.ok(lineOf((await getRevision(revision._id)).boqLines, 'WB-08').qty > 0, `engineer zeroed the locked line with no reason through manualOverrides (${byTechQty.status})`);
  await ok(patch(team.tech, { action: 'remove', reason: 'existing on site' }));
});

maybeTest('T-16 no "Never print" word on a lighting or a water heating proposal', async () => {
  await enterRates();
  const NEVER = [/kwp/i, /kwh\s*(\/|per)\s*kwp/i, /performance ratio/i, /net[- ]metering/i, /\bexport/i, /inverter/i, /PV module/i];
  for (const [category, input] of [['Solar Lighting', ROAD], ['Solar Water Heating', VILLA], ['Solar Water Heating', HOTEL]]) {
    const { id } = await engineered(category, input);
    await priceAll(id);
    assertClean((await customerPdf(id)).text, NEVER);
  }
});

maybeTest('T-17 reopening three PV projects changes no price, number, approval or customer copy', async () => {
  const made = [];
  for (const kWp of [20, 30, 45]) made.push(await engineered('On-Grid C&I', { ...PV, kWp }));
  for (const m of made) {
    await signBelowMd(m.id);
    m.before = await stored(m.id);
    m.pdf = (await customerPdf(m.id)).text;
    assert.equal(m.before.releaseStatus, 'APPROVED FOR ISSUE');
    assert.equal(m.before.pricingConfigApplied?.levers?.gpFloorPct ?? 0.15, 0.15, 'engineered PV keeps 15%');
  }
  for (const m of made) {
    const project = await getProject(m.project._id);
    await getRevision(m.id);
    assert.equal(project.projectCode, m.project.projectCode);
    assert.doesNotMatch(project.projectCode, /^(SLT|SWH)/);
    const now = await stored(m.id);
    for (const k of ['pricing', 'boqLines', 'stage1', 'stage2', 'md', 'releaseStatus', 'revisionNumber']) assert.deepEqual(now[k], m.before[k], k);
    assert.equal((await customerPdf(m.id)).text, m.pdf);
    assert.doesNotMatch(m.pdf, /budget offer/i);
  }
});

maybeTest('T-18 both new categories are in the Materials filter and the water heaters are listed under the first', async () => {
  const categories = await ok(api('GET', '/materials/categories', { user: team.md }));
  assert.ok(categories.includes('Solar Water Heater'), categories.join(', '));
  assert.ok(categories.includes('Solar Light'), categories.join(', '));
  const heaters = await ok(api('GET', '/materials?category=Solar%20Water%20Heater', { user: team.md }));
  assert.deepEqual(heaters.map(h => h.model).filter(m => ['H300', 'H150'].includes(m)).sort(), ['H150', 'H300']);
  assert.ok(heaters.every(h => h.category === 'Solar Water Heater'));
  const lights = await ok(api('GET', '/materials?category=Solar%20Light', { user: team.md }));
  assert.ok(lights.length && lights.every(h => h.category === 'Solar Light'));
});

maybeTest('T-19 a cost of 0 with no reason on a PV project blocks approval and release, naming the line', async () => {
  const { id } = await engineered('On-Grid C&I', PV);
  const added = await api('POST', `/revisions/${id}/manual-lines`, { user: team.md, body: { component: 'Free gadget', unit: 'pcs', qty: 1, unitPrice: 0 } });
  assert.ok(added.status < 300, added.text);
  const check = await ok(api('GET', `/proposals/revision/${id}/release-check`, { user: team.md }));
  assert.deepEqual(check.unpricedLines.map(l => l.component), ['Free gadget']);
  for (const [user, stage] of [[team.tech, 'STAGE1'], [team.md, 'MD']]) {
    const r = await sign(user, id, stage);
    assert.ok(r.status >= 400, r.text);
  }
  const refused = await sign(team.tech, id, 'STAGE1');
  assert.equal(refused.status, 400);
  assert.match(refused.message, /Free gadget/);
  const issue = await api('POST', `/proposals/revision/${id}`, { user: team.md });
  assert.equal(issue.status, 400, issue.text);
  assert.match(issue.message, /Free gadget/);
});

maybeTest('T-20 Installation and Transport at quantity 0 are not on the customer copy and no row shows 0', async () => {
  const { id } = await engineered('On-Grid C&I', PV);
  const revision = await ok(api('PATCH', `/revisions/${id}`, { user: team.md, body: { manualOverrides: { Installation: { qty: 0 }, Transportation: { qty: 0 } } } }));
  for (const c of ['Installation', 'Transportation']) assert.equal(revision.boqLines.find(l => l.component === c).qty, 0);
  const pdf = await customerPdf(id);
  const from = pdf.parts.findIndex(p => /Scope of supply/.test(p));
  const to = pdf.parts.findIndex((p, i) => i > from && /^Included:/.test(p));
  assert.ok(from >= 0 && to > from, 'the scope table was found');
  const table = pdf.parts.slice(from + 1, to);
  assert.ok(!table.some(p => /^(installation|transport)/i.test(p)), table.join(' | '));
  assert.ok(!table.some(p => /^0(\.0+)?(\s|$)/.test(p)), table.join(' | '));
});

maybeTest('T-21 an expired supplier price blocks release only when the quantity is above 0', async () => {
  const { id } = await engineered('On-Grid C&I', PV);
  let revision = await getRevision(id);
  const target = revision.boqLines.find(l => l.priceSource && l.materialItemKey && l.qty > 0 && /Modules/i.test(l.component)) || revision.boqLines.find(l => l.priceSource && l.materialItemKey && l.qty > 0);
  assert.ok(target, 'a Price Book line exists');
  const past = new Date('2025-01-01');
  const item = await MaterialItem.findOne({ key: target.materialItemKey });
  await MaterialItem.updateOne({ _id: item._id }, { $set: { referenceValidUntil: past, referenceCheckedAt: past, 'supplierPrices.$[].validUntil': past, 'supplierPrices.$[].checkedAt': past } });
  const blockers = async () => (await ok(api('GET', `/proposals/revision/${id}/release-check`, { user: team.md }))).blockers.filter(b => b.startsWith(target.component));
  revision = await recalc(id);
  assert.equal((await blockers()).length, 1, 'quantity above 0 blocks');
  await ok(api('PATCH', `/revisions/${id}`, { user: team.md, body: { manualOverrides: { [target.component]: { qty: 0 } } } }));
  assert.deepEqual(await blockers(), [], 'quantity 0 does not');
  await ok(api('PATCH', `/revisions/${id}`, { user: team.md, body: { manualOverrides: { [target.component]: { qty: 1 } } } }));
  assert.equal((await blockers()).length, 1, 'quantity 1 blocks again');
  await signBelowMd(id);
  const issue = await api('POST', `/proposals/revision/${id}`, { user: team.md });
  assert.equal(issue.status, 400, issue.text);
});

maybeTest('T-22 47 lights on 8 m poles: the quantities of 3.6', async () => {
  const { revision } = await engineered('Solar Lighting', JOB47);
  const l = revision.boqLines;
  assert.deepEqual([qty(l, 'LB-13'), qty(l, 'LB-14'), qty(l, 'LB-15')], [16.92, 17.77, 1015]);
  assert.deepEqual(['LB-19', 'LB-20', 'LB-21', 'LB-22', 'LB-23'].map(c => qty(l, c)), [24, 16, 0, 2, 13]);
  assert.equal(revision.engineeringResult.labourPersonDays, 55);
  assert.deepEqual([qty(l, 'LB-24'), qty(l, 'LB-28'), qty(l, 'LB-30'), qty(l, 'LB-32')], [4, 2, 2, 55]);
});

maybeTest('T-23 precast foundations: no concrete or steel, civil 12, supervisor 9, one crew trip', async () => {
  const { id } = await engineered('Solar Lighting', JOB47);
  const revision = await recalc(id, { ...JOB47, foundationType: 'precast' });
  const l = revision.boqLines;
  assert.deepEqual(['LB-14', 'LB-15', 'LB-19', 'LB-23', 'LB-30'].map(c => qty(l, c)), [0, 0, 12, 9, 1]);
  assert.equal(qty(l, 'LB-16'), 47);
});

maybeTest('T-24 O&M with 4 visits: 16 person-days, 8 vehicle days, 9.4 batteries, no kWp', async () => {
  await enterRates();
  const { id } = await engineered('Solar Lighting', { ...JOB47, offerOm: true, visitsPerYear: 4 });
  const revision = await priceAll(id);
  const om = revision.omBuild;
  assert.deepEqual(['LM-01', 'LM-02', 'LM-06'].map(c => qty(om.lines, c)), [16, 8, 9.4]);
  assert.ok(om.yearlyPrice > 0, 'the fee is priced');
  assert.doesNotMatch(JSON.stringify(om), /kwp/i);
  assert.doesNotMatch((await customerPdf(id)).text, /kwp/i);
});

maybeTest('T-25 the hotel of 4.7: 66 m of loop pipe, 124 + 4 + 18 = 146 person-days, 2 trucks, 16 O&M person-days', async () => {
  const { revision } = await engineered('Solar Water Heating', { ...HOTEL, offerOm: true });
  const l = revision.boqLines;
  assert.equal(qty(l, 'WB-14'), 66);
  assert.equal(qty(l, 'WB-15'), 16.5);
  const trades = ['WB-24', 'WB-25', 'WB-26', 'WB-27'].map(c => qty(l, c));
  assert.deepEqual(trades, [31, 31, 31, 31]);
  assert.deepEqual([qty(l, 'WB-28'), qty(l, 'WB-29'), qty(l, 'WB-35'), qty(l, 'WB-32')], [4, 18, 146, 2]);
  assert.equal(revision.engineeringResult.personDays, 146);
  assert.equal(qty(revision.omBuild.lines, 'WM-01') + qty(revision.omBuild.lines, 'WM-02'), 16);
});

maybeTest('T-26 foundations by the client: lines at zero, listed under exclusions', async () => {
  await enterRates();
  const { id } = await engineered('Solar Lighting', { ...JOB47, responsibilities: { foundations: 'client' } });
  const revision = await priceAll(id);
  for (const code of ['LB-13', 'LB-14', 'LB-15', 'LB-17']) {
    const line = lineOf(revision.boqLines, code);
    assert.deepEqual([line.byClient, line.total], [true, 0], code);
  }
  const pdf = await customerPdf(id);
  const at = pdf.parts.findIndex(p => /exclu/i.test(p));
  assert.ok(at >= 0, 'there is an exclusions block');
  const excluded = pdf.parts.filter(p => /\(by the client\)/i.test(p)).join(' ');
  assert.match(excluded, /foundation|concrete|excavat/i);
});

// ------------------------------------------------------------------ section 1.1, where the tests above do not already prove it

maybeTest('F-01 both new categories have a form and can be worked without a calculation', async () => {
  const options = await ok(api('GET', '/projects/form-options', { user: team.md }));
  for (const [name, form] of [['Solar Lighting', 'lighting'], ['Solar Water Heating', 'water_heating']]) {
    assert.equal(options.categoryDetails.find(c => c.name === name).inputForm, form);
    const project = await basicProject(name);
    const revision = await ok(addLine(project._id, { component: 'Typed', section: 'other', unit: 'lot', qty: 1, unitPrice: 100, ownWork: true }));
    assert.equal(revision.revisionNumber, 1);
    assert.ok(revision.pricing.netExclVat > 0);
  }
});

maybeTest('F-02 a manual-only BOQ holds no generated line; a removed line returns only when asked', async () => {
  const { revision } = await sevenLineProject();
  assert.equal(revision.boqLines.length, 7);
  assert.ok(revision.boqLines.every(l => l.source === 'manual'));
  const lit = await engineered('Solar Lighting', JOB47);
  const target = lineOf(lit.revision.boqLines, 'LB-24');
  const patch = body => ok(api('PATCH', `/revisions/${lit.id}/generated-lines/${encodeURIComponent(target.component)}`, { user: team.tech, body }));
  await patch({ action: 'remove', reason: 'not needed' });
  assert.ok(!lineOf((await recalc(lit.id, JOB47)).boqLines, 'LB-24'));
  const back = await ok(api('POST', `/revisions/${lit.id}/generated-lines/restore-all`, { user: team.tech }));
  assert.ok(lineOf(back.boqLines, 'LB-24'));
  // PV lines too (the trial's 13 lines that could only be set to 0).
  const pv = await engineered('On-Grid C&I', PV);
  const name = 'Transportation';
  await ok(api('PATCH', `/revisions/${pv.id}/generated-lines/${name}`, { user: team.tech, body: { action: 'remove', reason: 'client collects' } }));
  assert.ok(!(await recalc(pv.id, PV)).boqLines.some(l => l.component === name));
});

maybeTest('F-03 blank cost saves as Price needed; 0 needs a reason; a reasoned 0 releases', async () => {
  const project = await basicProject();
  const base = { section: 'lights', unit: 'pc', qty: 1, ownWork: true };
  const blank = await ok(addLine(project._id, { ...base, component: 'Blank cost' }));
  assert.equal(blank.boqLines[0].unitPrice ?? null, null);
  const zero = await addLine(project._id, { ...base, component: 'Zero cost', unitPrice: 0 });
  assert.equal(zero.status, 400);
  assert.match(zero.message, /reason/i);
  await ok(api('DELETE', `/revisions/${blank._id}/manual-lines/${blank.boqLines[0].manualLineId}`, { user: team.md }));
  await ok(addLine(project._id, { ...base, component: 'Lamp', unitPrice: 100 }));
  await ok(addLine(project._id, { ...base, component: 'Free issue', unitPrice: 0, zeroCostReason: 'free sample' }));
  await signBelowMd(blank._id);
  assert.equal((await stored(blank._id)).releaseStatus, 'APPROVED FOR ISSUE');
});

maybeTest('F-04 / F-05 a PV line at quantity 0 promises nothing and prints no 0 row', async () => {
  const { id } = await engineered('On-Grid C&I', PV);
  const zeroed = ['AC Distribution Board', 'AC Circuit Breaker', 'DC Circuit Breaker', 'Cable Tray', 'Earthing', 'Accessories', 'Installation', 'Transportation'];
  const revision = await ok(api('PATCH', `/revisions/${id}`, { user: team.md, body: { manualOverrides: Object.fromEntries(zeroed.map(c => [c, { qty: 0 }])) } }));
  for (const c of zeroed) assert.equal(revision.boqLines.find(l => l.component === c).qty, 0, c);
  const pdf = await customerPdf(id);
  const from = pdf.parts.findIndex(p => /Scope of supply/.test(p));
  const to = pdf.parts.findIndex((p, i) => i > from && /^Included:/.test(p));
  const table = pdf.parts.slice(from + 1, to);
  assert.ok(table.includes('PV modules'), 'the scope table was found');
  assert.ok(!table.some(p => /^(protection|cable management|earthing|installation|transport)/i.test(p)), table.join(' | '));
  assert.ok(!table.some(p => /^0(\.0+)?(\s|$)/.test(p)), table.join(' | '));
});

maybeTest('F-06 the customer description prints; the internal note and a supplier quote date do not', async () => {
  const project = await basicProject();
  const revision = await ok(addLine(project._id, { component: 'Lamp item', customerDescription: 'Yard lamp for the gate', internalNote: NOTE, section: 'lights', unit: 'pc', qty: 3, unitPrice: 100, supplierNameTyped: SUPPLIER, quoteDate: '2026-12-12' }));
  const pdf = await customerPdf(revision._id);
  assert.match(pdf.text, /Yard lamp for the gate/);
  assertClean(pdf.text, [/12 Dec/, /2026-12-12/]);
});

maybeTest('F-08 / F-09 / F-10 / F-12 the lighting and water proposals use their own title, scope, unit price and one O&M statement', async () => {
  await enterRates();
  for (const [category, input, unitPrice] of [['Solar Lighting', { ...ROAD, offerOm: true }, /Price per light/], ['Solar Lighting', JOB47, /Price per light/], ['Solar Water Heating', VILLA, /Price per heater/], ['Solar Water Heating', HOTEL, /Price per m² of collector/]]) {
    const { id } = await engineered(category, input);
    const revision = await priceAll(id);
    assert.equal(revision.pricing.designKwp ?? null, null, 'no kWp for this category');
    assert.ok(!revision.engineeringWarnings.some(w => /capacity/i.test(`${w.code} ${w.message}`)), 'no capacity gap warning');
    const flat = (await customerPdf(id)).text.replace(/\n/g, ' ');
    assert.match(flat, unitPrice);
    assert.doesNotMatch(flat, /off-grid|photovoltaic|annual consumption|from the bills|per kWp/i);
    assert.doesNotMatch(flat, /grid connection|roof condition|PV module|civil works beyond|remote monitoring|during the workmanship warranty/i);
    assert.doesNotMatch(flat, /(cranes?|lifting)[^.]{0,60}(by|paid by) (the )?(customer|client)/i);
    const statements = (flat.match(/Service visits a year|Warranty visits in the first year/g) || []).length;
    assert.ok(statements <= 1, `${statements} O&M statements`);
  }
});

maybeTest('F-11 / F-13 labour, plant and trips are their own lines in fixed sections, never a rate per kWp', async () => {
  const registry = require('../../utils/commercial/categoryRegistry');
  for (const [category, input] of [['Solar Lighting', JOB47], ['Solar Water Heating', HOTEL]]) {
    const { revision } = await engineered(category, input);
    const sections = registry.sectionsFor(category).map(s => s.key);
    assert.ok(revision.boqLines.every(l => sections.includes(l.section)), 'every line in a fixed section');
    assert.ok(!revision.boqLines.some(l => l.unit === 'kWp' || l.costGroup === 'Equipment'));
    for (const s of ['labour', 'transport']) assert.ok(revision.boqLines.filter(l => l.section === s && l.qty > 0).length >= 3, s);
  }
  const project = await basicProject();
  const typed = await addLine(project._id, { component: 'x', section: 'Equipment', unit: 'pc', qty: 1, unitPrice: 1 });
  assert.equal(typed.status, 400, 'a manual line takes a listed section only');
});

maybeTest('F-14 every category in use is offered by the Materials filter', async () => {
  const categories = await ok(api('GET', '/materials/categories', { user: team.md }));
  const inUse = await MaterialItem.distinct('category', { archived: false });
  assert.deepEqual([...categories].sort(), [...inUse].sort());
});

// ------------------------------------------------------------------ roles, archived and Won

const NON_EDITORS = ['proc', 'member', 'sales', 'mkt'];

/** Calls every entry and collects all that were not refused, so one gap does not hide the others. */
async function refusedAll(entries, statuses = [403]) {
  const open = [];
  for (const [who, method, url, body] of entries) {
    const r = await (url.startsWith('/crm') ? call : api)(method, url, { user: team[who], body });
    if (!statuses.includes(r.status)) open.push(`${who} ${method} ${url.replace(/[0-9a-f]{24}/g, ':id')} ${JSON.stringify(body) || ''} -> ${r.status}`.slice(0, 220));
  }
  assert.deepEqual(open, []);
}
const csvForm = () => {
  const f = new FormData();
  f.append('file', new Blob(['Section,Item,Unit,Qty,Unit cost\nlights,Lamp,pc,1,5\n']), 'l.csv');
  return f;
};
const NEW_LINE = { component: 'Intruder', section: 'lights', unit: 'pc', qty: 1 };

maybeTest('SEC-1 line, template and import endpoints refuse the roles that do not edit the BOQ', async () => {
  const lit = await engineered('Solar Lighting', JOB47);
  const P = `/projects/${lit.project._id}`;
  const R = `/revisions/${lit.id}`;
  const comp = encodeURIComponent(lineOf(lit.revision.boqLines, 'LB-24').component);
  const entries = [];
  // An engineered project: only the BOQ editors (MD, S&C Director, Technical).
  for (const who of [...NON_EDITORS, 'bdm']) {
    entries.push([who, 'POST', `${P}/manual-lines`, NEW_LINE], [who, 'POST', `${P}/manual-lines/bulk`, { lines: [NEW_LINE] }],
      [who, 'POST', `${R}/manual-lines`, NEW_LINE], [who, 'PATCH', `${R}/generated-lines/${comp}`, { action: 'remove', reason: 'x' }],
      [who, 'POST', `${R}/generated-lines/restore-all`, {}], [who, 'PATCH', `${R}/manual-lines/reorder`, { order: [] }]);
  }
  await refusedAll(entries);
  assert.equal((await stored(lit.id)).manualLines.length, 0);
});

maybeTest('SEC-2 import parse and the BOQ template follow the BOQ row of the permission matrix', async () => {
  const project = await basicProject();
  const parse = [];
  for (const who of ['proc', 'member', 'mkt']) parse.push([who, 'POST', `/projects/${project._id}/manual-lines/parse`, csvForm()]);
  // member: boqLines is "hidden" = refused by the API.
  await refusedAll([...parse, ['member', 'GET', `/projects/${project._id}/boq-template`]]);
});

maybeTest('SEC-3 engineering preview, clashes and scopes refuse Procurement, Member, Sales and Marketing', async () => {
  const project = await basicProject();
  await ok(addLine(project._id, { component: 'Typed lamps', section: 'lights', unit: 'pc', qty: 47, unitPrice: 9000, ownWork: true }));
  const pv = await engineered('On-Grid C&I', PV);
  const entries = [];
  for (const who of NON_EDITORS) {
    for (const input of [JOB47, {}]) {
      entries.push([who, 'POST', `/projects/${project._id}/engineering/preview`, { engineeringInput: input }],
        [who, 'POST', `/projects/${project._id}/engineering/clashes`, { engineeringInput: input }]);
    }
    entries.push([who, 'PUT', `/revisions/${pv.id}/scopes/lighting`, { engineeringInput: JOB47 }],
      [who, 'PUT', `/revisions/${pv.id}/scopes/lighting`, { engineeringInput: {} }],
      [who, 'DELETE', `/revisions/${pv.id}/scopes/lighting`],
      [who, 'PATCH', `/revisions/${pv.id}/warnings/shading`, { reason: 'x' }],
      [who, 'PATCH', `/projects/${project._id}/engineering-status`, { status: 'Not needed', reason: 'x' }]);
  }
  await refusedAll(entries);
});

maybeTest('SEC-4 target price, save to Price Book, settings and job actuals', async () => {
  const { project, revision, id } = await sevenLineProject();
  const lineId = revision.boqLines[1].manualLineId;
  const entries = [];
  for (const who of ['proc', 'member', 'tech', 'mkt']) entries.push([who, 'PUT', `/revisions/${id}/target-price`, { netExclVat: 850000 }]);
  for (const who of ['proc', 'member', 'sales']) entries.push([who, 'POST', `/revisions/${id}/manual-lines/${lineId}/save-to-price-book`, {}]);
  for (const who of ['cd', 'bdm', 'tech', 'sales', 'proc', 'member', 'mkt']) {
    entries.push([who, 'GET', '/service-rates'], [who, 'POST', '/service-rates', { rates: [], note: 'x' }],
      [who, 'GET', '/categories'], [who, 'POST', '/categories', { name: 'Intruder', codePrefix: 'INT', note: 'x' }], [who, 'PUT', '/categories/Solar%20Lighting', { gpFloorPct: 0, note: 'x' }],
      [who, 'PUT', '/pricing-config', { scopes: { shared: { contingencyPct: 0 } } }]);
  }
  for (const who of ['bdm', 'sales', 'proc', 'member', 'mkt']) entries.push([who, 'PUT', `/projects/${project._id}/job-actuals`, { personDays: 1 }]);
  await refusedAll(entries);
  await ok(api('GET', '/service-rates', { user: team.md }));
  await ok(api('GET', '/categories', { user: team.md }));
});

maybeTest('SEC-5 no price reaches Procurement or Member, and no selling price reaches Technical, on any new answer', async () => {
  await enterRates();
  const { project, id } = await engineered('Solar Lighting', { ...JOB47, offerOm: true });
  await priceAll(id);
  await ok(api('POST', `/revisions/${id}/manual-lines`, { user: team.md, body: { component: 'Typed extra', section: 'other', unit: 'pc', qty: 3, unitPrice: 7777, supplierNameTyped: SUPPLIER, internalNote: NOTE } }));
  const MONEY = /7777|Secretco|SECRET-NOTE|"unitPrice":\d|"unitCost":\d|"total":\d|netExclVat|yearlyPrice|yearlyCost|grossProfit/;
  const leaks = [];
  for (const who of ['proc', 'member']) {
    for (const url of [`/revisions/${id}`, `/projects/${project._id}`, `/projects/${project._id}/boq-template`, `/revisions/${id}/boq-export?format=csv`, `/revisions/${id}/boq-export?format=csv&customer=true`]) {
      const r = await api('GET', url, { user: team[who] });
      if (r.status < 300 && MONEY.test(r.text)) leaks.push(`${who} ${url.replace(/[0-9a-f]{24}/g, ':id')}: ${r.text.match(MONEY)[0]}`);
      if (who === 'member' && /boq-export/.test(url) && r.status !== 403) leaks.push(`member ${url.replace(/[0-9a-f]{24}/g, ':id')} -> ${r.status}`);
    }
  }
  const SELLING = /netExclVat|yearlyPrice|grossProfit|unitSellingPrice|lineSellingTotal|grossInclVat/;
  const preview = await api('POST', `/projects/${project._id}/engineering/preview`, { user: team.tech, body: { engineeringInput: { ...JOB47, offerOm: true } } });
  for (const r of [preview, await api('GET', `/revisions/${id}`, { user: team.tech }), await api('GET', `/revisions/${id}/boq-export?format=csv`, { user: team.tech })]) {
    assert.ok(r.status < 300, r.text.slice(0, 300));
    if (SELLING.test(r.text)) leaks.push(`tech: ${r.text.match(SELLING)[0]}`);
  }
  assert.deepEqual(leaks, []);
});

maybeTest('SEC-6 the customer BOQ export holds no cost, supplier, note or Manual tag', async () => {
  const { id } = await sevenLineProject();
  for (const who of ['md', 'tech', 'proc', 'sales']) {
    const r = await api('GET', `/revisions/${id}/boq-export?format=csv&customer=true`, { user: team[who] });
    assert.equal(r.status, 200, r.text);
    assertClean(r.text, [/553100|553,100/, /235000|235,000/, /17000|17,000/, /\b5700\b|5,700/, /unit price/i]);
    assert.match(r.text, /Solar light/);
  }
});

async function frozen(statuses, freeze) {
  await enterRates();
  const basic = await sevenLineProject();
  const pv = await engineered('On-Grid C&I', PV);
  const lit = await engineered('Solar Lighting', JOB47);
  for (const x of [basic, pv, lit]) await freeze(x.project._id);
  const before = await Promise.all([basic, pv, lit].map(x => stored(x.id)));
  const P = `/projects/${basic.project._id}`;
  const R = `/revisions/${basic.id}`;
  const L = `${R}/manual-lines/${basic.revision.boqLines[1].manualLineId}`;
  const comp = encodeURIComponent(lineOf(lit.revision.boqLines, 'LB-24').component);
  const md = (method, url, body) => ['md', method, url, body];
  await refusedAll([
    md('POST', `${P}/manual-lines`, NEW_LINE), md('POST', `${P}/manual-lines/bulk`, { lines: [NEW_LINE] }),
    md('POST', `${R}/manual-lines`, NEW_LINE), md('PATCH', L, { qty: 2 }), md('POST', `${L}/copy`, {}), md('PATCH', `${R}/manual-lines/reorder`, { order: [] }), md('DELETE', L),
    md('PUT', `${R}/target-price`, { netExclVat: 850000 }),
    md('PATCH', `/revisions/${lit.id}/generated-lines/${comp}`, { action: 'remove', reason: 'x' }), md('POST', `/revisions/${lit.id}/generated-lines/restore-all`, {}),
    md('PUT', `/revisions/${pv.id}/scopes/lighting`, { engineeringInput: JOB47 }), md('DELETE', `/revisions/${pv.id}/scopes/lighting`),
    md('PATCH', `/revisions/${lit.id}/warnings/nights_below_autonomy`, { reason: 'x', scopeKey: 'main' }),
  ], statuses);
  const now = await Promise.all([basic, pv, lit].map(x => stored(x.id)));
  assert.deepEqual(now.map(r => [r.boqLines, r.pricing, r.extraScopes, r.engineeringWarnings]), before.map(r => [r.boqLines, r.pricing, r.extraScopes, r.engineeringWarnings]));
  return { basic, pv, lit };
}

maybeTest('SEC-7 an archived project refuses every change', async () => {
  const { basic } = await frozen([409], id => CommercialProject.updateOne({ _id: id }, { $set: { archived: true } }));
  await refusedAll([
    ['md', 'PATCH', `/projects/${basic.project._id}/engineering-status`, { status: 'Not needed', reason: 'x' }],
    ['md', 'PUT', `/projects/${basic.project._id}/job-actuals`, { personDays: 1 }],
    ['md', 'POST', `/projects/${basic.project._id}/manual-lines/parse`, csvForm()],
    ['md', 'POST', `/revisions/${basic.id}/manual-lines/${basic.revision.boqLines[1].manualLineId}/save-to-price-book`, {}],
  ], [409]);
});

maybeTest('SEC-8 a Won deal refuses changes to its revision', async () => {
  await frozen([400, 409], id => CommercialProject.updateOne({ _id: id }, { $set: { outcome: 'Won' } }));
});

maybeTest('SEC-9 a Won deal refuses a change of its engineering status', async () => {
  const { project } = await sevenLineProject();
  await CommercialProject.updateOne({ _id: project._id }, { $set: { outcome: 'Won' } });
  await refusedAll([['md', 'PATCH', `/projects/${project._id}/engineering-status`, { status: 'Not needed', reason: 'x' }]], [400, 409]);
});
