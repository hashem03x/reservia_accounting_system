const { test } = require('node:test');
const assert = require('node:assert/strict');
const { priceLines, priceCommercialRevision } = require('../../services/commercial/commercialPricingService');

// 2 Dec 2026 (MD instruction): the category addition and the discount are both calculated on the
// ORIGINAL line total (quantity x unit cost), BEFORE markup, and are not compounded:
//   Final Line Total = line total + line total x addition % - line total x discount %
//   selling price    = Final Line Total + markup (line total x (markup factor - 1)), markup unchanged.
// Pure functions - no database.

const r2 = n => Math.round(n * 100) / 100;
const NO_MARKUP = {};
const DEFAULT_LEVERS = { overheadPct: 0.1, contingencyPct: 0.02, profitPct: 0.1, salesBonusPct: 0.055, engineeringIncentivePct: 0.05 };
const factor = l => 1 + ((l.overheadPct || 0) + (l.contingencyPct || 0) + (l.profitPct || 0)) * (1 + (l.salesBonusPct || 0) + (l.engineeringIncentivePct || 0));
const line = (o = {}) => ({ component: 'PV Modules', qty: 10, unitPrice: 1000, total: 10000, categoryAdditionPct: 0, discountPct: 0, ...o });

test("the user's example: 10 x 1,000 = 10,000, +10% addition, -5% discount -> Final Line Total 10,500", () => {
  const [p] = priceLines([line({ categoryAdditionPct: 0.1, discountPct: 0.05 })], NO_MARKUP);
  assert.equal(p.categoryAdditionAmt, 1000);
  assert.equal(p.discountAmt, 500);
  assert.equal(p.finalLineTotal, 10500);
  assert.equal(p.lineSellingTotal, 10500, 'no markup configured -> selling = Final Line Total');
});

test('category addition only', () => {
  const [p] = priceLines([line({ categoryAdditionPct: 0.19 })], DEFAULT_LEVERS);
  assert.equal(p.categoryAdditionAmt, 1900, '19% of the 10,000 line cost - not of the marked-up price');
  assert.equal(p.discountAmt, 0);
  assert.equal(p.finalLineTotal, 11900);
  assert.equal(r2(p.markupAmt), r2(10000 * (factor(DEFAULT_LEVERS) - 1)));
  assert.equal(r2(p.lineSellingTotal), r2(11900 + p.markupAmt));
});

test('discount only', () => {
  const [p] = priceLines([line({ discountPct: 0.05 })], DEFAULT_LEVERS);
  assert.equal(p.discountAmt, 500, '5% of the 10,000 line cost');
  assert.equal(p.finalLineTotal, 9500);
  assert.equal(r2(p.lineSellingTotal), r2(9500 + p.markupAmt));
  assert.equal(p.belowCost, false, 'still above cost with the markup');
});

test('both: additive on the line cost, never compounded (and never on a marked-up price)', () => {
  const [p] = priceLines([line({ categoryAdditionPct: 0.19, discountPct: 0.1 })], DEFAULT_LEVERS);
  assert.equal(p.finalLineTotal, 10000 + 1900 - 1000);
  const compounded = 10000 * factor(DEFAULT_LEVERS) * 1.19 * 0.9;
  assert.notEqual(r2(p.lineSellingTotal), r2(compounded));
  assert.equal(r2(p.lineSellingTotal), r2(10000 * factor(DEFAULT_LEVERS) + 1900 - 1000));
  assert.equal(r2(p.lineAfterCategoryAddition), r2(10000 * factor(DEFAULT_LEVERS) + 1900), 'price after addition, before discount');
});

test('zero category addition and zero discount: Final Line Total = line total; selling = cost x markup', () => {
  const [p] = priceLines([line()], DEFAULT_LEVERS);
  assert.equal(p.finalLineTotal, 10000);
  assert.equal(r2(p.lineSellingTotal), r2(10000 * factor(DEFAULT_LEVERS)));
});

test('different markup percentages change only the markup - never the addition, discount or Final Line Total', () => {
  const l = line({ categoryAdditionPct: 0.15, discountPct: 0.03 });
  const results = [NO_MARKUP, DEFAULT_LEVERS, { ...DEFAULT_LEVERS, profitPct: 0.25, overheadPct: 0.2 }].map(lev => priceLines([l], lev)[0]);
  for (const p of results) {
    assert.equal(p.categoryAdditionAmt, 1500);
    assert.equal(p.discountAmt, 300);
    assert.equal(p.finalLineTotal, 11200);
  }
  assert.ok(results[0].markupAmt === 0 && results[1].markupAmt > 0 && results[2].markupAmt > results[1].markupAmt);
  results.forEach(p => assert.equal(r2(p.lineSellingTotal), r2(p.finalLineTotal + p.markupAmt)));
});

test('multiple lines with their own percentages: the revision totals are the sums of the lines, percentages are % of cost', () => {
  const lines = [
    line({ component: 'PV Modules', total: 10000, categoryAdditionPct: 0.19, discountPct: 0 }),
    line({ component: 'Inverter', qty: 1, unitPrice: 5000, total: 5000, categoryAdditionPct: 0.1, discountPct: 0.05 }),
    line({ component: 'Installation', qty: 1, unitPrice: 2000, total: 2000, categoryAdditionPct: 0, discountPct: 0.2 }),
    line({ component: 'DC Circuit Breaker', qty: null, unitPrice: null, total: null }),
  ];
  const priced = priceLines(lines, DEFAULT_LEVERS);
  assert.deepEqual(priced.map(p => p.finalLineTotal), [11900, 5250, 1600, 0]);
  const cogs = 17000;
  const rev = priceCommercialRevision({ cogs, vatPct: 0.14, ...DEFAULT_LEVERS, lines });
  assert.equal(rev.categoryAdditionAmt, 1900 + 500);
  assert.equal(rev.discountAmt, 250 + 400);
  assert.equal(rev.finalLinesTotal, 11900 + 5250 + 1600);
  assert.equal(r2(rev.netExclVat), r2(priced.reduce((s, p) => s + p.lineSellingTotal, 0)), 'net = sum of the line selling totals');
  assert.equal(r2(rev.netExclVat), r2(rev.basePrice + rev.categoryAdditionAmt - rev.discountAmt));
  assert.equal(r2(rev.categoryAdditionPct), r2(2400 / cogs), 'effective % of COGS');
  assert.equal(r2(rev.discountPct), r2(650 / cogs));
  // GP is unchanged in shape: net - COGS - sales bonus - engineering incentive.
  // 2 Dec 2026 (MD): gross profit = net - COGS (the sales bonus and the engineering incentive are no longer deducted): the reference deal 28.61% -> 30.22%; operating profit unchanged.
  assert.equal(r2(rev.grossProfit), r2(rev.netExclVat - cogs));
});

test('revision level without lines: addition and discount on COGS (before markup), not compounded', () => {
  const rev = priceCommercialRevision({ cogs: 100000, vatPct: 0.14, ...DEFAULT_LEVERS, categoryAdditionPct: 0.19, discountPct: 0.05 });
  assert.equal(rev.categoryAdditionAmt, 19000);
  assert.equal(rev.discountAmt, 5000);
  assert.equal(r2(rev.netExclVat), r2(100000 * factor(DEFAULT_LEVERS) + 19000 - 5000));
  assert.equal(rev.finalLinesTotal, 114000);
});

test('a large discount below cost is flagged (MD sign-off), as before', () => {
  const [p] = priceLines([line({ discountPct: 0.5 })], DEFAULT_LEVERS);
  assert.equal(p.finalLineTotal, 5000);
  assert.equal(p.belowCost, p.lineSellingTotal < 10000);
  assert.equal(p.belowCost, true);
});

test('proposal (internal copy) and the shared helper: the BOQ table shows the Final Line Total per line and in total, from the same stored values', async () => {
  const PDFDocument = require('pdfkit');
  const { BRIEF_DEFAULT_LEVERS, finalLineTotalOf } = require('../../services/commercial/commercialPricingService');
  const { proposalSettings } = require('../../services/commercial/dealEngineSettings');
  const { buildProposalData } = require('../../services/commercial/proposalService');
  const { renderProposalPdf } = require('../../services/commercial/proposalPdf');
  const lines = [
    { component: 'PV Modules', description: 'x', qty: 10, unit: 'pcs', unitPrice: 1000, total: 10000, categoryAdditionPct: 0.1, discountPct: 0.05 },
    { component: 'Installation', description: 'y', qty: 1, unit: 'lot', unitPrice: 5000, total: 5000, categoryAdditionPct: 0, discountPct: 0 },
  ];
  const levers = { ...BRIEF_DEFAULT_LEVERS };
  const priced = priceLines(lines, levers);
  const boqLines = lines.map((l, i) => ({ ...l, ...priced[i] }));
  const pricing = priceCommercialRevision({ cogs: 15000, lines: boqLines, vatPct: 0.14, ...levers });
  // Helper: stored value first; a line stored before the field existed is derived from its cost and %s.
  assert.equal(finalLineTotalOf(boqLines[0]), 10500);
  assert.equal(finalLineTotalOf({ total: 10000, categoryAdditionPct: 0.1, discountPct: 0.05 }), 10500);
  assert.equal(finalLineTotalOf({ total: null }), null);
  const seen = [];
  const orig = PDFDocument.prototype.text;
  PDFDocument.prototype.text = function (t, ...rest) { if (t != null) seen.push(String(t)); return orig.call(this, t, ...rest); };
  try {
    const data = buildProposalData({ project: { category: 'On-Grid C&I', region: 'Cairo', country: 'Egypt' }, revision: { boqLines, pricing, revisionNumber: 1 }, proposalNumber: 'P-T', issueDate: new Date(), settings: proposalSettings({}) });
    const buf = await renderProposalPdf(data, { copy: 'internal' });
    assert.ok(buf.length > 1000);
  } finally {
    PDFDocument.prototype.text = orig;
  }
  assert.ok(seen.includes('Final line total'), 'column header');
  const money = seen.filter(t => /^[0-9,]+\.\d\d$/.test(t));
  // PV line: cost 10,000 -> final 10,500 -> after addition 13,431.00 -> selling 12,931.00; totals row 15,000 / 15,500.
  for (const v of ['10,000.00', '10,500.00', '13,431.00', '12,931.00', '15,500.00']) assert.ok(money.includes(v), v);
  assert.equal(r2(pricing.netExclVat), 19146.5, 'net = sum of line selling totals');
  assert.ok(money.includes('19,146.50'));
});
