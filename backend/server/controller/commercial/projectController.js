const asyncHandler = require('express-async-handler');
const mongoose = require('mongoose');
const CommercialProject = require('../../models/commercial/commercialProjectModel');
const CommercialRevision = require('../../models/commercial/commercialRevisionModel');
const User = require('../../models/userModel');
const { capacityGap } = require('../../utils/commercial/capacityGap');
const { optionCapacity, getOptions: getRevisionOptions } = require('../../services/commercial/revisionOptions');
const ApiError = require('../../utils/apiError');
const apiResponse = require('../../utils/apiResponse');
const ApiFeatures = require('../../utils/apiFeatures');
const { getNextProjectCode } = require('../../services/commercial/projectCodeService');
const revisionService = require('../../services/commercial/revisionService');
const { ensureDealIdentifiers } = require('../../services/commercial/dealNumberService');
const { waitingOn } = require('../../services/commercial/approvalService');
const { SCOPES } = require('../../utils/commercial/constants');
const categoryRegistry = require('../../utils/commercial/categoryRegistry');
const { BOQ_UNITS } = require('../../services/commercial/boqManualLines');
const { hasOpenItems } = require('../../services/commercial/proposalScopes');
const { approvalBlockedByLines } = require('../../services/commercial/approvalService');
const { syncLeadCategoryFromProject } = require('../../services/crm/commercialHandoffService');
const { resolveProjectRegion, resolveProjectArea, locate, LEGACY_REGIONS, EGYPT_REGIONS, RATES_MATRIX_COUNTRIES, COMMERCIAL_COUNTRIES, canonicalCountry } = require('../../utils/commercial/regions');
const pricingConfigService = require('../../services/commercial/pricingConfigService');
const dealEngineSettings = require('../../services/commercial/dealEngineSettings');
const { repriceAfterSiteChange } = require('../../services/commercial/projectSiteService');
const sharedCustomers = require('../../services/customer/sharedCustomerService');
const { shapeProjectForRole, shapeRevisionForRole, assertCanIssueProposal, canSeePricing } = require('../../utils/commercial/dealEnginePermissions');
const { assertSelectableProjectManager } = require('../../services/project/projectManagerService');
const { syncProjectManagerToErp } = require('../../services/commercial/projectService');
const ProjectManager = require('../../models/project/projectManagerModel');
const { SOURCES: CRM_SOURCES, GOVERNORATE_NAMES_EN: CRM_GOVERNORATES } = require('../../utils/crm/constants');
const dealEngineLeadService = require('../../services/commercial/dealEngineLeadService');
const lifecycle = require('../../services/commercial/projectLifecycleService');

const STAGE_POPULATE = ['stage1.approver', 'stage2.approver', 'md.approver'].map(path => ({ path, select: 'name' }));

// Fields a project edit may change (QA B1: "Name, customer, country, region and scope"), plus the
// optional header details the New Project form also sets. Identifiers, rollups, CRM linkage and
// outcome are never writable through this endpoint.
const EDITABLE_FIELDS = ['oneLineScope', 'nextStep', 'nextStepDate', 'name', 'customer', 'country', 'region', 'area', 'category', 'subCategory', 'scope', 'currency', 'fxRate', 'designerUser', 'tariffBand', 'voltageLevel', 'projectManager'];
// A change to any of these alters the figures of the current revision (rates, VAT, engine).
const RECALC_FIELDS = ['country', 'region', 'area', 'category'];
// Region Management (18 Dec 2026): the fields whose change is a site (pricing-impacting) change.
const SITE_FIELDS = ['region', 'area'];

/** The effective Deal Engine engine settings (region areas, distances) for a project, or the global ones. */
async function engineSettingsFor(projectId) {
  const config = projectId ? await pricingConfigService.getEffectiveConfig(projectId) : await pricingConfigService.getActiveConfig();
  return dealEngineSettings.engineSettings(config);
}

/**
 * Validates and normalizes a project header for create (all required fields) or edit (only the
 * fields supplied). Returns { values, errors }. Server-side and authoritative - the form's own
 * checks are a convenience only.
 */
async function validateHeader(body, { existing = null } = {}) {
  const errors = [];
  const values = {};
  const has = k => Object.prototype.hasOwnProperty.call(body, k);
  const creating = !existing;

  if (creating || has('name')) {
    const name = String(body.name ?? '').trim();
    if (!name) errors.push('Project name is required.');
    else if (name.length > 200) errors.push('Project name must be at most 200 characters.');
    else values.name = name;
  }
  if (creating || has('customer')) {
    const id = body.customer?._id || body.customer;
    if (!id) errors.push('Select a customer from the customer list (or create one).');
    else if (!mongoose.isValidObjectId(id)) errors.push('The selected customer is not valid.');
    else {
      const customer = await User.findOne({ _id: id, role: 'user', isDeleted: { $ne: true } }).select('_id').lean();
      if (!customer) errors.push('The selected customer does not exist in the customer list.');
      else values.customer = customer._id;
    }
  }
  if (creating || has('category')) {
    await categoryRegistry.load();
    const wanted = categoryRegistry.get(body.category);
    // C-01: an earlier name of the stored category ("Street Lighting") is not a change.
    const same = !!existing && !!wanted && categoryRegistry.canonical(existing.category) === wanted.name;
    if (!wanted || (!same && wanted.active === false)) errors.push(`Category must be one of: ${categoryRegistry.names({ activeOnly: true }).join(', ')}.`);
    else if (!same) values.category = wanted.name;
  }
  for (const [field, max] of [['oneLineScope', 300], ['nextStep', 300]]) {
    if (has(field)) values[field] = String(body[field] ?? '').trim().slice(0, max) || undefined;
  }
  if (has('nextStepDate')) {
    const date = body.nextStepDate ? new Date(body.nextStepDate) : null;
    if (date && Number.isNaN(date.getTime())) errors.push('The next step date is not valid.');
    else values.nextStepDate = date || undefined;
  }
  // The owner may sign Stage 1 on their deals, so it is chosen at creation only, never through an edit.
  if (creating && body.owner) {
    const id = body.owner?._id || body.owner;
    const owner = mongoose.isValidObjectId(id) ? await User.findOne({ _id: id, isDeleted: { $ne: true }, systemMemberships: { $elemMatch: { system: 'COMMERCIAL', isActive: true } } }).select('_id').lean() : null;
    if (!owner) errors.push('The owner must be an active Deal Engine user.');
    else values.owner = owner._id;
  }
  if (creating || has('country')) {
    const raw = String(body.country ?? '').trim();
    const country = canonicalCountry(raw);
    if (!raw) errors.push('Country is required.');
    else if (!country) errors.push(`Country "${raw.slice(0, 80)}" is not a Deal Engine country. Choose one of: ${COMMERCIAL_COUNTRIES.join(', ')}.`);
    else values.country = country;
  }
  if (creating || has('region') || has('country') || has('area')) {
    const country = values.country ?? existing?.country;
    const regionInput = has('region') ? body.region : existing?.region;
    const r = resolveProjectRegion(country, regionInput);
    if (r.error) errors.push(r.error);
    else {
      values.region = r.region;
      // Region Management (18 Dec 2026): the area must belong to the region. A new region clears the
      // old area unless a new one is given; the area is required when the region alone cannot place
      // the site in one distance band and the region has no transport row of its own (e.g. North
      // Coast: El Alamein is Medium, Matrouh Far). The form always asks for it.
      const regionChanged = creating || (existing && String(existing.region ?? '') !== String(r.region ?? ''));
      const areaInput = has('area') ? body.area : regionChanged ? null : existing?.area;
      const settings = await engineSettingsFor(existing?._id || null);
      const needsArea = regionChanged && !!r.region && !LEGACY_REGIONS.includes(r.region) && !locate(r.region, null, settings).band;
      const a = resolveProjectArea(country, r.region, areaInput, { settings, required: needsArea });
      if (a.error) errors.push(a.error);
      else values.area = a.area;
    }
  }
  if (has('scope') || creating) {
    const scope = body.scope ?? 'Supply & Installation';
    if (!SCOPES.includes(scope)) errors.push(`Scope must be one of: ${SCOPES.join(', ')}.`);
    else values.scope = scope;
  }
  if (has('subCategory')) values.subCategory = body.subCategory ? String(body.subCategory).trim().slice(0, 100) : null;
  // Deal Engine C8 - informative, never changes a figure (no revision reset).
  if (has('tariffBand')) values.tariffBand = body.tariffBand ? String(body.tariffBand).trim().slice(0, 80) : null;
  if (has('voltageLevel')) {
    if (body.voltageLevel && !['LV', 'MV', 'HV'].includes(body.voltageLevel)) errors.push('Voltage level must be LV, MV or HV.');
    else values.voltageLevel = body.voltageLevel || null;
  }
  if (has('currency')) values.currency = String(body.currency || 'EGP').trim().slice(0, 10) || 'EGP';
  if (has('fxRate')) {
    if (body.fxRate === null || body.fxRate === '') values.fxRate = null;
    else if (!(Number(body.fxRate) >= 0)) errors.push('FX rate must be zero or a positive number.');
    else values.fxRate = Number(body.fxRate);
  }
  if (has('designerUser')) {
    if (!body.designerUser) values.designerUser = null;
    else if (!mongoose.isValidObjectId(body.designerUser)) errors.push('Designer is not valid.');
    else values.designerUser = body.designerUser;
  }
  // B5 - same "existing, active Project Manager" rule as the real ERP Project
  // (projectValidators.js#updateProjectValidators), including the "keeping the current one is
  // always allowed even if deactivated since" exception.
  if (has('projectManager')) {
    const id = body.projectManager?._id || body.projectManager;
    if (!id) values.projectManager = null;
    else if (!mongoose.isValidObjectId(id)) errors.push('Project manager is not valid.');
    else {
      try {
        const currentValue = existing?.projectManager?._id || existing?.projectManager || null;
        await assertSelectableProjectManager(id, { currentValue });
        values.projectManager = id;
      } catch (err) {
        errors.push(err.message || 'Project manager is not valid.');
      }
    }
  }
  return { values, errors };
}

// Matches handlersFactory.getAll()'s own response shape ({results, paginationResult, data}),
// which the frontend's PaginatedData<T> type expects.
// R2/R12: "Projects list (value and GP columns)... Technical/Procurement/Member View (no prices)."
exports.listProjects = asyncHandler(async (req, res) => {
  // ?archived=true: the Archived projects view (read-only for everyone; archive/restore/delete are MD-only).
  const filter = { archived: req.query.archived === 'true' };
  await categoryRegistry.load();
  const { category, ...query_ } = req.query;
  if (category) filter.category = { $in: categoryRegistry.namesFor(String(category)) };
  if (req.query.outcome) filter.outcome = req.query.outcome;
  // Performance: count and page query are independent - run together (one round trip, not two).
  const mongooseQuery = CommercialProject.find(filter);
  const { mongooseQuery: query } = new ApiFeatures(mongooseQuery, query_).paginate(0).sort().filter(filter).limitFields();
  const [countDocuments, projects] = await Promise.all([CommercialProject.countDocuments(filter), query]);
  const paginationResult = ApiFeatures.paginationResultFor(req.query, countDocuments);
  const data = projects.map(p => shapeProjectForRole(p.toObject(), req.commercialRoles));
  res.status(200).json({ results: data.length, paginationResult, data });
});

// R2/R12: Overview's price/GP/release-status sub-section is Hidden to Technical/Procurement/
// Member (A1/A12/A13) - shapeProjectForRole strips it (and the current revision's pricing/
// feasibility/BOQ costs) entirely from the response, not just from what the UI renders.
/**
 * L5 (client retest 18 Dec 2026): the estimate is the project's estimated capacity, else the linked
 * CRM lead's CURRENT size (a project created before the size was mandatory, or a size entered on the
 * lead later, was never compared). Checked against the design kWp of the option being viewed AND of
 * every option, from saved data - it changes as soon as a design is recalculated.
 */
async function capacityCheckFor(project, revision) {
  let estimate = Number(project.estimatedKwp) > 0 ? Number(project.estimatedKwp) : null;
  let estimateSource = estimate ? 'project' : null;
  if (!estimate && project.crmLead) {
    // eslint-disable-next-line global-require
    const Lead = require('../../models/crm/leadModel');
    const lead = await Lead.findById(project.crmLead).select('systemSizeKwp').lean();
    if (Number(lead?.systemSizeKwp) > 0) {
      estimate = Number(lead.systemSizeKwp);
      estimateSource = 'lead';
    }
  }
  const main = capacityGap(estimate, revision ? optionCapacity(revision).designKwp : null);
  const options = revision ? getRevisionOptions(revision) : [];
  return {
    ...main,
    estimateSource,
    options: options.length > 1 ? options.map(o => ({ key: o.key, name: o.name, ...capacityGap(estimate, optionCapacity(o).designKwp) })) : [],
    anyFlag: main.flag || options.some(o => capacityGap(estimate, optionCapacity(o).designKwp).flag),
  };
}

exports.capacityCheckFor = capacityCheckFor;

exports.getProject = asyncHandler(async (req, res, next) => {
  const project = await CommercialProject.findById(req.params.id).populate({ path: 'currentRevision', populate: STAGE_POPULATE });
  if (!project) return next(new ApiError('Deal Engine project not found.', 404));
  const data = project.toObject();
  if (data.currentRevision) data.currentRevision.waitingOn = waitingOn(project.currentRevision);
  await categoryRegistry.load();
  const { scopes } = await pricingConfigService.getEffectiveConfig(project._id);
  // 5.2: the approval panel flags typed lines above this with no quote file. A limit, not a cost.
  data.state = { ...projectState(data, project.currentRevision), quoteFileAboveEgp: scopes.shared.quoteFileAboveEgp };
  // Developer Note Rev 01, L5: the lead's estimate next to the design kWp, flagged above a 30% gap.
  data.capacityCheck = await capacityCheckFor(project, project.currentRevision);
  res.status(200).json(apiResponse('Project retrieved successfully', true, shapeProjectForRole(data, req.commercialRoles)));
});

const hasBoqLines = revision => !!revision && [revision, ...(revision.options || [])].some(r => r?.boqLines?.length || r?.manualLines?.length);

/** Section 5 of the change request: where the project stands, derived from its current revision. */
function projectState(data, revision) {
  const basic = revision ? revision.engineeringMode === 'basic' : !!data.startedBasic;
  // B-15: open completion items show "In progress" over a stored "Complete" (which stays stored).
  const options = revision ? getRevisionOptions(revision) : [];
  const open = data.engineeringStatus !== 'Not needed' && (options.length ? options : revision ? [revision] : []).some(hasOpenItems);
  const engineeringStatus = (open ? 'In progress' : data.engineeringStatus)
    || (!revision || basic ? 'Not started' : revision.status === 'Draft' ? 'In progress' : 'Complete');
  const blocked = revision?.boqLines?.length ? approvalBlockedByLines(revision) : null;
  const signed = !!revision && (['stage1', 'stage2', 'md'].some(k => revision[k]?.status === 'Approved') || (revision.stage2?.signatures || []).some(s => s.status === 'Approved'));
  const stage = revision?.releaseStatus === 'APPROVED FOR ISSUE' ? 'Released'
    : signed ? 'Approval'
      : !revision?.boqLines?.length ? (!revision || basic ? 'Basic' : 'BOQ in progress')
        : blocked || revision.status === 'Draft' ? 'BOQ in progress' : 'Ready for pricing';
  const size = data.estimatedSize?.value != null ? data.estimatedSize : data.estimatedKwp != null ? { value: data.estimatedKwp, unit: 'kWp' } : null;
  return { basic, engineeringStatus, stage, sizeText: size ? `${size.value} ${size.unit || ''}`.trim() : null, categoryLocked: hasBoqLines(revision), notReady: blocked ? [blocked] : [] };
}

/** Creates the project header (validated) with its deal identifiers and, if engineeringInput is supplied, its first revision. */
// 1 Dec 2026: a project created from the Deal Engine also creates its CRM lead (or links the customer's
// existing unlinked lead), in one transaction - MD and BDM only, refused for every other role here on
// the server (the button is hidden too). See services/commercial/dealEngineLeadService.js.
exports.createProject = asyncHandler(async (req, res, next) => {
  dealEngineLeadService.assertCanCreate(req.commercialRoles);
  const { engineeringInput, crmLead, requestId, startMode, estimatedSize, estimatedValueEgp, ...body } = req.body;
  const basic = startMode === 'basic';
  if (basic && !body.country) body.country = 'Egypt';
  const { values, errors } = await validateHeader(body);
  await categoryRegistry.load();
  const category = categoryRegistry.get(values.category);
  const sent = estimatedSize ?? crmLead?.estimatedSize ?? (!category || category.isPv ? crmLead?.estimatedKwp : undefined);
  const size = sent && typeof sent === 'object' ? sent.value : sent;
  const crm = dealEngineLeadService.validateCrmInput({ ...crmLead, estimatedSize: size, estimatedValueEgp: crmLead?.estimatedValueEgp ?? estimatedValueEgp }, { category: values.category, startMode, estimatedSize: size });
  if (basic) {
    // B-02: the basic start's mandatory fields.
    if (!values.region) errors.push('Choose the region.');
    if (!values.oneLineScope) errors.push('Describe the scope in one line.');
    if (!body.owner) errors.push('Choose who owns the project.');
    values.startedBasic = true;
  }
  if (errors.length || crm.errors.length) return next(new ApiError([...errors, ...crm.errors].join(' '), 400));
  if (crm.values.size !== undefined) values.estimatedSize = { value: crm.values.size, unit: !category || category.isPv ? 'kWp' : category.sizeUnit };
  values.estimatedValueEgp = crm.values.estimatedValueEgp;

  const { project, lead, mode, duplicate } = await dealEngineLeadService.createProjectWithLead({ header: values, crm: crm.values, user: req.user, roles: req.commercialRoles, requestId });
  const crmInfo = lead ? { _id: lead._id, refCode: lead.refCode, stage: lead.stage, mode } : null;
  const what = mode === 'linked' ? `linked to the customer's existing CRM lead ${lead.refCode}` : `CRM lead ${lead.refCode} created`;
  if (duplicate) {
    return res.status(200).json(apiResponse(`This project was already created (${what}) - nothing new was created.`, true, { project: shapeProjectForRole(project, req.commercialRoles), crmLead: crmInfo, duplicate: true }));
  }

  if (engineeringInput && !basic) {
    const revision = await revisionService.createRevision(project._id, engineeringInput, { userId: req.user._id });
    return res.status(201).json(apiResponse(`Project and first revision created successfully; ${what}.`, true, { project: shapeProjectForRole(project, req.commercialRoles), revision: shapeRevisionForRole(revision, req.commercialRoles), crmLead: crmInfo }));
  }
  res.status(201).json(apiResponse(`Project created successfully; ${what}.`, true, { project: shapeProjectForRole(project, req.commercialRoles), crmLead: crmInfo }));
});

/**
 * QA finding B1 - edits the EXISTING project (never creates a new one). Identifiers, revisions,
 * approvals and CRM linkage are preserved. A change to region / country / category invalidates the
 * current revision: it goes to Draft, every sign-off resets, and it must be recalculated with the
 * new region's rates before it can be approved or issued. Every edit is recorded in editHistory.
 */
exports.updateProject = asyncHandler(async (req, res, next) => {
  const project = await CommercialProject.findById(req.params.id);
  if (!project) return next(new ApiError('Deal Engine project not found.', 404));
  if (project.archived) return next(new ApiError('This project is archived and cannot be edited.', 400));

  const body = {};
  for (const k of EDITABLE_FIELDS) if (Object.prototype.hasOwnProperty.call(req.body, k)) body[k] = req.body[k];
  const { values, errors } = await validateHeader(body, { existing: project });
  if (errors.length) return next(new ApiError(errors.join(' '), 400));

  // C-03 / C-06: the category can change until the current revision has its first BOQ line.
  if (values.category && project.currentRevision) {
    const current = await CommercialRevision.findById(project.currentRevision).lean();
    if (hasBoqLines(current)) return next(new ApiError('The category cannot change once the project has BOQ lines. Duplicate the project into the new category instead.', 400));
  }

  const changes = [];
  for (const [field, to] of Object.entries(values)) {
    const from = project[field] && project[field]._id ? project[field]._id : project[field];
    if (String(from ?? '') !== String(to ?? '')) changes.push({ field, from: from ?? null, to: to ?? null });
  }
  // Region Management (18 Dec 2026): a region/area change records why (when given) - captured before
  // anything is overwritten; a failed validation above records nothing.
  const siteChange = changes.some(c => SITE_FIELDS.includes(c.field));
  const changeReason = siteChange && typeof req.body.changeReason === 'string' ? req.body.changeReason.trim().slice(0, 500) || null : null;
  const identifiersAdded = await ensureDealIdentifiers(project);
  if (!changes.length && !identifiersAdded) return res.status(200).json(apiResponse('No changes.', true, shapeProjectForRole(project, req.commercialRoles)));

  for (const { field, to } of changes) project[field] = to;
  const categoryChanged = changes.some(c => c.field === 'category');
  if (categoryChanged) {
    const def = categoryRegistry.get(project.category);
    const unit = def.isPv ? 'kWp' : def.sizeUnit;
    // A size in another unit means nothing in the new category.
    if (project.estimatedSize?.unit && project.estimatedSize.unit !== unit) project.estimatedSize = undefined;
    if (!def.isPv) project.estimatedKwp = null;
    if (project.currentRevision) await CommercialRevision.updateOne({ _id: project.currentRevision }, { $set: { engineeringInput: {}, engineeringResult: {}, extraScopes: [], removedLines: [], lineEdits: [], engineeringWarnings: [] } });
  }
  const needsRecalc = changes.some(c => RECALC_FIELDS.includes(c.field));
  let invalidated = null;
  if (needsRecalc && project.currentRevision) {
    const what = changes.filter(c => RECALC_FIELDS.includes(c.field)).map(c => `${c.field} "${c.from ?? '-'}" -> "${c.to ?? '-'}"`).join(', ');
    invalidated = await revisionService.invalidateCurrentRevision(project, `project ${what}; site costs and rates must be recalculated`, { userId: req.user._id });
    project.engineeringApprovalRollup = 'PENDING';
    project.commercialApprovalRollup = 'PENDING';
  }
  let historyIndex = null;
  if (changes.length) {
    project.editHistory.push({
      at: new Date(), by: req.user._id, byName: req.user.name || null, changes, revisionReset: !!invalidated,
      kind: siteChange ? 'region' : 'edit',
      ...(siteChange ? { reason: changeReason, approvalsReset: (invalidated?.$locals?.resetStages || []).map(r => r.stage), repricing: invalidated ? { status: 'pending' } : null } : {}),
    });
    historyIndex = project.editHistory.length - 1;
  }
  await project.save();
  if (categoryChanged) await syncLeadCategoryFromProject(project, { userId: req.user._id });
  // Region Management (18 Dec 2026): reprice the current revision (every option) for the new site
  // straight away, and record the before/after figures on the same history entry.
  let repricing = null;
  if (siteChange && invalidated && historyIndex !== null) {
    repricing = await repriceAfterSiteChange(project._id, { userId: req.user._id, roles: req.commercialRoles, invalidatedRevision: invalidated });
    await CommercialProject.updateOne({ _id: project._id }, { $set: { [`editHistory.${historyIndex}.repricing`]: repricing } });
  }
  // B5 - keep an already-created ERP project's manager in step with a later Deal Engine change.
  if (changes.some(c => c.field === 'projectManager')) await syncProjectManagerToErp(project);

  const fresh = await CommercialProject.findById(project._id).populate({ path: 'currentRevision', populate: STAGE_POPULATE });
  let message = 'Project updated successfully';
  if (repricing && repricing.status === 'repriced') message = 'Project updated. The region changed: the current revision was repriced for the new site and every sign-off was reset - it must be approved again.';
  else if (repricing && repricing.status === 'failed') message = `Project updated. The region changed but the revision could not be repriced: ${repricing.error} It stays in Draft until it is recalculated.`;
  else if (invalidated) message = 'Project updated. The current revision was reset to Draft - recalculate it on the Engineering Input tab.';
  res.status(200).json(apiResponse(message, true, shapeProjectForRole(fresh, req.commercialRoles)));
});

exports.duplicateProject = asyncHandler(async (req, res, next) => {
  const source = await CommercialProject.findById(req.params.id).populate('currentRevision');
  if (!source) return next(new ApiError('Deal Engine project not found.', 404));
  const projectCode = await getNextProjectCode(source.category);
  const project = new CommercialProject({
    projectCode, name: `${source.name} (copy)`, customer: source.customer, country: source.country, region: source.region, area: source.area || null,
    category: source.category, subCategory: source.subCategory, currency: source.currency, fxRate: source.fxRate, scope: source.scope,
    estimatedSize: source.estimatedSize, startedBasic: source.startedBasic, oneLineScope: source.oneLineScope,
    createdBy: req.user._id,
  });
  await ensureDealIdentifiers(project);
  await project.save();
  if (source.currentRevision) {
    const from = source.currentRevision.toObject();
    const revision = await revisionService.createRevision(project._id, from.engineeringInput, {
      userId: req.user._id, engineeringMode: from.engineeringMode || undefined, manualLines: from.manualLines, removedLines: from.removedLines, lineEdits: from.lineEdits, extraScopes: from.extraScopes,
    });
    return res.status(201).json(apiResponse('Project duplicated successfully', true, { project: shapeProjectForRole(project, req.commercialRoles), revision: shapeRevisionForRole(revision, req.commercialRoles) }));
  }
  res.status(201).json(apiResponse('Project duplicated successfully', true, { project: shapeProjectForRole(project, req.commercialRoles) }));
});

// MD only (2 Dec 2026) - services/commercial/projectLifecycleService.js. Every action needs a reason;
// delete also needs the Deal Number typed back as confirmation and is refused (409, with the reasons)
// whenever anything outside the Deal Engine depends on the project.
exports.archiveProject = asyncHandler(async (req, res) => {
  const { project, crm, erp } = await lifecycle.archiveProject(req.params.id, { user: req.user, roles: req.commercialRoles, reason: req.body?.reason });
  res.status(200).json(apiResponse('Project archived successfully', true, { project: shapeProjectForRole(project.toObject(), req.commercialRoles), crm, erp }));
});

exports.restoreProject = asyncHandler(async (req, res) => {
  const { project, crm } = await lifecycle.restoreProject(req.params.id, { user: req.user, roles: req.commercialRoles, reason: req.body?.reason });
  res.status(200).json(apiResponse('Project restored successfully', true, { project: shapeProjectForRole(project.toObject(), req.commercialRoles), crm }));
});

exports.deleteCheck = asyncHandler(async (req, res) => {
  res.status(200).json(apiResponse('Deletion check', true, await lifecycle.deleteCheck(req.params.id, { roles: req.commercialRoles })));
});

exports.deleteProject = asyncHandler(async (req, res) => {
  const result = await lifecycle.deleteProject(req.params.id, { user: req.user, roles: req.commercialRoles, reason: req.body?.reason, confirm: req.body?.confirm });
  res.status(200).json(apiResponse('Project permanently deleted', true, result));
});

/**
 * DE-CR-OPT-01 (14 Dec 2026), Part 1 section 7 - records which option the customer accepted.
 * Required before Won on any deal whose current revision holds more than one option
 * (commercialHandoffService.js#wonReadiness's W4 gate); gated the same way as issuing a proposal,
 * since accepting an option is a proposal-adjacent commercial decision. Locked once the deal is
 * Won, like every other commercial change to a Won deal.
 */
exports.selectOption = asyncHandler(async (req, res, next) => {
  assertCanIssueProposal(req.commercialRoles);
  const project = await CommercialProject.findById(req.params.id);
  if (!project) return next(new ApiError('Deal Engine project not found.', 404));
  if (project.outcome === 'Won') throw new ApiError(`Deal ${project.dealNumber || ''} is already Won - the accepted option cannot be changed.`, 400);
  if (!project.currentRevision) throw new ApiError('This deal has no revision yet.', 400);
  const revision = await CommercialRevision.findById(project.currentRevision);
  if (!revision) throw new ApiError('This deal has no revision yet.', 400);
  // eslint-disable-next-line global-require
  const { getOption, setAcceptedOption } = require('../../services/commercial/revisionOptions');
  const key = req.body?.optionKey;
  const option = getOption(revision, key);
  if (!option) throw new ApiError(`Option ${key} was not found on the current revision.`, 404);
  project.selectedOptionKey = key;
  await project.save();
  // P8: the accepted option also becomes the revision's stored top level (Create PR, exports).
  setAcceptedOption(revision, key);
  await revision.save();
  res.status(200).json(apiResponse(`Option ${key} (${option.name || key}) recorded as the customer's accepted option.`, true, shapeProjectForRole(project.toObject(), req.commercialRoles)));
});

/** The project's archive / restore trail (who, when, why) - visible to every Deal Engine user. */
exports.getLifecycle = asyncHandler(async (req, res, next) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) return next(new ApiError('Deal Engine project not found.', 404));
  const rows = await require('../../models/commercial/commercialProjectLifecycleLogModel').find({ project: req.params.id }, { snapshot: 0 }).sort({ at: -1 }).lean(); // eslint-disable-line global-require
  res.status(200).json(apiResponse('Project lifecycle', true, rows));
});

exports.listRevisions = asyncHandler(async (req, res) => {
  const revisions = await CommercialRevision.find({ project: req.params.id }).sort({ revisionNumber: -1 }).populate(STAGE_POPULATE);
  const data = revisions.map(r => shapeRevisionForRole(r.toObject(), req.commercialRoles));
  res.status(200).json(apiResponse('Revisions retrieved successfully', true, data));
});

// ---------------------------------------------------------------- form options + shared customers

/** The controlled vocabularies the New/Edit Project form offers (QA B2: region is a dropdown). */
exports.getFormOptions = asyncHandler(async (req, res) => {
  // Region Management (18 Dec 2026): every region with its areas and distance band, from the one
  // region table (utils/commercial/regions.js + the MD's Pricing Config areas) - no yields or rates.
  const settings = await engineSettingsFor(null);
  const regionDetails = dealEngineSettings.regionTable(settings).map(r => ({ region: r.region, transportBasis: r.transportBasis, bands: r.bands, areas: r.areas.map(a => ({ name: a.name, distanceKm: a.distanceKm, band: a.band })) }));
  await categoryRegistry.load();
  const margins = canSeePricing(req.commercialRoles);
  const categoryDetails = categoryRegistry.list({ activeOnly: true }).map(({ targetGpPct, gpFloorPct, ...c }) => ({ ...c, ...(margins ? { targetGpPct, gpFloorPct } : {}), sections: categoryRegistry.sectionsFor(c.name) }));
  res.status(200).json(apiResponse('Form options', true, {
    categoryDetails, boqUnits: BOQ_UNITS, categories: categoryRegistry.names({ activeOnly: true }), scopes: SCOPES, regionsByCountry: { Egypt: EGYPT_REGIONS }, regionDetails, regionRequiredCountries: RATES_MATRIX_COUNTRIES, countries: COMMERCIAL_COUNTRIES,
    // The CRM lead created with a new project (MD / BDM only): its channel, source and governorate lists.
    canCreateProject: dealEngineLeadService.canCreateWithLead(req.commercialRoles),
    crmLead: { channels: dealEngineLeadService.MANUAL_CHANNELS, sources: CRM_SOURCES, governorates: CRM_GOVERNORATES },
  }));
});

// B5 - the SAME admin-managed Project Manager list the ERP Project form uses (the real list
// endpoint, GET /project-managers, is gated by the ERP Projects read permission - a Commercial-
// only user may not hold it, so this is a small read-only lookup under Commercial's own access
// gate instead, same reasoning as this file's own searchCustomers).
exports.listProjectManagers = asyncHandler(async (req, res) => {
  const managers = await ProjectManager.find({}).select('name email isActive').sort({ name: 1 }).lean();
  res.status(200).json(apiResponse('Project managers', true, managers));
});

/** QA U1 - customer lookup against the SHARED customer list, for any Commercial user. */
exports.searchCustomers = asyncHandler(async (req, res) => {
  const data = await sharedCustomers.searchCustomers(req.query.keyword, Number(req.query.limit) || 10);
  res.status(200).json(apiResponse('Customers', true, data));
});

/** QA U1 - inline "create customer" from the project form. Same rules as the ERP customer screen (name + valid unique phone). */
exports.createCustomer = asyncHandler(async (req, res) => {
  const { customer, created } = await sharedCustomers.findOrCreateCustomer({ name: req.body.name, phone: req.body.phone, email: req.body.email }, { createdBy: req.user._id });
  res.status(created ? 201 : 200).json(apiResponse(created ? 'Customer created.' : 'A customer with this phone number already exists - it has been selected.', true, { customer, created }));
});
