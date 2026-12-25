const asyncHandler = require('express-async-handler');
const CommercialProject = require('../../models/commercial/commercialProjectModel');
const CommercialRevision = require('../../models/commercial/commercialRevisionModel');
const apiResponse = require('../../utils/apiResponse');
const categoryRegistry = require('../../utils/commercial/categoryRegistry');
const { canSeePricing, canSeeCosts, assertCanAccessEnginePage } = require('../../utils/commercial/dealEnginePermissions');

// Reservia Commercial dashboard - every KPI here is computed from persisted CommercialProject/
// CommercialRevision documents at request time; nothing is hardcoded or sampled (the project's
// own explicit rule against fabricated dashboard statistics).
exports.getDashboard = asyncHandler(async (req, res) => {
  // 30 Nov 2026 (Part B3): the Deal Engine dashboard is hidden from Sales and the Marketing Coordinator.
  assertCanAccessEnginePage(req.commercialRoles, 'dashboard', 'view');
  await categoryRegistry.load();
  // The money KPIs cover the same active portfolio as the counts: an archived project (and the
  // orphan revisions of a permanently deleted one) leaves the Estimated Project Value, the material
  // cost, the gross profit and the average margin (3 Dec 2026). Performance: the active project ids
  // are read in the same parallel batch as the counts (one round trip fewer).
  const [totalProjects, draftProjects, byCategory, pendingEngineering, pendingCommercial, approved, recentProjects, activeProjects] = await Promise.all([
    CommercialProject.countDocuments({ archived: false }),
    CommercialProject.countDocuments({ archived: false, currentRevision: null }),
    CommercialProject.aggregate([{ $match: { archived: false } }, { $group: { _id: '$category', count: { $sum: 1 } } }]),
    CommercialProject.countDocuments({ archived: false, engineeringApprovalRollup: 'PENDING' }),
    CommercialProject.countDocuments({ archived: false, commercialApprovalRollup: 'PENDING' }),
    CommercialProject.countDocuments({ archived: false, engineeringApprovalRollup: 'APPROVED', commercialApprovalRollup: 'APPROVED' }),
    CommercialProject.find({ archived: false }).sort({ createdAt: -1 }).limit(10).select('projectCode name category createdAt updatedAt'),
    // DE-CR-OPT-01 (14 Dec 2026): outcome/selectedOptionKey needed per project for the money KPIs
    // (which option's figures count) and the new win-share metrics below.
    CommercialProject.find({ archived: false }).select('_id outcome selectedOptionKey category estimatedKwp').lean(),
  ]);
  const activeProjectIds = activeProjects.map(p => p._id);
  const projectById = new Map(activeProjects.map(p => [String(p._id), p]));

  const currentRevisions = await CommercialRevision.find({ isCurrent: true, project: { $in: activeProjectIds } }).select('project pricing boqTotal options optionSetActive scopeTotals engineeringInput engineeringResult boqLines.component boqLines.qty boqLines.unitCapacityKwh');
  // Gross profit = net price - COGS (commercialPricingService.js#withGrossProfit), also for revisions
  // priced before the definition changed.
  // eslint-disable-next-line global-require
  const { withGrossProfit } = require('../../services/commercial/commercialPricingService');
  // eslint-disable-next-line global-require
  const { getOptions, getOption } = require('../../services/commercial/revisionOptions');
  // eslint-disable-next-line global-require
  const { countedOption, summarize } = require('../../services/commercial/categoryBreakdown');

  // DE-CR-OPT-01: for a multi-option deal, the money KPIs use the SELECTED option once Won, else
  // the RECOMMENDED option (there is no other single "the" figure for a deal still offering 3
  // priced alternatives) - a single/legacy-option revision is unaffected (getOptions returns its
  // one synthesized option either way, same figures as before this feature existed).
  let multiOptionDealsCount = 0;
  const winShareByOption = { A: 0, B: 0, C: 0 };
  let recommendedWins = 0;
  let nonRecommendedWins = 0;
  const totals = currentRevisions.reduce(
    (acc, r) => {
      const proj = projectById.get(String(r.project));
      const opts = getOptions(r);
      if (opts.length > 1) {
        multiOptionDealsCount += 1;
        if (proj?.outcome === 'Won' && proj.selectedOptionKey) {
          winShareByOption[proj.selectedOptionKey] = (winShareByOption[proj.selectedOptionKey] || 0) + 1;
          const selected = getOption(r, proj.selectedOptionKey);
          if (selected?.isRecommended) recommendedWins += 1;
          else nonRecommendedWins += 1;
        }
      }
      const chosen = countedOption(proj, r);
      const p = withGrossProfit(chosen?.pricing) || {};
      acc.estimatedProjectValue += p.grossInclVat || 0;
      acc.estimatedMaterialCost += chosen?.boqTotal || 0;
      acc.expectedGrossProfit += p.grossProfit || 0;
      if (p.grossProfitPct != null) { acc.marginSum += p.grossProfitPct; acc.marginCount += 1; }
      return acc;
    },
    { estimatedProjectValue: 0, estimatedMaterialCost: 0, expectedGrossProfit: 0, marginSum: 0, marginCount: 0 }
  );
  const revisionByProject = new Map(currentRevisions.map(r => [String(r.project), r]));
  const categories = summarize(
    activeProjects.map(project => {
      const revision = revisionByProject.get(String(project._id));
      return { project, option: revision ? countedOption(project, revision) : null };
    })
  );
  // A category stored under an earlier name counts with today's name.
  const counts = new Map();
  for (const c of byCategory) counts.set(categoryRegistry.canonical(c._id), (counts.get(categoryRegistry.canonical(c._id)) || 0) + c.count);
  const mostSelectedOption = Object.entries(winShareByOption).sort((a, b) => b[1] - a[1])[0];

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
    projectsByCategory: [...counts].map(([category, count]) => ({ category, count })),
    categories,
    totalPvKwp: Math.round(categories.reduce((s, c) => s + (c.kwp || 0), 0) * 100) / 100,
    recentProjects: recentProjects.map(p => ({ ...p.toObject(), category: categoryRegistry.canonical(p.category) })),
    // DE-CR-OPT-01 (14 Dec 2026), Part 1 section 9 - these are all zero/null on a portfolio with no
    // multi-option deals, so they carry no meaning (and no risk) for any deployment before this
    // feature was used even once.
    multiOptionDealsCount,
    winShareByOption,
    recommendedVsNonRecommendedWinShare: { recommended: recommendedWins, nonRecommended: nonRecommendedWins },
    mostSelectedOption: mostSelectedOption && mostSelectedOption[1] > 0 ? mostSelectedOption[0] : null,
  };

  // Go-live Developer Pack section 5.4: Technical Engineer "must never... see gross profit" -
  // this endpoint had no redaction at all, leaking net value/GP/margin to every Commercial-access
  // role (technical, procurement, member). Same gate as the Overview tab's price section.
  // Pricing confidentiality: every money KPI (incl. the material cost) for pricing roles only.
  // 30 Nov 2026 (B3): selling KPIs for selling roles; the material cost for cost roles (Technical too).
  // Developer Note Rev 01, M12: recurring O&M revenue, reported SEPARATELY from the EPC figures above
  // (O&M contracts are their own records - never counted in the EPC project value, GP or win share).
  // eslint-disable-next-line global-require
  data.omRevenue = await require('../../services/commercial/omContractService').omSummary();
  if (!canSeeCosts(req.commercialRoles)) delete data.totalEstimatedMaterialCost;
  if (!canSeePricing(req.commercialRoles)) {
    delete data.totalEstimatedProjectValue;
    delete data.expectedGrossProfit;
    delete data.averageMarginPct;
    data.categories = categories.map(({ value, grossProfit, ...row }) => row);
    data.omRevenue = { wonContracts: data.omRevenue.wonContracts, activeContracts: data.omRevenue.activeContracts, openPipeline: data.omRevenue.openPipeline };
  }

  res.status(200).json(apiResponse('Dashboard retrieved successfully', true, data));
});
