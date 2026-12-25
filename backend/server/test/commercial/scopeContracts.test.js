'use strict';

// DE-CR-CAT-01 Rev 03 - the shared contracts every other part is built on: categories (C-01, C-02),
// the BOQ line rules (F-03 to F-07), the settings defaults (section 10) and the service rates (6.1).
const test = require('node:test');
const assert = require('node:assert/strict');
const registry = require('../../utils/commercial/categoryRegistry');
const rules = require('../../utils/commercial/boqLineRules');
const { SCOPE_DEFAULTS, scopeSettings, validateScopes, regionSun } = require('../../utils/commercial/scopeDefaults');
const serviceRates = require('../../services/commercial/serviceRates');

const line = over => ({ component: 'Light', qty: 2, unitPrice: 10, total: 20, ...over });

test('categories: Street Lighting reads as Solar Lighting, codes SLT and SWH, PV categories unchanged', () => {
  assert.equal(registry.canonical('Street Lighting'), 'Solar Lighting');
  assert.deepEqual(registry.namesFor('Solar Lighting'), ['Solar Lighting', 'Street Lighting']);
  assert.equal(registry.get('Street Lighting').codePrefix, 'SLT');
  assert.equal(registry.get('Solar Water Heating').codePrefix, 'SWH');
  assert.deepEqual(registry.list().filter(c => c.isPv).map(c => c.codePrefix), ['ONG', 'OFG', 'HYB', 'PMP', 'UTL']);
  assert.equal(registry.isKnown('Wind'), false);
  assert.equal(registry.isPv('Solar Lighting'), false);
});

test('categories: a settings row overrides a built-in without erasing the rest, and can add a category', () => {
  const merged = registry.merge([{ name: 'Solar Lighting', codePrefix: 'SLX', nameAr: null }, { name: 'EV Charging', codePrefix: 'EVC', sizeLabelEn: 'Approx. chargers', sizeUnit: 'chargers' }]);
  const lighting = merged.find(c => c.name === 'Solar Lighting');
  assert.equal(lighting.codePrefix, 'SLX');
  assert.equal(lighting.nameAr, 'إنارة شمسية');
  assert.equal(lighting.sizeUnit, 'lights');
  const ev = merged.find(c => c.name === 'EV Charging');
  assert.equal(ev.boqTemplate, 'generic');
  assert.equal(ev.active, true);
});

test('line rules: blank, zero, reasoned zero, quantity 0 and by-client lines', () => {
  assert.equal(rules.lineStatus(line()), 'priced');
  assert.equal(rules.lineStatus(line({ unitPrice: null, total: null })), 'price_needed');
  assert.equal(rules.lineStatus(line({ unitPrice: 0, total: 0 })), 'zero_needs_reason');
  assert.equal(rules.lineStatus(line({ unitPrice: 0, total: 0, zeroCostReason: '   ' })), 'zero_needs_reason');
  assert.equal(rules.lineStatus(line({ unitPrice: 0, total: 0, zeroCostReason: 'Shared with PV' })), 'zero_with_reason');
  assert.equal(rules.lineStatus(line({ qty: 0, unitPrice: null, total: null, priceFlags: ['RECHECK PRICE'] })), 'not_supplied');
  assert.equal(rules.lineStatus(line({ byClient: true, unitPrice: null, total: null })), 'by_client');
  assert.equal(rules.lineStatus(line({ qty: null })), 'price_needed');
  assert.equal(rules.lineStatus(line({ quoteValidUntil: '2026-01-01' }), new Date('2026-06-01')), 'outdated');
});

test('line rules: "Fully priced" names the blocking lines and is never true for an empty BOQ', () => {
  assert.equal(rules.isFullyPriced([]), false);
  assert.equal(rules.isFullyPriced([line({ qty: 0 })]), false);
  assert.equal(rules.isFullyPriced([line(), line({ component: 'Fan', qty: 0, unitPrice: null, total: null })]), true);
  const bad = rules.unpricedLines([line(), line({ component: 'Pole', unitPrice: 0, total: 0 })]);
  assert.equal(bad.length, 1);
  assert.match(bad[0].message, /"Pole"/);
});

test('line rules: the customer copy drops quantity 0, hidden and by-client lines, and never prints internal text', () => {
  const lines = [line(), line({ component: 'Earthing', qty: 0 }), line({ component: 'Hidden', showToCustomer: false }), line({ component: 'Bases', byClient: true })];
  assert.deepEqual(rules.customerLines(lines).map(l => l.component), ['Light']);
  assert.equal(rules.customerText(line({ source: 'manual', description: 'Quote from Ali 3 Dec' })), 'Light');
  assert.equal(rules.customerText(line({ source: 'manual', customerDescription: 'Steel pole, 8 m', internalNote: 'Ali' })), 'Steel pole, 8 m');
  assert.equal(rules.customerText(line({ source: 'auto', description: '590 W module' })), '590 W module');
});

test('settings: stored values merge over the defaults, bad ones are refused, Cairo sun is the flagged fallback', () => {
  const s = scopeSettings({ scopes: { lighting: { hoursDimmed: 6, om: { visitsPerYear: 2 } } } });
  assert.equal(s.lighting.hoursDimmed, 6);
  assert.equal(s.lighting.om.visitsPerYear, 2);
  assert.equal(s.lighting.om.repairHours, SCOPE_DEFAULTS.lighting.om.repairHours);
  assert.throws(() => validateScopes({ lighting: { lightsPerDay: 0 } }, s), /above 0/);
  assert.throws(() => validateScopes({ lighting: { nope: 1 } }, s), /not a setting/);
  assert.throws(() => validateScopes({ shared: { contingencyPct: 5 } }, s), /between 0 and 1/);
  assert.throws(() => validateScopes({ shared: { sun: { worstMonthByRegion: { Mars: 3 } } } }, s), /Unknown region/);
  assert.deepEqual(regionSun(s, 'Cairo - 10th of Ramadan', 'worst'), { value: 3.4, entered: true });
  assert.deepEqual(regionSun(s, 'Red Sea', 'worst'), { value: 3.4, entered: false });
  assert.deepEqual(regionSun(s, 'Red Sea', 'yearly'), { value: 5.1, entered: false });
});

test('service rates: blank resolves to null, region beats the general rate, bands and expiry are respected', () => {
  const at = new Date('2026-12-25');
  const v = { rates: serviceRates.cleanRates([
    { key: 'mason', value: 700 }, { key: 'mason', region: 'Red Sea', value: 900, validUntil: '2026-01-01' },
    { key: 'truck', band: 'Near', value: 5000 }, { key: 'helper', value: '' },
  ]) };
  assert.equal(serviceRates.pick(null, 'mason', { at }).unitPrice, null);
  assert.equal(serviceRates.pick(v, 'helper', { at }).unitPrice, null);
  assert.equal(serviceRates.pick(v, 'mason', { region: 'Suez', at }).unitPrice, 700);
  const own = serviceRates.pick(v, 'mason', { region: 'Red Sea', at });
  assert.deepEqual([own.unitPrice, own.expired], [900, true]);
  assert.equal(serviceRates.pick(v, 'truck', { band: 'Near', at }).unitPrice, 5000);
  assert.equal(serviceRates.pick(v, 'truck', { band: 'Far', at }).unitPrice, null);
  assert.match(serviceRates.pick(v, 'truck', { at }).note, /area/);
  assert.throws(() => serviceRates.cleanRates([{ key: 'mason', value: 0 }]), /blank/);
  assert.throws(() => serviceRates.cleanRates([{ key: 'truck', value: 5 }]), /distance band/);
});
