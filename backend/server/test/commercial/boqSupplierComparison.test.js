const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');
const priceAllLines = require('./priceAllLines');

// Supplier-aware BOQ: automatic supplier price comparison, Best Price selection, manual supplier
// override with persistent re-pricing, Reset to Best Price, invalid selections, summary, GP, proposal,
// ERP and permissions. Part A is pure (always runs). Part B needs a LOCAL replica-set Mongo
// (TEST_DB_URI - never the cluster in backend/.env) and goes through the real routes.

const { compareOffers, effectivePrice, scoreOffer, normalizeUnit, linePriceFields, releaseBlockers } = require('../../services/commercial/supplierPricing');
const { applySupplierSelections, supplierSummary, selectionsFromLines } = require('../../services/commercial/boqSupplierSelection');

const NOW = new Date('2026-11-29T10:00:00Z');
const DAY = 86400000;
const FUTURE = new Date(NOW.getTime() + 60 * DAY);
const PAST = new Date(NOW.getTime() - 2 * DAY);
const sup = (id, code, status, legalName = `${code} Ltd`) => [id, { _id: id, code, status, legalName }];
const SUPPLIERS = new Map([
  sup('a', 'SUP-A', 'Approved'), sup('b', 'SUP-B', 'Approved'), sup('c', 'SUP-C', 'Approved'),
  sup('d', 'SUP-D', 'Conditional'), sup('e', 'SUP-E', 'Suspended'), sup('f', 'SUP-F', 'Approved'), sup('g', 'SUP-G', 'Approved'),
]);
const offer = (supplier, code, unitPrice, extra = {}) => ({ supplier, supplierCode: code, unitPrice, currency: 'EGP', checkedAt: NOW, validUntil: FUTURE, availability: 'In stock', ...extra });
const item = (supplierPrices, extra = {}) => ({ key: 'Jinko | JKM475M | 475W', unit: 'pcs', unitPrice: 5000, currency: 'EGP', effectiveDate: NOW, referenceCheckedAt: NOW, supplierPrices, ...extra });

/** A BOQ line built the way boqService builds a Price Book line. */
function lineFor(it, qty = 10, extra = {}) {
  const info = effectivePrice(it, SUPPLIERS, NOW, { USD: 50 });
  return { component: 'PV Modules', description: 'JKM475M', unit: 'pcs', qty, unitPrice: info.unitPrice, total: qty * info.unitPrice, source: 'auto', autoQty: null, autoUnitPrice: null, ...linePriceFields(info, it.key), ...extra };
}

// ------------------------------------------------------------------ A. comparison engine

test('1 + 2 + 6. several offers for one item: the lowest valid Approved price is the Best Price and priced by default', () => {
  const it = item([offer('c', 'SUP-C', 1450), offer('a', 'SUP-A', 1200), offer('b', 'SUP-B', 1350)]);
  const cmp = compareOffers(it, SUPPLIERS, NOW);
  assert.equal(cmp.best.supplierCode, 'SUP-A');
  assert.equal(cmp.best.unitPrice, 1200);
  assert.deepEqual(cmp.offers.map(o => o.supplierCode), ['SUP-A', 'SUP-B', 'SUP-C']);
  assert.equal(cmp.validCount, 3);
  const info = effectivePrice(it, SUPPLIERS, NOW);
  assert.equal(info.source, 'supplier');
  assert.equal(info.unitPrice, 1200);
  assert.equal(info.supplierCode, 'SUP-A');
  const [line] = applySupplierSelections([lineFor(it)]);
  assert.equal(line.supplierComparison.status, 'best');
  assert.equal(line.supplierComparison.selected.supplierCode, 'SUP-A');
  assert.equal(line.total, 12000);
});

test('existing tiers kept: a cheaper Conditional offer does not beat a valid Approved one; it is used (flagged) only without one', () => {
  const both = compareOffers(item([offer('d', 'SUP-D', 900), offer('a', 'SUP-A', 1200)]), SUPPLIERS, NOW);
  assert.equal(both.best.supplierCode, 'SUP-A');
  const onlyConditional = effectivePrice(item([offer('d', 'SUP-D', 900)]), SUPPLIERS, NOW);
  assert.equal(onlyConditional.supplierCode, 'SUP-D');
  assert.deepEqual(onlyConditional.flags, ['CONDITIONAL SUPPLIER']);
});

test('3. expired, suspended and unlisted offers are excluded from the Best Price; an expired offer is used (flagged) only when nothing valid exists', () => {
  const it = item([offer('f', 'SUP-F', 700, { validUntil: PAST }), offer('e', 'SUP-E', 500), offer('zz', 'SUP-Z', 400), offer('b', 'SUP-B', 1350)]);
  const cmp = compareOffers(it, SUPPLIERS, NOW);
  assert.equal(cmp.best.supplierCode, 'SUP-B');
  const f = cmp.offers.find(o => o.supplierCode === 'SUP-F');
  assert.equal(f.eligible, true);
  assert.equal(f.valid, false);
  assert.match(f.issues.join(), /expired/);
  assert.equal(cmp.offers.find(o => o.supplierCode === 'SUP-E').eligible, false);
  assert.equal(cmp.offers.find(o => o.supplierCode === 'SUP-Z').eligible, false);
  // only the expired one is eligible: used as before, flagged RECHECK PRICE, status "review"
  const only = item([offer('f', 'SUP-F', 700, { validUntil: PAST }), offer('e', 'SUP-E', 500)]);
  const info = effectivePrice(only, SUPPLIERS, NOW);
  assert.equal(info.supplierCode, 'SUP-F');
  assert.ok(info.flags.includes('RECHECK PRICE'));
  const [line] = applySupplierSelections([lineFor(only)]);
  assert.equal(line.supplierComparison.status, 'review');
  assert.equal(line.supplierComparison.selectable, false, 'no valid offer to choose from');
  // nothing eligible at all: the Reference price ("No supplier price available")
  const [ref] = applySupplierSelections([lineFor(item([offer('e', 'SUP-E', 500)]))]);
  assert.equal(ref.priceSource, 'reference');
  assert.equal(ref.unitPrice, 5000);
  assert.equal(ref.supplierComparison.status, 'reference');
});

test('4. technically different products are never compared: each item has its own offers, and a manual choice does not follow a changed item', () => {
  const c185 = item([offer('a', 'SUP-A', 900), offer('b', 'SUP-B', 800)], { key: 'Elsewedy | 3x185 | ', unit: 'm' });
  const c240 = item([offer('a', 'SUP-A', 1200)], { key: 'Elsewedy | 3x240 | ', unit: 'm' });
  assert.deepEqual(compareOffers(c185, SUPPLIERS, NOW).offers.map(o => o.unitPrice), [800, 900]);
  assert.deepEqual(compareOffers(c240, SUPPLIERS, NOW).offers.map(o => o.unitPrice), [1200]);
  // the engineer resized the cable: the manual choice made for 3x185 is not applied to 3x240
  const sel = new Map([['AC Cable', { mode: 'manual', supplier: 'a', supplierCode: 'SUP-A', materialItemKey: c185.key }]]);
  const [line] = applySupplierSelections([lineFor(c240, 100, { component: 'AC Cable', unit: 'm' })], sel);
  assert.equal(line.supplierComparison.status, 'best');
  assert.equal(line.supplierComparison.selection, null);
  assert.match(line.supplierComparison.notice, /3x185/);
});

test('5. currencies and units: a foreign quote is compared at the CURRENT rate; without a rate or in another unit it is not comparable (flagged, never auto-selected)', () => {
  const usd = offer('c', 'SUP-C', 999, { currency: 'USD', foreignPrice: 20, fxRate: 49.95 });
  const it = item([usd, offer('a', 'SUP-A', 1200)]);
  const withRate = compareOffers(it, SUPPLIERS, NOW, { USD: 50 });
  assert.equal(withRate.best.supplierCode, 'SUP-C');
  assert.equal(withRate.best.unitPrice, 1000, '20 USD x 50 (current rate, not the upload-day 49.95)');
  const noRate = compareOffers(it, SUPPLIERS, NOW, {});
  assert.equal(noRate.best.supplierCode, 'SUP-A');
  const c = noRate.offers.find(o => o.supplierCode === 'SUP-C');
  assert.equal(c.valid, false);
  assert.match(c.issues.join(), /exchange rate/);
  // unit: quoted per roll for an item priced per metre
  const cable = item([offer('a', 'SUP-A', 50, { unit: 'roll' }), offer('b', 'SUP-B', 90, { unit: 'Meter' })], { unit: 'm' });
  const cc = compareOffers(cable, SUPPLIERS, NOW);
  assert.equal(cc.best.supplierCode, 'SUP-B', '"Meter" is the same unit as "m"');
  assert.match(cc.offers.find(o => o.supplierCode === 'SUP-A').issues.join(), /per "roll"/);
  assert.equal(normalizeUnit('Metres'), 'm');
  assert.equal(normalizeUnit('PC'), 'pcs');
  assert.equal(normalizeUnit(''), null);
  // an offer without a recorded unit is taken to be in the item's unit (every price recorded before)
  assert.equal(scoreOffer(offer('a', 'SUP-A', 10), SUPPLIERS.get('a'), cable, NOW, null).valid, true);
});

test('tie at the lowest price: deterministic (lower supplier code), and reported', () => {
  const it = item([offer('g', 'SUP-G', 1200), offer('a', 'SUP-A', 1200), offer('b', 'SUP-B', 1300)]);
  for (let i = 0; i < 3; i += 1) {
    const cmp = compareOffers({ ...it, supplierPrices: [...it.supplierPrices].reverse() }, SUPPLIERS, NOW);
    assert.equal(cmp.best.supplierCode, 'SUP-A');
    assert.deepEqual(cmp.tie, ['SUP-G']);
  }
});

test('7 + 8. manual override: the line is priced at the chosen offer, Best Price kept, difference shown; line total = qty x selected price', () => {
  const it = item([offer('a', 'SUP-A', 1200), offer('b', 'SUP-B', 1350), offer('c', 'SUP-C', 1450)]);
  const sel = new Map([['PV Modules', { mode: 'manual', supplier: 'b', supplierCode: 'SUP-B', materialItemKey: it.key }]]);
  const [line] = applySupplierSelections([lineFor(it, 10)], sel);
  const c = line.supplierComparison;
  assert.equal(c.status, 'manual');
  assert.equal(c.best.supplierCode, 'SUP-A');
  assert.equal(c.best.unitPrice, 1200);
  assert.equal(c.selected.supplierCode, 'SUP-B');
  assert.equal(line.unitPrice, 1350);
  assert.equal(line.supplierCode, 'SUP-B');
  assert.equal(line.priceSource, 'supplier');
  assert.equal(c.priceDifference, 150);
  assert.equal(line.total, 13500);
  // a typed unit-price override still wins over the supplier price (the supplier price becomes the auto baseline)
  const overridden = lineFor(it, 10, { source: 'override', unitPrice: 1000, total: 10000, autoUnitPrice: 1200, autoQty: 10 });
  const [o] = applySupplierSelections([overridden], sel);
  assert.equal(o.unitPrice, 1000);
  assert.equal(o.autoUnitPrice, 1350);
  assert.equal(o.total, 10000);
});

test('9 + 15. summary: Best-Price vs selected totals, savings, manual override cost, missing and unpriced lines', () => {
  const pv = item([offer('a', 'SUP-A', 1200), offer('b', 'SUP-B', 1350), offer('c', 'SUP-C', 1450)]);
  const inv = item([offer('a', 'SUP-A', 30000), offer('b', 'SUP-B', 31000)], { key: 'Huawei | 60KTL | ' });
  const noOffers = item([], { key: 'Local | MCB 50 A | ', unitPrice: 410 });
  const sel = new Map([['PV Modules', { mode: 'manual', supplier: 'b', supplierCode: 'SUP-B', materialItemKey: pv.key }]]);
  const lines = applySupplierSelections([
    lineFor(pv, 10),
    lineFor(inv, 1, { component: 'Solar Inverters' }),
    lineFor(noOffers, 1, { component: 'AC Circuit Breaker' }),
    { component: 'Installation', unit: 'kWp', qty: 30, unitPrice: 440, total: 13200, materialItemKey: null },
    { component: 'AC Cable Lugs', unit: 'set', qty: 2, unitPrice: null, total: null, materialItemKey: null },
  ], sel);
  const s = supplierSummary(lines);
  assert.equal(s.items, 5);
  assert.equal(s.bestPriceTotal, 10 * 1200 + 30000);
  assert.equal(s.selectedTotal, 10 * 1350 + 30000);
  assert.equal(s.manualOverrideCost, 1500);
  assert.equal(s.manualCount, 1);
  assert.equal(s.bestPriceSavings, 10 * (1450 - 1200) + (31000 - 30000));
  assert.equal(s.missingSupplierPriceCount, 1, 'the breaker has no supplier offer');
  assert.equal(s.unpricedCount, 1, 'the lugs have no price at all');
  assert.equal(s.fullyPriced, false);
  // the BOQ total is the sum of the line totals (as before)
  assert.equal(lines.reduce((t, l) => t + (l.total || 0), 0), 13500 + 30000 + 410 + 13200);
});

test('14. a chosen offer that becomes invalid: never silently switched - priced at Best Price, flagged, and it blocks release', () => {
  const it = item([offer('a', 'SUP-A', 1200), offer('b', 'SUP-B', 1350, { validUntil: PAST })]);
  const sel = new Map([['PV Modules', { mode: 'manual', supplier: 'b', supplierCode: 'SUP-B', materialItemKey: it.key }]]);
  const [line] = applySupplierSelections([lineFor(it, 10)], sel);
  assert.equal(line.supplierComparison.status, 'selection-invalid');
  assert.match(line.supplierComparison.selection.invalidReason, /expired/);
  assert.equal(line.unitPrice, 1200);
  assert.equal(supplierSummary([line]).invalidSelectionCount, 1);
  // the selection stays stored (it is not dropped) until it is replaced or reset
  assert.equal(selectionsFromLines([line]).get('PV Modules').supplier, 'b');
  const blockers = releaseBlockers({ ruleVersion: 'x', boqLines: [line] });
  assert.ok(blockers.some(b => /no longer valid/.test(b)), blockers.join());
});

// ------------------------------------------------------------------ B. database / routes

const DB_URI = process.env.TEST_DB_URI;
const RUN = !!DB_URI;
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

let User, CommercialRevision, MaterialItem, CommercialSupplier;
let server, baseUrl;
const REGION = 'Cairo - 10th of Ramadan';
const INPUT = { kWp: 30, pvModuleModel: 'JKM475M-7RL3', structureType: 'Hangar Roof', acLengthM: 20, annualConsumptionKwh: 60000 };

before(async () => {
  if (!RUN) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  CommercialRevision = require('../../models/commercial/commercialRevisionModel');
  MaterialItem = require('../../models/commercial/materialItemModel');
  CommercialSupplier = require('../../models/commercial/supplierModel');
  require('../../models/inventory/productModel');
  require('../../models/categoryModel');
  await Promise.all([User.init(), MaterialItem.init()]);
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
const m = (system, role) => ({ system, role, isActive: true });
async function makeUser(name, memberships) {
  seq += 1;
  return User.create({ name, email: `${name.toLowerCase().replace(/\s+/g, '.')}.${seq}@reservia.test`, password: 'x', role: 'operator', type: 'online', systemMemberships: memberships });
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
    md: await makeUser('Ahmed MD', [m('COMMERCIAL', 'md')]),
    cd: await makeUser('Sara Director', [m('COMMERCIAL', 'commercial_director')]),
    sales: await makeUser('Omar Sales', [m('COMMERCIAL', 'sales')]),
    tech: await makeUser('Tarek Tech', [m('COMMERCIAL', 'technical')]),
    proc: await makeUser('Mona Procurement', [m('COMMERCIAL', 'procurement')]),
    bdm: await makeUser('Hany BDM', [m('COMMERCIAL', 'bdm')]),
  };
}
async function deal(t) {
  const customer = await User.create({ name: `Customer ${++seq}`, phone: `0100000${String(seq).padStart(4, '0')}`, role: 'user', type: 'offline', isOffline: true });
  const p = await api('POST', '/api/v1/commercial/projects', { user: t.md, body: { crmLead: { estimatedKwp: 80, channel: 'phone', source: 'Referral' }, name: 'Supplier BOQ deal', customer: customer._id, country: 'Egypt', region: REGION, category: 'On-Grid C&I', scope: 'Supply & Installation' } });
  assert.equal(p.status, 201, p.text);
  const r = await api('POST', `/api/v1/commercial/revisions/project/${p.body.data.project._id}`, { user: t.md, body: { engineeringInput: INPUT } });
  assert.equal(r.status, 201, r.text);
  return { project: p.body.data.project, revision: r.body.data };
}
const select = (user, id, component, body) => api('PATCH', `/api/v1/commercial/revisions/${id}/boq-lines/${encodeURIComponent(component)}/supplier`, { user, body });
const recalc = (user, id, engineeringInput = INPUT) => api('PATCH', `/api/v1/commercial/revisions/${id}`, { user, body: { engineeringInput } });
const stored = id => CommercialRevision.findById(id).lean();
const pv = rev => rev.boqLines.find(l => l.component === 'PV Modules');

/** Three Approved suppliers + one Conditional + one Suspended quoting the seeded PV module (all real records, local DB). */
async function quotePvModule() {
  const mk = (code, status) => CommercialSupplier.create({ code, legalName: `${code} Trading`, status });
  const [A, B, C, D, E] = await Promise.all([mk('SUP-A', 'Approved'), mk('SUP-B', 'Approved'), mk('SUP-C', 'Approved'), mk('SUP-D', 'Conditional'), mk('SUP-E', 'Suspended')]);
  const item = await MaterialItem.findOne({ category: 'PV Modules', model: 'JKM475M-7RL3' });
  const now = new Date();
  const until = new Date(Date.now() + 30 * 86400000);
  const entry = (s, unitPrice) => ({ supplier: s._id, supplierCode: s.code, unitPrice, currency: 'EGP', checkedAt: now, validUntil: until, availability: 'In stock' });
  item.supplierPrices.push(entry(A, 4000), entry(B, 4100), entry(C, 4250), entry(D, 3900), entry(E, 3000));
  await item.save();
  return { A, B, C, D, E, item };
}

maybeTest('1/2/6 end to end: every offer is compared and the lowest valid Approved price prices the line by default', async () => {
  const t = await team();
  const { A } = await quotePvModule();
  const { revision } = await deal(t);
  const rev = await stored(revision._id);
  const line = pv(rev);
  const c = line.supplierComparison;
  assert.equal(c.status, 'best');
  assert.equal(c.best.supplierCode, 'SUP-A');
  assert.equal(String(c.best.supplier), String(A._id));
  assert.equal(line.unitPrice, 4000);
  assert.equal(line.total, line.qty * 4000);
  assert.deepEqual(c.offers.map(o => o.supplierCode), ['SUP-A', 'SUP-B', 'SUP-C', 'SUP-D', 'SUP-E']);
  assert.equal(c.offers.find(o => o.supplierCode === 'SUP-E').eligible, false);
  assert.ok(rev.supplierSummary);
  assert.equal(rev.supplierSummary.bestPriceTotal >= line.qty * 4000, true);
});

maybeTest('7/8/9/16 manual override: Supplier B prices the line, totals, COGS, price stack and GP all recalculated and saved', async () => {
  const t = await team();
  const { B } = await quotePvModule();
  const { revision } = await deal(t);
  const before = await stored(revision._id);
  // 30 Nov 2026 (A3 / D-8): the supplier sets the unit cost - the Technical Engineer (or the MD) chooses it.
  const r = await select(t.tech, revision._id, 'PV Modules', { supplierId: String(B._id), expectedUnitPrice: 4100 });
  assert.equal(r.status, 200, r.text);
  const rev = await stored(revision._id);
  const line = pv(rev);
  assert.equal(line.supplierComparison.status, 'manual');
  assert.equal(line.supplierComparison.best.supplierCode, 'SUP-A');
  assert.equal(line.supplierComparison.best.unitPrice, 4000);
  assert.equal(line.supplierCode, 'SUP-B');
  assert.equal(line.unitPrice, 4100);
  assert.equal(line.supplierComparison.priceDifference, 100);
  assert.equal(line.total, line.qty * 4100);
  assert.equal(String(line.vendor), String(B._id), 'the procurement vendor follows the manual choice');
  // subtotal and pricing follow (existing cost-plus formula)
  assert.equal(Math.round(rev.boqTotal * 100), Math.round(rev.boqLines.reduce((s, l) => s + (l.total || 0), 0) * 100));
  assert.equal(Math.round((rev.boqTotal - before.boqTotal) * 100) / 100, line.qty * 100);
  assert.equal(rev.pricing.cogs, rev.boqTotal);
  const { priceBoq } = require('../../services/commercial/boqService');
  const expected = priceBoq({ boqTotal: rev.boqTotal, kWp: rev.pricing.designKwp, vatPct: rev.pricing.vatPct, levers: rev.pricingConfigApplied.levers });
  assert.equal(rev.pricing.netExclVat, expected.netExclVat);
  assert.equal(rev.pricing.grossProfit, expected.grossProfit);
  assert.equal(rev.pricing.grossProfitPct, expected.grossProfitPct);
  assert.notEqual(rev.pricing.grossProfit, before.pricing.grossProfit);
  assert.equal(rev.supplierSummary.manualCount, 1);
  assert.equal(rev.supplierSummary.manualOverrideCost, line.qty * 100);
  // the response names what moved (same recalculation notice as any recalculation)
  assert.ok(r.body.data.recalcSummary);
});

maybeTest('10/11/12/13/19 the choice survives refresh, recalculation and a new revision; Reset to Best Price restores A; no duplicate lines', async () => {
  const t = await team();
  const { B } = await quotePvModule();
  const { project, revision } = await deal(t);
  assert.equal((await select(t.md, revision._id, 'PV Modules', { supplierId: String(B._id) })).status, 200);
  // 11 refresh: the stored revision as the API returns it
  const got = await api('GET', `/api/v1/commercial/revisions/${revision._id}`, { user: t.md });
  assert.equal(pv(got.body.data).supplierComparison.status, 'manual');
  assert.equal(pv(got.body.data).supplierCode, 'SUP-B');
  // 13 engineering recalculation (same and changed quantities) keeps the choice
  assert.equal((await recalc(t.md, revision._id, { ...INPUT, kWp: 40 })).status, 200);
  let rev = await stored(revision._id);
  assert.equal(pv(rev).supplierCode, 'SUP-B');
  assert.equal(pv(rev).total, pv(rev).qty * 4100);
  // 12 a new revision (reopening the deal with new inputs) carries it
  const r2 = await api('POST', `/api/v1/commercial/revisions/project/${project._id}`, { user: t.md, body: { engineeringInput: { ...INPUT, kWp: 35 } } });
  assert.equal(r2.status, 201, r2.text);
  rev = await stored(r2.body.data._id);
  assert.equal(rev.revisionNumber, 2);
  assert.equal(pv(rev).supplierComparison.status, 'manual');
  assert.equal(pv(rev).supplierCode, 'SUP-B');
  // 19 one line per component, whatever happened
  const comps = rev.boqLines.map(l => l.component);
  assert.equal(new Set(comps).size, comps.length);
  // 10 Reset to Best Price
  const reset = await select(t.md, rev._id, 'PV Modules', { supplierId: null });
  assert.equal(reset.status, 200, reset.text);
  rev = await stored(rev._id);
  assert.equal(pv(rev).supplierComparison.status, 'best');
  assert.equal(pv(rev).supplierCode, 'SUP-A');
  assert.equal(pv(rev).unitPrice, 4000);
  assert.equal(pv(rev).vendor ?? null, null, 'the vendor set by the choice is cleared');
  assert.equal(rev.supplierSummary.manualCount, 0);
  assert.equal((await select(t.md, rev._id, 'PV Modules', { supplierId: null })).status, 400, 'already on Best Price');
});

maybeTest('stale price guard and invalid offers: a price that moved since the page loaded is refused (409); an expired/suspended/foreign-item offer is refused (400)', async () => {
  const t = await team();
  const { B, C, E } = await quotePvModule();
  const { revision } = await deal(t);
  const stale = await select(t.md, revision._id, 'PV Modules', { supplierId: String(B._id), expectedUnitPrice: 3999 });
  assert.equal(stale.status, 409);
  assert.match(stale.body.message, /is now 4100/);
  assert.equal(pv(await stored(revision._id)).supplierComparison.status, 'best', 'nothing applied');
  assert.equal((await select(t.md, revision._id, 'PV Modules', { supplierId: String(E._id) })).status, 400);
  await MaterialItem.updateOne({ category: 'PV Modules', model: 'JKM475M-7RL3', 'supplierPrices.supplierCode': 'SUP-C' }, { $set: { 'supplierPrices.$.validUntil': new Date(Date.now() - 86400000) } });
  const expired = await select(t.md, revision._id, 'PV Modules', { supplierId: String(C._id) });
  assert.equal(expired.status, 400);
  assert.match(expired.body.message, /expired/);
  // a supplier with no offer for this item
  const other = await CommercialSupplier.create({ code: 'SUP-X', legalName: 'X', status: 'Approved' });
  assert.equal((await select(t.md, revision._id, 'PV Modules', { supplierId: String(other._id) })).status, 400);
  // a line without supplier offers (not a Price Book item)
  assert.equal((await select(t.md, revision._id, 'Installation', { supplierId: String(B._id) })).status, 400);
});

maybeTest('14 the chosen supplier is suspended: the next recalculation flags the line (priced at Best Price), Stage 2 approval is blocked until it is fixed', async () => {
  const t = await team();
  const { B } = await quotePvModule();
  const { revision } = await deal(t);
  await priceAllLines(api, t.md, revision._id);
  assert.equal((await select(t.md, revision._id, 'PV Modules', { supplierId: String(B._id) })).status, 200);
  await CommercialSupplier.updateOne({ _id: B._id }, { $set: { status: 'Suspended' } });
  assert.equal((await recalc(t.md, revision._id)).status, 200);
  let rev = await stored(revision._id);
  const line = pv(rev);
  assert.equal(line.supplierComparison.status, 'selection-invalid');
  assert.match(line.supplierComparison.selection.invalidReason, /Suspended/);
  assert.equal(line.supplierCode, 'SUP-A', 'priced at the Best Price meanwhile - visibly, not silently');
  assert.equal(rev.supplierSummary.invalidSelectionCount, 1);
  const wf = await api('GET', `/api/v1/commercial/approvals/${revision._id}/workflow`, { user: t.md });
  assert.equal(wf.status, 200, wf.text);
  const stage2 = wf.body.data.stages.find(s => s.key === 'STAGE2');
  assert.match(stage2.approveBlockedReason || '', /BOQ supplier selection/);
  const { releaseCheck } = require('../../services/commercial/proposalService');
  const rc = await releaseCheck(revision._id);
  assert.ok(JSON.stringify(rc).includes('no longer valid'), JSON.stringify(rc));
  // fixed by choosing a valid supplier
  const { C } = { C: await CommercialSupplier.findOne({ code: 'SUP-C' }) };
  assert.equal((await select(t.md, revision._id, 'PV Modules', { supplierId: String(C._id) })).status, 200);
  rev = await stored(revision._id);
  assert.equal(pv(rev).supplierComparison.status, 'manual');
  assert.equal(rev.supplierSummary.invalidSelectionCount, 0);
});

maybeTest('15 a Price Book line with no supplier offer stays visible, priced at its Reference price and counted as missing; nothing invented', async () => {
  const t = await team();
  const { revision } = await deal(t);
  const rev = await stored(revision._id);
  const line = pv(rev);
  assert.equal(line.supplierComparison.status, 'reference');
  assert.equal(line.priceSource, 'reference');
  assert.equal(line.supplierComparison.offers.length, 0);
  assert.ok(rev.supplierSummary.missingSupplierPriceCount >= 1);
  // the lug line has no price at all: the BOQ is not reported as fully priced
  assert.equal(rev.supplierSummary.fullyPriced, false);
});

maybeTest('17 proposal pricing follows the selected supplier; the proposal snapshot never carries supplier offers', async () => {
  const t = await team();
  const { B } = await quotePvModule();
  const { revision } = await deal(t);
  assert.equal((await select(t.md, revision._id, 'PV Modules', { supplierId: String(B._id) })).status, 200);
  const rev = await CommercialRevision.findById(revision._id);
  const { buildProposalData, withoutSupplierOffers } = require('../../services/commercial/proposalService');
  const stripped = withoutSupplierOffers(rev.boqLines);
  assert.ok(stripped.every(l => l.supplierComparison === undefined));
  assert.equal(stripped.find(l => l.component === 'PV Modules').unitPrice, 4100, 'line prices kept');
  // The data a proposal (customer and internal copy) is rendered from: the revision's own pricing, no offers.
  const project = await mongoose.model('CommercialProject').findById(rev.project);
  const { proposalSettings } = require('../../services/commercial/dealEngineSettings');
  const settings = proposalSettings(await require('../../services/commercial/pricingConfigService').getActiveConfig());
  const data = buildProposalData({ project, revision: rev, proposalNumber: 'P-TEST', issueDate: new Date(), settings });
  assert.ok(!JSON.stringify(data).includes('supplierComparison'));
  assert.ok(!JSON.stringify(data).includes('SUP-A'), 'no other supplier name or code');
  assert.equal(data.pricing.netExclVat, rev.pricing.netExclVat);
  assert.equal(data.pricing.cogs, rev.boqTotal);
  const { previewProposal } = require('../../services/commercial/proposalService');
  // Client retest 18 Dec 2026: this fixture still has unpriced lines (the DC Circuit Breaker placeholder,
  // AC Cable Lugs) - the CUSTOMER copy is refused, naming them; the internal copy still renders.
  await assert.rejects(() => previewProposal(rev._id, { copy: 'customer' }), /no price \(AC Cable Lugs, DC Circuit Breaker\)/);
  const preview = await previewProposal(rev._id, { copy: 'internal' });
  assert.ok(preview.pdf.length > 1000);
});

maybeTest('18 ERP: the BOQ transfer uses the selected supplier cost and the material identity; the line vendor is the chosen supplier', async () => {
  const t = await team();
  const { B, item } = await quotePvModule();
  const Category = mongoose.model('Category');
  const Product = mongoose.model('Product');
  const category = await Category.create({ name: { en: 'Solar', ar: 'شمسي' } });
  const product = await Product.create({ type: 'product', title: { en: 'JKM475M-7RL3 PV Module', ar: 'لوح' }, description: { en: 'd', ar: 'د' }, category: category._id });
  await MaterialItem.updateOne({ _id: item._id }, { $set: { erpProduct: product._id } });
  const { revision } = await deal(t);
  assert.equal((await select(t.md, revision._id, 'PV Modules', { supplierId: String(B._id) })).status, 200);
  const rev = await stored(revision._id);
  const { buildErpBoqLines } = require('../../services/crm/wonToErpService');
  const { lines } = await buildErpBoqLines(rev.boqLines);
  const erp = lines.find(l => String(l.product) === String(product._id));
  assert.ok(erp, JSON.stringify(lines));
  assert.equal(erp.quantity, pv(rev).qty);
  assert.equal(erp.unitPrice, 4100, 'the selected supplier price, not the Best Price');
  assert.equal(String(pv(rev).vendor), String(B._id));
  // re-running the transfer builds the same lines (no duplicates)
  const again = await buildErpBoqLines(rev.boqLines);
  assert.equal(again.lines.length, lines.length);
});

maybeTest('20 permissions (30 Nov B3 / A3): the cost editors (Technical, MD) choose a supplier; cost roles see the offers; roles without cost access never receive them', async () => {
  const t = await team();
  const { B } = await quotePvModule();
  const { revision } = await deal(t);
  // Unit cost = Technical Engineer and MD only: Sales, BDM, S&C Director and Procurement are refused.
  for (const role of ['sales', 'bdm', 'cd', 'proc']) {
    const r = await select(t[role], revision._id, 'PV Modules', { supplierId: String(B._id) });
    assert.equal(r.status, 403, `${role}: ${r.text}`);
  }
  // Procurement (no cost access): no offers, no summary, no unit price, no supplier identities.
  const got = await api('GET', `/api/v1/commercial/revisions/${revision._id}`, { user: t.proc });
  assert.equal(got.status, 200);
  assert.ok(!got.text.includes('supplierComparison'), 'procurement received supplier offers');
  assert.ok(!got.text.includes('supplierSummary'), 'procurement received the costing summary');
  assert.ok(!got.text.includes('"unitPrice"'), 'procurement received a unit price');
  assert.ok(!got.text.includes('SUP-C') && !got.text.includes('SUP-B'), "procurement received other suppliers' identities");
  // Every cost role sees the comparison (the Technical Engineer included).
  for (const role of ['md', 'cd', 'sales', 'bdm', 'tech']) {
    const g = await api('GET', `/api/v1/commercial/revisions/${revision._id}`, { user: t[role] });
    assert.ok(pv(g.body.data).supplierComparison, `${role} sees the comparison`);
  }
  // the offers live on the BOQ line only - never copied into the stored engineering result
  assert.ok(!JSON.stringify((await stored(revision._id)).engineeringResult).includes('comparison'));
  assert.equal((await select(t.tech, revision._id, 'PV Modules', { supplierId: String(B._id) })).status, 200);
  assert.equal(pv(await stored(revision._id)).supplierCode, 'SUP-B');
});

maybeTest('supplier upload: the quoted unit is recorded only when the file states it, and a different unit is warned in the preview', async () => {
  const { buildPreview } = require('../../services/commercial/priceListUploadService');
  const seeded = await MaterialItem.findOne({ category: 'PV Modules', model: 'JKM475M-7RL3' }).lean();
  const [b, mo, s] = seeded.key.split('|').map(x => x.trim());
  const supplier = { _id: new mongoose.Types.ObjectId(), terms: { currency: 'EGP' } };
  const headers = ['Category', 'Brand', 'Model', 'Spec', 'Price', 'Rated', 'Unit'];
  const row = unit => ({ Category: 'PV Modules', Brand: b, Model: mo, Spec: s, Price: 4000, Rated: 475, Unit: unit });
  const withUnit = await buildPreview({ supplier, headers, rows: [row('roll')], validityDate: null, mapping: { category: 'Category', brand: 'Brand', model: 'Model', spec: 'Spec', unitPrice: 'Price', ratedValue: 'Rated', unit: 'Unit' } });
  assert.equal(withUnit.rows[0].unitGiven, true);
  assert.ok(withUnit.rows[0].warnings.some(w => /per "roll"/.test(w)), JSON.stringify(withUnit.rows[0]));
  const noUnit = await buildPreview({ supplier, headers, rows: [row('')], validityDate: null, mapping: { category: 'Category', brand: 'Brand', model: 'Model', spec: 'Spec', unitPrice: 'Price', ratedValue: 'Rated' } });
  assert.equal(noUnit.rows[0].unitGiven, false);
  assert.deepEqual(noUnit.rows[0].warnings, []);
});
