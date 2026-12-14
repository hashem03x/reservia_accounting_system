const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// Deal Engine Change Request DE-CR-OPT-01 (14 Dec 2026), Part 1 section 9 - dashboard metrics for
// multi-option deals (win share by option, Recommended vs not, money KPIs using the right option).

const DB_URI = 'mongodb://127.0.0.1:27017/option_dashboard_test';

let CommercialProject, CommercialRevision, User, dashboardController;

before(async () => {
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  CommercialProject = require('../../models/commercial/commercialProjectModel');
  CommercialRevision = require('../../models/commercial/commercialRevisionModel');
  dashboardController = require('../../controller/commercial/dashboardController');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  await Promise.all([CommercialProject.deleteMany({}), CommercialRevision.deleteMany({}), User.deleteMany({})]);
});

function pricingOf(net) {
  return { netExclVat: net, grossInclVat: net * 1.14, cogs: net * 0.8, grossProfit: net * 0.2, grossProfitPct: 0.2 };
}

async function makeDeal({ code, outcome = 'Open', selectedOptionKey = null, options }) {
  const customer = await User.create({ name: `Cust ${code}`, email: `c${code}${Date.now()}@test.local`, password: 'x', role: 'user', type: 'online' });
  const project = await CommercialProject.create({ projectCode: code, name: `Deal ${code}`, customer: customer._id, country: 'Egypt', category: 'On-Grid C&I', outcome, selectedOptionKey });
  const revision = await CommercialRevision.create({ project: project._id, revisionNumber: 1, isCurrent: true, options, optionSetActive: !!options.length, boqTotal: options[0]?.boqTotal ?? null, pricing: options[0]?.pricing ?? null });
  project.currentRevision = revision._id;
  await project.save();
  return { project, revision };
}

function callDashboard(roles = ['md']) {
  return new Promise((resolve, reject) => {
    const req = { commercialRoles: roles };
    const res = { status() { return this; }, json(body) { resolve(body); } };
    dashboardController.getDashboard(req, res, reject);
  });
}

test('a single-option deal: money KPIs unchanged, multiOptionDealsCount excludes it', async () => {
  await makeDeal({ code: 'SGL-1', outcome: 'Won', options: [{ key: 'A', name: 'Essential', isRecommended: true, boqTotal: 100000, pricing: pricingOf(110000) }] });
  const body = await callDashboard();
  const data = body.data;
  assert.equal(data.multiOptionDealsCount, 0);
  assert.deepEqual(data.winShareByOption, { A: 0, B: 0, C: 0 }, 'single-option deals never count toward option win share');
  assert.equal(data.mostSelectedOption, null);
  assert.ok(Math.abs(data.totalEstimatedProjectValue - 110000 * 1.14) < 1);
});

test('an OPEN multi-option deal uses the RECOMMENDED option\'s figures (there is no other single number pre-Won)', async () => {
  await makeDeal({
    code: 'MUL-1', outcome: 'Open', selectedOptionKey: null,
    options: [
      { key: 'A', name: 'Essential', isRecommended: false, boqTotal: 100000, pricing: pricingOf(110000) },
      { key: 'B', name: 'Recommended', isRecommended: true, boqTotal: 150000, pricing: pricingOf(165000) },
    ],
  });
  const body = await callDashboard();
  const data = body.data;
  assert.equal(data.multiOptionDealsCount, 1);
  assert.ok(Math.abs(data.totalEstimatedProjectValue - 165000 * 1.14) < 1, 'uses B (Recommended), not A');
  assert.ok(Math.abs(data.totalEstimatedMaterialCost - 150000) < 1);
});

test('win share by option: Won multi-option deals count toward the SELECTED key, and recommended-vs-not is tracked', async () => {
  // Deal 1: selected = Recommended option.
  await makeDeal({
    code: 'WIN-1', outcome: 'Won', selectedOptionKey: 'B',
    options: [
      { key: 'A', name: 'Essential', isRecommended: false, boqTotal: 100000, pricing: pricingOf(110000) },
      { key: 'B', name: 'Recommended', isRecommended: true, boqTotal: 150000, pricing: pricingOf(165000) },
    ],
  });
  // Deal 2: selected = a NON-recommended option (the customer chose differently from Sales' pick).
  await makeDeal({
    code: 'WIN-2', outcome: 'Won', selectedOptionKey: 'C',
    options: [
      { key: 'A', name: 'Essential', isRecommended: false, boqTotal: 80000, pricing: pricingOf(90000) },
      { key: 'B', name: 'Recommended', isRecommended: true, boqTotal: 150000, pricing: pricingOf(165000) },
      { key: 'C', name: 'Plus', isRecommended: false, boqTotal: 200000, pricing: pricingOf(220000) },
    ],
  });
  const body = await callDashboard();
  const data = body.data;
  assert.equal(data.multiOptionDealsCount, 2);
  assert.deepEqual(data.winShareByOption, { A: 0, B: 1, C: 1 });
  assert.deepEqual(data.recommendedVsNonRecommendedWinShare, { recommended: 1, nonRecommended: 1 });
  assert.equal(data.mostSelectedOption === 'B' || data.mostSelectedOption === 'C', true, 'B and C tie at 1 each - either is a valid "most selected" pick');
  // Deal 2's money KPI must use C (the SELECTED option), never A or the Recommended B.
  assert.ok(Math.abs(data.totalEstimatedMaterialCost - (150000 + 200000)) < 1, 'WIN-1 uses B (150,000), WIN-2 uses its selected C (200,000)');
});

test('Technical Engineer: multi-option win-share counts are visible, but money KPIs stay redacted exactly as before', async () => {
  await makeDeal({
    code: 'TECH-1', outcome: 'Won', selectedOptionKey: 'B',
    options: [
      { key: 'A', name: 'Essential', isRecommended: false, boqTotal: 100000, pricing: pricingOf(110000) },
      { key: 'B', name: 'Recommended', isRecommended: true, boqTotal: 150000, pricing: pricingOf(165000) },
    ],
  });
  const data = (await callDashboard(['technical'])).data;
  assert.equal(data.winShareByOption.B, 1, 'non-money option metadata is not pricing-gated');
  assert.equal(data.totalEstimatedProjectValue, undefined, 'selling KPI still hidden from Technical, unchanged');
  assert.equal(data.expectedGrossProfit, undefined);
});
