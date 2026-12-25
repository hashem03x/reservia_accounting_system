const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');

// DE-CR-CAT-01 Rev 03, PB-01 to PB-06, B-09, F-14, tests T-07 and T-18: the new Price Book
// categories through the real routes, on a LOCAL MongoDB (self-skips without TEST_DB_URI).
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

let MaterialItem, Supplier, priceBook, saveManualLineToPriceBook, applyManualAndPickedLines, registry;

before(async () => {
  if (!RUN) return;
  await start([['materials', 'materialRoute'], ['suppliers', 'supplierRoute']]);
  MaterialItem = require('../../models/commercial/materialItemModel');
  Supplier = require('../../models/commercial/supplierModel');
  priceBook = require('../../services/commercial/priceBookLookup');
  registry = require('../../utils/commercial/categoryRegistry');
  ({ saveManualLineToPriceBook } = require('../../services/commercial/savePriceBookItem'));
  ({ applyManualAndPickedLines } = require('../../services/commercial/boqManualLines'));
  await MaterialItem.init();
});
after(async () => { if (RUN) await stop(); });

const item = (o) => MaterialItem.create({ unit: 'pcs', unitPrice: 1000, sourceWorkbook: 'test', sourceSheet: 'test', spec: '', key: `${o.brand} | ${o.model} | `, ...o });
const csv = (text, name = 'list.csv') => { const f = new FormData(); f.append('file', new Blob([text]), name); return f; };
const as = role => ({ user: users[role], roles: [role] });
const supplier = (code, legalName, status = 'Approved') => Supplier.create({ code, legalName, status });
const poleLine = (o = {}) => ({ component: 'Steel pole', unit: 'pc', qty: 47, unitPrice: 4000, section: 'poles', brandModel: 'Delta Pole-8M', supplierNameTyped: 'Nile Steel', ...o });

maybeTest('T-18: the two heaters loaded before this change stay usable and are listed under Solar Water Heater', async () => {
  await item({ category: 'Solar Water Heater', brand: 'Sun', model: 'WH150' });
  await item({ category: 'Solar Water Heater', brand: 'Sun', model: 'WH300' });
  await item({ category: 'Old Water Parts', brand: 'Odd', model: 'X1' });

  const cats = await call('GET', '/materials/categories', 'sales');
  assert.equal(cats.status, 200);
  assert.ok(cats.data.includes('Solar Water Heater') && cats.data.includes('Old Water Parts'));

  const list = await call('GET', '/materials?category=Solar%20Water%20Heater', 'technical');
  assert.equal(list.data.length, 2);
  for (const m of list.data) {
    assert.equal(m.status, 'Available');
    assert.deepEqual(m.missingSpecs, []);
    assert.ok(m.calcMissing.includes('Tank') && m.calcMissing.includes('Collector area'));
    assert.equal(m.waitingApproval, false);
  }
  // Still editable and re-savable without the new attributes, and priceable by the engines.
  const kept = await call('PATCH', `/materials/${list.data[0]._id}`, 'md', { status: 'Available', unitPrice: 1200 });
  assert.equal(kept.status, 200, kept.message);
  assert.equal((await priceBook.getItemsByCategory('Solar Water Heater')).length, 2);
});

maybeTest('PB-01: technical data of a solar light is saved, checked, and listed as missing until complete', async () => {
  const light = await item({ category: 'Solar Light', brand: 'Lum', model: 'L60', status: 'PLACEHOLDER' });
  const bad = await call('PATCH', `/materials/${light._id}`, 'technical', { attrs: { batteryChemistry: 'nickel', lumens: -1 } });
  assert.equal(bad.status, 400);
  assert.match(bad.message, /Battery chemistry must be one of: LiFePO4, Lead-acid/);

  const part = await call('PATCH', `/materials/${light._id}`, 'technical', { attrs: { lumens: 5600, batteryChemistry: 'lifepo4', ipRating: 'IP65' } });
  assert.equal(part.status, 200, part.message);
  assert.equal(part.data.attrs.batteryChemistry, 'LiFePO4');
  assert.equal(part.data.status, 'PLACEHOLDER');
  assert.ok(part.data.calcMissing.includes('Panel'));

  const full = await call('PATCH', `/materials/${light._id}`, 'technical', { attrs: { inputW: 35, panelWp: 100, batteryWh: 300, heightMinM: 6, heightMaxM: 8, spacingMinM: 20, spacingMaxM: 25, maxAirTempC: 55, warrantyYears: 3 } });
  assert.deepEqual(full.data.calcMissing, []);
  assert.equal(full.data.status, 'Available');
});

maybeTest("PB-06: today's price list loads unchanged, the new columns are optional, and the template carries them", async () => {
  const s = await supplier('SUP-0100', 'Upload Co');
  const old = 'Category,Brand,Model,Spec,Unit,Unit price,Currency,Availability,Lead time (days),Minimum quantity,Rated value,Rated unit,Validity date\nSolar Light,Lum,Old-1,,pcs,5000,EGP,In stock,0,1,,,2027-01-01\n';
  const preview = await call('POST', `/suppliers/${s._id}/price-lists/preview`, 'md', csv(old));
  assert.equal(preview.status, 201, preview.message);
  assert.deepEqual([preview.data.rows[0].status, preview.data.rows[0].errors, preview.data.rows[0].techData], ['New', [], null]);

  const extended = 'Category,Brand,Model,Unit,Unit price,tankLitres,collectorM2,emptyWeightKg,safetyIncluded,warrantyYears,partType\nSolar Water Heater,Sun,New-200,pcs,9000,200,2.4,120,relief valve; mixing_valve,5,\nHot Water Part,Val,V1,pcs,100,,,,,,valve\n';
  const p2 = await call('POST', `/suppliers/${s._id}/price-lists/preview`, 'md', csv(extended));
  const done = await call('POST', `/suppliers/price-lists/${p2.data._id}/confirm`, 'md', { createNew: p2.data.rows.map(r => r.rowNo) });
  assert.equal(done.status, 200, done.message);
  const heater = await MaterialItem.findOne({ model: 'New-200' }).lean();
  assert.deepEqual(heater.attrs.safetyIncluded, ['relief_valve', 'mixing_valve']);
  assert.equal(heater.attrs.tankLitres, 200);
  assert.equal(heater.status, 'Available');
  assert.equal((await MaterialItem.findOne({ model: 'V1' }).lean()).status, 'PLACEHOLDER');

  const XLSX = require('xlsx');
  const path = require('path');
  const wb = XLSX.readFile(path.join(__dirname, '../../../../frontend/public/templates/supplier-price-list-template.xlsx'));
  const headers = XLSX.utils.sheet_to_json(wb.Sheets['Price list'], { header: 1 })[0];
  assert.deepEqual(headers.slice(0, 13), old.split('\n')[0].split(','));
  const { ENGINE_SPECS } = require('../../utils/commercial/engineSpecs');
  for (const category of ['Solar Light', 'Pole and Bracket', 'Solar Water Heater', 'Solar Collector', 'Hot Water Part']) {
    for (const f of ENGINE_SPECS[category]) assert.ok(headers.includes(f.key), `template column ${f.key}`);
  }
});

maybeTest('T-07: a saved manual line waits for approval, is not usable elsewhere, and saving again offers "Update price"', async () => {
  await registry.load({ force: true });
  const steel = await supplier('SUP-0101', 'Nile Steel');
  const saved = await saveManualLineToPriceBook({ line: poleLine(), vatPct: 0.14, ...as('technical') });
  assert.equal(saved.status, 'created');
  assert.deepEqual([saved.item.category, saved.item.brand, saved.item.model, saved.item.unit, saved.item.unitPrice], ['Pole and Bracket', 'Delta', 'Pole-8M', 'pcs', 4000]);
  assert.equal(saved.item.status, 'PLACEHOLDER');
  assert.equal(saved.item.waitingApproval, true);
  assert.equal(saved.item.supplierPrices[0].supplierCode, steel.code);

  // Another project: neither by hand nor through the engine catalog.
  await assert.rejects(priceBook.getItemByKey(saved.item.key), /waiting for approval/);
  await assert.rejects(applyManualAndPickedLines([], { manualLines: [{ _id: '1', component: 'Pole', unit: 'pcs', qty: 2, materialItemKey: saved.item.key }] }), /waiting for approval/);
  assert.equal((await priceBook.getItemsByCategory('Pole and Bracket')).length, 0);

  // Completing data or editing the status does not release it - only the approval does.
  const data = await call('PATCH', `/materials/${saved.item._id}`, 'technical', { attrs: { heightM: 8 } });
  assert.equal(data.data.status, 'PLACEHOLDER');
  assert.equal((await call('PATCH', `/materials/${saved.item._id}`, 'technical', { status: 'Available' })).status, 400);
  assert.equal((await call('PATCH', `/materials/${saved.item._id}/approved-for-pricing`, 'technical', { approved: true })).status, 403);

  const again = await saveManualLineToPriceBook({ line: poleLine({ brandModel: 'delta POLE 8M', unitPrice: 4200 }), vatPct: 0.14, ...as('technical') });
  assert.equal(again.status, 'exists');
  assert.equal(again.item.unitPrice, 4000);
  const updated = await saveManualLineToPriceBook({ line: poleLine({ unitPrice: 4200 }), vatPct: 0.14, updateExisting: true, ...as('technical') });
  assert.equal(updated.status, 'updated');
  assert.equal(updated.item.supplierPrices.length, 1);
  assert.equal(updated.item.supplierPrices[0].unitPrice, 4200);
  assert.equal(await MaterialItem.countDocuments({ brand: 'Delta' }), 1);

  const approved = await call('PATCH', `/materials/${saved.item._id}/approved-for-pricing`, 'md', { approved: true });
  assert.equal(approved.status, 200, approved.message);
  assert.equal(approved.data.waitingApproval, false);
  assert.equal((await priceBook.getItemByKey(saved.item.key)).unitPrice, 4200);
});

maybeTest('B-09: price is stored ex-VAT; PV modules keep their own gate; roles without cost rights are refused', async () => {
  const solar = await saveManualLineToPriceBook({ line: { component: 'Light', unit: 'pc', qty: 1, typedUnitCost: 5700, vatBasis: 'incl', section: 'lights', brandModel: 'Lum AIO-60', ownWork: true }, vatPct: 0.14, ...as('md') });
  assert.equal(solar.item.unitPrice, 5000);
  assert.equal(solar.item.category, 'Solar Light');

  const pv = await saveManualLineToPriceBook({ line: { component: 'Panel', unit: 'pcs', qty: 1, unitPrice: 4000, costGroup: 'PV Modules', brandModel: 'Sol 550W' }, ...as('md') });
  const refused = await call('PATCH', `/materials/${pv.item._id}/approved-for-pricing`, 'md', { approved: true });
  assert.equal(refused.status, 400);
  assert.match(refused.message, /not allowed for PV modules/);

  // A line of no technical category is released by the approval alone.
  const civil = await saveManualLineToPriceBook({ line: { component: 'Anchor bolts', unit: 'set', qty: 1, unitPrice: 300, brandModel: 'Fix M18' }, ...as('md') });
  const ok = await call('PATCH', `/materials/${civil.item._id}/approved-for-pricing`, 'md', { approved: true });
  assert.deepEqual([ok.data.status, ok.data.waitingApproval], ['Available', false]);

  await assert.rejects(saveManualLineToPriceBook({ line: poleLine(), ...as('sales') }), e => e.statusCode === 403);
  await assert.rejects(saveManualLineToPriceBook({ line: poleLine({ brandModel: '' }), ...as('md') }), /brand and model/);
  await assert.rejects(saveManualLineToPriceBook({ line: poleLine({ brandModel: 'No Price', unitPrice: null }), ...as('md') }), /unit cost/);
});
