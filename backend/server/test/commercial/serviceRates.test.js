const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');

// DE-CR-CAT-01 Rev 03, PB-07 / 6.1 and PB-08: the service rates and the region sun values through
// the real routes, on a LOCAL MongoDB (self-skips without TEST_DB_URI).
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

before(async () => {
  if (!RUN) return;
  await start([['service-rates', 'serviceRatesRoute'], ['pricing-config', 'pricingConfigRoute']]);
});
after(async () => { if (RUN) await stop(); });

maybeTest('rates start blank; only the MD reads or saves them', async () => {
  const view = await call('GET', '/service-rates', 'md');
  assert.equal(view.status, 200, view.message);
  assert.equal(view.data.current, null);
  assert.ok(view.data.keys.some(k => k.key === 'mason' && k.unit === 'person-day'));
  for (const role of ['technical', 'sales', 'commercial_director']) {
    assert.equal((await call('GET', '/service-rates', role)).status, 403);
    assert.equal((await call('POST', '/service-rates', role, { rates: [], note: 'x' })).status, 403);
  }
});

maybeTest('each save is a new version with its reason; history keeps them; a zero or unreasoned save is refused', async () => {
  assert.equal((await call('POST', '/service-rates', 'md', { rates: [{ key: 'mason', value: 700 }] })).status, 400);
  assert.equal((await call('POST', '/service-rates', 'md', { rates: [{ key: 'mason', value: 0 }], note: 'x' })).status, 400);
  const first = await call('POST', '/service-rates', 'md', { rates: [{ key: 'mason', value: 700, validUntil: '2027-06-30' }, { key: 'truck', band: 'Near', value: 5000 }, { key: 'helper', value: '' }], note: 'Operations quote' });
  assert.equal(first.status, 201, first.message);
  assert.equal(first.data.rates.length, 2);
  await call('POST', '/service-rates', 'md', { rates: [{ key: 'mason', value: 750 }, { key: 'mason', region: 'Red Sea', value: 900 }], note: 'New year' });
  const view = await call('GET', '/service-rates', 'md');
  assert.deepEqual(view.data.current.rates.map(r => r.value), [750, 900]);
  assert.deepEqual(view.data.history.map(h => h.note), ['New year', 'Operations quote']);
});

maybeTest('PB-08: the two sun columns are saved per region with the reason and audit; blank stays blank', async () => {
  const save = await call('PUT', '/pricing-config', 'md', { note: 'Red Sea sun', scopes: { shared: { sun: { worstMonthByRegion: { 'Cairo - 10th of Ramadan': 3.4, 'Red Sea': 4.1 }, yearlyByRegion: { 'Red Sea': 6 } } } } });
  assert.equal(save.status, 200, save.message);
  assert.equal(save.data.scopes.shared.sun.worstMonthByRegion['Red Sea'], 4.1);
  assert.equal(save.data.scopes.shared.sun.worstMonthByRegion.Suez, undefined);
  const history = await call('GET', '/pricing-config/history', 'md');
  assert.equal(history.data[0].note, 'Red Sea sun');
  assert.equal((await call('PUT', '/pricing-config', 'md', { note: 'x', scopes: { lighting: { lightsPerDay: 0 } } })).status, 400);
  const week = days => call('PUT', '/pricing-config', 'md', { note: 'site week', scopes: { shared: { siteDaysPerWeek: days } } });
  assert.equal((await week(0)).status, 400);
  assert.equal((await week(5)).data.scopes.shared.siteDaysPerWeek, 5);
  assert.equal((await call('PUT', '/pricing-config', 'technical', { note: 'x', scopes: {} })).status, 403);
});
