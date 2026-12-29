const asyncHandler = require('express-async-handler');
const CommercialRevision = require('../../models/commercial/commercialRevisionModel');
const CommercialProject = require('../../models/commercial/commercialProjectModel');
const ApiError = require('../../utils/apiError');
const apiResponse = require('../../utils/apiResponse');
const revisionService = require('../../services/commercial/revisionService');
const createPrService = require('../../services/commercial/createPrService');
const pricingConfigService = require('../../services/commercial/pricingConfigService');
const { waitingOn, optionTierSummaryForRole } = require('../../services/commercial/approvalService');
const { optionCapacity, liveKey } = require('../../services/commercial/revisionOptions');
const revisionOptions = require('../../services/commercial/revisionOptions');
const { saveManualLineToPriceBook } = require('../../services/commercial/savePriceBookItem');
const categoryRegistry = require('../../utils/commercial/categoryRegistry');
const boqExport = require('../../services/commercial/boqExportService');
const { setFileHeaders } = require('../../utils/contentDisposition');
const { submitToWorkflow } = require('../../services/workflow/workflowIntegration');
const {
  shapeRevisionForRole, assertEngineeringInputWriteAllowed, assertPricingWriteAllowed,
  isPolicyLeverOverride, assertOverrideReasonGiven, PROJECT_TAB_MATRIX, widestLevel, canView,
  canSeePricing, canSeeCosts, guardPriceWrites, redactMoney, scrubMoneyText,
} = require('../../utils/commercial/dealEnginePermissions');

/**
 * What a recalculation changed, for the dashboard's notification - with money stripped for roles
 * that may not see BOQ costs or pricing (R12, the same matrix as shapeRevisionForRole).
 */
function summaryForRole(summary, roles) {
  if (!summary) return null;
  // Pricing confidentiality: no totals, no unit prices, and no amounts inside changed descriptions
  // for a role without cost access; a cost-only role (Technical) keeps costs, loses selling figures.
  if (!canSeeCosts(roles)) {
    const r = redactMoney(summary);
    r.changedLines = (r.changedLines || []).map(l => (l.description ? { ...l, description: { from: scrubMoneyText(l.description.from), to: scrubMoneyText(l.description.to) } } : l))
      .filter(l => l.change !== 'changed' || l.qty || (l.description && l.description.from !== l.description.to));
    delete r.linesWithPriceNotes;
    return r;
  }
  const costs = canView(widestLevel(PROJECT_TAB_MATRIX.boqCosts, roles));
  // Selling figures (net / gross) for selling roles only - Technical's 'limited' Pricing access is the two percentages.
  const pricing = canSeePricing(roles) && canView(widestLevel(PROJECT_TAB_MATRIX.pricing, roles));
  const money = t => ({ boqTotal: costs ? t.boqTotal : undefined, netExclVat: pricing ? t.netExclVat : undefined, grossInclVat: pricing ? t.grossInclVat : undefined });
  const lines = summary.changedLines
    .map(({ unitPrice, ...rest }) => (costs ? { ...rest, unitPrice } : rest))
    .filter(l => costs || l.change !== 'changed' || l.qty || l.description);
  return { ...summary, previous: money(summary.previous), current: money(summary.current), changedLines: lines };
}

/** R7/R9: the Sales-limits row and the active policy version that apply to a project - its own Pricing Config (global + its overrides), its category/sector. */
async function salesLimitsForProject(project) {
  const config = await pricingConfigService.getEffectiveConfig(project._id);
  return { salesLimits: pricingConfigService.salesLimitsFor(config, project.category), policyVersion: config.version };
}

/** R11: records who overrode a policy lever on this deal, with the reason, so Approvals shows the MD. */
async function recordPolicyOverride(revision, { userId, userName, reason, policyVersion }) {
  revision.policyOverride = { active: true, reason: String(reason).trim().slice(0, 500), by: userId, byName: userName || null, at: new Date(), policyVersion };
  await revision.save();
  return revision;
}

// A basic-mode revision has no engineering input yet: the first one is checked like a first revision.
const storedInputOf = revision => (revision?.engineeringInput && Object.keys(revision.engineeringInput).length ? revision.engineeringInput : undefined);

const STAGE_POPULATE = ['stage1.approver', 'stage2.approver', 'md.approver'].map(path => ({ path, select: 'name' }));

function withWaitingOn(revision) {
  const data = revision.toObject();
  data.waitingOn = waitingOn(revision);
  // Developer Note Rev 01: the option the response's top-level fields hold (P2 - the edited
  // option), each option's capacity (P4 - design kWp / battery kWh, not money) and the option-set
  // tier (P6 - added per role in shapeForRole below).
  data.viewOptionKey = revision.optionSetActive && revision.options?.length ? liveKey(revision) : null;
  if (Array.isArray(data.options)) data.options = data.options.map(o => ({ ...o, capacity: optionCapacity(o) }));
  // L5: the design capacity of what this response shows (the edited option), next to the project's estimate.
  data.capacity = optionCapacity(data);
  data.$tierSource = revision;
  return data;
}

/** shapeRevisionForRole + the role-aware option tier summary (GP for selling roles only). */
function shapeForRole(data, roles) {
  const source = data.$tierSource;
  delete data.$tierSource;
  const out = shapeRevisionForRole(data, roles);
  if (source) out.optionTier = optionTierSummaryForRole(source, roles);
  return out;
}

// R12: pricing/feasibility/BOQ-cost fields are stripped from the response for roles the tab
// matrix hides them from (Technical/Procurement/Member for Pricing and Feasibility; Procurement/
// Member for BOQ costs) - see dealEnginePermissions.js#shapeRevisionForRole.
// BOQ Pricing tab (2 Dec 2026): the full pricing breakdown - the MD only (route + service both check).
exports.getPricingBreakdown = asyncHandler(async (req, res) => {
  // eslint-disable-next-line global-require
  const data = await require('../../services/commercial/pricingBreakdownService').pricingBreakdown(req.params.id, { roles: req.commercialRoles });
  res.status(200).json(apiResponse('Pricing breakdown', true, data));
});

exports.getRevision = asyncHandler(async (req, res, next) => {
  const revision = await CommercialRevision.findById(req.params.id).populate(STAGE_POPULATE).populate({ path: 'boqLines.vendor', select: 'code legalName status' });
  if (!revision) return next(new ApiError('Revision not found.', 404));
  res.status(200).json(apiResponse('Revision retrieved successfully', true, shapeForRole(withWaitingOn(revision), req.commercialRoles)));
});

// Feature 2 - BOQ line vendor selection.
exports.setBoqLineVendor = asyncHandler(async (req, res) => {
  const revision = await revisionService.setBoqLineVendor(req.params.id, decodeURIComponent(req.params.component), req.body?.supplierId, { role: req.commercialRole });
  res.status(200).json(apiResponse('BOQ line vendor updated', true, shapeForRole(withWaitingOn(revision), req.commercialRoles)));
});

// Supplier price comparison - choose the supplier whose offer prices a BOQ line (or reset to Best Price).
exports.selectBoqLineSupplier = asyncHandler(async (req, res, next) => {
  const current = await CommercialRevision.findById(req.params.id).populate({ path: 'project', select: 'category' });
  if (!current) return next(new ApiError('Revision not found.', 404));
  const { salesLimits } = await salesLimitsForProject(current.project);
  const supplierId = (req.body && req.body.supplierId) || null;
  const revision = await revisionService.selectBoqLineSupplier(req.params.id, decodeURIComponent(req.params.component), supplierId, {
    roles: req.commercialRoles, userId: req.user._id, userName: req.user.name || null, expectedUnitPrice: req.body && req.body.expectedUnitPrice != null ? req.body.expectedUnitPrice : null, salesLimits,
  });
  const data = shapeForRole(withWaitingOn(revision), req.commercialRoles);
  res.status(200).json(apiResponse(supplierId ? 'BOQ line supplier selected - the revision was recalculated' : 'BOQ line reset to Best Price - the revision was recalculated', true, { ...data, recalcSummary: summaryForRole(revision.$locals.recalcSummary, req.commercialRoles) }));
});

// Feature 3/B4 - Create PR (a real ERP Purchase Order) from a BOQ line.
exports.getBoqLineProcurementStatus = asyncHandler(async (req, res) => {
  const status = await createPrService.getBoqLineProcurementStatus(req.params.id, decodeURIComponent(req.params.component));
  // Purchase Order amounts are BOQ money - quantities and statuses only for non-pricing roles.
  res.status(200).json(apiResponse('BOQ line procurement status', true, canSeeCosts(req.commercialRoles) ? status : redactMoney(status)));
});
exports.createPr = asyncHandler(async (req, res) => {
  const requisition = await createPrService.createPrFromBoqLine(req.params.id, decodeURIComponent(req.params.component), { supplierId: req.body?.supplierId, quantity: req.body?.quantity }, { role: req.commercialRole, roles: req.commercialRoles });
  // With an approval workflow active for Purchase Orders, this draft enters it like any other.
  await submitToWorkflow(requisition._id, req.user);
  const data = requisition.toJSON();
  res.status(201).json(apiResponse('Purchase Order created', true, canSeeCosts(req.commercialRoles) ? data : redactMoney(data)));
});

/**
 * Recomputes the CURRENT revision's engineering/BOQ/pricing from new inputs - resets any already-
 * signed-off stage per the re-approval rule. `applyCurrentConfig: true` re-prices the revision with
 * the CURRENT Finance pricing configuration (an explicit user action; otherwise the revision keeps
 * the levers it was priced with).
 *
 * R3/R9/R12: this is the ONE write endpoint for engineering input, manual overrides and pricing
 * together (there is no separate "edit pricing" endpoint) - so the field-level gate has to inspect
 * THIS request's specific keys, not just the route. A Sales user sending overheadPct, or a
 * Technical user sending a customer feasibility key, is refused with a 403 naming the field -
 * never silently accepted and never only hidden in the browser (A3/A8: a direct API request must
 * be refused exactly like the UI would refuse it).
 */
exports.recomputeRevision = asyncHandler(async (req, res, next) => {
  const { engineeringInput, manualOverrides, pricingOverrides, applyCurrentConfig, overrideReason } = req.body;
  assertEngineeringInputWriteAllowed(req.commercialRoles, engineeringInput);
  assertPricingWriteAllowed(req.commercialRoles, pricingOverrides);
  const isOverride = isPolicyLeverOverride(req.commercialRoles, pricingOverrides);
  if (isOverride) assertOverrideReasonGiven(overrideReason);
  const current = await CommercialRevision.findById(req.params.id).populate({ path: 'project', select: 'category outcome dealNumber' });
  if (!current) return next(new ApiError('Revision not found.', 404));
  // Won to ERP Handover (19 Nov 2026), W4: once the deal is Won, the ERP project is created
  // straight from this revision's BOQ/pricing - recalculating it afterwards would silently drift
  // from what the customer signed and what the ERP already has. Locked; the way forward is a new
  // revision (createRevisionForProject below), which goes through Stage 1/2/MD approval again
  // before it can be issued - the existing approval machinery already covers "MD approves the
  // variation", so no new approval step is added here.
  if (current.project.outcome === 'Won') {
    throw new ApiError(`Deal ${current.project.dealNumber || ''} is Won - this revision is locked and can no longer be recalculated. Create a new revision for any further change.`, 400);
  }
  // Pricing confidentiality: a non-pricing role (Technical, BDM, Procurement...) can not type a price
  // (price inputs, unit-price overrides, re-applying the pricing levers), and the price inputs it
  // never saw are kept rather than wiped by its form.
  const safeInput = guardPriceWrites(req.commercialRoles, { engineeringInput, storedInput: storedInputOf(current), manualOverrides, storedLines: current.boqLines, applyCurrentConfig: applyCurrentConfig === true });
  const { salesLimits, policyVersion } = await salesLimitsForProject(current.project);
  let revision = await revisionService.recomputeCurrentRevision(req.params.id, safeInput, {
    manualOverrides, pricingOverrides, applyCurrentConfig: applyCurrentConfig === true, userId: req.user._id,
    roles: req.commercialRoles, salesLimits,
  });
  const summary = revision.$locals.recalcSummary;
  if (isOverride) revision = await recordPolicyOverride(revision, { userId: req.user._id, userName: req.user.name, reason: overrideReason, policyVersion });
  const data = shapeForRole(withWaitingOn(revision), req.commercialRoles);
  data.recalcSummary = summaryForRole(summary, req.commercialRoles);
  const n = data.recalcSummary ? data.recalcSummary.changedLines.length : 0;
  const what = n ? `${n} BOQ line(s) changed` : 'no BOQ line changed (same inputs and prices)';
  res.status(200).json(apiResponse(`Revision ${revision.revisionNumber} recalculated and saved - ${what}.`, true, data));
});

/**
 * A4: POST /commercial/revisions/:id/refresh-prices - re-applies the price rule to the AUTO lines
 * (quantities kept), flags OVERRIDE lines with a cheaper valid quote, names lines whose item is gone.
 */
exports.refreshPrices = asyncHandler(async (req, res) => {
  const revision = await revisionService.refreshPrices(req.params.id, { roles: req.commercialRoles, userId: req.user._id, userName: req.user.name || null });
  const summary = revision.$locals.recalcSummary || {};
  const data = shapeForRole(withWaitingOn(revision), req.commercialRoles);
  data.recalcSummary = summaryForRole(summary, req.commercialRoles);
  data.refresh = { missingItems: summary.missingItems || [], cheaperQuotes: summary.cheaperQuotes || [], approvalsReset: summary.approvalsReset || [] };
  // Cheaper quotes are prices: named for the cost roles only (summaryForRole strips them otherwise).
  if (!canSeeCosts(req.commercialRoles)) data.refresh.cheaperQuotes = data.refresh.cheaperQuotes.map(q => ({ component: q.component }));
  const parts = [`Prices refreshed on revision ${revision.revisionNumber}`];
  if (data.refresh.missingItems.length) parts.push(`${data.refresh.missingItems.length} line(s) lost their Price Book item: ${data.refresh.missingItems.map(m => m.component).join(', ')}`);
  if (data.refresh.cheaperQuotes.length) parts.push(`${data.refresh.cheaperQuotes.length} override line(s) have a cheaper valid quote`);
  res.status(200).json(apiResponse(`${parts.join(' - ')}.`, true, data));
});

/**
 * Part A3: PATCH /commercial/revisions/:id/line-pricing { lines: [{ component, categoryAdditionPct?,
 * discountPct?, supplierDiscountPct? }] } (fractions). MD, BDM, Sales Engineer, Technical Engineer
 * (PROJECT_TAB_MATRIX.boqMarkup). Re-prices the revision in place, resets its sign-offs, and answers
 * with the revision shaped for the caller's role - the Technical Engineer gets the percentages back,
 * never a selling price or a supplier discount (BOQ_LINE_SUPPLIER_DISCOUNT_FIELDS is held to the
 * same confidentiality tier as margin, not the wider "cost role" unitPrice/total/netTotal already
 * get - see dealEnginePermissions.js#shapeRevisionForRole/costBoqLine).
 */
/**
 * Project Pricing Config tab: POST /commercial/revisions/:id/apply-pricing-config - re-prices the
 * current revision's stored BOQ with the project's Pricing Config (revisionService.applyPricingConfig).
 * MD only (route + service).
 */
exports.applyPricingConfig = asyncHandler(async (req, res) => {
  const revision = await revisionService.applyPricingConfig(req.params.id, { roles: req.commercialRoles, userId: req.user._id, userName: req.user.name || null });
  const summary = revision.$locals.recalcSummary || {};
  const data = shapeForRole(withWaitingOn(revision), req.commercialRoles);
  data.recalcSummary = summary;
  res.status(200).json(apiResponse('Revision re-priced with the project Pricing Config', true, data));
});

exports.setLinePricing = asyncHandler(async (req, res) => {
  const lines = req.body && Array.isArray(req.body.lines) ? req.body.lines : null;
  const current = await CommercialRevision.findById(req.params.id).select('project').populate({ path: 'project', select: 'category' });
  if (!current) throw new ApiError('Revision not found.', 404);
  const config = await pricingConfigService.getEffectiveConfig(current.project._id);
  const revision = await revisionService.setLinePricing(req.params.id, lines, {
    roles: req.commercialRoles, userId: req.user._id, userName: req.user.name || null,
    salesLimits: pricingConfigService.salesLimitsFor(config, current.project.category),
    personalLimits: pricingConfigService.personalLimitsFor(config, req.user._id),
  });
  const summary = revision.$locals.recalcSummary || {};
  const data = shapeForRole(withWaitingOn(revision), req.commercialRoles);
  data.linePricing = {
    changed: summary.linePricingChanged || [],
    approvalsReset: summary.approvalsReset || [],
    // Which lines are below cost is a selling fact: named for the roles that see selling prices only.
    belowCostLines: canView(widestLevel(PROJECT_TAB_MATRIX.boqSelling, req.commercialRoles)) ? summary.belowCostLines || [] : undefined,
  };
  const n = data.linePricing.changed.length;
  res.status(200).json(apiResponse(n ? `${n} BOQ line(s) re-priced${data.linePricing.approvalsReset.length ? ' - earlier sign-offs were reset' : ''}.` : 'Nothing changed.', true, data));
});

/**
 * Deal Engine - BOQ export of ONE stored revision (the current one unless the dashboard selected a
 * historical one): ?format=xlsx (default) or csv. Generated from MongoDB, never from browser state.
 */
exports.exportBoq = asyncHandler(async (req, res) => {
  const format = String(req.query.format || 'xlsx').toLowerCase();
  if (!['xlsx', 'csv'].includes(format)) throw new ApiError('Export format must be xlsx or csv.', 400);
  const ctx = { roles: req.commercialRoles, user: req.user, customer: req.query.customer === 'true' };
  const file = format === 'csv' ? await boqExport.buildCsv(req.params.id, ctx) : await boqExport.buildXlsx(req.params.id, ctx);
  setFileHeaders(res, { fileName: file.fileName, contentType: file.contentType, size: file.buffer.length });
  res.status(200).end(file.buffer);
});

/** Creates a brand-new revision (never edits a previous one) against the same project. Same field-level gate as recompute above. */
exports.createRevisionForProject = asyncHandler(async (req, res, next) => {
  const { engineeringInput, manualOverrides, pricingOverrides, overrideReason, requestId, lineDecisions } = req.body;
  assertEngineeringInputWriteAllowed(req.commercialRoles, engineeringInput);
  assertPricingWriteAllowed(req.commercialRoles, pricingOverrides);
  const isOverride = isPolicyLeverOverride(req.commercialRoles, pricingOverrides);
  if (isOverride) assertOverrideReasonGiven(overrideReason);
  const project = await CommercialProject.findById(req.params.projectId).select('category');
  if (!project) return next(new ApiError('Deal Engine project not found.', 404));
  const previous = await CommercialRevision.findOne({ project: project._id, isCurrent: true }).select('engineeringInput boqLines').lean();
  await categoryRegistry.load();
  const safeInput = guardPriceWrites(req.commercialRoles, { engineeringInput, storedInput: storedInputOf(previous), manualOverrides, storedLines: previous?.boqLines });
  const { salesLimits, policyVersion } = await salesLimitsForProject(project);
  let revision = await revisionService.createRevision(req.params.projectId, safeInput, {
    manualOverrides, pricingOverrides, userId: req.user._id, roles: req.commercialRoles, salesLimits, requestId, lineDecisions,
  });
  const duplicate = !!revision.$locals?.duplicateOf;
  if (isOverride) revision = await recordPolicyOverride(revision, { userId: req.user._id, userName: req.user.name, reason: overrideReason, policyVersion });
  const message = duplicate
    ? `Revision ${revision.revisionNumber} was already created from these inputs a moment ago - no duplicate revision was added.`
    : `Revision ${revision.revisionNumber} calculated and created.`;
  res.status(duplicate ? 200 : 201).json(apiResponse(message, true, shapeForRole(withWaitingOn(revision), req.commercialRoles)));
});

// ------------------------------------------------------------------ BOQ-tab lines (1 Dec 2026)
// Each change recalculates the revision through the normal path; the response is shaped for the role
// (no cost or selling figure to a role that may not see it) with the recalculation summary.
async function respondRecalculated(res, revision, roles, message) {
  const summary = revision.$locals.recalcSummary;
  const data = shapeForRole(withWaitingOn(revision), roles);
  data.recalcSummary = summaryForRole(summary, roles);
  res.status(200).json(apiResponse(message, true, data));
}
const actor = req => ({ roles: req.commercialRoles, userId: req.user._id, userName: req.user.name || null });

exports.addManualLine = asyncHandler(async (req, res) => {
  const revision = await revisionService.addManualLine(req.params.id, req.body || {}, actor(req));
  await respondRecalculated(res, revision, req.commercialRoles, 'BOQ line added and the revision recalculated.');
});
exports.updateManualLine = asyncHandler(async (req, res) => {
  const revision = await revisionService.updateManualLine(req.params.id, req.params.lineId, req.body || {}, actor(req));
  await respondRecalculated(res, revision, req.commercialRoles, 'BOQ line updated and the revision recalculated.');
});
exports.removeManualLine = asyncHandler(async (req, res) => {
  const revision = await revisionService.removeManualLine(req.params.id, req.params.lineId, actor(req));
  await respondRecalculated(res, revision, req.commercialRoles, 'BOQ line removed and the revision recalculated.');
});
exports.copyManualLine = asyncHandler(async (req, res) => {
  const revision = await revisionService.copyManualLine(req.params.id, req.params.lineId, actor(req));
  await respondRecalculated(res, revision, req.commercialRoles, 'BOQ line copied and the revision recalculated.');
});
exports.reorderManualLines = asyncHandler(async (req, res) => {
  const revision = await revisionService.reorderManualLines(req.params.id, req.body?.order, actor(req));
  await respondRecalculated(res, revision, req.commercialRoles, 'BOQ lines reordered.');
});
exports.editGeneratedLine = asyncHandler(async (req, res) => {
  const revision = await revisionService.editGeneratedLine(req.params.id, req.params.component, req.body || {}, actor(req));
  await respondRecalculated(res, revision, req.commercialRoles, 'BOQ line updated and the revision recalculated.');
});
exports.restoreAllLines = asyncHandler(async (req, res) => {
  const revision = await revisionService.restoreAllLines(req.params.id, actor(req));
  await respondRecalculated(res, revision, req.commercialRoles, 'Removed lines restored and the revision recalculated.');
});
exports.setScope = asyncHandler(async (req, res) => {
  assertEngineeringInputWriteAllowed(req.commercialRoles, req.body?.engineeringInput);
  const revision = await revisionService.setScope(req.params.id, req.params.key, req.body || {}, actor(req));
  await respondRecalculated(res, revision, req.commercialRoles, 'Scope saved and the revision recalculated.');
});
exports.removeScope = asyncHandler(async (req, res) => {
  assertEngineeringInputWriteAllowed(req.commercialRoles, { scope: req.params.key });
  const revision = await revisionService.removeScope(req.params.id, req.params.key, actor(req));
  await respondRecalculated(res, revision, req.commercialRoles, 'Scope removed and the revision recalculated.');
});
exports.setWarningReason = asyncHandler(async (req, res) => {
  assertEngineeringInputWriteAllowed(req.commercialRoles, { warningReason: true });
  const revision = await revisionService.setWarningReason(req.params.id, req.params.code, req.body || {}, actor(req));
  await respondRecalculated(res, revision, req.commercialRoles, 'Reason saved.');
});
exports.classifyBoqLine = asyncHandler(async (req, res) => {
  const revision = await revisionService.setLineClassification(req.params.id, req.params.component, req.body || {}, actor(req));
  await respondRecalculated(res, revision, req.commercialRoles, 'Line classification saved.');
});
exports.setTargetPrice = asyncHandler(async (req, res) => {
  const revision = await revisionService.setTargetPrice(req.params.id, req.body || {}, actor(req));
  await respondRecalculated(res, revision, req.commercialRoles, 'Target price applied.');
});
exports.saveToPriceBook = asyncHandler(async (req, res) => {
  // Not lean: ?option=B reads that option's own lines.
  const revision = (await CommercialRevision.findById(req.params.id))?.toObject();
  const line = revision?.manualLines?.find(m => String(m._id) === req.params.lineId);
  if (!line) throw new ApiError('That BOQ line was not added on the BOQ tab (or was already removed).', 404);
  let vatPct = revision.pricing?.vatPct;
  if (typeof vatPct !== 'number') {
    const project = await CommercialProject.findById(revision.project).select('country').lean();
    vatPct = pricingConfigService.vatFor(await pricingConfigService.getEffectiveConfig(revision.project), project?.country);
  }
  const { status, item } = await saveManualLineToPriceBook({ line, vatPct, updateExisting: req.body?.updateExisting === true, user: req.user, roles: req.commercialRoles });
  const message = { created: 'Saved to the Price Book.', updated: 'The Price Book item was updated.', exists: 'This item is already in the Price Book.' }[status];
  res.status(200).json(apiResponse(message, true, { status, item }));
});
exports.setItemPick = asyncHandler(async (req, res) => {
  const clear = req.method === 'DELETE';
  const revision = await revisionService.setItemPick(req.params.id, req.params.component, clear ? null : req.body || {}, actor(req));
  await respondRecalculated(res, revision, req.commercialRoles, clear ? 'Price Book item cleared and the revision recalculated.' : 'Price Book item chosen and the revision recalculated.');
});

// ------------------------------------------------------------------ Options (DE-CR-OPT-01, 14 Dec 2026)
// A revision's options are redacted exactly like its top level (shapeRevisionForRole runs the same
// rules on each entry of `options[]`) - every response below goes through it, never a raw revision.

exports.addOption = asyncHandler(async (req, res) => {
  const { fromKey, name, omSection } = req.body || {};
  // P7 Scope template "with O&M" - the O&M fee is a selling figure: only a role that may set it.
  if (omSection && !canSeePricing(req.commercialRoles)) throw new ApiError('The O&M section is set by the selling roles.', 403);
  const { revision } = await revisionService.addOption(req.params.id, { fromKey: fromKey || 'A', name, userId: req.user._id, omSection });
  res.status(201).json(apiResponse(`Option added.`, true, shapeForRole(withWaitingOn(revision), req.commercialRoles)));
});

/**
 * P7 (client retest 18 Dec 2026): POST /:id/options/template { template: 'size' | 'equipment', fromKey,
 * sizePct | tierIndex, name? } - adds an option from a Pricing Config template and calculates it through
 * the normal option recalculation (same permission rules as Engineering Input).
 */
exports.addOptionFromTemplate = asyncHandler(async (req, res) => {
  const { template, fromKey, sizePct, tierIndex, name } = req.body || {};
  assertEngineeringInputWriteAllowed(req.commercialRoles, { kWp: 1 });
  const revision = await revisionService.addOptionFromTemplate(req.params.id, { template, fromKey: fromKey || 'A', sizePct, tierIndex, name, userId: req.user._id, roles: req.commercialRoles });
  const data = shapeForRole(withWaitingOn(revision), req.commercialRoles);
  data.recalcSummary = summaryForRole(revision.$locals.recalcSummary || {}, req.commercialRoles);
  data.templateNote = revision.$locals.templateNote || null;
  res.status(201).json(apiResponse(`Option ${revision.$locals.templateOptionKey} added from the template and calculated. ${revision.$locals.templateNote || ''}`.trim(), true, data));
});

/** P7: GET /:id/options/templates - the Pricing Config templates this revision can use (no prices). */
exports.getOptionTemplates = asyncHandler(async (req, res, next) => {
  const revision = await CommercialRevision.findById(req.params.id).populate({ path: 'project', select: 'category' });
  if (!revision) return next(new ApiError('Revision not found.', 404));
  // eslint-disable-next-line global-require
  const settings = require('../../services/commercial/dealEngineSettings').engineSettings(await require('../../services/commercial/pricingConfigService').getEffectiveConfig(revision.project._id));
  const t = settings.optionTemplates || {};
  const applicable = ['On-Grid C&I', 'Utility Scale'].includes(revision.project.category);
  res.status(200).json(apiResponse('Option templates', true, {
    applicable,
    sizePctOfConsumption: applicable ? t.sizePctOfConsumption || [] : [],
    equipmentTiers: applicable ? (t.equipmentTiers || []).map((x, i) => ({ index: i, name: x.name, module: x.pvModuleModel || x.pvModuleKey, inverter: x.inverterModel || x.inverterKey || null })) : [],
  }));
});

exports.renameOption = asyncHandler(async (req, res) => {
  const revision = await revisionService.renameRevisionOption(req.params.id, req.params.key, req.body?.name);
  res.status(200).json(apiResponse('Option renamed.', true, shapeForRole(withWaitingOn(revision), req.commercialRoles)));
});

exports.setRecommendedOption = asyncHandler(async (req, res) => {
  const revision = await revisionService.setOptionRecommended(req.params.id, req.params.key);
  res.status(200).json(apiResponse(`Option ${req.params.key} set as Recommended.`, true, shapeForRole(withWaitingOn(revision), req.commercialRoles)));
});

exports.removeOption = asyncHandler(async (req, res) => {
  const revision = await revisionService.removeRevisionOption(req.params.id, req.params.key, { userId: req.user._id });
  res.status(200).json(apiResponse(`Option ${req.params.key} removed. The option set must be approved again.`, true, shapeForRole(withWaitingOn(revision), req.commercialRoles)));
});

/** P1: PATCH /:id/options/:key/include { include: boolean } - the "Include in proposal" tick (at least one stays ticked). */
/**
 * Developer Note Rev 01, M4: the O&M section of the edited option (GET) / set it (PATCH). The fee is a
 * selling figure - selling roles only; it is computed from the option's current design kWp and the
 * MD's O&M policy, per option, and never added to the EPC price.
 */
async function omSectionView(revision, roles) {
  if (!canSeePricing(roles)) throw new ApiError('The O&M fee is selling information.', 403);
  // eslint-disable-next-line global-require
  const { omOfferFor } = require('../../services/commercial/omSection');
  // eslint-disable-next-line global-require
  const { engineSettings } = require('../../services/commercial/dealEngineSettings');
  const project = await CommercialProject.findById(revision.project?._id || revision.project).select('category subCategory').lean();
  const config = await require('../../services/commercial/pricingConfigService').getActiveConfig(); // eslint-disable-line global-require
  const policy = engineSettings(config).om;
  const options = revisionOptions.getOptions(revision);
  return {
    viewOptionKey: revision.optionSetActive && revision.options?.length ? revisionOptions.liveKey(revision) : null,
    section: revision.omSection || { enabled: false },
    offer: omOfferFor(revision, project, policy),
    options: options.length > 1 ? options.map(o => ({ key: o.key, name: o.name, section: o.omSection || { enabled: false }, offer: omOfferFor(o, project, policy) })) : [],
    note: 'A separate annual fee under the EPC price - never added to the EPC net, GP or approval.',
  };
}

exports.getOmSection = asyncHandler(async (req, res, next) => {
  const revision = await CommercialRevision.findById(req.params.id);
  if (!revision) return next(new ApiError('Revision not found.', 404));
  res.status(200).json(apiResponse('O&M section', true, await omSectionView(revision, req.commercialRoles)));
});

exports.setOmSection = asyncHandler(async (req, res) => {
  const revision = await revisionService.setOmSection(req.params.id, req.body, { roles: req.commercialRoles });
  res.status(200).json(apiResponse(req.body?.enabled ? 'O&M section added to the offer' : 'O&M section removed from the offer', true, await omSectionView(revision, req.commercialRoles)));
});

exports.setOptionIncludeInProposal = asyncHandler(async (req, res) => {
  if (typeof req.body?.include !== 'boolean') throw new ApiError('Send { include: true | false }.', 400);
  const revision = await revisionService.setOptionIncludeInProposal(req.params.id, req.params.key, req.body.include);
  res.status(200).json(apiResponse(`Option ${req.params.key} ${req.body.include ? 'included in' : 'left out of'} the proposal.`, true, shapeForRole(withWaitingOn(revision), req.commercialRoles)));
});

/**
 * Recomputes ONE option's engineering input independently - the option-scoped equivalent of
 * recomputeRevision above, same field-level gate (a Sales user still cannot type a cost input, a
 * Technical user still cannot touch a customer feasibility key, regardless of which option they
 * are editing). The option's OWN stored engineering input/BOQ lines are the "what was already
 * there" baseline for guardPriceWrites, not the revision's legacy top-level fields - Option B's
 * price-input guard must never be judged against Option A's stored values.
 */
exports.recomputeOption = asyncHandler(async (req, res, next) => {
  const { engineeringInput, applyCurrentConfig } = req.body;
  assertEngineeringInputWriteAllowed(req.commercialRoles, engineeringInput);
  const current = await CommercialRevision.findById(req.params.id).populate({ path: 'project', select: 'category outcome dealNumber country region area' });
  if (!current) return next(new ApiError('Revision not found.', 404));
  if (current.project.outcome === 'Won') {
    throw new ApiError(`Deal ${current.project.dealNumber || ''} is Won - this revision is locked and can no longer be recalculated. Create a new revision for any further change.`, 400);
  }
  // eslint-disable-next-line global-require
  const { getOption } = require('../../services/commercial/revisionOptions');
  const existing = getOption(current, req.params.key);
  if (!existing) throw new ApiError(`Option ${req.params.key} does not exist on this revision.`, 404);
  const safeInput = guardPriceWrites(req.commercialRoles, { engineeringInput, storedInput: existing.engineeringInput, manualOverrides: {}, storedLines: existing.boqLines, applyCurrentConfig: applyCurrentConfig === true });
  const revision = await revisionService.recomputeOption(req.params.id, req.params.key, safeInput, { userId: req.user._id, roles: req.commercialRoles });
  const data = shapeForRole(withWaitingOn(revision), req.commercialRoles);
  const summary = revision.$locals.recalcSummary || {};
  data.recalcSummary = summaryForRole(summary, req.commercialRoles);
  res.status(200).json(apiResponse(`Option ${req.params.key} recalculated and saved.`, true, data));
});
