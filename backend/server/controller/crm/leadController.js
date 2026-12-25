const crypto = require('crypto');
const mongoose = require('mongoose');
const asyncHandler = require('express-async-handler');
const Lead = require('../../models/crm/leadModel');
const Activity = require('../../models/crm/activityModel');
const StageHistory = require('../../models/crm/stageHistoryModel');
const factory = require('../handlersFactory');
const ApiError = require('../../utils/apiError');
const apiResponse = require('../../utils/apiResponse');
const { STAGES } = require('../../utils/crm/stageRules');
const { SYSTEM_TYPES } = require('../../utils/crm/constants');
const categoryRegistry = require('../../utils/commercial/categoryRegistry');
const { categoryFilter } = require('../../utils/crm/categoryFilter');
const { suggestSize } = require('../../utils/crm/leadSize');
const { quickEstimateYield } = require('../../services/commercial/pricingConfigService');

// 30 Nov 2026 developer requirements, Part B2 - "assigned" is matched by login: a Sales Engineer edits
// only the leads they handle (`owner`, "Handled by") but views every lead; a Technical Engineer sees
// ONLY leads with a technical task assigned to them (`technicalAssignee`). Enforced here on every
// lead-scoped request, not only by hiding rows.
const ASSIGNERS = ['md', 'admin', 'bdm', 'marketing', 'commercial_director'];
const sameId = (a, b) => !!a && !!b && String(a._id || a) === String(b._id || b);
function assertCanViewLead(lead, req) {
  if (req.crmRole === 'technical' && !sameId(lead.technicalAssignee, req.user._id)) {
    throw new ApiError('This lead has no technical task assigned to you.', 403);
  }
}
function assertCanEditLead(lead, req) {
  assertCanViewLead(lead, req);
  if (req.crmRole === 'sales' && !sameId(lead.owner, req.user._id)) {
    throw new ApiError('You can only edit leads you handle - this lead is handled by someone else.', 403);
  }
}
/** Loads the lead for a lead-scoped route and checks the caller may see (or edit) it. */
exports.leadAccess = mode => asyncHandler(async (req, res, next) => {
  const id = req.params.id || req.params.leadId;
  if (!mongoose.Types.ObjectId.isValid(String(id))) return next(new ApiError('Invalid lead id.', 400));
  const lead = await Lead.findById(id).select('owner technicalAssignee').lean();
  if (!lead) return next(new ApiError('Lead not found.', 404));
  if (mode === 'edit') assertCanEditLead(lead, req);
  else assertCanViewLead(lead, req);
  return next();
});
const leadService = require('../../services/crm/leadService');
const { valuePipeline } = require('../../services/crm/pipelineValuation');
const { hoursToFirstReply, SLA_WORKING_HOURS, leadOriginAt } = require('../../services/crm/firstReplyService');
const exportToCsv = require('../../utils/exportToCsv');
const { buildLeadExportRows, HEADERS: EXPORT_HEADERS } = require('../../services/crm/leadExportService');

// GET /leads - filterable list (stage/owner/segment/q), reusing the shared pagination/sort
// convention (handlersFactory.getAll + ApiFeatures) every other list endpoint in this codebase uses.
//
// Archived leads (acceptance report finding 7) are excluded by default - a soft-deleted test
// record must behave like it's gone for everyone's everyday view, not just visually hidden. Only
// a role with the archive/restore actions below can even ask to see them (`includeArchived=1`) -
// go-live Developer Pack 5.5 added bdm to those actions (routes/crm/leadRoute.js) but this toggle
// was left md-only, so a BDM who archived a lead would have had no way to find it again to restore
// it. Kept as its own explicit list rather than re-deriving from the route's role check, so the two
// can be told apart deliberately if they are ever meant to diverge.
/** The category list of the lead form, filters and lists (the Deal Engine's own, C-02 / C-03). */
exports.getCategories = (req, res) => {
  const data = categoryRegistry.list().map(({ name, nameAr, aliases, sizeLabelEn, sizeLabelAr, sizeUnit, isPv, active }) => ({ name, nameAr, aliases, sizeLabelEn, sizeLabelAr, sizeUnit, isPv, active: active !== false }));
  res.status(200).json(apiResponse('Categories retrieved successfully', true, data));
};

const ARCHIVE_VISIBILITY_ROLES = ['md', 'bdm'];
const listLeads = factory.getAll(Lead, 'CrmLead');
exports.getLeads = (req, res, next) => {
  const filter = {};
  const { stage, owner, segment, systemType, category, q, includeArchived } = req.query;
  if (stage) {
    if (!STAGES.includes(stage)) return next(new ApiError('Invalid stage filter.', 400));
    filter.stage = stage;
  }
  if (owner) {
    if (!mongoose.Types.ObjectId.isValid(String(owner))) return next(new ApiError('Invalid owner id.', 400));
    filter.owner = owner;
  }
  if (segment) filter.segment = segment;
  if (category) {
    if (!categoryRegistry.isKnown(category)) return next(new ApiError('Invalid category filter.', 400));
    Object.assign(filter, categoryFilter(category));
  }
  // A2: 'none' lists the leads whose system type is not set yet.
  if (systemType) {
    if (systemType === 'none') filter.systemType = null;
    else if (SYSTEM_TYPES.includes(systemType)) filter.systemType = systemType;
    else return next(new ApiError('Invalid system type filter.', 400));
  }
  if (q) filter.$text = { $search: q };
  if (!(includeArchived && ARCHIVE_VISIBILITY_ROLES.includes(req.crmRole))) filter.archived = { $ne: true };
  // 30 Nov 2026 (B2): a Technical Engineer sees only the leads with a technical task assigned to them.
  if (req.crmRole === 'technical') filter.technicalAssignee = req.user._id;
  // 30 Nov 2026 (A1): the BDM's assignment list - leads with no "Handled by" (they stay where they are).
  if (req.query.unassigned === '1' || req.query.unassigned === 'true') {
    if (!ASSIGNERS.includes(req.crmRole)) return next(new ApiError('Only the MD, BDM, Marketing Coordinator or S&C Director assign leads.', 403));
    filter.owner = null;
  }
  ['stage', 'owner', 'segment', 'systemType', 'category', 'q', 'includeArchived', 'unassigned'].forEach(k => delete req.query[k]);
  req.filterObject = filter;
  return listLeads(req, res, next);
};

// GET /leads/pipeline - one lightweight aggregation for the Kanban board: every open/won/lost
// stage's lead count and total pipeline value, computed at read time (never a persisted,
// driftable summary) - same "pure read-time aggregation" approach this codebase already uses for
// the Cash Flow Forecast (services/cashflow/cashFlowForecastService.js). Archived leads never
// count toward the pipeline, for the same reason getLeads excludes them by default.
exports.getPipelineSummary = asyncHandler(async (req, res) => {
  // A Technical Engineer's board counts only their assigned leads (B2).
  const match = { archived: { $ne: true }, ...(req.crmRole === 'technical' ? { technicalAssignee: req.user._id } : {}) };
  const rows = await Lead.aggregate([
    { $match: match },
    { $group: { _id: '$stage', count: { $sum: 1 }, valueEgp: { $sum: { $ifNull: ['$valueEgp', 0] } } } },
  ]);
  // weightedValueEgp (acceptance report finding 6) - each open stage's value discounted by its
  // probability of actually closing; Won/Lost always contribute 0 (Won is already-realized
  // revenue, not a forecast). Change Request 2, item 4: the SAME valuation the Dashboard uses
  // (services/crm/pipelineValuation.js), and every row now carries the `probability` it was
  // weighted with so the board can print it. Still an array of every stage, for backward
  // compatibility with existing consumers.
  const { stages } = valuePipeline(rows, { includeClosedStages: true });
  const summary = stages.map(({ stage, count, valueEgp, probability, weightedValueEgp }) => ({ stage, count, valueEgp, probability, weightedValueEgp }));
  res.status(200).json(apiResponse('Pipeline summary retrieved successfully', true, summary));
});

exports.getLeadById = asyncHandler(async (req, res, next) => {
  const lead = await Lead.findById(req.params.id);
  if (!lead) return next(new ApiError('Lead not found.', 404));
  // Direct-URL protection (not just "hidden from the list") - an archived lead is as good as gone
  // for anyone but the MD, who alone can also restore it.
  if (lead.archived && req.crmRole !== 'md') return next(new ApiError('Lead not found.', 404));
  assertCanViewLead(lead, req);
  const [activities, stageHistory] = await Promise.all([
    Activity.find({ lead: lead._id }).sort({ createdAt: 1 }),
    StageHistory.find({ lead: lead._id }).sort({ createdAt: 1 }),
  ]);
  // Change Request 2, item 3: the lead's own first-reply figures, computed by the same service
  // the Dashboard/Performance metrics use (working hours from the ORIGINAL submission time).
  const hours = hoursToFirstReply(lead);
  const firstReply = {
    originAt: leadOriginAt(lead),
    at: lead.firstReplyAt,
    via: lead.firstReplyVia || null,
    workingHours: hours == null ? null : Math.round(hours * 10) / 10,
    withinSla: hours == null ? null : hours <= SLA_WORKING_HOURS,
    slaWorkingHours: SLA_WORKING_HOURS,
  };
  res.status(200).json(apiResponse('Lead retrieved successfully', true, { lead, activities, stageHistory, firstReply }));
});

// Pending Fixes item 1: "Add an Owner control to New Lead... MD and admin can set it." A sales or
// technical login can still create a lead; it just can never hand-pick who it lands on - that
// field is silently dropped for them server-side (defense in depth - the New Lead form never shows
// it to begin with), falling back to intakeLead's own creator/auto-assign default.
exports.createLead = asyncHandler(async (req, res) => {
  // 30 Nov 2026 (B2): "Assign Handled by" = MD, BDM, Marketing Coordinator (and admin / S&C Director).
  const canSetOwner = ASSIGNERS.includes(req.crmRole);
  const input = canSetOwner ? req.body : { ...req.body, owner: undefined };
  const { lead, created } = await leadService.intakeLead(input, { userId: req.user._id });
  // Contacts tab (Developer Request, 22 Dec 2026, section 4: "Contacts from the website form and
  // other lead sources appear here automatically") - the manual "New Lead" form is the other of the
  // two call sites for this best-effort hook (the other is leadIntakeService.js#processIntake,
  // covering every automated/CSV channel); never inside leadService.js#intakeLead itself.
  try {
    // eslint-disable-next-line global-require
    const { autoCreateContactFromLead } = require('../../services/crm/contactAutoCreateService');
    await autoCreateContactFromLead(lead, { userId: req.user._id });
  } catch (err) {
    console.error(`[CRM] auto-create-contact failed for lead ${lead?.refCode || lead?._id}: ${err.message}`);
  }
  res.status(created ? 201 : 200).json(apiResponse(created ? 'Lead created successfully' : 'A lead for this phone number already exists - merged.', true, lead));
});

exports.changeStage = asyncHandler(async (req, res) => {
  const lead = await leadService.changeStage(req.params.id, req.body, { userId: req.user._id, role: req.crmRole, actor: req.user });
  res.status(200).json(apiResponse('Lead stage updated successfully', true, lead));
});

// PATCH /leads/:id - CRM Changes Required, item 1 (set the governorate so a failed Deal Engine
// sync can be retried). Technical cannot edit customer details.
exports.updateLeadDetails = asyncHandler(async (req, res) => {
  const lead = await leadService.updateLeadDetails(req.params.id, req.body, { userId: req.user._id });
  res.status(200).json(apiResponse('Lead updated successfully', true, lead));
});

exports.reassignLead = asyncHandler(async (req, res) => {
  const lead = await leadService.reassignLead(req.params.id, req.body.owner || null, { userId: req.user._id, role: req.crmRole, actor: req.user });
  res.status(200).json(apiResponse('Lead reassigned successfully', true, lead));
});

// PATCH /leads/:id/technical-assignee - 30 Nov 2026 (A1 / B2): the technical task (Site Visit and
// Request Proposal) of a lead. MD, BDM, Marketing Coordinator, S&C Director, admin (route gate).
exports.assignTechnical = asyncHandler(async (req, res) => {
  const lead = await leadService.assignTechnical(req.params.id, req.body.technicalAssignee || null, { userId: req.user._id, role: req.crmRole, actor: req.user });
  res.status(200).json(apiResponse('Technical task updated', true, lead));
});

// PATCH /leads/:id/archive and /leads/:id/restore - MD only (requireCrmRole('md') on the route),
// acceptance report finding 7. Soft-delete only - see leadService.js#setLeadArchived.
exports.archiveLead = asyncHandler(async (req, res) => {
  const lead = await leadService.setLeadArchived(req.params.id, true, { userId: req.user._id, reason: req.body.reason });
  res.status(200).json(apiResponse('Lead archived successfully', true, lead));
});

exports.restoreLead = asyncHandler(async (req, res) => {
  const lead = await leadService.setLeadArchived(req.params.id, false, { userId: req.user._id });
  res.status(200).json(apiResponse('Lead restored successfully', true, lead));
});

// POST /leads/:id/comments - Developer Note Rev 01, L1.
exports.addComment = asyncHandler(async (req, res) => {
  const comment = await leadService.addComment(req.params.id, req.body.body, { userId: req.user._id });
  res.status(201).json(apiResponse('Comment added', true, comment));
});

// GET /leads/customer-search?keyword= - Developer Note Rev 01, M3: existing customers and their
// Deal Engine projects (code, name, deal number, kWp estimate, outcome) - no prices.
exports.searchCustomersWithProjects = asyncHandler(async (req, res) => {
  // eslint-disable-next-line global-require
  const sharedCustomers = require('../../services/customer/sharedCustomerService');
  // eslint-disable-next-line global-require
  const CommercialProject = require('../../models/commercial/commercialProjectModel');
  const customers = await sharedCustomers.searchCustomers(req.query.keyword, 10);
  const projects = customers.length
    ? await CommercialProject.find({ customer: { $in: customers.map(c => c._id) }, archived: { $ne: true } }).select('customer projectCode name dealNumber category outcome estimatedKwp').sort({ createdAt: -1 }).lean()
    : [];
  res.status(200).json(apiResponse('Customers', true, customers.map(c => ({ ...c, projects: projects.filter(p => String(p.customer) === String(c._id)) }))));
});

// POST /leads/size-suggestion - Developer Note Rev 01, L3: the configurator rules (utils/crm/leadSize.js).
exports.suggestLeadSize = asyncHandler(async (req, res) => {
  const { segment, monthlyBillEgp, monthlyKwh, pumpHp } = req.body || {};
  // The yield is Pricing Config's quick-estimate yield - the same value the website calculator uses.
  const yieldKwhPerKwp = await quickEstimateYield();
  res.status(200).json(apiResponse('Size suggestion', true, suggestSize({ segment, monthlyBillEgp, monthlyKwh, pumpHp }, { yieldKwhPerKwp })));
});

exports.recordActivity = asyncHandler(async (req, res) => {
  const activity = await leadService.recordActivity(req.params.id, req.body, { userId: req.user._id });
  res.status(201).json(apiResponse('Activity recorded successfully', true, activity));
});

// GET /leads/export - the Marketing Dashboard's weekly CSV (services/crm/leadExportService.js),
// on-demand for a logged-in CRM user (gated by requireCrmAccess on this router).
exports.exportLeads = asyncHandler(async (req, res) => {
  const rows = await buildLeadExportRows();
  await exportToCsv(res, `reservia-crm-leads-${new Date().toISOString().slice(0, 10)}.csv`, EXPORT_HEADERS, rows);
});

// GET /leads/export-cron - the SAME export for an external scheduler (Vercel Cron), authenticated
// with `Authorization: Bearer <CRON_SECRET>` instead of a user session - mirrors
// backup.controller.js#cronBackup's exact check (length-matched, constant-time compare; disabled
// entirely unless CRON_SECRET is at least 16 characters).
exports.exportLeadsCron = asyncHandler(async (req, res, next) => {
  const secret = process.env.CRON_SECRET || '';
  const given = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const ok = secret.length >= 16 && given.length === secret.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(secret));
  if (!ok) return next(new ApiError('Not allowed.', 401));
  const rows = await buildLeadExportRows();
  await exportToCsv(res, `reservia-crm-leads-${new Date().toISOString().slice(0, 10)}.csv`, EXPORT_HEADERS, rows);
});

// ---------------------------------------------------------------- CRM -> Commercial handoff (QA B5)

/** POST /crm/leads/:id/commercial-sync - re-runs the Commercial sync for the lead's current stage (retry after a failure). */
exports.retryCommercialSync = asyncHandler(async (req, res) => {
  // eslint-disable-next-line global-require
  const { retrySync } = require('../../services/crm/commercialHandoffService');
  const result = await retrySync(req.params.id, { userId: req.user._id });
  const lead = await Lead.findById(req.params.id);
  if (!result.ok) {
    return res.status(422).json(apiResponse(`Deal Engine sync failed: ${result.error}`, false, { lead, error: result.error }));
  }
  res.status(200).json(apiResponse(result.skipped ? 'Nothing to send to the Deal Engine for this lead.' : 'Synchronized with the Deal Engine.', true, { lead, identifiers: result.identifiers || null }));
});

/** GET /crm/leads/:id/commercial-sync - the append-only sync history for this lead. */
exports.getCommercialSyncLog = asyncHandler(async (req, res) => {
  // eslint-disable-next-line global-require
  const CommercialSyncEvent = require('../../models/commercial/commercialSyncEventModel');
  const events = await CommercialSyncEvent.find({ lead: req.params.id }).sort({ createdAt: -1 }).limit(50).populate({ path: 'actor', select: 'name' }).lean();
  res.status(200).json(apiResponse('Deal Engine sync history', true, events));
});
