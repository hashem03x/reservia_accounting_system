'use strict';

// DE-CR-CAT-01 Rev 03, B-11 / B-12, plan K-1 and K-2: basic-mode projects and the two new categories
// are priced to a gross profit. The profit lever is solved so the existing pricing method lands on it;
// no second pricing method exists. Since 29 Dec 2026 an overall GP adjustment sets the same kind of
// target on engineered PV too, which keeps its own pricing method and its own GP floor.
const ApiError = require('../../utils/apiError');
const categoryRegistry = require('../../utils/commercial/categoryRegistry');
const { inBase } = require('../../utils/commercial/boqLineRules');
const { priceLines, methodOf } = require('./commercialPricingService');
const { LEVER_MAX } = require('./pricingConfigService');

/** The category (or basic mode) itself is priced to a target GP. */
const targetApplies = (category, engineeringMode) => engineeringMode === 'basic' || !categoryRegistry.isPv(category);
const hasTarget = stored => !!stored?.targetMode;
const pct = v => `${Math.round(v * 1000) / 10}%`;

/** The profit lever that gives this markup multiplier under the levers' own method. */
function profitFor(multiplier, levers) {
  const bonus = (levers.salesBonusPct || 0) + (levers.engineeringIncentivePct || 0);
  const pool = methodOf(levers.pricingMethod) === 'gp' ? multiplier * (1 - bonus) : multiplier / (1 + bonus);
  return pool - (levers.overheadPct || 0) - (levers.contingencyPct || 0);
}

const outOfRange = profit => profit < -1e-9 || profit > LEVER_MAX.profitPct + 1e-9;
const clamp = profit => Math.min(Math.max(profit, 0), LEVER_MAX.profitPct);
/** An overall GP adjustment (`roundUp`) is rounded up to the piastre, so its GP is never a hair under the target. */
const priceAt = (cost, gpPct) => Math.ceil((cost / (1 - gpPct)) * 100 - 1e-6) / 100;

/**
 * Levers for `lines` at the project's target. `target` = { targetMode: 'net'|'gp'|undefined,
 * targetNetExclVat, targetGpPct } as stored on the revision; without a mode the category's target GP
 * applies and a line's category addition or discount moves the price from there. `byCategory` false =
 * engineered PV with an adjustment. Only the base offer (Included lines) is solved.
 */
function solveTarget({ levers, lines, category, target = {}, byCategory = true }) {
  const def = categoryRegistry.get(category);
  const mode = target.targetMode;
  const record = {
    ...(byCategory ? { gpFloorPct: def.gpFloorPct, targetGpPct: mode === 'gp' ? target.targetGpPct : def.targetGpPct } : { targetGpPct: target.targetGpPct }),
    ...(mode ? { targetMode: mode } : {}),
    ...(mode === 'net' ? { targetNetExclVat: target.targetNetExclVat } : {}),
    ...(mode && target.gpRule ? { gpRule: target.gpRule } : {}),
    ...(mode === 'gp' && target.roundUp ? { roundUp: true } : {}),
    ...(mode && target.gpApproval ? { gpApproval: target.gpApproval } : {}),
    ...(!byCategory && target.standardProfitPct !== undefined ? { standardProfitPct: target.standardProfitPct } : {}),
  };
  const next = byCategory ? { ...levers, pricingMethod: 'gp' } : { ...levers };
  const priced = priceLines(lines.filter(inBase), next);
  const sum = key => priced.reduce((s, l) => s + l[key], 0);
  const cost = sum('cost');
  if (!(cost > 0)) return { levers: next, record };
  const extra = sum('categoryAdditionAmt') - sum('discountAmt');
  let multiplier;
  if (mode === 'net') multiplier = (record.targetNetExclVat - extra) / cost - 1;
  else if (mode === 'gp') multiplier = ((target.roundUp ? priceAt(cost, record.targetGpPct) : cost / (1 - record.targetGpPct)) - extra) / cost - 1;
  else multiplier = record.targetGpPct / (1 - record.targetGpPct);

  const profit = profitFor(multiplier, next);
  if (outOfRange(profit)) {
    const wanted = mode === 'net' ? `A net price of ${record.targetNetExclVat.toLocaleString('en-US')}` : `A gross profit of ${pct(record.targetGpPct)}`;
    throw new ApiError(`${wanted} needs a profit of ${pct(profit)} on cost; the profit lever must stay between 0% and ${pct(LEVER_MAX.profitPct)} (overhead ${pct(next.overheadPct || 0)}, contingency ${pct(next.contingencyPct || 0)}). Change the target, or the overhead and contingency in Pricing Config.`, 400, { profitPct: profit, maxProfitPct: LEVER_MAX.profitPct });
  }
  next.profitPct = clamp(profit);
  return { levers: next, record };
}

/** The markup optional lines keep: the category's standard one, whatever GP the base price was adjusted to. */
function standardLevers({ levers, category, engineeringMode, stored }) {
  if (!hasTarget(stored)) return levers;
  if (targetApplies(category, engineeringMode)) {
    const { targetGpPct } = categoryRegistry.get(category);
    const next = { ...levers, pricingMethod: 'gp' };
    return { ...next, profitPct: clamp(profitFor(targetGpPct / (1 - targetGpPct), next)) };
  }
  return stored.standardProfitPct === undefined ? levers : { ...levers, profitPct: stored.standardProfitPct };
}

module.exports = { targetApplies, hasTarget, solveTarget, standardLevers };
