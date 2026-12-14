const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// Deal Engine Change Request DE-CR-OPT-01 (14 Dec 2026), Part 1 section 7 - Won requires selecting
// the accepted option on a multi-option deal, and only that option feeds the ERP budget / won
// value. Same setup pattern as wonReadiness.test.js (reads/writes only - no transaction needed for
// these two exported functions).

const DB_URI = 'mongodb://127.0.0.1:27017/option_won_workflow_test';

let CommercialProject, CommercialRevision, CommercialProposal, User, wonReadiness, erpBudgetFromRevision;

before(async () => {
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  CommercialProject = require('../../models/commercial/commercialProjectModel');
  CommercialRevision = require('../../models/commercial/commercialRevisionModel');
  CommercialProposal = require('../../models/commercial/commercialProposalModel');
  ({ wonReadiness, erpBudgetFromRevision } = require('../../services/crm/commercialHandoffService'));
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  await Promise.all([CommercialProject.deleteMany({}), CommercialRevision.deleteMany({}), CommercialProposal.deleteMany({}), User.deleteMany({})]);
});

const LINES_A = [
  { lineNo: 1, component: 'PV Modules', unit: 'pcs', total: 100000, netTotal: 100000 },
  { lineNo: 2, component: 'Installation', unit: 'kWp', total: 5000, netTotal: 5000 },
  { lineNo: 3, component: 'Transportation', unit: 'lot', total: 2000, netTotal: 2000 },
];
const LINES_B = [
  { lineNo: 1, component: 'PV Modules', unit: 'pcs', total: 180000, netTotal: 180000 },
  { lineNo: 2, component: 'Installation', unit: 'kWp', total: 8000, netTotal: 8000 },
  { lineNo: 3, component: 'Transportation', unit: 'lot', total: 3000, netTotal: 3000 },
];

async function makeOptionDeal({ multiOption = true, selectedOptionKey = null } = {}) {
  const customer = await User.create({ name: 'Option Won Test Customer', email: `c${Date.now()}@test.local`, password: 'x', role: 'user', type: 'online' });
  const project = await CommercialProject.create({ projectCode: `ONG-OW${Date.now()}`, name: 'Option Won Test', customer: customer._id, country: 'Egypt', category: 'On-Grid C&I', selectedOptionKey });
  const optionA = { key: 'A', name: 'Essential', isRecommended: !multiOption, boqLines: LINES_A, pricing: { netExclVat: 107000, cogs: 100000, overheadAmt: 1000, contingencyAmt: 500, salesBonusAmt: 300, engineeringIncentiveAmt: 200 } };
  const optionB = { key: 'B', name: 'Recommended', isRecommended: true, boqLines: LINES_B, pricing: { netExclVat: 191000, cogs: 180000, overheadAmt: 1800, contingencyAmt: 900, salesBonusAmt: 500, engineeringIncentiveAmt: 300 } };
  const revision = await CommercialRevision.create({
    project: project._id, revisionNumber: 1, isCurrent: true, releaseStatus: 'APPROVED FOR ISSUE',
    boqLines: LINES_A, pricing: optionA.pricing, // legacy top-level mirror = Option A, same convention as the rest of this feature
    options: multiOption ? [optionA, optionB] : [],
    optionSetActive: multiOption,
  });
  project.currentRevision = revision._id;
  await project.save();
  await CommercialProposal.create({ revision: revision._id, project: project._id, version: 1, proposalNumber: 'DEAL-2026-900-P01', issuedAt: new Date(), validUntil: new Date(Date.now() + 30 * 86400000), boqLinesSnapshot: [], pricingSnapshot: {}, issuedBy: new mongoose.Types.ObjectId() });
  return { project, revision, optionA, optionB };
}

test('W4: a multi-option deal with no selection is blocked from Won, even though every other gate passes', async () => {
  const { project } = await makeOptionDeal({ multiOption: true, selectedOptionKey: null });
  const blocker = await wonReadiness(project);
  assert.match(blocker, /more than one option/);
  assert.match(blocker, /select the option/i);
});

test('W4: the same multi-option deal is NOT blocked once an option is selected', async () => {
  const { project } = await makeOptionDeal({ multiOption: true, selectedOptionKey: 'B' });
  const blocker = await wonReadiness(project);
  assert.equal(blocker, null);
});

test('W4: a single-option (legacy) deal is never blocked by this gate, selected or not', async () => {
  const { project } = await makeOptionDeal({ multiOption: false, selectedOptionKey: null });
  const blocker = await wonReadiness(project);
  assert.equal(blocker, null, 'single-option deals are completely unaffected by the Options feature');
});

test('erpBudgetFromRevision: defaults to Option A (the legacy mirror) when no optionKey is given - unchanged behavior for every existing caller', async () => {
  const { revision, optionA } = await makeOptionDeal({ multiOption: true, selectedOptionKey: 'A' });
  const budget = erpBudgetFromRevision(revision);
  const cogsLine = budget.lines.find(l => l.costCode === 'EQ-01');
  assert.equal(cogsLine.budgetEgp, 100000, 'Option A\'s PV Modules line, not B\'s 180,000');
});

test('erpBudgetFromRevision: reads the SELECTED option\'s own BOQ/pricing, not Option A\'s, when optionKey=B', async () => {
  const { revision, optionB } = await makeOptionDeal({ multiOption: true, selectedOptionKey: 'B' });
  const budget = erpBudgetFromRevision(revision, 'B');
  const cogsLine = budget.lines.find(l => l.costCode === 'EQ-01');
  assert.equal(cogsLine.budgetEgp, 180000, 'Option B\'s own PV Modules line (180,000), never A\'s 100,000');
  const installLine = budget.lines.find(l => l.costCode === 'SV-01');
  assert.equal(installLine.budgetEgp, 8000, 'Option B\'s own Installation line, not A\'s 5,000');
});
