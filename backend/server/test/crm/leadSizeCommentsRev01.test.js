const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

// Developer Note Rev 01, Part C (17 Dec 2026) - the CRM lead's comments and approximate system size,
// acceptance tests L-T1 to L-T6. The pure parts (size helper, validators, stage rule, gap flag) run
// without a database; the lead-service parts need the LOCAL MongoDB replica set (TEST_DB_URI) and
// self-skip without it.

const { suggestSize, sizeError, sizeLabel } = require('../../utils/crm/leadSize');
const { evaluateStageTransition } = require('../../utils/crm/stageRules');
const { capacityGap } = require('../../utils/commercial/capacityGap');
const { createLeadValidator, updateLeadDetailsValidator, addCommentValidator } = require('../../utils/validators/crm/leadValidators');
const { validateCrmInput } = require('../../services/commercial/dealEngineLeadService');

const DB_URI = process.env.TEST_DB_URI;
const RUN = !!DB_URI;
const maybeTest = RUN ? test : test.skip;

/** Runs an express-validator chain on a body; resolves to the 400 errors, or null when it passed. */
async function runValidator(chain, body, params = {}) {
  const req = { body, params, query: {}, headers: {} };
  let result = null;
  const res = { status: code => ({ json: payload => { result = { code, ...payload }; } }) };
  for (const mw of chain) {
    let nextCalled = false;
    // eslint-disable-next-line no-await-in-loop
    await mw(req, res, () => { nextCalled = true; });
    if (!nextCalled) break;
  }
  return result;
}

const BASE_LEAD = { phone: '01012345678', channel: 'phone', source: 'Referral', name: 'Villa owner', segment: 'villa', governorate: 'Cairo' };

// ------------------------------------------------------------------ L-T1 / L2 / L6: the size is mandatory

test('L-T1: a New Lead without a size is blocked and the message names the field', async () => {
  const out = await runValidator(createLeadValidator, { ...BASE_LEAD });
  assert.equal(out?.code, 400);
  const msg = out.errors.map(e => e.msg).join(' | ');
  assert.match(msg, /Approx\. system size \(kWp\) is required/);
});

test('L2: the size must be above 0 with at most two decimals; a valid one passes', async () => {
  for (const [value, re] of [[0, /must be a number above 0/], [-3, /must be a number above 0/], ['abc', /must be a number above 0/], [7.125, /at most two decimals/]]) {
    const out = await runValidator(createLeadValidator, { ...BASE_LEAD, systemSizeKwp: value });
    assert.equal(out?.code, 400, String(value));
    assert.match(out.errors.map(e => e.msg).join(' | '), re, String(value));
  }
  assert.equal(await runValidator(createLeadValidator, { ...BASE_LEAD, systemSizeKwp: 7.25 }), null);
  assert.equal(await runValidator(createLeadValidator, { ...BASE_LEAD, systemSizeKwp: '41.8' }), null);
});

test('L6: an O&M contract lead names the field "Installed system size (kWp)" and it is mandatory too', async () => {
  const out = await runValidator(createLeadValidator, { ...BASE_LEAD, dealType: 'om_contract' });
  assert.match(out.errors.map(e => e.msg).join(' | '), /Installed system size \(kWp\) is required/);
  assert.equal(await runValidator(createLeadValidator, { ...BASE_LEAD, dealType: 'om_contract', systemSizeKwp: 100 }), null);
  assert.equal(sizeLabel('om_contract'), 'Installed system size (kWp)');
  assert.equal(sizeLabel('new_system'), 'Approx. system size (kWp)');
});

test('L2: Edit Lead may leave the size out, but can not clear it or set an invalid one', async () => {
  const id = '000000000000000000000001';
  assert.equal(await runValidator(updateLeadDetailsValidator, { name: 'New name' }, { id }), null);
  const cleared = await runValidator(updateLeadDetailsValidator, { systemSizeKwp: null }, { id });
  assert.match(cleared.errors.map(e => e.msg).join(' | '), /is required/);
  const bad = await runValidator(updateLeadDetailsValidator, { systemSizeKwp: 1.234 }, { id });
  assert.match(bad.errors.map(e => e.msg).join(' | '), /at most two decimals/);
});

test('L4: the Deal Engine New Project form makes "Estimated capacity, kWp" mandatory', () => {
  const crm = { channel: 'referral', source: 'Referral', governorate: 'Cairo' };
  assert.match(validateCrmInput(crm).errors.join(' | '), /Estimated capacity, kWp is required/);
  assert.match(validateCrmInput({ ...crm, estimatedKwp: 0 }).errors.join(' | '), /Estimated capacity, kWp must be a number above 0/);
  const ok = validateCrmInput({ ...crm, estimatedKwp: 120.5 });
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.values.estimatedKwp, 120.5);
});

// ------------------------------------------------------------------ L-T2 / L-T3: the size helper

test('L-T2: a villa with a EGP 3,500 monthly bill suggests about 7 kWp (household tariff, 95% of use, 1,951 kWh/kWp)', () => {
  const s = suggestSize({ segment: 'villa', monthlyBillEgp: 3500 });
  assert.equal(s.kwp, 7);
  assert.ok(Math.abs(s.monthlyKwh - 3500 / 2.89) < 0.01, 'above 1,000 kWh the whole month is at the top household rate, as in the configurator');
});

test('L-T3: a farm with a 40 HP pump suggests about 41.8 kWp (HP x 0.746 x 1.4)', () => {
  assert.equal(suggestSize({ segment: 'farm', pumpHp: 40 }).kwp, 41.8);
});

test('L3: factories at EGP 2.55/kWh; monthly kWh can be given instead of the bill; missing inputs never produce a guess', () => {
  assert.equal(suggestSize({ segment: 'factory', monthlyBillEgp: 25500 }).kwp, Math.round(((25500 / 2.55) * 12 / 1951) * 100) / 100);
  assert.equal(suggestSize({ segment: 'factory', monthlyKwh: 10000 }).kwp, Math.round((10000 * 12 / 1951) * 100) / 100);
  assert.equal(suggestSize({ segment: 'villa', monthlyKwh: 1200 }).kwp, Math.floor(((1200 * 12 * 0.95) / 1951) * 2) / 2);
  assert.equal(suggestSize({ segment: 'farm' }).kwp, null);
  assert.equal(suggestSize({ segment: 'villa' }).kwp, null);
  // A suggestion is always a valid lead size (above 0, two decimals at most).
  for (const s of [suggestSize({ segment: 'villa', monthlyBillEgp: 3500 }), suggestSize({ segment: 'farm', pumpHp: 40 }), suggestSize({ segment: 'factory', monthlyBillEgp: 123456 })]) {
    assert.equal(sizeError(s.kwp), null);
  }
});

test('L3 (MD decision 17 Dec 2026): ONE yield in Pricing Config for the size helper and the website calculator, 1,951 for now', () => {
  const { ENGINE_DEFAULTS, engineSettings, validateEngine } = require('../../services/commercial/dealEngineSettings');
  assert.equal(ENGINE_DEFAULTS.yield.quickEstimateKwhPerKwp, 1951);
  assert.equal(engineSettings({ engine: { yield: { defaultKwhPerKwp: 1734 } } }).yield.quickEstimateKwhPerKwp, 1951, 'an older stored config gets the default');
  const next = validateEngine({ yield: { quickEstimateKwhPerKwp: 1800 } }, engineSettings({}));
  assert.equal(next.yield.quickEstimateKwhPerKwp, 1800);
  assert.equal(next.yield.defaultKwhPerKwp, 1734, 'the Deal Engine design yield is separate and untouched');
  assert.throws(() => validateEngine({ yield: { quickEstimateKwhPerKwp: 50 } }, engineSettings({})), /between 800 and 2600/);
  // The helper uses the value it is given (the controller passes Pricing Config's).
  const at1951 = suggestSize({ segment: 'factory', monthlyKwh: 10000 });
  const at1800 = suggestSize({ segment: 'factory', monthlyKwh: 10000 }, { yieldKwhPerKwp: 1800 });
  assert.equal(at1951.yieldKwhPerKwp, 1951);
  assert.equal(at1800.kwp, Math.round((10000 * 12 / 1800) * 100) / 100);
  assert.match(at1800.basis, /at 1800 kWh.kWp/);
});

// ------------------------------------------------------------------ L-T5 / L4: Size missing -> not past Contacted

test('L-T5 (rule): a lead without a size can reach Contacted but not move past it; with a size it can', () => {
  const base = { role: 'md', followUpAt: '2026-12-30', governorate: 'Cairo', dealType: 'new_system' };
  assert.deepEqual(evaluateStageTransition({ ...base, from: 'new', to: 'contacted', systemSizeKwp: null }), []);
  const blocked = evaluateStageTransition({ ...base, from: 'contacted', to: 'qualified', systemSizeKwp: null });
  assert.deepEqual(blocked.map(v => v.code), ['SIZE_REQUIRED']);
  assert.equal(blocked[0].overridable, false);
  assert.match(blocked[0].message, /Size missing/);
  assert.deepEqual(evaluateStageTransition({ ...base, from: 'contacted', to: 'qualified', systemSizeKwp: 12 }), []);
  // Moving BACK, or to Lost, is never blocked by it.
  assert.deepEqual(evaluateStageTransition({ ...base, from: 'site_survey', to: 'qualified', systemSizeKwp: null }), []);
  assert.deepEqual(evaluateStageTransition({ ...base, from: 'contacted', to: 'lost', lostReason: 'Price', systemSizeKwp: null }), []);
  // Older pure callers that do not pass a size are unaffected.
  assert.deepEqual(evaluateStageTransition({ ...base, from: 'contacted', to: 'qualified' }), []);
  // New -> a later stage is the same rule (a new lead or an import starts at New).
  assert.ok(evaluateStageTransition({ ...base, from: 'new', to: 'qualified', systemSizeKwp: null }).some(v => v.code === 'SIZE_REQUIRED'));
});

test('L4 (MD decision 17 Dec 2026): a lead already past Contacted is never blocked for a missing size - it keeps the flag', () => {
  const base = { role: 'md', followUpAt: '2026-12-30', governorate: 'Cairo', dealType: 'new_system', systemSizeKwp: null };
  assert.deepEqual(evaluateStageTransition({ ...base, from: 'qualified', to: 'site_survey' }), []);
  assert.deepEqual(evaluateStageTransition({ ...base, from: 'site_survey', to: 'proposal_sent' }), []);
  assert.deepEqual(evaluateStageTransition({ ...base, from: 'proposal_sent', to: 'negotiation' }), []);
  assert.ok(!evaluateStageTransition({ ...base, from: 'negotiation', to: 'won', valueEgp: 100000 }).some(v => v.code === 'SIZE_REQUIRED'));
  assert.equal(require('../../utils/crm/leadSize').sizeMissing({ systemSizeKwp: null }), true, 'the "Size missing" flag stays');
});

// ------------------------------------------------------------------ L-T6 / L5: estimate vs design gap

test('L-T6: lead 50 kWp, design 80 kWp -> gap flag (60% above the estimate); 30% or less is not flagged; no figure, no gap', () => {
  assert.deepEqual(capacityGap(50, 80), { estimatedKwp: 50, designKwp: 80, gapPct: 0.6, flag: true, thresholdPct: 0.3 });
  assert.equal(capacityGap(100, 130).flag, false);
  assert.equal(capacityGap(100, 131).flag, true);
  assert.equal(capacityGap(100, 65).flag, true, 'a design far BELOW the estimate is flagged too');
  assert.deepEqual(capacityGap(null, 80), { estimatedKwp: null, designKwp: 80, gapPct: null, flag: false, thresholdPct: 0.3 });
});

// ------------------------------------------------------------------ L-T4 / L1: comments

test('L1: a comment is required text of at most 1,000 characters', async () => {
  const id = '000000000000000000000001';
  assert.equal(await runValidator(addCommentValidator, { body: 'Gate code 1234, call before visiting.' }, { id }), null);
  assert.match((await runValidator(addCommentValidator, { body: '   ' }, { id })).errors[0].msg, /Write the comment/);
  assert.match((await runValidator(addCommentValidator, { body: 'x'.repeat(1001) }, { id })).errors[0].msg, /at most 1000 characters/);
  assert.equal(await runValidator(addCommentValidator, { body: 'x'.repeat(1000) }, { id }), null);
  assert.match((await runValidator(createLeadValidator, { ...BASE_LEAD, systemSizeKwp: 7, comments: 'y'.repeat(1001) })).errors.map(e => e.msg).join(' | '), /Comments can be at most 1000 characters/);
});

test('L-T4 (proposal): the proposal code never reads the lead timeline, so a comment can never reach a proposal', () => {
  for (const file of ['proposalService.js', 'proposalPdf.js']) {
    const src = fs.readFileSync(path.join(__dirname, '../../services/commercial', file), 'utf8');
    assert.doesNotMatch(src, /Activity\.(find|findOne|aggregate)|['"]comment['"]/, `${file} must not read lead activities or comments`);
  }
});

// ------------------------------------------------------------------ database: lead service

let Lead, Activity, StageHistory, User, leadService;

before(async () => {
  if (!RUN) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  Lead = require('../../models/crm/leadModel');
  Activity = require('../../models/crm/activityModel');
  StageHistory = require('../../models/crm/stageHistoryModel');
  require('../../models/commercial/commercialProjectModel');
  leadService = require('../../services/crm/leadService');
  await Promise.all([Lead.init(), Activity.init(), StageHistory.init()]);
});

after(async () => {
  if (!RUN) return;
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  if (!RUN) return;
  await Promise.all([Lead.deleteMany({}), Activity.deleteMany({}), StageHistory.deleteMany({}), User.deleteMany({})]);
});

const crmUser = (name, role = 'md') =>
  User.create({ name, email: `${name.toLowerCase().replace(/\s+/g, '.')}.${Date.now()}@reservia.test`, password: 'x', role: 'operator', type: 'online', systemMemberships: [{ system: 'CRM', role, isActive: true }] });

maybeTest('L-T4: two comments from two users both show on the timeline with author and date; the New Lead comment is the first', async () => {
  const md = await crmUser('Maha MD');
  const bdm = await crmUser('Bassem BDM', 'bdm');
  const { lead } = await leadService.intakeLead({ ...BASE_LEAD, systemSizeKwp: 7, comments: 'Customer wants installation before summer.' }, { userId: md._id });
  await leadService.addComment(lead._id, 'Site access through the back gate only.', { userId: bdm._id });
  const comments = await Activity.find({ lead: lead._id, type: 'comment' }).sort({ createdAt: 1 });
  assert.equal(comments.length, 2);
  assert.equal(comments[0].body, 'Customer wants installation before summer.');
  assert.equal(comments[0].author.name, 'Maha MD');
  assert.equal(comments[1].author.name, 'Bassem BDM');
  assert.ok(comments.every(c => c.createdAt instanceof Date));
  // Edit Lead's Comments box adds a NEW comment; the earlier ones stay as written.
  await leadService.updateLeadDetails(lead._id, { comments: 'Prefers WhatsApp.' }, { userId: md._id });
  assert.equal(await Activity.countDocuments({ lead: lead._id, type: 'comment' }), 3);
  // An empty box adds nothing.
  await leadService.updateLeadDetails(lead._id, { comments: '   ', name: 'Villa owner 2' }, { userId: md._id });
  assert.equal(await Activity.countDocuments({ lead: lead._id, type: 'comment' }), 3);
});

maybeTest('L-T5: a lead imported without a size (CSV / website / ad form) is saved, reaches Contacted, and can not move past it until a size is entered', async () => {
  const md = await crmUser('Mona MD');
  const { lead } = await leadService.intakeLead({ phone: '01111111111', channel: 'web_form', source: 'Website form', governorate: 'Giza', owner: md._id }, { userId: md._id });
  const stored = await Lead.findById(lead._id).lean();
  assert.equal(stored.systemSizeKwp, null, 'imported - never rejected, never filled in');
  assert.equal(stored.dealType, 'new_system');
  await leadService.changeStage(lead._id, { to: 'contacted' }, { userId: md._id, role: 'md', actor: md });
  await assert.rejects(
    () => leadService.changeStage(lead._id, { to: 'qualified', followUpAt: '2026-12-30' }, { userId: md._id, role: 'md', actor: md }),
    /Size missing/
  );
  // Even the MD's override does not pass it (data, not path).
  await assert.rejects(
    () => leadService.changeStage(lead._id, { to: 'qualified', followUpAt: '2026-12-30', overrideReason: 'urgent' }, { userId: md._id, role: 'md', actor: md }),
    /Size missing/
  );
  await leadService.updateLeadDetails(lead._id, { systemSizeKwp: 15 }, { userId: md._id });
  const moved = await leadService.changeStage(lead._id, { to: 'qualified', followUpAt: '2026-12-30' }, { userId: md._id, role: 'md', actor: md });
  assert.equal(moved.stage, 'qualified');
});

maybeTest('L4: a repeat enquiry that brings a size fills a "Size missing" lead, never overwrites an existing size', async () => {
  const { lead } = await leadService.intakeLead({ phone: '01222222222', channel: 'web_form', source: 'Website form' });
  await leadService.intakeLead({ phone: '01222222222', channel: 'web_form', source: 'Website form', systemSizeKwp: 9.5 });
  assert.equal((await Lead.findById(lead._id).lean()).systemSizeKwp, 9.5);
  await leadService.intakeLead({ phone: '01222222222', channel: 'web_form', source: 'Website form', systemSizeKwp: 30 });
  assert.equal((await Lead.findById(lead._id).lean()).systemSizeKwp, 9.5);
});

maybeTest('L2 (service): an edit can not clear the size or set an invalid one', async () => {
  const { lead } = await leadService.intakeLead({ ...BASE_LEAD, phone: '01033333333', systemSizeKwp: 7 });
  await assert.rejects(() => leadService.updateLeadDetails(lead._id, { systemSizeKwp: null }), /Approx\. system size \(kWp\) is required/);
  await assert.rejects(() => leadService.updateLeadDetails(lead._id, { systemSizeKwp: 0, dealType: 'om_contract' }), /Installed system size \(kWp\) must be a number above 0/);
  const updated = await leadService.updateLeadDetails(lead._id, { systemSizeKwp: '8.75' });
  assert.equal(updated.systemSizeKwp, 8.75);
});

// ------------------------------------------------------------------ L-T1 retest (client, 18 Dec 2026): a DIRECT API request

maybeTest('L-T1 retest: POST /crm/leads without a valid size is rejected by the API itself (400, message names the field); with a size it is created', async () => {
  const express = require('express');
  const { createLeadValidator: chain } = require('../../utils/validators/crm/leadValidators');
  const leadController = require('../../controller/crm/leadController');
  const md = await crmUser('Api Md');
  const app = express();
  app.use(express.json());
  // The real validator chain and controller of routes/crm/leadRoute.js; only authentication is stubbed.
  app.post('/crm/leads', (req, _res, next) => { req.user = md; req.crmRole = 'md'; next(); }, chain, leadController.createLead);
  app.use((err, _req, res, _next) => res.status(err.statusCode || 500).json({ message: err.message }));
  const server = app.listen(0);
  const url = `http://127.0.0.1:${server.address().port}/crm/leads`;
  const post = body => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async r => ({ status: r.status, body: await r.json() }));
  try {
    for (const [body, re] of [
      [{ ...BASE_LEAD }, /Approx\. system size \(kWp\) is required/],
      [{ ...BASE_LEAD, systemSizeKwp: 0 }, /must be a number above 0/],
      [{ ...BASE_LEAD, systemSizeKwp: 7.125 }, /at most two decimals/],
      [{ ...BASE_LEAD, dealType: 'om_contract' }, /Installed system size \(kWp\) is required/],
    ]) {
      const r = await post(body);
      assert.equal(r.status, 400);
      assert.match(r.body.errors.map(e => e.msg).join(' | '), re);
    }
    assert.equal(await Lead.countDocuments(), 0, 'nothing was saved');
    const ok = await post({ ...BASE_LEAD, systemSizeKwp: 12.5 });
    assert.equal(ok.status, 201);
    assert.equal((await Lead.findOne().lean()).systemSizeKwp, 12.5);
  } finally {
    server.close();
  }
});
