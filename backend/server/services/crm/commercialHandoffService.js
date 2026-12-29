'use strict';

const ApiError = require('../../utils/apiError');
const Lead = require('../../models/crm/leadModel');
const Activity = require('../../models/crm/activityModel');
const { OM_DEAL_TYPES, categoryOfLead, usesKwp, leadSizeOf } = require('../../utils/crm/leadSize');
const categoryRegistry = require('../../utils/commercial/categoryRegistry');
const { lineStatus, STATUS, inBase } = require('../../utils/commercial/boqLineRules');
const CommercialProject = require('../../models/commercial/commercialProjectModel');
const CommercialRevision = require('../../models/commercial/commercialRevisionModel');
const CommercialProposal = require('../../models/commercial/commercialProposalModel');
const CommercialSyncEvent = require('../../models/commercial/commercialSyncEventModel');
const { getNextProjectCode } = require('../commercial/projectCodeService');
const { ensureDealIdentifiers } = require('../commercial/dealNumberService');
const { findOrCreateCustomer } = require('../customer/sharedCustomerService');
const { regionForGovernorate } = require('../../utils/commercial/regions');
const { systemTypeOfCategory } = require('../../utils/commercial/constants');
const wonToErpService = require('./wonToErpService');
const { getOptions, getOption } = require('../commercial/revisionOptions');

// Reservia - the CRM -> Commercial handoff (QA finding B5; Developer Brief 6.1; handover section 4).
//
//   Lead moves to "Proposal sent"  -> Commercial creates ONE project/deal prefilled from the lead
//                                     (customer, segment -> sector, governorate -> region, value,
//                                     size, source), with its Deal #, Proposal # and proposed ERP
//                                     project #, and returns them to the lead.
//   Lead Won                       -> the deal's outcome is Won; the cost-only ERP budget snapshot is
//                                     captured (brief 6.2, no accounting posted), AND (Won to ERP
//                                     Handover, 19 Nov 2026) a real ERP Project is created from the
//                                     Won revision - see wonToErpService.js. Still no accounting is
//                                     posted directly: the ERP project starts exactly like any other
//                                     manually-created one, governed by the ERP's own normal rules.
//   Lead Lost                      -> outcome Lost, with the lead's lost reason.
//   Lead reopened (from Lost)      -> outcome back to Open.
//
// Idempotent on the CRM lead id: a unique index on CommercialProject.crmLead means one lead can
// only ever own one project, even under concurrent triggers; every retry re-finds that project and
// just re-syncs the identifiers. Failures never block the CRM stage change - they are recorded on
// the lead (commercial.syncStatus = 'failed' + error), in the lead's timeline, and in
// CommercialSyncEvent, and can be retried from the lead page (POST /crm/leads/:id/commercial-sync).

// CRM segment -> Commercial category + sub-type (the reference build's SUBS vocabulary). Editable on
// the project afterwards like any other header field.
const SEGMENT_TO_SECTOR = {
  villa: { category: 'On-Grid C&I', subCategory: 'Villa / building' },
  compound: { category: 'On-Grid C&I', subCategory: 'Compound / commercial' },
  farm: { category: 'Agriculture Pumping', subCategory: 'Farm' },
  oil_gas: { category: 'Off-Grid', subCategory: 'O&G camp' },
  factory: { category: 'On-Grid C&I', subCategory: 'Factory' },
  services: { category: 'On-Grid C&I', subCategory: 'Office / mall / retail' },
  other: { category: 'On-Grid C&I', subCategory: null },
  unknown: { category: 'On-Grid C&I', subCategory: null },
};

const OPEN_FOR_PROPOSAL = ['proposal_sent', 'negotiation', 'won'];

function safeError(err) {
  return String((err && (err.operational || err instanceof ApiError) && err.message) || err?.message || 'Synchronization failed.').slice(0, 480);
}

function identifiersOf(project) {
  return {
    dealNumber: project.dealNumber || null,
    projectCode: project.projectCode || null,
    proposalNumber: project.proposalNumber || null,
    proposedErpProjectNumber: project.proposedErpProjectNumber || null,
  };
}

async function findLinkedProject(lead) {
  if (lead.commercial?.project) {
    const p = await CommercialProject.findById(lead.commercial.project);
    if (p) return p;
  }
  return CommercialProject.findOne({ crmLead: lead._id });
}

/** Builds the new project's header from the lead. Throws an actionable ApiError when the lead lacks what Commercial needs. */
/**
 * The Deal Engine category of a lead: the category chosen on the lead (DE-CR-CAT-01 C-03), else its
 * system type (On-Grid / Off-Grid / Hybrid), so a Hybrid lead always opens as a Hybrid (HYB) project;
 * without either the segment mapping decides, as before. The sub-type always comes from the segment.
 */
function sectorForLead(lead) {
  const bySegment = SEGMENT_TO_SECTOR[lead.segment] || SEGMENT_TO_SECTOR.unknown;
  const own = categoryOfLead(lead);
  return own ? { category: own, subCategory: bySegment.subCategory } : bySegment;
}

/** The project's size fields from the lead: estimatedKwp is the PV figure only. */
function sizeFieldsFor(lead, category) {
  const own = { ...(lead.toObject ? lead.toObject() : lead), category };
  const value = Number(leadSizeOf(own)) > 0 ? Number(leadSizeOf(own)) : null;
  const pv = usesKwp({ category });
  return {
    estimatedKwp: pv ? value : null,
    estimatedSize: value === null ? undefined : { value, unit: pv ? 'kWp' : categoryRegistry.get(category).sizeUnit },
  };
}

const hasBoqLines = revision => [revision, ...(revision?.options || [])].some(r => r?.boqLines?.length || r?.manualLines?.length);

/** C-03: the category can change until the project's first BOQ line exists. */
async function assertLeadCategoryChangeable(lead, category) {
  const project = lead.commercial?.project ? await findLinkedProject(lead) : null;
  if (!project || !project.currentRevision || categoryRegistry.canonical(project.category) === category) return;
  const revision = await CommercialRevision.findById(project.currentRevision).lean();
  if (hasBoqLines(revision)) {
    throw new ApiError(`The category cannot change: Deal Engine project ${project.projectCode} already has BOQ lines. Archive that project or open a new one.`, 400);
  }
}

/** Carries a changed lead category to its project; a project with a revision is changed on the Deal Engine. */
async function carryLeadCategory(lead, { userId = null } = {}) {
  const project = await findLinkedProject(lead);
  if (!project || project.archived) return;
  const wanted = sectorForLead(lead).category;
  if (categoryRegistry.canonical(project.category) === wanted) return;
  let body;
  if (project.currentRevision) {
    body = `The category changed, but Deal Engine project ${project.projectCode} is still ${project.category}. Change its category on the project (or duplicate it into ${wanted}).`;
  } else {
    const { estimatedKwp, estimatedSize } = sizeFieldsFor(lead, wanted);
    await CommercialProject.updateOne(
      { _id: project._id },
      {
        $set: { category: wanted, estimatedKwp, ...(estimatedSize ? { estimatedSize } : {}) },
        ...(estimatedSize ? {} : { $unset: { estimatedSize: 1 } }),
        $push: { editHistory: { at: new Date(), by: userId, byName: null, changes: [{ field: 'category', from: project.category, to: wanted }] } },
      }
    );
    body = `Deal Engine project ${project.projectCode} moved from ${project.category} to ${wanted} (it keeps its number).`;
  }
  await Activity.create({ lead: lead._id, type: 'system', body, author: userId });
}

/**
 * C-03, the other direction: a category changed on the Deal Engine project is copied to its lead. A
 * size in another unit is cleared. Never calls carryLeadCategory - the project is already right.
 * @returns {boolean} whether the lead was changed
 */
async function syncLeadCategoryFromProject(project, { userId = null, session = null } = {}) {
  const leadId = project.crmLead?._id || project.crmLead;
  if (!leadId) return false;
  await categoryRegistry.load();
  const lead = await Lead.findById(leadId).select('category systemType dealType').session(session).lean();
  const category = categoryRegistry.canonical(project.category);
  const before = lead ? categoryOfLead(lead) : null;
  if (!lead || before === category) return false;
  const unit = name => (usesKwp({ category: name, dealType: lead.dealType }) ? 'kWp' : categoryRegistry.get(name).sizeUnit);
  const set = { category, systemType: systemTypeOfCategory(category) };
  if (unit(before) !== unit(category)) Object.assign(set, { systemSizeKwp: null, sizeValue: null });
  await Lead.updateOne({ _id: leadId }, { $set: set }, { session });
  const body = `The category is now ${category}: it was changed on Deal Engine project ${project.projectCode}.${'sizeValue' in set ? ' The size was in another unit and was cleared - enter it again.' : ''}`;
  await Activity.create([{ lead: leadId, type: 'system', body, author: userId }], { session });
  return true;
}

function projectHeaderFromLead(lead, { cityRegions = null } = {}) {
  const sector = sectorForLead(lead);
  if (!lead.name || !String(lead.name).trim()) {
    throw new ApiError('The lead has no customer name - add the name on the lead, then retry the Deal Engine sync.', 400);
  }
  // Pending Fixes item 3: a one-time region choice made by the user AT Proposal sent
  // (leadService.js#changeStage) wins over every automatic mapping below - it exists specifically
  // for the governorates whose nearest-region guess is wrong for a given deal.
  if (lead.regionOverride) {
    return { category: sector.category, subCategory: sector.subCategory, country: 'Egypt', region: lead.regionOverride, regionNote: `Region chosen by the user at Proposal sent (${lead.regionOverride}).` };
  }
  // Deal Engine C26: the configured city/governorate table (attachment A3) first, then the built-in
  // governorate table (nearest region for governorates without a rates row of their own).
  const fromTable = cityRegions && lead.governorate ? Object.entries(cityRegions).find(([c]) => c.toLowerCase() === String(lead.governorate).trim().toLowerCase()) : null;
  const mapped = fromTable ? { region: fromTable[1] } : regionForGovernorate(lead.governorate);
  if (!mapped) {
    throw new ApiError(
      lead.governorate
        ? `Governorate "${lead.governorate}" has no Rates matrix region mapping - set a standard governorate on the lead, then retry.`
        : 'The lead has no governorate - set it on the lead (it decides the installation/transport Rates region), then retry the Deal Engine sync.',
      400
    );
  }
  return {
    category: sector.category,
    subCategory: sector.subCategory,
    country: 'Egypt',
    region: mapped.region,
    regionNote: mapped.nearest
      ? `Region mapped from governorate ${lead.governorate} to the nearest Rates region (${mapped.region}) - confirm the installation and transport rates.`
      : `Region mapped from governorate ${lead.governorate}.`,
  };
}

/**
 * Won to ERP Handover, Changes Required (19 Nov 2026), W1-W3 / CRM Pending Fixes item 12: why this
 * deal is not ready to be marked Won, or null when it is. Checked from the CRM side (leadService.js
 * #changeStage, via wonGateBlockerFor below) BEFORE the lead's stage actually changes - unlike the
 * sync events elsewhere in this file, this must actually BLOCK the move, not just be recorded as a
 * failed background sync while the lead quietly becomes Won anyway.
 *
 * W1: an ISSUED proposal must exist for this project.
 * W2: that proposal's revision must be the project's CURRENT revision (not a superseded one), and
 *     the current revision must still be RELEASED - a later recompute after the proposal was
 *     issued resets releaseStatus to NOT RELEASED (revisionService.js#resetSignedStages), which
 *     must re-block Won even though a proposal was issued at some point in the past.
 * W3: every BOQ line on the current revision must be priced (no null/zero total other than a
 *     genuinely free line), and the BOQ must include both an Installation and a Transportation
 *     line (the sheet's own component names - onGridEngine.js#runOnGridDesign lines 13/14) - "site
 *     costs" per the document's own wording, reusing the SAME two component names the engine
 *     itself bills under, not a new parallel concept.
 */
async function wonReadiness(project) {
  if (!project.currentRevision) return 'the deal has no revision yet - open it on the Deal Engine and calculate one.';
  const revision = await CommercialRevision.findById(project.currentRevision);
  if (!revision) return 'the deal has no revision yet - open it on the Deal Engine and calculate one.';

  const proposal = await CommercialProposal.findOne({ project: project._id }).sort({ version: -1 });
  if (!proposal) return 'no proposal has been issued yet for this deal. Issue a proposal on the Deal Engine, then mark the lead Won.';
  if (String(proposal.revision) !== String(revision._id)) {
    return 'the issued proposal is for an earlier revision of this deal. Issue a new proposal from the CURRENT revision, then mark the lead Won.';
  }
  if (revision.releaseStatus !== 'APPROVED FOR ISSUE') {
    return 'the deal is NOT RELEASED - Stage 1, Stage 2 and MD sign-off (where required) must all be Approved. Something changed since the proposal was issued and reset the approvals - re-approve the revision on the Deal Engine.';
  }

  const lines = revision.boqLines || [];
  // F-07 / LI-42: nothing to price on a line not supplied or left to the client.
  const unpriced = lines.find(l => l.total == null && ![STATUS.NOT_SUPPLIED, STATUS.BY_CLIENT, STATUS.EXCLUDED].includes(lineStatus(l)));
  if (unpriced) return `the BOQ line "${unpriced.component}" has no price yet. Price every BOQ line on the Deal Engine, then mark the lead Won.`;
  // The two site-cost lines are what the PV engines bill; a lighting, water heating or basic-mode BOQ has its own lines.
  await categoryRegistry.load();
  const engineeredPv = categoryRegistry.isPv(project.category) && revision.engineeringMode !== 'basic';
  if (engineeredPv && !lines.some(l => /^installation/i.test(l.component))) return 'the BOQ has no Installation line (a site cost). Add it on the Deal Engine, then mark the lead Won.';
  if (engineeredPv && !lines.some(l => /^transportation/i.test(l.component))) return 'the BOQ has no Transportation line (a site cost). Add it on the Deal Engine, then mark the lead Won.';

  // W4 (DE-CR-OPT-01, 14 Dec 2026, Part 1 section 7): a deal with more than one live option must
  // have the customer's accepted option recorded before it can be Won - only single/legacy-option
  // deals (the overwhelming majority, and every deal that existed before this feature) are exempt.
  if (getOptions(revision).length > 1 && !project.selectedOptionKey) {
    return 'this deal has more than one option - select the option the customer accepted on the Deal Engine project before marking the lead Won.';
  }

  return null;
}

/** Lead-side entry point for leadService.js#changeStage - null (and a no-op) when the lead has no linked deal at all, since W1-W3 only apply once a deal exists. */
async function wonGateBlockerFor(lead) {
  // Developer Note Rev 01, M1/M11: an O&M contract / service call lead is Won through its O&M record.
  if (OM_DEAL_TYPES.includes(lead.dealType)) {
    // eslint-disable-next-line global-require
    const OmContract = require('../../models/commercial/commercialOmContractModel');
    const contract = await OmContract.findOne({ crmLead: lead._id }).select('status dealNumber').lean();
    if (!contract) return 'the O&M record for this lead does not exist yet - move the lead to Request Proposal first.';
    if (!['Issued', 'Won'].includes(contract.status)) return `the O&M contract ${contract.dealNumber} is ${contract.status} - approve and issue it on the Deal Engine, then mark the lead Won.`;
    return null;
  }
  const project = await findLinkedProject(lead);
  if (!project) return null;
  // 2 Dec 2026: an archived deal is frozen (services/commercial/projectLifecycleService.js).
  if (project.archived) return `the Deal Engine deal ${project.dealNumber || project.projectCode} is archived - the MD must restore it before the lead can be marked Won.`;
  return wonReadiness(project);
}

async function recordEvent({ lead, project, event, status, error = null, replay = false, trigger, userId }) {
  await CommercialSyncEvent.create({
    lead: lead._id, leadRef: lead.refCode, project: project?._id || null, event, status, error, replay, trigger, actor: userId || null,
    identifiers: project ? identifiersOf(project) : {},
  }).catch(() => {}); // the log must never turn a successful sync into a failure
}

async function markLead(lead, project, { event, ok, error = null, userId = null, note }) {
  const prev = lead.commercial || {};
  const commercial = {
    project: project?._id || prev.project || null,
    projectCode: project?.projectCode || prev.projectCode || null,
    dealNumber: project?.dealNumber || prev.dealNumber || null,
    proposalNumber: project?.proposalNumber || prev.proposalNumber || null,
    proposedErpProjectNumber: project?.proposedErpProjectNumber || prev.proposedErpProjectNumber || null,
    erpProjectNumber: project?.erpProjectNumber || prev.erpProjectNumber || null,
    syncStatus: ok ? 'synced' : 'failed',
    lastEvent: event === 'reopen' ? prev.lastEvent || 'proposal' : event,
    lastSyncAt: new Date(),
    lastError: ok ? null : error,
    attempts: (prev.attempts || 0) + 1,
  };
  await Lead.updateOne({ _id: lead._id }, { $set: { commercial } });
  lead.commercial = commercial;
  if (note) await Activity.create({ lead: lead._id, type: 'system', body: note, author: userId || null });
  if (project) {
    await CommercialProject.updateOne(
      { _id: project._id },
      { $set: { crmSync: { status: ok ? 'synced' : 'failed', lastEvent: commercial.lastEvent, lastSyncAt: commercial.lastSyncAt, lastError: ok ? null : error } } }
    );
  }
}

/**
 * Creates (or re-finds) the Commercial project for a lead at Proposal sent. Idempotent.
 * @returns {Promise<{project, created:boolean}>}
 */
async function ensureProjectForLead(lead, { userId = null } = {}) {
  const existing = await findLinkedProject(lead);
  if (existing) {
    if (await ensureDealIdentifiers(existing)) await existing.save();
    return { project: existing, created: false };
  }

  // eslint-disable-next-line global-require
  const pricingConfigService = require('../commercial/pricingConfigService');
  // eslint-disable-next-line global-require
  const { engineSettings } = require('../commercial/dealEngineSettings');
  await categoryRegistry.load();
  const header = projectHeaderFromLead(lead, { cityRegions: engineSettings(await pricingConfigService.getActiveConfig()).cityRegions });
  const { customer } = await findOrCreateCustomer({ name: lead.name, phone: lead.phoneE164, email: lead.email }, { createdBy: userId });

  const project = new CommercialProject({
    projectCode: await getNextProjectCode(header.category),
    name: `${String(lead.name).trim()} - ${lead.refCode}`.slice(0, 200),
    customer: customer._id,
    ...header,
    currency: 'EGP',
    scope: 'Supply & Installation',
    crmLead: lead._id,
    crmLeadRef: lead.refCode,
    estimatedValueEgp: lead.valueEgp ?? null,
    ...sizeFieldsFor(lead, header.category),
    leadSource: lead.source || null,
    leadCampaign: lead.campaign || null,
    createdBy: userId,
    // Go-live section 5.4/5.8: copied from the CRM lead's own owner (leadModel.js#owner, which the
    // model auto-populates - `?._id` handles both a populated doc and a raw id). The Sales
    // Engineer who gets Stage 1 sign rights on this deal; null if the lead itself is unowned.
    owner: lead.owner?._id || lead.owner || null,
  });
  await ensureDealIdentifiers(project);
  try {
    await project.save();
    return { project, created: true };
  } catch (err) {
    if (err?.code === 11000 && err.keyPattern?.crmLead) {
      // A concurrent trigger for the same lead won the race - that project is THE project.
      const winner = await CommercialProject.findOne({ crmLead: lead._id });
      if (winner) return { project: winner, created: false };
    }
    throw err;
  }
}

/**
 * Pending Fixes item 5: "Update the Deal Engine project name when the lead is renamed." The
 * project's name is built the same way as at creation (`${name} - ${refCode}`) - only the name half
 * ever changes on a rename, the ref code is immutable. A no-op (not an error) when the lead has no
 * linked project yet, or the computed name already matches.
 */
async function syncProjectNameFromLead(lead) {
  const project = await findLinkedProject(lead);
  if (!project) return null;
  // A project created in the Deal Engine (with or linked to this lead) has its own name, typed by the
  // MD/BDM - it was never built from the lead's name, so a lead rename must not overwrite it.
  if (project.crmLeadLink && project.crmLeadLink.origin === 'deal_engine') return project;
  const name = `${String(lead.name).trim()} - ${lead.refCode}`.slice(0, 200);
  if (project.name === name) return project;
  await CommercialProject.updateOne({ _id: project._id }, { $set: { name } });
  return project;
}

// Brief 3.5 - ERP budget = BOQ cost groups + site costs + overhead + contingency + incentives.
// Profit is excluded; the check (budget - (COGS + overhead + contingency + incentives)) must be 0.
// Hybrid (2 Dec 2026): its inverter and battery are equipment; battery rack, battery cable, battery
// protection, backup board/changeover and energy meter fall in the existing groups.
const COST_GROUP_BY_COMPONENT = [
  [/^(pv modules|solar pv modules|solar inverters|off-grid inverter|battery bank|hybrid inverter|lithium batter|submersible water pump|pump motor|pump inverter)/i, ['EQ-01', 'Equipment']],
  [/(mounting structure|battery rack)/i, ['ST-01', 'Mounting structures']],
  [/(dc solar cable|dc cables|battery dc cable|ac cable|cable tray|mc4|drop cable|rising main)/i, ['CB-01', 'Cabling']],
  [/(breaker|distribution board|load board|changeover|dc protection|combiner)/i, ['PR-01', 'Protection']],
  [/(earthing|accessories|miscellaneous|energy meter)/i, ['BS-01', 'Balance of system']],
  [/^installation/i, ['SV-01', 'Installation, testing and commissioning']],
  [/^transportation/i, ['SV-02', 'Transportation']],
  [/^travel/i, ['SV-03', 'Travel, hotels and accommodation']],
  [/personnel/i, ['SV-04', 'Site personnel allowance']],
];

/**
 * `optionKey`: which option's BOQ/pricing feeds the budget (DE-CR-OPT-01, 14 Dec 2026, Part 1
 * section 7 - "only the selected option's actual COGS, not the combined COGS of all options").
 * Defaults to 'A', which `revisionOptions.getOption` resolves to the revision's own top-level
 * fields on every single/legacy-option revision - so every existing caller that never passes
 * `optionKey` gets the exact same result as before this parameter existed.
 */
function erpBudgetFromRevision(revision, optionKey = 'A') {
  const option = getOption(revision, optionKey) || revision;
  const buckets = new Map();
  const add = (code, label, amount) => {
    const b = buckets.get(code) || { costCode: code, line: label, budgetEgp: 0 };
    b.budgetEgp += amount || 0;
    buckets.set(code, b);
  };
  for (const l of (option.boqLines || []).filter(inBase)) {
    const hit = COST_GROUP_BY_COMPONENT.find(([rx]) => rx.test(l.component));
    const [code, label] = hit ? hit[1] : ['AD-01', 'Utility adders / other'];
    add(code, label, l.total);
  }
  const p = option.pricing;
  add('OV-01', 'Overhead allocation', p.overheadAmt);
  add('OV-02', 'Contingency', p.contingencyAmt);
  add('IN-01', 'Sales bonus', p.salesBonusAmt);
  add('IN-02', 'Engineering incentive', p.engineeringIncentiveAmt);
  const lines = [...buckets.values()].map(b => ({ ...b, budgetEgp: Math.round(b.budgetEgp * 100) / 100 }));
  const total = lines.reduce((s, l) => s + l.budgetEgp, 0);
  const check = Math.round(total - (p.cogs + p.overheadAmt + p.contingencyAmt + p.salesBonusAmt + p.engineeringIncentiveAmt));
  return { lines, totalBudgetEgp: Math.round(total * 100) / 100, check, capturedAt: new Date(), revision: revision._id };
}

async function applyOutcome(project, event, lead) {
  const set = {};
  if (event === 'won') {
    set.outcome = 'Won';
    set.outcomeAt = new Date();
    set.lostReason = null;
    const revision = project.currentRevision ? await CommercialRevision.findById(project.currentRevision) : null;
    const options = revision ? getOptions(revision) : [];
    const multiOption = options.length > 1;
    // W4 already refused the stage change when selectedOptionKey is missing on a multi-option deal
    // (wonReadiness, above) - by the time applyOutcome runs, project.selectedOptionKey is set.
    const selectedKey = multiOption ? project.selectedOptionKey : options[0]?.key || 'A';
    const selectedOption = revision ? getOption(revision, selectedKey) : null;
    // Part 1 section 7: "only the selected option alone determines the won deal value" - a
    // multi-option deal's won value comes from the option itself; every single/legacy-option deal
    // keeps the CRM lead's own estimate exactly as before this feature (no behavior change there).
    set.wonValueEgp = multiOption && selectedOption?.pricing?.netExclVat != null ? selectedOption.pricing.netExclVat : (lead.valueEgp ?? null);
    if (revision && revision.status !== 'Draft' && selectedOption?.pricing?.cogs != null) set.erpBudget = erpBudgetFromRevision(revision, selectedKey);
  } else if (event === 'lost') {
    set.outcome = 'Lost';
    set.outcomeAt = new Date();
    set.lostReason = lead.lostReason || null;
  } else if (event === 'reopen') {
    set.outcome = 'Open';
    set.outcomeAt = null;
    set.lostReason = null;
  }
  if (Object.keys(set).length) await CommercialProject.updateOne({ _id: project._id }, { $set: set });
  return CommercialProject.findById(project._id);
}

/**
 * Runs one lead event into Commercial. Never throws for a business failure - the failure is
 * recorded and returned (`ok: false`) so the caller's stage change still succeeds.
 *
 * @param {string} leadId
 * @param {'proposal'|'won'|'lost'|'reopen'} event
 */
async function syncLeadEvent(leadId, event, { userId = null, trigger = 'stage_change' } = {}) {
  const lead = await Lead.findById(leadId);
  if (!lead) throw new ApiError('Lead not found.', 404);
  // Developer Note Rev 01, M1: "O&M contract" and "Service call" leads never open a solar project -
  // they open (and then win / lose) an O&M record.
  if (OM_DEAL_TYPES.includes(lead.dealType)) return syncOmLeadEvent(lead, event, { userId });

  let project = null;
  // 2 Dec 2026: an archived deal is frozen - no CRM event changes it (nor creates a second deal for the
  // lead). Recorded as a failed sync on the lead, with the reason; the archived project is not touched.
  const linked = await findLinkedProject(lead);
  if (linked && linked.archived) {
    const message = `The Deal Engine deal ${linked.dealNumber || linked.projectCode} is archived - the MD must restore it before the CRM can update it.`;
    await markLead(lead, null, { event, ok: false, error: message, userId, note: `Deal Engine sync (${event}) not applied: ${message}` }).catch(() => {});
    await recordEvent({ lead, project: linked, event, status: 'failed', error: message, trigger, userId });
    return { ok: false, error: message, archived: true };
  }
  try {
    if (event === 'proposal') {
      const { project: p, created } = await ensureProjectForLead(lead, { userId });
      project = p;
      await markLead(lead, project, {
        event, ok: true, userId,
        note: created
          ? `Sent to the Deal Engine: deal ${project.dealNumber}, project ${project.projectCode}, proposal # ${project.proposalNumber}, proposed ERP project # ${project.proposedErpProjectNumber}.`
          : null,
      });
      await recordEvent({ lead, project, event, status: 'synced', replay: !created, trigger, userId });
      return { ok: true, created, project, identifiers: identifiersOf(project) };
    }

    // won / lost / reopen - the deal must exist. A Won lead whose proposal handoff had failed gets
    // its project created now (out-of-order safe); a lead lost before ever reaching Proposal has no
    // deal, and there is nothing to sync.
    project = await findLinkedProject(lead);
    if (!project && event === 'won') project = (await ensureProjectForLead(lead, { userId })).project;
    if (!project) {
      await recordEvent({ lead, project: null, event, status: 'skipped', trigger, userId, error: 'No Deal Engine deal for this lead (it never reached Proposal sent).' });
      return { ok: true, skipped: true };
    }
    const already = (event === 'won' && project.outcome === 'Won') || (event === 'lost' && project.outcome === 'Lost' && project.lostReason === (lead.lostReason || null)) || (event === 'reopen' && project.outcome === 'Open');
    project = await applyOutcome(project, event, lead);
    if (event === 'won') {
      // Won to ERP Handover (19 Nov 2026), W6-W14: the real ERP project, not just the cost-only
      // budget snapshot above. Its own transaction already writes the lead's `commercial.
      // erpProjectNumber` and a timeline entry (wonToErpService.js) - re-fetch so markLead/
      // identifiersOf below reflect the real link instead of the pre-handover snapshot.
      const { erpProject, created, warnings } = await wonToErpService.createErpProjectForWonDeal(project._id, { userId });
      project = await CommercialProject.findById(project._id);
      console.log(
        `[CRM->Deal Engine] Won deal ${project.dealNumber}: ERP project ${erpProject.projectNumber} ${created ? 'created' : 'already linked'}.${warnings.length ? ` ${warnings.length} item(s) need manual follow-up.` : ''}`
      );
    }
    const label = event === 'won' ? 'Won' : event === 'lost' ? `Lost${lead.lostReason ? ` (${lead.lostReason})` : ''}` : 'Open (reopened)';
    await markLead(lead, project, { event, ok: true, userId, note: already ? null : `Deal Engine deal ${project.dealNumber} outcome set to ${label}.` });
    await recordEvent({ lead, project, event, status: 'synced', replay: already, trigger, userId });
    return { ok: true, project, identifiers: identifiersOf(project) };
  } catch (err) {
    const message = safeError(err);
    console.error(`[CRM->Deal Engine] ${event} sync failed for lead ${lead.refCode}: ${err.message}`);
    await markLead(lead, project, { event, ok: false, error: message, userId, note: `Deal Engine sync (${event}) failed: ${message} Retry from this lead once fixed.` }).catch(() => {});
    await recordEvent({ lead, project, event, status: 'failed', error: message, trigger, userId });
    return { ok: false, error: message };
  }
}

/** M1 / M11: the O&M side of a CRM stage change. Never throws (same convention as the solar handoff). */
async function syncOmLeadEvent(lead, event, { userId = null } = {}) {
  // eslint-disable-next-line global-require
  const omContractService = require('../commercial/omContractService');
  // eslint-disable-next-line global-require
  const OmContract = require('../../models/commercial/commercialOmContractModel');
  const note = body => Activity.create({ lead: lead._id, type: 'system', body, author: userId || null });
  try {
    if (event === 'proposal') {
      const { contract, created } = await omContractService.createFromLead(lead, { userId });
      if (created) await note(`O&M record opened in the Deal Engine: ${contract.dealNumber} (${contract.code}, category O&M Services) - no solar project.${contract.conditionSurvey.required ? ' The system was not built by Reservia: a condition survey is required before pricing.' : ''}`);
      return { ok: true, created, omContract: contract };
    }
    const contract = await OmContract.findOne({ crmLead: lead._id });
    if (!contract) return { ok: true, skipped: true };
    const actor = { user: { _id: userId }, roles: ['md'] }; // the CRM move itself was already authorized by the stage rules
    if (event === 'won' && contract.status === 'Issued') {
      await omContractService.markWon(contract._id, {}, actor);
      await note(`O&M contract ${contract.dealNumber} marked Won - service contract created.`);
    } else if (event === 'lost' && !['Won', 'Lost'].includes(contract.status)) {
      await omContractService.markLost(contract._id, { reason: lead.lostReason || 'Lost in the CRM' }, actor);
      await note(`O&M contract ${contract.dealNumber} marked Lost.`);
    }
    return { ok: true, omContract: contract };
  } catch (err) {
    const message = safeError(err);
    console.error(`[CRM->O&M] ${event} failed for lead ${lead.refCode}: ${err.message}`);
    await note(`O&M record (${event}) not updated: ${message}`).catch(() => {});
    return { ok: false, error: message };
  }
}

/** Which event a lead in `stage` should (re-)sync - used by the manual retry. */
function eventForStage(stage) {
  if (stage === 'won') return 'won';
  if (stage === 'lost') return 'lost';
  if (OPEN_FOR_PROPOSAL.includes(stage)) return 'proposal';
  return null;
}

/** Manual retry / re-sync from the lead page. */
async function retrySync(leadId, { userId = null } = {}) {
  const lead = await Lead.findById(leadId).select('stage');
  if (!lead) throw new ApiError('Lead not found.', 404);
  const event = eventForStage(lead.stage);
  if (!event) throw new ApiError('This lead has not reached Proposal sent yet - there is nothing to send to the Deal Engine.', 400);
  return syncLeadEvent(leadId, event, { userId, trigger: 'retry' });
}

/**
 * Called by leadService.changeStage after a committed stage change. Never throws. A reopened lead
 * (leaving Lost/Won for an open stage) first sets the deal back to Open; landing on Proposal sent
 * then (re-)ensures the deal - in that order, so out-of-order or combined transitions converge.
 */
async function onStageChanged(leadId, from, to, { userId = null } = {}) {
  const events = [];
  const terminal = ['lost', 'won'];
  if (terminal.includes(from) && !terminal.includes(to)) events.push('reopen');
  if (to === 'proposal_sent') events.push('proposal');
  else if (to === 'won') events.push('won');
  else if (to === 'lost') events.push('lost');
  let last = null;
  for (const event of events) {
    try {
      // eslint-disable-next-line no-await-in-loop
      last = await syncLeadEvent(leadId, event, { userId, trigger: 'stage_change' });
    } catch (err) {
      console.error(`[CRM->Deal Engine] unexpected error for lead ${leadId}: ${err.message}`);
      last = { ok: false, error: safeError(err) };
    }
  }
  return last;
}

module.exports = {
  syncLeadEvent, retrySync, onStageChanged, ensureProjectForLead, projectHeaderFromLead, sectorForLead, erpBudgetFromRevision,
  assertLeadCategoryChangeable, carryLeadCategory, syncLeadCategoryFromProject, eventForStage, SEGMENT_TO_SECTOR, syncProjectNameFromLead, wonReadiness, wonGateBlockerFor,
};
