'use strict';

const CommercialProject = require('../../models/commercial/commercialProjectModel');
const CommercialRevision = require('../../models/commercial/commercialRevisionModel');
const categoryRegistry = require('../../utils/commercial/categoryRegistry');
const { withGrossProfit } = require('./commercialPricingService');
const { getOption, recommendedOption, optionCapacity } = require('./revisionOptions');

// DE-CR-CAT-01 Rev 03, C-06 - value and gross profit by category (never by the project code), and
// kWp totals that leave non-PV categories out. A combined project is split by its scope subtotals;
// its kWp is the PV scope's.

/** The option whose figures count: the accepted one once Won, else the recommended one. */
const countedOption = (project, revision) =>
  project.outcome === 'Won' && project.selectedOptionKey ? getOption(revision, project.selectedOptionKey) : recommendedOption(revision);

/** Rows { category, value, grossProfit, kwp } of one project, the project's own category first. */
function projectRows(project, option) {
  const own = categoryRegistry.canonical(project.category);
  const pricing = withGrossProfit(option?.pricing) || {};
  const scopes = option?.scopeTotals?.length
    ? option.scopeTotals.map(s => ({ category: categoryRegistry.canonical(s.category) || own, value: s.grossInclVat || 0, grossProfit: s.grossProfit || 0 }))
    : [{ category: own, value: pricing.grossInclVat || 0, grossProfit: pricing.grossProfit || 0 }];
  const rows = [{ category: own, value: 0, grossProfit: 0, kwp: 0 }];
  if (categoryRegistry.isPv(own)) rows[0].kwp = (option && optionCapacity(option).designKwp) || project.estimatedKwp || 0;
  for (const scope of scopes) {
    let row = rows.find(r => r.category === scope.category);
    if (!row) rows.push((row = { category: scope.category, value: 0, grossProfit: 0, kwp: 0 }));
    row.value += scope.value;
    row.grossProfit += scope.grossProfit;
  }
  return rows;
}

/** Totals per category over [{ project, option }]; `projects` counts each project under its own category. */
function summarize(deals) {
  const totals = new Map();
  for (const { project, option } of deals) {
    projectRows(project, option).forEach((row, i) => {
      if (!totals.has(row.category)) {
        totals.set(row.category, { category: row.category, nameAr: categoryRegistry.get(row.category)?.nameAr || null, projects: 0, value: 0, grossProfit: 0, kwp: categoryRegistry.isPv(row.category) ? 0 : null });
      }
      const t = totals.get(row.category);
      if (i === 0) t.projects += 1;
      t.value += row.value;
      t.grossProfit += row.grossProfit;
      if (t.kwp !== null) t.kwp = Math.round((t.kwp + row.kwp) * 100) / 100;
    });
  }
  return [...totals.values()].sort((a, b) => b.value - a.value || b.projects - a.projects);
}

/** The same rows for the given projects (archived ones left out), read from their current revisions. */
async function forProjects(projectIds) {
  if (!projectIds.length) return [];
  await categoryRegistry.load();
  const [projects, revisions] = await Promise.all([
    CommercialProject.find({ _id: { $in: projectIds }, archived: false }).select('category outcome selectedOptionKey estimatedKwp').lean(),
    CommercialRevision.find({ isCurrent: true, project: { $in: projectIds } }),
  ]);
  const byProject = new Map(revisions.map(r => [String(r.project), r]));
  return summarize(projects.map(project => ({ project, option: byProject.has(String(project._id)) ? countedOption(project, byProject.get(String(project._id))) : null })));
}

module.exports = { countedOption, projectRows, summarize, forProjects };
