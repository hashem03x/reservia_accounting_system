const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// DE-CR-CAT-01 Rev 03, C-03 / C-06 / C-07 and T-02: the category from the CRM lead through the Deal
// Engine to the ERP project. Needs a replica set (lead intake and the Won handover are transactions).

const DB_URI = process.env.TEST_DB_URI || 'mongodb://127.0.0.1:27017/reversia_test_category_handoff';
const maybeTest = process.env.TEST_DB_URI ? test : test.skip;

let Lead, User, CommercialProject, CommercialRevision, CommercialProposal, Project, Sector, ChartOfAccount;
let leadService, handoff, wonToErpService, dealEngineLeadService, breakdown, stageRules, leadSize;

before(async () => {
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  Lead = require('../../models/crm/leadModel');
  User = require('../../models/userModel');
  CommercialProject = require('../../models/commercial/commercialProjectModel');
  CommercialRevision = require('../../models/commercial/commercialRevisionModel');
  CommercialProposal = require('../../models/commercial/commercialProposalModel');
  Project = require('../../models/project/projectModel');
  Sector = require('../../models/project/sectorModel');
  ChartOfAccount = require('../../models/accounting/chartOfAccountModel');
  leadService = require('../../services/crm/leadService');
  handoff = require('../../services/crm/commercialHandoffService');
  wonToErpService = require('../../services/crm/wonToErpService');
  dealEngineLeadService = require('../../services/commercial/dealEngineLeadService');
  breakdown = require('../../services/commercial/categoryBreakdown');
  stageRules = require('../../utils/crm/stageRules');
  leadSize = require('../../utils/crm/leadSize');
  await Promise.all([Lead.init(), CommercialProject.init(), Project.init()]);
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

let phone = 0;
const newLead = input => {
  phone += 1;
  return leadService.intakeLead({ name: `Lead ${phone}`, phone: `0101234${String(phone).padStart(4, '0')}`, channel: 'phone', source: 'Referral', governorate: 'Cairo', ...input });
};

maybeTest('T-02: a water heating lead with no kWp saves in litres per day; kWp is never kept for it', async () => {
  const { lead } = await newLead({ category: 'Solar Water Heating', sizeValue: 6160, systemSizeKwp: 12 });
  assert.equal(lead.category, 'Solar Water Heating');
  assert.equal(lead.sizeValue, 6160);
  assert.equal(lead.systemSizeKwp, null);
  assert.equal(lead.systemType, null);
  assert.equal(leadSize.sizeLabel('new_system', lead.category), 'Approx. litres per day');
  assert.equal(leadSize.sizeMissing(lead), false);
  const edited = await leadService.updateLeadDetails(lead._id, { sizeValue: 500, systemSizeKwp: 9 });
  assert.equal(edited.sizeValue, 500);
  assert.equal(edited.systemSizeKwp, null);
});

test('the size gate reads the size of the category: lights or litres without kWp, kWp for PV as before', () => {
  const move = ctx => stageRules.evaluateStageTransition({ from: 'contacted', to: 'qualified', role: 'md', followUpAt: '2026-12-30', systemSizeKwp: null, sizeValue: null, ...ctx }).map(v => v.code);
  assert.deepEqual(move({ category: 'Solar Lighting', sizeValue: 47 }), []);
  assert.deepEqual(move({ category: 'Street Lighting', sizeValue: 47 }), []);
  assert.deepEqual(move({ category: 'Solar Lighting' }), ['SIZE_REQUIRED']);
  assert.deepEqual(move({ category: 'Off-Grid', sizeValue: 47 }), ['SIZE_REQUIRED']);
  assert.deepEqual(move({ category: null, systemSizeKwp: 10 }), []);
  // An O&M contract is about an installed PV system whatever the category.
  assert.deepEqual(move({ category: 'Solar Lighting', dealType: 'om_contract', sizeValue: 47 }), ['SIZE_REQUIRED']);
});

maybeTest('system type only (integrations, old leads) still decides the category; choosing a category keeps them in step', async () => {
  const { lead } = await newLead({ systemType: 'hybrid', systemSizeKwp: 10 });
  assert.equal(lead.category, null);
  assert.equal(handoff.sectorForLead(lead).category, 'Hybrid');
  const { categoryFilter } = require('../../utils/crm/categoryFilter');
  assert.equal(await Lead.countDocuments({ _id: lead._id, ...categoryFilter('Hybrid') }), 1);

  const lighting = await leadService.updateLeadDetails(lead._id, { category: 'Solar Lighting', sizeValue: 47 });
  assert.equal(lighting.systemType, null);
  assert.equal(lighting.systemSizeKwp, null);
  assert.equal(lighting.sizeValue, 47);
  const back = await leadService.updateLeadDetails(lead._id, { systemType: 'off_grid' });
  assert.equal(back.category, null);
  assert.equal(back.sizeValue, null);
  assert.equal(handoff.sectorForLead(back).category, 'Off-Grid');
});

maybeTest('C-03: the handoff carries category and size; the category follows the lead until the first BOQ line', async () => {
  const { lead } = await newLead({ category: 'Solar Lighting', sizeValue: 47, segment: 'factory' });
  const { project } = await handoff.ensureProjectForLead(await Lead.findById(lead._id));
  assert.equal(project.category, 'Solar Lighting');
  assert.equal(project.estimatedKwp, null);
  assert.deepEqual({ value: project.estimatedSize.value, unit: project.estimatedSize.unit }, { value: 47, unit: 'lights' });
  await Lead.updateOne({ _id: lead._id }, { $set: { commercial: { project: project._id } } });

  await leadService.updateLeadDetails(lead._id, { category: 'Solar Water Heating', sizeValue: 500 });
  let stored = await CommercialProject.findById(project._id);
  assert.equal(stored.category, 'Solar Water Heating');
  assert.equal(stored.projectCode, project.projectCode);
  assert.equal(stored.estimatedSize.unit, 'L/day');

  const revision = await CommercialRevision.create({ project: project._id, revisionNumber: 1, manualLines: [{ component: 'Tank', unit: 'pc', qty: 1 }] });
  await CommercialProject.updateOne({ _id: project._id }, { $set: { currentRevision: revision._id } });
  await assert.rejects(leadService.updateLeadDetails(lead._id, { category: 'Solar Lighting', sizeValue: 10 }), /already has BOQ lines/);
  stored = await CommercialProject.findById(project._id);
  assert.equal(stored.category, 'Solar Water Heating');
});

maybeTest('Deal Engine start: size in the category unit, optional on a basic start, never kWp for lighting', async () => {
  const crm = { channel: 'phone', source: 'Referral' };
  assert.match(dealEngineLeadService.validateCrmInput(crm).errors.join(' '), /Estimated capacity, kWp is required/);
  assert.match(dealEngineLeadService.validateCrmInput(crm, { category: 'Solar Lighting' }).errors.join(' '), /number of lights is required/);
  assert.deepEqual(dealEngineLeadService.validateCrmInput({ ...crm, startMode: 'basic' }, { category: 'Solar Lighting' }).errors, []);

  const { values } = dealEngineLeadService.validateCrmInput(crm, { category: 'Solar Lighting', estimatedSize: 47 });
  assert.equal(values.estimatedKwp, undefined);
  const user = await User.create({ name: 'MD User', email: 'md@example.com', phone: '01100000001', role: 'admin', password: 'Password123!' });
  const customer = await User.create({ name: 'Lighting Customer', phone: '01099990001', role: 'user', isOffline: true, type: 'offline' });
  const { project, lead } = await dealEngineLeadService.createProjectWithLead({
    header: { name: 'Yard lights', customer: customer._id, country: 'Egypt', region: 'Cairo', category: 'Solar Lighting' },
    crm: values, user, roles: ['md'],
  });
  assert.equal(project.estimatedKwp, null);
  assert.equal(project.estimatedSize.value, 47);
  const stored = await Lead.findById(lead._id);
  assert.equal(stored.category, 'Solar Lighting');
  assert.equal(stored.sizeValue, 47);
  assert.equal(stored.systemSizeKwp, null);
});

test('C-06: a combined project splits value by scope and counts only its PV kWp', () => {
  const rows = breakdown.summarize([
    {
      project: { category: 'On-Grid C&I', estimatedKwp: 90 },
      option: {
        pricing: { designKwp: 100, grossInclVat: 1500, grossProfit: 300 },
        scopeTotals: [
          { key: 'main', category: 'On-Grid C&I', grossInclVat: 1000, grossProfit: 200 },
          { key: 'lighting', category: 'Solar Lighting', grossInclVat: 500, grossProfit: 100 },
        ],
      },
    },
    { project: { category: 'Street Lighting', estimatedKwp: 5 }, option: { pricing: { grossInclVat: 200, grossProfit: 70 } } },
  ]);
  const byName = Object.fromEntries(rows.map(r => [r.category, r]));
  assert.deepEqual([byName['On-Grid C&I'].value, byName['On-Grid C&I'].grossProfit, byName['On-Grid C&I'].kwp, byName['On-Grid C&I'].projects], [1000, 200, 100, 1]);
  assert.deepEqual([byName['Solar Lighting'].value, byName['Solar Lighting'].grossProfit, byName['Solar Lighting'].kwp, byName['Solar Lighting'].projects], [700, 170, null, 1]);
});

maybeTest('C-07: a won lighting project with 7 manual lines reaches the ERP complete, cost 553,100, under the earlier sector name', async () => {
  await Sector.create({ name: 'Street Lighting', isActive: true });
  await ChartOfAccount.create([{ code: 'CH-RM', name: 'Raw Materials', type: 'cogs' }, { code: 'CH-LW', name: 'Labour Wages', type: 'cogs' }]);
  const line = (component, qty, unitPrice, extra = {}) => ({ lineNo: component, component, source: 'manual', unit: 'pc', qty, unitPrice, total: qty * unitPrice, ...extra });
  const lines = [
    line('Solar light', 47, 6500),
    // An extra scope's generated line goes across like a typed one.
    line('Pole', 47, 3400, { source: 'auto', scopeKey: 'lighting' }),
    line('Foundation', 47, 900),
    line('Cable and fixings', 1, 8000),
    line('Installation crew', 47, 450),
    line('Crane', 2, 4500),
    line('Trucks', 2, 3675),
    line('Spare lights', 0, 6500),
    line('Lifting by client', 1, 4000, { byClient: true, total: 0 }),
  ];
  const customer = await User.create({ name: 'ERP Customer', phone: '01099990002', role: 'user', isOffline: true, type: 'offline' });
  const project = await CommercialProject.create({ projectCode: 'SLT-T-1', name: 'Factory yard lights', customer: customer._id, country: 'Egypt', category: 'Solar Lighting', dealNumber: 'DEAL-CAT-0001', outcome: 'Won' });
  const revision = await CommercialRevision.create({ project: project._id, revisionNumber: 1, engineeringMode: 'basic', boqLines: lines, pricing: { netExclVat: 892096.77, cogs: 553100 } });
  project.currentRevision = revision._id;
  await project.save();
  await CommercialProposal.create({ revision: revision._id, project: project._id, version: 1, proposalNumber: 'DEAL-CAT-0001-P01', validUntil: new Date(Date.now() + 86400000), boqLinesSnapshot: revision.boqLines, pricingSnapshot: revision.pricing, issuedBy: customer._id });

  const { erpProject } = await wonToErpService.createErpProjectForWonDeal(project._id, { userId: customer._id });
  const erp = await Project.findById(erpProject._id).lean();
  assert.equal(erp.category, 'Solar Lighting');
  assert.equal(erp.sector, 'Street Lighting');
  assert.equal(erp.dealBoqLines.length, 8); // 7 priced lines + the by-client one; quantity 0 is not supplied
  assert.equal(erp.dealBoqLines.filter(l => !l.byClient).reduce((s, l) => s + l.totalCost, 0), 553100);
  assert.deepEqual(erp.dealBoqLines.filter(l => l.byClient).map(l => [l.component, l.totalCost]), [['Lifting by client', 0]]);
  assert.equal(erp.averageCostLines.reduce((s, l) => s + l.amount, 0), 553100);
  assert.equal(erp.boqLines.length, 0); // no catalog product is invented
  assert.equal(erp.dealBoqLines.find(l => l.component === 'Pole').scopeKey, 'lighting');

  const retry = await wonToErpService.createErpProjectForWonDeal(project._id, { userId: customer._id });
  assert.equal(retry.created, false);
});

maybeTest('the Won gate asks for Installation / Transportation lines on engineered PV only', async () => {
  const gate = async (category, engineeringMode) => {
    const customer = await User.create({ name: 'Gate', phone: `01055${String((phone += 1)).padStart(6, '0')}`, role: 'user', isOffline: true, type: 'offline' });
    const project = await CommercialProject.create({ projectCode: `G-${phone}`, name: 'Gate', customer: customer._id, country: 'Egypt', category });
    const revision = await CommercialRevision.create({
      project: project._id, revisionNumber: 1, engineeringMode, releaseStatus: 'APPROVED FOR ISSUE',
      boqLines: [{ lineNo: 1, component: 'Lights', unit: 'pc', qty: 1, unitPrice: 10, total: 10 }, { lineNo: 2, component: 'Spare', unit: 'pc', qty: 0 }],
    });
    project.currentRevision = revision._id;
    await CommercialProposal.create({ revision: revision._id, project: project._id, version: 1, proposalNumber: `G-${phone}-P01`, validUntil: new Date(Date.now() + 86400000), boqLinesSnapshot: [], pricingSnapshot: {}, issuedBy: customer._id });
    return handoff.wonReadiness(project);
  };
  assert.equal(await gate('Solar Lighting'), null);
  assert.equal(await gate('Off-Grid', 'basic'), null);
  assert.match(await gate('Off-Grid'), /no Installation line/);
});

maybeTest('an edit that re-sends the current category never moves the project; a new unit drops the old size', async () => {
  const { lead } = await newLead({ systemType: 'on_grid', systemSizeKwp: 500 });
  const customer = await User.create({ name: 'Utility', phone: '01099990003', role: 'user', isOffline: true, type: 'offline' });
  const project = await CommercialProject.create({ projectCode: 'UTL-T-1', name: 'Utility', customer: customer._id, country: 'Egypt', category: 'Utility Scale', crmLead: lead._id });
  await Lead.updateOne({ _id: lead._id }, { $set: { commercial: { project: project._id } } });
  await leadService.updateLeadDetails(lead._id, { category: 'On-Grid C&I', partnerName: 'Dealer' });
  assert.equal((await CommercialProject.findById(project._id)).category, 'Utility Scale');

  const { lead: lights } = await newLead({ category: 'Solar Lighting', sizeValue: 47 });
  const water = await leadService.updateLeadDetails(lights._id, { category: 'Solar Water Heating' });
  assert.equal(water.sizeValue, null);
});

maybeTest('leads stored as "Street Lighting" are found and exported with their size under Solar Lighting', async () => {
  const { lead } = await newLead({ category: 'Solar Lighting', sizeValue: 12 });
  await Lead.collection.updateOne({ _id: lead._id }, { $set: { category: 'Street Lighting' } });
  const { categoryFilter } = require('../../utils/crm/categoryFilter');
  assert.equal(await Lead.countDocuments({ _id: lead._id, ...categoryFilter('Solar Lighting') }), 1);
  const { buildLeadExportRows, HEADERS } = require('../../services/crm/leadExportService');
  const [row] = await buildLeadExportRows({ _id: lead._id });
  assert.deepEqual(['Category', 'Size', 'SizeUnit'].map(h => row[HEADERS.indexOf(h)]), ['Solar Lighting', 12, 'lights']);
  const edited = await leadService.updateLeadDetails(lead._id, { partnerName: 'Dealer' });
  assert.equal(edited.sizeValue, 12);
});

maybeTest('C-06: value and gross profit by category reach selling roles only, on both dashboards', async () => {
  const { getDashboard } = require('../../controller/commercial/dashboardController');
  const read = role =>
    new Promise((resolve, reject) => {
      const res = { status() { return this; }, json: body => resolve(body.data) };
      getDashboard({ commercialRoles: [role] }, res, reject);
    });
  const md = await read('md');
  const lighting = md.categories.find(c => c.category === 'Solar Lighting');
  assert.equal(typeof lighting.grossProfit, 'number');
  assert.equal(lighting.kwp, null);
  assert.ok(md.projectsByCategory.every(c => c.category !== 'Street Lighting'));
  const technical = await read('technical');
  assert.ok(technical.categories.length && technical.categories.every(c => !('value' in c) && !('grossProfit' in c)));

  const reportService = require('../../services/crm/reportService');
  const hidden = await reportService.getCategoryBlock({ ownerId: null, includeGp: false });
  assert.ok(hidden.length && hidden.every(c => !('grossProfitEgp' in c)));
  assert.ok((await reportService.getCategoryBlock({ ownerId: null, includeGp: true })).every(c => 'grossProfitEgp' in c));
});

maybeTest('B-03: a basic start needs channel and source only when it creates a lead, and never defaults them', async () => {
  const basic = dealEngineLeadService.validateCrmInput({ startMode: 'basic' }, { category: 'Solar Lighting' });
  assert.deepEqual(basic.errors, []);
  assert.deepEqual([basic.values.channel, basic.values.source], [undefined, null]);
  assert.match(dealEngineLeadService.validateCrmInput({ startMode: 'basic', channel: 'pigeon', source: 'Nowhere' }).errors.join(' '), /CRM channel.*CRM source/s);
  assert.match(dealEngineLeadService.validateCrmInput({}).errors.join(' '), /CRM channel.*CRM source/s);

  const user = await User.create({ name: 'MD Basic', email: 'md-basic@example.com', phone: '01100000002', role: 'admin', password: 'Password123!' });
  const header = customer => ({ name: 'Basic', customer: customer._id, country: 'Egypt', region: 'Cairo', category: 'Solar Lighting' });
  const fresh = await User.create({ name: 'Brand New', phone: '01099990004', role: 'user', isOffline: true, type: 'offline' });
  const counts = async () => [await CommercialProject.countDocuments(), await Lead.countDocuments()];
  const before = await counts();
  await assert.rejects(
    dealEngineLeadService.createProjectWithLead({ header: header(fresh), crm: basic.values, user, roles: ['md'] }),
    err => err.statusCode === 400 && /new customer.*channel.*source/.test(err.message)
  );
  assert.deepEqual(await counts(), before);

  const { lead } = await newLead({ category: 'Solar Lighting', sizeValue: 5 });
  const known = await User.create({ name: 'Known', phone: lead.phoneE164, role: 'user', isOffline: true, type: 'offline' });
  const linked = await dealEngineLeadService.createProjectWithLead({ header: header(known), crm: basic.values, user, roles: ['md'] });
  assert.equal(linked.mode, 'linked');
  assert.equal(linked.project.leadSource, null);
  assert.equal((await Lead.findById(lead._id)).source, 'Referral');
});

maybeTest('a category changed on the project is copied to its lead once, dropping a size in another unit', async () => {
  const Activity = require('../../models/crm/activityModel');
  const { lead } = await newLead({ systemType: 'on_grid', systemSizeKwp: 80 });
  const notes = () => Activity.countDocuments({ lead: lead._id, type: 'system' });
  const project = { crmLead: lead._id, projectCode: 'ONG-T-9', category: 'On-Grid C&I' };
  let count = await notes();
  assert.equal(await handoff.syncLeadCategoryFromProject(project), false);
  assert.equal(await notes(), count);

  const session = await mongoose.startSession();
  try {
    await session.withTransaction(() => handoff.syncLeadCategoryFromProject({ ...project, category: 'Hybrid' }, { session }));
  } finally {
    await session.endSession();
  }
  let stored = await Lead.findById(lead._id);
  assert.deepEqual([stored.category, stored.systemType, stored.systemSizeKwp], ['Hybrid', 'hybrid', 80]);
  assert.equal(await notes(), (count += 1));

  assert.equal(await handoff.syncLeadCategoryFromProject({ ...project, category: 'Street Lighting' }), true);
  stored = await Lead.findById(lead._id);
  assert.deepEqual([stored.category, stored.systemType, stored.systemSizeKwp, stored.sizeValue], ['Solar Lighting', null, null, null]);
  assert.equal(await notes(), count + 1);
});

test('CRM import: a size in the wrong column for the category is a row error both ways', async () => {
  const { validateRow } = require('../../utils/validators/import/crmLeadImportSchema');
  const errorsOf = async row => (await validateRow({ Phone: '01012345678', Channel: 'phone', ...row })).errors.map(e => e.column);
  assert.deepEqual(await errorsOf({ Category: 'On-Grid C&I', SizeValue: '47' }), ['SizeValue']);
  assert.deepEqual(await errorsOf({ Category: 'Solar Lighting', SystemSizeKwp: '10' }), ['SystemSizeKwp']);
  assert.deepEqual(await errorsOf({ Category: 'Solar Lighting', SizeValue: '47' }), []);
});
