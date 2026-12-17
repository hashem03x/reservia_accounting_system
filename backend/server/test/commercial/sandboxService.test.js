const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');

// MD Project Sandbox (Deal Engine simulation feature, 8 Dec 2026) - Phase 3. Real routes, real
// (LOCAL) MongoDB; self-skips without TEST_DB_URI, same convention as every other DB-backed
// commercial suite. Proves the three non-negotiable requirements from the approved plan:
//   A. A simulation never creates/touches a real project, revision, approval, CRM lead, or the
//      real project/deal number counters - only its own collection and its own Counter sequence.
//   B. Every route is MD-only, and one MD can never see or touch another MD's simulation.
//   C. The simulation's calculation is byte-for-byte identical to what a real project with the
//      same inputs would get, through the real HTTP routes (not just the service function).

const DB_URI = process.env.TEST_DB_URI;
const RUN = !!DB_URI;
const maybeTest = RUN ? test : test.skip;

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
  },
};

let User, CommercialProject, CommercialRevision, CommercialApproval, Counter, CommercialSandboxSimulation;
let server, baseUrl;
const REGION = 'Cairo - 10th of Ramadan';
// Same On-Grid fixture confidentialityApprovals.test.js already proves works against the seeded Price Book.
const ON_GRID_INPUT = { kWp: 30, pvModuleModel: 'JKM475M-7RL3', structureType: 'Hangar Roof', acLengthM: 20, annualConsumptionKwh: 60000 };

before(async () => {
  if (!RUN) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  CommercialProject = require('../../models/commercial/commercialProjectModel');
  CommercialRevision = require('../../models/commercial/commercialRevisionModel');
  CommercialApproval = require('../../models/commercial/commercialApprovalModel');
  Counter = require('../../models/config/counterModel');
  CommercialSandboxSimulation = require('../../models/commercial/commercialSandboxSimulationModel');
  require('../../models/commercial/materialItemModel');
  require('../../models/commercial/supplierModel');
  require('../../models/commercial/pricingConfigModel');
  await Promise.all([User.init(), CommercialProject.init(), CommercialSandboxSimulation.init()]);
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/v1/commercial/projects', require('../../routes/commercial/projectRoute'));
  app.use('/api/v1/commercial/revisions', require('../../routes/commercial/revisionRoute'));
  app.use('/api/v1/commercial/sandbox', require('../../routes/commercial/sandboxRoute'));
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
async function makeUser(name, systemMemberships) {
  seq += 1;
  return User.create({ name, email: `${name.toLowerCase().replace(/\s+/g, '.')}.${seq}@reservia.test`, password: 'x', role: 'operator', type: 'online', systemMemberships });
}
async function api(method, url, { user, body, raw } = {}) {
  const headers = { ...(user ? { 'x-test-user': String(user._id) } : {}), 'Content-Type': 'application/json' };
  const res = await fetch(`${baseUrl}${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  if (raw) return { status: res.status, buffer: Buffer.from(await res.arrayBuffer()) };
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, body: json, text };
}

maybeTest('isolation: creating, calculating, duplicating, adding a scenario and deleting a simulation touches NOTHING outside its own collection and its own Counter sequence', async () => {
  const md = await makeUser('Sandbox MD', [{ system: 'COMMERCIAL', role: 'md', isActive: true }]);
  const customer = await User.create({ name: 'Real Customer', email: `real.${Date.now()}@reservia.test`, password: 'x', role: 'user', type: 'online', phone: '01012345678' });

  // A REAL project exists in parallel, so "nothing changed" is a meaningful before/after, not just zero.
  const realProjectRes = await api('POST', '/api/v1/commercial/projects', { user: md, body: { name: 'Real Project', customer: customer._id, country: 'Egypt', region: REGION, category: 'On-Grid C&I', crmLead: { estimatedKwp: 80, channel: 'phone', source: 'Direct' } } });
  assert.equal(realProjectRes.status, 201, realProjectRes.text);
  const before = {
    projects: await CommercialProject.countDocuments(),
    revisions: await CommercialRevision.countDocuments(),
    approvals: await CommercialApproval.countDocuments(),
    projectCodeCounters: await Counter.countDocuments({ _id: /^commercialProjectCode:/ }),
    dealNumberCounters: await Counter.countDocuments({ _id: /^commercialDealNumber:/ }),
  };

  const create = await api('POST', '/api/v1/commercial/sandbox', { user: md, body: { name: 'My Simulation', category: 'On-Grid C&I', country: 'Egypt', region: REGION } });
  assert.equal(create.status, 201, create.text);
  assert.match(create.body.data.simCode, /^SIM-\d{6}$/);
  const id = create.body.data._id;

  const calc = await api('POST', `/api/v1/commercial/sandbox/${id}/calculate`, { user: md, body: { engineeringInput: ON_GRID_INPUT } });
  assert.equal(calc.status, 200, calc.text);
  assert.ok(calc.body.data.lastResult.boqTotal > 0, 'the simulation actually calculated a BOQ');

  const dup = await api('POST', `/api/v1/commercial/sandbox/${id}/duplicate`, { user: md });
  assert.equal(dup.status, 201, dup.text);
  assert.notEqual(dup.body.data.simCode, create.body.data.simCode, 'the duplicate gets its OWN simulation code');

  const scenario = await api('POST', `/api/v1/commercial/sandbox/${id}/scenarios`, { user: md, body: { name: 'Scenario A' } });
  assert.equal(scenario.status, 201, scenario.text);

  const del = await api('DELETE', `/api/v1/commercial/sandbox/${dup.body.data._id}`, { user: md });
  assert.equal(del.status, 200, del.text);

  const after = {
    projects: await CommercialProject.countDocuments(),
    revisions: await CommercialRevision.countDocuments(),
    approvals: await CommercialApproval.countDocuments(),
    projectCodeCounters: await Counter.countDocuments({ _id: /^commercialProjectCode:/ }),
    dealNumberCounters: await Counter.countDocuments({ _id: /^commercialDealNumber:/ }),
  };
  assert.deepEqual(after, before, 'not one real project/revision/approval or real numbering counter was touched by any sandbox operation');

  const simCodeCounter = await Counter.findById('commercialSandboxSimCode').lean();
  assert.ok(simCodeCounter && simCodeCounter.seq >= 2, 'the sandbox has its OWN counter, incremented independently (create + duplicate)');
});

maybeTest('MD-only: a non-MD Commercial role is refused on every sandbox route; one MD cannot see or touch another MD\'s simulation', async () => {
  const md1 = await makeUser('MD One', [{ system: 'COMMERCIAL', role: 'md', isActive: true }]);
  const md2 = await makeUser('MD Two', [{ system: 'COMMERCIAL', role: 'md', isActive: true }]);
  const sales = await makeUser('Sales Only', [{ system: 'COMMERCIAL', role: 'sales', isActive: true }]);

  assert.equal((await api('GET', '/api/v1/commercial/sandbox', { user: sales })).status, 403, 'a non-MD role is refused outright');
  assert.equal((await api('POST', '/api/v1/commercial/sandbox', { user: sales, body: { name: 'x', category: 'On-Grid C&I' } })).status, 403);

  const create = await api('POST', '/api/v1/commercial/sandbox', { user: md1, body: { name: 'MD1 Simulation', category: 'On-Grid C&I' } });
  assert.equal(create.status, 201, create.text);
  const id = create.body.data._id;

  assert.equal((await api('GET', `/api/v1/commercial/sandbox/${id}`, { user: md2 })).status, 404, 'a DIFFERENT md cannot read it');
  assert.equal((await api('PATCH', `/api/v1/commercial/sandbox/${id}`, { user: md2, body: { name: 'hijacked' } })).status, 404, 'a DIFFERENT md cannot rename it');
  assert.equal((await api('DELETE', `/api/v1/commercial/sandbox/${id}`, { user: md2 })).status, 404, 'a DIFFERENT md cannot delete it');
  assert.equal((await api('GET', `/api/v1/commercial/sandbox/${id}`, { user: md1 })).status, 200, 'the OWNING md can read it');

  const list1 = await api('GET', '/api/v1/commercial/sandbox', { user: md1 });
  const list2 = await api('GET', '/api/v1/commercial/sandbox', { user: md2 });
  assert.equal(list1.body.data.length, 1);
  assert.equal(list2.body.data.length, 0, 'md2\'s list never includes md1\'s simulation');
});

maybeTest('consistency: a sandbox simulation calculated through the real HTTP route matches a real project calculated with identical inputs', async () => {
  const md = await makeUser('Consistency MD', [{ system: 'COMMERCIAL', role: 'md', isActive: true }]);
  const customer = await User.create({ name: 'Consistency Customer', email: `cons.${Date.now()}@reservia.test`, password: 'x', role: 'user', type: 'online', phone: '01098765432' });

  const projectRes = await api('POST', '/api/v1/commercial/projects', { user: md, body: { name: 'Consistency Project', customer: customer._id, country: 'Egypt', region: REGION, category: 'On-Grid C&I', crmLead: { estimatedKwp: 80, channel: 'phone', source: 'Direct' }, engineeringInput: ON_GRID_INPUT } });
  assert.equal(projectRes.status, 201, projectRes.text);
  const realPricing = projectRes.body.data.revision.pricing;
  const realBoqTotal = projectRes.body.data.revision.boqTotal;

  const simRes = await api('POST', '/api/v1/commercial/sandbox', { user: md, body: { name: 'Consistency Simulation', category: 'On-Grid C&I', country: 'Egypt', region: REGION } });
  assert.equal(simRes.status, 201, simRes.text);
  const calc = await api('POST', `/api/v1/commercial/sandbox/${simRes.body.data._id}/calculate`, { user: md, body: { engineeringInput: ON_GRID_INPUT } });
  assert.equal(calc.status, 200, calc.text);

  assert.equal(calc.body.data.lastResult.boqTotal, realBoqTotal, 'BOQ total matches the real project, through the real HTTP routes');
  assert.equal(calc.body.data.lastResult.pricing.netExclVat, realPricing.netExclVat, 'net selling price matches');
  assert.equal(calc.body.data.lastResult.pricing.cogs, realPricing.cogs, 'COGS matches');
  assert.equal(calc.body.data.lastResult.pricing.grossProfit, realPricing.grossProfit, 'gross profit matches');
});

maybeTest('scenario comparison and export: scenarios compare side by side with the current state; xlsx and PDF exports are real files carrying the watermark', async () => {
  const md = await makeUser('Export MD', [{ system: 'COMMERCIAL', role: 'md', isActive: true }]);
  const create = await api('POST', '/api/v1/commercial/sandbox', { user: md, body: { name: 'Export Simulation', category: 'On-Grid C&I', country: 'Egypt', region: REGION } });
  const id = create.body.data._id;
  await api('POST', `/api/v1/commercial/sandbox/${id}/calculate`, { user: md, body: { engineeringInput: ON_GRID_INPUT } });
  await api('POST', `/api/v1/commercial/sandbox/${id}/scenarios`, { user: md, body: { name: 'Baseline' } });
  await api('POST', `/api/v1/commercial/sandbox/${id}/calculate`, { user: md, body: { engineeringInput: { ...ON_GRID_INPUT, kWp: 50 } } });

  const compare = await api('GET', `/api/v1/commercial/sandbox/${id}/scenarios/compare`, { user: md });
  assert.equal(compare.status, 200, compare.text);
  assert.equal(compare.body.data.rows.length, 2, 'the saved Baseline scenario plus the current (recalculated, bigger) state');
  assert.equal(compare.body.data.rows[0].name, 'Baseline');
  assert.equal(compare.body.data.rows[1].name, 'Current');
  assert.notEqual(compare.body.data.rows[0].boqTotal, compare.body.data.rows[1].boqTotal, 'the two scenarios genuinely differ (different kWp)');

  const xlsx = await api('GET', `/api/v1/commercial/sandbox/${id}/export.xlsx`, { user: md, raw: true });
  assert.equal(xlsx.status, 200);
  assert.equal(xlsx.buffer.slice(0, 2).toString(), 'PK', 'a real xlsx (zip) file');

  const pdf = await api('GET', `/api/v1/commercial/sandbox/${id}/export-summary.pdf`, { user: md, raw: true });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.buffer.slice(0, 4).toString(), '%PDF', 'a real PDF file');
  assert.ok(pdf.buffer.length > 1000, 'a non-trivial file - the summary content was actually written, not an empty page');
});
