'use strict';

const crypto = require('crypto');
const mongoose = require('mongoose');
const ApiError = require('../../utils/apiError');
const OmContract = require('../../models/commercial/commercialOmContractModel');
const CommercialProject = require('../../models/commercial/commercialProjectModel');
const CommercialRevision = require('../../models/commercial/commercialRevisionModel');
const { getNextProjectCode } = require('./projectCodeService');
const { getNextDealNumber } = require('./dealNumberService');
const { getActiveConfig } = require('./pricingConfigService');
const { markupMultiplier, methodOf } = require('./commercialPricingService');
const { optionCapacity } = require('./revisionOptions');
const sharedCustomers = require('../customer/sharedCustomerService');
const { OM_TIERS, OM_TERMS, OM_SEGMENTS, TIER_LABELS, costLine, priceContract, omSegmentFor } = require('../../utils/commercial/omPolicy');

// Developer Note Rev 01, Part A (DE-CR-OM-01, 17 Dec 2026) - O&M contracts in the Deal Engine.
//   M5 createFromProject  - "Add O&M contract" on a Won project: DEAL-xxx-OM1, OM2... The EPC
//                           project, its revisions, approvals and ERP project are only READ.
//   M6 createStandalone   - category O&M Services, code OMS-000001, any customer / site, ours or
//                           third-party (a third-party site needs a condition survey before pricing).
//   M1 createFromLead     - a CRM lead with Deal type "O&M contract" / "Service call" opens an O&M
//                           record at Request Proposal instead of a solar project.
//   M7/M8 update          - sites, tier, term, cost build -> price (cost x O&M markup, at least the
//                           minimum fee), tier price, red flags; any price change resets the approval.
//   M9 approve            - one approval on the yearly value; the MD (with a reason) when the
//                           contract value is above EGP 1.5M, GP below 15%, or a red flag (M-T6).
//   M10 issue             - only an approved, unchanged contract; PDF in omProposalPdf.js.
//   M11 markWon           - the ERP service contract: quarterly invoices in advance, visit / cleaning
//                           work orders, renewal reminder 60 days before expiry (also on the CRM lead).
//   M12 omSummary         - recurring O&M revenue, reported apart from EPC.

const CREATE_ROLES = ['md', 'commercial_director', 'bdm'];
const APPROVER_ROLES = ['md', 'commercial_director', 'bdm'];
const pad = n => String(n).padStart(2, '0');
const isoDate = d => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const parseDate = s => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d;
};
const addMonths = (d, m) => {
  const out = new Date(d.getTime());
  out.setUTCMonth(out.getUTCMonth() + m);
  return out;
};
const addDays = (d, n) => new Date(d.getTime() + n * 86400000);
const round2 = v => Math.round(v * 100) / 100;

function assertRole(roles, allowed, what) {
  if (!(roles || []).some(r => allowed.includes(r))) throw new ApiError(`${what} is for the MD, the S&C Director or the BDM.`, 403);
}

/** The O&M policy and the levers it prices with: the MD's O&M levers, else the active EPC levers (M8). */
async function pricingContext() {
  const config = await getActiveConfig();
  const policy = config.engine.om;
  const method = methodOf(config.pricingMethod);
  if (policy.levers) return { policy, levers: policy.levers, method: 'gp', leversSource: 'om' };
  return { policy, levers: config.levers, method, leversSource: 'epc' };
}

function contractKwp(contract) {
  return round2((contract.sites || []).reduce((s, x) => s + (Number(x.kwp) || 0), 0));
}

function fingerprintOf(contract) {
  const p = contract.pricing || {};
  const basis = { tier: contract.tier, termYears: contract.termYears, kwp: contractKwp(contract), yearlyFee: p.yearlyFee, yearlyCost: p.yearlyCost, lines: (contract.costLines || []).map(l => [l.type, l.qty, l.rate]) };
  return crypto.createHash('sha1').update(JSON.stringify(basis)).digest('hex');
}

async function reprice(contract) {
  const ctx = await pricingContext();
  const kwp = contractKwp(contract);
  if (!contract.tier || !contract.termYears || !(kwp > 0)) {
    contract.pricing = { incomplete: true, missing: [!contract.tier && 'tier', !contract.termYears && 'term', !(kwp > 0) && 'system size'].filter(Boolean) };
    return contract;
  }
  contract.pricing = priceContract(
    { kwp, tier: contract.tier, segment: contract.segment, termYears: contract.termYears, costLines: contract.costLines },
    { policy: ctx.policy, levers: ctx.levers, method: ctx.method, leversSource: ctx.leversSource, markupMultiplier }
  );
  if (contract.conditionSurvey?.required && !contract.conditionSurvey?.done) {
    contract.pricing.flags = [...contract.pricing.flags, { code: 'CONDITION_SURVEY_REQUIRED', message: 'A third-party system needs a condition survey before pricing.' }];
  }
  return contract;
}

function historyEntry(user, action, note = null) {
  return { at: new Date(), by: user?._id || null, byName: user?.name || null, action, note };
}

function cleanSite(raw, i) {
  const where = `Site ${i + 1}`;
  const kwp = Number(raw?.kwp);
  if (!(kwp > 0)) throw new ApiError(`${where}: the installed system size (kWp) is required - a number above 0.`, 400);
  const year = raw.commissioningYear == null || raw.commissioningYear === '' ? null : Number(raw.commissioningYear);
  if (year != null && !(Number.isInteger(year) && year >= 1990 && year <= new Date().getUTCFullYear() + 1)) throw new ApiError(`${where}: the commissioning year is not valid.`, 400);
  return {
    project: raw.project && mongoose.isValidObjectId(raw.project) ? raw.project : null,
    name: String(raw.name || where).trim().slice(0, 200),
    kwp: round2(kwp),
    inverterBrand: raw.inverterBrand ? String(raw.inverterBrand).trim().slice(0, 100) : null,
    commissioningYear: year,
    builtByReservia: !!raw.builtByReservia,
    region: raw.region ? String(raw.region).trim().slice(0, 100) : null,
  };
}

function pickTierTerm(input) {
  const out = {};
  if (input.tier !== undefined) {
    if (input.tier !== null && !OM_TIERS.includes(input.tier)) throw new ApiError(`Tier must be one of ${OM_TIERS.map(t => TIER_LABELS[t]).join(', ')}.`, 400);
    out.tier = input.tier;
  }
  if (input.termYears !== undefined) {
    const t = input.termYears === null ? null : Number(input.termYears);
    if (t !== null && !OM_TERMS.includes(t)) throw new ApiError(`Term must be ${OM_TERMS.join(', ')} years.`, 400);
    out.termYears = t;
  }
  return out;
}

/** M5 - "Add O&M contract" on a Won project. Reads the project, never writes it. */
async function createFromProject(projectId, input = {}, { user, roles }) {
  assertRole(roles, CREATE_ROLES, 'Adding an O&M contract');
  const project = await CommercialProject.findById(projectId);
  if (!project) throw new ApiError('Deal Engine project not found.', 404);
  if (project.outcome !== 'Won') throw new ApiError('"Add O&M contract" is for a Won project - for anything else add the O&M section to the offer, or open a standalone O&M project.', 400);
  if (!project.dealNumber) throw new ApiError('The project has no deal number.', 400);
  let designKwp = null;
  if (project.currentRevision) {
    const rev = await CommercialRevision.findById(project.currentRevision).lean();
    if (rev) designKwp = optionCapacity(rev).designKwp; // the accepted option (stored top level)
  }
  // The installed size: the accepted revision's design kWp, else the project's estimated capacity (L5);
  // never assumed - without either the user gives the sites.
  const installedKwp = designKwp > 0 ? designKwp : Number(project.estimatedKwp) > 0 ? Number(project.estimatedKwp) : null;
  if (!(Array.isArray(input.sites) && input.sites.length) && !installedKwp) {
    throw new ApiError('The project has no design kWp or estimated capacity - give the installed system size (sites) for the O&M contract.', 400);
  }
  const sites = Array.isArray(input.sites) && input.sites.length
    ? input.sites.map(cleanSite)
    : [cleanSite({ project: project._id, name: project.name, kwp: installedKwp, builtByReservia: true, region: project.region }, 0)];
  const session = await mongoose.startSession();
  let created;
  try {
    await session.withTransaction(async () => {
      const last = await OmContract.findOne({ parentProject: project._id }).sort({ sequence: -1 }).select('sequence').session(session).lean();
      const sequence = (last?.sequence || 0) + 1;
      const [doc] = await OmContract.create([{
        code: await getNextProjectCode('O&M Services', session),
        origin: 'project',
        dealNumber: `${project.dealNumber}-OM${sequence}`,
        parentProject: project._id,
        parentDealNumber: project.dealNumber,
        sequence,
        customer: project.customer,
        crmLead: project.crmLead || null,
        name: String(input.name || `${project.name} - O&M ${sequence}`).trim().slice(0, 200),
        sites,
        segment: OM_SEGMENTS.includes(input.segment) ? input.segment : omSegmentFor(project),
        ...pickTierTerm(input),
        startDate: parseDate(input.startDate) ? input.startDate : null,
        conditionSurvey: { required: sites.some(s => !s.builtByReservia) },
        history: [historyEntry(user, 'Created', `O&M contract added to Won project ${project.projectCode} (${project.dealNumber}); the EPC project is unchanged.`)],
        createdBy: user?._id || null,
      }], { session });
      created = doc;
    });
  } finally {
    await session.endSession();
  }
  await reprice(created);
  await created.save();
  return created;
}

/** M6 - a standalone O&M project for an existing customer (searched, never duplicated - M3). */
async function createStandalone(input = {}, { user, roles }) {
  assertRole(roles, CREATE_ROLES, 'Opening an O&M project');
  if (!input.customer || !mongoose.isValidObjectId(input.customer)) throw new ApiError('Choose the customer (search by name, phone or customer number).', 400);
  const customer = await mongoose.model('User').findOne({ _id: input.customer, role: 'user' }).select('_id name').lean();
  if (!customer) throw new ApiError('Customer not found.', 404);
  if (!Array.isArray(input.sites) || !input.sites.length) throw new ApiError('Add at least one installed system (site) with its size.', 400);
  const sites = input.sites.map(cleanSite);
  const session = await mongoose.startSession();
  let created;
  try {
    await session.withTransaction(async () => {
      const [doc] = await OmContract.create([{
        code: await getNextProjectCode('O&M Services', session),
        origin: 'standalone',
        dealNumber: await getNextDealNumber(new Date(), session),
        customer: customer._id,
        name: String(input.name || `${customer.name} - O&M`).trim().slice(0, 200),
        sites,
        segment: OM_SEGMENTS.includes(input.segment) ? input.segment : 'commercial',
        ...pickTierTerm(input),
        startDate: parseDate(input.startDate) ? input.startDate : null,
        conditionSurvey: { required: sites.some(s => !s.builtByReservia) },
        history: [historyEntry(user, 'Created', 'Standalone O&M project.')],
        createdBy: user?._id || null,
      }], { session });
      created = doc;
    });
  } finally {
    await session.endSession();
  }
  await reprice(created);
  await created.save();
  return created;
}

/**
 * M1 / M2 / M3 - the O&M record a CRM lead with Deal type "O&M contract" or "Service call" opens at
 * Request Proposal. The customer is the existing one for the lead's phone (or the one linked on the
 * lead) - never a duplicate. Idempotent: a lead already linked returns its record.
 */
async function createFromLead(lead, { userId = null } = {}) {
  const existing = await OmContract.findOne({ crmLead: lead._id });
  if (existing) return { contract: existing, created: false };
  let customerId = lead.customer || null;
  if (!customerId) {
    const phone = lead.phoneE164 ? `0${String(lead.phoneE164).slice(3)}` : null;
    const { customer } = await sharedCustomers.findOrCreateCustomer({ name: lead.name || lead.refCode, phone, email: lead.email }, { createdBy: userId });
    customerId = customer._id;
  }
  const om = lead.om || {};
  const sites = [cleanSite({ project: om.project || null, name: lead.name ? `${lead.name} - installed system` : 'Installed system', kwp: lead.systemSizeKwp, inverterBrand: om.inverterBrand, commissioningYear: om.commissioningYear, builtByReservia: !!om.builtByReservia }, 0)];
  const session = await mongoose.startSession();
  let created;
  try {
    await session.withTransaction(async () => {
      const [doc] = await OmContract.create([{
        code: await getNextProjectCode('O&M Services', session),
        origin: 'lead',
        dealNumber: await getNextDealNumber(new Date(), session),
        customer: customerId,
        crmLead: lead._id,
        name: `${lead.name || lead.refCode} - ${lead.dealType === 'service_call' ? 'service call' : 'O&M'}`.slice(0, 200),
        serviceCall: lead.dealType === 'service_call',
        sites,
        segment: omSegmentFor({ segment: lead.segment }),
        conditionSurvey: { required: sites.some(s => !s.builtByReservia) },
        history: [{ at: new Date(), by: userId, action: 'Created', note: `From CRM lead ${lead.refCode} at Request Proposal (Deal type ${lead.dealType === 'service_call' ? 'Service call' : 'O&M contract'}) - no solar project was opened.` }],
        createdBy: userId,
      }], { session });
      created = doc;
    });
  } finally {
    await session.endSession();
  }
  await reprice(created);
  await created.save();
  return { contract: created, created: true };
}

/** M7 / M8 - edit the contract; the price is recalculated and a changed price resets the approval. */
async function update(id, input = {}, { user, roles }) {
  assertRole(roles, CREATE_ROLES, 'Editing an O&M contract');
  const contract = await OmContract.findById(id);
  if (!contract) throw new ApiError('O&M contract not found.', 404);
  if (['Won', 'Lost'].includes(contract.status)) throw new ApiError(`The contract is ${contract.status} - it can no longer be edited.`, 400);
  Object.assign(contract, pickTierTerm(input));
  if (input.name !== undefined) contract.name = String(input.name || contract.name).trim().slice(0, 200);
  if (input.segment !== undefined) {
    if (!OM_SEGMENTS.includes(input.segment)) throw new ApiError(`Segment must be one of ${OM_SEGMENTS.join(', ')}.`, 400);
    contract.segment = input.segment;
  }
  if (input.startDate !== undefined) contract.startDate = input.startDate ? (parseDate(input.startDate) ? input.startDate : (() => { throw new ApiError('Start date must be a date (YYYY-MM-DD).', 400); })()) : null;
  if (input.sites !== undefined) {
    if (!Array.isArray(input.sites) || !input.sites.length) throw new ApiError('Keep at least one installed system (site).', 400);
    contract.sites = input.sites.map(cleanSite);
    contract.conditionSurvey.required = contract.sites.some(s => !s.builtByReservia);
  }
  if (input.costLines !== undefined) {
    if (!Array.isArray(input.costLines) || input.costLines.length > 100) throw new ApiError('The cost build must be a list of up to 100 lines.', 400);
    contract.costLines = input.costLines.map(costLine);
  }
  if (input.conditionSurvey && typeof input.conditionSurvey === 'object' && input.conditionSurvey.done !== undefined) {
    contract.conditionSurvey.done = !!input.conditionSurvey.done;
    contract.conditionSurvey.at = contract.conditionSurvey.done ? new Date() : null;
    contract.conditionSurvey.by = contract.conditionSurvey.done ? user?._id || null : null;
    contract.conditionSurvey.note = input.conditionSurvey.note ? String(input.conditionSurvey.note).trim().slice(0, 1000) : contract.conditionSurvey.note;
  }
  await reprice(contract);
  if (contract.approval?.fingerprint && contract.approval.fingerprint !== fingerprintOf(contract)) {
    contract.history.push(historyEntry(user, 'Approval reset', 'The price changed after approval - it must be approved again.'));
    contract.approval = { approvedBy: null, approvedByName: null, approvedRole: null, approvedAt: null, reason: null, fingerprint: null };
    contract.status = 'Draft';
  }
  contract.history.push(historyEntry(user, 'Updated'));
  await contract.save();
  return contract;
}

/** Why the contract can not be approved / issued yet (empty = it can). */
function readinessProblems(contract) {
  const p = contract.pricing || {};
  const problems = [];
  if (p.incomplete) problems.push(`Set the ${p.missing.join(', ')} first.`);
  if (contract.conditionSurvey?.required && !contract.conditionSurvey?.done) problems.push('A third-party system needs a condition survey before pricing - record it first.');
  if (!p.incomplete && !(contract.costLines || []).length) problems.push('Add the O&M cost build first.');
  return problems;
}

/** M9 - one approval for the yearly value; the MD with a reason when the price needs it (M-T6). */
async function approve(id, { reason = '' } = {}, { user, roles }) {
  assertRole(roles, APPROVER_ROLES, 'Approving an O&M contract');
  const contract = await OmContract.findById(id);
  if (!contract) throw new ApiError('O&M contract not found.', 404);
  if (contract.status !== 'Draft') throw new ApiError(`The contract is already ${contract.status}.`, 400);
  await reprice(contract);
  const problems = readinessProblems(contract);
  if (problems.length) throw new ApiError(problems.join(' '), 400);
  const p = contract.pricing;
  const note = String(reason || '').trim().slice(0, 500);
  if (p.mdRequired) {
    if (!(roles || []).includes('md')) throw new ApiError(`MD approval required: ${p.mdReasons.join('; ')}.`, 403);
    if (note.length < 5) throw new ApiError('Give the reason for approving this price (MD sign-off).', 400);
  }
  const role = (roles || []).find(r => APPROVER_ROLES.includes(r));
  contract.approval = { approvedBy: user?._id || null, approvedByName: user?.name || null, approvedRole: role, approvedAt: new Date(), reason: note || null, fingerprint: fingerprintOf(contract) };
  contract.status = 'Approved';
  contract.history.push(historyEntry(user, p.mdRequired ? 'Approved by the MD' : 'Approved', note || null));
  await contract.save();
  return contract;
}

/** M10 - issue: only an approved contract whose price has not changed since. */
async function issue(id, { user, roles }) {
  assertRole(roles, CREATE_ROLES, 'Issuing an O&M proposal');
  const contract = await OmContract.findById(id);
  if (!contract) throw new ApiError('O&M contract not found.', 404);
  if (contract.status !== 'Approved') throw new ApiError('Only an approved O&M contract can be issued - approve it first.', 400);
  await reprice(contract);
  if (contract.approval.fingerprint !== fingerprintOf(contract)) throw new ApiError('The price changed since it was approved - it must be approved again.', 409);
  contract.status = 'Issued';
  contract.issuedAt = new Date();
  contract.history.push(historyEntry(user, 'Issued'));
  await contract.save();
  return contract;
}

/**
 * M11 - the ERP service contract schedule: quarterly invoices IN ADVANCE (yearly fee / 4 at the start
 * of each quarter of the term), visit and cleaning work orders spread evenly over each year (counts
 * from the tier's scope), and the renewal reminder `renewalReminderDays` before expiry.
 */
function buildSchedule({ startDate, termYears, yearlyFee, tier }, policy) {
  const start = parseDate(startDate);
  const end = addDays(addMonths(start, termYears * 12), -1);
  const schedule = [];
  const quarterly = round2(yearlyFee / 4);
  for (let q = 0; q < termYears * 4; q++) {
    // The last quarter absorbs the rounding, so the schedule sums to exactly yearly fee x term.
    const amount = q === termYears * 4 - 1 ? round2(yearlyFee * termYears - quarterly * (termYears * 4 - 1)) : quarterly;
    schedule.push({ kind: 'invoice', dueDate: isoDate(addMonths(start, q * 3)), amountEgp: amount, label: `Quarter ${q + 1} of ${termYears * 4} (in advance)` });
  }
  const scope = policy.scope?.[tier] || {};
  for (let y = 0; y < termYears; y++) {
    const yearStart = addMonths(start, y * 12);
    for (const [kind, count] of [['visit', scope.visitsPerYear || 0], ['cleaning', scope.cleaningsPerYear || 0]]) {
      for (let i = 0; i < count; i++) {
        const offsetMonths = Math.floor(((i + 0.5) * 12) / count);
        schedule.push({ kind, dueDate: isoDate(addMonths(yearStart, offsetMonths)), label: `Year ${y + 1} ${kind} ${i + 1} of ${count}` });
      }
    }
  }
  const reminder = isoDate(addDays(end, -(policy.renewalReminderDays || 60)));
  schedule.push({ kind: 'renewal_reminder', dueDate: reminder, label: `Renewal reminder (${policy.renewalReminderDays || 60} days before expiry)` });
  schedule.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  return { startDate: isoDate(start), endDate: isoDate(end), schedule, renewalReminderAt: reminder };
}

async function markWon(id, { startDate } = {}, { user, roles }) {
  assertRole(roles, CREATE_ROLES, 'Marking an O&M contract Won');
  const contract = await OmContract.findById(id);
  if (!contract) throw new ApiError('O&M contract not found.', 404);
  if (contract.status !== 'Issued') throw new ApiError('Only an issued O&M contract can be marked Won.', 400);
  const start = startDate || contract.startDate || isoDate(new Date());
  if (!parseDate(start)) throw new ApiError('Start date must be a date (YYYY-MM-DD).', 400);
  const { policy } = await pricingContext();
  const plan = buildSchedule({ startDate: start, termYears: contract.termYears, yearlyFee: contract.pricing.yearlyFee, tier: contract.tier }, policy);
  contract.startDate = plan.startDate;
  contract.status = 'Won';
  contract.wonAt = new Date();
  contract.serviceContract = { number: `SC-${contract.code}`, startDate: plan.startDate, endDate: plan.endDate, yearlyFeeEgp: contract.pricing.yearlyFee, schedule: plan.schedule, renewalReminderAt: plan.renewalReminderAt, createdAt: new Date() };
  contract.history.push(historyEntry(user, 'Won', `Service contract SC-${contract.code}: ${plan.startDate} to ${plan.endDate}, renewal reminder ${plan.renewalReminderAt}.`));
  await contract.save();
  // The renewal reminder in the CRM: on the lead's timeline (the lead the contract came from, else the parent deal's lead).
  if (contract.crmLead) {
    // eslint-disable-next-line global-require
    const Activity = require('../../models/crm/activityModel');
    await Activity.create({ lead: contract.crmLead, type: 'system', body: `O&M contract ${contract.dealNumber} (${contract.code}) Won - service contract SC-${contract.code} runs ${plan.startDate} to ${plan.endDate}. Renewal reminder: ${plan.renewalReminderAt} (${policy.renewalReminderDays} days before expiry).`, author: user?._id || null });
  }
  return contract;
}

async function markLost(id, { reason } = {}, { user, roles }) {
  assertRole(roles, CREATE_ROLES, 'Marking an O&M contract Lost');
  const contract = await OmContract.findById(id);
  if (!contract) throw new ApiError('O&M contract not found.', 404);
  if (['Won', 'Lost'].includes(contract.status)) throw new ApiError(`The contract is already ${contract.status}.`, 400);
  const why = String(reason || '').trim().slice(0, 300);
  if (!why) throw new ApiError('Give the lost reason.', 400);
  contract.status = 'Lost';
  contract.lostAt = new Date();
  contract.lostReason = why;
  contract.history.push(historyEntry(user, 'Lost', why));
  await contract.save();
  return contract;
}

/** Renewal reminders due on or before `onDate` for Won contracts (CRM / dashboard list). */
async function renewalsDue(onDate = isoDate(new Date())) {
  return OmContract.find({ status: 'Won', 'serviceContract.renewalReminderAt': { $lte: onDate } }).select('code dealNumber name customer serviceContract.endDate serviceContract.renewalReminderAt').populate({ path: 'customer', select: 'name' }).lean();
}

/** M12 - recurring O&M revenue, reported apart from EPC revenue. */
async function omSummary() {
  const today = isoDate(new Date());
  const won = await OmContract.find({ status: 'Won' }).select('pricing.yearlyFee pricing.contractValue serviceContract.endDate').lean();
  const active = won.filter(c => !c.serviceContract?.endDate || c.serviceContract.endDate >= today);
  return {
    wonContracts: won.length,
    activeContracts: active.length,
    annualRecurringRevenueEgp: round2(active.reduce((s, c) => s + (c.pricing?.yearlyFee || 0), 0)),
    totalContractValueEgp: round2(won.reduce((s, c) => s + (c.pricing?.contractValue || 0), 0)),
    openPipeline: await OmContract.countDocuments({ status: { $in: ['Draft', 'Approved', 'Issued'] } }),
  };
}

async function list({ customer, parentProject, status } = {}) {
  const filter = {};
  if (customer && mongoose.isValidObjectId(customer)) filter.customer = customer;
  if (parentProject && mongoose.isValidObjectId(parentProject)) filter.parentProject = parentProject;
  if (status) filter.status = status;
  return OmContract.find(filter).sort({ createdAt: -1 }).limit(500).populate({ path: 'customer', select: 'name phone customerNumber' }).lean();
}

async function get(id) {
  const contract = await OmContract.findById(id).populate({ path: 'customer', select: 'name phone email customerNumber' }).populate({ path: 'parentProject', select: 'projectCode name dealNumber' });
  if (!contract) throw new ApiError('O&M contract not found.', 404);
  return contract;
}

/** M3 - a customer's installed systems (Won Deal Engine projects) to link an O&M contract to. */
async function customerProjects(customerId) {
  if (!mongoose.isValidObjectId(customerId)) throw new ApiError('Invalid customer.', 400);
  return CommercialProject.find({ customer: customerId, archived: { $ne: true } }).select('projectCode name dealNumber category outcome estimatedKwp region').sort({ createdAt: -1 }).limit(100).lean();
}

/** O&M figures are SELLING information: only the selling roles see price, cost, GP (same rule as EPC). */
function shapeForRole(contract, canSeePricing) {
  const out = typeof contract.toObject === 'function' ? contract.toObject({ virtuals: true }) : { ...contract };
  out.readiness = readinessProblems(out);
  if (canSeePricing) return out;
  delete out.pricing;
  delete out.costLines;
  if (out.serviceContract) out.serviceContract = { ...out.serviceContract, yearlyFeeEgp: undefined, schedule: (out.serviceContract.schedule || []).filter(s => s.kind !== 'invoice') };
  return out;
}

module.exports = {
  pricingContext, reprice, fingerprintOf, buildSchedule, readinessProblems,
  createFromProject, createStandalone, createFromLead, update, approve, issue, markWon, markLost,
  renewalsDue, omSummary, list, get, customerProjects, shapeForRole, contractKwp,
};
