const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');

// BOQ "Pricing" tab (2 Dec 2026): GET /commercial/revisions/:id/pricing-breakdown is the MD's ONLY -
// over the REAL routes with a separate authenticated user per role. Every other Deal Engine role, a
// platform administrator without a Deal Engine membership, and one WITH a non-md membership are
// refused; the breakdown reconciles with the revision's stored pricing; and no other role's revision
// response carries the markup or the breakdown. Local database only.

const DB_URI = process.env.TEST_DB_URI || 'mongodb://127.0.0.1:27017/reversia_test_pricing_breakdown?replicaSet=testset';
if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(DB_URI)) throw new Error(`Refusing to run against a non-local database: ${DB_URI}`);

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
    allowedTo: () => (req, res, next) => next(),
  },
};

let User, CommercialProject, CommercialRevision, pricing;
let server, baseUrl;
let seq = 0;

before(async () => {
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  CommercialProject = require('../../models/commercial/commercialProjectModel');
  CommercialRevision = require('../../models/commercial/commercialRevisionModel');
  pricing = require('../../services/commercial/commercialPricingService');
  await Promise.all([User.init(), CommercialProject.init(), CommercialRevision.init()]);
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/v1/commercial/revisions', require('../../routes/commercial/revisionRoute'));
  app.use(require('../../middleware/errorMiddleware'));
  server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise(r => server.close(r));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  const names = (await mongoose.connection.db.listCollections().toArray()).map(c => c.name);
  await Promise.all(names.map(n => mongoose.connection.collection(n).deleteMany({})));
});

const api = async (url, user) => {
  const res = await fetch(`${baseUrl}/api/v1/commercial/revisions${url}`, { headers: user ? { 'x-test-user': String(user._id) } : {} });
  return { status: res.status, body: await res.json().catch(() => null) };
};
function mkUser(name, memberships = [], extra = {}) {
  seq++;
  return User.create({ name, email: `u${seq}.${Date.now()}@reservia.test`, password: 'x', type: 'online', role: 'operator', systemMemberships: memberships, ...extra });
}
const dealEngine = role => [{ system: 'COMMERCIAL', role, isActive: true }];

const LEVERS = { overheadPct: 0.1, contingencyPct: 0.02, profitPct: 0.1, salesBonusPct: 0.055, engineeringIncentivePct: 0.05 };

async function seedRevision() {
  const customer = await mkUser('Customer');
  const project = await CommercialProject.create({ projectCode: 'ONG-000901', name: 'Pricing tab deal', customer: customer._id, country: 'Egypt', region: 'Cairo - 10th of Ramadan', category: 'On-Grid C&I', dealNumber: 'DEAL-2026-901' });
  const base = [
    { lineNo: 1, component: 'PV Modules', unit: 'pcs', qty: 100, unitPrice: 4000, total: 400000, categoryAdditionPct: 0.19, discountPct: 0.03, supplierCode: 'SUP-0002', supplierName: 'Delta', priceSource: 'supplier',
      supplierComparison: { status: 'best', best: { supplierCode: 'SUP-0002', supplierName: 'Delta', unitPrice: 4000 }, offers: [{ supplierCode: 'SUP-0002', supplierName: 'Delta', unitPrice: 4000, valid: true }, { supplierCode: 'SUP-0001', supplierName: 'Cairo', unitPrice: 4200, valid: true }] } },
    { lineNo: 2, component: 'Solar Inverters', unit: 'pcs', qty: 1, unitPrice: 150000, total: 150000, categoryAdditionPct: 0.1, discountPct: 0 },
    { lineNo: 3, component: 'Installation', unit: 'kWp', qty: 50, unitPrice: 440, total: 22000, categoryAdditionPct: 0, discountPct: 0.05 },
    { lineNo: '7.1', component: 'DC Circuit Breaker', unit: 'pcs', qty: null, unitPrice: null, total: null, categoryAdditionPct: 0.19, discountPct: 0 },
  ];
  const priced = pricing.priceLines(base, LEVERS);
  const boqLines = base.map((l, i) => ({ ...l, finalLineTotal: l.total == null ? null : priced[i].finalLineTotal, lineSellingTotal: l.total == null ? null : priced[i].lineSellingTotal, lineAfterCategoryAddition: l.total == null ? null : priced[i].lineAfterCategoryAddition }));
  const cogs = 572000;
  const p = pricing.priceCommercialRevision({ cogs, kWp: 50, vatPct: 0.14, ...LEVERS, lines: base });
  const revision = await CommercialRevision.create({ project: project._id, revisionNumber: 1, status: 'Calculated', boqLines, boqTotal: cogs, pricing: p });
  return { project, revision, pricingStored: p };
}

test('MD only: the MD gets the breakdown; every other Deal Engine role and platform administrators without an md membership are refused (403)', async () => {
  const { revision } = await seedRevision();
  const md = await mkUser('Mona MD', dealEngine('md'));
  assert.equal((await api(`/${revision._id}/pricing-breakdown`, md)).status, 200);
  for (const role of ['commercial_director', 'sales', 'bdm', 'technical', 'marketing', 'procurement', 'member']) {
    // eslint-disable-next-line no-await-in-loop
    const u = await mkUser(`role ${role}`, dealEngine(role));
    // eslint-disable-next-line no-await-in-loop
    const r = await api(`/${revision._id}/pricing-breakdown`, u);
    assert.equal(r.status, 403, `${role}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.lines, undefined, `${role} gets no data`);
  }
  const hr = await mkUser('Hala HR', [{ system: 'HR', role: 'hr', isActive: true }]);
  assert.equal((await api(`/${revision._id}/pricing-breakdown`, hr)).status, 403, 'HR (no Deal Engine membership)');
  const platformAdmin = await mkUser('Pat Platform', [{ system: 'ERP', role: 'admin', isActive: true }], { role: 'admin', isPlatformAdmin: true, globalSuperAdmin: true });
  assert.equal((await api(`/${revision._id}/pricing-breakdown`, platformAdmin)).status, 403, 'platform admin without a Deal Engine membership');
  const adminDirector = await mkUser('Sam Super Director', [...dealEngine('commercial_director'), { system: 'ERP', role: 'admin', isActive: true }], { role: 'admin', isPlatformAdmin: true, globalSuperAdmin: true });
  assert.equal((await api(`/${revision._id}/pricing-breakdown`, adminDirector)).status, 403, 'platform admin with a non-md Deal Engine role');
  const inactiveMd = await mkUser('Former MD', [{ system: 'COMMERCIAL', role: 'md', isActive: false }]);
  assert.equal((await api(`/${revision._id}/pricing-breakdown`, inactiveMd)).status, 403, 'an inactive md membership');
  assert.equal((await api(`/${revision._id}/pricing-breakdown`, null)).status, 401);
});

test('the breakdown reconciles with the stored revision: per line markup, addition, discount, Final Line Total, selling, GP and margin; totals = the project stack', async () => {
  const { revision, pricingStored } = await seedRevision();
  const md = await mkUser('Mona MD', dealEngine('md'));
  const { body } = await api(`/${revision._id}/pricing-breakdown`, md);
  const d = body.data;
  const pv = d.lines.find(l => l.component === 'PV Modules');
  const factor = 1 + 0.22 * (1 + 0.105);
  assert.equal(pv.lineCost, 400000);
  assert.equal(pv.unitCost, 4000);
  assert.equal(pv.categoryAdditionAmt, 76000, '19% of the line cost');
  assert.equal(pv.discountAmt, 12000, '3% of the line cost');
  assert.equal(pv.finalLineTotal, 464000);
  assert.equal(pv.markupAmt, Math.round(400000 * (factor - 1) * 100) / 100);
  assert.equal(pv.sellingTotal, Math.round((464000 + 400000 * (factor - 1)) * 100) / 100);
  assert.deepEqual(pv.supplierOffers.map(o => [o.supplierCode, o.unitPrice]), [['SUP-0002', 4000], ['SUP-0001', 4200]]);
  assert.equal(pv.selectedSupplier.supplierCode, 'SUP-0002');
  assert.ok(pv.grossProfitPct > 0 && pv.grossProfitPct < 1);
  const dc = d.lines.find(l => l.component === 'DC Circuit Breaker');
  assert.equal(dc.lineCost, null);
  assert.deepEqual(d.totals.unpricedLines, ['DC Circuit Breaker']);
  // Totals reconcile with the stored project pricing.
  const close = (a, b) => Math.abs(a - b) < 0.05;
  assert.ok(close(d.totals.lineCost, pricingStored.cogs));
  assert.ok(close(d.totals.sellingTotal, pricingStored.netExclVat), 'sum of selling = net excl. VAT');
  assert.ok(close(d.totals.categoryAdditionAmt, pricingStored.categoryAdditionAmt));
  assert.ok(close(d.totals.discountAmt, pricingStored.discountAmt));
  assert.ok(close(d.totals.finalLineTotal, pricingStored.finalLinesTotal));
  assert.ok(close(d.totals.markupAmt, pricingStored.basePrice - pricingStored.cogs));
  assert.ok(close(d.totals.grossProfit, pricingStored.grossProfit), 'sum of line GP = project GP');
  assert.ok(close(d.project.grossProfitPct, pricingStored.grossProfitPct));
  // Config v13 summary: no "base price" any more; EBITDA (= the stored operating profit of a v12 revision) instead.
  assert.equal(d.project.basePrice, undefined);
  assert.ok(close(d.project.ebitda, pricingStored.operatingProfit));
});

test('no leak: other roles’ revision responses carry no markup or breakdown; technical sees costs and Final Line Total but no selling, markup or GP', async () => {
  const { revision } = await seedRevision();
  for (const role of ['sales', 'bdm', 'commercial_director', 'marketing']) {
    // eslint-disable-next-line no-await-in-loop
    const u = await mkUser(`role ${role}`, dealEngine(role));
    // eslint-disable-next-line no-await-in-loop
    const r = await api(`/${revision._id}`, u);
    const text = JSON.stringify(r.body.data);
    assert.ok(!/markupAmt|supplierOffers|"breakdown"/.test(text), `${role} response has no breakdown fields`);
  }
  const tech = await mkUser('Tarek Technical', dealEngine('technical'));
  const t = (await api(`/${revision._id}`, tech)).body.data;
  const line = t.boqLines.find(l => l.component === 'PV Modules');
  assert.equal(line.unitPrice, 4000, 'technical keeps costs (decision: costs, no GP/markup)');
  assert.equal(line.finalLineTotal, 464000);
  for (const k of ['lineSellingTotal', 'lineAfterCategoryAddition', 'unitSellingPrice', 'lineMargin', 'lineMarginPct', 'markupAmt']) assert.equal(line[k], undefined, `technical: no ${k}`);
  assert.equal(t.pricing.grossProfit, undefined);
  assert.equal(t.pricing.basePrice, undefined);
  const member = await mkUser('Mo Member', dealEngine('member'));
  const m = (await api(`/${revision._id}`, member)).body.data;
  if (m.boqLines) for (const l of m.boqLines) assert.equal(l.finalLineTotal, undefined, 'no cost-derived figures without cost access');
});
