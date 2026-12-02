const { test } = require('node:test');
const assert = require('node:assert/strict');
const { priceCommercialRevision, grossProfitOf, withGrossProfit, priceLines, BRIEF_DEFAULT_LEVERS } = require('../../services/commercial/commercialPricingService');

// Gross margin (MD, 2 Dec 2026):
//   Gross Profit   = Selling Price (net, excl. VAT) - COGS
//   Gross Margin % = Gross Profit / Selling Price x 100
// The sales bonus is NOT deducted (neither is the engineering incentive): it stays in the price stack
// and in operating profit (commissions), unchanged. Pure functions - no database.

const close = (a, b, label) => assert.ok(Math.abs(a - b) < 1e-6, `${label}: ${a} vs ${b}`);
const VAT = 0.14;
const BASE = { overheadPct: 0.1, contingencyPct: 0.02, profitPct: 0.1, engineeringIncentivePct: 0.05, categoryAdditionPct: 0, discountPct: 0, vatPct: VAT };

test('1. gross margin without a sales bonus: (net - COGS) / net', () => {
  const p = priceCommercialRevision({ cogs: 100000, ...BASE, salesBonusPct: 0 });
  close(p.grossProfit, p.netExclVat - 100000, 'GP');
  close(p.grossProfitPct, (p.netExclVat - 100000) / p.netExclVat, 'GM');
});

test('2. gross margin with a sales bonus: the bonus is in the price but never deducted from gross profit', () => {
  const p = priceCommercialRevision({ cogs: 100000, ...BASE, salesBonusPct: 0.055 });
  assert.ok(p.salesBonusAmt > 0, 'the sales bonus is still calculated');
  close(p.grossProfit, p.netExclVat - p.cogs, 'GP = net - COGS');
  assert.notEqual(Math.round(p.grossProfit), Math.round(p.netExclVat - p.cogs - p.salesBonusAmt), 'not net - COGS - bonus');
  // Operating profit still carries the bonus and the incentive (commission / financial calculations unchanged).
  close(p.operatingProfit, p.netExclVat - p.cogs - p.salesBonusAmt - p.engineeringIncentiveAmt - p.overheadAmt - p.contingencyAmt, 'operating profit');
});

test('3. different COGS values: GP and GM follow net and COGS only', () => {
  for (const cogs of [1, 1000, 250000, 1784538.4]) {
    const p = priceCommercialRevision({ cogs, ...BASE, salesBonusPct: 0.055 });
    close(p.grossProfit, p.netExclVat - cogs, `GP at ${cogs}`);
    close(p.grossProfitPct, 1 - cogs / p.netExclVat, `GM at ${cogs}`);
  }
  // With the default stack (markup factor 1.2431, no addition/discount) the margin is the same at any COGS.
  const a = priceCommercialRevision({ cogs: 1000, ...BRIEF_DEFAULT_LEVERS, categoryAdditionPct: 0, discountPct: 0, vatPct: VAT });
  const b = priceCommercialRevision({ cogs: 900000, ...BRIEF_DEFAULT_LEVERS, categoryAdditionPct: 0, discountPct: 0, vatPct: VAT });
  close(a.grossProfitPct, b.grossProfitPct, 'same margin');
  close(a.grossProfitPct, 1 - 1 / 1.2431, 'margin = 1 - 1/markup factor');
});

test('4. zero selling price: no division by zero (margin null, profit = -COGS)', () => {
  assert.deepEqual(grossProfitOf({ netExclVat: 0, cogs: 0 }), { grossProfit: 0, grossProfitPct: null });
  assert.deepEqual(grossProfitOf({ netExclVat: 0, cogs: 500 }), { grossProfit: -500, grossProfitPct: null });
  assert.deepEqual(grossProfitOf({ netExclVat: null, cogs: 500 }), { grossProfit: null, grossProfitPct: null });
  const p = priceCommercialRevision({ cogs: 0, ...BASE, salesBonusPct: 0.055 });
  assert.equal(p.grossProfitPct, null);
  assert.equal(p.operatingProfitPct, null);
});

test('5. adding or changing the sales bonus changes the price but never gross profit against that price; at a fixed price GP and GM do not move', () => {
  // Same selling price, any bonus: identical GP and GM (the definition has no bonus term).
  for (const bonus of [0, 0.03, 0.055, 0.2]) {
    const stored = { netExclVat: 150000, cogs: 100000, salesBonusAmt: 150000 * bonus };
    assert.deepEqual(withGrossProfit(stored).grossProfit, 50000);
    close(withGrossProfit(stored).grossProfitPct, 1 / 3, `GM with bonus ${bonus}`);
  }
  // Recomputed with different bonuses, GP is always exactly net - COGS (the bonus only raises the price).
  for (const bonus of [0, 0.055, 0.2]) {
    const p = priceCommercialRevision({ cogs: 100000, ...BASE, salesBonusPct: bonus });
    close(p.grossProfit, p.netExclVat - 100000, `bonus ${bonus}`);
  }
});

test('a revision priced before the change (GP stored net of the bonus and incentive) reads with the new definition; nothing else changes', () => {
  const old = { cogs: 100000, netExclVat: 124310, salesBonusAmt: 1210, engineeringIncentiveAmt: 1100, grossProfit: 124310 - 100000 - 1210 - 1100, grossProfitPct: 0.1770, operatingProfit: 10000, vatAmt: 17403.4 };
  const read = withGrossProfit(old);
  close(read.grossProfit, 24310, 'GP');
  close(read.grossProfitPct, 24310 / 124310, 'GM');
  assert.equal(read.operatingProfit, 10000, 'operating profit untouched');
  assert.equal(read.vatAmt, 17403.4);
  assert.equal(old.grossProfit, 22000, 'the stored object is not modified');
});

test('BOQ line gross profit: selling - line cost (no bonus share)', () => {
  const [l] = priceLines([{ component: 'PV', total: 10000, categoryAdditionPct: 0.1, discountPct: 0 }], { ...BRIEF_DEFAULT_LEVERS });
  close(l.lineMargin, l.lineSellingTotal - 10000, 'line margin');
  const gp = grossProfitOf({ netExclVat: l.lineSellingTotal, cogs: 10000 });
  close(gp.grossProfit, l.lineMargin, 'same as the line margin');
});
