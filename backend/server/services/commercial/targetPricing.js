'use strict';

// DE-CR-CAT-01 Rev 03, B-11 / B-12, plan K-1 and K-2: basic-mode projects and the two new categories
// are priced to a gross profit. The profit lever is solved so the existing 'gp' method lands on it;
// no second pricing method exists. Engineered PV is untouched.
const ApiError = require('../../utils/apiError');
const categoryRegistry = require('../../utils/commercial/categoryRegistry');
const { priceLines } = require('./commercialPricingService');
const { LEVER_MAX } = require('./pricingConfigService');

const targetApplies = (category, engineeringMode) => engineeringMode === 'basic' || !categoryRegistry.isPv(category);
const pct = v => `${Math.round(v * 1000) / 10}%`;

/**
 * Levers for `lines` at the project's target. `target` = { targetMode: 'net'|'gp'|undefined,
 * targetNetExclVat, targetGpPct } as stored on the revision; without a mode the category's target GP
 * applies and a line's category addition or discount moves the price from there.
 */
function solveTarget({ levers, lines, category, target = {} }) {
  const def = categoryRegistry.get(category);
  const mode = target.targetMode;
  const record = {
    gpFloorPct: def.gpFloorPct,
    targetGpPct: mode === 'gp' ? target.targetGpPct : def.targetGpPct,
    ...(mode ? { targetMode: mode } : {}),
    ...(mode === 'net' ? { targetNetExclVat: target.targetNetExclVat } : {}),
  };
  const next = { ...levers, pricingMethod: 'gp' };
  const priced = priceLines(lines, next);
  const sum = key => priced.reduce((s, l) => s + l[key], 0);
  const cost = sum('cost');
  if (!(cost > 0)) return { levers: next, record };
  const extra = sum('categoryAdditionAmt') - sum('discountAmt');
  let multiplier;
  if (mode === 'net') multiplier = (record.targetNetExclVat - extra) / cost - 1;
  else if (mode === 'gp') multiplier = (cost / (1 - record.targetGpPct) - extra) / cost - 1;
  else multiplier = record.targetGpPct / (1 - record.targetGpPct);

  const bonus = (next.salesBonusPct || 0) + (next.engineeringIncentivePct || 0);
  const profit = multiplier * (1 - bonus) - (next.overheadPct || 0) - (next.contingencyPct || 0);
  if (profit < -1e-9 || profit > LEVER_MAX.profitPct + 1e-9) {
    const wanted = mode === 'net' ? `A net price of ${record.targetNetExclVat.toLocaleString('en-US')}` : `A gross profit of ${pct(record.targetGpPct)}`;
    throw new ApiError(`${wanted} needs a profit of ${pct(profit)} on cost; the profit lever must stay between 0% and ${pct(LEVER_MAX.profitPct)} (overhead ${pct(next.overheadPct || 0)}, contingency ${pct(next.contingencyPct || 0)}). Change the target, or the overhead and contingency in Pricing Config.`, 400, { profitPct: profit, maxProfitPct: LEVER_MAX.profitPct });
  }
  next.profitPct = Math.min(Math.max(profit, 0), LEVER_MAX.profitPct);
  return { levers: next, record };
}

module.exports = { targetApplies, solveTarget };
