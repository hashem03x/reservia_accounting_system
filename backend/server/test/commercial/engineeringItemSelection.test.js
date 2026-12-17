const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');

// Engineering tab duplicate-option crash ("[@mantine/core] Duplicate options are not supported.
// Option with value "Jinko Solar 725 W" was provided more than once"): two Price Book items can share
// a model text (different brand or spec - e.g. one created by a supplier price-list upload). The form
// now selects by the item's unique key and sends `pvModuleKey` / `inverterKey` only when the model is
// ambiguous; the backend honours the key and keeps the by-model lookup when no key is sent.
//
// Part A is pure. Part B needs a LOCAL replica-set Mongo (TEST_DB_URI - never the cluster in
// backend/.env) and goes through the real routes.

const engine = require('../../services/commercial/onGridEngine');
const catalogData = require('../../services/commercial/catalogData/onGridCatalog');
const priceBook = require('../../services/commercial/priceBookLookup');
const { ENGINE_DEFAULTS } = require('../../services/commercial/dealEngineSettings');

const REGION = 'Cairo - 10th of Ramadan';
const JINKO_475 = catalogData.PV_MODULES.find(m => m.model === 'JKM475M-7RL3');

// ------------------------------------------------------------------ A. pure

test('resolvePvModule: a key picks that exact item among items sharing the model; no key = first by model (unchanged)', async () => {
  const a = { ...JINKO_475, key: 'JinkoSolar | JKM475M-7RL3 | ', pricePerWatt: 8.7 };
  const b = { ...JINKO_475, brand: 'Jinko', key: 'Jinko | JKM475M-7RL3 | 475W', pricePerWatt: 9.9 };
  assert.equal(await priceBook.resolvePvModule([a, b], 'JKM475M-7RL3', b.key), b);
  assert.equal(await priceBook.resolvePvModule([a, b], 'JKM475M-7RL3', a.key), a);
  assert.equal(await priceBook.resolvePvModule([a, b], 'JKM475M-7RL3'), a);
  assert.equal(await priceBook.resolvePvModule([a, b], 'JKM475M-7RL3', null), a);
  // a blank / non-string key is ignored (by model)
  assert.equal(await priceBook.resolvePvModule([a, b], 'JKM475M-7RL3', '  '), a);
  assert.equal(await priceBook.resolvePvModule([a, b], 'JKM475M-7RL3', 42), a);
  await assert.rejects(() => priceBook.resolvePvModule([a, b], ''), /Choose the PV module/);
});

function design(extra = {}, inverters = catalogData.GRID_INVERTERS) {
  return engine.runOnGridDesign(
    {
      kWp: 60, module: JINKO_475, inverterCandidates: inverters, structureType: 'Hangar Roof', modulesPerStringOverride: 14, acLengthM: 20,
      country: 'Egypt', region: REGION, engineSettings: { dcAcRatio: ENGINE_DEFAULTS.dcAcRatio, acCable: ENGINE_DEFAULTS.acCable },
      ...extra,
    },
    { ...catalogData, AC_CABLE_DERATING_FACTOR: 0.8, AC_CABLES: [], CABLE_LUGS: [] }
  );
}

test('forced inverter: a key picks that exact item when two items share the model; the model alone keeps the first (unchanged)', () => {
  const base = catalogData.GRID_INVERTERS.find(i => i.model === 'SUN2000-60KTL-M0');
  const a = { ...base, key: 'Huawei | SUN2000-60KTL-M0 | ' };
  const b = { ...base, key: 'Huawei | SUN2000-60KTL-M0 | M0 2025', price: base.price + 10000 };
  const invs = [...catalogData.GRID_INVERTERS.filter(i => i !== base), a, b].sort((x, y) => x.ratedKw - y.ratedKw);
  assert.equal(design({ inverterModel: base.model, inverterKey: b.key }, invs).design.inverter.price, b.price);
  assert.equal(design({ inverterModel: base.model, inverterKey: a.key }, invs).design.inverter.price, a.price);
  assert.equal(design({ inverterModel: base.model }, invs).design.inverter.price, a.price);
  assert.throws(() => design({ inverterModel: base.model, inverterKey: 'Huawei | gone | ' }, invs), /is not in the Price Book/);
  // no key, no model: automatic selection, unchanged
  assert.deepEqual(design({}, invs).design.inverter, design({}, catalogData.GRID_INVERTERS).design.inverter);
});

test('existing inputs (no keys) give exactly the same design as before', () => {
  const before = design({ inverterModel: 'SUN2000-60KTL-M0' });
  const withNull = design({ inverterModel: 'SUN2000-60KTL-M0', inverterKey: null });
  assert.deepEqual(withNull.boq, before.boq);
  assert.deepEqual(withNull.design, before.design);
});

// ------------------------------------------------------------------ B. database / routes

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
  app.use('/api/v1/commercial/materials', require('../../routes/commercial/materialRoute'));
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
async function api(method, url, { user, body, query } = {}) {
  const qs = query ? `?${new URLSearchParams(query)}` : '';
  const res = await fetch(`${baseUrl}${url}${qs}`, { method, headers: { ...(user ? { 'x-test-user': String(user._id) } : {}), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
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
  const p = await api('POST', '/api/v1/commercial/projects', { user: t.md, body: { crmLead: { estimatedKwp: 80, channel: 'phone', source: 'Referral' }, name: 'Select options deal', customer: customer._id, country: 'Egypt', region: REGION, category: 'On-Grid C&I', scope: 'Supply & Installation' } });
  assert.equal(p.status, 201, p.text);
  const r = await api('POST', `/api/v1/commercial/revisions/project/${p.body.data.project._id}`, { user: t.tech, body: { engineeringInput: input } });
  return { project: p.body.data.project, res: r, revision: r.body.data };
}
const recalc = (user, id, engineeringInput) => api('PATCH', `/api/v1/commercial/revisions/${id}`, { user, body: { engineeringInput } });
const pvLine = rev => rev.boqLines.find(l => l.component === 'PV Modules');

/** A second, complete PV Modules item with the SAME model as the seeded one, under another brand/spec and price. */
async function sameModelTwin(overrides = {}) {
  const seeded = await MaterialItem.findOne({ category: 'PV Modules', model: 'JKM475M-7RL3' }).lean();
  return MaterialItem.create({
    category: 'PV Modules', brand: 'Jinko', model: seeded.model, spec: '475W twin', unit: seeded.unit, n1: seeded.n1, attrs: { ...seeded.attrs, pricePerWatt: 9.9 },
    unitPrice: seeded.unitPrice, sourceWorkbook: 'Supplier upload TEST', sourceSheet: 'test.xlsx', key: `Jinko | ${seeded.model} | 475W twin`, ...overrides,
  });
}

maybeTest('the materials list returns each Price Book item once, with distinct keys, even when two share a model', async () => {
  const t = await team();
  await sameModelTwin();
  const r = await api('GET', '/api/v1/commercial/materials', { user: t.md, query: { category: 'PV Modules', limit: '200' } });
  assert.equal(r.status, 200, r.text);
  const twins = r.body.data.filter(x => x.model === 'JKM475M-7RL3');
  assert.equal(twins.length, 2, 'two genuine items with the same model - neither merged nor dropped');
  const keys = r.body.data.map(x => x.key);
  assert.equal(new Set(keys).size, keys.length, 'every key unique (the Select value)');
  const ids = r.body.data.map(x => String(x._id));
  assert.equal(new Set(ids).size, ids.length, 'no record returned twice');
});

maybeTest('a pvModuleKey calculates with exactly that item; without it the existing by-model behaviour is unchanged', async () => {
  const t = await team();
  const { revision } = await deal(t);
  const seededKey = pvLine(revision).materialItemKey;
  assert.ok(seededKey);
  const twin = await sameModelTwin();

  const byModel = await recalc(t.tech, revision._id, INPUT);
  assert.equal(byModel.status, 200, byModel.text);
  let rev = await CommercialRevision.findById(revision._id).lean();
  assert.equal(pvLine(rev).materialItemKey, seededKey, 'model only -> the same item as before the twin existed');

  const byKey = await recalc(t.tech, revision._id, { ...INPUT, pvModuleKey: twin.key });
  assert.equal(byKey.status, 200, byKey.text);
  rev = await CommercialRevision.findById(revision._id).lean();
  assert.equal(pvLine(rev).materialItemKey, twin.key);
  assert.equal(rev.engineeringResult.module.brand, 'Jinko');
  assert.equal(rev.engineeringInput.pvModuleKey, twin.key, 'the chosen item is stored on the revision');
  assert.ok(pvLine(rev).unitPrice > 0);
});

maybeTest('an existing revision recalculated with its unchanged input keeps the same BOQ', async () => {
  const t = await team();
  const { revision } = await deal(t);
  const original = await CommercialRevision.findById(revision._id).lean();
  await sameModelTwin();
  const again = await recalc(t.tech, revision._id, INPUT);
  assert.equal(again.status, 200, again.text);
  const rev = await CommercialRevision.findById(revision._id).lean();
  const strip = lines => lines.map(l => ({ c: l.component, d: l.description, q: l.qty, p: l.unitPrice, t: l.total, k: l.materialItemKey }));
  assert.deepEqual(strip(rev.boqLines), strip(original.boqLines));
  assert.deepEqual(rev.engineeringResult.module, original.engineeringResult.module);
  assert.equal(rev.engineeringInput.pvModuleKey, undefined);
});

maybeTest('a key for an archived or incomplete item is refused with the reason - never swapped for the other item with that model', async () => {
  const t = await team();
  const { revision } = await deal(t);
  const archived = await sameModelTwin({ archived: true });
  const r1 = await recalc(t.tech, revision._id, { ...INPUT, pvModuleKey: archived.key });
  assert.equal(r1.status, 400);
  assert.match(r1.body.message, /archived/);
  const placeholder = await sameModelTwin({ key: 'Jinko | JKM475M-7RL3 | placeholder', spec: 'placeholder', status: 'PLACEHOLDER', attrs: {} });
  const r2 = await recalc(t.tech, revision._id, { ...INPUT, pvModuleKey: placeholder.key });
  assert.equal(r2.status, 400);
  assert.match(r2.body.message, /cannot be used in a calculation yet/);
  const missing = await recalc(t.tech, revision._id, { ...INPUT, pvModuleKey: 'Nobody | JKM475M-7RL3 | ' });
  assert.equal(missing.status, 400);
  assert.match(missing.body.message, /not in the Price Book/);
  // nothing saved by the refused calculations
  const rev = await CommercialRevision.findById(revision._id).lean();
  assert.equal(pvLine(rev).materialItemKey, pvLine(revision).materialItemKey);
});

maybeTest('supplier upload preview warns (never blocks) when a New row reuses an existing model under another brand/spec', async () => {
  const { buildPreview, FIELDS } = require('../../services/commercial/priceListUploadService');
  assert.ok(FIELDS.includes('model'));
  const headers = ['Category', 'Brand', 'Model', 'Spec', 'Price', 'Rated'];
  const mapping = { category: 'Category', brand: 'Brand', model: 'Model', spec: 'Spec', unitPrice: 'Price', ratedValue: 'Rated' };
  const row = (brand, model, spec) => ({ Category: 'PV Modules', Brand: brand, Model: model, Spec: spec, Price: 4000, Rated: 475 });
  const supplier = { _id: new mongoose.Types.ObjectId(), terms: { currency: 'EGP' } };
  const { rows } = await buildPreview({
    supplier, headers, mapping, validityDate: null,
    rows: [row('Jinko', 'jkm475m 7rl3', '475W'), row('Jinko Solar', 'JKM475M-7RL3', 'x'), row('Nobody', 'ZZ-UNIQUE-1', '')],
  });
  const seeded = await MaterialItem.findOne({ category: 'PV Modules', model: 'JKM475M-7RL3' }).lean();
  // A4 (30 Nov 2026): row 2 has the existing item's brand, model and rating (only the spec text differs) -
  // it is matched to that item (Update) instead of creating a duplicate; the other two are New.
  assert.deepEqual(rows.map(r => r.status), ['New', 'Update', 'New'], JSON.stringify(rows.map(r => r.errors)));
  assert.equal(rows[1].matchedBy, 'brand+model+rating');
  // the check never changes a row's status: the exact existing item is still an Update (no warning),
  // a row with an error is still an Error
  const [sb, sm, ss] = seeded.key.split('|').map(x => x.trim());
  const { rows: other } = await buildPreview({ supplier, headers, mapping, validityDate: null, rows: [row(sb, sm, ss), { ...row('Jinko', 'JKM475M-7RL3', 'y'), Price: '' }] });
  assert.deepEqual(other.map(r => r.status), ['Update', 'Error'], JSON.stringify(other));
  assert.deepEqual(other.map(r => r.warnings), [[], []]);
  // the matched row says which item it updates; a New row whose model matches an existing item under
  // another brand is warned with that item's key
  assert.ok(rows[0].warnings.some(w => w.includes(seeded.key)), JSON.stringify(rows[0].warnings));
  assert.ok(rows[1].warnings.some(w => w.includes(seeded.key)), JSON.stringify(rows[1].warnings));
  // an unrelated model: no warning; warnings never turn a row into an error
  assert.deepEqual(rows[2].warnings, []);
  assert.ok(rows.every(r => r.errors.length === 0));
});
