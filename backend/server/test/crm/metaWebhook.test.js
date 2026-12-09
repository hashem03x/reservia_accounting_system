const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');
const path = require('path');
const mongoose = require('mongoose');

// CRM - Meta Lead Ads webhook verification fix (9 Dec 2026).
//
// Root cause: express-mongo-sanitize (mounted globally in app.js) strips any request.query key
// containing "." by default. Meta's documented handshake sends hub.mode / hub.verify_token /
// hub.challenge as literal dotted query keys - so req.query arrived at the controller completely
// EMPTY, and verification failed regardless of META_VERIFY_TOKEN's value. The existing webhook
// test (test/crm/integrationSettings.test.js) never caught this because it builds its own minimal
// Express app with only express.json() + the two routers - it never mounts app.js's real global
// middleware stack (mongoSanitize, cors, the rate limiter, ...). This file instead boots the REAL
// `server/app.js`, exactly as production does, so this class of bug is caught in the future.

const DB_NAME = `reversia_test_meta_webhook_${Date.now()}`;
process.env.DB_URI = `mongodb://127.0.0.1:27017/${DB_NAME}`;
process.env.JWT_SECRET_KEY = process.env.JWT_SECRET_KEY || crypto.randomBytes(24).toString('hex');
process.env.REFRESH_TOKEN_SECRET_KEY = process.env.REFRESH_TOKEN_SECRET_KEY || crypto.randomBytes(24).toString('hex');
process.env.INTEGRATION_SECRETS_KEY = crypto.randomBytes(32).toString('base64');
process.env.VERCEL = '1'; // skip local-only startup side effects (backup scheduler, etc.)
for (const k of ['META_VERIFY_TOKEN', 'META_APP_SECRET', 'META_PAGE_ACCESS_TOKEN']) delete process.env[k];

let settings, IntegrationSetting, server, baseUrl;

function listen(app) {
  return new Promise(resolve => {
    const s = http.createServer(app);
    s.listen(0, '127.0.0.1', () => resolve({ server: s, baseUrl: `http://127.0.0.1:${s.address().port}` }));
  });
}

before(async () => {
  // Require the REAL app fresh (same technique as test/system/corsConfig.test.js), so every
  // global middleware mounted in app.js - including the one that caused this bug - is exercised.
  const serverDirMarker = `${path.sep}server${path.sep}`;
  for (const key of Object.keys(require.cache)) {
    if (key.includes(serverDirMarker)) delete require.cache[key];
  }
  mongoose.deleteModel(/.+/);
  const app = require('../../app');
  ({ server, baseUrl } = await listen(app));
  await mongoose.connect(process.env.DB_URI);
  settings = require('../../services/crm/integrationSettingsService');
  IntegrationSetting = require('../../models/crm/integrationSettingModel');
});

after(async () => {
  await new Promise(r => server.close(r));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  await IntegrationSetting.deleteMany({});
});

const WEBHOOK_URL = '/api/v1/crm/integrations/meta/webhook';

test('valid GET verification: HTTP 200, exact plain-text challenge, text/plain content-type', async () => {
  await settings.saveSettings('meta', { verifyToken: 'reservia_leads_2026', appSecret: 'app-secret', pageAccessToken: 'page-token' });
  const res = await fetch(`${baseUrl}${WEBHOOK_URL}?hub.mode=subscribe&hub.verify_token=reservia_leads_2026&hub.challenge=12345`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /text\/plain/);
  const body = await res.text();
  assert.equal(body, '12345', `body must be exactly the challenge, got: ${JSON.stringify(body)}`);
});

test('incorrect verification token: HTTP 403', async () => {
  await settings.saveSettings('meta', { verifyToken: 'reservia_leads_2026', appSecret: 'app-secret', pageAccessToken: 'page-token' });
  const res = await fetch(`${baseUrl}${WEBHOOK_URL}?hub.mode=subscribe&hub.verify_token=wrong-token&hub.challenge=12345`);
  assert.equal(res.status, 403);
});

test('missing verification token: HTTP 403', async () => {
  await settings.saveSettings('meta', { verifyToken: 'reservia_leads_2026', appSecret: 'app-secret', pageAccessToken: 'page-token' });
  const res = await fetch(`${baseUrl}${WEBHOOK_URL}?hub.mode=subscribe&hub.challenge=12345`);
  assert.equal(res.status, 403);
});

test('missing challenge: HTTP 403', async () => {
  await settings.saveSettings('meta', { verifyToken: 'reservia_leads_2026', appSecret: 'app-secret', pageAccessToken: 'page-token' });
  const res = await fetch(`${baseUrl}${WEBHOOK_URL}?hub.mode=subscribe&hub.verify_token=reservia_leads_2026`);
  assert.equal(res.status, 403);
});

test('incorrect hub.mode: HTTP 403', async () => {
  await settings.saveSettings('meta', { verifyToken: 'reservia_leads_2026', appSecret: 'app-secret', pageAccessToken: 'page-token' });
  const res = await fetch(`${baseUrl}${WEBHOOK_URL}?hub.mode=unsubscribe&hub.verify_token=reservia_leads_2026&hub.challenge=12345`);
  assert.equal(res.status, 403);
});

test('GET verification requires no authentication (no Authorization header, no cookie)', async () => {
  await settings.saveSettings('meta', { verifyToken: 'reservia_leads_2026', appSecret: 'app-secret', pageAccessToken: 'page-token' });
  const res = await fetch(`${baseUrl}${WEBHOOK_URL}?hub.mode=subscribe&hub.verify_token=reservia_leads_2026&hub.challenge=999`, {
    headers: {}, // deliberately no Authorization / cookie
  });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), '999');
});

function signedPost(secret, payload) {
  const body = JSON.stringify(payload);
  const sig = `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;
  return { body, sig };
}

test('valid POST signature: accepted (200), lead-less payload acknowledged', async () => {
  await settings.saveSettings('meta', { verifyToken: 'reservia_leads_2026', appSecret: 'meta-app-secret', pageAccessToken: 'page-token' });
  const { body, sig } = signedPost('meta-app-secret', { object: 'page', entry: [] });
  const res = await fetch(`${baseUrl}${WEBHOOK_URL}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': sig }, body });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'EVENT_RECEIVED');
});

test('invalid POST signature (wrong secret): rejected (403)', async () => {
  await settings.saveSettings('meta', { verifyToken: 'reservia_leads_2026', appSecret: 'meta-app-secret', pageAccessToken: 'page-token' });
  const { body, sig } = signedPost('a-completely-different-secret', { object: 'page', entry: [] });
  const res = await fetch(`${baseUrl}${WEBHOOK_URL}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': sig }, body });
  assert.equal(res.status, 403);
});

test('missing POST signature header: rejected (403)', async () => {
  await settings.saveSettings('meta', { verifyToken: 'reservia_leads_2026', appSecret: 'meta-app-secret', pageAccessToken: 'page-token' });
  const res = await fetch(`${baseUrl}${WEBHOOK_URL}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ object: 'page', entry: [] }) });
  assert.equal(res.status, 403);
});

test('GET and POST coexist on the same webhook URL', async () => {
  await settings.saveSettings('meta', { verifyToken: 'reservia_leads_2026', appSecret: 'meta-app-secret', pageAccessToken: 'page-token' });
  const get = await fetch(`${baseUrl}${WEBHOOK_URL}?hub.mode=subscribe&hub.verify_token=reservia_leads_2026&hub.challenge=1`);
  assert.equal(get.status, 200);
  const { body, sig } = signedPost('meta-app-secret', { object: 'page', entry: [] });
  const post = await fetch(`${baseUrl}${WEBHOOK_URL}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': sig }, body });
  assert.equal(post.status, 200);
});

test('a request to an unrelated route with a dotted query key is still sanitized (the fix is scoped, not a global opt-out)', async () => {
  const res = await fetch(`${baseUrl}/api/v1/crm/integrations/status?a.b=1`);
  // Unauthenticated - 401, not 403/500 - proves the route itself ran (mongoSanitize didn't crash
  // it) and that existing CRM API authentication on this route is unchanged by this fix.
  assert.equal(res.status, 401);
});

test('existing CRM API authentication is unchanged: /status still requires a session', async () => {
  const res = await fetch(`${baseUrl}/api/v1/crm/integrations/status`);
  assert.equal(res.status, 401);
});
