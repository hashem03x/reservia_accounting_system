const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');
const priceAllLines = require('./priceAllLines');

// Region Management (18 Dec 2026): the complete region list with areas, distance-band transport
// (Near <= 150 km < Medium <= 400 km < Far), a yield per region, the region-change history entry,
// automatic repricing and the approval reset. MD decisions of 18 Dec 2026: the new regions are added
// alongside the original eight; the Near / Medium / Far rates start blank (the MD enters them); an
// added region uses the installation row its locations were priced on before.
// Pure parts run without a database; the end-to-end parts need the LOCAL MongoDB (TEST_DB_URI).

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

const regions = require('../../utils/commercial/regions');
const settingsLib = require('../../services/commercial/dealEngineSettings');
const ratesMatrix = require('../../services/commercial/ratesMatrix');
const { resolveSiteRates } = require('../../services/commercial/siteRates');
const { planCityTable } = require('../../scripts/migrateRegionManagement');
const { shapeProjectForRole } = require('../../utils/commercial/dealEnginePermissions');

const CAIRO = 'Cairo - 10th of Ramadan';
const ROW = (a, b, c, d, e) => [a, b, c, d, e];
const BAND_RATES = { Near: ROW(1500, 1500, 3000, 3600, 7000), Medium: ROW(4000, 4000, 7000, 8000, 16000), Far: ROW(9000, 9000, 15000, 17000, 34000) };

/** The reference (workbook) matrix as the engine sees it, optionally with band rates. */
function shapeWith(extra = {}) {
  return ratesMatrix.toEngineCatalogShape({ ...ratesMatrix.referenceMatrix('Egypt'), ...extra });
}
const settings = (engine = {}) => settingsLib.engineSettings({ engine });

// ------------------------------------------------------------------ region list and areas

test('region list: the 9 regions asked for are selectable next to the original 8 (Cairo is the existing Cairo row); 16 in all, no duplicates', () => {
  for (const r of ['Giza', 'Cairo-Alexandria Desert Road', 'Alexandria', 'North Coast', 'Suez', 'Port Said - Damietta', 'Red Sea', 'South Sinai', CAIRO]) assert.ok(regions.EGYPT_REGIONS.includes(r), r);
  for (const r of regions.LEGACY_REGIONS) assert.ok(regions.EGYPT_REGIONS.includes(r), `${r} is preserved`);
  assert.equal(regions.EGYPT_REGIONS.length, 16);
  assert.equal(new Set(regions.EGYPT_REGIONS).size, 16);
  assert.deepEqual(regions.resolveProjectRegion('Egypt', 'South Sinai'), { region: 'South Sinai' });
  assert.ok(regions.resolveProjectRegion('Egypt', 'Dahab').error, 'an area is not a region');
});

test('areas: every listed area sits in the right region; Dahab is South Sinai (not Sharqia - Ismailia); 6th of October and Sheikh Zayed are Giza at Cairo rates; no area is in two regions', () => {
  const expected = {
    Giza: ['6th of October', 'Sheikh Zayed'],
    'Cairo-Alexandria Desert Road': ['Wadi El Natrun', 'Nubaria', 'Sadat City'],
    Alexandria: ['Alexandria', 'Borg El Arab'],
    'North Coast': ['Matrouh', 'El Alamein'],
    Suez: ['Suez', 'Ain Sokhna'],
    'Port Said - Damietta': ['Port Said', 'Damietta'],
    'Red Sea': ['Hurghada', 'El Gouna', 'Marsa Alam'],
    'South Sinai': ['Sharm El Sheikh', 'Dahab'],
  };
  for (const [region, areas] of Object.entries(expected)) {
    const names = regions.regionAreas(region).map(a => a.name);
    for (const a of areas) assert.ok(names.includes(a), `${a} in ${region}`);
  }
  assert.ok(!regions.regionAreas('Sharqia - Ismailia').some(a => a.name === 'Dahab'));
  assert.equal(regions.regionDefinition('Giza').transportBasis, 'cairo');
  const owner = new Map();
  for (const r of regions.EGYPT_REGIONS) for (const a of regions.regionAreas(r)) {
    assert.ok(!owner.has(a.name.toLowerCase()), `${a.name} is in ${owner.get(a.name.toLowerCase())} and ${r}`);
    owner.set(a.name.toLowerCase(), r);
  }
  assert.deepEqual(regions.resolveProjectArea('Egypt', 'South Sinai', 'dahab'), { area: 'Dahab' });
  assert.match(regions.resolveProjectArea('Egypt', 'Sharqia - Ismailia', 'Dahab').error, /not an area of Sharqia - Ismailia/);
  assert.match(regions.resolveProjectArea('Egypt', 'North Coast', '', { required: true }).error, /Choose the area in North Coast/);
});

test('the city table and CRM governorates follow: Dahab -> South Sinai, Hurghada -> Red Sea, Alexandria -> Alexandria, 6th of October -> Giza', () => {
  const s = settings();
  assert.equal(settingsLib.regionForPlace(s, 'Dahab'), 'South Sinai');
  assert.equal(settingsLib.regionForPlace(s, 'hurghada'), 'Red Sea');
  assert.equal(settingsLib.regionForPlace(s, 'Alexandria'), 'Alexandria');
  assert.equal(settingsLib.regionForPlace(s, '6th of October'), 'Giza');
  assert.equal(regions.regionForGovernorate('South Sinai').region, 'South Sinai');
  assert.equal(regions.regionForGovernorate('Red Sea').region, 'Red Sea');
});

// ------------------------------------------------------------------ distance bands

test('distance bands: 150 km Near, 150.1 Medium, 400 Medium, 400.1 Far; the limits are configurable', () => {
  assert.equal(regions.distanceBand(0), 'Near');
  assert.equal(regions.distanceBand(150), 'Near');
  assert.equal(regions.distanceBand(150.1), 'Medium');
  assert.equal(regions.distanceBand(400), 'Medium');
  assert.equal(regions.distanceBand(400.1), 'Far');
  assert.equal(regions.distanceBand(null), null);
  assert.equal(regions.distanceBand(170, { nearMaxKm: 180, mediumMaxKm: 450 }), 'Near');
  assert.throws(() => settingsLib.validateEngine({ distanceBands: { nearMaxKm: 500 } }, settings()), /Near limit must be below the Medium limit/);
});

test('transport is priced by band, never by region name: Alexandria and Port Said - Damietta (both Medium) get the same Medium rates; Dahab and Hurghada the Far rates', () => {
  const shape = shapeWith({ transportRatesEgpByBand: BAND_RATES });
  const s = settings();
  const alex = resolveSiteRates(shape, { region: 'Alexandria', area: 'Alexandria', settings: s });
  const ps = resolveSiteRates(shape, { region: 'Port Said - Damietta', area: 'Damietta', settings: s });
  assert.equal(alex.band, 'Medium');
  assert.equal(ps.band, 'Medium');
  assert.equal(alex.transportSource, 'band');
  assert.deepEqual(alex.transportRow, BAND_RATES.Medium);
  assert.deepEqual(ps.transportRow, BAND_RATES.Medium, 'two regions, one band, one rate');
  assert.deepEqual(resolveSiteRates(shape, { region: 'South Sinai', area: 'Dahab', settings: s }).transportRow, BAND_RATES.Far);
  assert.deepEqual(resolveSiteRates(shape, { region: 'Red Sea', area: 'Hurghada', settings: s }).transportRow, BAND_RATES.Far);
  // North Coast spans two bands: the area decides.
  assert.equal(resolveSiteRates(shape, { region: 'North Coast', area: 'El Alamein', settings: s }).band, 'Medium');
  assert.equal(resolveSiteRates(shape, { region: 'North Coast', area: 'Matrouh', settings: s }).band, 'Far');
  assert.match(resolveSiteRates(shape, { region: 'North Coast', settings: s }).problem, /Choose the project's area in North Coast/);
});

test('adding an area needs no new transport configuration: a new Alexandria area at 200 km is priced at the Medium band rates', () => {
  const shape = shapeWith({ transportRatesEgpByBand: BAND_RATES });
  const next = settingsLib.validateEngine({ regionAreas: { Alexandria: [...regions.regionAreas('Alexandria'), { name: 'Kafr El Dawwar', distanceKm: 200 }] } }, settings());
  const site = resolveSiteRates(shape, { region: 'Alexandria', area: 'Kafr El Dawwar', settings: next });
  assert.equal(site.area, 'Kafr El Dawwar');
  assert.equal(site.band, 'Medium');
  assert.deepEqual(site.transportRow, BAND_RATES.Medium);
  assert.throws(() => settingsLib.validateEngine({ regionAreas: { 'Sharqia - Ismailia': [{ name: 'Zagazig', distanceKm: 85 }, { name: 'Dahab', distanceKm: 590 }] } }, settings()), /an area belongs to one region/);
  assert.throws(() => settingsLib.validateEngine({ regionAreas: { Alexandria: [{ name: 'Montaza' }] } }, settings()), /enter the road distance/);
});

test('Cairo and Giza: the Cairo transport row and no travel fares (6th of October / Sheikh Zayed at Cairo-equivalent rates)', () => {
  const shape = shapeWith({ transportRatesEgpByBand: BAND_RATES });
  const giza = resolveSiteRates(shape, { region: 'Giza', area: 'Sheikh Zayed', settings: settings() });
  assert.equal(giza.transportSource, 'cairo');
  assert.deepEqual(giza.transportRow, shape.TRANSPORT_RATES_BY_REGION[CAIRO]);
  assert.deepEqual(giza.installRow, shape.INSTALL_RATES_BY_REGION[CAIRO], 'installation at the Cairo row');
  assert.equal(giza.local, true);
  const onGrid = require('../../services/commercial/onGridEngine');
  assert.equal(onGrid.computeSiteCosts({ region: 'Giza', crew: 4, days: 3, local: giza.local }).fares, 0, 'no travel fares from Giza');
  assert.equal(onGrid.computeSiteCosts({ region: 'Red Sea', crew: 4, days: 3, local: false, fareEgp: 2500 }).fares, 10000);
});

test('before the MD enters band rates: an original region keeps its own row (no price change); an added region gives a clear message, never a zero or a borrowed rate', () => {
  const shape = shapeWith();
  const s = settings();
  const minya = resolveSiteRates(shape, { region: 'Minya - Sohag - Assiut', area: 'Minya', settings: s });
  assert.equal(minya.transportSource, 'region');
  assert.deepEqual(minya.transportRow, [6000, 6000, 9500, 11000, 22000]);
  const dahab = resolveSiteRates(shape, { region: 'South Sinai', area: 'Dahab', settings: s });
  assert.equal(dahab.transportRow, null);
  assert.match(dahab.problem, /No Far band transport rates yet/);
  // Once the band has rates, the original region with an area moves to its band.
  const withBands = resolveSiteRates(shapeWith({ transportRatesEgpByBand: BAND_RATES }), { region: 'Minya - Sohag - Assiut', area: 'Minya', settings: s });
  assert.equal(withBands.transportSource, 'band');
  assert.deepEqual(withBands.transportRow, BAND_RATES.Medium);
});

test('installation for an added region: the row its locations were priced on before, until the MD saves its own row', () => {
  const shape = shapeWith();
  assert.deepEqual(shape.INSTALL_RATES_BY_REGION.Alexandria, shape.INSTALL_RATES_BY_REGION['Damanhour - Kafr El Sheikh - Mansoura']);
  assert.equal(shape.INSTALL_SEEDED_FROM['Red Sea'], 'Qena - Luxor - Aswan');
  const ref = ratesMatrix.referenceMatrix('Egypt');
  const own = ratesMatrix.toEngineCatalogShape({ ...ref, regions: [...ref.regions, 'Red Sea'], installRatesEgpPerKwpByRegion: [...ref.installRatesEgpPerKwpByRegion, [500, 500, 480, 420, 380]], transportRatesEgpByRegion: [...ref.transportRatesEgpByRegion, []] });
  assert.deepEqual(own.INSTALL_RATES_BY_REGION['Red Sea'], [500, 500, 480, 420, 380]);
  assert.equal(own.INSTALL_SEEDED_FROM['Red Sea'], undefined);
});

test('Rates Matrix save: the original regions need their transport row; Near / Medium / Far are all-five-or-blank; an added region needs no transport row', () => {
  const ref = ratesMatrix.referenceMatrix('Egypt');
  const rows = ref.regions.map((r, i) => ({ region: r, install: ref.installRatesEgpPerKwpByRegion[i], transport: ref.transportRatesEgpByRegion[i] }));
  const body = { regions: [...rows, { region: 'South Sinai', install: [480, 480, 464, 400, 360], transport: [] }], mountingStructureRatesEgpPerKwp: ref.mountingStructureRatesEgpPerKwp, earthingRateEgpPerKwp: 100, accessoriesRateEgpPerKwp: 85, dcCableRouteMPerKwp: 8 };
  const blank = ratesMatrix.validateMatrix('Egypt', body);
  assert.deepEqual(blank.transportRatesEgpByBand, {}, 'blank bands stay blank, never zero');
  const full = ratesMatrix.validateMatrix('Egypt', { ...body, transportRatesEgpByBand: BAND_RATES, travelFareEgpByBand: { Far: 2500 } });
  assert.deepEqual(full.transportRatesEgpByBand.Far, BAND_RATES.Far);
  assert.equal(full.travelFareEgpByBand.Far, 2500);
  assert.throws(() => ratesMatrix.validateMatrix('Egypt', { ...body, transportRatesEgpByBand: { Near: [1, 2] } }), /Near band transport: enter all 5 values/);
  assert.throws(() => ratesMatrix.validateMatrix('Egypt', { ...body, regions: rows.slice(1) }), /Rates are missing for: Cairo - 10th of Ramadan/);
});

// ------------------------------------------------------------------ yield per region

test('yield: each region its own value; Cairo 1,734 preserved; Giza follows Cairo until set; editing one region never changes another', () => {
  const s = settings({ yield: { byRegion: { [CAIRO]: 1734 } } });
  assert.equal(settingsLib.resolveYield(s, CAIRO).kwhPerKwp, 1734);
  const giza = settingsLib.resolveYield(s, 'Giza');
  assert.equal(giza.kwhPerKwp, 1734);
  assert.equal(giza.followsRegion, CAIRO);
  assert.equal(settingsLib.resolveYield(s, 'Red Sea').source, 'default', 'no value invented for the Red Sea');
  const n1 = settingsLib.validateEngine({ yield: { byRegion: { 'Red Sea': 2050 } } }, s);
  assert.equal(n1.yield.byRegion[CAIRO], 1734, 'Cairo untouched');
  assert.equal(settingsLib.resolveYield(n1, 'Red Sea').kwhPerKwp, 2050);
  assert.equal(settingsLib.resolveYield(n1, 'South Sinai').kwhPerKwp, 1734, 'South Sinai untouched');
  assert.ok(n1.yield.byRegionUpdatedAt['Red Sea'], 'last updated recorded');
  assert.equal(n1.yield.byRegionUpdatedAt[CAIRO], undefined);
  const n2 = settingsLib.validateEngine({ yield: { byRegion: { Giza: 1700 } } }, n1);
  assert.equal(settingsLib.resolveYield(n2, 'Giza').kwhPerKwp, 1700, 'Giza independent once set');
  assert.equal(settingsLib.resolveYield(n2, CAIRO).kwhPerKwp, 1734);
  const n3 = settingsLib.validateEngine({ yield: { byRegion: { 'Red Sea': null } } }, n2);
  assert.equal(n3.yield.byRegion['Red Sea'], undefined, 'cleared');
  assert.equal(n3.yield.byRegion.Giza, 1700);
});

test('the Pricing Config regions table: region, areas, band, yield (own / followed / default) and last updated', () => {
  const s = settingsLib.validateEngine({ yield: { byRegion: { Alexandria: 1800 } } }, settings({ yield: { byRegion: { [CAIRO]: 1734 } } }));
  const table = settingsLib.regionTable(s);
  assert.equal(table.length, 16);
  const nc = table.find(r => r.region === 'North Coast');
  assert.deepEqual(nc.bands, ['Medium', 'Far']);
  assert.equal(table.find(r => r.region === 'Giza').bands[0], 'Cairo');
  const alex = table.find(r => r.region === 'Alexandria');
  assert.equal(alex.yield.own, 1800);
  assert.ok(alex.yield.updatedAt);
  assert.equal(table.find(r => r.region === 'Giza').yield.followsRegion, CAIRO);
});

test('migration (city table): moves only cities still on their OLD default, plus Dahab; an MD choice is kept; re-running changes nothing', () => {
  const stored = { Alexandria: 'Damanhour - Kafr El Sheikh - Mansoura', Hurghada: 'Minya - Sohag - Assiut', Dahab: 'Sharqia - Ismailia', Cairo: CAIRO };
  const { table, changes } = planCityTable(stored);
  assert.equal(table.Alexandria, 'Alexandria');
  assert.equal(table.Dahab, 'South Sinai');
  assert.equal(table.Hurghada, 'Minya - Sohag - Assiut', 'an MD-chosen value is not overwritten');
  assert.ok(changes.some(c => c.city === 'Dahab'));
  assert.equal(planCityTable(table).changes.length, 0, 'idempotent');
});

test('role shaping: a region change\'s repricing figures follow the revision rules - no selling figures without pricing access, no costs without cost access', () => {
  const entry = { at: new Date(), kind: 'region', changes: [{ field: 'region', from: CAIRO, to: 'Red Sea' }], repricing: { status: 'repriced', options: [{ key: null, before: { netExclVat: 100, cogs: 80, grossProfitPct: 0.2, transport: 2500, band: null }, after: { netExclVat: 120, cogs: 95, grossProfitPct: 0.21, transport: 17000, band: 'Far' } }] } };
  const tech = shapeProjectForRole({ editHistory: [entry] }, ['technical']).editHistory[0].repricing.options[0];
  assert.equal(tech.after.netExclVat, undefined);
  assert.equal(tech.after.band, 'Far');
  const md = shapeProjectForRole({ editHistory: [entry] }, ['md']).editHistory[0].repricing.options[0];
  assert.equal(md.after.netExclVat, 120);
  assert.equal(md.after.transport, 17000);
});

// ------------------------------------------------------------------ end to end (local DB, real HTTP routes)

let User; let CommercialProject; let CommercialRevision; let CommercialApproval; let RatesConfig; let revisionService; let pricingConfigService;
let server; let baseUrl;
before(async () => {
  if (!RUN) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  CommercialProject = require('../../models/commercial/commercialProjectModel');
  CommercialRevision = require('../../models/commercial/commercialRevisionModel');
  CommercialApproval = require('../../models/commercial/commercialApprovalModel');
  RatesConfig = require('../../models/commercial/ratesConfigModel');
  require('../../models/crm/leadModel');
  require('../../models/crm/activityModel');
  require('../../models/crm/stageHistoryModel');
  revisionService = require('../../services/commercial/revisionService');
  pricingConfigService = require('../../services/commercial/pricingConfigService');
  await Promise.all([CommercialProject.init(), User.init()]);
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/v1/commercial/projects', require('../../routes/commercial/projectRoute'));
  app.use('/api/v1/commercial/revisions', require('../../routes/commercial/revisionRoute'));
  app.use('/api/v1/commercial/approvals', require('../../routes/commercial/approvalRoute'));
  app.use('/api/v1/commercial/pricing-config', require('../../routes/commercial/pricingConfigRoute'));
  app.use(require('../../middleware/errorMiddleware'));
  server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  if (!RUN) return;
  await new Promise(resolve => server.close(resolve));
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
async function api(method, url, { user, body } = {}) {
  const res = await fetch(`${baseUrl}${url}`, { method, headers: { 'Content-Type': 'application/json', ...(user ? { 'x-test-user': String(user._id) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, body: json };
}
const REF_INPUT = { kWp: 80, pvModuleModel: 'JKM475M-7RL3', structureType: 'Hangar Roof', acLengthM: 20, acPricePerMOverride: 1195, annualConsumptionKwh: 155000 };

/** The seeded matrix again as a new version WITH Near / Medium / Far transport rates (the MD's entry). */
async function enterBandRates() {
  const active = await RatesConfig.findOne({ country: 'Egypt' }).sort({ effectiveDate: -1 }).lean();
  const { _id, createdAt, updatedAt, ...rest } = active;
  await RatesConfig.create({ ...rest, transportRatesEgpByBand: BAND_RATES, travelFareEgpByBand: { Far: 2500 }, effectiveDate: new Date(Date.now() - 1000), source: 'manual' });
}

async function projectWithApprovedRevision(t, extra = {}) {
  const customer = await User.create({ name: `Region Co ${++seq}`, phone: `0100555${String(seq).padStart(4, '0')}`, role: 'user', type: 'offline', isOffline: true });
  const project = await CommercialProject.create({ projectCode: `ONG-R${seq}`, name: 'Region test', customer: customer._id, country: 'Egypt', region: CAIRO, category: 'On-Grid C&I', subCategory: 'Factory', dealNumber: `DEAL-2026-77${String(seq).padStart(4, '0')}`, owner: t.sales._id, ...extra });
  const created = await api('POST', `/api/v1/commercial/revisions/project/${project._id}`, { user: t.tech, body: { engineeringInput: REF_INPUT } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const rev = await priceAllLines(api, t.tech, created.body.data._id);
  assert.equal((await api('PATCH', `/api/v1/commercial/approvals/${rev._id}/stage1`, { user: t.sales, body: { status: 'Approved' } })).status, 200);
  return { project, rev };
}
async function team() {
  return {
    md: await makeUser('Ahmed MD', [m('COMMERCIAL', 'md')]),
    sales: await makeUser('Sara Sales', [m('COMMERCIAL', 'sales')]),
    tech: await makeUser('Tarek Tech', [m('COMMERCIAL', 'technical')]),
  };
}
const transportOf = rev => (rev.boqLines || []).find(l => l.component === 'Transportation');

maybeTest('region change end to end: history records old -> new region and area, who, when and why; the revision is repriced at the Far band with the new region\'s yield; Stage 1 is reset; no duplicate lines; survives a reload', async () => {
  const t = await team();
  await enterBandRates();
  await pricingConfigService.updateConfig({ engine: { yield: { byRegion: { 'South Sinai': 2000 } } }, note: 'South Sinai yield' }, { userId: t.md._id });
  const { project, rev } = await projectWithApprovedRevision(t);
  const before = await CommercialRevision.findById(rev._id).lean();
  assert.equal(transportOf(before).unitPrice, 2500, 'Cairo row, 80 kWp size band 4');

  const res = await api('PATCH', `/api/v1/commercial/projects/${project._id}`, { user: t.sales, body: { region: 'South Sinai', area: 'Dahab', changeReason: 'Site is in Dahab, not Cairo' } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.match(res.body.message, /repriced for the new site/);
  assert.equal(res.body.data.region, 'South Sinai');
  assert.equal(res.body.data.area, 'Dahab');

  const after = await CommercialRevision.findById(rev._id).lean();
  assert.equal(String(after._id), String(rev._id), 'same revision');
  assert.equal(after.status, 'Calculated', 'repriced, not left with stale figures');
  assert.equal(after.stage1.status, 'Pending', 'the old Stage 1 approval is no longer valid');
  assert.equal(after.releaseStatus, 'NOT RELEASED');
  assert.equal(transportOf(after).unitPrice, BAND_RATES.Far[3], 'Far band, size band 4');
  assert.match(transportOf(after).description, /South Sinai - Dahab - Far band \(590 km from Cairo\)/);
  assert.equal(after.boqLines.length, before.boqLines.length, 'no duplicate BOQ lines');
  assert.equal(after.boqLines.filter(l => l.component === 'Transportation').length, 1);
  assert.deepEqual(after.engineeringInput, before.engineeringInput, 'engineering inputs untouched');
  assert.equal(after.regionPricing.band, 'Far');
  assert.equal(after.regionPricing.transportSource, 'band');
  assert.equal(after.feasibility.assumptions.yieldKwhPerKwp, 2000, 'the South Sinai yield');
  assert.equal(before.feasibility.assumptions.yieldKwhPerKwp, 1734, 'it was the Cairo yield');
  assert.notEqual(after.pricing.netExclVat, before.pricing.netExclVat, 'selling price refreshed');
  assert.ok((await CommercialApproval.find({ revision: rev._id, action: 'Reset' }).lean()).some(a => /Reset from Approved/.test(a.note)), 'the reset is in the approval log');

  // Persisted: read back through the API (a refresh).
  const reloaded = (await api('GET', `/api/v1/commercial/projects/${project._id}`, { user: t.md })).body.data;
  const h = reloaded.editHistory[reloaded.editHistory.length - 1];
  assert.equal(h.kind, 'region');
  assert.deepEqual(h.changes.find(c => c.field === 'region'), { field: 'region', from: CAIRO, to: 'South Sinai' });
  assert.deepEqual(h.changes.find(c => c.field === 'area'), { field: 'area', from: null, to: 'Dahab' });
  assert.equal(h.byName, 'Sara Sales');
  assert.equal(String(h.by), String(t.sales._id));
  assert.ok(h.at);
  assert.equal(h.reason, 'Site is in Dahab, not Cairo');
  assert.deepEqual(h.approvalsReset, ['STAGE1']);
  assert.equal(h.revisionReset, true);
  assert.equal(h.repricing.status, 'repriced');
  const o = h.repricing.options[0];
  assert.equal(o.before.transport, 2500);
  assert.equal(o.after.transport, BAND_RATES.Far[3]);
  assert.equal(o.after.band, 'Far');
  assert.equal(o.after.yieldKwhPerKwp, 2000);
  assert.ok(o.after.netExclVat > 0 && o.after.cogs > 0, 'the MD sees price and cost');

  // The Technical Engineer sees the change and the band, not the selling figures.
  const asTech = (await api('GET', `/api/v1/commercial/projects/${project._id}`, { user: t.tech })).body.data;
  const ht = asTech.editHistory[asTech.editHistory.length - 1];
  assert.equal(ht.repricing.options[0].after.netExclVat, undefined);
  assert.equal(ht.repricing.options[0].after.band, 'Far');
});

maybeTest('a failed update records nothing: an area outside the region (Dahab under Sharqia - Ismailia) is refused, the project and its revision are unchanged, no history entry', async () => {
  const t = await team();
  const { project, rev } = await projectWithApprovedRevision(t);
  const res = await api('PATCH', `/api/v1/commercial/projects/${project._id}`, { user: t.sales, body: { region: 'Sharqia - Ismailia', area: 'Dahab' } });
  assert.equal(res.status, 400);
  assert.match(res.body.message, /"Dahab" is not an area of Sharqia - Ismailia/);
  const p = await CommercialProject.findById(project._id).lean();
  assert.equal(p.region, CAIRO);
  assert.equal(p.editHistory.length, 0, 'no misleading history entry');
  const r = await CommercialRevision.findById(rev._id).lean();
  assert.equal(r.stage1.status, 'Approved', 'approvals untouched by a refused edit');
  // North Coast spans two bands: the area is required.
  const nc = await api('PATCH', `/api/v1/commercial/projects/${project._id}`, { user: t.sales, body: { region: 'North Coast' } });
  assert.equal(nc.status, 400);
  assert.match(nc.body.message, /Choose the area in North Coast/);
});

maybeTest('band rates not entered yet: the region change is saved and approvals reset, the repricing fails with the reason, the revision stays Draft and the history says so', async () => {
  const t = await team();
  const { project, rev } = await projectWithApprovedRevision(t);
  const res = await api('PATCH', `/api/v1/commercial/projects/${project._id}`, { user: t.sales, body: { region: 'Red Sea', area: 'Hurghada' } });
  assert.equal(res.status, 200);
  assert.match(res.body.message, /could not be repriced: No Far band transport rates yet/);
  const r = await CommercialRevision.findById(rev._id).lean();
  assert.equal(r.status, 'Draft');
  assert.match(r.invalidationReason, /automatic repricing failed/);
  assert.equal(r.stage1.status, 'Pending');
  const h = (await CommercialProject.findById(project._id).lean()).editHistory.pop();
  assert.equal(h.repricing.status, 'failed');
  assert.match(h.repricing.error, /Near \/ Medium \/ Far/);
  assert.equal(h.repricing.options[0].after, null, 'no "after" figures are claimed');
  assert.equal((await api('PATCH', `/api/v1/commercial/approvals/${rev._id}/stage1`, { user: t.sales, body: { status: 'Approved' } })).status, 400, 'no approving stale figures');
});

maybeTest('an option set is repriced option by option (A and B both at the new band); an area-only change is a region event too', async () => {
  const t = await team();
  await enterBandRates();
  const { project, rev } = await projectWithApprovedRevision(t);
  await revisionService.addOption(rev._id, { fromKey: 'A', userId: t.sales._id });
  const res = await api('PATCH', `/api/v1/commercial/projects/${project._id}`, { user: t.sales, body: { region: 'North Coast', area: 'El Alamein' } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  let r = await CommercialRevision.findById(rev._id).lean();
  for (const key of ['A', 'B']) {
    const opt = r.options.find(o => o.key === key);
    assert.equal(transportOf(opt).unitPrice, BAND_RATES.Medium[3], `option ${key} at the Medium band`);
    assert.equal(opt.regionPricing.area, 'El Alamein');
  }
  // Area only: El Alamein (Medium) -> Matrouh (Far).
  const res2 = await api('PATCH', `/api/v1/commercial/projects/${project._id}`, { user: t.sales, body: { area: 'Matrouh' } });
  assert.equal(res2.status, 200);
  r = await CommercialRevision.findById(rev._id).lean();
  for (const key of ['A', 'B']) assert.equal(transportOf(r.options.find(o => o.key === key)).unitPrice, BAND_RATES.Far[3], `option ${key} at the Far band`);
  const h = (await CommercialProject.findById(project._id).lean()).editHistory.pop();
  assert.equal(h.kind, 'region');
  assert.deepEqual(h.changes, [{ field: 'area', from: 'El Alamein', to: 'Matrouh' }]);
  assert.equal(h.repricing.options.length, 2);
});

maybeTest('a name change is an ordinary edit: no repricing, approvals kept; the form options list every region with its areas and bands', async () => {
  const t = await team();
  const { project, rev } = await projectWithApprovedRevision(t);
  const res = await api('PATCH', `/api/v1/commercial/projects/${project._id}`, { user: t.sales, body: { name: 'Renamed' } });
  assert.equal(res.status, 200);
  const h = (await CommercialProject.findById(project._id).lean()).editHistory.pop();
  assert.equal(h.kind, 'edit');
  assert.equal(h.repricing ?? null, null);
  assert.equal((await CommercialRevision.findById(rev._id).lean()).stage1.status, 'Approved');
  const opts = (await api('GET', '/api/v1/commercial/projects/form-options', { user: t.sales })).body.data;
  const ss = opts.regionDetails.find(r => r.region === 'South Sinai');
  assert.deepEqual(ss.areas.map(a => a.name), ['Sharm El Sheikh', 'Dahab']);
  assert.equal(ss.areas.find(a => a.name === 'Dahab').band, 'Far');
  assert.equal(opts.regionDetails.length, 16);
  assert.equal(JSON.stringify(opts.regionDetails).includes('kwhPerKwp'), false, 'no yields or rates in the form options');
});

maybeTest('existing projects are not repriced by the change itself: a Cairo project with no area recalculates to exactly the same transport and installation', async () => {
  const t = await team();
  const { rev } = await projectWithApprovedRevision(t);
  const before = await CommercialRevision.findById(rev._id).lean();
  const again = (await api('PATCH', `/api/v1/commercial/revisions/${rev._id}`, { user: t.md, body: { engineeringInput: REF_INPUT } })).body.data;
  assert.equal(transportOf(again).unitPrice, transportOf(before).unitPrice);
  assert.equal(again.boqLines.find(l => l.component === 'Installation').unitPrice, before.boqLines.find(l => l.component === 'Installation').unitPrice);
  assert.equal(again.pricing.netExclVat, before.pricing.netExclVat);
});

maybeTest('Pricing Config over HTTP with the payloads the Regions & yield and Rates Matrix cards send: one region at a time, areas checked, MD only', async () => {
  const t = await team();
  const SS = 'South Sinai';
  // The Regions & yield card sends ONE region's yield.
  const put = (user, engine) => api('PUT', '/api/v1/commercial/pricing-config', { user, body: { note: 'Region test', engine } });
  assert.equal((await put(t.sales, { yield: { byRegion: { [SS]: 2050 } } })).status, 403, 'a non-MD cannot change pricing configuration');
  const ok = await put(t.md, { yield: { byRegion: { [SS]: 2050 } } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  let rows = (await api('GET', '/api/v1/commercial/pricing-config', { user: t.md })).body.data.regions;
  const row = r => rows.find(x => x.region === r);
  assert.equal(row(SS).yield.own, 2050);
  assert.ok(row(SS).yield.updatedAt, 'last updated is stamped');
  assert.equal(row(CAIRO).yield.own, 1734, 'Cairo kept');
  assert.equal(row('Giza').yield.effective, 1734);
  assert.equal(row('Giza').yield.followsRegion, CAIRO);
  assert.equal(row('Red Sea').yield.own, null, 'another region is untouched');
  // Its area list: a new area with its distance; an area already in another region is refused.
  const areas = [{ name: 'Sharm El Sheikh', distanceKm: 500 }, { name: 'Dahab', distanceKm: 590 }, { name: 'Nuweiba', distanceKm: 620 }];
  assert.equal((await put(t.md, { regionAreas: { [SS]: areas } })).status, 200);
  const dup = await put(t.md, { regionAreas: { 'Red Sea': [{ name: 'Hurghada', distanceKm: 460 }, { name: 'Dahab', distanceKm: 590 }] } });
  assert.equal(dup.status, 400);
  assert.match(dup.body.message, /Dahab/);
  const noKm = await put(t.md, { regionAreas: { [SS]: [{ name: 'Taba', distanceKm: '' }] } });
  assert.equal(noKm.status, 400);
  const opts = (await api('GET', '/api/v1/commercial/projects/form-options', { user: t.sales })).body.data.regionDetails;
  assert.equal(opts.find(r => r.region === SS).areas.find(a => a.name === 'Nuweiba').band, 'Far', 'a new area falls in its band - no new rates');
  rows = (await api('GET', '/api/v1/commercial/pricing-config', { user: t.md })).body.data.regions;
  assert.equal(row(SS).yield.own, 2050, 'saving areas kept the yield');

  // The Rates Matrix card: every row back as shown (an added region with no transport row) + one band.
  const view = (await api('GET', '/api/v1/commercial/pricing-config/rates-matrix?country=Egypt', { user: t.md })).body.data;
  assert.equal(view.requiredRegions.length, 16);
  assert.equal(view.active.regions.find(r => r.region === SS).transport, null);
  assert.equal(view.active.regions.find(r => r.region === SS).installSeededFrom, 'Qena - Luxor - Aswan');
  const a = view.active;
  const body = {
    country: 'Egypt',
    regions: a.regions.map(r => ({ region: r.region, install: r.install, transport: r.transport ?? [] })),
    transportRatesEgpByBand: { Near: null, Medium: null, Far: BAND_RATES.Far },
    travelFareEgpByBand: { Near: null, Medium: null, Far: 2500 },
    mountingStructureRatesEgpPerKwp: a.mountingStructureRatesEgpPerKwp,
    earthingRateEgpPerKwp: a.earthingRateEgpPerKwp,
    accessoriesRateEgpPerKwp: a.accessoriesRateEgpPerKwp,
    dcCableRouteMPerKwp: a.dcCableRouteMPerKwp,
    acCableDeratingFactor: a.acCableDeratingFactor,
    note: 'Far band entered',
  };
  const partial = await api('POST', '/api/v1/commercial/pricing-config/rates-matrix', { user: t.md, body: { ...body, transportRatesEgpByBand: { Far: [1, 2] } } });
  assert.equal(partial.status, 400, 'a partly filled band is refused');
  const saved = await api('POST', '/api/v1/commercial/pricing-config/rates-matrix', { user: t.md, body });
  assert.ok([200, 201].includes(saved.status), JSON.stringify(saved.body));
  const after = (await api('GET', '/api/v1/commercial/pricing-config/rates-matrix?country=Egypt', { user: t.md })).body.data.active;
  assert.deepEqual(after.transportRatesEgpByBand, { Near: null, Medium: null, Far: BAND_RATES.Far });
  assert.equal(after.travelFareEgpByBand.Far, 2500);
  assert.deepEqual(after.regions.find(r => r.region === 'Sharqia - Ismailia').transport, a.regions.find(r => r.region === 'Sharqia - Ismailia').transport, 'an original region keeps its own row');
});
