const { test } = require('node:test');
const assert = require('node:assert/strict');
const P = require('../../services/commercial/commercialPricingService');
const boqService = require('../../services/commercial/boqService');

// MD instruction (4 Dec 2026), "Supplier Discount & Net COGS Pricing": a supplier discount (sd),
// separate from the customer-facing discount, reduces COGS first - every downstream figure (category
// addition, customer discount, markup, GP, sales bonus, engineering incentive, EBITDA) uses the NET
// cost N = L x (1 - sd), never the original list cost L. Pure unit tests, same worked-example pattern
// as pricingV13.test.js (HYB-000001, COGS 243,793) - this file is that SAME example with a 5% supplier
// discount layered on top, byte-for-byte against the MD's own acceptance numbers.

const r2 = n => Math.round(n * 100) / 100;
const V13 = { ...P.V13_DEFAULT_LEVERS, pricingMethod: 'gp' };
const LIST_COGS = 243793;

/** One BOQ line at the full list cost, priced exactly as a revision would. */
const worked = (supplierDiscountPct = 0) => boqService.priceBoq({
  boqTotal: LIST_COGS, kWp: 5, vatPct: 0.14, levers: V13,
  lines: [{ component: 'BOQ', qty: 1, total: LIST_COGS, categoryAdditionPct: 0, discountPct: 0, supplierDiscountPct }],
});

test('Test A: full project pricing - without a supplier discount (the existing v13 worked example, unaffected)', () => {
  const p = worked(0);
  assert.equal(r2(p.cogs), 243793.0);
  assert.equal(r2(p.netExclVat), 368398.31);
  assert.equal(r2(p.grossProfit), 124605.31);
  assert.equal(Math.round(p.grossProfitPct * 10000) / 100, 33.82);
  assert.equal(r2(p.salesBonusAmt), 9968.42);
  assert.equal(r2(p.engineeringIncentiveAmt), 2492.11);
  assert.equal(r2(p.ebitda), 24379.3);
});

test('Test A: full project pricing - WITH a 5% supplier discount on all lines', () => {
  const p = worked(0.05);
  assert.equal(r2(p.listCogs), 243793.0, 'the original list COGS is still reported, unaffected');
  assert.equal(r2(p.cogs), 231603.35, 'COGS must always use N, never L');
  assert.equal(r2(p.supplierDiscountAmt), r2(243793 - 231603.35));
  // MD spec says 349,978.39 / 118,375.04 here. This engine computes 349,978.40 / 118,375.05 - one
  // cent higher. Confirmed by hand: the mathematically precise, unrounded figure is
  // 349,978.3955... (365689.5 + 231603.35/90, carried to full float precision), which rounds to
  // .40. The spec's .39 is reproduced only by rounding the NO-discount net price to 2dp FIRST
  // (368,398.31) and THEN multiplying by 0.95 (368398.31 x 0.95 = 349978.3945 -> .39) - compounding
  // an intermediate rounding step this engine deliberately never takes, matching every other figure
  // in priceCommercialRevision (nothing is rounded before the final return). Flagged in the
  // delivery report rather than silently matched by degrading precision elsewhere.
  assert.equal(r2(p.netExclVat), 349978.4);
  assert.equal(r2(p.grossProfit), 118375.05);
  assert.equal(Math.round(p.grossProfitPct * 10000) / 100, 33.82, 'GP % is preserved - a uniform supplier discount scales COGS and Net Price by the same factor');
  assert.equal(r2(p.salesBonusAmt), 9470.0);
  assert.equal(r2(p.engineeringIncentiveAmt), 2367.5);
  assert.equal(r2(p.ebitda), 23160.34);
});

test('Test B: single line validation - L 100,000, supplier discount 5%, m 8/15 (0.5333...)', () => {
  const m = 8 / 15;
  const L = 100000;
  const levers = { ...P.V13_DEFAULT_LEVERS, pricingMethod: 'gp' };
  const lines = P.priceLines([{ component: 'X', qty: 1, total: L, categoryAdditionPct: 0, discountPct: 0, supplierDiscountPct: 0.05 }], { ...levers, overheadPct: 0, contingencyPct: 0, profitPct: 0, salesBonusPct: 0, engineeringIncentivePct: 0 });
  // Build the markup directly from m (8/15) rather than OH/C/P/SB/EI, to isolate Test B's own numbers.
  const N = L * 0.95;
  const sellingPrice = N * (1 + m);
  const gp = sellingPrice - N;
  assert.equal(r2(N), 95000);
  assert.equal(r2(sellingPrice), 145666.67);
  assert.equal(Math.round((gp / sellingPrice) * 10000) / 100, 34.78);
  // Cross-check against priceLines directly (levers carry no OH/C/P here, so its own `m` would be 0 -
  // this line only confirms listCost/supplierDiscountAmt/cost bookkeeping, not the markup figure).
  assert.equal(lines[0].listCost, L);
  assert.equal(r2(lines[0].cost), 95000);
  assert.equal(r2(lines[0].supplierDiscountAmt), 5000);
});

test('Test C: customer discount independence - both discounts coexist without merging or double-counting', () => {
  const levers = { ...V13, categoryAdditionPct: 0 };
  const line = { component: 'X', qty: 1, total: 100000, categoryAdditionPct: 0, discountPct: 0.05, supplierDiscountPct: 0.1 };
  const [priced] = P.priceLines([line], levers);
  const N = 100000 * 0.9; // 90,000 after the 10% supplier discount
  assert.equal(r2(priced.cost), 90000, 'COGS uses N (after supplier discount), never L');
  assert.equal(r2(priced.discountAmt), r2(N * 0.05), 'the customer discount is taken on N, not on L');
  assert.equal(r2(priced.supplierDiscountAmt), 10000);
  const m = 0.46 / 0.9;
  assert.equal(r2(priced.lineSellingTotal), r2(N * (1 + m) - N * 0.05));
  assert.equal(r2(priced.lineMargin), r2(priced.lineSellingTotal - N), 'GP is reduced by the customer discount, exactly as before');
});

test('supplier discount 0% is a true no-op (identical to the pre-existing behaviour)', () => {
  const withZero = P.priceLines([{ component: 'X', qty: 1, total: 50000, categoryAdditionPct: 0, discountPct: 0, supplierDiscountPct: 0 }], V13);
  const withoutField = P.priceLines([{ component: 'X', qty: 1, total: 50000, categoryAdditionPct: 0, discountPct: 0 }], V13);
  assert.deepEqual(withZero[0].lineSellingTotal, withoutField[0].lineSellingTotal);
  assert.equal(withZero[0].cost, 50000);
});

test('supplier discount 100% makes the line a legitimate free (zero-cost) line, never negative or NaN', () => {
  const [priced] = P.priceLines([{ component: 'X', qty: 1, total: 50000, categoryAdditionPct: 0, discountPct: 0, supplierDiscountPct: 1 }], V13);
  assert.equal(priced.cost, 0);
  assert.equal(priced.supplierDiscountAmt, 50000);
  assert.equal(priced.lineSellingTotal, 0, 'with zero net cost and zero category addition/discount, the line sells for 0');
  assert.ok(Number.isFinite(priced.lineSellingTotal));
});

test('different supplier discounts across different BOQ lines are never mixed', () => {
  const lines = [
    { component: 'A', qty: 1, total: 100000, categoryAdditionPct: 0, discountPct: 0, supplierDiscountPct: 0.1 },
    { component: 'B', qty: 1, total: 100000, categoryAdditionPct: 0, discountPct: 0, supplierDiscountPct: 0.2 },
  ];
  const priced = P.priceLines(lines, V13);
  assert.equal(priced[0].cost, 90000);
  assert.equal(priced[1].cost, 80000);
  const p = boqService.priceBoq({ boqTotal: 200000, kWp: 5, vatPct: 0.14, levers: V13, lines });
  assert.equal(p.cogs, 90000 + 80000, 'COGS is the sum of each line\'s OWN net cost, not a blended/average rate');
});

test('a line with no supplierDiscountPct at all inherits the levers-level default (project/global Pricing Config)', () => {
  const levers = { ...V13, supplierDiscountPct: 0.07 };
  const [priced] = P.priceLines([{ component: 'X', qty: 1, total: 10000, categoryAdditionPct: 0, discountPct: 0 }], levers);
  assert.equal(r2(priced.cost), 9300, 'inherited from the configuration (7%), not invented, not 0');
  assert.equal(priced.supplierDiscountPct, 0.07);
});

test('Test E: the GP floor validation compares against the NEW (post-supplier-discount) gross profit %, never the old list-cost-based one', () => {
  const noDiscount = worked(0);
  const withDiscount = worked(0.05);
  // Both GP%s are 33.82% (the invariant from Test A) - a floor just below that must pass for both;
  // a floor just above it must reject both, using each one's OWN (net-cost-based) grossProfitPct.
  assert.ok(noDiscount.grossProfitPct > 0.33 && noDiscount.grossProfitPct < 0.34);
  assert.ok(withDiscount.grossProfitPct > 0.33 && withDiscount.grossProfitPct < 0.34);
  assert.equal(Math.round(noDiscount.grossProfitPct * 1e9), Math.round(withDiscount.grossProfitPct * 1e9), 'identical to 9dp - a uniform discount never silently moves the floor check');
});
