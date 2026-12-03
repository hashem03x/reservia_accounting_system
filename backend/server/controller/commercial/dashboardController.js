const asyncHandler = require('express-async-handler');
const CommercialProject = require('../../models/commercial/commercialProjectModel');
const CommercialRevision = require('../../models/commercial/commercialRevisionModel');
const apiResponse = require('../../utils/apiResponse');
const { canSeePricing, canSeeCosts, assertCanAccessEnginePage } = require('../../utils/commercial/dealEnginePermissions');

// Reservia Commercial dashboard - every KPI here is computed from persisted CommercialProject/
// CommercialRevision documents at request time; nothing is hardcoded or sampled (the project's
// own explicit rule against fabricated dashboard statistics).
exports.getDashboard = asyncHandler(async (req, res) => {
  // 30 Nov 2026 (Part B3): the Deal Engine dashboard is hidden from Sales and the Marketing Coordinator.
  assertCanAccessEnginePage(req.commercialRoles, 'dashboard', 'view');
  // The money KPIs cover the same active portfolio as the counts: an archived project (and the
  // orphan revisions of a permanently deleted one) leaves the Estimated Project Value, the material
  // cost, the gross profit and the average margin (3 Dec 2026). Performance: the active project ids
  // are read in the same parallel batch as the counts (one round trip fewer).
  const [totalProjects, draftProjects, byCategory, pendingEngineering, pendingCommercial, approved, recentProjects, activeProjectIds] = await Promise.all([
    CommercialProject.countDocuments({ archived: false }),
    CommercialProject.countDocuments({ archived: false, currentRevision: null }),
    CommercialProject.aggregate([{ $match: { archived: false } }, { $group: { _id: '$category', count: { $sum: 1 } } }]),
    CommercialProject.countDocuments({ archived: false, engineeringApprovalRollup: 'PENDING' }),
    CommercialProject.countDocuments({ archived: false, commercialApprovalRollup: 'PENDING' }),
    CommercialProject.countDocuments({ archived: false, engineeringApprovalRollup: 'APPROVED', commercialApprovalRollup: 'APPROVED' }),
    CommercialProject.find({ archived: false }).sort({ createdAt: -1 }).limit(10).select('projectCode name category createdAt updatedAt'),
    CommercialProject.find({ archived: false }).distinct('_id'),
  ]);

  const currentRevisions = await CommercialRevision.find({ isCurrent: true, project: { $in: activeProjectIds } }).select('project pricing boqTotal');
  // Gross profit = net price - COGS (commercialPricingService.js#withGrossProfit), also for revisions
  // priced before the definition changed.
  // eslint-disable-next-line global-require
  const { withGrossProfit } = require('../../services/commercial/commercialPricingService');
  const totals = currentRevisions.reduce(
    (acc, r) => {
      const p = withGrossProfit(r.pricing) || {};
      acc.estimatedProjectValue += p.grossInclVat || 0;
      acc.estimatedMaterialCost += r.boqTotal || 0;
      acc.expectedGrossProfit += p.grossProfit || 0;
      if (p.grossProfitPct != null) { acc.marginSum += p.grossProfitPct; acc.marginCount += 1; }
      return acc;
    },
    { estimatedProjectValue: 0, estimatedMaterialCost: 0, expectedGrossProfit: 0, marginSum: 0, marginCount: 0 }
  );

  const data = {
    totalProjects,
    draftProjects, // no revision yet, i.e. engineering inputs not entered
    pendingEngineeringApproval: pendingEngineering,
    pendingCommercialApproval: pendingCommercial,
    approvedProjects: approved,
    totalEstimatedProjectValue: totals.estimatedProjectValue,
    totalEstimatedMaterialCost: totals.estimatedMaterialCost,
    expectedGrossProfit: totals.expectedGrossProfit,
    averageMarginPct: totals.marginCount ? totals.marginSum / totals.marginCount : null,
    projectsByCategory: byCategory.map(c => ({ category: c._id, count: c.count })),
    recentProjects,
  };

  // Go-live Developer Pack section 5.4: Technical Engineer "must never... see gross profit" -
  // this endpoint had no redaction at all, leaking net value/GP/margin to every Commercial-access
  // role (technical, procurement, member). Same gate as the Overview tab's price section.
  // Pricing confidentiality: every money KPI (incl. the material cost) for pricing roles only.
  // 30 Nov 2026 (B3): selling KPIs for selling roles; the material cost for cost roles (Technical too).
  if (!canSeeCosts(req.commercialRoles)) delete data.totalEstimatedMaterialCost;
  if (!canSeePricing(req.commercialRoles)) {
    delete data.totalEstimatedProjectValue;
    delete data.expectedGrossProfit;
    delete data.averageMarginPct;
  }

  res.status(200).json(apiResponse('Dashboard retrieved successfully', true, data));
});
