const { test } = require('node:test');
const assert = require('node:assert/strict');
const { effectivePrice } = require('../../services/commercial/supplierPricing');
const priceBook = require('../../services/commercial/priceBookLookup');

// Regression suite for a real production bug: "Calculate & Create Revision" failed with
// `boqLines.0.unitPrice: Cast to Number failed for value NaN` whenever a PV module's price came
// from a supplier-uploaded Price Book item (no reference price ever entered) rather than a
// reference-priced one. Root cause: priceBookLookup.js#withEffectivePrice only recomputed
// attrs.pricePerWatt when the item ALREADY had one - never true for a supplier-only item - so the
// correctly-resolved supplier price never reached pricePerWatt, which stayed `undefined` and
// produced NaN three layers downstream (onGridEngine.js/boqService.js multiply pmaxW *
// pricePerWatt directly, with no validation of their own - they are pure, ported-from-workbook
// formulas that trust their caller).
//
// Pure unit tests throughout (effectivePrice/compareOffers/withEffectivePrice take plain objects
// and a Map, no DB access) - this is the fastest, most direct way to pin down the exact resolution
// rule, matching this file's own convention (onGridEngine.test.js, priceBookA4A5.test.js).

const now = new Date('2026-12-03T00:00:00Z');

function supplier(id, status, code) {
  return [id, { status, code, legalName: `Supplier ${code}` }];
}

function offer(overrides = {}) {
  return {
    supplier: overrides.supplier || 'sup-1',
    supplierCode: overrides.supplierCode || 'SUP-0001',
    unitPrice: 100,
    currency: 'EGP',
    unit: 'pcs',
    checkedAt: now,
    validUntil: null,
    ...overrides,
  };
}

const PV_ITEM = { category: 'PV Modules', key: 'Jinko | JKM730N-66HL5-BDV', brand: 'Jinko', model: 'JKM730N-66HL5-BDV', unit: 'pcs', unitPrice: undefined, attrs: { pmaxW: 730 } };

test('one valid supplier price: the supplier price is used', () => {
  const suppliers = new Map([supplier('sup-1', 'Approved', 'SUP-0001')]);
  const item = { ...PV_ITEM, supplierPrices: [offer({ unitPrice: 6278 })] };
  const info = effectivePrice(item, suppliers, now);
  assert.equal(info.source, 'supplier');
  assert.equal(info.unitPrice, 6278);
  assert.equal(info.supplierCode, 'SUP-0001');
});

test('multiple valid supplier prices: the lowest one is selected', () => {
  const suppliers = new Map([supplier('sup-1', 'Approved', 'SUP-0001'), supplier('sup-2', 'Approved', 'SUP-0002')]);
  const item = { ...PV_ITEM, supplierPrices: [offer({ supplier: 'sup-1', supplierCode: 'SUP-0001', unitPrice: 7000 }), offer({ supplier: 'sup-2', supplierCode: 'SUP-0002', unitPrice: 6278 })] };
  const info = effectivePrice(item, suppliers, now);
  assert.equal(info.unitPrice, 6278);
  assert.equal(info.supplierCode, 'SUP-0002');
});

test('lowest supplier price unavailable (Suspended): the lowest remaining VALID price is selected', () => {
  const suppliers = new Map([supplier('sup-1', 'Suspended', 'SUP-0001'), supplier('sup-2', 'Approved', 'SUP-0002')]);
  const item = { ...PV_ITEM, supplierPrices: [offer({ supplier: 'sup-1', supplierCode: 'SUP-0001', unitPrice: 5000 }), offer({ supplier: 'sup-2', supplierCode: 'SUP-0002', unitPrice: 6278 })] };
  const info = effectivePrice(item, suppliers, now);
  assert.equal(info.unitPrice, 6278, 'the Suspended supplier (cheaper) must never win, even though it is numerically lowest');
  assert.equal(info.supplierCode, 'SUP-0002');
});

test('no valid supplier prices, a valid reference price exists: the reference price is used', () => {
  const suppliers = new Map([supplier('sup-1', 'Suspended', 'SUP-0001')]);
  const item = { ...PV_ITEM, unitPrice: 8000, supplierPrices: [offer({ unitPrice: 5000 })] };
  const info = effectivePrice(item, suppliers, now);
  assert.equal(info.source, 'reference');
  assert.equal(info.unitPrice, 8000);
});

test('no supplier price and no reference price: a clear validation error is raised, never a silent NaN', () => {
  const suppliers = new Map();
  const item = { ...PV_ITEM, unitPrice: undefined, supplierPrices: [] };
  const info = effectivePrice(item, suppliers, now);
  assert.equal(info.source, 'reference');
  assert.equal(info.unitPrice, null, 'an unusable reference price must become null (this codebase\'s own "needs manual entry" signal), never a raw undefined/NaN');

  // The actual user-facing error, built on top of effectivePrice via priceBookLookup.js.
  const moduleItem = priceBook.toPvModuleShape([priceBook.withEffectivePrice(item, suppliers, now)])[0];
  assert.throws(
    () => priceBook.assertUsablePvModulePrice(moduleItem),
    /Unable to calculate PV module pricing: No valid supplier price or reference price is available for Jinko JKM730N-66HL5-BDV/
  );
});

test('supplier price is NaN: rejected, never selected as the best offer', () => {
  const suppliers = new Map([supplier('sup-1', 'Approved', 'SUP-0001')]);
  const item = { ...PV_ITEM, unitPrice: 9000, supplierPrices: [offer({ unitPrice: NaN })] };
  const info = effectivePrice(item, suppliers, now);
  assert.equal(info.source, 'reference', 'the NaN supplier offer must be excluded, falling back to the reference price');
  assert.equal(info.unitPrice, 9000);
});

test('supplier price is Infinity: rejected, never selected as the best offer', () => {
  const suppliers = new Map([supplier('sup-1', 'Approved', 'SUP-0001')]);
  const item = { ...PV_ITEM, unitPrice: 9000, supplierPrices: [offer({ unitPrice: Infinity })] };
  const info = effectivePrice(item, suppliers, now);
  assert.equal(info.source, 'reference', 'an Infinity supplier offer must be excluded just like NaN - Infinity > 0 is true in JS, a real past gap');
  assert.equal(info.unitPrice, 9000);
});

test('supplier price is zero or negative: both rejected', () => {
  const suppliers = new Map([supplier('sup-1', 'Approved', 'SUP-0001'), supplier('sup-2', 'Approved', 'SUP-0002')]);
  const item = { ...PV_ITEM, unitPrice: 9000, supplierPrices: [offer({ supplier: 'sup-1', supplierCode: 'SUP-0001', unitPrice: 0 }), offer({ supplier: 'sup-2', supplierCode: 'SUP-0002', unitPrice: -50 })] };
  const info = effectivePrice(item, suppliers, now);
  assert.equal(info.source, 'reference', 'zero and negative supplier offers must both be excluded');
  assert.equal(info.unitPrice, 9000);
});

test('reference price is NaN: rejected, never carried forward as a usable price', () => {
  const suppliers = new Map();
  const item = { ...PV_ITEM, unitPrice: NaN, supplierPrices: [] };
  const info = effectivePrice(item, suppliers, now);
  assert.equal(info.unitPrice, null);
});

test('reproduction case: supplier-uploaded Jinko JKM730N-66HL5-BDV / El Marwa / SUP-0008 resolves 6,278 EGP end to end (withEffectivePrice -> toPvModuleShape -> onGridEngine pricing)', () => {
  const suppliers = new Map([supplier('el-marwa', 'Approved', 'SUP-0008')]);
  // A pure supplier-upload item: no reference unitPrice and no attrs.pricePerWatt were ever set -
  // exactly ONG-000002/ONG-000006's real-world shape.
  const item = { ...PV_ITEM, unitPrice: undefined, attrs: { pmaxW: 730 }, supplierPrices: [offer({ supplier: 'el-marwa', supplierCode: 'SUP-0008', unitPrice: 6278 })] };
  const withPrice = priceBook.withEffectivePrice(item, suppliers, now);
  assert.equal(withPrice.unitPrice, 6278);
  assert.equal(withPrice.attrs.pricePerWatt, 6278 / 730, 'pricePerWatt must be derived from the resolved supplier price even though the item never had one before');

  const moduleShape = priceBook.toPvModuleShape([withPrice])[0];
  assert.doesNotThrow(() => priceBook.assertUsablePvModulePrice(moduleShape));

  const onGrid = require('../../services/commercial/onGridEngine');
  const sized = onGrid.sizePvModules({ kWp: 80, module: moduleShape });
  assert.ok(Number.isFinite(sized.unitPrice), 'the BOQ line unitPrice must be a real finite number, never NaN');
  assert.ok(sized.unitPrice > 0);
  assert.equal(Math.round(sized.unitPrice), 6278, 'one module\'s BOQ unitPrice must equal the resolved per-module supplier price');
});

test('different supplier prices for different products are never mixed', () => {
  const suppliers = new Map([supplier('sup-1', 'Approved', 'SUP-0001')]);
  const moduleA = { ...PV_ITEM, key: 'Jinko | A', model: 'A', supplierPrices: [offer({ unitPrice: 5000 })] };
  const moduleB = { ...PV_ITEM, key: 'Jinko | B', model: 'B', supplierPrices: [offer({ unitPrice: 9000 })] };
  const infoA = effectivePrice(moduleA, suppliers, now);
  const infoB = effectivePrice(moduleB, suppliers, now);
  assert.equal(infoA.unitPrice, 5000);
  assert.equal(infoB.unitPrice, 9000, 'module B must never pick up module A\'s price just because the same supplier quoted both');
});

test('existing reference-price modules continue working normally (no supplier prices at all)', () => {
  const suppliers = new Map();
  const item = { ...PV_ITEM, unitPrice: 8500, attrs: { pmaxW: 670, pricePerWatt: 8500 / 670 }, supplierPrices: [] };
  const withPrice = priceBook.withEffectivePrice(item, suppliers, now);
  assert.equal(withPrice.priceInfo.source, 'reference');
  assert.equal(withPrice.unitPrice, 8500);
  assert.equal(withPrice.attrs.pricePerWatt, 8500 / 670);
});
