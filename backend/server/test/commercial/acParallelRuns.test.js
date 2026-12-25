const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');
const priceAllLines = require('./priceAllLines');

// Deal Engine - AC parallel cable runs and automatic AC cable sizing (Nov 2026):
//   n x cable rated current x 0.8 derating x grouping factor(n) >= breaker rating
// Automatic: the FIRST n (1..6) with a passing size, then the smallest passing size; manual: exactly
// the engineer's n. BOQ total metres = route x runs x inverter circuits, lugs = runs x 2 per circuit,
// the tray follows the route and its width is flagged (no tray/diameter data exists). A failed sizing
// is never saved; Stage 1 re-verifies the stored sizing on the server.
//
// Part A: pure engine (always runs). Part B: real routes on a LOCAL MongoDB (self-skips without
// TEST_DB_URI - never the cluster in backend/.env).

const engine = require('../../services/commercial/onGridEngine');
const catalogData = require('../../services/commercial/catalogData/onGridCatalog');
const { ENGINE_DEFAULTS, engineSettings, validateEngine } = require('../../services/commercial/dealEngineSettings');

const GF = ENGINE_DEFAULTS.acCable.groupingFactors;
const REGION = 'Cairo - 10th of Ramadan';

// Synthetic Price Book AC cables (3-core Cu, ratings in A) - only the shape matters to the engine.
const PB_CABLES = [[35, 94], [50, 114], [70, 147], [95, 179], [120, 206], [150, 236], [185, 268], [240, 316], [300, 360]].map(([s, a], i) => ({
  key: `Test | AC ${s} | 3x${s}`, sizeMm2: s, cores: 3, ampacityA: a, pricePerM: 200 + i * 150, designation: `3x${s}`, outerDiameterMm: 20 + i * 4,
}));
const cat = (extra = {}) => ({ ...catalogData, AC_CABLE_DERATING_FACTOR: 0.8, AC_CABLES: PB_CABLES, CABLE_LUGS: [], ...extra });
// 60 kW / 100 m: the length/voltage-drop table's floor is 3x35, so every synthetic size is allowed.
const size = (breakerRatingA, { runs = null, gf = GF, catalog = {} } = {}) =>
  engine.sizeAcCable({ inverterRatedKw: 60, acLengthM: 100, catalog: cat(catalog), breakerRatingA, parallelRuns: runs, groupingFactors: gf });

// ------------------------------------------------------------------ A1. automatic sizing

test('1. one run passes: one run of the smallest passing size', () => {
  const r = size(125);
  assert.equal(r.sizingMode, 'auto');
  assert.equal(r.parallelRuns, 1);
  assert.equal(r.cableSize, '3x95'); // 179 x 0.8 = 143.2 >= 125; 3x70 gives 117.6
  assert.equal(r.effectiveCapacityA, 143.2);
  assert.equal(r.protectionOk, true);
  assert.equal(r.cableSource, 'priceBook');
  assert.equal(r.cableKey, 'Test | AC 95 | 3x95');
});

test('fewer runs win over a smaller cable: 1 x 3x240 is chosen although 2 x 3x95 would also pass', () => {
  const r = size(250);
  assert.equal(r.parallelRuns, 1);
  assert.equal(r.cableSize, '3x240'); // 316 x 0.8 = 252.8
  assert.equal(r.attempts.length, 1, 'stops at the first passing number of runs');
});

test('2. one run fails, two runs pass: 2 runs of the smallest size that passes with 2', () => {
  const r = size(400);
  assert.equal(r.parallelRuns, 2);
  assert.equal(r.cableSize, '3x240'); // 2 x 316 x 0.8 x 0.88 = 444.93; 3x185: 377.34
  assert.equal(r.groupingFactor, 0.88);
  assert.equal(r.effectiveCapacityA, 444.93);
  assert.deepEqual(r.attempts.map(a => [a.runs, a.passed]), [[1, false], [2, true]]);
  assert.match(r.explanation, /Selected 2 parallel runs of 3x240 mm2 AC cable\. 1 run was insufficient to satisfy the breaker rating after applying the 80% derating and grouping factor/);
});

test('3. one and two runs fail, three pass: 3 runs', () => {
  const r = size(600);
  assert.equal(r.parallelRuns, 3);
  assert.equal(r.cableSize, '3x240'); // 3 x 316 x 0.8 x 0.82 = 621.89; 3x185: 527.42
  assert.equal(r.groupingFactor, 0.82);
  assert.deepEqual(r.attempts.map(a => a.passed), [false, false, true]);
});

test('4. several sizes pass at the same n: the smallest is selected (cheapest of one size, deterministic)', () => {
  const r = size(125, { catalog: { AC_CABLES: [...PB_CABLES, { ...PB_CABLES[3], key: 'Other | AC 95', pricePerM: 50 }] } });
  assert.equal(r.cableSize, '3x95');
  assert.equal(r.cableKey, 'Other | AC 95', 'same size, cheaper item');
  assert.deepEqual(size(125), size(125), 'identical inputs, identical result');
});

test('5. no combination within six runs: the exact error, no cable, never an undersized pick', () => {
  const r = size(2000); // 6 x 360 x 0.8 x 0.77 = 1330.56
  assert.equal(r.protectionOk, false);
  assert.equal(r.cableSize, null);
  assert.equal(r.parallelRuns, null);
  assert.equal(r.error, engine.AC_NO_CONFIGURATION_MESSAGE);
  assert.equal(r.error, 'Unable to find a suitable AC cable configuration. No available cable size satisfies the required breaker rating within the maximum of 6 parallel runs. Please review the breaker rating, cable Price Book ratings, or engineering configuration.');
  assert.equal(r.attempts.length, 6);
  assert.equal(r.lengthM, null);
});

test('6. the grouping factors change the decision (and a missing factor never sizes)', () => {
  const withDefault = size(400);
  const relaxed = size(400, { gf: { ...GF, 2: 1.0 } });
  assert.equal(withDefault.cableSize, '3x240');
  assert.equal(relaxed.parallelRuns, 2);
  assert.equal(relaxed.cableSize, '3x185'); // 2 x 268 x 0.8 x 1.0 = 428.8
  const missing = size(400, { gf: { 1: 1 } });
  assert.equal(missing.protectionOk, false);
  assert.match(missing.error, /GROUPING FACTOR FOR 2 PARALLEL RUNS IS NOT CONFIGURED/);
});

test('7. the derating factor is applied exactly once (the Rates matrix value, not 0.8 on top of it)', () => {
  const r = size(125, { catalog: { AC_CABLE_DERATING_FACTOR: 0.7 } });
  assert.equal(r.parallelRuns, 1);
  assert.equal(r.cableSize, '3x95');
  assert.equal(r.deratingFactor, 0.7);
  assert.equal(r.effectiveCapacityA, 125.3); // 179 x 0.7 - twice would be 100.24 and fail
  assert.equal(r.deratedAmpacityA, 125.3);
  assert.equal(size(125).effectiveCapacityA, 143.2); // 179 x 0.8 x 1.00
});

test('a cable without a Price Book rating is never a candidate; with no rated cable at all the reference table is used', () => {
  const unratedBig = { key: 'Test | AC 400 | 3x400', sizeMm2: 400, cores: 3, ampacityA: null, pricePerM: 9000, designation: '3x400' };
  const r = size(290, { catalog: { AC_CABLES: [...PB_CABLES, unratedBig] } });
  assert.notEqual(r.cableSize, '3x400');
  assert.equal(r.parallelRuns, 2); // 1 run: max 3x300 = 288 < 290
  const fallback = size(125, { catalog: { AC_CABLES: PB_CABLES.map(c => ({ ...c, ampacityA: null })) } });
  assert.equal(fallback.cableSource, 'reference');
  assert.equal(fallback.cableSize, '3x95'); // reference table: 179 A, the same as before this change
  assert.equal(fallback.flag, 'CABLE SIZE INCREASED FROM 3x35 TO 3x95 FOR BREAKER PROTECTION (In <= Iz after 80% derating)', "the earlier step-up wording, unchanged");
});

test('legacy callers (no grouping factors) keep the single-run behaviour and error text', () => {
  const r = engine.sizeAcCable({ inverterRatedKw: 60, acLengthM: 20, catalog: catalogData, breakerRatingA: 125 });
  assert.equal(r.parallelRuns, 1);
  assert.equal(r.cableSize, '3x95');
  assert.equal(r.flag, 'CABLE SIZE INCREASED FROM 3x35 TO 3x95 FOR BREAKER PROTECTION (In <= Iz after 80% derating)');
  const fail = engine.sizeAcCable({ inverterRatedKw: 60, acLengthM: 20, catalog: catalogData, breakerRatingA: 250 });
  assert.equal(fail.protectionOk, false);
  assert.match(fail.flag, /^ERROR: NO CABLE IN THE PRICE BOOK PROTECTS A 250 A BREAKER/);
});

// ------------------------------------------------------------------ A2. manual sizing / input

test('8. manual 1 run works when sufficient', () => {
  const r = size(125, { runs: 1 });
  assert.equal(r.sizingMode, 'manual');
  assert.equal(r.parallelRuns, 1);
  assert.equal(r.cableSize, '3x95');
  assert.match(r.explanation, /specified by the engineer/);
});

test('9. manual 3 runs uses exactly 3 runs (with the smallest size passing at 3)', () => {
  const r = size(125, { runs: 3 });
  assert.equal(r.parallelRuns, 3);
  assert.equal(r.cableSize, '3x35'); // 3 x 94 x 0.8 x 0.82 = 184.99
  assert.equal(r.lengthM, 300);
});

test('10. manual runs that cannot satisfy the breaker fail with a validation error', () => {
  const r = size(400, { runs: 1 });
  assert.equal(r.protectionOk, false);
  assert.equal(r.cableSize, null);
  assert.match(r.error, /for the 1 parallel run specified by the engineer/);
});

test('11. manual sizing never increases n', () => {
  const r = size(600, { runs: 2 });
  assert.equal(r.protectionOk, false);
  assert.equal(r.parallelRuns, null);
  assert.deepEqual(r.attempts.map(a => a.runs), [2], 'only the requested number of runs was tried');
});

test('12. blank input = automatic mode', () => {
  for (const blank of [undefined, null, '', '   ']) assert.deepEqual(engine.parseAcParallelRuns(blank), { value: null });
  assert.equal(size(125, { runs: null }).sizingMode, 'auto');
});

test('13. 0, 7, negative, decimal and non-numeric values are rejected (0 is not automatic)', () => {
  for (const bad of [0, 7, -1, 1.5, '2.5', 'abc', '0', true, {}, NaN]) assert.ok(engine.parseAcParallelRuns(bad).error, `rejects ${JSON.stringify(bad)}`);
  assert.deepEqual(engine.parseAcParallelRuns(3), { value: 3 });
  assert.deepEqual(engine.parseAcParallelRuns('6'), { value: 6 });
  const { normalizeEngineeringInput } = require('../../services/commercial/boqService');
  assert.throws(() => normalizeEngineeringInput('On-Grid C&I', { acParallelRuns: 0 }), /whole number from 1 to 6/);
  assert.equal(normalizeEngineeringInput('On-Grid C&I', { acParallelRuns: '' }).acParallelRuns, null);
  assert.equal(normalizeEngineeringInput('On-Grid C&I', { acParallelRuns: '4' }).acParallelRuns, 4);
  assert.deepEqual(normalizeEngineeringInput('Off-Grid', { acParallelRuns: 0 }), { acParallelRuns: 0 }, 'other categories untouched');
});

test('Pricing Config: all six grouping factors required, each > 0 and <= 1; legacy configs get the defaults', () => {
  const current = engineSettings(null);
  assert.deepEqual(current.acCable.groupingFactors, { 1: 1, 2: 0.88, 3: 0.82, 4: 0.77, 5: 0.77, 6: 0.77 });
  assert.deepEqual(engineSettings({ engine: { mc4: { rule: 'strings' } } }).acCable.groupingFactors, current.acCable.groupingFactors, 'a config saved before this change');
  const ok = validateEngine({ acCable: { groupingFactors: { 1: 1, 2: 0.9, 3: 0.8, 4: 0.75, 5: 0.7, 6: 0.7 } } }, current);
  assert.equal(ok.acCable.groupingFactors[2], 0.9);
  assert.throws(() => validateEngine({ acCable: { groupingFactors: { 1: 1, 2: 0.9 } } }, current), /3 parallel runs is missing/);
  assert.throws(() => validateEngine({ acCable: { groupingFactors: { ...GF, 4: 0 } } }, current), /positive number no greater than 1/);
  assert.throws(() => validateEngine({ acCable: { groupingFactors: { ...GF, 5: 1.2 } } }, current), /positive number no greater than 1/);
  assert.throws(() => validateEngine({ acCable: { groupingFactors: { ...GF, 3: 'x' } } }, current), /positive number/);
  assert.throws(() => validateEngine({ acCable: { groupingFactors: { ...GF, 7: 0.7 } } }, current), /only for 1 to 6/);
});

// ------------------------------------------------------------------ A3. BOQ / tray / lugs / proposal / ERP budget

const JINKO_475 = catalogData.PV_MODULES.find(m => m.model === 'JKM475M-7RL3');
const LUGS = PB_CABLES.map(c => ({ key: `Test | Lug ${c.sizeMm2}`, sizeMm2: c.sizeMm2, price: 40 + c.sizeMm2 }));
function design(extra = {}, catalogExtra = {}) {
  return engine.runOnGridDesign(
    {
      kWp: 60, module: JINKO_475, inverterCandidates: catalogData.GRID_INVERTERS, structureType: 'Hangar Roof', modulesPerStringOverride: 14, acLengthM: 100,
      country: 'Egypt', region: REGION, inverterModel: 'SUN2000-60KTL-M0',
      engineSettings: { dcAcRatio: ENGINE_DEFAULTS.dcAcRatio, acCable: ENGINE_DEFAULTS.acCable },
      ...extra,
    },
    cat({ CABLE_LUGS: LUGS, ...catalogExtra })
  );
}
const lineOf = (r, c) => r.boq.lines.find(l => l.component === c);

test('14 + 16. 100 m route x 3 runs = 300 m, described as "3 x 3x35 mm2, 100 m each"; the route is multiplied once', () => {
  const r = design({ acParallelRuns: 3 });
  assert.equal(r.design.breaker.ratingA, 125);
  const ac = lineOf(r, 'AC Cable');
  assert.equal(ac.qty, 300);
  assert.equal(ac.description, '3 x 3x35 mm2, 100 m each');
  assert.equal(ac.matchText, '3x35', 'the bare designation the ERP product match uses');
  assert.equal(ac.total, 300 * PB_CABLES[0].pricePerM);
  assert.equal(r.design.acCable.routeLengthM, 100);
  assert.equal(r.design.acCable.lengthM, 300);
  // Two inverter circuits: route x runs x circuits, once each.
  const two = design({ acParallelRuns: 3, inverterQtyOverride: 2 });
  assert.equal(lineOf(two, 'AC Cable').qty, 600);
  assert.equal(lineOf(two, 'AC Cable').description, '3 x 3x35 mm2, 100 m each per inverter circuit, 2 circuits');
});

test('15. 3 runs = 6 lug sets, priced from the Price Book lug of the selected size; missing lug = flagged, unpriced', () => {
  const r = design({ acParallelRuns: 3 });
  const lug = lineOf(r, 'AC Cable Lugs');
  assert.equal(lug.qty, 6);
  assert.equal(lug.unit, 'set');
  assert.equal(lug.unitPrice, 75); // lug for 35 mm2
  assert.equal(lug.total, 450);
  assert.equal(lug.flag, null);
  assert.equal(lineOf(design({ acParallelRuns: 3, inverterQtyOverride: 2 }), 'AC Cable Lugs').qty, 12);
  const none = lineOf(design({ acParallelRuns: 3 }, { CABLE_LUGS: [] }), 'AC Cable Lugs');
  assert.equal(none.qty, 6);
  assert.equal(none.unitPrice, null);
  assert.equal(none.total, null);
  assert.match(none.flag, /PRICE MISSING - no Cable Lug for 35 mm2/);
});

test('17. the tray follows the route (not route x runs) and its width is flagged for all parallel cables', () => {
  const one = design({ acParallelRuns: 1 });
  const three = design({ acParallelRuns: 3 });
  assert.equal(three.design.tray.requiredLengthM, one.design.tray.requiredLengthM);
  assert.equal(three.design.tray.widthCheck.acCables, 3);
  assert.equal(three.design.tray.widthCheck.verified, false);
  assert.equal(three.design.tray.widthCheck.sideBySideWidthMm, 60); // 3 x 20 mm (the selected cable's diameter)
  assert.match(lineOf(three, 'Cable Tray').flag, /TRAY WIDTH NOT VERIFIED - the tray carries 3 AC cables/);
  assert.equal(lineOf(one, 'Cable Tray').flag, undefined, 'one run: the tray line is unchanged');
});

test('18. recalculating the same inputs gives identical lines - no duplicate component, no doubled quantity', () => {
  const a = design({ acParallelRuns: 3 });
  const b = design({ acParallelRuns: 3 });
  assert.deepEqual(a.boq.lines, b.boq.lines);
  const components = a.boq.lines.map(l => l.component);
  assert.equal(new Set(components).size, components.length);
});

test('19. proposal: "AC feeder: n x size" from the revision, and the scope line uses it', () => {
  const { buildProposalData } = require('../../services/commercial/proposalService');
  const { scopeRows } = require('../../services/commercial/proposalPdf');
  const { proposalSettings } = require('../../services/commercial/dealEngineSettings');
  const r = design({ acParallelRuns: 3 });
  const revision = { engineeringResult: r.design, engineeringInput: { kWp: 60, structureType: 'Hangar Roof' }, boqLines: r.boq.lines, pricing: { designKwp: 60 } };
  const data = buildProposalData({ project: { customer: { name: 'C' }, region: REGION, country: 'Egypt', category: 'On-Grid C&I' }, revision, proposalNumber: 'P-1', issueDate: new Date(), settings: proposalSettings(null) });
  assert.equal(data.engineering.acFeeder, '3 x 35 mm2');
  const scope = scopeRows(data.boqLines, data.engineering).find(row => row[0] === 'AC cabling');
  assert.match(scope[1], /^AC feeder 3 x 35 mm2 copper \(3 parallel runs of 3x35 mm2\)/);
  assert.match(scope[2], /300/);
  // A revision calculated before parallel-run sizing keeps its old wording (no invented feeder).
  const legacy = { ...revision, engineeringResult: { ...r.design, acCable: { ...r.design.acCable, sizingVersion: undefined } } };
  assert.equal(buildProposalData({ project: { customer: { name: 'C' } }, revision: legacy, proposalNumber: 'P-2', issueDate: new Date(), settings: proposalSettings(null) }).engineering.acFeeder, null);
});

test('20 (budget). the ERP cost-group budget carries the cable at total metres and the lugs, once', () => {
  const { erpBudgetFromRevision } = require('../../services/crm/commercialHandoffService');
  const r = design({ acParallelRuns: 3 });
  const pricing = { overheadAmt: 0, contingencyAmt: 0, salesBonusAmt: 0, engineeringIncentiveAmt: 0, cogs: r.boq.total };
  const budget = erpBudgetFromRevision({ _id: 'x', boqLines: r.boq.lines, pricing });
  const cabling = budget.lines.filter(l => l.costCode === 'CB-01');
  assert.equal(cabling.length, 1);
  const expected = ['DC Solar Cable', 'AC Cable', 'AC Cable Lugs', 'Cable Tray', 'MC4 Connectors'].reduce((s, c) => s + (lineOf(r, c).total || 0), 0);
  assert.equal(cabling[0].budgetEgp, Math.round(expected * 100) / 100);
});

// ================================================================== Part B - real routes, LOCAL DB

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

let User, CommercialRevision, MaterialItem;
let server, baseUrl;
const INPUT = { kWp: 30, pvModuleModel: 'JKM475M-7RL3', structureType: 'Hangar Roof', acLengthM: 20, annualConsumptionKwh: 60000 };

before(async () => {
  if (!RUN) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  CommercialRevision = require('../../models/commercial/commercialRevisionModel');
  MaterialItem = require('../../models/commercial/materialItemModel');
  require('../../models/inventory/productModel');
  require('../../models/categoryModel');
  await Promise.all([User.init(), MaterialItem.init()]);
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/v1/commercial/projects', require('../../routes/commercial/projectRoute'));
  app.use('/api/v1/commercial/revisions', require('../../routes/commercial/revisionRoute'));
  app.use('/api/v1/commercial/approvals', require('../../routes/commercial/approvalRoute'));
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
  return { md: await makeUser('Ahmed MD', [m('COMMERCIAL', 'md')]), tech: await makeUser('Tarek Tech', [m('COMMERCIAL', 'technical')]) };
}
async function deal(t, input = INPUT) {
  const customer = await User.create({ name: `Customer ${++seq}`, phone: `0100000${String(seq).padStart(4, '0')}`, role: 'user', type: 'offline', isOffline: true });
  const p = await api('POST', '/api/v1/commercial/projects', { user: t.md, body: { crmLead: { estimatedKwp: 80, channel: 'phone', source: 'Referral' }, name: 'AC runs deal', customer: customer._id, country: 'Egypt', region: REGION, category: 'On-Grid C&I', scope: 'Supply & Installation' } });
  assert.equal(p.status, 201, p.text);
  const r = await api('POST', `/api/v1/commercial/revisions/project/${p.body.data.project._id}`, { user: t.tech, body: { engineeringInput: input } });
  assert.equal(r.status, 201, r.text);
  return { project: p.body.data.project, revision: r.body.data };
}
const recalc = (user, id, engineeringInput) => api('PATCH', `/api/v1/commercial/revisions/${id}`, { user, body: { engineeringInput } });
const approve = (user, id) => api('PATCH', `/api/v1/commercial/approvals/${id}/STAGE1`, { user, body: { status: 'Approved' } });
const workflow = (user, id) => api('GET', `/api/v1/commercial/approvals/${id}/workflow`, { user });
const stored = id => CommercialRevision.findById(id).lean();
async function addCable(sizeMm2, ampacityA, extra = {}) {
  return MaterialItem.create({
    category: 'AC Cable', brand: 'TestCab', model: `AC ${sizeMm2}mm2`, spec: `3x${sizeMm2}`, unit: 'm', unitPrice: 500 + sizeMm2, attrs: { sizeMm2, cores: 3, ampacityA, ...extra },
    sourceWorkbook: 'test', sourceSheet: 'test', key: `TestCab | AC ${sizeMm2}mm2 | 3x${sizeMm2}`,
  });
}
async function addLug(sizeMm2) {
  return MaterialItem.create({ category: 'Cable Lug', brand: 'TestLug', model: `Lug ${sizeMm2}`, spec: '', unit: 'set', unitPrice: 30, attrs: { sizeMm2 }, sourceWorkbook: 'test', sourceSheet: 'test', key: `TestLug | Lug ${sizeMm2} |` });
}

maybeTest('a seeded deal (no rated Price Book cables) sizes from the reference table, stores the mode and passes Stage 1', async () => {
  const t = await team();
  const { revision } = await deal(t);
  const ac = revision.engineeringResult.acCable;
  assert.equal(ac.sizingMode, 'auto');
  assert.equal(ac.parallelRuns, 1);
  assert.equal(ac.cableSource, 'reference');
  assert.equal(ac.sizingVersion, engine.AC_SIZING_VERSION);
  assert.ok(ac.effectiveCapacityA >= ac.breakerRatingA);
  assert.deepEqual((await stored(revision._id)).engineSettingsApplied.acCable.groupingFactors, { 1: 1, 2: 0.88, 3: 0.82, 4: 0.77, 5: 0.77, 6: 0.77 }, 'recorded for reproducibility');
  const lugs = revision.boqLines.find(l => l.component === 'AC Cable Lugs');
  assert.equal(lugs.qty, 2 * (ac.circuits || 1));
  assert.match(lugs.flag, /PRICE MISSING/);
  await priceAllLines(api, t.md, revision._id);
  const wf = await workflow(t.tech, revision._id);
  assert.equal(wf.body.data.stages[0].approveBlockedReason, null);
  assert.equal((await approve(t.tech, revision._id)).status, 200, '25. a successful calculation proceeds normally');
});

maybeTest('5 / 26. a failed sizing (automatic or manual) is refused and nothing is saved - the revision keeps its last valid calculation', async () => {
  const t = await team();
  const { project, revision } = await deal(t);
  const before = await stored(revision._id);
  const breaker = before.engineeringResult.breaker.ratingA;
  // The only rated Price Book cable is far too small for 6 runs.
  await addCable(35, 1);
  const auto = await recalc(t.tech, revision._id, { ...INPUT, acParallelRuns: null });
  assert.equal(auto.status, 400, auto.text);
  assert.equal(auto.body.message, engine.AC_NO_CONFIGURATION_MESSAGE);
  // A manual number of runs that is too few: refused too, never silently increased.
  await MaterialItem.deleteMany({ category: 'AC Cable' });
  await addCable(35, Math.ceil(breaker / 1.408) + 1); // 1 run fails, 2 runs pass
  const manual = await recalc(t.tech, revision._id, { ...INPUT, acParallelRuns: 1 });
  assert.equal(manual.status, 400, manual.text);
  assert.match(manual.body.message, /for the 1 parallel run specified by the engineer/);
  const after = await stored(revision._id);
  assert.equal(after.status, before.status);
  assert.equal(String(after.lastCalculatedAt), String(before.lastCalculatedAt));
  assert.equal(after.engineeringInput.acParallelRuns, undefined, 'the failed input was not stored');
  assert.deepEqual(after.boqLines.map(l => [l.component, l.qty]), before.boqLines.map(l => [l.component, l.qty]));
  assert.equal(after.stage1.status, 'Pending');
  // A new revision with a failing configuration is not created at all.
  const count = await CommercialRevision.countDocuments({ project: project._id });
  const created = await api('POST', `/api/v1/commercial/revisions/project/${project._id}`, { user: t.tech, body: { engineeringInput: { ...INPUT, acParallelRuns: 1 } } });
  assert.equal(created.status, 400);
  assert.equal(await CommercialRevision.countDocuments({ project: project._id }), count);
  // Invalid input values are refused by the server (13).
  for (const bad of [0, 7, -2, 1.5, 'abc']) assert.equal((await recalc(t.tech, revision._id, { ...INPUT, acParallelRuns: bad })).status, 400, `rejects ${bad}`);
  // The engineer corrects it and recalculates: 2 runs, persisted for the next reopen.
  const fixed = await recalc(t.tech, revision._id, { ...INPUT, acParallelRuns: 2 });
  assert.equal(fixed.status, 200, fixed.text);
  const now = await stored(revision._id);
  assert.equal(now.engineeringInput.acParallelRuns, 2);
  assert.equal(now.engineeringResult.acCable.parallelRuns, 2);
  assert.equal(now.engineeringResult.acCable.sizingMode, 'manual');
});

maybeTest('23 / 24 / 25. Stage 1 re-verifies the stored sizing on the server: tampered, stale, unrated or BOQ-inconsistent sizing is refused; a valid one passes', async () => {
  const t = await team();
  const { revision } = await deal(t);
  const breaker = revision.engineeringResult.breaker.ratingA;
  const cable = await addCable(35, Math.ceil(breaker / 1.408) + 1); // automatic -> 2 runs
  await addLug(35);
  const res = await recalc(t.tech, revision._id, { ...INPUT, acParallelRuns: null });
  assert.equal(res.status, 200, res.text);
  const id = revision._id;
  await priceAllLines(api, t.md, id);
  const rev = await stored(id);
  const ac = rev.engineeringResult.acCable;
  assert.equal(ac.parallelRuns, 2);
  assert.equal(ac.cableSource, 'priceBook');
  const circuits = ac.circuits || 1;
  assert.equal(rev.boqLines.find(l => l.component === 'AC Cable').qty, 20 * 2 * circuits);
  assert.equal(rev.boqLines.find(l => l.component === 'AC Cable Lugs').qty, 4 * circuits);
  assert.equal(rev.boqLines.find(l => l.component === 'AC Cable').materialItemKey, cable.key);
  const refused = async (re, label) => {
    const r = await approve(t.tech, id);
    assert.equal(r.status, 400, `${label}: ${r.text}`);
    assert.match(r.body.message, re, label);
    assert.match((await workflow(t.tech, id)).body.data.stages[0].approveBlockedReason || '', re, `${label} (workflow view agrees)`);
  };

  // 23. a stored failure / a tampered result.
  await CommercialRevision.updateOne({ _id: id }, { $set: { 'engineeringResult.acCable.protectionOk': false, 'engineeringResult.acCable.error': 'tampered' } });
  await refused(/AC cable sizing failed/, 'stored failure');
  await CommercialRevision.updateOne({ _id: id }, { $set: { 'engineeringResult.acCable.protectionOk': true, 'engineeringResult.acCable.error': null, 'engineeringResult.acCable.effectiveCapacityA': breaker - 1 } });
  await refused(/does not satisfy the/, 'capacity below the breaker');
  await CommercialRevision.updateOne({ _id: id }, { $set: { 'engineeringResult.acCable.effectiveCapacityA': ac.effectiveCapacityA } });
  // A revision calculated before parallel-run sizing must be recalculated first.
  await CommercialRevision.updateOne({ _id: id }, { $unset: { 'engineeringResult.acCable.sizingVersion': 1 } });
  await refused(/calculated before AC parallel-run sizing/, 'legacy result');
  await CommercialRevision.updateOne({ _id: id }, { $set: { 'engineeringResult.acCable.sizingVersion': ac.sizingVersion } });
  // The BOQ must carry the configuration.
  await CommercialRevision.updateOne({ _id: id, 'boqLines.component': 'AC Cable' }, { $set: { 'boqLines.$.qty': 20 } });
  await refused(/BOQ AC Cable quantity \(20 m\) is below/, 'BOQ quantity');
  await CommercialRevision.updateOne({ _id: id, 'boqLines.component': 'AC Cable' }, { $set: { 'boqLines.$.qty': 20 * 2 * circuits } });

  // 24. the rating disappears from the Price Book: no bypass.
  await MaterialItem.updateOne({ _id: cable._id }, { $unset: { 'attrs.ampacityA': 1 } });
  await refused(/no longer matches|sizing fails/, 'rating removed');
  await MaterialItem.updateOne({ _id: cable._id }, { $set: { 'attrs.ampacityA': ac.ampacityA } });

  // Grouping factors changed in Pricing Config since the calculation.
  const put = await api('PUT', '/api/v1/commercial/pricing-config', { user: t.md, body: { note: 'test', engine: { acCable: { groupingFactors: { 1: 1, 2: 0.6, 3: 0.82, 4: 0.77, 5: 0.77, 6: 0.77 } } } } });
  assert.equal(put.status, 200, put.text);
  await refused(/no longer matches the current grouping factors/, 'grouping factors changed');
  const bad = await api('PUT', '/api/v1/commercial/pricing-config', { user: t.md, body: { note: 'bad', engine: { acCable: { groupingFactors: { 1: 1, 2: 0.88 } } } } });
  assert.equal(bad.status, 400, 'a missing factor is refused');
  assert.equal((await api('PUT', '/api/v1/commercial/pricing-config', { user: t.md, body: { note: 'restore', engine: { acCable: { groupingFactors: GF } } } })).status, 200);

  // 25. everything consistent again: Stage 1 proceeds normally.
  assert.equal((await workflow(t.tech, id)).body.data.stages[0].approveBlockedReason, null);
  const ok = await approve(t.tech, id);
  assert.equal(ok.status, 200, ok.text);
});

maybeTest('6 (end to end). a new Pricing Config grouping factor is used by the next calculation and recorded on it', async () => {
  const t = await team();
  const { revision } = await deal(t);
  const breaker = revision.engineeringResult.breaker.ratingA;
  // A = breaker / 1.25: 1 run gives 0.64 x breaker (fails); 2 runs give 1.408 A = 1.13 x breaker with
  // the default 0.88 (passes) but 1.12 A = 0.90 x breaker with 0.7 (fails) -> 3 runs.
  await addCable(35, Math.round((breaker / 1.25) * 100) / 100);
  assert.equal((await recalc(t.tech, revision._id, { ...INPUT })).body.data.engineeringResult.acCable.parallelRuns, 2);
  assert.equal((await api('PUT', '/api/v1/commercial/pricing-config', { user: t.md, body: { note: 'lower', engine: { acCable: { groupingFactors: { ...GF, 2: 0.7 } } } } })).status, 200);
  const res = await api('PATCH', `/api/v1/commercial/revisions/${revision._id}`, { user: t.md, body: { engineeringInput: { ...INPUT }, applyCurrentConfig: true } });
  assert.equal(res.status, 200, res.text);
  const rev = await stored(revision._id);
  assert.equal(rev.engineeringResult.acCable.parallelRuns, 3);
  assert.equal(rev.engineSettingsApplied.acCable.groupingFactors[2], 0.7);
});

maybeTest('20 / 21. ERP BOQ lines carry the total cable metres and the lugs, linked to their products; repeated sync gives the same single lines', async () => {
  const t = await team();
  const { revision } = await deal(t);
  const breaker = revision.engineeringResult.breaker.ratingA;
  const Category = mongoose.model('Category');
  const Product = mongoose.model('Product');
  const category = await Category.create({ name: { en: 'Cables', ar: 'كابلات' } });
  const [cableProduct, lugProduct] = await Product.create([
    { title: { en: 'AC Cable 3x35 TestCab', ar: 'كابل' }, description: { en: '-', ar: '-' }, type: 'product', category: category._id },
    { title: { en: 'Cable lug 35 mm2 TestLug', ar: 'نهاية' }, description: { en: '-', ar: '-' }, type: 'product', category: category._id },
  ]);
  const cable = await addCable(35, Math.ceil(breaker / 1.408) + 1);
  const lug = await addLug(35);
  await MaterialItem.updateOne({ _id: cable._id }, { $set: { erpProduct: cableProduct._id } });
  await MaterialItem.updateOne({ _id: lug._id }, { $set: { erpProduct: lugProduct._id } });
  assert.equal((await recalc(t.tech, revision._id, { ...INPUT, acParallelRuns: 3 })).status, 200);
  const rev = await stored(revision._id);
  const circuits = rev.engineeringResult.acCable.circuits || 1;
  const { buildErpBoqLines } = require('../../services/crm/wonToErpService');
  const first = await buildErpBoqLines(rev.boqLines);
  const second = await buildErpBoqLines(rev.boqLines);
  assert.deepEqual(second.lines, first.lines, 'a repeated sync builds the same lines');
  const cableLine = first.lines.filter(l => String(l.product) === String(cableProduct._id));
  assert.equal(cableLine.length, 1);
  assert.equal(cableLine[0].quantity, 20 * 3 * circuits, 'total metres, not the route length');
  const lugLine = first.lines.filter(l => String(l.product) === String(lugProduct._id));
  assert.equal(lugLine.length, 1);
  assert.equal(lugLine[0].quantity, 6 * circuits);
  // A recalculation replaces the lines (never appends): one AC Cable and one lug line.
  assert.equal((await recalc(t.tech, revision._id, { ...INPUT, acParallelRuns: 3 })).status, 200);
  const again = await stored(revision._id);
  assert.equal(again.boqLines.filter(l => l.component === 'AC Cable').length, 1);
  assert.equal(again.boqLines.filter(l => l.component === 'AC Cable Lugs').length, 1);
});

maybeTest('22. a stored proposal snapshot is not touched by a later recalculation', async () => {
  const t = await team();
  const { project, revision } = await deal(t);
  const { buildProposalData } = require('../../services/commercial/proposalService');
  const { proposalSettings } = require('../../services/commercial/dealEngineSettings');
  const CommercialProposal = require('../../models/commercial/commercialProposalModel');
  const snapshot = JSON.parse(JSON.stringify(buildProposalData({ project: { customer: { name: 'C' }, region: REGION, country: 'Egypt', category: 'On-Grid C&I' }, revision: await stored(revision._id), proposalNumber: 'T-1', issueDate: new Date(), settings: proposalSettings(null) })));
  const proposal = await CommercialProposal.collection.insertOne({ project: new mongoose.Types.ObjectId(project._id), revision: revision._id, version: 1, documentSnapshot: snapshot });
  assert.equal(snapshot.engineering.acFeeder, `1 x ${revision.engineeringResult.acCable.sizeMm2} mm2`);
  assert.equal((await recalc(t.tech, revision._id, { ...INPUT, acParallelRuns: 2 })).status, 200);
  const kept = await CommercialProposal.collection.findOne({ _id: proposal.insertedId });
  assert.equal(kept.documentSnapshot.engineering.acFeeder, snapshot.engineering.acFeeder);
  assert.deepEqual(kept.documentSnapshot.boqLines, snapshot.boqLines);
});
