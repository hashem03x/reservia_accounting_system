const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');
const priceAllLines = require('./priceAllLines');
const XLSX = require('xlsx');

// Deal Engine (26 Nov 2026):
//   A. Pricing and commission confidentiality - only the MD, the Sales and Commercial Director and
//      Sales see any price, cost, margin, deal value or commission; BDM may set the category
//      addition % and discount % only; every other role (Technical, Procurement, Member, Marketing)
//      and users without a Deal Engine role (Finance = ERP admin, HR) cannot get a price from ANY
//      API response, export, or by filtering - checked on the raw JSON of every endpoint.
//   B. The strict 3-stage approval workflow - Technical -> Sales/BDM -> S&C Director/MD, enforced by
//      the server, atomic, with targeted invalidation and an append-only audit trail.
// Real routes, real (LOCAL) MongoDB; self-skips without TEST_DB_URI.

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

let User, CommercialRevision, CommercialProject, CommercialApproval, Supplier, MaterialItem;
let server, baseUrl;
const REGION = 'Cairo - 10th of Ramadan';
const INPUT = { kWp: 30, pvModuleModel: 'JKM475M-7RL3', structureType: 'Hangar Roof', acLengthM: 20, annualConsumptionKwh: 60000 };

before(async () => {
  if (!RUN) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  CommercialRevision = require('../../models/commercial/commercialRevisionModel');
  CommercialProject = require('../../models/commercial/commercialProjectModel');
  CommercialApproval = require('../../models/commercial/commercialApprovalModel');
  Supplier = require('../../models/commercial/supplierModel');
  MaterialItem = require('../../models/commercial/materialItemModel');
  require('../../models/commercial/pricingConfigModel');
  await Promise.all([User.init(), CommercialProject.init(), MaterialItem.init(), Supplier.init()]);
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/v1/commercial/projects', require('../../routes/commercial/projectRoute'));
  app.use('/api/v1/commercial/revisions', require('../../routes/commercial/revisionRoute'));
  app.use('/api/v1/commercial/approvals', require('../../routes/commercial/approvalRoute'));
  app.use('/api/v1/commercial/proposals', require('../../routes/commercial/proposalRoute'));
  app.use('/api/v1/commercial/dashboard', require('../../routes/commercial/dashboardRoute'));
  app.use('/api/v1/commercial/materials', require('../../routes/commercial/materialRoute'));
  app.use('/api/v1/commercial/suppliers', require('../../routes/commercial/supplierRoute'));
  app.use('/api/v1/commercial/pricing-config', require('../../routes/commercial/pricingConfigRoute'));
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
async function api(method, url, { user, body, form, raw } = {}) {
  const headers = { ...(user ? { 'x-test-user': String(user._id) } : {}), ...(form ? {} : { 'Content-Type': 'application/json' }) };
  const res = await fetch(`${baseUrl}${url}`, { method, headers, body: form || (body === undefined ? undefined : JSON.stringify(body)) });
  if (raw) return { status: res.status, headers: res.headers, buffer: Buffer.from(await res.arrayBuffer()) };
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
    cd: await makeUser('Mona Director', [m('COMMERCIAL', 'commercial_director')]),
    sales: await makeUser('Sara Sales', [m('COMMERCIAL', 'sales')]),
    bdm: await makeUser('Bassem BDM', [m('COMMERCIAL', 'bdm')]),
    tech: await makeUser('Tarek Tech', [m('COMMERCIAL', 'technical')]),
    tech2: await makeUser('Tamer Tech', [m('COMMERCIAL', 'technical')]),
    proc: await makeUser('Pia Procurement', [m('COMMERCIAL', 'procurement')]),
    member: await makeUser('Mai Member', [m('COMMERCIAL', 'member')]),
    marketing: await makeUser('Marwa Marketing', [m('COMMERCIAL', 'marketing')]),
    finance: await makeUser('Fadi Finance', [m('ERP', 'admin')]),
    hr: await makeUser('Hala HR', [m('HR', 'hr')]),
  };
}
async function deal(t, input = INPUT, extra = {}) {
  const customer = await User.create({ name: `Customer ${++seq}`, phone: `0100000${String(seq).padStart(4, '0')}`, role: 'user', type: 'offline', isOffline: true });
  const p = await api('POST', '/api/v1/commercial/projects', { user: t.md, body: { crmLead: { estimatedKwp: 80, channel: 'phone', source: 'Referral' }, name: 'Confidential deal', customer: customer._id, country: 'Egypt', region: REGION, category: 'On-Grid C&I', scope: 'Supply & Installation', estimatedValueEgp: 987654, ...extra } });
  assert.equal(p.status, 201, JSON.stringify(p.body));
  const r = await api('POST', `/api/v1/commercial/revisions/project/${p.body.data.project._id}`, { user: t.tech, body: { engineeringInput: input } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  await priceAllLines(api, t.md, r.body.data._id);
  // still the Technical Engineer's view, as the tests below expect
  const view = await api('GET', `/api/v1/commercial/revisions/${r.body.data._id}`, { user: t.tech });
  return { project: p.body.data.project, revision: view.body.data };
}

// --- money detection on raw API responses ------------------------------------------------------
const MONEY_KEYS = /^(unitPrice|total|boqTotal|autoUnitPrice|foreignPrice|netExclVat|grossInclVat|vatAmt|cogs|salesBonusPct|salesBonusAmt|engineeringIncentivePct|engineeringIncentiveAmt|overheadPct|overheadAmt|profitPct|profitAmt|contingencyPct|contingencyAmt|grossProfit|grossProfitPct|operatingProfit|poolAmt|basePrice|perKwpExclVat|price|priceInfo|pricePerWatt|pricePerM|totalCost|totalModuleCost|supplierPrices|priceHistory|supplierName|supplierCode|priceSource|estimatedValueEgp|wonValueEgp|erpBudget|valueSnapshot|levers|pricingConfigApplied|feasibility|amount|acPricePerMOverride|totalEstimatedMaterialCost|totalEstimatedProjectValue|expectedGrossProfit|averageMarginPct)$/;
function moneyPaths(v, path = '', out = [], allowPricing = false) {
  if (Array.isArray(v)) v.forEach((x, i) => moneyPaths(x, `${path}[${i}]`, out, allowPricing));
  else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      if (allowPricing && k === 'pricing' && x && typeof x === 'object') {
        const extra = Object.keys(x).filter(key => !['categoryAdditionPct', 'discountPct', 'discountAboveAuthority'].includes(key));
        if (extra.length) out.push(`${path}.pricing{${extra.join(',')}}`);
        continue;
      }
      if (MONEY_KEYS.test(k) || k === 'pricing') out.push(`${path}.${k}`);
      else moneyPaths(x, `${path}.${k}`, out, allowPricing);
    }
  }
  return out;
}
/** Every BOQ price/total the MD sees - none may appear anywhere in another role's raw response text. */
function priceNumbers(mdRevision) {
  const nums = new Set();
  for (const l of mdRevision.boqLines) for (const v of [l.unitPrice, l.total]) if (typeof v === 'number' && v >= 1000) nums.add(String(v));
  for (const v of [mdRevision.boqTotal, mdRevision.pricing?.netExclVat, mdRevision.pricing?.salesBonusAmt]) if (typeof v === 'number') nums.add(String(Math.round(v)));
  return [...nums];
}
function assertNoMoney(label, res, mdNumbers, { allowPricing = false } = {}) {
  const paths = moneyPaths(res.body, '', [], allowPricing);
  assert.deepEqual(paths, [], `${label}: money fields leaked: ${paths.slice(0, 8).join(', ')}`);
  // Whole numbers only (not part of a longer number); distinctive amounts only - a round 1000 is also
  // an MPPT voltage, so it proves nothing.
  const leaked = mdNumbers.filter(n => (Number(n) >= 10000 || Number(n) % 100 !== 0) && new RegExp(`(^|[^0-9.])${n.replace('.', '\.')}([^0-9]|$)`).test(res.text));
  assert.deepEqual(leaked, [], `${label}: price values leaked in the raw response: ${leaked.join(', ')}`);
}

// ================================================================================== A. pricing
// 30 Nov 2026 developer requirements, Part B3 (supersedes the 26 Nov confidentiality rules):
//   SELLING (pricing stack, net/gross, commission, margins, feasibility, proposal values): MD, S&C
//   Director, BDM, Marketing Coordinator, Sales Engineer.
//   COST (unit cost, supplier prices, COGS): the selling roles AND the Technical Engineer.
//   Procurement / Member: neither. Finance / HR (no Deal Engine role): nothing.
//   Pricing Configuration: the MD only.

/** The selling figures the MD sees (net, gross, commission) - none may reach a cost-only role. */
function sellingNumbers(mdRevision) {
  const nums = new Set();
  for (const v of [mdRevision.pricing?.netExclVat, mdRevision.pricing?.grossInclVat, mdRevision.pricing?.salesBonusAmt, mdRevision.pricing?.grossProfit]) if (typeof v === 'number' && v >= 1000) nums.add(String(Math.round(v)));
  return [...nums];
}
const SELLING_KEYS = /^(netExclVat|grossInclVat|vatAmt|salesBonusPct|salesBonusAmt|engineeringIncentivePct|engineeringIncentiveAmt|overheadPct|overheadAmt|profitPct|profitAmt|contingencyPct|contingencyAmt|grossProfit|grossProfitPct|operatingProfit|poolAmt|basePrice|perKwpExclVat|perKwpInclVat|feasibility|pricingConfigApplied|estimatedValueEgp|wonValueEgp|erpBudget|totalEstimatedProjectValue|expectedGrossProfit|averageMarginPct|unitSellingPrice|lineSellingTotal|lineMarginPct|valueSnapshot)$/;
function sellingPaths(v, path = '', out = []) {
  if (Array.isArray(v)) v.forEach((x, i) => sellingPaths(x, `${path}[${i}]`, out));
  else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      if (k === 'pricing' && x && typeof x === 'object') {
        // 17 Dec 2026: the supplier discount % is a cost-side percentage the Technical Engineer may view.
        const extra = Object.keys(x).filter(key => !['categoryAdditionPct', 'discountPct', 'supplierDiscountPct'].includes(key));
        if (extra.length) out.push(`${path}.pricing{${extra.join(',')}}`);
        continue;
      }
      if (SELLING_KEYS.test(k)) out.push(`${path}.${k}`);
      else sellingPaths(x, `${path}.${k}`, out);
    }
  }
  return out;
}
function assertNoSelling(label, res, nums) {
  const paths = sellingPaths(res.body);
  assert.deepEqual(paths, [], `${label}: selling fields leaked: ${paths.slice(0, 8).join(', ')}`);
  const leaked = nums.filter(n => new RegExp(`(^|[^0-9.])${n}([^0-9]|$)`).test(res.text));
  assert.deepEqual(leaked, [], `${label}: selling values leaked in the raw response: ${leaked.join(', ')}`);
}

maybeTest('A1 (B3): selling roles see selling; Technical sees costs but never selling; Procurement/Member/Finance/HR see no money; Pricing Config is the MD\'s only', async () => {
  const t = await team();
  const { project, revision } = await deal(t);
  // A second revision so revision 1 is historical.
  await api('POST', `/api/v1/commercial/revisions/project/${project._id}`, { user: t.tech, body: { engineeringInput: { ...INPUT, kWp: 31 } } });
  const mdRev = (await api('GET', `/api/v1/commercial/revisions/${revision._id}`, { user: t.md })).body.data;
  assert.ok(mdRev.pricing.salesBonusAmt > 0 && mdRev.boqTotal > 0, 'the MD sees the commission and BOQ total');

  for (const role of ['cd', 'sales', 'bdm', 'marketing']) {
    const r = (await api('GET', `/api/v1/commercial/revisions/${revision._id}`, { user: t[role] })).body.data;
    assert.ok(r.pricing.netExclVat > 0 && r.boqLines.some(l => l.unitPrice > 0) && r.boqTotal > 0, `${role} sees selling and costs`);
  }

  // Technical: costs yes (unit cost, COGS, supplier), selling never - on every endpoint.
  const techRev = (await api('GET', `/api/v1/commercial/revisions/${revision._id}`, { user: t.tech })).body.data;
  assert.ok(techRev.boqLines.find(l => l.component === 'PV Modules').unitPrice > 0, 'Technical sees the unit cost');
  assert.equal(techRev.boqTotal, mdRev.boqTotal, 'Technical sees the COGS');
  // 17 Dec 2026: + the supplier discount % (view only) - still percentages only, no price.
  assert.deepEqual(Object.keys(techRev.pricing || {}).sort(), ['categoryAdditionPct', 'discountPct', 'supplierDiscountPct']);
  assert.equal(techRev.feasibility, undefined);
  const sell = sellingNumbers(mdRev);
  assert.ok(sell.length >= 2);
  const endpoints = [
    ['project', `/api/v1/commercial/projects/${project._id}`],
    ['projects list', '/api/v1/commercial/projects'],
    ['historical revision', `/api/v1/commercial/revisions/${revision._id}`],
    ['revision list', `/api/v1/commercial/projects/${project._id}/revisions`],
    ['dashboard', '/api/v1/commercial/dashboard'],
    ['approval workflow', `/api/v1/commercial/approvals/${revision._id}/workflow`],
    ['approval log', `/api/v1/commercial/approvals/${revision._id}/log`],
  ];
  for (const [label, url] of endpoints) {
    // eslint-disable-next-line no-await-in-loop
    const res = await api('GET', url, { user: t.tech });
    if (res.status === 403) continue;
    assert.equal(res.status, 200, `tech ${label}: ${res.status} ${res.text.slice(0, 200)}`);
    assertNoSelling(`tech ${label}`, res, sell);
  }

  // Procurement / Member: no money at all (the earlier rule, unchanged for roles outside the 30 Nov matrix).
  const nums = priceNumbers(mdRev);
  for (const role of ['proc', 'member']) {
    for (const [label, url] of [...endpoints, ['materials', '/api/v1/commercial/materials?limit=500']]) {
      // eslint-disable-next-line no-await-in-loop
      const res = await api('GET', url, { user: t[role] });
      if (res.status === 403) continue;
      assert.equal(res.status, 200, `${role} ${label}: ${res.status} ${res.text.slice(0, 200)}`);
      assertNoMoney(`${role} ${label}`, res, nums);
    }
    const all = (await api('GET', '/api/v1/commercial/materials?limit=500', { user: t[role] })).body;
    const filtered = await api('GET', '/api/v1/commercial/materials?limit=500&unitPrice[gte]=99999999&sort=-unitPrice', { user: t[role] });
    if (filtered.status === 200) assert.equal(filtered.body.results, all.results, `${role}: a price filter is ignored`);
  }

  // Pricing Configuration (page and API): the MD only.
  for (const role of ['cd', 'sales', 'bdm', 'tech', 'proc', 'member', 'marketing', 'finance', 'hr']) {
    for (const url of ['/api/v1/commercial/pricing-config', '/api/v1/commercial/pricing-config/rates-matrix?country=Egypt', '/api/v1/commercial/pricing-config/history']) {
      // eslint-disable-next-line no-await-in-loop
      assert.equal((await api('GET', url, { user: t[role] })).status, 403, `${role} ${url}`);
    }
  }
  assert.equal((await api('GET', '/api/v1/commercial/pricing-config', { user: t.md })).status, 200);
  // Deal Engine dashboard: hidden from Sales and the Marketing Coordinator.
  for (const role of ['sales', 'marketing']) assert.equal((await api('GET', '/api/v1/commercial/dashboard', { user: t[role] })).status, 403, role);
  // Proposals: Draft print for the BDM (and MD / S&C Director), not Sales; Technical sees issued proposals only.
  assert.equal((await api('GET', `/api/v1/commercial/proposals/revision/${revision._id}/preview`, { user: t.bdm, raw: true })).status, 200, 'BDM prints a Draft');
  for (const role of ['sales', 'marketing', 'tech', 'proc', 'member']) {
    assert.equal((await api('GET', `/api/v1/commercial/proposals/revision/${revision._id}/preview`, { user: t[role] })).status, 403, `${role} Draft print`);
  }
  assert.equal((await api('GET', `/api/v1/commercial/proposals/project/${project._id}`, { user: t.tech })).status, 200, 'Technical lists issued proposals');
  assert.equal((await api('GET', `/api/v1/commercial/proposals/revision/${revision._id}/release-check`, { user: t.tech })).status, 403);
  for (const role of ['proc', 'member']) assert.equal((await api('GET', `/api/v1/commercial/proposals/project/${project._id}`, { user: t[role] })).status, 403, role);
  // Finance and HR have no Deal Engine role at all.
  for (const role of ['finance', 'hr']) {
    assert.equal((await api('GET', `/api/v1/commercial/projects/${project._id}`, { user: t[role] })).status, 403);
    assert.equal((await api('GET', `/api/v1/commercial/revisions/${revision._id}/boq-export?format=csv`, { user: t[role] })).status, 403);
  }
  // Technical keeps the engineering result (with its costs).
  assert.ok(techRev.engineeringResult.inverter.ratedKw > 0 && techRev.engineeringResult.dcAcRatio > 0);
});

maybeTest('A2 (B3): BOQ export - full file for selling roles; Technical gets costs without the pricing summary; Procurement the technical-only file; Finance/HR refused', async () => {
  const t = await team();
  const { revision } = await deal(t);
  const mdRev = (await api('GET', `/api/v1/commercial/revisions/${revision._id}`, { user: t.md })).body.data;
  const read = async (role, format) => {
    const res = await api('GET', `/api/v1/commercial/revisions/${revision._id}/boq-export?format=${format}`, { user: t[role], raw: true });
    assert.equal(res.status, 200, `${role} ${format}`);
    const text = format === 'csv' ? res.buffer.toString('utf8') : (() => {
      const wb = XLSX.read(res.buffer, { type: 'buffer' });
      return wb.SheetNames.map(n => XLSX.utils.sheet_to_csv(wb.Sheets[n])).join('\n');
    })();
    return { res, text };
  };
  for (const role of ['sales', 'bdm', 'marketing']) {
    const { text } = await read(role, 'csv');
    assert.ok(text.split('\r\n')[0].includes('Unit Price') && text.includes('BOQ TOTAL'), role);
  }
  const sell = sellingNumbers(mdRev);
  for (const format of ['csv', 'xlsx']) {
    const { text } = await read('tech', format);
    assert.ok(text.includes('Unit Price') && text.includes('Supplier'), `tech ${format}: costs present`);
    assert.ok(!/Net price|Sales bonus|Gross profit/i.test(text), `tech ${format}: no pricing summary`);
    assert.deepEqual(sell.filter(n => text.includes(n)), [], `tech ${format}: selling values`);
  }
  const nums = priceNumbers(mdRev);
  for (const format of ['csv', 'xlsx']) {
    const { res, text } = await read('proc', format);
    assert.match(res.headers.get('content-disposition'), /_technical\./);
    for (const col of ['Unit Price', 'Total Price', 'Supplier Name', 'Exchange Rate', 'Pricing Source', 'Net price', 'BOQ TOTAL']) assert.ok(!text.includes(col), `proc ${format}: ${col}`);
    assert.ok(text.includes('Quantity') && text.includes('PV Modules'));
    assert.ok(!/\d\s*EGP/.test(text), `proc ${format}: an EGP amount in the text`);
    assert.deepEqual(nums.filter(n => text.includes(n)), [], `proc ${format}: price values`);
  }
});

maybeTest('A3 (A3/B3): unit cost = Technical and MD; category/discount = BDM, Sales, Technical; no policy levers per project; price lists and materials by their administrators', async () => {
  const t = await team();
  const { revision } = await deal(t, { ...INPUT, acPricePerMOverride: 1250 });
  const patchAs = (role, body) => api('PATCH', `/api/v1/commercial/revisions/${revision._id}`, { user: t[role], body });
  const input = (await CommercialRevision.findById(revision._id).lean()).engineeringInput;
  // Technical: sets cost inputs and unit-cost overrides, the two percentages, never a lever or re-applies pricing.
  const techView = (await api('GET', `/api/v1/commercial/revisions/${revision._id}`, { user: t.tech })).body.data;
  assert.equal(techView.engineeringInput.acPricePerMOverride, 1250, 'cost input visible to Technical');
  const c1 = await patchAs('tech', { engineeringInput: { ...input, acPricePerMOverride: 1300 } });
  assert.equal(c1.status, 200, c1.text);
  const c2 = await patchAs('tech', { engineeringInput: { ...input, acPricePerMOverride: 1300 }, manualOverrides: { 'MC4 Connectors': { unitPrice: 55 } } });
  assert.equal(c2.status, 200, c2.text);
  assertNoSelling('technical recompute response', c2, sellingNumbers((await api('GET', `/api/v1/commercial/revisions/${revision._id}`, { user: t.md })).body.data));
  assert.equal((await patchAs('tech', { applyCurrentConfig: true })).status, 403);
  assert.equal((await patchAs('tech', { engineeringInput: { ...input, acPricePerMOverride: 1300 }, pricingOverrides: { overheadPct: 0.2 } })).status, 403);
  const tp = await patchAs('tech', { engineeringInput: { ...input, acPricePerMOverride: 1300 }, pricingOverrides: { discountPct: 0.01 } });
  assert.equal(tp.status, 200, tp.text);
  assert.deepEqual(Object.keys(tp.body.data.pricing).sort(), ['categoryAdditionPct', 'discountPct', 'supplierDiscountPct']);
  // Sales / BDM: no unit cost (Part E: "Sales Engineer or BDM edits a BOQ unit cost: refused").
  for (const role of ['bdm', 'sales']) {
    const stored = (await CommercialRevision.findById(revision._id).lean()).engineeringInput;
    assert.equal((await patchAs(role, { engineeringInput: stored, manualOverrides: { 'MC4 Connectors': { unitPrice: 60 } } })).status, 403, `${role} unit cost`);
  }
  assert.equal((await patchAs('bdm', { pricingOverrides: { overheadPct: 0.2 } })).status, 403);
  const b = await patchAs('bdm', { pricingOverrides: { categoryAdditionPct: 0.12 } });
  assert.equal(b.status, 200, b.text);
  assert.equal((await CommercialRevision.findById(revision._id).lean()).pricing.categoryAdditionPct, 0.12);
  assert.equal((await CommercialRevision.findById(revision._id).lean()).engineeringInput.acPricePerMOverride, 1300, 'the cost input is kept by a BDM recalculation');

  // Supplier price lists: administrators upload (Technical, BDM, Marketing); Sales reads; Procurement/Member refused.
  const sup = await Supplier.create({ code: 'SUP-0700', legalName: 'Delta Solar', status: 'Approved', contacts: [{ name: 'X', phone: '01011112222' }] });
  for (const role of ['proc', 'member']) {
    assert.equal((await api('GET', `/api/v1/commercial/suppliers/${sup._id}/price-lists`, { user: t[role] })).status, 403, role);
  }
  for (const role of ['tech', 'bdm', 'marketing', 'sales']) assert.equal((await api('GET', `/api/v1/commercial/suppliers/${sup._id}/price-lists`, { user: t[role] })).status, 200, role);
  const fd = new FormData();
  fd.append('file', new Blob([Buffer.from('Category,Brand,Model,Unit price\nPV Modules,A,B,1\n')]), 'x.csv');
  assert.equal((await api('POST', `/api/v1/commercial/suppliers/${sup._id}/price-lists/preview`, { user: t.sales, form: fd })).status, 403, 'Sales views only');

  // Materials: Sales edits nothing; Procurement edits technical data, never a price; Marketing adds a material.
  const item = await MaterialItem.findOne({ category: 'PV Modules' }).lean();
  assert.equal((await api('PATCH', `/api/v1/commercial/materials/${item._id}`, { user: t.sales, body: { attrs: { maxDcV: 1500 } } })).status, 403);
  assert.equal((await api('PATCH', `/api/v1/commercial/materials/${item._id}`, { user: t.proc, body: { unitPrice: 1 } })).status, 403);
  const spec = await api('PATCH', `/api/v1/commercial/materials/${item._id}`, { user: t.proc, body: { attrs: { maxDcV: 1500 } } });
  assert.equal(spec.status, 200, spec.text);
  assert.equal(spec.body.data.unitPrice, undefined);
  const mk = await api('POST', '/api/v1/commercial/materials', { user: t.marketing, body: { category: 'MC4 Connectors', brand: 'Stäubli', model: 'MC4-EVO2', unit: 'pair', unitPrice: 40, sourceWorkbook: 'Manual', sourceSheet: 'Materials page' } });
  assert.equal(mk.status, 201, mk.text);
  // Pricing Configuration: the MD only - not the S&C Director, not an ERP admin.
  assert.equal((await api('PUT', '/api/v1/commercial/pricing-config', { user: t.cd, body: { note: 'x' } })).status, 403);
  assert.equal((await api('PUT', '/api/v1/commercial/pricing-config', { user: t.finance, body: { note: 'x' } })).status, 403);
});

// ================================================================================== B. approvals
// The approval sequence itself (30 Nov 2026, Part C) is tested in approvalWorkflow3.test.js: Stage 1
// by a Sales (own deal) or Technical Engineer, Stage 2 by the BDM AND the S&C Director, the MD only
// when required, one person per stage, any change resets all sign-offs, decisions audited. The
// 26 Nov workflow-2 tests that were here (B1-B3) encoded the superseded routing.

const decide = (user, revId, stage, status, note) => api('PATCH', `/api/v1/commercial/approvals/${revId}/${stage}`, { user, body: { status, ...(note ? { note } : {}) } });

maybeTest('B4: a revision priced before the 3-stage workflow keeps its earlier rules until its next recalculation moves it to the current workflow (3)', async () => {
  const t = await team();
  const { revision } = await deal(t);
  await mongoose.connection.collection('commercialrevisions').updateOne({ _id: new mongoose.Types.ObjectId(revision._id) }, { $unset: { approvalWorkflow: '', approvalBasis: '' } });
  const view = (await api('GET', `/api/v1/commercial/approvals/${revision._id}/workflow`, { user: t.md })).body.data;
  assert.equal(view.workflowVersion, 1);
  assert.equal((await decide(t.bdm, revision._id, 'STAGE1', 'Approved')).status, 200, 'the earlier rules: BDM may sign Stage 1');
  const input = (await CommercialRevision.findById(revision._id).lean()).engineeringInput;
  await api('PATCH', `/api/v1/commercial/revisions/${revision._id}`, { user: t.md, body: { engineeringInput: input } });
  const r = await CommercialRevision.findById(revision._id).lean();
  assert.equal(r.approvalWorkflow, 3);
  assert.equal(r.stage1.status, 'Pending', 'its earlier sign-off is reset on the move');
  assert.equal((await decide(t.bdm, revision._id, 'STAGE1', 'Approved')).status, 403, 'now Sales or Technical only');
});
