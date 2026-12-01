const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');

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
  const p = await api('POST', '/api/v1/commercial/projects', { user: by, body: { name: 'Enhancements deal', customer: c._id, country: 'Egypt', region: REGION, category: 'On-Grid C&I', scope: 'Supply & Installation', crmLead: { channel: 'phone', source: 'Referral' } } });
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

/** Every priced line's selling figures follow from its own cost, category addition and discount; the lines sum to the net price. */
function assertSellingConsistent(rev, label) {
  const p = rev.pricing;
  const pool = p.overheadPct + p.contingencyPct + p.profitPct;
  const markup = 1 + pool * (1 + p.salesBonusPct + p.engineeringIncentivePct);
  let sum = 0;
  for (const l of priced(rev)) {
    const expected = l.total * markup * (1 + l.categoryAdditionPct) * (1 - l.discountPct);
    assert.ok(Math.abs(l.lineSellingTotal - expected) < 0.011, `${label}: ${l.component} line selling ${l.lineSellingTotal} vs ${expected}`);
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
  assert.match(rows[0], /Unit Selling Price \(final, excl\. VAT\)/);
  assert.match(rows[0], /Line Selling Total Price \(final, excl\. VAT\)/);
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
