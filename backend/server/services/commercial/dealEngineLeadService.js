'use strict';

const mongoose = require('mongoose');
const { sizeError } = require('../../utils/crm/leadSize');
const ApiError = require('../../utils/apiError');
const CommercialProject = require('../../models/commercial/commercialProjectModel');
const Lead = require('../../models/crm/leadModel');
const Activity = require('../../models/crm/activityModel');
const User = require('../../models/userModel');
const { getNextProjectCode } = require('./projectCodeService');
const { getNextDealNumber, proposalNumberFor, proposedErpProjectNumberFor } = require('./dealNumberService');
const { normalizeEgyptianPhone } = require('../../utils/crm/phone');
const { SOURCES, GOVERNORATE_NAMES_EN, normalizeGovernorate } = require('../../utils/crm/constants');
const { systemTypeOfCategory } = require('../../utils/commercial/constants');
const categoryRegistry = require('../../utils/commercial/categoryRegistry');
const leadService = require('../crm/leadService');

// Deal Engine & CRM enhancements (1 Dec 2026): a project created from the Deal Engine also creates its
// CRM lead (or links the customer's existing, unlinked lead) - MD and BDM only.
//
//   * Atomic: the project and the lead (or the link on an existing lead) are written in ONE Mongo
//     transaction - both exist and point at each other, or nothing was written.
//   * Idempotent: the New Project form sends one requestId per form session; a retry / double submit
//     with it returns the project already created (and its lead) instead of a second one. Besides, a
//     lead can own one project only (CommercialProject.crmLead is unique) and a phone has one lead.
//   * Existing data: a lead that already exists for the customer's phone is LINKED, never duplicated
//     or edited - only its Deal Engine link and a timeline entry are added (stage, owner, details and
//     attribution unchanged). A lead already linked to another project, an archived lead, or a phone
//     the CRM cannot hold (it keeps Egyptian numbers only) refuses the creation with the reason.
//   * Recorded: who and when on the project (createdBy, crmLeadLink), on the lead (createdBy, stage
//     history, timeline) and in the server log.
// Projects that reach the Deal Engine from the CRM (Proposal sent - commercialHandoffService.js) and
// Duplicate are other workflows and are unchanged.

const CRM_LEAD_ROLES = ['md', 'bdm'];
// The CRM's manual "how did the customer reach us" channels (the automated intake channels - web
// form, landing page, ad lead form - are never typed by a person).
const MANUAL_CHANNELS = ['phone', 'walk_in', 'dealer', 'referral', 'event', 'outreach', 'email', 'whatsapp'];
// Deal Engine sub-type (the CRM handoff's SEGMENT_TO_SECTOR vocabulary) / category -> CRM segment.
const SEGMENT_BY_SUBCATEGORY = {
  'villa / building': 'villa',
  'compound / commercial': 'compound',
  farm: 'farm',
  'o&g camp': 'oil_gas',
  factory: 'factory',
  'office / mall / retail': 'services',
};

function canCreateWithLead(roles) {
  return (roles || []).some(r => CRM_LEAD_ROLES.includes(r));
}

function assertCanCreate(roles) {
  if (!canCreateWithLead(roles)) {
    throw new ApiError('Creating a project from the Deal Engine (which also creates its CRM lead) is for the MD or the BDM.', 403);
  }
}

function optionalAmount(v, label, errors) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) {
    errors.push(`${label} must be zero or a positive number.`);
    return null;
  }
  return n;
}

/**
 * Validates the CRM part of the New Project form. Returns { values, errors }.
 * DE-CR-CAT-01: the size is in the category's own unit (`estimatedSize`; `estimatedKwp` also carries it
 * for a PV category) and may be left out on a basic start (B-04). `estimatedKwp` is set for PV only.
 * A basic start may also leave out channel and source (B-03): only a NEW lead needs them
 * (createProjectWithLead), and they are never defaulted - that would falsify marketing attribution.
 */
function validateCrmInput(raw, options = {}) {
  const errors = [];
  const crm = raw && typeof raw === 'object' ? raw : {};
  const values = {};
  const basic = (options.startMode ?? crm.startMode) === 'basic';
  if (MANUAL_CHANNELS.includes(crm.channel)) values.channel = crm.channel;
  else if (!basic || crm.channel) errors.push(`Choose how the customer reached us (the CRM channel): ${MANUAL_CHANNELS.join(', ')}.`);
  if (crm.channel === 'whatsapp' && !crm.source) values.source = 'WhatsApp Direct';
  else if (basic && !crm.source) values.source = null;
  else if (!SOURCES.includes(crm.source)) errors.push(`Choose where the customer came from (the CRM source): ${SOURCES.join(', ')}.`);
  else values.source = crm.source;
  if (crm.governorate) {
    const g = normalizeGovernorate ? normalizeGovernorate(crm.governorate) : crm.governorate;
    if (!GOVERNORATE_NAMES_EN.includes(g)) errors.push('Governorate must be one of the CRM governorates.');
    else values.governorate = g;
  }
  values.partnerName = crm.partnerName ? String(crm.partnerName).trim().slice(0, 150) || null : null;
  // Developer Note Rev 01, L4: the same size rule as New Lead - "Estimated capacity, kWp" is mandatory
  // (above 0, up to two decimals); it becomes the new lead's size and the project's estimated capacity.
  const category = categoryRegistry.get(options.category ?? crm.category);
  const pv = !category || category.isPv;
  const size = options.estimatedSize ?? crm.estimatedSize ?? (pv ? crm.estimatedKwp : undefined);
  if (!(basic && (size === undefined || size === null || size === ''))) {
    const sizeMessage = sizeError(size, { required: true, label: pv ? 'Estimated capacity, kWp' : category.sizeLabelEn });
    if (sizeMessage) errors.push(sizeMessage);
    else {
      values.size = Number(size);
      if (pv) values.estimatedKwp = Number(size);
    }
  }
  values.estimatedValueEgp = optionalAmount(crm.estimatedValueEgp, 'Estimated project value (EGP)', errors);
  return { values, errors };
}

function segmentFor(header) {
  const sub = String(header.subCategory || '').trim().toLowerCase();
  if (SEGMENT_BY_SUBCATEGORY[sub]) return SEGMENT_BY_SUBCATEGORY[sub];
  if (header.category === 'Agriculture Pumping') return 'farm';
  return 'unknown';
}

const requestIdOf = v => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 80) : null);

/** The project already created for this form session (a retry), with its lead - or null. */
async function findByRequestId(requestId) {
  if (!requestId) return null;
  const project = await CommercialProject.findOne({ createRequestId: requestId });
  if (!project) return null;
  const lead = project.crmLead ? await Lead.findById(project.crmLead).select('refCode stage name').lean() : null;
  return { project, lead, mode: project.crmLeadLink?.mode || null, duplicate: true };
}

/**
 * Decides, before anything is written, whether a new lead is created or the existing one linked -
 * or why neither is possible (the creation is then refused and nothing is written).
 */
async function planLead(customerId) {
  const customer = await User.findById(customerId).select('name phone email').lean();
  if (!customer) throw new ApiError('The selected customer does not exist in the customer list.', 400);
  const phoneE164 = normalizeEgyptianPhone(customer.phone);
  if (!phoneE164) {
    throw new ApiError(`The customer "${customer.name}" has no Egyptian mobile number (${customer.phone || 'none'}) - the CRM keeps one lead per Egyptian number, so the project and its lead cannot be created. Correct the customer's phone, or create the lead in the CRM first.`, 400);
  }
  if (!customer.name || !String(customer.name).trim()) throw new ApiError('The customer has no name - add it to the customer first.', 400);
  const existing = await Lead.findOne({ phoneE164 }).select('refCode name stage archived commercial').lean();
  if (!existing) return { mode: 'created', customer, phoneE164, lead: null };
  const linkedProject = (existing.commercial && existing.commercial.project) || (await CommercialProject.exists({ crmLead: existing._id }))?._id || null;
  if (linkedProject) {
    const p = await CommercialProject.findById(linkedProject).select('dealNumber projectCode name').lean();
    throw new ApiError(`The customer's CRM lead ${existing.refCode} is already linked to Deal Engine project ${p ? `${p.dealNumber || p.projectCode} "${p.name}"` : 'another project'} - one CRM lead has one Deal Engine project. Open that project, or use Duplicate on it for another option.`, 409);
  }
  if (existing.archived) throw new ApiError(`The customer's CRM lead ${existing.refCode} is archived - restore it in the CRM first, then create the project.`, 409);
  return { mode: 'linked', customer, phoneE164, lead: existing };
}

function commercialLinkOf(project) {
  return {
    project: project._id,
    projectCode: project.projectCode,
    dealNumber: project.dealNumber || null,
    proposalNumber: project.proposalNumber || null,
    proposedErpProjectNumber: project.proposedErpProjectNumber || null,
    erpProjectNumber: null,
    syncStatus: 'synced',
    lastEvent: null,
    lastSyncAt: new Date(),
    lastError: null,
    attempts: 0,
  };
}

/**
 * Creates the project and its CRM lead (or links the existing one) atomically.
 * @param {object} args.header - the validated project header (projectController.js#validateHeader)
 * @param {object} args.crm - the validated CRM input (validateCrmInput)
 * @returns {Promise<{project, lead, mode: 'created'|'linked', duplicate: boolean}>}
 */
async function createProjectWithLead({ header, crm, user, roles, requestId: rawRequestId }) {
  assertCanCreate(roles);
  const requestId = requestIdOf(rawRequestId);
  const again = await findByRequestId(requestId);
  if (again) return again;
  const plan = await planLead(header.customer);
  if (plan.mode === 'created' && (!crm.channel || !crm.source)) {
    throw new ApiError(`"${plan.customer.name}" is a new customer in the CRM - choose both how they reached us (the channel) and where they came from (the source).`, 400);
  }
  const isCrmUser = (user.systemMemberships || []).some(m => m.system === 'CRM' && m.isActive);
  const at = new Date();
  await categoryRegistry.load();
  const category = categoryRegistry.get(header.category);
  const pv = !category || category.isPv;
  const size = header.estimatedSize?.value ?? crm.size ?? (pv ? crm.estimatedKwp : null) ?? null;
  const estimatedKwp = pv ? size : null;
  const unit = pv ? 'kWp' : category.sizeUnit;
  const session = await mongoose.startSession();
  let project;
  let lead;
  try {
    await session.withTransaction(async () => {
      project = new CommercialProject({
        currency: 'EGP',
        ...header,
        projectCode: await getNextProjectCode(header.category, session),
        createdBy: user._id,
        estimatedValueEgp: crm.estimatedValueEgp ?? header.estimatedValueEgp ?? null,
        estimatedKwp,
        ...(size === null ? {} : { estimatedSize: { value: size, unit } }),
        leadSource: crm.source || null,
        createRequestId: requestId || undefined,
        crmLeadLink: { origin: 'deal_engine', mode: plan.mode, at, by: user._id, byName: user.name || null },
      });
      project.dealNumber = await getNextDealNumber(at, session);
      project.proposalNumber = proposalNumberFor(project.dealNumber, 1);
      project.proposedErpProjectNumber = proposedErpProjectNumberFor(project.dealNumber);
      const where = header.country === 'Egypt' ? header.region : [header.country, header.region].filter(Boolean).join(', ');
      const note = `Created from the Deal Engine with project ${project.projectCode} "${project.name}" (deal ${project.dealNumber}, ${header.category}${header.subCategory ? ` - ${header.subCategory}` : ''}, ${where || 'location not set'}${size === null ? '' : `, ~${size} ${unit}`}${crm.estimatedValueEgp != null ? `, ~EGP ${crm.estimatedValueEgp.toLocaleString('en-US')}` : ''}) by ${user.name || 'a user'}.`;
      if (plan.mode === 'created') {
        lead = await leadService.createLeadInSession(
          {
            name: String(plan.customer.name).trim(),
            phone: plan.phoneE164,
            email: plan.customer.email || null,
            channel: crm.channel,
            source: crm.source,
            partnerName: crm.partnerName,
            segment: segmentFor(header),
            category: category?.name || null,
            systemType: systemTypeOfCategory(category?.name),
            governorate: crm.governorate || null,
            regionOverride: header.country === 'Egypt' ? header.region || null : null,
            systemSizeKwp: estimatedKwp,
            sizeValue: pv ? null : size,
            valueEgp: crm.estimatedValueEgp,
            // "Handled by" = the creating MD/BDM when they work in the CRM; else unassigned for the CRM managers.
            owner: isCrmUser ? user._id : null,
          },
          { session, userId: user._id, note: `Lead created via ${crm.channel}, source ${crm.source}. ${note}` }
        );
      } else {
        lead = await Lead.findOneAndUpdate(
          { _id: plan.lead._id, $or: [{ commercial: null }, { 'commercial.project': null }] },
          { $set: { commercial: commercialLinkOf(project) } },
          { session, new: true }
        );
        if (!lead) throw new ApiError(`The customer's CRM lead ${plan.lead.refCode} was linked to another project a moment ago - nothing was created.`, 409);
        await Activity.create([{ lead: lead._id, type: 'system', body: `Linked to the Deal Engine (existing lead - stage, owner and details unchanged). ${note}`, author: user._id }], { session });
      }
      project.crmLead = lead._id;
      project.crmLeadRef = lead.refCode;
      project.crmSync = { status: 'synced', lastEvent: null, lastSyncAt: at, lastError: null };
      await project.save({ session });
      if (plan.mode === 'created') await Lead.updateOne({ _id: lead._id }, { $set: { commercial: commercialLinkOf(project) } }, { session });
    });
  } catch (err) {
    if (err?.code === 11000 && err.keyPattern?.createRequestId) {
      const winner = await findByRequestId(requestId);
      if (winner) return winner;
    }
    if (err?.code === 11000 && (err.keyPattern?.crmLead || err.keyPattern?.phoneE164)) {
      throw new ApiError('The customer\'s CRM lead was created or linked by another request at the same moment - nothing was created. Reload and check the customer\'s existing project.', 409);
    }
    console.error(`[Deal Engine->CRM] project + lead creation failed (nothing saved) for customer ${header.customer} by ${user._id}: ${err.message}`);
    throw err;
  } finally {
    await session.endSession();
  }
  console.log(`[Deal Engine->CRM] project ${project.projectCode} (deal ${project.dealNumber}) ${plan.mode === 'created' ? 'created with new' : 'linked to existing'} CRM lead ${lead.refCode} by user ${user._id}.`);
  return { project, lead: { _id: lead._id, refCode: lead.refCode, stage: lead.stage, name: lead.name }, mode: plan.mode, duplicate: false };
}

module.exports = { createProjectWithLead, validateCrmInput, canCreateWithLead, assertCanCreate, planLead, segmentFor, CRM_LEAD_ROLES, MANUAL_CHANNELS };
