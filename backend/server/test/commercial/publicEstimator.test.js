const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');

// Public Project Estimator ("Estimate Your Solar Project", Reservia website) - Part 3/4 of the Deal
// Engine simulation initiative. Real routes, real (LOCAL) MongoDB; self-skips without TEST_DB_URI,
// same convention as every other DB-backed commercial suite (sandboxService.test.js,
// calculateDeal.test.js). Proves:
//   A. The public estimate's numbers are the REAL calculateDeal() numbers (same shared core the MD
//      Sandbox already proved identical to a real project), not a second/approximate calculation.
//   B. The public JSON response never carries COGS, supplier, or any other internal-only field.
//   C. A bare estimate call touches NOTHING outside the request/response itself - no project,
//      revision, lead, or real-numbering counter is ever created.
//   D. Category restriction, input validation and the rate limit all reject bad/excessive requests
//      with a clean 400/429, never a 500 or a stack trace.

const DB_URI = process.env.TEST_DB_URI;
const RUN = !!DB_URI;
const maybeTest = RUN ? test : test.skip;
const REGION = 'Cairo - 10th of Ramadan';
const GOVERNORATE = 'Cairo';

// A generous limit for the main shared server (tests 1-5 make a handful of requests between them);
// the dedicated rate-limit test below builds its OWN isolated app with a low limit instead of
// sharing this counter - express-rate-limit's in-memory store is per-middleware-instance, so a
// shared low limit here would make earlier tests trip the very limit the last test means to test.
process.env.PUBLIC_ESTIMATOR_RATE_LIMIT_MAX = '50';
process.env.PUBLIC_ESTIMATOR_RATE_LIMIT_WINDOW_MIN = '10';

let MaterialItem, RatesConfig, CommercialProject, CommercialRevision, Lead, Counter, PricingConfig, User, revisionService, ratesMatrix;
let server, baseUrl;

before(async () => {
  if (!RUN) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  MaterialItem = require('../../models/commercial/materialItemModel');
  RatesConfig = require('../../models/commercial/ratesConfigModel');
  CommercialProject = require('../../models/commercial/commercialProjectModel');
  CommercialRevision = require('../../models/commercial/commercialRevisionModel');
  Lead = require('../../models/crm/leadModel');
  Counter = require('../../models/config/counterModel');
  PricingConfig = require('../../models/commercial/pricingConfigModel');
  User = require('../../models/userModel');
  require('../../models/commercial/supplierModel');
  revisionService = require('../../services/commercial/revisionService');
  ratesMatrix = require('../../services/commercial/ratesMatrix');
  await Promise.all([MaterialItem.init(), RatesConfig.init(), CommercialProject.init(), CommercialRevision.init(), Lead.init(), PricingConfig.init(), PricingConfig.Audit.init()]);

  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/v1/commercial/public/estimate', require('../../routes/commercial/publicEstimatorRoute'));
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
  await PricingConfig.create({
    key: 'default', version: 1, pricingMethod: 'gp',
    levers: { overheadPct: 0.34, contingencyPct: 0.02, profitPct: 0.1, salesBonusPct: 0.08, engineeringIncentivePct: 0.02, categoryAdditionPct: 0, discountPct: 0, supplierDiscountPct: 0.05 },
    salesLimits: { categoryAdditionDefaultPct: 0 }, note: 'seed',
  });
  const { seedCommercialMaterials } = require('../../scripts/seedCommercialMaterials');
  const log = console.log;
  console.log = () => {};
  try {
    await seedCommercialMaterials({ dryRun: false, connect: false });
  } finally {
    console.log = log;
  }
  // seedCommercialMaterials only covers 'PV Modules' and 'On-Grid Inverter' - Off-Grid and Hybrid
  // need their own categories, seeded the same minimal way calculateDeal.test.js does.
  const NOW = new Date();
  const mk = (category, brand, model, unitPrice, attrs) => MaterialItem.create({ category, brand, model, spec: '', unit: 'pcs', unitPrice, attrs, sourceWorkbook: 't', sourceSheet: 't', key: `${brand} | ${model} | pub-est-test`, effectiveDate: NOW, referenceCheckedAt: NOW });
  await Promise.all([
    mk('Off-Grid Inverter', 'Generic', 'OGI-5K', 18000, { ratedKw: 5 }),
    mk('Lithium Batteries', 'Pylontech', 'US3000', 32000, { voltageV: 48, capacityAh: 74, ratedDischargeKw: 3.5 }),
    mk('Hybrid Inverter', 'Deye', 'SUN-12K-SG04LP3', 85000, { ratedKw: 12 }),
    mk('Lithium Batteries', 'Pylontech', 'US5000', 42000, { voltageV: 48, capacityAh: 100, ratedDischargeKw: 4.8 }),
  ]);
});

async function api(method, url, body) {
  const res = await fetch(`${baseUrl}${url}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, body: json, text };
}

// Every internal-only key the public response must NEVER contain, anywhere in the response tree.
const FORBIDDEN_KEYS = [
  'cogs', 'listCogs', 'supplierDiscountPct', 'supplierDiscountAmt', 'overheadAmt', 'contingencyAmt', 'profitAmt', 'poolAmt',
  'salesBonusAmt', 'salesBonusPct', 'engineeringIncentiveAmt', 'engineeringIncentivePct', 'basePrice', 'markupMultiplier',
  'pricingMethod', 'ebitda', 'ebitdaPctOfNet', 'ebitdaPctOfGp', 'operatingProfit', 'perKwpExclVat', 'perKwpInclVat',
  'unitPrice', 'total', 'supplierCode', 'supplierName', 'materialItemKey', 'internalCostView', 'boqLines', 'pricingConfigApplied',
];
function findForbiddenKeys(value, path = '$') {
  const hits = [];
  if (Array.isArray(value)) {
    value.forEach((v, i) => hits.push(...findForbiddenKeys(v, `${path}[${i}]`)));
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.includes(k)) hits.push(`${path}.${k}`);
      hits.push(...findForbiddenKeys(v, `${path}.${k}`));
    }
  }
  return hits;
}

const ON_GRID_CUSTOMER_INPUT = { targetKwp: 30, structureType: 'Hangar Roof', annualConsumptionKwh: 60000 };

maybeTest('consistency: the public On-Grid estimate matches a real project calculated with the resolved inputs exactly', async () => {
  const resp = await api('POST', '/api/v1/commercial/public/estimate', { category: 'On-Grid C&I', governorate: GOVERNORATE, customerInput: ON_GRID_CUSTOMER_INPUT });
  assert.equal(resp.status, 200, resp.text);
  const est = resp.body.data;
  assert.equal(est.category, 'On-Grid C&I');
  assert.ok(est.systemCapacityKwp > 0, 'a system capacity was calculated');
  assert.ok(est.estimatedTotalPriceInclVatEgp > 0, 'a total price was calculated');
  assert.ok(est.equipment.length > 0, 'an equipment summary was produced');

  // Re-derive the SAME resolved engineeringInput (same cheapest-PV-module pick) and call the real
  // calculation core directly, then price a real project with it - the numbers must match exactly.
  const { buildEngineeringInput } = require('../../utils/commercial/publicEstimatorInput');
  const { country, region, engineeringInput } = await buildEngineeringInput('On-Grid C&I', ON_GRID_CUSTOMER_INPUT, GOVERNORATE);
  assert.equal(region, REGION);
  const direct = await revisionService.calculateDeal({ category: 'On-Grid C&I', country, region, engineeringInput });
  assert.equal(est.estimatedTotalPriceInclVatEgp, Math.round(direct.pricing.grossInclVat * 100) / 100, 'public price matches calculateDeal exactly');
  assert.equal(est.systemCapacityKwp, Math.round(direct.pricing.designKwp * 100) / 100, 'public capacity matches calculateDeal exactly');

  const customer = await User.create({ name: 'Consistency Customer', email: `pub.est.${Date.now()}@reservia.test`, password: 'x', role: 'user', type: 'online' });
  const project = await CommercialProject.create({ projectCode: 'ONG-900001', name: 'Consistency Check', customer: customer._id, country, region, category: 'On-Grid C&I', dealNumber: 'DEAL-ONG-900001' });
  const revision = await revisionService.createRevision(project._id, engineeringInput, {});
  assert.equal(direct.pricing.grossInclVat, revision.pricing.grossInclVat, 'and matches a real revision too - one shared core, never a second implementation');
});

maybeTest('public safety: the response never contains COGS, supplier, or any other internal-only field', async () => {
  const resp = await api('POST', '/api/v1/commercial/public/estimate', { category: 'On-Grid C&I', governorate: GOVERNORATE, customerInput: ON_GRID_CUSTOMER_INPUT });
  assert.equal(resp.status, 200, resp.text);
  const hits = findForbiddenKeys(resp.body);
  assert.deepEqual(hits, [], `found forbidden internal keys in the public response: ${hits.join(', ')}`);
});

maybeTest('isolation: a bare estimate call creates zero projects, revisions, leads or real-numbering counters', async () => {
  const before_ = {
    projects: await CommercialProject.countDocuments(),
    revisions: await CommercialRevision.countDocuments(),
    leads: await Lead.countDocuments(),
    projectCodeCounters: await Counter.countDocuments({ _id: /^commercialProjectCode:/ }),
    dealNumberCounters: await Counter.countDocuments({ _id: /^commercialDealNumber:/ }),
  };
  const resp = await api('POST', '/api/v1/commercial/public/estimate', { category: 'Off-Grid', governorate: GOVERNORATE, customerInput: { appliances: [{ qty: 12, watts: 20, hoursPerDay: 18, daytimeHours: 6 }, { qty: 2, watts: 800, hoursPerDay: 16, daytimeHours: 6 }, { qty: 1, watts: 400, hoursPerDay: 24, daytimeHours: 6 }], autonomyNights: 1 } });
  assert.equal(resp.status, 200, resp.text);
  const after_ = {
    projects: await CommercialProject.countDocuments(),
    revisions: await CommercialRevision.countDocuments(),
    leads: await Lead.countDocuments(),
    projectCodeCounters: await Counter.countDocuments({ _id: /^commercialProjectCode:/ }),
    dealNumberCounters: await Counter.countDocuments({ _id: /^commercialDealNumber:/ }),
  };
  assert.deepEqual(after_, before_, 'not one real project/revision/lead or real numbering counter was touched by a public estimate call');
});

maybeTest('Hybrid and Agriculture Pumping estimates calculate cleanly with no internal fields leaked', async () => {
  const hybrid = await api('POST', '/api/v1/commercial/public/estimate', {
    category: 'Hybrid', governorate: GOVERNORATE,
    customerInput: { dailyEnergyKwh: 100, peakLoadKw: 15, dataSource: 'Bills', criticalLoadKw: 9, nightSharePct: 30, siteType: 'Commercial site', dieselPriceEgpPerLitre: 20, generatorLitresPerKwh: 0.3, generatorSizeKva: 20, availableAreaM2: 1000 },
  });
  assert.equal(hybrid.status, 200, hybrid.text);
  assert.deepEqual(findForbiddenKeys(hybrid.body), []);
  assert.ok(hybrid.body.data.estimatedTotalPriceInclVatEgp > 0);

  const pumping = await api('POST', '/api/v1/commercial/public/estimate', {
    category: 'Agriculture Pumping',
    customerInput: { fieldCropRows: [{ areaFeddan: 20, irrigationCode: 1, intervalDays: 2, sunHours: 5 }], treeRows: [{ areaFeddan: 30, treeCode: 7, intervalDays: 2 }], waterLevelM: 60, wellDepthM: 60 },
  });
  assert.equal(pumping.status, 200, pumping.text);
  assert.deepEqual(findForbiddenKeys(pumping.body), []);
  assert.ok(pumping.body.data.estimatedTotalPriceInclVatEgp > 0);
});

maybeTest('rejects a non-public category and invalid inputs with a clean 400, never a 500', async () => {
  const utility = await api('POST', '/api/v1/commercial/public/estimate', { category: 'Utility Scale', governorate: GOVERNORATE, customerInput: ON_GRID_CUSTOMER_INPUT });
  assert.equal(utility.status, 400, utility.text);

  const missingKwp = await api('POST', '/api/v1/commercial/public/estimate', { category: 'On-Grid C&I', governorate: GOVERNORATE, customerInput: { structureType: 'Rooftop' } });
  assert.equal(missingKwp.status, 400, missingKwp.text);

  const badGovernorate = await api('POST', '/api/v1/commercial/public/estimate', { category: 'On-Grid C&I', governorate: 'Not A Real Place', customerInput: ON_GRID_CUSTOMER_INPUT });
  assert.equal(badGovernorate.status, 400, badGovernorate.text);
});

maybeTest('rate limit: trips after the configured max and refuses further requests with 429, never a crash', async () => {
  // An isolated app/server with its OWN low limit and its OWN fresh rate-limiter instance (express-
  // rate-limit's in-memory store is per-middleware-instance, keyed by IP) - sharing the main server
  // above would make its generous limit (set for tests 1-5) the one under test here instead.
  process.env.PUBLIC_ESTIMATOR_RATE_LIMIT_MAX = '3';
  for (const p of [require.resolve('../../middleware/publicEstimatorRateLimit'), require.resolve('../../routes/commercial/publicEstimatorRoute')]) delete require.cache[p];
  const express = require('express');
  const isolatedApp = express();
  isolatedApp.use(express.json());
  isolatedApp.use('/api/v1/commercial/public/estimate', require('../../routes/commercial/publicEstimatorRoute'));
  isolatedApp.use(require('../../middleware/errorMiddleware'));
  const isolatedServer = http.createServer(isolatedApp);
  await new Promise(r => isolatedServer.listen(0, '127.0.0.1', r));
  const isolatedBaseUrl = `http://127.0.0.1:${isolatedServer.address().port}`;
  try {
    const results = [];
    for (let i = 0; i < 5; i += 1) {
      const res = await fetch(`${isolatedBaseUrl}/api/v1/commercial/public/estimate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ category: 'On-Grid C&I', governorate: GOVERNORATE, customerInput: ON_GRID_CUSTOMER_INPUT }) });
      results.push(res.status);
    }
    assert.ok(results.slice(0, 3).every(s => s === 200), `the first 3 (the configured max) should succeed: ${results}`);
    assert.ok(results.slice(3).every(s => s === 429), `requests beyond the max should be rate-limited: ${results}`);
  } finally {
    await new Promise(r => isolatedServer.close(r));
    process.env.PUBLIC_ESTIMATOR_RATE_LIMIT_MAX = '50';
    for (const p of [require.resolve('../../middleware/publicEstimatorRateLimit'), require.resolve('../../routes/commercial/publicEstimatorRoute')]) delete require.cache[p];
  }
});
