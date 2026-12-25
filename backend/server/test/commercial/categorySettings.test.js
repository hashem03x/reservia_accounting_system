const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');

// DE-CR-CAT-01 Rev 03, C-02: the category settings through the real routes, on a LOCAL MongoDB
// (self-skips without TEST_DB_URI).
const DB_URI = process.env.TEST_DB_URI || '';
const RUN = /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(DB_URI);
const maybeTest = RUN ? test : test.skip;

const ApiError = require('../../utils/apiError');
const authPath = require.resolve('../../controller/user/authController');
require.cache[authPath] = {
  id: authPath, filename: authPath, loaded: true,
  exports: {
    protect: async (req, res, next) => {
      req.user = await mongoose.model('User').findById(req.header('x-test-user'));
      return req.user ? next() : next(new ApiError('You are not logged in.', 401));
    },
    forgotPassword: (req, res) => res.status(200).json({}),
  },
};

let server, baseUrl, User;
const users = {};

async function start(mounts) {
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  require('../../models/inventory/productModel');
  require('../../models/categoryModel');
  const express = require('express');
  const app = express();
  app.use(express.json());
  for (const [path, router] of mounts) app.use(`/api/v1/commercial/${path}`, require(`../../routes/commercial/${router}`));
  app.use(require('../../middleware/errorMiddleware'));
  server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}/api/v1/commercial`;
  for (const role of ['md', 'technical', 'sales', 'commercial_director']) {
    users[role] = await User.create({ name: `${role} user`, email: `${role}@reservia.test`, password: 'x', role: 'operator', type: 'online', systemMemberships: [{ system: 'COMMERCIAL', role, isActive: true }] });
  }
}

async function stop() {
  await new Promise(r => server.close(r));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}

async function call(method, path, role, body) {
  const form = body instanceof FormData;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'x-test-user': String(users[role]._id), ...(body && !form ? { 'content-type': 'application/json' } : {}) },
    body: form ? body : body && JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, message: json.message, data: json.data, body: json };
}

let registry, CommercialProject;

before(async () => {
  if (!RUN) return;
  await start([['categories', 'categoryRoute']]);
  registry = require('../../utils/commercial/categoryRegistry');
  CommercialProject = require('../../models/commercial/commercialProjectModel');
});
after(async () => { if (RUN) await stop(); });

maybeTest('only the MD sees or changes the categories', async () => {
  for (const role of ['technical', 'sales', 'commercial_director']) {
    assert.equal((await call('GET', '/categories', role)).status, 403);
    assert.equal((await call('POST', '/categories', role, { name: 'X', codePrefix: 'XXA', note: 'x' })).status, 403);
    assert.equal((await call('PUT', '/categories/Hybrid', role, { active: false, note: 'x' })).status, 403);
  }
  const list = await call('GET', '/categories', 'md');
  assert.equal(list.data.categories.length, 7);
  assert.ok(list.data.categories.every(c => c.builtIn && !c.inUse));
});

maybeTest('a new category needs a unique name and prefix and a reason, and is applied at once', async () => {
  const add = body => call('POST', '/categories', 'md', { note: 'new product', ...body });
  assert.match((await add({ name: 'EV Charging', codePrefix: 'SLT' })).message, /already used by Solar Lighting/);
  assert.equal((await add({ name: 'EV Charging', codePrefix: 'STL' })).status, 400);
  assert.equal((await add({ name: 'Street Lighting', codePrefix: 'EVC' })).status, 400);
  assert.equal((await add({ name: 'EV Charging' })).status, 400);
  assert.equal((await add({ name: 'EV Charging', codePrefix: 'EVC', note: '' })).status, 400);
  const ok = await add({ name: 'EV Charging', codePrefix: 'evc', sizeLabelEn: 'Approx. chargers', sizeUnit: 'chargers' });
  assert.equal(ok.status, 201, ok.message);
  assert.equal(registry.get('EV Charging').codePrefix, 'EVC');
  assert.equal(registry.get('EV Charging').boqTemplate, 'generic');
  assert.equal(ok.data.history[0].note, 'new product');
});

maybeTest('a built-in is deactivated not renamed, and a prefix change leaves issued numbers alone', async () => {
  const project = await CommercialProject.collection.insertOne({ category: 'Street Lighting', projectCode: 'STL-000001' });
  const put = (name, body) => call('PUT', `/categories/${encodeURIComponent(name)}`, 'md', { note: 'change', ...body });
  assert.match((await put('Solar Lighting', { name: 'Lights' })).message, /built-in category and keeps its name/);
  assert.match((await put('Solar Lighting', { boqTemplate: 'generic' })).message, /part of its calculation/);
  assert.match((await put('Solar Lighting', { gpFloorPct: 0.5 })).message, /floor GP/);

  const saved = await put('Solar Lighting', { codePrefix: 'SLX', nameAr: 'إنارة', minYearlyOmFeeEgp: 2000, targetGpPct: 0.4 });
  assert.equal(saved.status, 200, saved.message);
  assert.deepEqual([registry.get('Solar Lighting').codePrefix, registry.get('Solar Lighting').minYearlyOmFeeEgp], ['SLX', 2000]);
  assert.equal((await CommercialProject.collection.findOne({ _id: project.insertedId })).projectCode, 'STL-000001');
  assert.equal(saved.data.categories.find(c => c.name === 'Solar Lighting').inUse, true);

  await put('Solar Lighting', { minYearlyOmFeeEgp: null });
  assert.equal(registry.get('Solar Lighting').minYearlyOmFeeEgp, null);
  await put('Hybrid', { active: false });
  assert.equal(registry.names({ activeOnly: true }).includes('Hybrid'), false);
  assert.equal((await call('DELETE', '/categories/Hybrid', 'md')).status, 404);
});

maybeTest('a later category can be renamed only while no project uses it', async () => {
  const put = (name, body) => call('PUT', `/categories/${encodeURIComponent(name)}`, 'md', { note: 'rename', ...body });
  const renamed = await put('EV Charging', { name: 'Charging' });
  assert.equal(renamed.status, 200, renamed.message);
  assert.equal(registry.get('Charging').codePrefix, 'EVC');
  assert.equal(registry.isKnown('EV Charging'), false);
  await CommercialProject.collection.insertOne({ category: 'Charging', projectCode: 'EVC-000001' });
  assert.match((await put('Charging', { name: 'Chargers' })).message, /is in use and keeps its name/);
});
