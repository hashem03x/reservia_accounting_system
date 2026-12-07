const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// Hybrid BOQ (2 Dec 2026, services/commercial/boqService.js#runHybrid): the engineer picks the hybrid
// inverter, lithium battery and PV modules (no approved Hybrid sizing rule); the BOQ is the UNION of the
// existing On-Grid and Off-Grid BOQ item definitions (common items once), the balance of system derived
// with the existing rules - DC cable, mounting, MC4, DC breaker, Off-Grid DC protection / combiner, AC
// breaker / cable / tray / distribution board, earthing, accessories, installation, transport, site
// personnel - priced from the Price Book with the supplier comparison. Quantities follow the inputs, nothing is duplicated, an engineer
// line replaces the matching automatic one, overrides complete the open lines, and the revision prices,
// exports and maps to the ERP budget like any other. Local database only.

const DB_URI = process.env.TEST_DB_URI || 'mongodb://127.0.0.1:27017/reversia_test_hybrid_boq_expansion?replicaSet=testset';
if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(DB_URI)) throw new Error(`Refusing to run against a non-local database: ${DB_URI}`);

let MaterialItem, Supplier, RatesConfig, User, CommercialProject, boqService, revisionService, ratesMatrix, onGridCatalog, boqExport, handoff;
const REGION = 'Cairo - 10th of Ramadan';

before(async () => {
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  MaterialItem = require('../../models/commercial/materialItemModel');
  Supplier = require('../../models/commercial/supplierModel');
  RatesConfig = require('../../models/commercial/ratesConfigModel');
  User = require('../../models/userModel');
  CommercialProject = require('../../models/commercial/commercialProjectModel');
  require('../../models/commercial/commercialRevisionModel');
  boqService = require('../../services/commercial/boqService');
  revisionService = require('../../services/commercial/revisionService');
  ratesMatrix = require('../../services/commercial/ratesMatrix');
  onGridCatalog = require('../../services/commercial/catalogData/onGridCatalog');
  boqExport = require('../../services/commercial/boqExportService');
  handoff = require('../../services/crm/commercialHandoffService');
  await Promise.all([MaterialItem.init(), Supplier.init(), RatesConfig.init(), User.init(), CommercialProject.init()]);
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  const names = (await mongoose.connection.db.listCollections().toArray()).map(c => c.name);
  await Promise.all(names.map(n => mongoose.connection.collection(n).deleteMany({})));
});

const NOW = new Date();
const LATER = new Date(Date.now() + 60 * 86400000);
const material = (category, brand, model, unitPrice, attrs = {}, extra = {}) =>
  MaterialItem.create({ category, brand, model, spec: extra.spec || '', unit: extra.unit || 'pcs', unitPrice, attrs, sourceWorkbook: 'test', sourceSheet: 'test', key: `${brand} | ${model} | ${extra.spec || ''}`, effectiveDate: NOW, referenceCheckedAt: NOW, ...extra });

/** The Price Book a Hybrid BOQ needs, two suppliers quoting the DC cable, and the reference Egypt Rates matrix. */
async function seed() {
  await RatesConfig.create(ratesMatrix.referenceMatrix('Egypt'));
  const [supA, supB] = await Supplier.create([
    { code: 'SUP-0001', legalName: 'Cairo Cables', status: 'Approved' },
    { code: 'SUP-0002', legalName: 'Delta Cables', status: 'Approved' },
  ]);
  const offer = (s, unitPrice) => ({ supplier: s._id, supplierCode: s.code, unitPrice, currency: 'EGP', checkedAt: NOW, validUntil: LATER, availability: 'In stock' });
  return {
    supA, supB,
    inverter: await material('Hybrid Inverter', 'Deye', 'SUN-12K-SG04LP3', 85000, { ratedKw: 12 }),
    // Deal Engine Change: Hybrid Sizing and Feasibility Rules (6 Dec 2026) - ratedDischargeKw and
    // dodPct are the two new battery technical-data fields the sizing engine reads (hybridSizingEngine.js).
    battery: await material('Lithium Batteries', 'Pylontech', 'US5000', 42000, { voltageV: 48, capacityAh: 100, ratedDischargeKw: 5, dodPct: 80 }),
    module: await material('PV Modules', 'Jinko', 'JKM575N', 6000, { pmaxW: 575, isc: 13.98, imp: 13.5, vmp: 42.6, voc: 51.1 }),
    dc4: await material('DC Cable', 'HIS', 'PV1-F 4mm2', 60, { sizeMm2: 4 }, { unit: 'm', spec: '4mm2', supplierPrices: [offer(supA, 55), offer(supB, 52)] }),
    dc6: await material('DC Cable', 'HIS', 'PV1-F 6mm2', 80, { sizeMm2: 6 }, { unit: 'm', spec: '6mm2' }),
    brk25: await material('AC Breaker', 'ABB', 'MCCB 25A', 900, { ratingA: 25, type: 'MCCB 3P' }),
    brk40: await material('AC Breaker', 'ABB', 'MCCB 40A', 1300, { ratingA: 40, type: 'MCCB 3P' }),
    adb: await material('AC Distribution Board', 'Local', 'ADB-30', 7000, { maxPvKwp: 30, dimensionsCm: '60x40x20' }),
  };
}

// Deal Engine Change: Hybrid Sizing and Feasibility Rules (6 Dec 2026) - hybridInverterQty/
// batteryQty/pvModuleQty are no longer typed inputs: the sizing engine computes all three from the
// mandatory engineering inputs below (criticalLoadKw drives the inverter minimum and the battery
// usable/nameplate capacity; dailyEnergyKwh/nightSharePct/yield drive the PV target). Chosen so the
// 12 kW inverter still needs exactly 1 unit (minKw = 9 x 1.25 = 11.25 <= 12).
const fullInput = pb => ({
  hybridInverterKey: pb.inverter.key, batteryKey: pb.battery.key, pvModuleKey: pb.module.key,
  dailyEnergyKwh: 100, peakLoadKw: 15, dataSource: 'Bills', criticalLoadKw: 9, nightSharePct: 30, siteType: 'Commercial site',
  dieselPriceEgpPerLitre: 20, generatorLitresPerKwh: 0.3, generatorSizeKva: 20, availableAreaM2: 1000,
  structureType: 'Rooftop', modulesPerString: 10, acPhases: 3, acLengthM: 20, siteCrew: 2, siteDays: 3, dcProtectionPrice: 2500,
});
const build = (pb, input, extra = {}) => boqService.buildBoq({ category: 'Hybrid', engineeringInput: input, country: 'Egypt', region: REGION, ...extra });
const byName = lines => Object.fromEntries(lines.map(l => [l.component, l]));

test('the Hybrid BOQ is complete: picks + PV side (On-Grid and Off-Grid items) + AC side + works, quantities derived from the inputs, priced from the Price Book', async () => {
  const pb = await seed();
  const built = await build(pb, fullInput(pb));
  const names = built.lines.map(l => l.component);
  assert.deepEqual(names, [
    'Hybrid Inverter', 'Lithium Battery', 'Solar PV Modules',
    'DC Solar Cable', 'Mounting Structure', 'MC4 Connectors', 'DC Circuit Breaker', 'DC Protection / Combiner',
    'AC Circuit Breaker', 'AC Cable', 'Cable Tray', 'AC Distribution Board',
    'Earthing', 'Accessories', 'Installation', 'Transportation', 'Site Personnel Allowance',
  ]);
  assert.equal(new Set(names).size, names.length, 'no duplicate lines');
  const L = byName(built.lines);
  // Deal Engine Change: Hybrid Sizing and Feasibility Rules (6 Dec 2026) - the PV module count (and
  // therefore kWp) is now COMPUTED from the mandatory engineering inputs (dailyEnergyKwh 100,
  // nightSharePct 30, criticalLoadKw 9 -> backup 4h -> usable 36 kWh, yield 4.75 default) rather than
  // a typed pvModuleQty: daytime 70 + usable 36 = 106 kWh target / 4.75 = 22.32 kWp -> ceil(22315/575)
  // = 39 modules -> 39 x 575 W = 22.425 kWp. Verified against hybridSizingEngine.test.js's own unit
  // tests of the same formulas - not re-derived independently here.
  const kWp = 22.425;
  assert.equal(built.kWp, kWp);
  assert.equal(L['Solar PV Modules'].qty, 39);
  // PV side, from the module and the Rates matrix (8 m/kWp route, Rooftop rate).
  assert.equal(L['DC Solar Cable'].qty, Math.ceil(kWp * 8));
  assert.match(L['DC Solar Cable'].description, /4 mm2/, 'Isc 13.98 A x 1.25 -> 4 mm2');
  assert.equal(L['DC Solar Cable'].unitPrice, 52, 'the best approved supplier price');
  assert.equal(L['DC Solar Cable'].supplierName, 'Delta Cables');
  assert.equal(L['DC Solar Cable'].materialItemKey, pb.dc4.key);
  assert.equal(L['Mounting Structure'].qty, kWp);
  assert.equal(L['Mounting Structure'].unitPrice, onGridCatalog.MOUNTING_STRUCTURE_RATES.Rooftop);
  assert.equal(L['MC4 Connectors'].qty, Math.ceil(39 / 10) * 2 + 4, '39 modules / 10 per string = 4 strings -> strings x 2 + 4');
  // AC side - 12 kW three-phase: 17.7 A x 1.25 = 22.1 A -> the 25 A breaker; one circuit.
  assert.equal(L['AC Circuit Breaker'].qty, 1);
  assert.match(L['AC Circuit Breaker'].description, /^25 A/);
  assert.equal(L['AC Circuit Breaker'].materialItemKey, pb.brk25.key);
  assert.ok(L['AC Cable'].qty >= 20, 'route length x runs');
  assert.ok(L['Cable Tray'].qty > 0 && L['Cable Tray'].total > 0);
  assert.equal(L['AC Distribution Board'].materialItemKey, pb.adb.key);
  // Works from the Rates matrix (region + size band) and the crew.
  assert.equal(L.Earthing.total, Math.round(kWp * 100 * 100) / 100);
  assert.equal(L.Accessories.total, Math.round(kWp * 85 * 100) / 100);
  assert.equal(L.Installation.qty, kWp);
  assert.equal(L.Installation.unitPrice, onGridCatalog.INSTALL_RATES_BY_REGION[REGION][0]);
  assert.equal(L.Transportation.qty, 1);
  assert.ok(L.Transportation.total > 0);
  assert.equal(L['Site Personnel Allowance'].qty, 6);
  // Off-Grid BOQ item: DC protection / combiner, one set at the DC protection price (as Off-Grid prices it).
  assert.deepEqual([L['DC Protection / Combiner'].qty, L['DC Protection / Combiner'].unitPrice, L['DC Protection / Combiner'].total], [1, 2500, 2500]);
  // On-Grid's manual DC breaker line stays listed for the engineer, never a made-up quantity or price.
  assert.equal(L['DC Circuit Breaker'].qty, null);
  assert.match(L['DC Circuit Breaker'].flag, /enter the quantity and unit price on the BOQ tab/);
  assert.deepEqual(built.engineeringResult.balanceOfSystem.openLines, ['DC Circuit Breaker']);
  // Every line says where it comes from.
  assert.deepEqual(built.engineeringResult.structure['Lithium Battery'], { offGrid: 'Battery Bank' });
  assert.deepEqual(built.engineeringResult.structure.Accessories, { onGrid: 'Accessories', offGrid: 'Miscellaneous' });
  assert.equal(built.boqTotal, built.lines.reduce((s, l) => s + (l.total || 0), 0));
});

test('quantities follow the ENGINEERING inputs, never a typed override (Hybrid Sizing and Feasibility Rules, 6 Dec 2026): a bigger critical load and daily energy use size a bigger inverter, battery and PV array, and the PV-dependent BOQ lines scale with the resulting kWp', async () => {
  const pb = await seed();
  // criticalLoadKw 15 -> min inverter 18.75 kW -> 2 x 12kW units (was 1 at criticalLoadKw 9).
  // dailyEnergyKwh 200 (vs 100) -> a materially bigger PV target and kWp.
  const bigInput = { ...fullInput(pb), criticalLoadKw: 15, dailyEnergyKwh: 200 };
  const bigBuilt = await build(pb, bigInput);
  const big = byName(bigBuilt.lines);
  const hs = bigBuilt.engineeringResult.hybridSizing;
  assert.equal(hs.inverter.minKw, 18.8, '15 x 1.25 = 18.75, displayed rounded to 1dp (18.8) - same convention as the rest of hybridSizing');
  const invQty = big['Hybrid Inverter'].qty;
  assert.equal(invQty, 2, 'minimum 18.75 kW needs two 12 kW units, not the typed "hybridInverterQty" (which no longer exists as an input)');
  assert.equal(big['AC Circuit Breaker'].qty, invQty, 'one breaker per inverter circuit, following the COMPUTED inverter count');
  const kWp = bigBuilt.kWp;
  assert.ok(kWp > 22.425, `a bigger dailyEnergyKwh must size a bigger PV array than the base case (22.425 kWp) - got ${kWp}`);
  assert.equal(big['DC Solar Cable'].qty, Math.ceil(kWp * 8));
  assert.equal(big['Mounting Structure'].qty, kWp);
  assert.equal(big.Earthing.qty, kWp);
  const strings = Math.ceil(big['Solar PV Modules'].qty / 10); // modulesPerString: 10
  assert.equal(big['MC4 Connectors'].qty, strings * 2 + 4);

  const base = byName((await build(pb, fullInput(pb))).lines);
  assert.equal(base['AC Circuit Breaker'].qty, 1, 'the base case (criticalLoadKw 9) still needs only one inverter unit');
  assert.equal(big['AC Cable'].qty, base['AC Cable'].qty * 2, 'AC cable per inverter circuit scales with the computed inverter count');
  // With the Pricing Configuration's "module pairs" MC4 rule, the strings are not needed.
  const pairsBuilt = await build(pb, { ...fullInput(pb), modulesPerString: null }, { engineSettings: { mc4: { rule: 'modulePairs', unitPriceEgp: 30 } } });
  const pairs = byName(pairsBuilt.lines);
  assert.equal(pairs['MC4 Connectors'].qty, Math.ceil(pairsBuilt.engineeringResult.pv.qty / 2));
  assert.equal(pairs['MC4 Connectors'].unitPrice, 30);
});

test('a missing input lists its line (never guessed): no structure type, no strings, no AC length, single-phase, no PV', async () => {
  const pb = await seed();
  const missing = byName((await build(pb, { ...fullInput(pb), structureType: undefined, modulesPerString: undefined, acLengthM: undefined, dcProtectionPrice: undefined })).lines);
  assert.match(missing['DC Protection / Combiner'].flag, /DC protection \/ combiner price/);
  assert.match(missing['Mounting Structure'].flag, /Choose the mounting structure type/);
  assert.equal(missing['Mounting Structure'].total, null);
  assert.match(missing['MC4 Connectors'].flag, /modules per string/);
  assert.match(missing['AC Cable'].flag, /AC cable route length/);
  assert.ok(missing['AC Circuit Breaker'].total > 0, 'the breaker needs only the inverter rating');
  const single = byName((await build(pb, { ...fullInput(pb), acPhases: 1 })).lines);
  for (const c of ['AC Cable', 'AC Circuit Breaker']) assert.match(single[c].flag, /Single-phase inverter: the AC cable and breaker tables cover three-phase 400 V circuits only/, c);
  const noPv = await build(pb, { ...fullInput(pb), pvModuleKey: null, pvModuleQty: null });
  const names = noPv.lines.map(l => l.component);
  for (const c of ['Solar PV Modules', 'DC Solar Cable', 'Mounting Structure', 'MC4 Connectors', 'DC Circuit Breaker', 'DC Protection / Combiner', 'Earthing', 'Accessories']) assert.ok(!names.includes(c), `${c} is not relevant without PV`);
  const N = byName(noPv.lines);
  assert.match(N.Installation.flag, /No PV array/);
  assert.ok(N['AC Circuit Breaker'].total > 0, 'the inverter AC side is still sized');
  assert.equal(noPv.kWp, null);
});

test('supplier comparison on the new lines: best price by default; changing the supplier re-prices the line and the total', async () => {
  const pb = await seed();
  const auto = await build(pb, fullInput(pb));
  const dc = byName(auto.lines)['DC Solar Cable'];
  assert.equal(dc.supplierComparison.status, 'best');
  assert.equal(dc.supplierComparison.selected.supplierCode, 'SUP-0002');
  assert.deepEqual(dc.supplierComparison.offers.map(o => [o.supplierCode, o.unitPrice]), [['SUP-0002', 52], ['SUP-0001', 55]]);
  const chosen = await build(pb, fullInput(pb), { supplierSelections: new Map([['DC Solar Cable', { supplier: pb.supA._id, supplierCode: 'SUP-0001', materialItemKey: pb.dc4.key }]]) });
  const dc2 = byName(chosen.lines)['DC Solar Cable'];
  assert.equal(dc2.unitPrice, 55);
  assert.equal(dc2.total, dc2.qty * 55);
  assert.equal(dc2.supplierComparison.selection.supplierCode, 'SUP-0001');
  assert.equal(Math.round((chosen.boqTotal - auto.boqTotal) * 100) / 100, dc2.qty * 3);
});

test('engineer lines: a line named like an automatic one replaces it (no duplicates); other engineer lines are added; open lines are completed on the BOQ tab', async () => {
  const pb = await seed();
  const built = await build(pb, {
    ...fullInput(pb),
    balanceOfSystem: [
      { component: 'Installation & Testing', unit: 'lot', qty: 1, unitPrice: 15000 },
      { component: 'Mounting Structure (galvanised)', unit: 'lot', qty: 1, unitPrice: 9000 },
      { component: 'Civil works', unit: 'lot', qty: 1, unitPrice: 4000 },
    ],
  }, {
    manualOverrides: { 'DC Circuit Breaker': { qty: 2, unitPrice: 1750 } },
  });
  const names = built.lines.map(l => l.component);
  assert.ok(!names.includes('Installation') && names.includes('Installation & Testing'));
  assert.ok(!names.includes('Mounting Structure') && names.includes('Mounting Structure (galvanised)'));
  assert.ok(names.includes('Civil works'));
  assert.deepEqual(built.engineeringResult.balanceOfSystem.replacedByEngineer.sort(), ['Installation', 'Mounting Structure']);
  const L = byName(built.lines);
  assert.equal(L['DC Circuit Breaker'].total, 3500);
  assert.equal(L['DC Circuit Breaker'].flag, null, 'a completed open line loses its flag');
  assert.deepEqual(built.engineeringResult.balanceOfSystem.openLines, []);
  await assert.rejects(() => build(pb, { ...fullInput(pb), balanceOfSystem: [{ component: 'Lithium Battery', unit: 'pcs', qty: 1, unitPrice: 1 }] }), /listed twice/);
});

test('revision: priced by the standard stack, exported (XLSX/CSV) with every line, ERP budget groups; open lines stay unpriced (they block Won until completed)', async () => {
  const pb = await seed();
  const customer = await User.create({ name: 'Hybrid Villa', email: `hv.${Date.now()}@reservia.test`, password: 'x', type: 'online' });
  const project = await CommercialProject.create({ projectCode: 'HYB-000777', name: 'Hybrid Villa', customer: customer._id, country: 'Egypt', region: REGION, category: 'Hybrid', dealNumber: 'DEAL-2026-777' });
  const revision = await revisionService.createRevision(project._id, fullInput(pb), {});
  assert.equal(revision.boqLines.length, 17, '17 lines: the On-Grid and Off-Grid items of this configuration (21 before, minus 5 placeholders, plus DC protection / combiner)');
  const costed = revision.boqLines.reduce((s, l) => s + (l.total || 0), 0);
  assert.ok(revision.pricing.netExclVat > costed, 'markup and category addition on top of the cost');
  assert.equal(Math.round(revision.pricing.cogs), Math.round(costed));
  // Exports carry every line.
  const csv = await boqExport.buildCsv(revision._id, { roles: ['md'] });
  const text = typeof csv === 'string' ? csv : csv.body || csv.csv || String(csv.buffer || '');
  for (const c of ['DC Protection / Combiner', 'DC Solar Cable', 'AC Distribution Board', 'Installation', 'Lithium Battery']) assert.ok(text.includes(c), `CSV has ${c}`);
  const xlsx = await boqExport.buildXlsx(revision._id, { roles: ['md'] });
  assert.ok((xlsx.buffer || xlsx).length > 1000);
  // ERP budget groups for the Hybrid components.
  const budget = handoff.erpBudgetFromRevision({ ...revision.toObject(), boqLines: revision.boqLines.map(l => ({ ...l.toObject?.() ?? l, total: l.total ?? 0 })) });
  const codes = Object.fromEntries(budget.lines.map(l => [l.costCode, l.budgetEgp]));
  assert.ok(codes['EQ-01'] >= 85000 + 3 * 42000 + 20 * 6000, 'hybrid inverter, lithium battery and PV are equipment');
  assert.ok(codes['CB-01'] > 0 && codes['PR-01'] > 0 && codes['ST-01'] > 0 && codes['BS-01'] > 0);
  // Won readiness: an unpriced (open) line blocks it.
  assert.ok(revision.boqLines.some(l => l.total == null));
});

test('Hybrid covers BOTH existing structures: every On-Grid and every Off-Grid BOQ line (from the real engines) has its Hybrid counterpart; every Hybrid line maps back', async () => {
  const onGridEngine = require('../../services/commercial/onGridEngine');
  const offGridEngine = require('../../services/commercial/offGridEngine');
  const onCatalog = require('../../services/commercial/catalogData/onGridCatalog');
  const onGrid = onGridEngine.runOnGridDesign({
    kWp: 80, module: onCatalog.PV_MODULES.find(m => m.model === 'JKM475M-7RL3'), inverterCandidates: onCatalog.GRID_INVERTERS, structureType: 'Hangar Roof',
    acLengthM: 20, acPricePerMOverride: 1195, country: 'Egypt', region: REGION, siteCosts: { crew: 4, days: 5, region: 'Minya - Sohag - Assiut' },
  }, onCatalog).boq.lines.map(l => l.component);
  const offGrid = offGridEngine.runOffGridDesign({
    appliances: [{ qty: 10, watts: 15, hoursPerDay: 6, daytimeHours: 0 }, { qty: 1, watts: 400, hoursPerDay: 24, daytimeHours: 6 }],
    peakSunHours: 5.5, performanceFactor: 0.8, moduleWattage: 625, moduleUnitPrice: 5375, autonomyNights: 1, depthOfDischarge: 1, systemEfficiency: 0.9,
    batteryUnitVoltage: 51.2, batteryUnitAh: 314, batteryUnitPrice: 105000, simultaneityFactor: 1, safetyMargin: 0.25, inverterAcRatingW: 10000, maxPvInputW: 12000,
    inverterUnitPrice: 92000, dcCablePricePerM: 51, acLengthM: 20, acCablePricePerM: 110, mc4Pairs: 4, mc4PricePerPair: 90, dcProtectionPrice: 2500,
    mountingStructureRatePerKwp: 2200, earthingRatePerKwp: 100, miscRatePerKwp: { cableTrayPerM: 70, accessoriesPerKwp: 150 }, installationRatePerKwp: 650, transportationRatePerKwp: 500,
    contingencyRate: 0.02, profitMarginRate: 0.1, vatRate: 0.14,
  }).lineItems.map(l => l.component);
  const S = boqService.HYBRID_BOQ_STRUCTURE;
  const fromOn = new Set(Object.values(S).map(x => x.onGrid).filter(Boolean));
  const fromOff = new Set(Object.values(S).map(x => x.offGrid).filter(Boolean));
  for (const c of onGrid) assert.ok(fromOn.has(c), `On-Grid line "${c}" has a Hybrid counterpart`);
  for (const c of offGrid) assert.ok(fromOff.has(c), `Off-Grid line "${c}" has a Hybrid counterpart`);
  // A generated Hybrid BOQ contains each of them once (no duplicates of common items).
  const pb = await seed();
  const built = await build(pb, fullInput(pb));
  const hybridNames = built.lines.map(l => l.component);
  assert.equal(new Set(hybridNames).size, hybridNames.length);
  for (const c of hybridNames) assert.ok(S[c], `Hybrid line "${c}" comes from the On-Grid or Off-Grid structure`);
  const covered = new Set(hybridNames.flatMap(c => [S[c].onGrid, S[c].offGrid]).filter(Boolean));
  for (const c of offGrid) assert.ok(covered.has(c), `this Hybrid BOQ includes the Off-Grid item "${c}"`);
  for (const c of onGrid.filter(x => !['Travel & Accommodation', 'AC Cable Lugs'].includes(x))) assert.ok(covered.has(c), `this Hybrid BOQ includes the On-Grid item "${c}"`);
});
