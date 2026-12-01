const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// Price Book (A4) and Suppliers (A5), 30 Nov 2026 requirements + developer note "Price Book, BOQ
// pricing and supplier fixes" - their acceptance tests: one item / two supplier prices, brand +
// model + rating matching, merge, lowest valid price across equivalent items (expired skipped,
// RECHECK fallback), Refresh prices (AUTO re-priced, quantities kept, OVERRIDE flagged, missing item
// named), technical data (breaker leaves NEEDS TECHNICAL DATA, bulk upload), Approved for pricing
// (MC4 used, PV refused), rollback (locked, progress, no double run), supplier delete, missing item
// on Recalculate, audit. LOCAL replica-set MongoDB only (TEST_DB_URI) - self-skips otherwise.

const DB_URI = process.env.TEST_DB_URI || '';
const LOCAL = /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(DB_URI);
const maybeTest = LOCAL ? test : test.skip;

let User, MaterialItem, Supplier, Upload, CommercialProject, CommercialRevision, AuditLog;
let uploads, admin, revisionService, supplierService, equivalent, priceBook;
let md, tech, sales;
const REGION = 'Cairo - 10th of Ramadan';
const INPUT = { kWp: 30, pvModuleModel: 'JKM475M-7RL3', structureType: 'Hangar Roof', acLengthM: 20, annualConsumptionKwh: 60000 };

before(async () => {
  if (!LOCAL) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  MaterialItem = require('../../models/commercial/materialItemModel');
  Supplier = require('../../models/commercial/supplierModel');
  Upload = require('../../models/commercial/priceListUploadModel');
  CommercialProject = require('../../models/commercial/commercialProjectModel');
  CommercialRevision = require('../../models/commercial/commercialRevisionModel');
  AuditLog = require('../../models/system/auditLogModel');
  require('../../models/inventory/productModel');
  require('../../models/categoryModel');
  uploads = require('../../services/commercial/priceListUploadService');
  admin = require('../../services/commercial/priceBookAdminService');
  revisionService = require('../../services/commercial/revisionService');
  supplierService = require('../../services/commercial/supplierService');
  equivalent = require('../../services/commercial/equivalentPricing');
  priceBook = require('../../services/commercial/priceBookLookup');
  await Promise.all([User.init(), MaterialItem.init(), Supplier.init(), Upload.init(), AuditLog.init()]);
});

after(async () => {
  if (!LOCAL) return;
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  if (!LOCAL) return;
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
  const m = r => [{ system: 'COMMERCIAL', role: r, isActive: true }];
  md = await User.create({ name: 'Ahmed MD', email: `md.${Date.now()}@reservia.test`, password: 'x', role: 'operator', type: 'online', systemMemberships: m('md') });
  tech = await User.create({ name: 'Tarek Tech', email: `tech.${Date.now()}@reservia.test`, password: 'x', role: 'operator', type: 'online', systemMemberships: m('technical') });
  sales = await User.create({ name: 'Omar Sales', email: `sales.${Date.now()}@reservia.test`, password: 'x', role: 'operator', type: 'online', systemMemberships: m('sales') });
});

let seq = 0;
const supplier = (status = 'Approved') => Supplier.create({ code: `SUP-${String(++seq).padStart(4, '0')}`, legalName: `Supplier ${seq}`, status });
const offer = (s, unitPrice, extra = {}) => ({ supplier: s._id, supplierCode: s.code, unitPrice, currency: 'EGP', checkedAt: new Date(), validUntil: new Date(Date.now() + 30 * 864e5), ...extra });
const item = (o = {}) => {
  const brand = o.brand || 'Brand';
  const model = o.model || `M-${++seq}`;
  return MaterialItem.create({ category: 'AC Breaker', unit: 'pcs', unitPrice: 5000, sourceWorkbook: 'test', sourceSheet: 'test', status: 'Available', ...o, brand, model, spec: o.spec || '', key: `${brand} | ${model} | ${o.spec || ''}` });
};
const ctx = (u, role) => ({ user: u, role, roles: [role] });

async function onGridDeal() {
  const customer = await User.create({ name: `Customer ${++seq}`, phone: `0100000${String(seq).padStart(4, '0')}`, role: 'user', type: 'offline', isOffline: true });
  const project = await CommercialProject.create({ projectCode: `ONG-${String(++seq).padStart(6, '0')}`, name: 'A4 deal', customer: customer._id, country: 'Egypt', region: REGION, category: 'On-Grid C&I' });
  const revision = await revisionService.createRevision(project._id, INPUT, { userId: md._id });
  return { project, revision };
}

async function uploadRows(s, rows, mapping, extraHeaders = []) {
  const headers = [...new Set([...Object.values(mapping), ...extraHeaders])];
  const preview = await uploads.buildPreview({ supplier: s, headers, rows, mapping, validityDate: new Date(Date.now() + 30 * 864e5) });
  const doc = await Upload.create({ supplier: s._id, supplierCode: s.code, fileName: `prices-${++seq}.csv`, mapping, headers, rows: preview.rows, summary: preview.summary, status: 'previewed', uploadedBy: md._id });
  const confirmed = await uploads.confirmUpload(doc._id, { createNew: preview.rows.filter(r => r.status === 'New').map(r => r.rowNo) }, ctx(md, 'md'));
  return { preview, upload: confirmed };
}
const MAP = { category: 'Category', brand: 'Brand', model: 'Model', spec: 'Spec', unit: 'Unit', unitPrice: 'Price', ratedValue: 'Rating' };

// ------------------------------------------------------------------ items and matching

maybeTest('A4: two suppliers quoting the same product give ONE item with two supplier prices; a different spec text still matches on brand + model + rating; likely duplicates are shown', async () => {
  const a = await supplier();
  const b = await supplier();
  const row = (spec, price) => ({ Category: 'AC Breaker', Brand: 'Al Hoda', Model: 'MCCB-200', Spec: spec, Unit: 'pcs', Price: price, Rating: 200 });
  const first = await uploadRows(a, [row('4P', 2400)], MAP);
  assert.equal(first.preview.rows[0].status, 'New');
  const created = await MaterialItem.findOne({ brand: 'Al Hoda', model: 'MCCB-200' }).lean();
  // the second supplier writes the spec differently ("4 pole") - matched on brand + model + rating, not a new item
  await MaterialItem.updateOne({ _id: created._id }, { $set: { 'attrs.ratingA': 200 } });
  const second = await uploadRows(b, [row('4 pole', 2333)], MAP);
  assert.equal(second.preview.rows[0].status, 'Update', JSON.stringify(second.preview.rows[0]));
  assert.equal(second.preview.rows[0].matchedBy, 'brand+model+rating');
  assert.ok(second.preview.rows[0].warnings.some(w => /Matched to the existing item/.test(w)));
  const items = await MaterialItem.find({ brand: 'Al Hoda', model: 'MCCB-200', archived: false }).lean();
  assert.equal(items.length, 1, 'one item per product');
  assert.equal(items[0].supplierPrices.length, 2, 'a price from each supplier');

  // a new row of the same brand and rating but another model is flagged as a possible duplicate
  const preview = await uploads.buildPreview({ supplier: a, headers: Object.values(MAP), rows: [{ Category: 'AC Breaker', Brand: 'Al Hoda', Model: 'MCCB200-NEW', Spec: '', Unit: 'pcs', Price: 2500, Rating: 200 }], mapping: MAP });
  assert.equal(preview.rows[0].status, 'New');
  assert.ok(preview.rows[0].warnings.some(w => /Possible duplicate/.test(w)), preview.rows[0].warnings.join(' | '));
});

maybeTest('A4: merge three items into one - supplier prices, BOQ references and lookups move to the kept item; historical (Won) revisions are not rewritten; MD only; logged', async () => {
  const s1 = await supplier();
  const s2 = await supplier();
  const keep = await item({ brand: 'Jinko', model: 'JKM730N-66HL5-BDV', category: 'PV Modules', attrs: { pmaxW: 730 } });
  const x = await item({ brand: 'Jinko Solar', model: 'III 730W', category: 'PV Modules', attrs: { pmaxW: 730 }, supplierPrices: [offer(s1, 8000)] });
  const y = await item({ brand: 'Jinko Solar', model: '730 W', category: 'PV Modules', attrs: { pmaxW: 730, voc: 50 }, supplierPrices: [offer(s2, 7900)] });
  const { project, revision } = await onGridDeal();
  await CommercialRevision.updateOne({ _id: revision._id }, { $set: { 'boqLines.0.materialItemKey': x.key } });
  const won = await CommercialProject.create({ projectCode: 'ONG-999999', name: 'Won deal', customer: project.customer, country: 'Egypt', region: REGION, category: 'On-Grid C&I', outcome: 'Won' });
  const wonRev = await CommercialRevision.create({ project: won._id, revisionNumber: 1, isCurrent: true, boqLines: [{ lineNo: 1, component: 'PV Modules', unit: 'pcs', materialItemKey: y.key }] });

  await assert.rejects(() => admin.mergeItems({ keepId: keep._id, mergeIds: [x._id, y._id] }, { user: tech, roles: ['technical'] }), /Only the MD/);
  const res = await admin.mergeItems({ keepId: keep._id, mergeIds: [x._id, y._id] }, { user: md, roles: ['md'] });
  assert.deepEqual(res.merged.sort(), [x.key, y.key].sort());
  const kept = await MaterialItem.findById(keep._id).lean();
  assert.equal(kept.supplierPrices.length, 2, 'both supplier prices moved');
  assert.equal(kept.attrs.voc, 50, 'missing technical data carried over');
  const gone = await MaterialItem.find({ _id: { $in: [x._id, y._id] } }).lean();
  assert.ok(gone.every(g => g.archived && g.mergedInto === keep.key));
  assert.equal((await CommercialRevision.findById(revision._id).lean()).boqLines[0].materialItemKey, keep.key, 'open revision points at the kept item');
  assert.equal((await CommercialRevision.findById(wonRev._id).lean()).boqLines[0].materialItemKey, y.key, 'a Won revision is never rewritten');
  assert.equal((await priceBook.getItemByKey(y.key)).key, keep.key, 'the old key still resolves (follows the merge)');
  assert.ok(await AuditLog.exists({ action: 'material.merge' }));
});

// ------------------------------------------------------------------ lowest valid price

maybeTest('A4 (D-5): an AUTO 200 A breaker line takes the lowest VALID supplier price among every 200 A breaker (3,100 vs 2,333) and shows the supplier; an expired cheaper quote is skipped; none valid = reference + RECHECK PRICE', async () => {
  const local = await supplier();
  const hoda = await supplier();
  const required = await item({ brand: 'Local', model: 'MCCB 200A', attrs: { ratingA: 200 }, supplierPrices: [offer(local, 3100)] });
  const hodaItem = await item({ brand: 'Al Hoda', model: '200A 4P', attrs: { ratingA: 200, poles: 4 }, supplierPrices: [offer(hoda, 2333)] });
  await item({ brand: 'Other', model: '250A', attrs: { ratingA: 250 }, supplierPrices: [offer(hoda, 1000)] }); // another rating - never used
  const line = { lineNo: 9, component: 'AC Circuit Breaker', unit: 'pcs', qty: 2, unitPrice: 3100, total: 6200, source: 'auto', materialItemKey: required.key };
  let [priced] = await equivalent.priceAcrossEquivalents([line]);
  assert.equal(priced.unitPrice, 2333);
  assert.equal(priced.total, 4666, 'quantity kept');
  assert.equal(priced.materialItemKey, hodaItem.key);
  assert.equal(priced.supplierCode, hoda.code);
  assert.ok(priced.priceValidUntil, 'valid-to date shown');

  // the cheapest quote expired -> the next valid one
  await MaterialItem.updateOne({ _id: hodaItem._id }, { $set: { 'supplierPrices.0.validUntil': new Date(Date.now() - 864e5) } });
  [priced] = await equivalent.priceAcrossEquivalents([line]);
  assert.equal(priced.unitPrice, 3100);
  assert.equal(priced.supplierCode, local.code);

  // no valid quote at all -> the reference price, marked RECHECK PRICE
  await MaterialItem.updateOne({ _id: required._id }, { $set: { 'supplierPrices.0.validUntil': new Date(Date.now() - 864e5) } });
  [priced] = await equivalent.priceAcrossEquivalents([line]);
  assert.equal(priced.unitPrice, 5000, "the engine item's reference price");
  assert.equal(priced.priceSource, 'reference');
  assert.ok(priced.priceFlags.includes('RECHECK PRICE'));

  // an OVERRIDE line keeps its price, flagged when a cheaper valid quote exists
  await MaterialItem.updateOne({ _id: hodaItem._id }, { $set: { 'supplierPrices.0.validUntil': new Date(Date.now() + 864e5) } });
  const [override] = await equivalent.priceAcrossEquivalents([{ ...line, source: 'override', unitPrice: 2900, total: 5800 }]);
  assert.equal(override.unitPrice, 2900);
  assert.equal(override.cheaperQuote.unitPrice, 2333);
  assert.equal(override.cheaperQuote.supplierCode, hoda.code);
});

maybeTest('A4: Refresh prices - AUTO lines re-priced, quantities kept, OVERRIDE flagged, a line whose item is gone named (not zeroed); Technical/MD only; never on a revision issued to the client', async () => {
  const { revision } = await onGridDeal();
  const rev = await CommercialRevision.findById(revision._id).lean();
  const breaker = rev.boqLines.find(l => l.component === 'AC Circuit Breaker');
  assert.ok(breaker && breaker.materialItemKey, 'the engine priced the breaker from the Price Book');
  const engineItem = await MaterialItem.findOne({ key: breaker.materialItemKey }).lean();
  const hoda = await supplier();
  await item({ brand: 'Al Hoda', model: 'cheaper', attrs: { ...engineItem.attrs }, supplierPrices: [offer(hoda, Math.max(1, Math.round(breaker.unitPrice * 0.5)))] });
  // an override line, and a line whose item disappears
  const dc = rev.boqLines.find(l => l.materialItemKey && l.component !== 'AC Circuit Breaker');
  await CommercialRevision.updateOne({ _id: revision._id }, { $set: { [`boqLines.${rev.boqLines.indexOf(dc)}.source`]: 'override' } });
  const lugLike = rev.boqLines.find(l => l.materialItemKey && ![breaker.component, dc.component].includes(l.component));
  if (lugLike) await MaterialItem.updateOne({ key: lugLike.materialItemKey }, { $set: { archived: true } });

  await assert.rejects(() => revisionService.refreshPrices(revision._id, { roles: ['sales'], userId: sales._id }), /Technical Engineer or the MD/);
  const refreshed = await revisionService.refreshPrices(revision._id, { roles: ['technical'], userId: tech._id, userName: tech.name });
  const after = refreshed.toObject();
  const b2 = after.boqLines.find(l => l.component === 'AC Circuit Breaker');
  assert.equal(b2.qty, breaker.qty, 'quantity kept');
  assert.equal(b2.unitPrice, Math.max(1, Math.round(breaker.unitPrice * 0.5)));
  assert.equal(b2.supplierCode, hoda.code);
  if (lugLike) {
    const gone = after.boqLines.find(l => l.component === lugLike.component);
    assert.equal(gone.missingItem, true);
    assert.equal(gone.unitPrice, lugLike.unitPrice, 'missing item: price kept, never zeroed');
    assert.ok(refreshed.$locals.recalcSummary.missingItems.some(m => m.component === lugLike.component));
  }
  assert.ok(after.pricing.netExclVat > 0);

  // a revision already issued to the client never changes
  const CommercialProposal = require('../../models/commercial/commercialProposalModel');
  await CommercialProposal.create({ revision: revision._id, project: revision.project, version: 1, proposalNumber: 'P-1', validUntil: new Date(Date.now() + 864e5), boqLinesSnapshot: [], pricingSnapshot: {}, issuedBy: md._id });
  await assert.rejects(() => revisionService.refreshPrices(revision._id, { roles: ['md'], userId: md._id }), /already issued to the client/);
});

maybeTest('A5: Recalculate with an engineering selection whose Price Book item no longer exists names the BOQ line and the item, and changes nothing', async () => {
  const inv = await item({ category: 'Hybrid Inverter', brand: 'Deye', model: 'SUN-12K', attrs: { ratedKw: 12 }, unitPrice: 85000 });
  const bat = await item({ category: 'Lithium Batteries', brand: 'Pylontech', model: 'US5000', attrs: { voltageV: 48, capacityAh: 100 }, unitPrice: 42000 });
  const customer = await User.create({ name: `Customer ${++seq}`, phone: `0100000${String(seq).padStart(4, '0')}`, role: 'user', type: 'offline', isOffline: true });
  const project = await CommercialProject.create({ projectCode: 'HYB-000001', name: 'Hybrid', customer: customer._id, country: 'Egypt', region: REGION, category: 'Hybrid' });
  const revision = await revisionService.createRevision(project._id, { hybridInverterKey: inv.key, hybridInverterQty: 1, batteryKey: bat.key, batteryQty: 2 }, { userId: md._id });
  const net = revision.pricing.netExclVat;
  await MaterialItem.deleteOne({ _id: inv._id }); // rolled back
  await assert.rejects(() => revisionService.recomputeCurrentRevision(revision._id, null, { userId: md._id, roles: ['md'] }), err => {
    assert.match(err.message, /"Hybrid Inverter" uses "Deye \| SUN-12K \|"/);
    assert.match(err.message, /nothing was changed/);
    return true;
  });
  assert.equal((await CommercialRevision.findById(revision._id).lean()).pricing.netExclVat, net);
});

// ------------------------------------------------------------------ technical data and approval

maybeTest('A4: editing a breaker\'s rated current and poles takes it off NEEDS TECHNICAL DATA (bulk technical-data upload); Approved for pricing: MC4 upload used in BOQs, PV module upload refused', async () => {
  const s = await supplier();
  // an uploaded breaker without data is a PLACEHOLDER
  const brk = await item({ brand: 'ABB', model: 'XT2', status: 'PLACEHOLDER', attrs: {} });
  const preview = await admin.importTechnicalData({ rows: [{ Key: brk.key, 'Rated current (A)': '200', Poles: 3 }] }, { user: tech, roles: ['technical'], apply: false });
  assert.equal(preview.rows[0].status, 'Update');
  assert.equal(preview.rows[0].becomesAvailable, true);
  assert.equal((await MaterialItem.findById(brk._id).lean()).status, 'PLACEHOLDER', 'a preview writes nothing');
  await admin.importTechnicalData({ rows: [{ Key: brk.key, 'Rated current (A)': '200', Poles: 3 }] }, { user: tech, roles: ['technical'], apply: true });
  const done = await MaterialItem.findById(brk._id).lean();
  assert.equal(done.status, 'Available');
  assert.equal(done.attrs.ratingA, 200);
  assert.equal(done.attrs.poles, 3);
  assert.ok(await AuditLog.exists({ action: 'material.technicalData.import' }));

  // MC4: an upload's items stay PLACEHOLDER (no technical data) until the MD approves them for pricing
  const { upload } = await uploadRows(s, [{ Category: 'MC4 Connectors', Brand: 'Staubli', Model: 'MC4-EVO2', Spec: '', Unit: 'pcs', Price: 35 }], MAP);
  const mc4 = await MaterialItem.findOne({ model: 'MC4-EVO2' }).lean();
  assert.equal(mc4.status, 'PLACEHOLDER');
  const line = { lineNo: 8, component: 'MC4 Connectors', unit: 'pcs', qty: 40, unitPrice: 40, total: 1600, source: 'auto' };
  assert.equal((await equivalent.priceAcrossEquivalents([line]))[0].unitPrice, 40, 'not approved: the configured rate stays');
  await assert.rejects(() => admin.approveUploadForPricing(upload._id, { user: tech, roles: ['technical'] }), /Only the MD/);
  await admin.approveUploadForPricing(upload._id, { user: md, roles: ['md'] });
  const [used] = await equivalent.priceAcrossEquivalents([line]);
  assert.equal(used.unitPrice, 35, 'approved MC4 price used in the BOQ');
  assert.equal(used.supplierCode, s.code);

  // the same on a PV module upload: refused
  const pv = await uploadRows(s, [{ Category: 'PV Modules', Brand: 'Jinko', Model: 'NEW-600', Spec: '', Unit: 'pcs', Price: 5000, Rating: 600 }], MAP);
  await assert.rejects(() => admin.approveUploadForPricing(pv.upload._id, { user: md, roles: ['md'] }), /not allowed for PV modules, inverters, batteries or AC cable/);
});

// ------------------------------------------------------------------ uploads and suppliers

maybeTest('A5: roll back an upload - locked while it runs (no second run), progress recorded, earlier prices restored, logged', async () => {
  const s = await supplier();
  const rows = Array.from({ length: 120 }, (_, i) => ({ Category: 'AC Breaker', Brand: 'Bulk', Model: `B-${i}`, Spec: '', Unit: 'pcs', Price: 100 + i, Rating: 16 }));
  await uploadRows(s, rows, MAP);
  const second = await uploadRows(s, rows.map(r => ({ ...r, Price: r.Price + 50 })), MAP);
  const status = await uploads.uploadStatus(second.upload._id);
  assert.equal(status.prices, 120, 'the confirmation dialog shows how many prices');
  const started = await uploads.rollbackUpload(second.upload._id, ctx(md, 'md'), { wait: false });
  assert.equal(started.status, 'rollingBack');
  await assert.rejects(() => uploads.rollbackUpload(second.upload._id, ctx(md, 'md'), { wait: false }), /already being rolled back/);
  let st;
  for (let i = 0; i < 100; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    st = await uploads.uploadStatus(second.upload._id);
    if (st.status === 'rolledBack') break;
    // eslint-disable-next-line no-await-in-loop
    await new Promise(r => setTimeout(r, 50));
  }
  assert.equal(st.status, 'rolledBack');
  assert.equal(st.rollback.done, 120);
  const b0 = await MaterialItem.findOne({ model: 'B-0' }).lean();
  assert.equal(b0.supplierPrices.length, 1);
  assert.equal(b0.supplierPrices[0].unitPrice, 100, 'the earlier price is back');
  assert.ok(await AuditLog.exists({ action: 'upload.rollback' }));
});

maybeTest('A5: the MD deletes a Removed supplier with no confirmed uploads (confirmed with its code, logged); an Approved one or one with a confirmed upload is refused; the cleanup report is a dry run', async () => {
  const approved = await supplier('Approved');
  await assert.rejects(() => supplierService.deleteSupplier(approved._id, { confirmCode: approved.code }, { user: md, roles: ['md'] }), /Only a Removed supplier/);
  const removed = await supplier('Removed');
  const { upload } = await uploadRows(removed, [{ Category: 'AC Breaker', Brand: 'Gone', Model: 'G1', Spec: '', Unit: 'pcs', Price: 10, Rating: 10 }], MAP);
  await assert.rejects(() => supplierService.deleteSupplier(removed._id, { confirmCode: removed.code }, { user: md, roles: ['md'] }), /confirmed price upload/);
  await uploads.rollbackUpload(upload._id, ctx(md, 'md'));
  await assert.rejects(() => supplierService.deleteSupplier(removed._id, { confirmCode: removed.code }, { user: tech, roles: ['technical'] }), /Only the MD/);
  await assert.rejects(() => supplierService.deleteSupplier(removed._id, { confirmCode: 'WRONG' }, { user: md, roles: ['md'] }), /Type the supplier code/);

  const plan = await supplierService.cleanupPlan({ codes: [removed.code, approved.code] }, { roles: ['md'] });
  assert.equal(plan.dryRun, true);
  assert.equal(plan.suppliers.find(r => r.code === removed.code).deletableNow, true);
  assert.equal(plan.suppliers.find(r => r.code === approved.code).deletableNow, false);
  assert.ok(await Supplier.exists({ _id: removed._id }), 'the report changes nothing');

  const res = await supplierService.deleteSupplier(removed._id, { confirmCode: removed.code }, { user: md, roles: ['md'] });
  assert.equal(res.uploadsDeleted, 1);
  assert.equal(await Supplier.exists({ _id: removed._id }), null);
  assert.equal(await Upload.countDocuments({ supplier: removed._id }), 0);
  assert.ok(await AuditLog.exists({ action: 'supplier.delete' }));
});
