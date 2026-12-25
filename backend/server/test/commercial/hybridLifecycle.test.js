const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// Hybrid as a first-class system type (30 Nov 2026, A2): CRM lead -> Deal Engine project (HYB code,
// category Hybrid) -> BOQ from the engineer's Price Book picks, sized by the approved Hybrid Sizing
// and Feasibility Rules (6 Dec 2026, rule-set version 1, hybridSizingEngine.js - a missing price is
// never 0) plus the balance of system derived with the On-Grid rules (2 Dec 2026 - see
// hybridBoqExpansion.test.js) -> Won -> ERP project (sector Hybrid, systemType hybrid). Also the CRM
// pieces: lead filter field, export column, dashboard breakdown and the edit timeline. LOCAL MongoDB
// replica set only (the ERP handover runs in a transaction) - self-skips without TEST_DB_URI.

const DB_URI = process.env.TEST_DB_URI;
const RUN = !!DB_URI;
const maybeTest = RUN ? test : test.skip;

const sendEmailPath = require.resolve('../../utils/sendEmail');
require.cache[sendEmailPath] = { id: sendEmailPath, filename: sendEmailPath, loaded: true, exports: async () => {} };

let Lead, Activity, User, MaterialItem, CommercialProject, CommercialRevision, CommercialProposal, Project, Sector, ChartOfAccount;
let handoff, revisionService, boqService, wonToErpService, leadService, reportService, leadExport, RatesConfig, ratesMatrix;

before(async () => {
  if (!RUN) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  Lead = require('../../models/crm/leadModel');
  Activity = require('../../models/crm/activityModel');
  User = require('../../models/userModel');
  MaterialItem = require('../../models/commercial/materialItemModel');
  CommercialProject = require('../../models/commercial/commercialProjectModel');
  CommercialRevision = require('../../models/commercial/commercialRevisionModel');
  CommercialProposal = require('../../models/commercial/commercialProposalModel');
  Project = require('../../models/project/projectModel');
  Sector = require('../../models/project/sectorModel');
  ChartOfAccount = require('../../models/accounting/chartOfAccountModel');
  require('../../models/inventory/productModel');
  require('../../models/categoryModel');
  require('../../models/commercial/supplierModel');
  RatesConfig = require('../../models/commercial/ratesConfigModel');
  ratesMatrix = require('../../services/commercial/ratesMatrix');
  handoff = require('../../services/crm/commercialHandoffService');
  revisionService = require('../../services/commercial/revisionService');
  boqService = require('../../services/commercial/boqService');
  wonToErpService = require('../../services/crm/wonToErpService');
  leadService = require('../../services/crm/leadService');
  reportService = require('../../services/crm/reportService');
  leadExport = require('../../services/crm/leadExportService');
  await Promise.all([Lead.init(), User.init(), MaterialItem.init(), CommercialProject.init(), CommercialRevision.init(), CommercialProposal.init(), Project.init(), Sector.init(), ChartOfAccount.init(), Activity.init()]);
});

after(async () => {
  if (!RUN) return;
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  if (!RUN) return;
  const names = (await mongoose.connection.db.listCollections().toArray()).map(c => c.name);
  await Promise.all(names.map(n => mongoose.connection.collection(n).deleteMany({})));
});

let seq = 0;
async function makeLead(fields = {}) {
  seq += 1;
  return Lead.create({
    refCode: `RSV-HYB-${seq}`, name: `Hybrid Customer ${seq}`, phoneE164: `+2010000${String(seq).padStart(5, '0')}`, channel: 'phone',
    governorate: 'Cairo', segment: 'villa', replyDueAt: new Date(), ampDeviceId: `dev-${seq}`, ...fields,
  });
}

const material = (category, brand, model, unitPrice, attrs = {}, extra = {}) =>
  MaterialItem.create({ category, brand, model, spec: '', unit: 'pcs', unitPrice, attrs, sourceWorkbook: 'test', sourceSheet: 'test', key: `${brand} | ${model} | `, ...extra });

async function priceBook() {
  // The Hybrid balance of system uses the Egypt Rates matrix (installation / transport / structure rates).
  await RatesConfig.create(ratesMatrix.referenceMatrix('Egypt'));
  return {
    inverter: await material('Hybrid Inverter', 'Deye', 'SUN-12K-SG04LP3', 85000, { ratedKw: 12 }),
    // Deal Engine Change: Hybrid Sizing and Feasibility Rules (6 Dec 2026) - ratedDischargeKw and
    // dodPct are the battery technical-data fields the sizing engine reads.
    battery: await material('Lithium Batteries', 'Pylontech', 'US5000', 42000, { voltageV: 48, capacityAh: 100, ratedDischargeKw: 5 }),
    module: await material('PV Modules', 'Jinko', 'JKM575N', 6000, { pmaxW: 575 }),
    offGridInverter: await material('Off-Grid Inverter', 'Growatt', 'SPF-5000', 30000, { ratedKw: 5 }),
    unpriced: await material('Hybrid Inverter', 'NoPrice', 'HYB-0', 0, { ratedKw: 5 }),
  };
}

// ------------------------------------------------------------------ pure mapping

test('A2: a lead\'s system type decides the Deal Engine category; without one the segment mapping is unchanged', () => {
  const { sectorForLead } = require('../../services/crm/commercialHandoffService');
  assert.deepEqual(sectorForLead({ segment: 'villa', systemType: 'hybrid' }), { category: 'Hybrid', subCategory: 'Villa / building' });
  assert.deepEqual(sectorForLead({ segment: 'farm', systemType: 'off_grid' }), { category: 'Off-Grid', subCategory: 'Farm' });
  assert.deepEqual(sectorForLead({ segment: 'oil_gas', systemType: 'on_grid' }), { category: 'On-Grid C&I', subCategory: 'O&G camp' });
  assert.equal(sectorForLead({ segment: 'farm', systemType: null }).category, 'Agriculture Pumping');
  assert.equal(sectorForLead({ segment: 'oil_gas' }).category, 'Off-Grid');
  const { CATEGORIES, systemTypeOfCategory } = require('../../utils/commercial/constants');
  assert.ok(CATEGORIES.includes('Hybrid'));
  assert.equal(systemTypeOfCategory('Hybrid'), 'hybrid');
  assert.equal(systemTypeOfCategory('On-Grid C&I'), 'on_grid');
  assert.equal(systemTypeOfCategory('Agriculture Pumping'), null);
});

test('A2: the Hybrid balance-of-system lines are a cost input - Sales cannot set them, Technical and MD can, and a form that never showed them keeps the stored ones', () => {
  const { guardPriceWrites } = require('../../utils/commercial/dealEnginePermissions');
  const stored = { hybridInverterKey: 'k', balanceOfSystem: [{ component: 'Installation', unit: 'lot', qty: 1, unitPrice: 15000 }] };
  const changed = { ...stored, balanceOfSystem: [{ component: 'Installation', unit: 'lot', qty: 1, unitPrice: 1 }] };
  assert.throws(() => guardPriceWrites(['sales'], { engineeringInput: changed, storedInput: stored }), /cost input/);
  assert.deepEqual(guardPriceWrites(['technical'], { engineeringInput: changed, storedInput: stored }).balanceOfSystem, changed.balanceOfSystem);
  // Sales recalculating with the field left out keeps the engineer's lines
  const kept = guardPriceWrites(['sales'], { engineeringInput: { hybridInverterKey: 'k', batteryQty: 3 }, storedInput: stored });
  assert.deepEqual(kept.balanceOfSystem, stored.balanceOfSystem);
});

// ------------------------------------------------------------------ BOQ rules

// Deal Engine Change: Hybrid Sizing and Feasibility Rules (approved 6 Dec 2026, rule-set version 1) -
// the engineer still picks WHICH inverter/battery/PV MODEL from the Price Book, but the QUANTITY is
// now computed by hybridSizingEngine.js from the mandatory engineering inputs, never typed.
const HYBRID_MANDATORY_INPUTS = {
  dailyEnergyKwh: 100, peakLoadKw: 15, dataSource: 'Bills', criticalLoadKw: 9, nightSharePct: 30, siteType: 'Commercial site',
  dieselPriceEgpPerLitre: 20, generatorLitresPerKwh: 0.3, generatorSizeKva: 20, availableAreaM2: 1000,
};

maybeTest('A2: the Hybrid main equipment MODEL is what the engineer picked - inverter + battery required, PV and balance-of-system optional; quantities are sized by the approved rules, never typed', async () => {
  const pb = await priceBook();
  // Hybrid Deal Engine completion (section 2-3): WITHOUT a pinned key, the system automatically
  // selects the cheapest technically valid model from the Price Book instead of refusing - this
  // fixture's only valid inverter/battery is pb.inverter/pb.battery (pb.unpriced has no usable
  // price), so omitting the key still resolves to exactly that model.
  const autoInv = await boqService.runHybrid({ engineeringInput: { ...HYBRID_MANDATORY_INPUTS, batteryKey: pb.battery.key } });
  assert.equal(autoInv.engineeringResult.inverter.key, pb.inverter.key, 'auto-selected the only valid hybrid inverter');
  assert.equal(autoInv.engineeringResult.inverter.selectionMethod, 'auto');
  const autoBat = await boqService.runHybrid({ engineeringInput: { ...HYBRID_MANDATORY_INPUTS, hybridInverterKey: pb.inverter.key } });
  assert.equal(autoBat.engineeringResult.battery.key, pb.battery.key, 'auto-selected the only valid lithium battery');
  assert.equal(autoBat.engineeringResult.battery.selectionMethod, 'auto');
  // an Off-Grid inverter is not a hybrid inverter
  await assert.rejects(() => boqService.runHybrid({ engineeringInput: { ...HYBRID_MANDATORY_INPUTS, hybridInverterKey: pb.offGridInverter.key, batteryKey: pb.battery.key } }), /not a hybrid inverter/);
  // a 0 / missing price is refused, never priced at 0
  await assert.rejects(() => boqService.runHybrid({ engineeringInput: { ...HYBRID_MANDATORY_INPUTS, hybridInverterKey: pb.unpriced.key, batteryKey: pb.battery.key } }), /no valid price/);
  // a balance-of-system line needs a real price too
  await assert.rejects(
    () => boqService.runHybrid({ engineeringInput: { ...HYBRID_MANDATORY_INPUTS, hybridInverterKey: pb.inverter.key, batteryKey: pb.battery.key, balanceOfSystem: [{ component: 'Installation', unit: 'lot', qty: 1, unitPrice: 0 }] } }),
    /unit price/
  );
  // the mandatory engineering inputs block the calculation BEFORE the picks are even checked
  await assert.rejects(() => boqService.runHybrid({ engineeringInput: { hybridInverterKey: pb.inverter.key, batteryKey: pb.battery.key } }), /Daily energy use/);

  const built = await boqService.runHybrid({
    engineeringInput: {
      ...HYBRID_MANDATORY_INPUTS, hybridInverterKey: pb.inverter.key, batteryKey: pb.battery.key, pvModuleKey: pb.module.key,
      balanceOfSystem: [{ component: 'Installation & Testing', unit: 'lot', qty: 1, unitPrice: 15000 }],
    },
    manualOverrides: {},
  });
  // criticalLoadKw 9 -> min inverter 11.25 kW -> 1 x 12kW unit. Battery: usable 9x4h=36 kWh, nameplate
  // 36/0.8=45 kWh (no dodPct on this fixture -> the 80% default), capacity 48V x100Ah=4.8 kWh/unit ->
  // ceil(45/4.8)=10 units (capacity-bound; the 5kW discharge rating only needs ceil(9/5)=2).
  // PV: daytime 70 + usable 36 = 106 kWh target / 4.75 default yield = 22.32 kWp -> ceil(22315/575)=39 modules.
  assert.deepEqual(built.lines.slice(0, 3).map(l => [l.component, l.qty, l.unitPrice, l.total, l.source]), [
    ['Hybrid Inverter', 1, 85000, 85000, 'auto'],
    ['Lithium Battery', 10, 42000, 420000, 'auto'],
    ['Solar PV Modules', 39, 6000, 234000, 'auto'],
  ]);
  // The engineer's line is kept and replaces the automatic "Installation" line (never both).
  const typed = built.lines.find(l => l.component === 'Installation & Testing');
  assert.deepEqual([typed.qty, typed.unitPrice, typed.total, typed.source], [1, 15000, 15000, 'manual']);
  assert.ok(!built.lines.some(l => l.component === 'Installation'));
  assert.equal(built.boqTotal, built.lines.reduce((s, l) => s + (l.total || 0), 0));
  assert.equal(built.kWp, 22.425); // 39 x 575 W - sized by the approved Hybrid rules, not typed.
  assert.equal(built.lines[0].materialItemKey, pb.inverter.key);
  assert.equal(built.engineeringResult.method, 'hybrid-sizing-rules-v1');
  assert.equal(built.engineeringResult.battery.totalKwh, 48); // 48V x 100Ah x 10 units / 1000
  assert.equal(built.engineeringResult.inverter.selectionMethod, 'manual', 'a pinned key is a manual selection');
  assert.equal(built.engineeringResult.battery.selectionMethod, 'manual');
  assert.equal(built.engineeringResult.inverter.totalCost, 85000);
  assert.equal(built.engineeringResult.battery.totalCost, 420000);
  assert.match(built.engineeringResult.feasibilityNote, /CAPEX/);
  assert.equal(built.engineeringResult.hybridSizing.generatorRetained, true);
  assert.equal(built.engineeringResult.hybridSizing.battery.nameplateKwh, 45);
});

// ------------------------------------------------------------------ full lifecycle

maybeTest('A2: Hybrid end to end - CRM lead -> HYB Deal Engine project -> manual BOQ revision -> Won -> ERP project typed Hybrid', async () => {
  const pb = await priceBook();
  const user = await User.create({ name: 'Hybrid MD', email: 'hyb.md@reservia.test', password: 'x', role: 'operator', type: 'online', systemMemberships: [{ system: 'COMMERCIAL', role: 'md', isActive: true }] });
  const lead = await makeLead({ systemType: 'hybrid', stage: 'proposal_sent', owner: user._id });

  // CRM -> Deal Engine
  // the real CRM stage-change sync (what moving the lead to Proposal sent runs)
  const sync = await handoff.onStageChanged(lead._id, 'site_survey', 'proposal_sent', { userId: user._id });
  assert.notEqual(sync && sync.ok, false, JSON.stringify(sync));
  const linked = await Lead.findById(lead._id).lean();
  assert.equal(linked.commercial.syncStatus, 'synced');
  const project = await CommercialProject.findById(linked.commercial.project);
  assert.equal(project.category, 'Hybrid');
  assert.match(project.projectCode, /^HYB-\d{6}$/);
  assert.equal(project.subCategory, 'Villa / building');
  // ONG / OFG numbering untouched and independent
  const { getNextProjectCode } = require('../../services/commercial/projectCodeService');
  assert.match(await getNextProjectCode('On-Grid C&I'), /^ONG-000001$/);
  assert.match(await getNextProjectCode('Off-Grid'), /^OFG-000001$/);

  // Engineering input -> BOQ -> pricing -> the Hybrid Sizing and Feasibility Rules complete the
  // feasibility gate now that CAPEX is known (quantities are computed, never typed - see the "main
  // equipment" test above for the exact arithmetic on this same inverter/battery fixture).
  const revision = await revisionService.createRevision(project._id, {
    ...HYBRID_MANDATORY_INPUTS, hybridInverterKey: pb.inverter.key, batteryKey: pb.battery.key,
    balanceOfSystem: [{ component: 'Installation & Testing', unit: 'lot', qty: 1, unitPrice: 10000 }],
  }, { userId: user._id });
  // No PV and no AC inputs: the picks and the engineer's line are priced; the balance-of-system lines
  // that need inputs (or have no rule) are listed for the engineer, unpriced - never guessed.
  assert.deepEqual(revision.boqLines.slice(0, 2).map(l => l.component), ['Hybrid Inverter', 'Lithium Battery']);
  assert.ok(revision.boqLines.some(l => l.component === 'Installation & Testing' && l.total === 10000));
  // Hybrid Inverter 1x85000 + Lithium Battery 10x42000 (same sizing as the "main equipment" test) + 10000.
  assert.equal(revision.boqLines.reduce((s, l) => s + (l.total || 0), 0), 85000 + 420000 + 10000);
  assert.ok(revision.boqLines.filter(l => l.total == null).every(l => l.flag), 'every unpriced line says what to do');
  assert.ok(revision.pricing.netExclVat > 500000, 'priced by the standard commercial stack');
  // Feasibility is now computed (the point of this feature) - type-discriminated so the frontend can
  // tell a Hybrid feasibility card from an On-Grid/Off-Grid one.
  assert.equal(revision.feasibility?.type, 'hybrid');
  assert.ok(['PASS', 'PASS WITH FLAG', 'FAIL'].includes(revision.feasibility.status));
  assert.equal(revision.feasibility.generatorRetained, true);
  assert.equal(revision.engineeringResult.method, 'hybrid-sizing-rules-v1');

  // Proposal wording
  const proposalService = require('../../services/commercial/proposalService');
  assert.match(proposalService.systemWords(project, revision).title, /^hybrid solar PV system with hybrid inverter and lithium battery storage/);

  // Won -> ERP
  await Sector.create({ name: 'Hybrid', isActive: true });
  await ChartOfAccount.create([
    { code: 'HY-RM', name: 'Raw Materials', type: 'cogs' },
    { code: 'HY-LW', name: 'Labour Wages', type: 'cogs' },
    { code: 'HY-FL', name: 'Fuel & Logistics', type: 'cogs' },
  ]);
  const fresh = await CommercialProject.findById(project._id);
  fresh.outcome = 'Won';
  fresh.currentRevision = revision._id;
  await fresh.save();
  await CommercialProposal.create({
    revision: revision._id, project: project._id, version: 1, proposalNumber: `${fresh.dealNumber}-P01`, validUntil: new Date(Date.now() + 86400000),
    boqLinesSnapshot: revision.boqLines, pricingSnapshot: revision.pricing, issuedBy: user._id,
  });
  const { erpProject } = await wonToErpService.createErpProjectForWonDeal(project._id, { userId: user._id });
  assert.equal(erpProject.systemType, 'hybrid');
  assert.equal(erpProject.sector, 'Hybrid');
  assert.match(erpProject.projectNumber, /^HYB-\d{7}$/);
  assert.equal(erpProject.crmLeadNumber, lead.refCode);
  assert.equal(await Project.countDocuments({ systemType: 'hybrid' }), 1, 'ERP projects can be listed by system type');
});

maybeTest('A2: without a "Hybrid" ERP sector the Won handover refuses clearly and creates nothing (sectors stay admin-managed)', async () => {
  const user = await User.create({ name: 'No Sector', email: 'hyb.nosector@reservia.test', password: 'x', role: 'operator', type: 'online' });
  const customer = await User.create({ name: 'Cust', phone: '01200000555', role: 'user', isOffline: true, type: 'offline' });
  const project = await CommercialProject.create({ projectCode: 'HYB-000099', name: 'Hybrid no sector', customer: customer._id, country: 'Egypt', category: 'Hybrid', dealNumber: 'DEAL-HYB-0099', outcome: 'Won' });
  const revision = await CommercialRevision.create({ project: project._id, revisionNumber: 1, pricing: { netExclVat: 50000 } });
  project.currentRevision = revision._id;
  await project.save();
  await CommercialProposal.create({ revision: revision._id, project: project._id, version: 1, proposalNumber: 'DEAL-HYB-0099-P01', validUntil: new Date(Date.now() + 86400000), boqLinesSnapshot: [], pricingSnapshot: revision.pricing, issuedBy: user._id });
  await assert.rejects(() => wonToErpService.createErpProjectForWonDeal(project._id, { userId: user._id }), /"Hybrid" is not a valid sector/);
  assert.equal(await Project.countDocuments({}), 0);
});

// ------------------------------------------------------------------ CRM

maybeTest('A2: CRM - system type is editable (timeline), exported, and broken down on the dashboard', async () => {
  const a = await makeLead({ systemType: 'hybrid', valueEgp: 500000 });
  const b = await makeLead({ systemType: 'hybrid', stage: 'won', valueEgp: 300000 });
  await makeLead({ systemType: 'on_grid', valueEgp: 100000 });
  const d = await makeLead({});

  const updated = await leadService.updateLeadDetails(d._id, { systemType: 'off_grid' }, { userId: null });
  assert.equal(updated.systemType, 'off_grid');
  const note = await Activity.findOne({ lead: d._id, type: 'system' }).lean();
  assert.match(note.body, /System type: \(empty\) -> off_grid/);

  const block = await reportService.getSystemTypeBlock({});
  const hybrid = block.find(r => r.systemType === 'hybrid');
  assert.deepEqual(hybrid, { systemType: 'hybrid', open: 1, openValueEgp: 500000, won: 1, wonValueEgp: 300000, lost: 0 });
  assert.equal(block.find(r => r.systemType === 'off_grid').open, 1);
  assert.equal(block.find(r => r.systemType === 'none').open, 0);

  // DE-CR-CAT-01 appended Category, Size, SizeUnit after SystemType, which keeps its column.
  assert.equal(leadExport.HEADERS.indexOf('SystemType'), 19, 'appended, never inserted');
  assert.deepEqual(leadExport.HEADERS.slice(19), ['SystemType', 'Category', 'Size', 'SizeUnit']);
  const rows = await leadExport.buildLeadExportRows({ _id: { $in: [a._id, b._id] } });
  assert.deepEqual(rows.map(r => r.slice(19)), [['Hybrid', 'Hybrid', '', ''], ['Hybrid', 'Hybrid', '', '']]);

  // the schema refuses an unknown type
  await assert.rejects(() => makeLead({ systemType: 'solar_thermal' }), /systemType/);
});

// DE-CR-CAT-01 C-03/C-06: with no revision the change is carried to the project; once it has BOQ
// lines the project stays as it is. Either way the timeline says so.
maybeTest('A2: changing the system type after the Deal Engine project exists never re-types the deal silently - the timeline says what happened', async () => {
  const linkedProject = async () => {
    const lead = await makeLead({ systemType: 'on_grid' });
    const { project } = await handoff.ensureProjectForLead(lead, { userId: null });
    assert.equal(project.category, 'On-Grid C&I');
    await Lead.updateOne({ _id: lead._id }, { $set: { commercial: { project: project._id } } });
    return { lead, project };
  };
  const notesOf = async lead => (await Activity.find({ lead: lead._id, type: 'system' }).lean()).map(n => n.body).join(' | ');

  const open = await linkedProject();
  await leadService.updateLeadDetails(open.lead._id, { systemType: 'hybrid' }, { userId: null });
  const moved = await CommercialProject.findById(open.project._id).lean();
  assert.equal(moved.category, 'Hybrid');
  assert.equal(moved.projectCode, open.project.projectCode);
  assert.match(await notesOf(open.lead), /moved from On-Grid C&I to Hybrid \(it keeps its number\)/);

  const priced = await linkedProject();
  const { insertedId } = await CommercialRevision.collection.insertOne({ project: priced.project._id, revisionNumber: 1, boqLines: [{ component: 'PV Modules', qty: 10 }] });
  await CommercialProject.updateOne({ _id: priced.project._id }, { $set: { currentRevision: insertedId } });
  await assert.rejects(() => leadService.updateLeadDetails(priced.lead._id, { category: 'Hybrid' }, { userId: null }), /already has BOQ lines/);
  await leadService.updateLeadDetails(priced.lead._id, { systemType: 'hybrid' }, { userId: null });
  const kept = await CommercialProject.findById(priced.project._id).lean();
  assert.equal(kept.category, 'On-Grid C&I');
  assert.equal(kept.projectCode, priced.project.projectCode);
  assert.equal(String(kept.currentRevision), String(insertedId));
  assert.match(await notesOf(priced.lead), /still On-Grid C&I.*into Hybrid/);
});
