'use strict';

// DE-CR-CAT-01 Rev 03, section 4 - the spec's own worked examples (4.5, 4.7, 4.8) and rules.
const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../../services/commercial/waterHeatingEngine');
const { scopeSettings } = require('../../utils/commercial/scopeDefaults');

const settings = scopeSettings();
const cairo = { name: 'Cairo - 10th of Ramadan', distanceKm: 0, sun: { value: 5.1, entered: true } };
const heater = { key: 'A|H300|', brand: 'A', model: 'H300', attrs: { tankLitres: 300, collectorM2: 4, emptyWeightKg: 100, certificate: 'SHAMCI' } };
const collector = { key: 'B|C2|', brand: 'B', model: 'C2', attrs: { collectorM2: 2, emptyWeightKg: 40, certificate: 'Solar Keymark' } };

const VILLA = { buildingType: 'Home', people: 6, freeRoofAreaM2: 50, distanceToSeaKm: 20 };
const HOTEL = { buildingType: 'Hotel', rooms: 100, freeRoofAreaM2: 500, distanceToSeaKm: 20, roofLoadChecked: true, tankRoomSpaceM: 4, doorWidthM: 1, returnLoopM: 0 };
const run = (input, over = {}) => engine.calculate(input, { settings, unit: input.buildingType === 'Hotel' ? collector : heater, region: cairo, ...over });
const villa = (input = {}, over) => run({ ...VILLA, ...input }, over);
const hotel = (input = {}, over) => run({ ...HOTEL, ...input }, { region: { ...cairo, distanceKm: 150 }, ...over });
const line = (out, code) => [...out.lines, ...(out.om?.lines || [])].find(l => l.templateCode === code);
const qty = (out, code) => line(out, code).qty;
const codes = out => out.warnings.map(w => w.code);
const fields = (out, completionOnly = false) => out.errors.filter(e => !!e.completionOnly === completionOnly).map(e => e.field);

test('4.5 villa: 300 L, 13.96 kWh, 1 unit, 65.8% with a warning, 8 m2, 400 kg, 2.3 kW, 3,351 kWh a year', () => {
  const out = villa();
  const r = out.result;
  assert.equal(r.systemType, 'packaged');
  assert.equal(r.dailyLitres, 300);
  assert.equal(r.dailyHeatKwh.toFixed(2), '13.96');
  assert.equal(r.units, 1);
  assert.equal(r.collectorAreaNeededM2.toFixed(2), '4.26');
  assert.equal(r.solarFractionPct.toFixed(1), '65.8');
  assert.ok(codes(out).includes('SOLAR_FRACTION_BELOW_TARGET'));
  assert.equal(r.roofAreaM2, 8);
  assert.equal(r.filledWeightKg, 400);
  assert.equal(r.backupKw.toFixed(1), '2.3');
  assert.equal(Math.round(r.heatSavedKwhPerYear), 3351);
  assert.equal(r.pumpFlowLPerMin, null);
  assert.deepEqual(out.errors, []);
});

test('4.5 hotel: 12,600 L, 586.2 kWh, 77 collectors, 154 m2, 60.3%, 6,160 L, 308 m2, 97.7 kW, 129,002 kWh, 46.2 L/min', () => {
  const out = hotel();
  const r = out.result;
  assert.equal(r.systemType, 'central');
  assert.equal(r.dailyLitres, 12600);
  assert.equal(r.dailyHeatKwh.toFixed(1), '586.2');
  assert.equal(r.collectorAreaNeededM2.toFixed(1), '153.2');
  assert.equal(r.collectors, 77);
  assert.equal(r.collectorAreaM2, 154);
  assert.equal(r.solarFractionPct.toFixed(1), '60.3');
  assert.ok(!codes(out).includes('SOLAR_FRACTION_BELOW_TARGET'));
  assert.equal(r.tankLitres, 6160);
  assert.equal(r.waterKg, 6160);
  assert.equal(r.roofAreaM2, 308);
  assert.equal(r.backupKw.toFixed(1), '97.7');
  assert.equal(Math.round(r.heatSavedKwhPerYear), 129002);
  assert.equal(r.pumpFlowLPerMin, 46.2);
  assert.deepEqual(out.errors, []);
});

test('4.7 hotel: 66 m loop pipe, 16.5 m hot pipe, 31 each, 16 site days, 146 person-days, 2 trucks, 146 nights', () => {
  const out = hotel();
  assert.equal(qty(out, 'WB-14'), 66);
  assert.equal(qty(out, 'WB-15'), 16.5);
  assert.equal(qty(out, 'WB-17'), 82.5);
  for (const code of ['WB-24', 'WB-25', 'WB-26', 'WB-27']) assert.equal(qty(out, code), 31);
  assert.equal(out.result.siteDays, 16);
  assert.equal(qty(out, 'WB-28'), 4);
  assert.equal(qty(out, 'WB-29'), 18);
  assert.equal(out.result.personDays, 146);
  assert.equal(qty(out, 'WB-32'), 2);
  assert.equal(qty(out, 'WB-33'), 4);
  assert.equal(qty(out, 'WB-35'), 146);
});

test('4.7 villa: 3 person-days, 1 truck, no nights, no loop pipe, 16.5 m hot pipe', () => {
  const out = villa();
  assert.deepEqual(['WB-24', 'WB-25', 'WB-26', 'WB-27', 'WB-28', 'WB-29'].map(c => qty(out, c)), [2, 0, 0.5, 0.5, 0, 0]);
  assert.equal(out.result.personDays, 3);
  assert.equal(out.result.siteDays, 2);
  assert.equal(qty(out, 'WB-32'), 1);
  assert.equal(qty(out, 'WB-35'), 0);
  assert.equal(qty(out, 'WB-14'), 0);
  assert.equal(qty(out, 'WB-15'), 16.5);
});

test('4.6 quantities: survey, design, solar equipment, roof bases, valves, contingency', () => {
  const h = hotel();
  assert.deepEqual(['WB-01', 'WB-02', 'WB-03', 'WB-04', 'WB-05', 'WB-06', 'WB-07'].map(c => qty(h, c)), [2, 5, 0, 77, 154, 6160, 1]);
  assert.equal(qty(h, 'WB-18'), 1 + 4);
  assert.equal(qty(h, 'WB-19'), 39);
  assert.equal(qty(h, 'WB-16'), 1);
  assert.equal(qty(h, 'WB-13'), 1);
  assert.equal(qty(h, 'WB-30'), 1);
  assert.equal(qty(h, 'WB-38'), 2);
  const v = villa();
  assert.deepEqual(['WB-01', 'WB-02', 'WB-03', 'WB-04', 'WB-19', 'WB-30', 'WB-38'].map(c => qty(v, c)), [1, 0, 1, 0, 1, 0, 1]);
  assert.equal(line(v, 'WB-03').materialItemKey, heater.key);
  assert.equal(line(h, 'WB-04').materialItemKey, collector.key);
  for (const [out, code] of [[h, 'WB-03'], [v, 'WB-04']]) {
    assert.deepEqual([qty(out, code), line(out, code).materialItemKey, line(out, code).priceSource], [0, undefined, 'manual']);
  }
  assert.deepEqual(line(h, 'WB-39').contingencyOf, ['pipework', 'labour', 'transport']);
  assert.equal(line(h, 'WB-39').contingencyPct, 0.05);
});

test('every template line is present, component names are unique and no price is invented', () => {
  const expected = Array.from({ length: 39 }, (_, i) => `WB-${String(i + 1).padStart(2, '0')}`);
  assert.deepEqual(engine.TEMPLATE.map(l => l.templateCode), expected);
  for (const out of [villa(), hotel(), engine.calculate({}, { settings, unit: null, region: null })]) {
    assert.deepEqual(out.lines.map(l => l.templateCode), expected);
    assert.equal(new Set(out.lines.map(l => l.component)).size, 39);
    assert.ok(out.lines.every(l => l.unitPrice === undefined));
  }
});

test('WB-08 to WB-10 are locked, and show "Included in the unit" when the Price Book item says so', () => {
  const roof = villa();
  assert.equal(line(roof, 'WB-08').locked, true);
  assert.equal(line(roof, 'WB-09').locked, true);
  assert.equal(qty(roof, 'WB-10'), 0);
  assert.equal(line(roof, 'WB-10').locked, false);
  const mains = villa({ waterPressure: 'mains' }, { unit: { ...heater, attrs: { ...heater.attrs, safetyIncluded: ['relief_valve', 'expansion_vessel'] } } });
  assert.equal(qty(mains, 'WB-10'), 1);
  assert.equal(line(mains, 'WB-10').locked, true);
  assert.equal(line(mains, 'WB-08').zeroCostReason, 'Included in the unit');
  assert.equal(line(mains, 'WB-10').zeroCostReason, 'Included in the unit');
  assert.equal(line(mains, 'WB-09').zeroCostReason, null);
  assert.equal(qty(hotel(), 'WB-10'), 1);
});

test('several tanks and several packaged units count the safety parts per tank', () => {
  const h = hotel({ tankCount: 3 });
  assert.equal(qty(h, 'WB-08'), 3);
  assert.equal(qty(h, 'WB-09'), 1);
  assert.equal(qty(h, 'WB-10'), 3);
  assert.equal(qty(h, 'WB-18'), 3 + 4);
  assert.equal(qty(h, 'WB-06'), 6160);
  const v = villa({ people: 20 });
  assert.equal(v.result.units, 4);
  assert.equal(qty(v, 'WB-08'), 4);
});

test('unit and occupancy boundaries: exactly 300 L is 1 unit, 301 L is 2; occupancy scales the demand', () => {
  const measured = litres => villa({ demandBasis: 'measured', measuredLitresPerDay: litres });
  assert.equal(measured(300).result.units, 1);
  assert.equal(measured(301).result.units, 2);
  assert.equal(hotel({ occupancyPct: 100 }).result.dailyLitres, 18000);
  assert.equal(hotel({ occupancyPct: 1 }).result.dailyLitres, 180);
  for (const bad of [0, 101]) assert.ok(fields(hotel({ occupancyPct: bad })).includes('occupancyPct'));
});

test('measured demand ignores people, occupancy and litres', () => {
  const out = hotel({ demandBasis: 'measured', measuredLitresPerDay: 8000, rooms: '', occupancyPct: 500 });
  assert.equal(out.result.dailyLitres, 8000);
  assert.equal(out.result.persons, null);
  assert.equal(out.result.applied.occupancyPct, null);
  assert.equal(out.result.applied.litresPerPerson, null);
  assert.deepEqual(out.errors, []);
});

test('T-15: central storage at 55 C is refused; packaged only warns', () => {
  const h = hotel({ hotC: 55 });
  assert.ok(h.errors.some(e => e.field === 'hotC' && /Legionella/.test(e.message) && !e.completionOnly));
  assert.equal(line(h, 'WB-08').locked, true);
  const v = villa({ hotC: 55 });
  assert.ok(codes(v).includes('STORAGE_BELOW_60'));
  assert.deepEqual(v.errors, []);
  assert.ok(fields(villa({ coldC: 36 })).includes('coldC'));
});

test('an unchecked roof load stops Complete for central only, and the calculation still runs', () => {
  const h = hotel({ roofLoadChecked: false });
  assert.deepEqual(fields(h, true), ['roofLoadChecked']);
  assert.deepEqual(fields(h), []);
  assert.equal(h.result.collectors, 77);
  assert.ok(codes(villa()).includes('ROOF_LOAD_UNCHECKED'));
});

test('hard water, antifreeze, coast, return loop and roof area', () => {
  const out = villa({ waterHardness: 'hard', lowestNightC: 2, distanceToSeaKm: 1, returnLoop: true, returnLoopM: 20, freeRoofAreaM2: 7 });
  assert.equal(qty(out, 'WB-12'), 1);
  assert.equal(qty(out, 'WB-11'), 1);
  assert.equal(qty(out, 'WB-15'), 38.5);
  assert.equal(qty(out, 'WB-16'), 1);
  assert.ok(['ANTIFREEZE', 'COASTAL', 'ROOF_AREA_SHORT'].every(c => codes(out).includes(c)));
  assert.match(line(out, 'WB-05').internalNote, /corrosion/);
  assert.equal(qty(villa(), 'WB-11'), 0);
  assert.ok(codes(villa()).includes('TEST_WATER'));
});

test('backup heater: "None" needs a typed reason; an existing boiler is connected instead', () => {
  assert.ok(fields(villa({ backupHeater: 'none' })).includes('backupReason'));
  const none = villa({ backupHeater: 'none', backupReason: 'Summer house' });
  assert.deepEqual(none.errors, []);
  assert.deepEqual([qty(none, 'WB-20'), qty(none, 'WB-21'), qty(none, 'WB-22')], [0, 0, 0]);
  const boiler = hotel({ backupHeater: 'existing' });
  assert.deepEqual([qty(boiler, 'WB-20'), qty(boiler, 'WB-21')], [0, 1]);
  assert.equal(qty(hotel(), 'WB-20'), 1);
  assert.equal(qty(villa({}, { unit: { ...heater, attrs: { ...heater.attrs, elementKw: 3 } } }), 'WB-20'), 0);
});

test('crane for packaged units, client-does-it lines and the slower-work factor', () => {
  assert.equal(qty(villa({ floors: 4 }), 'WB-30'), 1);
  assert.equal(qty(villa({ liftAccess: false }), 'WB-30'), 1);
  const client = hotel({ clientDoes: { roofBases: true, crane: true, powerSupply: true, permits: true } });
  assert.deepEqual(client.lines.filter(l => l.byClient).map(l => l.templateCode), ['WB-19', 'WB-22', 'WB-30']);
  assert.deepEqual(client.result.clientDoes, ['roofBases', 'crane', 'powerSupply', 'permits']);
  const removal = villa({ clientDoes: { removeOldHeater: true } });
  assert.deepEqual([qty(removal, 'WB-23'), line(removal, 'WB-23').byClient], [0, true]);
  const night = hotel({ workingLimits: 'night' });
  assert.equal(qty(night, 'WB-24'), 39); // 30.8 x 1.25 = 38.5
  assert.equal(night.result.siteDays, 20);
  assert.equal(qty(villa({ workingLimits: 'permit_area' }), 'WB-24'), 2.5);
});

test('LB-38: in a combined project supervision, travel and accommodation are shared with PV', () => {
  const out = hotel({}, { combinedWithPv: true });
  assert.deepEqual(out.lines.filter(l => l.zeroCostReason === 'Shared with PV').map(l => l.templateCode), ['WB-29', 'WB-34', 'WB-35']);
});

test('4.8 hotel O&M: 8 + 8 = 16 person-days, 8 vehicle days, 2 call-outs, no warranty visits', () => {
  const out = hotel({ offerOm: true });
  assert.equal(qty(out, 'WM-01'), 8);
  assert.equal(qty(out, 'WM-02'), 8);
  assert.equal(qty(out, 'WM-03'), 8);
  assert.equal(qty(out, 'WM-04'), 1);
  assert.equal(qty(out, 'WM-05'), 0);
  assert.equal(qty(out, 'WM-06'), 2);
  assert.equal(qty(out, 'WM-08'), 1);
  assert.equal(qty(out, 'WB-38'), 0);
  assert.equal(out.om.visitsPerYear, 4);
  assert.equal(out.om.years, 1);
  assert.equal(out.om.tasks.length, 5);
  assert.equal(hotel().om, null);
  const cold = villa({ offerOm: true, lowestNightC: 0, waterHardness: 'hard' });
  assert.deepEqual(['WM-01', 'WM-02', 'WM-05', 'WM-06', 'WM-08'].map(c => qty(cold, c)), [1, 0, 1, 1, 0]);
  assert.ok(cold.om.tasks.some(t => t.task === 'Antifreeze test'));
});

test('invalid service visits leave the crew and vehicle blank, not 0', () => {
  for (const out of [hotel({ offerOm: true, visitsPerYear: 0 }), villa({ offerOm: true, visitsPerYear: 'x' })]) {
    assert.ok(fields(out).includes('visitsPerYear'));
    assert.equal(qty(out, 'WM-01'), null);
    assert.equal(qty(out, 'WM-03'), null);
  }
});

test('savings appear only with a price, its date and its source', () => {
  const priced = { existingHeaterType: 'electric', tariffPrice: 2 };
  assert.equal(villa(priced).result.savings, null);
  assert.ok(codes(villa(priced)).includes('SAVINGS_NEED_DATE_AND_SOURCE'));
  const out = villa({ ...priced, tariffDate: '2026-12-01', tariffSource: 'Client bill' });
  assert.equal(out.result.savings.yearlyEgp, 7446); // 3,350.7 kWh / 90% x 2
  const fuel = villa({ existingHeaterType: 'diesel_boiler', tariffPrice: 20, tariffDate: '2026-12-01', tariffSource: 'Invoice' });
  assert.equal(fuel.result.savings, null);
  assert.equal(villa().result.savings, null);
});

test('a closed summer month warns and lowers the heat saved', () => {
  const out = villa({ closedMonths: [7] });
  assert.ok(codes(out).includes('CLOSED_IN_SUMMER'));
  assert.equal(Math.round(out.result.heatSavedKwhPerYear), Math.round(9.18 * 334));
});

test('empty, partial or junk input never gives NaN or Infinity; unknown quantities stay blank', () => {
  const finite = v => {
    if (typeof v === 'number') assert.ok(Number.isFinite(v), `not finite: ${v}`);
    else if (v && typeof v === 'object') Object.values(v).forEach(finite);
  };
  const junk = { people: 'abc', hotC: -1, coldC: null, sunKwhM2Day: 0, rooms: {}, tankCount: 'x', offerOm: true };
  for (const input of [undefined, {}, junk, { systemType: 'central', offerOm: true }]) {
    for (const unit of [null, { key: 'x', attrs: {} }, { key: 'y', attrs: { collectorM2: 0, tankLitres: 0 } }]) {
      const out = engine.calculate(input, { settings, unit, region: null });
      finite(out);
      assert.ok(out.errors.length > 0);
      assert.equal(line(out, 'WB-24').qty, null);
    }
  }
});

test('DEFAULT_INPUT gives a calculable villa once people and the site facts are added', () => {
  const out = run({ ...engine.DEFAULT_INPUT(settings, cairo), ...VILLA });
  assert.equal(out.result.dailyLitres, 300);
  assert.deepEqual(out.errors, []);
});
