const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');
const priceAllLines = require('./priceAllLines');

// Part A3 (30 Nov 2026) - per-line category addition and discount, and D10 per-person limits.
// Acceptance (Part E): "Set 10% category addition and 5% discount on one BOQ line: only that line
// changes; the BOQ summary, Feasibility and Proposal update. Sales Engineer or BDM edits a BOQ unit
// cost: refused. Technical Engineer edits category or discount: saved, with no selling price shown.
// Technical Engineer opens Feasibility, the BOQ price summary or a BOQ export with selling prices:
// refused." Pure pricing tests always run; the HTTP ones need a LOCAL replica set (TEST_DB_URI).

const { priceCommercialRevision, priceLines } = require('../../services/commercial/commercialPricingService');

const DB_URI = process.env.TEST_DB_URI;
const RUN = !!DB_URI;
const maybeTest = RUN ? test : test.skip;

const LEVERS = { overheadPct: 0.1, contingencyPct: 0.02, profitPct: 0.1, salesBonusPct: 0.055, engineeringIncentivePct: 0.05 };

// ------------------------------------------------------------------ pure

test('A3: the same percentages on every line give exactly the revision-level price', () => {
  const lines = [{ component: 'A', qty: 10, unitPrice: 1000, total: 10000 }, { component: 'B', qty: 2, unitPrice: 2500, total: 5000 }, { component: 'C', qty: 1, unitPrice: null, total: null }];
  const flat = priceCommercialRevision({ cogs: 15000, vatPct: 0.14, ...LEVERS, categoryAdditionPct: 0.19, discountPct: 0.03 });
  const perLine = priceCommercialRevision({ cogs: 15000, vatPct: 0.14, ...LEVERS, lines: lines.map(l => ({ ...l, categoryAdditionPct: 0.19, discountPct: 0.03 })) });
  for (const k of ['netExclVat', 'grossInclVat', 'categoryAdditionAmt', 'discountAmt', 'grossProfit', 'operatingProfit']) assert.ok(Math.abs(flat[k] - perLine[k]) < 1e-6, k);
  assert.ok(Math.abs(perLine.categoryAdditionPct - 0.19) < 1e-12);
  assert.ok(Math.abs(perLine.discountPct - 0.03) < 1e-12);
});

test('A3 (2 Dec 2026): selling = cost x markup build + cost x (category addition - discount), both % of the line cost; line total = qty x unit selling price', () => {
  const [a, b] = priceLines([{ component: 'A', qty: 10, unitPrice: 1000, total: 10000, categoryAdditionPct: 0.1, discountPct: 0.05 }, { component: 'B', qty: 4, unitPrice: 500, total: 2000, categoryAdditionPct: 0, discountPct: 0.5 }], LEVERS);
  const markup = 1 + (0.1 + 0.02 + 0.1) * (1 + 0.055 + 0.05);
  assert.ok(Math.abs(a.unitSellingPrice - (1000 * markup + 1000 * (0.1 - 0.05))) < 1e-9);
  assert.equal(a.finalLineTotal, 10000 * (1 + 0.1 - 0.05));
  assert.ok(Math.abs(a.lineSellingTotal - 10 * a.unitSellingPrice) < 1e-9);
  assert.equal(a.belowCost, false);
  // 2000 x 1.2431 - 50% x 2000 = 1486.2 < 2000: below cost
  assert.equal(b.belowCost, true);
  assert.ok(b.lineMargin < 0);
});

// ------------------------------------------------------------------ HTTP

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

let User, CommercialRevision, server, baseUrl;
const REGION = 'Cairo - 10th of Ramadan';
const INPUT = { kWp: 30, pvModuleModel: 'JKM475M-7RL3', structureType: 'Hangar Roof', acLengthM: 20, annualConsumptionKwh: 60000 };

before(async () => {
  if (!RUN) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  CommercialRevision = require('../../models/commercial/commercialRevisionModel');
  require('../../models/commercial/materialItemModel');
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
async function deal(t) {
  const customer = await User.create({ name: `Customer ${++seq}`, phone: `0100000${String(seq).padStart(4, '0')}`, role: 'user', type: 'offline', isOffline: true });
  const p = await api('POST', '/api/v1/commercial/projects', { user: t.md, body: { crmLead: { estimatedKwp: 80, channel: 'phone', source: 'Referral' }, name: 'Line pricing deal', customer: customer._id, country: 'Egypt', region: REGION, category: 'On-Grid C&I', scope: 'Supply & Installation' } });
  assert.equal(p.status, 201, p.text);
  await mongoose.model('CommercialProject').updateOne({ _id: p.body.data.project._id }, { $set: { owner: t.sales._id } });
  const r = await api('POST', `/api/v1/commercial/revisions/project/${p.body.data.project._id}`, { user: t.md, body: { engineeringInput: INPUT } });
  assert.equal(r.status, 201, r.text);
  return { project: p.body.data.project, revisionId: r.body.data._id };
}
const setLines = (user, id, lines) => api('PATCH', `/api/v1/commercial/revisions/${id}/line-pricing`, { user, body: { lines } });
const sign = (user, id, stage) => api('PATCH', `/api/v1/commercial/approvals/${id}/${stage}`, { user, body: { status: 'Approved', note: '' } });
const stored = id => CommercialRevision.findById(id).lean();
const pricedLine = rev => rev.boqLines.find(l => typeof l.total === 'number' && l.total > 0);

maybeTest('A3: a new calculation prices every line with the category default and 0% discount; the lines sum to the net price', async () => {
  const t = await team();
  const { revisionId } = await deal(t);
  const rev = await stored(revisionId);
  const priced = rev.boqLines.filter(l => typeof l.total === 'number');
  assert.ok(priced.length > 2);
  for (const l of priced) {
    assert.ok(Math.abs(l.categoryAdditionPct - rev.pricingConfigApplied.levers.categoryAdditionPct) < 1e-12, l.component);
    assert.equal(l.discountPct, 0);
    assert.ok(Math.abs(l.lineSellingTotal - l.qty * l.unitSellingPrice) < 1e-6, l.component);
  }
  const sum = priced.reduce((s, l) => s + l.lineSellingTotal, 0);
  assert.ok(Math.abs(sum - rev.pricing.netExclVat) < 0.01, `lines ${sum} vs net ${rev.pricing.netExclVat}`);
});

maybeTest('A3 (Part E): 10% category addition and 5% discount on ONE line - only that line changes; summary and feasibility follow; sign-offs reset', async () => {
  const t = await team();
  const { revisionId } = await deal(t);
  await priceAllLines(api, t.md, revisionId);
  await CommercialRevision.updateOne({ _id: revisionId }, { $set: { 'pricing.grossProfitPct': 0.3 } });
  assert.equal((await sign(t.tech, revisionId, 'STAGE1')).status, 200);
  const before = await stored(revisionId);
  const target = pricedLine(before);
  const others = before.boqLines.filter(l => l.component !== target.component);

  const res = await setLines(t.bdm, revisionId, [{ component: target.component, categoryAdditionPct: 0.1, discountPct: 0.05 }]);
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.body.data.linePricing.changed, [target.component]);
  assert.deepEqual(res.body.data.linePricing.approvalsReset, ['STAGE1']);
  const after = await stored(revisionId);
  const changed = after.boqLines.find(l => l.component === target.component);
  assert.equal(changed.categoryAdditionPct, 0.1);
  assert.equal(changed.discountPct, 0.05);
  for (const o of others) {
    const now = after.boqLines.find(l => l.component === o.component);
    assert.equal(now.lineSellingTotal, o.lineSellingTotal, `${o.component} unchanged`);
    assert.equal(now.unitPrice, o.unitPrice, `${o.component} cost unchanged`);
  }
  assert.equal(after.boqTotal, before.boqTotal, 'costs are not re-read');
  const expectedNet = before.pricing.netExclVat - target.lineSellingTotal + changed.lineSellingTotal;
  assert.ok(Math.abs(after.pricing.netExclVat - expectedNet) < 0.01);
  assert.notEqual(after.pricing.netExclVat, before.pricing.netExclVat);
  assert.ok(before.feasibility, 'On-Grid has a feasibility');
  assert.notEqual(JSON.stringify(after.feasibility), JSON.stringify(before.feasibility), 'feasibility recomputed on the new price');
  assert.equal(after.stage1.status, 'Pending');
  assert.equal(after.stage1.requiresReapproval, true);

  // the same values again: nothing saved, nothing reset
  const again = await setLines(t.bdm, revisionId, [{ component: target.component, categoryAdditionPct: 0.1, discountPct: 0.05 }]);
  assert.equal(again.status, 200);
  assert.deepEqual(again.body.data.linePricing.changed, []);
});

maybeTest('A3 (Part E): Technical sets category/discount and the line supplier discount - saved, no selling price back; Sales/BDM editing a unit cost - refused; nobody sets a policy lever on a project', async () => {
  const t = await team();
  const { revisionId } = await deal(t);
  const line = pricedLine(await stored(revisionId));
  const res = await setLines(t.tech, revisionId, [{ component: line.component, categoryAdditionPct: 0.12 }]);
  assert.equal(res.status, 200, res.text);
  const l = res.body.data.boqLines.find(x => x.component === line.component);
  assert.equal(l.categoryAdditionPct, 0.12);
  for (const k of ['unitSellingPrice', 'lineSellingTotal', 'lineMargin', 'lineMarginPct', 'belowCost']) assert.equal(l[k], undefined, k);
  // 17 Dec 2026: Technical VIEWS the supplier discount % actually applied to the line (the stored
  // value, as the MD sees it) - never its amount or the list figures - and EDITS it per line.
  const mdView = (await stored(revisionId)).boqLines.find(x => x.component === line.component);
  assert.equal(typeof l.supplierDiscountPct, 'number', 'Technical sees the applied supplier discount %');
  assert.equal(l.supplierDiscountPct, mdView.supplierDiscountPct);
  for (const k of ['supplierDiscountAmt', 'listUnitPrice', 'listTotal']) assert.equal(l[k], undefined, k);
  const newSd = Math.abs(mdView.supplierDiscountPct - 0.07) > 1e-9 ? 0.07 : 0.09;
  const sdWrite = await setLines(t.tech, revisionId, [{ component: line.component, supplierDiscountPct: newSd }]);
  assert.equal(sdWrite.status, 200, `Technical sets a line's supplier discount: ${sdWrite.text}`);
  assert.deepEqual(sdWrite.body.data.linePricing.changed, [line.component]);
  const sdStored = (await stored(revisionId)).boqLines.find(x => x.component === line.component);
  assert.equal(sdStored.supplierDiscountPct, newSd, 'stored on the line');
  assert.equal(sdStored.supplierDiscountSource, 'override');
  // The net cost follows the new % (list cost x (1 - supplier discount)), and moved from before.
  assert.ok(Math.abs(sdStored.netTotal - sdStored.listTotal * (1 - newSd)) < 1e-6, `net ${sdStored.netTotal} vs list ${sdStored.listTotal}`);
  assert.ok(Math.abs(sdStored.netTotal - mdView.netTotal) > 1e-6, 'net cost changed');
  assert.equal(sdStored.listTotal, mdView.listTotal, 'list cost unchanged');
  // Technical's response shows the new % and net cost - still no selling figures, amount or list figures.
  const sdLine = sdWrite.body.data.boqLines.find(x => x.component === line.component);
  assert.equal(sdLine.supplierDiscountPct, newSd);
  assert.equal(sdLine.supplierDiscountSource, 'override');
  assert.ok(Math.abs(sdLine.netTotal - sdStored.netTotal) < 1e-9, 'Technical sees the new net cost');
  for (const k of ['unitSellingPrice', 'lineSellingTotal', 'lineMargin', 'lineMarginPct', 'belowCost', 'unitAfterCategoryAddition', 'lineAfterCategoryAddition', 'markupBuild', 'supplierDiscountAmt', 'listUnitPrice', 'listTotal']) {
    assert.equal(sdLine[k], undefined, `after the supplier-discount write: ${k}`);
  }
  assert.equal(sdWrite.body.data.feasibility, undefined);
  assert.equal(sdWrite.body.data.pricing.netExclVat, undefined);
  assert.equal(sdWrite.body.data.linePricing.belowCostLines, undefined);
  // Sales (boqMarkup edit, supplier discount view only) is still refused.
  const salesSd = await setLines(t.sales, revisionId, [{ component: line.component, supplierDiscountPct: 0.2 }]);
  assert.equal(salesSd.status, 403, salesSd.text);
  assert.match(salesSd.body.message, /supplier discount is for the MD or the Technical Engineer/);
  assert.equal((await stored(revisionId)).boqLines.find(x => x.component === line.component).supplierDiscountPct, newSd, 'unchanged by the refused write');
  assert.equal(res.body.data.feasibility, undefined);
  assert.equal(res.body.data.pricing.netExclVat, undefined, 'no price summary for Technical');
  assert.equal(res.body.data.linePricing.belowCostLines, undefined);
  // 17 Dec 2026: + the supplier discount % (view only) - still percentages only.
  assert.deepEqual(Object.keys(res.body.data.pricing).sort(), ['categoryAdditionPct', 'discountPct', 'supplierDiscountPct'], 'percentages only');
  // the BOQ export for Technical has the percentages but no selling column
  const exp = await fetch(`${baseUrl}/api/v1/commercial/revisions/${revisionId}/boq-export?format=csv`, { headers: { 'x-test-user': String(t.tech._id) } });
  const csv = await exp.text();
  assert.equal(exp.status, 200);
  assert.match(csv, /Category Addition %/);
  assert.doesNotMatch(csv, /Price after Category Addition|Price after Discount/);
  const expMd = await (await fetch(`${baseUrl}/api/v1/commercial/revisions/${revisionId}/boq-export?format=csv`, { headers: { 'x-test-user': String(t.md._id) } })).text();
  assert.match(expMd, /Price after Category Addition/);
  assert.match(expMd, /Price after Discount/);

  // unit cost: Technical / MD only
  for (const who of ['sales', 'bdm']) {
    const r = await api('PATCH', `/api/v1/commercial/revisions/${revisionId}`, { user: t[who], body: { manualOverrides: { [line.component]: { unitPrice: 1 } } } });
    assert.equal(r.status, 403, `${who}: ${r.text}`);
    assert.match(r.body.message, /unit cost is set by the Technical Engineer or the MD/);
  }
  // policy levers: no per-project editing, the MD included
  for (const who of ['md', 'cd']) {
    const r = await api('PATCH', `/api/v1/commercial/revisions/${revisionId}`, { user: t[who], body: { engineeringInput: INPUT, pricingOverrides: { profitPct: 0.3 }, overrideReason: 'test' } });
    assert.equal(r.status, 403, `${who}: ${r.text}`);
    assert.match(r.body.message, /only from Pricing Configuration/);
  }
  // marketing views only; procurement has no access
  const mkt = await makeUser('Menna Marketing', ['marketing']);
  assert.equal((await setLines(mkt, revisionId, [{ component: line.component, discountPct: 0.01 }])).status, 403);
});

maybeTest('A3: a discount that takes a line below cost is flagged and needs the MD sign-off; recalculating keeps the per-line values', async () => {
  const t = await team();
  const { revisionId } = await deal(t);
  const line = pricedLine(await stored(revisionId));
  const res = await setLines(t.md, revisionId, [{ component: line.component, discountPct: 0.45 }]);
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.body.data.linePricing.belowCostLines, [line.component]);
  const wf = await api('GET', `/api/v1/commercial/approvals/${revisionId}/workflow`, { user: t.md });
  assert.ok((wf.body.data.mdSignoffReasons || []).some(r => r.includes('below cost') && r.includes(line.component)), JSON.stringify(wf.body.data.mdSignoffReasons));

  // out of range is refused
  assert.equal((await setLines(t.md, revisionId, [{ component: line.component, discountPct: 0.9 }])).status, 400);

  // a recalculation keeps the line's own values
  const rc = await api('PATCH', `/api/v1/commercial/revisions/${revisionId}`, { user: t.md, body: { engineeringInput: INPUT } });
  assert.equal(rc.status, 200, rc.text);
  const after = (await stored(revisionId)).boqLines.find(l => l.component === line.component);
  assert.equal(after.discountPct, 0.45);
  assert.equal(after.belowCost, true);
});

maybeTest('A3: a revision priced before per-line pricing keeps its price when recalculated (its revision-level values seed every line)', async () => {
  const t = await team();
  const { revisionId } = await deal(t);
  const rev = await stored(revisionId);
  // make it look like an old revision: no per-line values, revision-level 19% / 4%
  const legacyLines = rev.boqLines.map(l => ({ ...l, categoryAdditionPct: null, discountPct: null, unitSellingPrice: null, lineSellingTotal: null, lineMargin: null, lineMarginPct: null, belowCost: false }));
  const flat = priceCommercialRevision({ cogs: rev.boqTotal, kWp: rev.pricing.designKwp, vatPct: rev.pricing.vatPct, ...LEVERSOf(rev.pricing), categoryAdditionPct: 0.19, discountPct: 0.04 });
  await CommercialRevision.updateOne({ _id: revisionId }, { $set: { boqLines: legacyLines, 'pricing.categoryAdditionPct': 0.19, 'pricing.discountPct': 0.04, 'pricing.netExclVat': flat.netExclVat } });
  const rc = await api('PATCH', `/api/v1/commercial/revisions/${revisionId}`, { user: t.md, body: { engineeringInput: INPUT } });
  assert.equal(rc.status, 200, rc.text);
  const after = await stored(revisionId);
  assert.ok(Math.abs(after.pricing.netExclVat - flat.netExclVat) < 0.01, `${after.pricing.netExclVat} vs ${flat.netExclVat}`);
  assert.ok(after.boqLines.filter(l => typeof l.total === 'number').every(l => l.categoryAdditionPct === 0.19 && l.discountPct === 0.04));
});
function LEVERSOf(p) {
  return { overheadPct: p.overheadPct, contingencyPct: p.contingencyPct, profitPct: p.profitPct, salesBonusPct: p.salesBonusPct, engineeringIncentivePct: p.engineeringIncentivePct };
}

maybeTest('D10: per-person limits - blank changes nothing; a personal maximum discount is enforced; signing above one\'s own net limit needs the MD', async () => {
  const t = await team();
  const { revisionId } = await deal(t);
  await priceAllLines(api, t.md, revisionId);
  await CommercialRevision.updateOne({ _id: revisionId }, { $set: { 'pricing.grossProfitPct': 0.3 } });
  const line = pricedLine(await stored(revisionId));
  // blank: Sales may set 3% (inside the sector Sales limits)
  assert.equal((await setLines(t.sales, revisionId, [{ component: line.component, discountPct: 0.03 }])).status, 200);

  const pricingConfigService = require('../../services/commercial/pricingConfigService');
  const net = (await stored(revisionId)).pricing.netExclVat;
  await pricingConfigService.updateConfig({ note: 'D10 test', personalLimits: [{ user: String(t.sales._id), discountMaxPct: 0.02 }, { user: String(t.tech._id), netApprovalLimitEgp: Math.floor(net / 2) }] }, { userId: t.md._id });
  const cfg = await pricingConfigService.getActiveConfig();
  assert.equal(cfg.personalLimits.length, 2);
  assert.equal(cfg.personalLimits[0].userName, 'Omar Sales');

  const r = await setLines(t.sales, revisionId, [{ component: line.component, discountPct: 0.025 }]);
  assert.equal(r.status, 403, r.text);
  assert.match(r.body.message, /personal limit of 2%/);
  assert.equal((await setLines(t.md, revisionId, [{ component: line.component, discountPct: 0.025 }])).status, 200, 'the MD has no personal limit');

  await CommercialRevision.updateOne({ _id: revisionId }, { $set: { 'pricing.grossProfitPct': 0.3 } });
  assert.equal((await sign(t.tech, revisionId, 'STAGE1')).status, 200);
  const wf = await api('GET', `/api/v1/commercial/approvals/${revisionId}/workflow`, { user: t.md });
  assert.ok((wf.body.data.mdSignoffReasons || []).some(x => x.includes("Tarek Tech's approval limit")), JSON.stringify(wf.body.data.mdSignoffReasons));
});
