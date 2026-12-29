// Reservia Commercial - the COMMERCIAL PRICING layer, kept deliberately separate from the
// engineering BOQ services (onGridEngine.js etc).
//
// HISTORY - the Config v12 ("markup pool") stack below is kept for revisions priced with it; Config
// v13 (GP, bonus and EBITDA) is described in the block further down and is what new revisions use.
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
//   Gross profit           = net - COGS                 (2 Dec 2026: nothing else deducted)
//   EBITDA                 = gross profit - overhead - contingency - sales bonus - engineering incentive
//
// QA finding (section 4): profit used to be compounded on (COGS + overhead + contingency); the
// contract takes it on COGS alone. On the QA reference COGS 1,189,886.37 that moved the net price
// from 1,778,961.51 to 1,760,185.82, and on the reference workbook COGS 1,191,565 it gives
// 1,762,669 (see test/commercial/commercialPricingService.test.js).
//
// ===== 2 Dec 2026 - "Deal Engine Change: GP, Bonus and EBITDA Pricing" (Config v13) =====
// Two pricing METHODS, pinned on every revision (pricing.pricingMethod) so a revision always
// recalculates with the method it was priced with - historical revisions are never re-priced:
//
//   'pool' (Config v12 and before, as built): markup multiplier m = (OH + C + P) x (1 + SB + EI);
//          the sales bonus and the engineering incentive are a % of the markup pool (OH + C + P).
//   'gp'   (Config v13): the price is SOLVED so that GP covers overhead, contingency, profit and
//          the bonus; the bonus and the incentive are a % of GP itself:
//            m          = (OH + C + P) / (1 - SB - EI)          (SB + EI must be below 100%)
//            line sell  = line cost x (1 + m) + CA - D           (CA, D: % of the line cost, as before)
//            GP         = sum of line selling - COGS             (= net - COGS; nothing else deducted)
//            SB = SB% x GP,  EI = EI% x GP                       (so CA raises the bonus, D lowers it)
//            EBITDA     = GP - OH - C - SB - EI                  (= the profit lever with no CA / D)
// Overhead, contingency and profit stay a % of COGS in both. EBITDA is the same formula in both
// (it is what the old screens called "operating profit"). A revision with no pricingMethod is 'pool'.
//
// Lever DEFAULTS are no longer hardcoded here: they come from the Finance-managed configuration
// record (models/commercial/pricingConfigModel.js via services/commercial/pricingConfigService.js)
// and are snapshotted onto each revision when it is created.
'use strict';

const { inBase } = require('../../utils/commercial/boqLineRules');

/** Section 3.3 default levers - the seed for the Finance configuration record, NOT applied directly. */
const BRIEF_DEFAULT_LEVERS = Object.freeze({
  overheadPct: 0.1,
  contingencyPct: 0.02,
  profitPct: 0.1,
  salesBonusPct: 0.055,
  engineeringIncentivePct: 0.05,
  categoryAdditionPct: 0.19,
  discountPct: 0,
  // 4 Dec 2026 ("Supplier Discount & Net COGS Pricing") - did not exist under the Rev03 brief; 0 is
  // the only honest default for a lever this document never had.
  supplierDiscountPct: 0,
});

const LEVER_KEYS = Object.keys(BRIEF_DEFAULT_LEVERS);

/** Config v13 initial values ("GP, Bonus and EBITDA Pricing", 2 Dec 2026) - the seed of a NEW configuration. */
const V13_DEFAULT_LEVERS = Object.freeze({
  overheadPct: 0.34,
  contingencyPct: 0.02,
  profitPct: 0.1,
  salesBonusPct: 0.08,
  engineeringIncentivePct: 0.02,
  categoryAdditionPct: 0,
  discountPct: 0,
  supplierDiscountPct: 0,
});

const PRICING_METHODS = ['pool', 'gp'];
/** The pricing method of a revision / configuration value: 'gp' (Config v13) or 'pool' (v12, and anything older). */
const methodOf = v => (v === 'gp' ? 'gp' : 'pool');

/**
 * The markup multiplier m (line selling before CA/D = line cost x (1 + m)) of a method. 'gp' refuses
 * SB + EI >= 100% - the price could not be solved (no configuration with it can be saved either).
 */
function markupMultiplier(levers = {}, method = 'pool') {
  const pool = (levers.overheadPct || 0) + (levers.contingencyPct || 0) + (levers.profitPct || 0);
  const bonus = (levers.salesBonusPct || 0) + (levers.engineeringIncentivePct || 0);
  if (methodOf(method) === 'pool') return pool * (1 + bonus);
  if (!(bonus < 1)) {
    const err = new Error('Sales bonus % + engineering incentive % must be below 100% - the price cannot be solved.');
    err.statusCode = 400;
    err.status = 'fail';
    err.operational = true;
    throw err;
  }
  return pool / (1 - bonus);
}

/** Resulting GP % of net with no category addition or discount: m / (1 + m). */
function resultingGpPct(levers = {}, method = 'gp') {
  const m = markupMultiplier(levers, method);
  return 1 + m ? m / (1 + m) : null;
}

/**
 * The levers a stored revision pricing is priced with, its method included (never from a request
 * body - pickLevers below only ever picks the numeric levers).
 */
function pricingLeversOf(pricing = {}) {
  return { ...pickLevers(pricing || {}), pricingMethod: methodOf(pricing && pricing.pricingMethod) };
}

/**
 * Part A3 (30 Nov 2026) - per-line selling prices; 2 Dec 2026 - addition and discount on the line cost;
 * 4 Dec 2026 (MD instruction, "Supplier Discount & Net COGS Pricing") - a SEPARATE supplier discount,
 * taken first, before anything else: COGS and every downstream figure use the NET cost, never the
 * original list cost.
 *   List Cost (L)      = the line's original cost (qty x unit cost, i.e. the pre-existing `total` -
 *                         unchanged meaning, now reported as `listCost` alongside the net figures)
 *   supplier discount  = L x supplier discount %           (sd - negotiated with the supplier/vendor,
 *                         NEVER the customer-facing discount below - see the module header)
 *   Net Cost (N)       = L - supplier discount = L x (1 - sd)   ("Final Line Item Cost" from here on)
 *   category addition  = N x category addition %
 *   customer discount  = N x discount %                    (d - unchanged meaning/cap, now taken on N
 *                         instead of L; this is the ONLY discount a Sales/BDM role ever sets)
 *   Final Line Total   = N + category addition - customer discount
 *   markup             = N x (markup factor - 1)
 *   line selling total = Final Line Total + markup         (unit selling price = line selling total / qty)
 * A line whose selling total falls below its NET cost is `belowCost` (MD sign-off) - a supplier
 * discount can never itself create a below-cost line (it already reduced the cost side first).
 * Summed over the lines this is exactly priceCommercialRevision's stack (COGS = sum of N), so with the
 * same percentages on every line the result equals the revision-level calculation.
 *
 * @param {Array<{component, qty, unitPrice, total, categoryAdditionPct, discountPct, supplierDiscountPct}>} lines
 * @param {object} levers - the five policy levers (+ categoryAdditionPct/discountPct/supplierDiscountPct
 *   as defaults for a line without its own - supplierDiscountPct defaults to 0, never invented)
 */
function priceLines(lines, levers = {}) {
  // 'pool' (v12): 1 + (OH + C + P)(1 + SB + EI); 'gp' (v13): 1 + (OH + C + P) / (1 - SB - EI).
  const markupFactor = 1 + markupMultiplier(levers, levers.pricingMethod);
  return (lines || []).map(l => {
    const listCost = typeof l.total === 'number' && Number.isFinite(l.total) ? l.total : 0;
    const sd = typeof l.supplierDiscountPct === 'number' ? l.supplierDiscountPct : levers.supplierDiscountPct || 0;
    const cost = listCost * (1 - sd); // N - the net cost: COGS, category addition, discount, markup ALL use this from here on
    const supplierDiscountAmt = listCost - cost;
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
      listCost,
      supplierDiscountPct: sd,
      supplierDiscountAmt,
      categoryAdditionPct: ca,
      discountPct: d,
      // `cost` keeps its pre-existing name/meaning for every caller that already reads it (it IS the
      // line's cost, as always) - it is now the NET cost N, the one and only COGS figure from here on.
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
 * @param {number} input.cogs - materials + install + transport + travel/personnel (from the BOQ) - the
 *   LIST total when `lines` is also given (the lines' own net costs, after their supplier discount,
 *   become the real COGS below; this scalar is then only the fallback used when no lines are given)
 * @param {number} [input.kWp] - DESIGN kWp, for the per-kWp figures; null-safe if not applicable
 * @param {number} input.vatPct - required; the caller resolves it for the project's country
 * @param {number} [input.supplierDiscountPct] - revision-level default (no lines, or a line without
 *   its own value) - 0 unless the Pricing Configuration sets one. Never the customer-facing discount.
 * @param {Array} [input.lines] - Part A3: the BOQ lines with their own category addition / discount /
 *   supplier discount; when given, COGS becomes the sum of their NET costs (4 Dec 2026, "Supplier
 *   Discount & Net COGS Pricing" - COGS must always use N, never the original list cost), and the
 *   three percentages are reported as the effective (weighted) values. Without lines: the revision-
 *   level calculation, unchanged except `cogs` is then assumed ALREADY net (the caller's job).
 */
function priceCommercialRevision({
  cogs, kWp = null,
  overheadPct = 0, contingencyPct = 0, profitPct = 0,
  salesBonusPct = 0, engineeringIncentivePct = 0, categoryAdditionPct = 0,
  discountPct = 0, supplierDiscountPct = 0, vatPct, lines = null, pricingMethod = 'pool',
}) {
  if (!(vatPct >= 0)) throw new Error('vatPct is required');
  const method = methodOf(pricingMethod);
  const levers = { overheadPct, contingencyPct, profitPct, salesBonusPct, engineeringIncentivePct, pricingMethod: method };
  let categoryAdditionAmt;
  let discountAmt;
  let listCogs = cogs;
  let supplierDiscountAmt = 0;
  if (Array.isArray(lines) && lines.length) {
    // Optional and excluded lines are never part of the base price, COGS or GP.
    const priced = priceLines(lines.filter(inBase), { ...levers, categoryAdditionPct, discountPct, supplierDiscountPct });
    categoryAdditionAmt = priced.reduce((s, l) => s + l.categoryAdditionAmt, 0);
    discountAmt = priced.reduce((s, l) => s + l.discountAmt, 0);
    // COGS is the sum of the lines' NET costs (post supplier discount) - never the list total, even
    // when a `cogs` scalar was also passed in (the engineering/BOQ builder's raw list sum): the lines
    // are the authoritative, per-line-accurate figure once a supplier discount exists on any of them.
    listCogs = priced.reduce((s, l) => s + l.listCost, 0);
    cogs = priced.reduce((s, l) => s + l.cost, 0);
    supplierDiscountAmt = listCogs - cogs;
    // Effective percentages over the whole BOQ (reporting, Sales-limit and concession checks): the
    // exact value when every costed line has the same one (no floating-point noise), else weighted by
    // line cost - all three percentages are percentages OF (the relevant) COST.
    const costed = priced.filter(l => l.cost);
    const uniform = key => (costed.length && costed.every(l => l[key] === costed[0][key]) ? costed[0][key] : null);
    categoryAdditionPct = uniform('categoryAdditionPct') ?? (cogs ? categoryAdditionAmt / cogs : categoryAdditionPct);
    discountPct = uniform('discountPct') ?? (cogs ? discountAmt / cogs : 0);
    supplierDiscountPct = uniform('supplierDiscountPct') ?? (listCogs ? supplierDiscountAmt / listCogs : supplierDiscountPct);
  } else {
    // No lines: `cogs` is assumed ALREADY net (the caller's responsibility - e.g. a pre-net-COGS
    // figure stored on an old revision). `listCogs` is reconstructed only for reporting.
    categoryAdditionAmt = cogs * categoryAdditionPct;
    discountAmt = cogs * discountPct;
    listCogs = supplierDiscountPct < 1 ? cogs / (1 - supplierDiscountPct) : cogs;
    supplierDiscountAmt = listCogs - cogs;
  }
  const overheadAmt = cogs * overheadPct;
  const contingencyAmt = cogs * contingencyPct;
  const profitAmt = cogs * profitPct; // brief 3.3: profit is taken on (net) COGS, never on COGS + overhead + contingency
  const poolAmt = overheadAmt + contingencyAmt + profitAmt;
  const m = markupMultiplier(levers, method);
  // The price before category addition and discount: (net) COGS x (1 + m).
  const basePrice = cogs * (1 + m);
  const preDiscount = basePrice + categoryAdditionAmt;
  const netExclVat = preDiscount - discountAmt;
  const vatAmt = netExclVat * vatPct;
  const grossInclVat = netExclVat + vatAmt;
  // Gross profit = selling price (net, excl. VAT) - COGS, in both methods - nothing else deducted.
  const { grossProfit, grossProfitPct } = grossProfitOf({ netExclVat, cogs });
  // The bonus and the incentive: 'gp' - a % of the FINAL GP (after category addition and discount);
  // 'pool' (v12) - a % of the markup pool, as that method was built.
  const salesBonusAmt = method === 'gp' ? grossProfit * salesBonusPct : poolAmt * salesBonusPct;
  const engineeringIncentiveAmt = method === 'gp' ? grossProfit * engineeringIncentivePct : poolAmt * engineeringIncentivePct;
  // EBITDA = GP - overhead - contingency - sales bonus - engineering incentive (both methods; = the
  // profit lever when there is no category addition or discount).
  const ebitda = grossProfit - overheadAmt - contingencyAmt - salesBonusAmt - engineeringIncentiveAmt;
  const ebitdaPctOfNet = netExclVat ? ebitda / netExclVat : null;
  const ebitdaPctOfGp = grossProfit ? ebitda / grossProfit : null;
  const perKwpExclVat = kWp ? netExclVat / kWp : null;
  const perKwpInclVat = kWp ? grossInclVat / kWp : null;

  return {
    pricingMethod: method, markupMultiplier: m,
    // `cogs` is the NET figure (COGS must always use N, never the list cost) - `listCogs` is the
    // gross/list total before any supplier discount, kept only for the "Gross List Cost" /
    // "Less Supplier Discount" reporting rows; nothing downstream (GP, EBITDA, bonuses, VAT) ever
    // reads listCogs - they all use the net `cogs`, exactly as before this feature existed.
    cogs, listCogs, supplierDiscountPct, supplierDiscountAmt,
    overheadPct, overheadAmt, contingencyPct, contingencyAmt, profitPct, profitAmt, poolAmt,
    salesBonusPct, salesBonusAmt, engineeringIncentivePct, engineeringIncentiveAmt, basePrice,
    categoryAdditionPct, categoryAdditionAmt, discountPct, discountAmt,
    // Sum of the BOQ Final Line Totals (cost + category addition - discount), before markup.
    finalLinesTotal: cogs + categoryAdditionAmt - discountAmt,
    netExclVat, vatPct, vatAmt, grossInclVat, perKwpExclVat, perKwpInclVat, designKwp: kWp,
    grossProfit, grossProfitPct,
    ebitda, ebitdaPctOfNet, ebitdaPctOfGp,
    // The same figure under its pre-v13 name (kept for stored revisions and older readers).
    operatingProfit: ebitda, operatingProfitPct: ebitdaPctOfNet,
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
  const gp = grossProfitOf(plain);
  // EBITDA (GP - OH - C - SB - EI): stored from Config v13; for an older revision it is its stored
  // operating profit (the same formula), else derived from its own stored amounts.
  const ebitda = typeof plain.ebitda === 'number' ? plain.ebitda
    : typeof plain.operatingProfit === 'number' ? plain.operatingProfit
      : gp.grossProfit - (plain.overheadAmt || 0) - (plain.contingencyAmt || 0) - (plain.salesBonusAmt || 0) - (plain.engineeringIncentiveAmt || 0);
  return {
    ...plain, ...gp,
    pricingMethod: methodOf(plain.pricingMethod),
    ebitda,
    ebitdaPctOfNet: plain.netExclVat ? ebitda / plain.netExclVat : null,
    ebitdaPctOfGp: gp.grossProfit ? ebitda / gp.grossProfit : null,
  };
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

// DE-CR-CAT-01 5.3: the floor itself may be released, and solving for it lands a hair under in floating point.
const isBelowGpFloor = (gpPct, floor) => gpPct < floor - 1e-9;

module.exports = {
  isBelowGpFloor, grossProfitOf, withGrossProfit, finalLineTotalOf, lineAfterCategoryAddition, BRIEF_DEFAULT_LEVERS, V13_DEFAULT_LEVERS, LEVER_KEYS,
  PRICING_METHODS, methodOf, markupMultiplier, resultingGpPct, pricingLeversOf,
  priceCommercialRevision, priceLines, pickLevers,
};
