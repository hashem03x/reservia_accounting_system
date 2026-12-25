'use strict';

// DE-CR-CAT-01 Rev 03, section 3 - the solar lighting engine against the change request's own numbers
// (3.4, 3.6, 3.7, T-10, T-12, T-13, T-22 to T-26).
const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../../services/commercial/lightingEngine');
const { scopeSettings } = require('../../utils/commercial/scopeDefaults');

const settings = scopeSettings();
const region = { name: 'Cairo - 10th of Ramadan', area: null, distanceKm: 50, band: 'Near', sun: { value: 3.4, entered: true } };
const attrs = { lumens: 5600, panelWp: 105, batteryWh: 256, batteryChemistry: 'LiFePO4', heightMinM: 6, heightMaxM: 8, spacingMinM: 25, spacingMaxM: 35 };
const light = { key: 'Brand | L200 | 5600lm', brand: 'Brand', model: 'L200', attrs };
const road = { lengthM: 1000, widthM: 6, poleSpacingM: 35, seaDistanceKm: 200 };
// 3.6: 47 lights on 8 m poles, cast on site, sand, 150 km
const job47 = { quantityBasis: 'client', clientQty: 47, mountingHeightM: 8, foundationType: 'cast', soil: 'sand', distanceKm: 150, seaDistanceKm: 200 };

const calc = (input, ctx = {}) => engine.calculate(input, { settings, light, region, ...ctx });
const qty = (out, code) => out.lines.find(l => l.templateCode === code).qty;
const lineOf = (out, code) => out.lines.find(l => l.templateCode === code);
const codes = out => out.warnings.map(w => w.code);

test('3.4 road example: 26, 30, 30 lights, 8.96 lux, 259 Wh, 971 Wh, 0.8 night, 132 Wp', () => {
  const out = calc(road);
  const r = out.result;
  assert.equal(r.qtyByLight, 26);
  assert.equal(r.qtyBySpacing, 30);
  assert.equal(r.quantity, 30);
  assert.equal(r.avgLux, 8.96);
  assert.equal(r.energyWh, 259);
  assert.equal(r.batteryNeededWh, 971);
  assert.equal(r.batteryWh, 256);
  assert.equal(r.nightsCovered, 0.8);
  assert.equal(r.panelNeededWp, 132);
  assert.equal(r.panelWp, 105);
  assert.equal(r.powerAssumed, true);
  assert.deepEqual(codes(out), ['power_assumed', 'nights_below_autonomy', 'panel_below_needed']);
  assert.deepEqual(out.warnings.filter(w => w.needsReason).map(w => w.code), ['nights_below_autonomy', 'panel_below_needed']);
  assert.deepEqual(out.errors, []);
  assert.equal(qty(out, 'LB-06'), 30);
  assert.equal(lineOf(out, 'LB-06').materialItemKey, light.key);
});

test('every template line LB-01 to LB-37 is present once, with unique names', () => {
  const out = calc(job47);
  const expected = Array.from({ length: 37 }, (_, i) => `LB-${String(i + 1).padStart(2, '0')}`);
  assert.deepEqual(engine.TEMPLATE.map(l => l.templateCode), expected);
  assert.deepEqual(out.lines.map(l => l.templateCode), expected);
  assert.equal(new Set(out.lines.map(l => l.component)).size, out.lines.length);
  for (const l of out.lines) {
    assert.ok(l.rateKey || l.materialItemKey || l.priceSource || l.rateMix || l.contingencyOf, l.templateCode);
    assert.ok(!('unitPrice' in l), 'the engine never prices a line');
  }
});

test('3.6 / T-22: 47 lights on 8 m poles', () => {
  const out = calc(job47);
  const want = {
    'LB-13': 16.92, 'LB-14': 17.77, 'LB-15': 1015, 'LB-16': 0, 'LB-19': 24, 'LB-20': 16, 'LB-21': 0, 'LB-22': 2, 'LB-23': 13,
    'LB-24': 4, 'LB-28': 2, 'LB-29': 4, 'LB-30': 2, 'LB-32': 55,
    'LB-01': 1, 'LB-02': 3, 'LB-03': 0, 'LB-04': 1, 'LB-05': 1, 'LB-07': 0, 'LB-09': 0, 'LB-10': 47, 'LB-11': 47, 'LB-12': 47, 'LB-17': 47,
    'LB-18': 0, 'LB-25': 8, 'LB-26': 12, 'LB-27': 1, 'LB-31': 13, 'LB-33': 0, 'LB-34': 1, 'LB-35': 0, 'LB-36': 2,
  };
  for (const [code, value] of Object.entries(want)) assert.equal(qty(out, code), value, code);
  assert.equal(out.result.labourPersonDays, 55);
  assert.equal(out.result.foundation.volumeM3, 0.36);
  assert.deepEqual(out.result.spareCapacity, { truckLights: 1, craneLights: 1 });
  assert.deepEqual(lineOf(out, 'LB-37').contingencyOf, ['poles', 'labour', 'lifting', 'transport']);
  assert.equal(out.result.avgLux, null);
});

test('T-23: precast - no concrete or steel, civil 12, supervisor 9, one crew trip; both types side by side', () => {
  const out = calc({ ...job47, foundationType: 'precast' });
  assert.equal(qty(out, 'LB-14'), 0);
  assert.equal(qty(out, 'LB-15'), 0);
  assert.equal(qty(out, 'LB-16'), 47);
  assert.equal(qty(out, 'LB-19'), 12);
  assert.equal(qty(out, 'LB-23'), 9);
  assert.equal(qty(out, 'LB-30'), 1);
  const [precast, cast] = calc(job47).result.foundationOptions;
  assert.deepEqual([precast.civilPersonDays, precast.supervisorPersonDays, precast.labourPersonDays, precast.crewTrips], [12, 9, 39, 1]);
  assert.deepEqual([cast.civilPersonDays, cast.supervisorPersonDays, cast.labourPersonDays, cast.crewTrips], [24, 13, 55, 2]);
});

test('T-24: O&M on the 47 lights - 16 person-days, 8 vehicle days, 2 call-outs, 9.4 batteries', () => {
  const om = calc({ ...job47, offerOm: true }).om;
  const q = code => om.lines.find(l => l.templateCode === code).qty;
  assert.equal(om.visitsPerYear, 4);
  assert.equal(om.repairHours, 72);
  assert.equal(om.years, 1);
  assert.deepEqual(['LM-01', 'LM-02', 'LM-03', 'LM-04', 'LM-05', 'LM-06', 'LM-07'].map(q), [16, 8, 8, 188, 2, 9.4, 1]);
  assert.equal(om.tasks.length, 6);
  assert.equal(qty(calc({ ...job47, offerOm: true }), 'LB-36'), 0);
  assert.equal(calc(job47).om, null);
});

test('O&M: heavy dust doubles the cleaning visits, coast checks bolts twice, reserve can be off', () => {
  const om = calc({ ...job47, offerOm: true, dust: 'heavy', batteryReserve: false, seaDistanceKm: 1 }).om;
  assert.equal(om.visitsPerYear, 8);
  assert.equal(om.lines[0].qty, 32);
  const battery = om.lines.find(l => l.templateCode === 'LM-06');
  assert.equal(battery.qty, 0);
  assert.match(battery.customerDescription, /charged separately/);
  assert.equal(om.tasks.find(t => t.task.startsWith('Bolts')).frequency, 'Twice a year');
});

test('T-13 / T-18: a client quantity with no area gives the lights, no lux figure and no error', () => {
  const out = calc({ quantityBasis: 'client', clientQty: 47, seaDistanceKm: 200 });
  assert.equal(qty(out, 'LB-06'), 47);
  assert.equal(out.result.avgLux, null);
  assert.deepEqual(out.errors, []);
});

test('T-26: foundations by the client - lines marked by client, no civil supervision or second trip', () => {
  const out = calc({ ...job47, responsibilities: { foundations: 'client' } });
  for (const code of ['LB-13', 'LB-14', 'LB-15', 'LB-16', 'LB-17', 'LB-19', 'LB-25']) assert.equal(lineOf(out, code).byClient, true, code);
  assert.equal(lineOf(out, 'LB-20').byClient, false);
  assert.equal(qty(out, 'LB-23'), 5);
  assert.equal(qty(out, 'LB-30'), 1);
  assert.equal(qty(out, 'LB-32'), 23); // 16 erection + 2 night test + 5 supervisor
});

test('LI-42: the other duties mark their own lines only', () => {
  const out = calc({ ...job47, hasStore: false, responsibilities: { lifting: 'client', permits: 'client', storage: 'client', training: 'client', surfaceRepair: 'client' }, surfaceType: 'tiles', surfaceM2: 12 });
  assert.deepEqual(out.lines.filter(l => l.byClient).map(l => l.templateCode).sort(), ['LB-04', 'LB-18', 'LB-24', 'LB-33', 'LI-42-TRAINING']);
  assert.equal(lineOf(out, 'LB-18').rateKey, 'surface_tiles');
  assert.equal(qty(out, 'LB-18'), 12);
});

test('LB-38: in a combined PV project the shared costs carry the reason, only when the context says so', () => {
  const shared = out => out.lines.filter(l => l.zeroCostReason === 'Shared with PV').map(l => l.templateCode);
  assert.deepEqual(shared(calc(job47, { combinedWithPv: true })), ['LB-23', 'LB-30', 'LB-31', 'LB-32', 'LB-33']);
  assert.deepEqual(shared(calc({ ...job47, combinedWithPv: true })), []);
});

test('boundaries: one light, 6 m and 8 m poles, above 10 m', () => {
  const one = calc({ ...job47, clientQty: 1, mountingHeightM: 6 });
  assert.equal(one.result.foundation.volumeM3, 0.096);
  assert.equal(qty(one, 'LB-13'), 0.1);
  assert.equal(qty(one, 'LB-05'), 0);
  assert.equal(qty(one, 'LB-19'), 3);
  assert.equal(qty(one, 'LB-20'), 4);
  assert.equal(qty(one, 'LB-28'), 1);
  assert.equal(qty(one, 'LB-25'), 0);
  assert.equal(calc({ ...job47, mountingHeightM: 8 }).result.foundation.volumeM3, 0.36);
  assert.equal(calc({ ...job47, mountingHeightM: 8.1 }).result.foundation.volumeM3, 1.5);

  const tall = calc({ ...job47, mountingHeightM: 12 });
  assert.equal(qty(tall, 'LB-13'), null);
  assert.ok(tall.errors.some(e => e.field === 'foundationLengthM'));
  const typed = calc({ ...job47, mountingHeightM: 12, foundationLengthM: 1.2, foundationWidthM: 1.2, foundationDepthM: 2 });
  assert.equal(qty(typed, 'LB-13'), 135.36);

  // O&M lift only above 6 m; soil check from 8 m
  assert.equal(calc({ ...job47, mountingHeightM: 6, offerOm: true }).om.lines[2].qty, 0);
  assert.equal(qty(calc({ ...job47, soil: 'unknown' }), 'LB-03'), 1);
  assert.equal(qty(calc({ ...job47, soil: 'unknown', mountingHeightM: 6 }), 'LB-03'), 0);
});

test('boundaries: accommodation above 100 km only, coastal below 1.6 km only, digger from 20 poles or rock', () => {
  assert.equal(qty(calc({ ...job47, distanceKm: 100 }), 'LB-32'), 0);
  assert.equal(qty(calc({ ...job47, distanceKm: 101 }), 'LB-32'), 55);
  assert.equal(calc({ ...job47, seaDistanceKm: 1.6 }).result.coastal, false);
  assert.equal(calc({ ...job47, seaDistanceKm: 1.5 }).result.coastal, true);
  assert.match(lineOf(calc({ ...job47, seaDistanceKm: 1.5 }), 'LB-10').internalNote, /paint coat/);
  assert.equal(qty(calc({ ...job47, clientQty: 19 }), 'LB-25'), 0);
  assert.equal(qty(calc({ ...job47, clientQty: 20 }), 'LB-25'), 4);
  const rock = lineOf(calc({ ...job47, clientQty: 5, soil: 'rock' }), 'LB-25');
  assert.equal(rock.qty, 1);
  assert.equal(rock.rateKey, 'rock_breaker');
});

test('site factors: slower-work factor on labour, no power, water or store, split type, extras, groundwater', () => {
  const night = calc({ ...job47, workingLimits: 'night' });
  assert.deepEqual(['LB-19', 'LB-20', 'LB-22', 'LB-23', 'LB-32'].map(c => qty(night, c)), [30, 20, 2.5, 16.25, 68.75]);
  assert.equal(qty(night, 'LB-24'), 4);

  const bare = calc({ ...job47, hasPower: false, hasWater: false, hasStore: false, highGroundwater: true });
  assert.ok(lineOf(bare, 'LB-26').rateMix.some(m => m.rateKey === 'generator'));
  assert.equal(qty(bare, 'LB-33'), 3);
  assert.deepEqual(bare.lines.slice(37).map(l => l.templateCode), ['LI-28-PUMP', 'LI-28-CEMENT', 'LI-37-WATER']);

  const split = calc({ ...job47, systemType: 'split', extras: ['motion_sensor', 'remote_monitoring'] });
  assert.equal(qty(split, 'LB-07'), 47);
  assert.equal(qty(split, 'LB-09'), 470);
  assert.equal(qty(split, 'LB-21'), 4);
  assert.equal(qty(split, 'LB-23'), 13);
  assert.deepEqual(split.lines.filter(l => l.templateCode === 'LB-08').map(l => [l.component, l.qty]), [['Extra: motion sensor', 47], ['Extra: remote monitoring', 47]]);
});

test('existing poles: no pole or civil quantities, lights are still delivered and get brackets', () => {
  const out = calc({ ...job47, mounting: 'existing_pole' });
  for (const code of ['LB-10', 'LB-12', 'LB-13', 'LB-14', 'LB-19']) assert.equal(qty(out, code), 0, code);
  assert.equal(qty(out, 'LB-11'), 47);
  assert.equal(qty(out, 'LB-28'), 2);
  assert.equal(qty(out, 'LB-30'), 1);
  assert.deepEqual(out.result.foundationOptions, []);
});

test('public road: the quantity comes from the uploaded lighting study', () => {
  const missing = calc({ ...road, areaType: 'public_road' });
  assert.equal(missing.result.quantity, null);
  assert.ok(['studyQty', 'studyFile'].every(f => missing.errors.some(e => e.field === f)));
  const out = calc({ ...road, areaType: 'public_road', studyQty: 41, studyFile: { name: 'study.pdf' } });
  assert.equal(out.result.quantity, 41);
  assert.equal(qty(out, 'LB-04'), 1);
  assert.ok(codes(out).includes('drawing_required'));
});

test('yards use the area, both sides doubles the spacing count, an override needs a reason', () => {
  const yard = calc({ areaType: 'car_park', areaM2: 6000, seaDistanceKm: 200 });
  assert.equal(yard.result.quantity, 26);
  assert.equal(yard.result.qtyBySpacing, null);
  assert.equal(calc({ ...road, arrangement: 'both_sides' }).result.quantity, 60);
  const noReason = calc({ ...road, quantityOverride: 28 });
  assert.equal(noReason.result.quantity, 30);
  assert.ok(noReason.errors.some(e => e.field === 'quantityOverrideReason'));
  const over = calc({ ...road, quantityOverride: 20, quantityOverrideReason: 'Client keeps 10 lamps' });
  assert.equal(over.result.quantity, 20);
  assert.ok(codes(over).includes('lux_below_class'));
});

test('light data: stated watts, lead-acid depth of discharge, regional sun not entered', () => {
  const lead = calc(road, { light: { ...light, attrs: { ...attrs, inputW: 40, batteryChemistry: 'Lead-acid' } } });
  assert.equal(lead.result.powerAssumed, false);
  assert.equal(lead.result.energyWh, 296);
  assert.equal(lead.result.batteryNeededWh, 1776);
  const red = calc(road, { region: { name: 'Red Sea', distanceKm: 460, sun: { value: 3.4, entered: false } } });
  assert.ok(codes(red).includes('sun_regional'));
  assert.ok(codes(calc({ ...road, autonomyNights: 2 })).includes('autonomy_below_minimum'));
});

test('empty or partial input returns errors by field and never NaN or Infinity', () => {
  const clean = value => {
    if (typeof value === 'number') assert.ok(Number.isFinite(value), String(value));
    else if (value && typeof value === 'object') Object.values(value).forEach(clean);
  };
  const empty = engine.calculate({}, {});
  clean(empty);
  assert.equal(empty.result.quantity, null);
  assert.equal(qty(empty, 'LB-06'), null);
  assert.ok(['lightKey', 'lengthM', 'widthM', 'seaDistanceKm', 'distanceKm'].every(f => empty.errors.some(e => e.field === f)));
  clean(engine.calculate(undefined, { settings, light: { attrs: {} }, region }));
  clean(calc({ ...road, hoursFull: 0, hoursDimmed: 0, offerOm: true }));

  const noLight = calc(road, { light: null });
  assert.equal(noLight.result.quantity, null);
  assert.ok(noLight.errors.some(e => e.field === 'lightKey'));

  const bad = calc({ ...road, lengthM: -5, widthM: 80, hoursFull: 10, hoursDimmed: 8, autonomyNights: 9, areaType: 'roof', omYears: 7 });
  clean(bad);
  for (const f of ['lengthM', 'widthM', 'hoursDimmed', 'autonomyNights', 'areaType', 'omYears']) assert.ok(bad.errors.some(e => e.field === f), f);
});
