'use strict';

// Overall GP adjustment (29 Dec 2026): from 35% GP the price is applied directly; below it the MD must
// approve first, on every category. The approval floors (approvalService.js#gpFloorOf) are separate.
const GP_DIRECT_MIN = 0.35;

// An approval belongs to the cost it was given on.
const COST_TOLERANCE = 0.01;

const needsGpApproval = gpPct => gpPct < GP_DIRECT_MIN - 1e-9;
const pct = v => `${Math.round(v * 10000) / 100}%`;

/**
 * Why an option priced to a target under this rule may not be approved or issued, or null. Prices set
 * before the rule carry no `gpRule` and are never judged by it.
 */
function gpApprovalProblem(option) {
  const stored = option?.pricingConfigApplied?.levers;
  if (!stored?.gpRule || !stored.targetMode) return null;
  const { cogs, netExclVat } = option.pricing || {};
  if (!(netExclVat > 0) || typeof cogs !== 'number') return null;
  const gpPct = (netExclVat - cogs) / netExclVat;
  if (!needsGpApproval(gpPct)) return null;
  const approval = stored.gpApproval;
  const what = `A gross profit of ${pct(gpPct)} is below ${pct(GP_DIRECT_MIN)}`;
  if (!approval) return `${what} and has no Managing Director approval. Request the GP again.`;
  if (Math.abs(approval.cost - cogs) > COST_TOLERANCE) return `${what} and the cost changed after the Managing Director approved it. Request the GP again.`;
  if (gpPct < approval.gpPct - 1e-9) return `${what} and below the ${pct(approval.gpPct)} the Managing Director approved. Request the GP again.`;
  return null;
}

module.exports = { GP_DIRECT_MIN, needsGpApproval, gpApprovalProblem };
