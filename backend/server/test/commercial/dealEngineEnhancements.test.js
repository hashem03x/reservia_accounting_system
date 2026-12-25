const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');
const priceAllLines = require('./priceAllLines');

// Deal Engine & CRM enhancements (1 Dec 2026): DC Circuit Breaker BOQ line, CRM lead on project
// creation (MD / BDM), role-specific approval tasks, and BOQ selling prices that keep their category
// addition and discount through every recalculation. The HTTP tests need a LOCAL replica set
// (TEST_DB_URI=mongodb://127.0.0.1:27017/...?replicaSet=...); nothing else is ever touched.

const DB_URI = process.env.TEST_DB_URI;
const RUN = !!DB_URI && /^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(DB_URI);
const maybeTest = RUN ? test : test.skip;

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

let User, CommercialRevision, CommercialSupplier, MaterialItem, server, baseUrl;
const REGION = 'Cairo - 10th of Ramadan';
const INPUT = { kWp: 30, pvModuleModel: 'JKM475M-7RL3', structureType: 'Hangar Roof', acLengthM: 20, annualConsumptionKwh: 60000 };

before(async () => {
  if (!RUN) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  CommercialRevision = require('../../models/commercial/commercialRevisionModel');
  CommercialSupplier = require('../../models/commercial/supplierModel');
  MaterialItem = require('../../models/commercial/materialItemModel');
  require('../../models/inventory/productModel');
  require('../../models/categoryModel');
  await User.init();
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/v1/commercial/projects', require('../../routes/commercial/projectRoute'));
  app.use('/api/v1/commercial/revisions', require('../../routes/commercial/revisionRoute'));
  app.use('/api/v1/commercial/approvals', require('../../routes/commercial/approvalRoute'));
  app.use(require('../../middleware/errorMiddleware'));
  server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (!RUN) return;
  await new Promise(r => server.close(r));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  if (!RUN) return;
  const names = (await mongoose.connection.db.listCollections().toArray()).map(c => c.name);
  await Promise.all(names.map(n => mongoose.connection.collection(n).deleteMany({})));
  const { seedCommercialMaterials } = require('../../scripts/seedCommercialMaterials');
  const log = console.log;
  console.log = () => {};
  try {
    await seedCommercialMaterials({ dryRun: false, connect: false });
  } finally {
    console.log = log;
  }
});

let seq = 0;
async function makeUser(name, roles) {
  seq += 1;
  return User.create({ name, email: `${name.toLowerCase().replace(/\s+/g, '.')}.${seq}@reservia.test`, password: 'x', role: 'operator', type: 'online', systemMemberships: roles.map(r => ({ system: 'COMMERCIAL', role: r, isActive: true })) });
}
async function api(method, url, { user, body } = {}) {
  const res = await fetch(`${baseUrl}${url}`, { method, headers: { ...(user ? { 'x-test-user': String(user._id) } : {}), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, body: json, text };
}
async function team() {
  return {
    md: await makeUser('Ahmed MD', ['md']),
    cd: await makeUser('Sara Director', ['commercial_director']),
    bdm: await makeUser('Hany BDM', ['bdm']),
    sales: await makeUser('Omar Sales', ['sales']),
    tech: await makeUser('Tarek Tech', ['technical']),
  };
}
async function customer() {
  seq += 1;
  return User.create({ name: `Customer ${seq}`, phone: `0100${String(seq).padStart(7, '0')}`, role: 'user', type: 'offline', isOffline: true });
}
async function deal(t, { by = t.md } = {}) {
  const c = await customer();
  const p = await api('POST', '/api/v1/commercial/projects', { user: by, body: { name: 'Enhancements deal', customer: c._id, country: 'Egypt', region: REGION, category: 'On-Grid C&I', scope: 'Supply & Installation', crmLead: { estimatedKwp: 80, channel: 'phone', source: 'Referral' } } });
  assert.equal(p.status, 201, p.text);
  await mongoose.model('CommercialProject').updateOne({ _id: p.body.data.project._id }, { $set: { owner: t.sales._id } });
  const r = await api('POST', `/api/v1/commercial/revisions/project/${p.body.data.project._id}`, { user: t.md, body: { engineeringInput: INPUT } });
  assert.equal(r.status, 201, r.text);
  return { project: p.body.data.project, revisionId: r.body.data._id, customer: c };
}
async function ok(p) {
  const r = await p;
  assert.equal(r.status, 200, r.text);
  return r;
}
const setLines = (user, id, lines) => api('PATCH', `/api/v1/commercial/revisions/${id}/line-pricing`, { user, body: { lines } });
const stored = id => CommercialRevision.findById(id).lean();
const priced = rev => rev.boqLines.filter(l => typeof l.total === 'number');

/** Every priced line's selling figures follow from its own cost, category addition and discount (2 Dec 2026: both % of the line cost, before markup, additive); the lines sum to the net price. */
function assertSellingConsistent(rev, label) {
  const p = rev.pricing;
  const pool = p.overheadPct + p.contingencyPct + p.profitPct;
  const markup = 1 + pool * (1 + p.salesBonusPct + p.engineeringIncentivePct);
  let sum = 0;
  for (const l of priced(rev)) {
    const expected = l.total * markup + l.total * (l.categoryAdditionPct - l.discountPct);
    assert.ok(Math.abs(l.lineSellingTotal - expected) < 0.011, `${label}: ${l.component} line selling ${l.lineSellingTotal} vs ${expected}`);
    // the price after the category addition (before the discount) is stored too; the discount (on the cost) is applied once
    assert.ok(Math.abs(l.lineAfterCategoryAddition - (l.total * markup + l.total * l.categoryAdditionPct)) < 0.011, `${label}: ${l.component} after category addition`);
    assert.ok(Math.abs(l.lineAfterCategoryAddition - l.total * l.discountPct - l.lineSellingTotal) < 0.011, `${label}: ${l.component} discount applied once`);
    // Final Line Total = line total + category addition - discount (no markup)
    assert.ok(Math.abs(l.finalLineTotal - l.total * (1 + l.categoryAdditionPct - l.discountPct)) < 0.011, `${label}: ${l.component} final line total`);
    if (l.qty) assert.ok(Math.abs(l.unitSellingPrice * l.qty - l.lineSellingTotal) < 0.011, `${label}: ${l.component} unit x qty`);
    sum += l.lineSellingTotal;
  }
  assert.ok(Math.abs(sum - p.netExclVat) < 0.005, `${label}: lines ${sum} vs net ${p.netExclVat}`);
}

// ------------------------------------------------------------------ 4. pricing: discount survives every recalculation

maybeTest('4: a configured discount and category addition stay applied through recalculation, engineering re-save, overrides, refresh and supplier switching', async () => {
  const t = await team();
  const { revisionId } = await deal(t);
  const rev0 = await stored(revisionId);
  const lines = priced(rev0).map(l => ({ component: l.component, categoryAdditionPct: 0.1, discountPct: 0.08 }));
  const set = await setLines(t.md, revisionId, lines);
  assert.equal(set.status, 200, set.text);
  const configured = await stored(revisionId);
  assertSellingConsistent(configured, 'after setting');
  const check = async label => {
    const r = await stored(revisionId);
    for (const l of priced(r)) {
      assert.equal(l.discountPct, 0.08, `${label}: ${l.component} discount`);
      assert.equal(l.categoryAdditionPct, 0.1, `${label}: ${l.component} category addition`);
    }
    assertSellingConsistent(r, label);
    return r;
  };

  // BOQ tab "Recalculate BOQ" (the stored engineering input, as the tab sends it)
  const asSeen = (await api('GET', `/api/v1/commercial/revisions/${revisionId}`, { user: t.md })).body.data;
  await ok(api('PATCH', `/api/v1/commercial/revisions/${revisionId}`, { user: t.md, body: { engineeringInput: asSeen.engineeringInput } }));
  await check('recalculate (MD)');
  // Technical Engineer recalculates
  await ok(api('PATCH', `/api/v1/commercial/revisions/${revisionId}`, { user: t.tech, body: { engineeringInput: asSeen.engineeringInput } }));
  await check('recalculate (Technical)');
  // Engineering Input re-saved with a changed capacity (quantities move, discounts stay)
  await ok(api('PATCH', `/api/v1/commercial/revisions/${revisionId}`, { user: t.md, body: { engineeringInput: { ...INPUT, kWp: 40 } } }));
  const bigger = await check('engineering change');
  assert.notEqual(bigger.boqTotal, configured.boqTotal);
  // a quantity / unit cost override
  const pvLine = priced(bigger).find(l => l.component === 'PV Modules');
  await ok(api('PATCH', `/api/v1/commercial/revisions/${revisionId}`, { user: t.md, body: { engineeringInput: { ...INPUT, kWp: 40 }, manualOverrides: { 'PV Modules': { qty: pvLine.qty + 2, unitPrice: pvLine.unitPrice + 10 } } } }));
  await check('override');
  // refresh prices
  await ok(api('POST', `/api/v1/commercial/revisions/${revisionId}/refresh-prices`, { user: t.md }));
  await check('refresh prices');

  // supplier switch: two Approved suppliers quote the breaker-free DC cable item - pick the dearer, then reset
  const mk = (code, status) => CommercialSupplier.create({ code, legalName: `${code} Trading`, status });
  const [A, B] = await Promise.all([mk('SUP-A', 'Approved'), mk('SUP-B', 'Approved')]);
  const item = await MaterialItem.findOne({ category: 'PV Modules', model: 'JKM475M-7RL3' });
  const until = new Date(Date.now() + 30 * 86400000);
  item.supplierPrices.push({ supplier: A._id, supplierCode: 'SUP-A', unitPrice: 4000, currency: 'EGP', checkedAt: new Date(), validUntil: until }, { supplier: B._id, supplierCode: 'SUP-B', unitPrice: 4100, currency: 'EGP', checkedAt: new Date(), validUntil: until });
  await item.save();
  await ok(api('PATCH', `/api/v1/commercial/revisions/${revisionId}`, { user: t.md, body: { engineeringInput: { ...INPUT, kWp: 40 }, manualOverrides: { 'PV Modules': null } } }));
  const withOffers = await check('recalculate with offers');
  assert.equal(priced(withOffers).find(l => l.component === 'PV Modules').unitPrice, 4000, 'Best price');
  const sw = await api('PATCH', `/api/v1/commercial/revisions/${revisionId}/boq-lines/${encodeURIComponent('PV Modules')}/supplier`, { user: t.md, body: { supplierId: String(B._id), expectedUnitPrice: 4100 } });
  assert.equal(sw.status, 200, sw.text);
  const switched = await check('supplier switch');
  assert.equal(priced(switched).find(l => l.component === 'PV Modules').unitPrice, 4100);
  const reset = await api('PATCH', `/api/v1/commercial/revisions/${revisionId}/boq-lines/${encodeURIComponent('PV Modules')}/supplier`, { user: t.md, body: { supplierId: null } });
  assert.equal(reset.status, 200, reset.text);
  await check('reset to best price');
  // the supplier base price itself was never touched by any discount
  const after = await MaterialItem.findById(item._id).lean();
  assert.deepEqual(after.supplierPrices.map(s => s.unitPrice), [4000, 4100]);
});

// ------------------------------------------------------------------ 1. DC Circuit Breaker

test('1: the On-Grid BOQ has a DC Circuit Breaker line directly below the AC Circuit Breaker - unpriced and flagged until the engineer completes it', () => {
  const boqService = require('../../services/commercial/boqService');
  const engine = require('../../services/commercial/onGridEngine');
  const dc = { no: '7.1', component: engine.DC_BREAKER_COMPONENT, description: 'DC circuit breaker', unit: 'pcs', qty: null, unitPrice: null, total: null, flag: engine.DC_BREAKER_FLAG };
  // completed by the engineer (override): priced, flag cleared; a partial entry stays unpriced and flagged
  const [done] = boqService.applyManualOverrides([dc], { 'DC Circuit Breaker': { qty: 4, unitPrice: 750 } });
  assert.equal(done.total, 3000);
  assert.equal(done.flag, null);
  assert.equal(done.source, 'override');
  assert.equal(done.lineNo, '7.1');
  const [half] = boqService.applyManualOverrides([dc], { 'DC Circuit Breaker': { qty: 4 } });
  assert.equal(half.total, null);
  assert.match(half.flag, /Manual entry required/);
  const [notNeeded] = boqService.applyManualOverrides([dc], { 'DC Circuit Breaker': { qty: 0, unitPrice: 0 } });
  assert.equal(notNeeded.total, 0);
  // the proposal scope names it under Protection only when supplied
  const { scopeRows } = require('../../services/commercial/proposalPdf');
  const ac = { component: 'AC Circuit Breaker', description: '63 A MCCB', qty: 1, unit: 'pcs' };
  assert.match(scopeRows([ac, done]).find(r => r[0] === 'Protection')[1], /63 A MCCB and 4 pcs DC circuit breakers/);
  assert.doesNotMatch(scopeRows([ac, notNeeded]).find(r => r[0] === 'Protection')[1], /DC/);
});

maybeTest('1: DC Circuit Breaker through the real pipeline - below the AC breaker, entered, priced with category addition and discount, kept on recalculation, in the export', async () => {
  const t = await team();
  const { revisionId } = await deal(t);
  let rev = await stored(revisionId);
  const ix = rev.boqLines.findIndex(l => l.component === 'DC Circuit Breaker');
  assert.ok(ix > 0, 'line present');
  assert.equal(rev.boqLines[ix - 1].component, 'AC Circuit Breaker');
  assert.equal(rev.boqLines[ix].total, null);
  assert.match(rev.boqLines[ix].flag, /Manual entry required/);
  // Sales cannot type a unit cost; the Technical Engineer can
  const salesTry = await api('PATCH', `/api/v1/commercial/revisions/${revisionId}`, { user: t.sales, body: { manualOverrides: { 'DC Circuit Breaker': { qty: 4, unitPrice: 750 } } } });
  assert.equal(salesTry.status, 403);
  await ok(api('PATCH', `/api/v1/commercial/revisions/${revisionId}`, { user: t.tech, body: { engineeringInput: INPUT, manualOverrides: { 'DC Circuit Breaker': { qty: 4, unitPrice: 750 } } } }));
  rev = await stored(revisionId);
  let dc = rev.boqLines.find(l => l.component === 'DC Circuit Breaker');
  assert.equal(dc.total, 3000);
  assert.equal(dc.flag, null);
  assert.ok(Math.abs(rev.boqTotal - priced(rev).reduce((s, l) => s + l.total, 0)) < 1e-6, 'in the BOQ total');
  await ok(setLines(t.md, revisionId, [{ component: 'DC Circuit Breaker', categoryAdditionPct: 0.05, discountPct: 0.1 }]));
  await ok(api('PATCH', `/api/v1/commercial/revisions/${revisionId}`, { user: t.md, body: { engineeringInput: { ...INPUT, kWp: 35 } } }));
  rev = await stored(revisionId);
  dc = rev.boqLines.find(l => l.component === 'DC Circuit Breaker');
  assert.equal(dc.qty, 4, 'entered quantity kept on recalculation');
  assert.equal(dc.unitPrice, 750);
  assert.equal(dc.discountPct, 0.1);
  assert.equal(dc.categoryAdditionPct, 0.05);
  assertSellingConsistent(rev, 'with DC breaker');
  // removing it again: reset to auto -> back to the unpriced placeholder
  await ok(api('PATCH', `/api/v1/commercial/revisions/${revisionId}`, { user: t.md, body: { engineeringInput: { ...INPUT, kWp: 35 }, manualOverrides: { 'DC Circuit Breaker': null } } }));
  assert.equal((await stored(revisionId)).boqLines.find(l => l.component === 'DC Circuit Breaker').total, null);
  await ok(api('PATCH', `/api/v1/commercial/revisions/${revisionId}`, { user: t.md, body: { engineeringInput: { ...INPUT, kWp: 35 }, manualOverrides: { 'DC Circuit Breaker': { qty: 4, unitPrice: 750 } } } }));
  rev = await stored(revisionId);
  // export (MD: costs and the FINAL selling columns; the total row carries the net price)
  const csv = await (await fetch(`${baseUrl}/api/v1/commercial/revisions/${revisionId}/boq-export?format=csv`, { headers: { 'x-test-user': String(t.md._id) } })).text();
  const rows = csv.replace(/^﻿/, '').trim().split('\r\n');
  assert.match(rows[0], /Price after Category Addition \(excl\. VAT\)/);
  assert.match(rows[0], /Price after Discount \(final, excl\. VAT\)/);
  assert.ok(rows[0].indexOf('Price after Category Addition') < rows[0].indexOf('Price after Discount'), 'category addition column first');
  const dcRow = rows.findIndex(r => r.includes('DC circuit breaker'));
  const acRow = rows.findIndex(r => r.startsWith('7,'));
  assert.ok(dcRow > 0 && acRow > 0);
  assert.equal(dcRow, acRow + 1, 'directly below the AC breaker in the export');
  assert.ok(rows[rows.length - 1].startsWith('BOQ TOTAL'));
  assert.ok(rows[rows.length - 1].includes(String(rev.pricing.netExclVat)), 'selling total = net price');
});

// ------------------------------------------------------------------ 3. approval tasks

const tasksOf = user => api('GET', '/api/v1/commercial/approvals/tasks', { user });
const decide = (user, id, stage, status = 'Approved') => api('PATCH', `/api/v1/commercial/approvals/${id}/${stage}`, { user, body: { status, note: status === 'Rejected' ? 'Please revise the BOQ' : '' } });

maybeTest('3: approval tasks - each role sees exactly what it may sign now; tasks leave the list once decided; no price anywhere; procurement refused', async () => {
  const t = await team();
  const { revisionId, project } = await deal(t);
  await priceAllLines(api, t.md, revisionId);
  await CommercialRevision.updateOne({ _id: revisionId }, { $set: { 'pricing.grossProfitPct': 0.3 } });
  const other = await makeUser('Other Sales', ['sales']);
  const proc = await makeUser('Mona Procurement', ['procurement']);

  const tech = await tasksOf(t.tech);
  assert.equal(tech.status, 200, tech.text);
  assert.equal(tech.body.data.tasks.length, 1);
  const task = tech.body.data.tasks[0];
  assert.equal(task.stage, 'STAGE1');
  assert.equal(String(task.projectId), String(project._id));
  assert.equal(String(task.revisionId), String(revisionId));
  assert.equal(task.dealNumber, project.dealNumber);
  assert.equal(task.projectName, 'Enhancements deal');
  assert.match(task.customerName, /^Customer /);
  assert.equal(task.assignedRole, 'technical');
  assert.ok(task.submittedAt && task.stageLabel && task.requestedAction && task.status && task.workflowStatus);
  for (const forbidden of ['netExclVat', 'grossProfit', 'pricing', 'cogs', 'boqLines', 'salesBonus', 'ommission', 'unitPrice', 'supplier']) assert.ok(!tech.text.includes(forbidden), `no ${forbidden} in the response`);
  // the deal owner (Sales) may sign Stage 1; another Sales Engineer may not
  assert.equal((await tasksOf(t.sales)).body.data.tasks.length, 1);
  assert.equal((await tasksOf(other)).body.data.tasks.length, 0);
  // Stage 2 / MD roles: nothing before Stage 1
  for (const who of ['bdm', 'cd', 'md']) assert.equal((await tasksOf(t[who])).body.data.tasks.length, 0, who);
  assert.equal((await tasksOf(proc)).status, 403);

  // Technical signs Stage 1 -> gone for Technical and Sales; Stage 2 appears for the BDM and the S&C Director
  await ok(decide(t.tech, revisionId, 'STAGE1'));
  assert.equal((await tasksOf(t.tech)).body.data.tasks.length, 0);
  assert.equal((await tasksOf(t.sales)).body.data.tasks.length, 0);
  const bdmTasks = (await tasksOf(t.bdm)).body.data.tasks;
  assert.equal(bdmTasks.length, 1);
  assert.equal(bdmTasks[0].stage, 'STAGE2');
  assert.equal((await tasksOf(t.cd)).body.data.tasks[0].stage, 'STAGE2');
  // the BDM signs; the S&C Director still has it, the BDM no longer
  await ok(decide(t.bdm, revisionId, 'STAGE2'));
  assert.equal((await tasksOf(t.bdm)).body.data.tasks.length, 0);
  assert.equal((await tasksOf(t.cd)).body.data.tasks.length, 1);
  // a direct API approval of a stage the user cannot sign is refused (unchanged server rule)
  assert.equal((await decide(t.sales, revisionId, 'STAGE2')).status, 403);
  // the S&C Director returns it for revisions -> nobody has a task until it is recalculated
  await ok(decide(t.cd, revisionId, 'STAGE2', 'Rejected'));
  for (const who of ['tech', 'sales', 'bdm', 'cd', 'md']) assert.equal((await tasksOf(t[who])).body.data.tasks.length, 0, who);
});

maybeTest('3: MD sign-off tasks only when the MD must sign (never for a platform admin); a Draft revision, a Lost or archived deal has no tasks', async () => {
  const t = await team();
  const a = await deal(t);
  await priceAllLines(api, t.md, a.revisionId);
  // net above EGP 1.5M -> MD sign-off needed after Stages 1 and 2
  await CommercialRevision.updateOne({ _id: a.revisionId }, { $set: { 'pricing.grossProfitPct': 0.3, 'pricing.netExclVat': 2000000 } });
  await ok(decide(t.tech, a.revisionId, 'STAGE1'));
  await ok(decide(t.bdm, a.revisionId, 'STAGE2'));
  await ok(decide(t.cd, a.revisionId, 'STAGE2'));
  const md = (await tasksOf(t.md)).body.data.tasks;
  assert.equal(md.length, 1);
  assert.equal(md[0].stage, 'MD');
  assert.equal(md[0].apiStage, 'STAGE3');
  assert.ok(md[0].mdReasons.some(r => /Net price above/.test(r)));
  // a platform super admin holding only a non-MD Commercial role never gets the MD task
  seq += 1;
  const admin = await User.create({ name: 'Platform Admin', email: `admin.${seq}@reservia.test`, password: 'x', role: 'admin', type: 'online', globalSuperAdmin: true, systemMemberships: [{ system: 'COMMERCIAL', role: 'commercial_director', isActive: true }] });
  assert.equal((await tasksOf(admin)).body.data.tasks.length, 0);
  await ok(decide(t.md, a.revisionId, 'STAGE3'));
  assert.equal((await tasksOf(t.md)).body.data.tasks.length, 0);

  const b = await deal(t);
  await CommercialRevision.updateOne({ _id: b.revisionId }, { $set: { status: 'Draft' } });
  assert.equal((await tasksOf(t.tech)).body.data.tasks.length, 0, 'Draft: recalculation first');
  await CommercialRevision.updateOne({ _id: b.revisionId }, { $set: { status: 'Calculated' } });
  assert.equal((await tasksOf(t.tech)).body.data.tasks.length, 1);
  await mongoose.model('CommercialProject').updateOne({ _id: b.project._id }, { $set: { outcome: 'Lost' } });
  assert.equal((await tasksOf(t.tech)).body.data.tasks.length, 0, 'Lost deal');
  await mongoose.model('CommercialProject').updateOne({ _id: b.project._id }, { $set: { outcome: 'Open', archived: true } });
  assert.equal((await tasksOf(t.tech)).body.data.tasks.length, 0, 'archived deal');
});

// ------------------------------------------------------------------ 2. CRM lead on project creation

const Lead = () => mongoose.model('CrmLead');
const counts = async () => ({ projects: await mongoose.model('CommercialProject').countDocuments(), leads: await Lead().countDocuments() });
const HEADER = c => ({ name: 'Factory rooftop 250 kWp', customer: c._id, country: 'Egypt', region: REGION, category: 'On-Grid C&I', subCategory: 'Factory', scope: 'Supply & Installation' });
const CRM = { channel: 'referral', source: 'Referral', governorate: 'Cairo', estimatedKwp: 250, estimatedValueEgp: 3200000 };
const createProject = (user, body) => api('POST', '/api/v1/commercial/projects', { user, body });

maybeTest('2: MD and BDM create a project and its CRM lead (new lead, initial stage, mapped data, linked both ways, who and when recorded)', async () => {
  require('../../models/crm/leadModel');
  const t = await team();
  const c = await customer();
  await User.updateOne({ _id: c._id }, { $set: { email: 'buyer@factory.test' } });
  const r = await createProject(t.md, { ...HEADER(c), crmLead: CRM, requestId: 'form-1' });
  assert.equal(r.status, 201, r.text);
  const { project, crmLead } = r.body.data;
  assert.equal(crmLead.mode, 'created');
  const lead = await Lead().findById(crmLead._id).lean();
  assert.equal(lead.stage, 'new', 'the pipeline initial stage');
  assert.equal(lead.name, c.name);
  assert.equal(lead.phoneE164, `+20${c.phone.slice(1)}`);
  assert.equal(lead.email, 'buyer@factory.test');
  assert.equal(lead.channel, 'referral');
  assert.equal(lead.source, 'Referral');
  assert.equal(lead.segment, 'factory');
  assert.equal(lead.systemType, 'on_grid');
  assert.equal(lead.governorate, 'Cairo');
  assert.equal(lead.regionOverride, REGION);
  assert.equal(lead.systemSizeKwp, 250);
  assert.equal(lead.valueEgp, 3200000);
  assert.equal(String(lead.createdBy?._id || lead.createdBy), String(t.md._id));
  assert.equal(String(lead.commercial.project), String(project._id));
  assert.equal(lead.commercial.dealNumber, project.dealNumber);
  const stored = await mongoose.model('CommercialProject').findById(project._id).lean();
  assert.equal(String(stored.crmLead), String(lead._id));
  assert.equal(stored.crmLeadRef, lead.refCode);
  assert.equal(stored.crmLeadLink.mode, 'created');
  assert.equal(String(stored.crmLeadLink.by), String(t.md._id));
  assert.ok(stored.crmLeadLink.at);
  assert.equal(stored.estimatedKwp, 250);
  assert.equal(stored.estimatedValueEgp, 3200000);
  const history = await mongoose.model('CrmStageHistory').find({ lead: lead._id }).lean().catch(() => null);
  if (history) assert.deepEqual(history.map(h => [h.from, h.to]), [[null, 'new']]);
  const note = await mongoose.model('CrmActivity').findOne({ lead: lead._id }).lean().catch(() => null);
  if (note) assert.match(note.body, /Factory rooftop 250 kWp.*Ahmed MD/);

  // the BDM too
  const c2 = await customer();
  const b = await createProject(t.bdm, { ...HEADER(c2), crmLead: { estimatedKwp: 80, channel: 'phone', source: 'Google Ads' } });
  assert.equal(b.status, 201, b.text);
  assert.equal(b.body.data.crmLead.mode, 'created');

  // when the lead later reaches Proposal sent in the CRM, the handoff finds THIS project - no second one
  const handoff = require('../../services/crm/commercialHandoffService');
  const before = await counts();
  const sync = await handoff.syncLeadEvent(lead._id, 'proposal', { userId: t.md._id });
  assert.equal(sync.ok, true);
  assert.equal(sync.created, false);
  assert.equal(String(sync.project._id), String(project._id));
  assert.deepEqual(await counts(), before);
  // and a lead rename does not overwrite the Deal Engine project's own name
  await handoff.syncProjectNameFromLead({ ...lead, name: 'Renamed lead' });
  assert.equal((await mongoose.model('CommercialProject').findById(project._id).lean()).name, 'Factory rooftop 250 kWp');
});

maybeTest('2: other roles cannot create a project (direct API refused, nothing written); missing CRM channel/source refused', async () => {
  require('../../models/crm/leadModel');
  const t = await team();
  const c = await customer();
  const before = await counts();
  for (const who of ['cd', 'sales', 'tech']) {
    const r = await createProject(t[who], { ...HEADER(c), crmLead: CRM });
    assert.equal(r.status, 403, `${who}: ${r.text}`);
    assert.match(r.body.message, /MD or the BDM/);
  }
  const noCrm = await createProject(t.md, HEADER(c));
  assert.equal(noCrm.status, 400);
  assert.match(noCrm.body.message, /CRM channel/);
  assert.equal((await createProject(t.md, { ...HEADER(c), crmLead: { estimatedKwp: 80, channel: 'web_form', source: 'Other' } })).status, 400, 'automated channels are not typed by a person');
  assert.deepEqual(await counts(), before);
});

maybeTest('2: duplicate submissions create one project and one lead; a second project for the same customer and a non-Egyptian phone are refused', async () => {
  require('../../models/crm/leadModel');
  const t = await team();
  const c = await customer();
  const [r1, r2] = await Promise.all([createProject(t.md, { ...HEADER(c), crmLead: CRM, requestId: 'same-form' }), createProject(t.md, { ...HEADER(c), crmLead: CRM, requestId: 'same-form' })]);
  const statuses = [r1.status, r2.status].sort();
  assert.ok(statuses[0] === 200 || statuses[0] === 201, `${r1.text} | ${r2.text}`);
  assert.ok([200, 201, 409].includes(statuses[1]), `${r1.text} | ${r2.text}`);
  const r3 = await createProject(t.md, { ...HEADER(c), crmLead: CRM, requestId: 'same-form' });
  assert.equal(r3.status, 200, r3.text);
  assert.equal(r3.body.data.duplicate, true);
  assert.deepEqual(await counts(), { projects: 1, leads: 1 });
  // a new form session for the same customer: the lead already has its project -> refused, nothing written
  const again = await createProject(t.md, { ...HEADER(c), crmLead: CRM, requestId: 'other-form' });
  assert.equal(again.status, 409, again.text);
  assert.match(again.body.message, /already linked to Deal Engine project/);
  assert.deepEqual(await counts(), { projects: 1, leads: 1 });
  // a customer the CRM cannot hold (not an Egyptian mobile)
  seq += 1;
  const ksa = await User.create({ name: `KSA Customer ${seq}`, phone: '+966501234567', role: 'user', type: 'offline', isOffline: true });
  const k = await createProject(t.md, { ...HEADER(ksa), crmLead: CRM });
  assert.equal(k.status, 400, k.text);
  assert.match(k.body.message, /Egyptian mobile number/);
  assert.deepEqual(await counts(), { projects: 1, leads: 1 });
});

maybeTest('2: an existing unlinked CRM lead for the phone is linked, not duplicated or edited', async () => {
  require('../../models/crm/leadModel');
  const t = await team();
  const c = await customer();
  const leadService = require('../../services/crm/leadService');
  const { lead: existing } = await leadService.intakeLead({ name: 'Original Name', phone: c.phone, channel: 'phone', source: 'Meta Ads', segment: 'villa' }, { userId: t.bdm._id });
  await Lead().updateOne({ _id: existing._id }, { $set: { stage: 'qualified' } });
  const before = await Lead().findById(existing._id).lean();
  const r = await createProject(t.bdm, { ...HEADER(c), crmLead: CRM });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.data.crmLead.mode, 'linked');
  assert.equal(String(r.body.data.crmLead._id), String(existing._id));
  assert.equal(await Lead().countDocuments(), 1, 'no duplicate lead');
  const after = await Lead().findById(existing._id).lean();
  for (const k of ['name', 'stage', 'source', 'channel', 'segment', 'owner', 'refCode', 'valueEgp', 'systemSizeKwp']) assert.deepEqual(after[k], before[k], `${k} unchanged`);
  assert.equal(String(after.commercial.project), String(r.body.data.project._id));
  const p = await mongoose.model('CommercialProject').findById(r.body.data.project._id).lean();
  assert.equal(p.crmLeadLink.mode, 'linked');
  assert.equal(String(p.crmLead), String(existing._id));
});

maybeTest('2: if the CRM lead cannot be written, the project is not saved either (one transaction)', async () => {
  require('../../models/crm/leadModel');
  const t = await team();
  const c = await customer();
  const leadService = require('../../services/crm/leadService');
  const original = leadService.createLeadInSession;
  const before = await counts();
  leadService.createLeadInSession = async () => {
    throw new Error('simulated CRM failure');
  };
  const log = console.error;
  console.error = () => {};
  try {
    const r = await createProject(t.md, { ...HEADER(c), crmLead: CRM });
    assert.equal(r.status, 500);
  } finally {
    leadService.createLeadInSession = original;
    console.error = log;
  }
  assert.deepEqual(await counts(), before, 'no project and no lead');
  // and it works on the retry
  assert.equal((await createProject(t.md, { ...HEADER(c), crmLead: CRM })).status, 201);
});

// ------------------------------------------------------------------ 6. BOQ lines added on the BOQ tab (+ DC breaker item pick)

/** Two Approved suppliers quoting a seeded AC breaker item (a real Price Book item with offers). */
async function quotedBreaker() {
  const mk = code => CommercialSupplier.create({ code, legalName: `${code} Trading`, status: 'Approved' });
  const [A, B] = await Promise.all([mk('SUP-MA'), mk('SUP-MB')]);
  const item = await MaterialItem.findOne({ category: 'AC Breaker', archived: { $ne: true } });
  const until = new Date(Date.now() + 30 * 86400000);
  item.supplierPrices.push({ supplier: A._id, supplierCode: 'SUP-MA', unitPrice: 900, currency: 'EGP', checkedAt: new Date(), validUntil: until }, { supplier: B._id, supplierCode: 'SUP-MB', unitPrice: 950, currency: 'EGP', checkedAt: new Date(), validUntil: until });
  await item.save();
  return { A, B, item };
}
const manual = (user, id, body) => api('POST', `/api/v1/commercial/revisions/${id}/manual-lines`, { user, body });
const lineOf = (rev, component) => rev.boqLines.find(l => l.component === component);

maybeTest('6: BOQ-tab lines - added, validated, priced (Price Book with supplier switching, or a typed cost), kept and never duplicated by Recalculate, in the summary, discount and export; edited and removed', async () => {
  const t = await team();
  const { revisionId } = await deal(t);
  const { B, item } = await quotedBreaker();
  const engineCount = (await stored(revisionId)).boqLines.length;

  // validation
  assert.equal((await manual(t.md, revisionId, { component: 'Spare fuses', unit: 'pcs', qty: 0, unitPrice: 10 })).status, 400, 'quantity above 0');
  assert.equal((await manual(t.md, revisionId, { component: 'Spare fuses', qty: 2, unitPrice: 10 })).status, 400, 'unit required');
  assert.equal((await manual(t.md, revisionId, { component: 'PV Modules', unit: 'pcs', qty: 2, unitPrice: 10 })).status, 400, 'an engine line name');
  assert.equal((await manual(t.md, revisionId, { component: 'Spare fuses', unit: 'pcs', qty: 2 })).status, 400, 'item or cost');
  // who: Sales cannot add; the S&C Director may add only from the Price Book (no typed cost)
  assert.equal((await manual(t.sales, revisionId, { component: 'X', unit: 'pcs', qty: 1, unitPrice: 5 })).status, 403);
  assert.equal((await manual(t.cd, revisionId, { component: 'X', unit: 'pcs', qty: 1, unitPrice: 5 })).status, 403);

  // a typed-cost line (Technical) and a Price Book line (S&C Director)
  await ok(manual(t.tech, revisionId, { component: 'Monitoring dongle', description: 'WiFi data logger', costGroup: 'Accessories', unit: 'pcs', qty: 2, unitPrice: 1500 }));
  await ok(manual(t.cd, revisionId, { component: 'Spare breaker', unit: 'pcs', qty: 3, materialItemKey: item.key }));
  let rev = await stored(revisionId);
  assert.equal(rev.boqLines.length, engineCount + 2);
  const dongle = lineOf(rev, 'Monitoring dongle');
  assert.equal(dongle.source, 'manual');
  assert.equal(dongle.total, 3000);
  assert.equal(dongle.costGroup, 'Accessories');
  const spare = lineOf(rev, 'Spare breaker');
  assert.equal(spare.unitPrice, 900, 'Best Price from the Price Book');
  assert.equal(spare.total, 2700);
  assert.equal(spare.supplierComparison.offers.length >= 2, true, 'supplier comparison on the added line');
  assert.ok(Math.abs(rev.boqTotal - priced(rev).reduce((s, l) => s + l.total, 0)) < 1e-6, 'BOQ total includes them');

  // category addition + discount on the added line, then Recalculate twice: kept, not duplicated
  await ok(setLines(t.md, revisionId, [{ component: 'Spare breaker', categoryAdditionPct: 0.05, discountPct: 0.1 }, { component: 'Monitoring dongle', discountPct: 0.2 }]));
  for (let i = 0; i < 2; i += 1) await ok(api('PATCH', `/api/v1/commercial/revisions/${revisionId}`, { user: t.md, body: { engineeringInput: INPUT } }));
  rev = await stored(revisionId);
  assert.equal(rev.boqLines.length, engineCount + 2, 'no duplicates');
  assert.equal(rev.manualLines.length, 2);
  assert.equal(lineOf(rev, 'Spare breaker').discountPct, 0.1);
  assert.equal(lineOf(rev, 'Monitoring dongle').discountPct, 0.2);
  assertSellingConsistent(rev, 'manual lines after recalculation');
  const net0 = rev.pricing.netExclVat;

  // supplier switch on the added line: the dearer supplier, discount kept
  await ok(api('PATCH', `/api/v1/commercial/revisions/${revisionId}/boq-lines/${encodeURIComponent('Spare breaker')}/supplier`, { user: t.md, body: { supplierId: String(B._id), expectedUnitPrice: 950 } }));
  rev = await stored(revisionId);
  assert.equal(lineOf(rev, 'Spare breaker').unitPrice, 950);
  assert.equal(lineOf(rev, 'Spare breaker').discountPct, 0.1);
  assert.ok(rev.pricing.netExclVat > net0);
  assertSellingConsistent(rev, 'manual line supplier switch');
  // ... and the choice survives Recalculate
  await ok(api('PATCH', `/api/v1/commercial/revisions/${revisionId}`, { user: t.md, body: { engineeringInput: INPUT } }));
  assert.equal(lineOf(await stored(revisionId), 'Spare breaker').unitPrice, 950);

  // edit (quantity) and reopen (GET)
  const dongleId = rev.manualLines.find(m => m.component === 'Monitoring dongle')._id;
  await ok(api('PATCH', `/api/v1/commercial/revisions/${revisionId}/manual-lines/${dongleId}`, { user: t.tech, body: { qty: 5 } }));
  const reopened = (await api('GET', `/api/v1/commercial/revisions/${revisionId}`, { user: t.md })).body.data;
  assert.equal(lineOf(reopened, 'Monitoring dongle').total, 7500);
  assert.equal(lineOf(reopened, 'Monitoring dongle').discountPct, 0.2, 'discount kept on edit');
  // a role without cost access gets no typed cost back
  const proc = await makeUser('Mona Procurement', ['procurement']);
  const asProc = (await api('GET', `/api/v1/commercial/revisions/${revisionId}`, { user: proc })).body.data;
  assert.equal(asProc.manualLines.find(m => m.component === 'Monitoring dongle').unitPrice, undefined);

  // export includes the added lines
  const csv = await (await fetch(`${baseUrl}/api/v1/commercial/revisions/${revisionId}/boq-export?format=csv`, { headers: { 'x-test-user': String(t.md._id) } })).text();
  assert.match(csv, /Monitoring dongle/);
  assert.match(csv, /Spare breaker/);

  // remove one: gone after recalculation too; engineering lines untouched
  await ok(api('DELETE', `/api/v1/commercial/revisions/${revisionId}/manual-lines/${dongleId}`, { user: t.md }));
  await ok(api('PATCH', `/api/v1/commercial/revisions/${revisionId}`, { user: t.md, body: { engineeringInput: INPUT } }));
  rev = await stored(revisionId);
  assert.equal(lineOf(rev, 'Monitoring dongle'), undefined);
  assert.equal(rev.boqLines.length, engineCount + 1);
  assert.equal((await api('DELETE', `/api/v1/commercial/revisions/${revisionId}/manual-lines/${dongleId}`, { user: t.md })).status, 404);
});

maybeTest('1: DC Circuit Breaker - a Price Book item is picked on the BOQ tab: priced with supplier comparison and switching, kept on Recalculate, cleared back to the placeholder', async () => {
  const t = await team();
  const { revisionId } = await deal(t);
  const { B, item } = await quotedBreaker();
  const pick = body => api('PUT', `/api/v1/commercial/revisions/${revisionId}/boq-lines/${encodeURIComponent('DC Circuit Breaker')}/item`, { user: t.tech, body });
  assert.equal((await pick({ materialItemKey: item.key, qty: 0 })).status, 400);
  assert.equal((await api('PUT', `/api/v1/commercial/revisions/${revisionId}/boq-lines/${encodeURIComponent('PV Modules')}/item`, { user: t.tech, body: { materialItemKey: item.key, qty: 1 } })).status, 400, 'only the placeholder line');
  await ok(pick({ materialItemKey: item.key, qty: 4 }));
  let rev = await stored(revisionId);
  let dc = lineOf(rev, 'DC Circuit Breaker');
  const ix = rev.boqLines.indexOf(dc);
  assert.equal(rev.boqLines[ix - 1].component, 'AC Circuit Breaker', 'still directly below the AC breaker');
  assert.equal(dc.itemPicked, true);
  assert.equal(dc.qty, 4);
  assert.equal(dc.unitPrice, 900);
  assert.equal(dc.total, 3600);
  assert.equal(dc.flag, null);
  assert.ok(dc.supplierComparison && dc.supplierComparison.offers.length >= 2);
  await ok(setLines(t.md, revisionId, [{ component: 'DC Circuit Breaker', discountPct: 0.1 }]));
  await ok(api('PATCH', `/api/v1/commercial/revisions/${revisionId}/boq-lines/${encodeURIComponent('DC Circuit Breaker')}/supplier`, { user: t.md, body: { supplierId: String(B._id), expectedUnitPrice: 950 } }));
  await ok(api('PATCH', `/api/v1/commercial/revisions/${revisionId}`, { user: t.md, body: { engineeringInput: INPUT } }));
  rev = await stored(revisionId);
  dc = lineOf(rev, 'DC Circuit Breaker');
  assert.equal(dc.unitPrice, 950, 'supplier choice kept');
  assert.equal(dc.qty, 4);
  assert.equal(dc.discountPct, 0.1, 'discount kept');
  assertSellingConsistent(rev, 'DC breaker picked');
  await ok(api('DELETE', `/api/v1/commercial/revisions/${revisionId}/boq-lines/${encodeURIComponent('DC Circuit Breaker')}/item`, { user: t.tech }));
  dc = lineOf(await stored(revisionId), 'DC Circuit Breaker');
  assert.equal(dc.total, null);
  assert.match(dc.flag, /Manual entry required/);
});
