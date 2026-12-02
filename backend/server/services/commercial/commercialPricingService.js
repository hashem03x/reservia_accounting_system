// Reservia Commercial - the COMMERCIAL PRICING layer, kept deliberately separate from the
// engineering BOQ services (onGridEngine.js etc).
//
// The pricing stack is the Developer Brief section 3.3 contract (Deal Engine Rev03 workbook and the
// browser reference build reservia_deal_engine.html, which reproduces the workbook to the EGP):
//
//   Direct COGS            = materials + installation + transport + travel + personnel (the BOQ)
//   Markup pool            = overhead (% of COGS) + contingency (% of COGS) + profit (% of COGS)
//   Sales bonus            = pool x sales bonus %
//   Engineering incentive  = pool x engineering incentive %
//   Base price             = COGS + pool + sales bonus + engineering incentive
//   Category addition      = COGS x category addition %   (on the original cost, before markup)
//   Discount               = COGS x discount %            (on the original cost, before markup)
//   Net price excl VAT     = base + category addition - discount
//
// 2 Dec 2026 (MD instruction, supersedes the Rev03 workbook's "category addition = base x %" and the
// earlier per-line "x (1 + addition) x (1 - discount)"): the category addition and the discount are
// both calculated on the ORIGINAL line total (quantity x unit cost), never on a price that already
// includes the markup, and never compounded. Per line:
//   Final Line Total = line cost + line cost x category addition % - line cost x discount %
//   Selling price    = Final Line Total + markup (line cost x the Pricing Configuration markup factor - line cost)
// The markup itself (overhead, contingency, profit, sales bonus, engineering incentive) is unchanged.
//   Final price incl VAT   = net x (1 + VAT)
//   Price per kWp          = net / DESIGN kWp (excl VAT); also reported incl VAT
//   Gross profit           = net - COGS - sales bonus - engineering incentive
//   Operating profit       = gross profit - overhead - contingency
//
// QA finding (section 4): profit used to be compounded on (COGS + overhead + contingency); the
// contract takes it on COGS alone. On the QA reference COGS 1,189,886.37 that moved the net price
// from 1,778,961.51 to 1,760,185.82, and on the reference workbook COGS 1,191,565 it gives
// 1,762,669 (see test/commercial/commercialPricingService.test.js).
//
// Lever DEFAULTS are no longer hardcoded here: they come from the Finance-managed configuration
// record (models/commercial/pricingConfigModel.js via services/commercial/pricingConfigService.js)
// and are snapshotted onto each revision when it is created.
'use strict';

/** Section 3.3 default levers - the seed for the Finance configuration record, NOT applied directly. */
const BRIEF_DEFAULT_LEVERS = Object.freeze({
  overheadPct: 0.1,
  contingencyPct: 0.02,
  profitPct: 0.1,
  salesBonusPct: 0.055,
  engineeringIncentivePct: 0.05,
  categoryAdditionPct: 0.19,
  discountPct: 0,
});

const LEVER_KEYS = Object.keys(BRIEF_DEFAULT_LEVERS);

/**
 * Part A3 (30 Nov 2026) - per-line selling prices; 2 Dec 2026 - addition and discount on the line cost.
 * The markup build (overhead, contingency, profit on cost, then sales bonus and engineering incentive
 * on that pool) comes from the Pricing Configuration only and is the same factor for every line; each
 * line then carries its OWN category addition % and discount %, both taken on the line's ORIGINAL cost
 * (quantity x unit cost), additive:
 *   category addition  = line cost x category addition %
 *   discount           = line cost x discount %
 *   Final Line Total   = line cost + category addition - discount
 *   markup             = line cost x (markup factor - 1)
 *   line selling total = Final Line Total + markup     (unit selling price = line selling total / qty)
 * A line with a discount whose selling total falls below its cost is `belowCost` (MD sign-off).
 * Summed over the lines this is exactly priceCommercialRevision's stack, so with the same two
 * percentages on every line the result equals the revision-level calculation.
 *
 * @param {Array<{component, qty, unitPrice, total, categoryAdditionPct, discountPct}>} lines
 * @param {object} levers - the five policy levers (+ categoryAdditionPct/discountPct as defaults for a line without its own)
 */
function priceLines(lines, levers = {}) {
  const pool = (levers.overheadPct || 0) + (levers.contingencyPct || 0) + (levers.profitPct || 0);
  const markupFactor = 1 + pool * (1 + (levers.salesBonusPct || 0) + (levers.engineeringIncentivePct || 0));
  return (lines || []).map(l => {
    const cost = typeof l.total === 'number' && Number.isFinite(l.total) ? l.total : 0;
    const ca = typeof l.categoryAdditionPct === 'number' ? l.categoryAdditionPct : levers.categoryAdditionPct || 0;
    const d = typeof l.discountPct === 'number' ? l.discountPct : levers.discountPct || 0;
    const base = cost * markupFactor;
    const markupAmt = base - cost;
    const categoryAdditionAmt = cost * ca;
    const discountAmt = cost * d;
    const finalLineTotal = cost + categoryAdditionAmt - discountAmt;
    const preDiscount = base + categoryAdditionAmt;
    const lineSellingTotal = finalLineTotal + markupAmt;
    const qty = typeof l.qty === 'number' && l.qty ? l.qty : null;
    const lineMargin = lineSellingTotal - cost;
    return {
      component: l.component,
      categoryAdditionPct: ca,
      discountPct: d,
      cost,
      base,
      categoryAdditionAmt,
      discountAmt,
      markupAmt,
      // 2 Dec 2026: line cost + category addition - discount (no markup) - the BOQ "Final Line Total".
      finalLineTotal,
      // 1 Dec 2026: the two BOQ selling columns - the price after the category addition (before the
      // discount) and the price after the discount (the final selling price, = lineSellingTotal).
      lineAfterCategoryAddition: preDiscount,
      unitAfterCategoryAddition: qty ? preDiscount / qty : null,
      lineSellingTotal,
      unitSellingPrice: qty ? lineSellingTotal / qty : null,
      lineMargin,
      lineMarginPct: lineSellingTotal ? lineMargin / lineSellingTotal : null,
      belowCost: d > 0 && cost > 0 && lineSellingTotal < cost - 1e-9,
    };
  });
}

/**
 * @param {object} input
 * @param {number} input.cogs - materials + install + transport + travel/personnel (from the BOQ)
 * @param {number} [input.kWp] - DESIGN kWp, for the per-kWp figures; null-safe if not applicable
 * @param {number} input.vatPct - required; the caller resolves it for the project's country
 * @param {Array} [input.lines] - Part A3: the BOQ lines with their own category addition / discount;
 *   when given, those two amounts are the sums over the lines and the two percentages are reported as
 *   the effective (weighted) values. Without lines: the revision-level calculation, unchanged.
 */
function priceCommercialRevision({
  cogs, kWp = null,
  overheadPct = 0, contingencyPct = 0, profitPct = 0,
  salesBonusPct = 0, engineeringIncentivePct = 0, categoryAdditionPct = 0,
  discountPct = 0, vatPct, lines = null,
}) {
  if (!(vatPct >= 0)) throw new Error('vatPct is required');
  const overheadAmt = cogs * overheadPct;
  const contingencyAmt = cogs * contingencyPct;
  const profitAmt = cogs * profitPct; // brief 3.3: profit is taken on COGS, never on COGS + overhead + contingency
  const poolAmt = overheadAmt + contingencyAmt + profitAmt;
  const salesBonusAmt = poolAmt * salesBonusPct;
  const engineeringIncentiveAmt = poolAmt * engineeringIncentivePct;
  const basePrice = cogs + poolAmt + salesBonusAmt + engineeringIncentiveAmt;
  let categoryAdditionAmt;
  let discountAmt;
  if (Array.isArray(lines) && lines.length) {
    const priced = priceLines(lines, { overheadPct, contingencyPct, profitPct, salesBonusPct, engineeringIncentivePct, categoryAdditionPct, discountPct });
    categoryAdditionAmt = priced.reduce((s, l) => s + l.categoryAdditionAmt, 0);
    discountAmt = priced.reduce((s, l) => s + l.discountAmt, 0);
    // Effective percentages over the whole BOQ (reporting, Sales-limit and concession checks): the
    // exact value when every costed line has the same one (no floating-point noise), else weighted by
    // line cost - both percentages are percentages OF COST.
    const costed = priced.filter(l => l.cost);
    const uniform = key => (costed.length && costed.every(l => l[key] === costed[0][key]) ? costed[0][key] : null);
    categoryAdditionPct = uniform('categoryAdditionPct') ?? (cogs ? categoryAdditionAmt / cogs : categoryAdditionPct);
    discountPct = uniform('discountPct') ?? (cogs ? discountAmt / cogs : 0);
  } else {
    // Both on the original cost (COGS), before markup - never compounded.
    categoryAdditionAmt = cogs * categoryAdditionPct;
    discountAmt = cogs * discountPct;
  }
  const preDiscount = basePrice + categoryAdditionAmt;
  const netExclVat = preDiscount - discountAmt;
  const vatAmt = netExclVat * vatPct;
  const grossInclVat = netExclVat + vatAmt;
  // Gross profit = selling price (net, excl. VAT) - COGS (MD, 2 Dec 2026). The sales bonus and the
  // engineering incentive are incentives paid out of the margin, NOT cost of delivery: they never
  // reduce gross profit or gross margin. They still reduce operating profit, exactly as before.
  const { grossProfit, grossProfitPct } = grossProfitOf({ netExclVat, cogs });
  const operatingProfit = netExclVat - cogs - salesBonusAmt - engineeringIncentiveAmt - overheadAmt - contingencyAmt;
  const operatingProfitPct = netExclVat ? operatingProfit / netExclVat : null;
  const perKwpExclVat = kWp ? netExclVat / kWp : null;
  const perKwpInclVat = kWp ? grossInclVat / kWp : null;

  return {
    cogs, overheadPct, overheadAmt, contingencyPct, contingencyAmt, profitPct, profitAmt, poolAmt,
    salesBonusPct, salesBonusAmt, engineeringIncentivePct, engineeringIncentiveAmt, basePrice,
    categoryAdditionPct, categoryAdditionAmt, discountPct, discountAmt,
    // Sum of the BOQ Final Line Totals (cost + category addition - discount), before markup.
    finalLinesTotal: cogs + categoryAdditionAmt - discountAmt,
    netExclVat, vatPct, vatAmt, grossInclVat, perKwpExclVat, perKwpInclVat, designKwp: kWp,
    grossProfit, grossProfitPct, operatingProfit, operatingProfitPct,
  };
}

/**
 * THE gross profit definition (one implementation for every screen, export, report and check):
 *   Gross Profit   = Selling Price (net, excl. VAT) - COGS
 *   Gross Margin % = Gross Profit / Selling Price      (null when the selling price is 0 - no division by zero)
 * The sales bonus is not part of it (nor the engineering incentive): both are incentives, not COGS.
 */
function grossProfitOf({ netExclVat, cogs } = {}) {
  if (typeof netExclVat !== 'number' || !Number.isFinite(netExclVat) || typeof cogs !== 'number' || !Number.isFinite(cogs)) return { grossProfit: null, grossProfitPct: null };
  const grossProfit = netExclVat - cogs;
  return { grossProfit, grossProfitPct: netExclVat ? grossProfit / netExclVat : null };
}

/**
 * A stored revision pricing with gross profit / margin under the definition above. Revisions priced
 * before 2 Dec 2026 stored a gross profit net of the sales bonus and the engineering incentive: it is
 * derived again from their own stored selling price and COGS on read - the stored record is never
 * rewritten, and nothing else (prices, operating profit) changes.
 */
function withGrossProfit(pricing) {
  if (!pricing) return pricing;
  const plain = typeof pricing.toObject === 'function' ? pricing.toObject() : pricing;
  if (plain.netExclVat == null || plain.cogs == null) return plain;
  return { ...plain, ...grossProfitOf(plain) };
}

/** Picks just the lever percentages out of an object (pricing doc, config, request body). */
function pickLevers(obj = {}) {
  const out = {};
  for (const k of LEVER_KEYS) if (obj[k] !== undefined && obj[k] !== null) out[k] = Number(obj[k]);
  return out;
}

/**
 * The price after the category addition (before the discount) of a stored BOQ line. Lines priced before
 * 1 Dec 2026 do not store it: it is derived from the stored final price and the line's own discount
 * (final = after category addition x (1 - discount)), so it is exact for them too.
 */
function lineAfterCategoryAddition(line) {
  if (!line) return null;
  if (typeof line.lineAfterCategoryAddition === 'number') return line.lineAfterCategoryAddition;
  if (typeof line.lineSellingTotal !== 'number') return null;
  const d = typeof line.discountPct === 'number' ? line.discountPct : 0;
  return d < 1 ? line.lineSellingTotal / (1 - d) : null;
}

/**
 * Final Line Total = line cost + category addition - discount, both on the line cost (MD rule, 2 Dec
 * 2026). Stored on every line priced since; a line stored before it is derived from its cost and %s.
 */
function finalLineTotalOf(line) {
  if (!line) return null;
  if (typeof line.finalLineTotal === 'number') return line.finalLineTotal;
  if (typeof line.total !== 'number') return null;
  return line.total * (1 + (line.categoryAdditionPct || 0) - (line.discountPct || 0));
}

module.exports = { grossProfitOf, withGrossProfit, finalLineTotalOf, lineAfterCategoryAddition, BRIEF_DEFAULT_LEVERS, LEVER_KEYS, priceCommercialRevision, priceLines, pickLevers };
