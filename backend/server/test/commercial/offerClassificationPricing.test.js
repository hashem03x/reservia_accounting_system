const { test } = require('node:test');
const assert = require('node:assert/strict');

// Included / Optional / Excluded lines and the overall GP target: the pricing rules on their own (no database).
const { priceLines, priceCommercialRevision, V13_DEFAULT_LEVERS, resultingGpPct } = require('../../services/commercial/commercialPricingService');
const { solveTarget, standardLevers } = require('../../services/commercial/targetPricing');
const { withLineSelling } = require('../../services/commercial/revisionService');
const { offerTotals } = require('../../utils/commercial/offerTotals');
const { gpApprovalProblem } = require('../../utils/commercial/gpRule');
const rules = require('../../utils/commercial/boqLineRules');
const { fingerprints } = require('../../utils/commercial/approvalFingerprint');

const PV = 'On-Grid C&I';
const LEVERS = { ...V13_DEFAULT_LEVERS, pricingMethod: 'gp' };
const line = (component, total, classification) => ({ component, qty: 1, unit: 'pc', unitPrice: total, total, ...(classification ? { classification } : {}) });
const near = (a, b, tol = 0.005) => assert.ok(Math.abs(a - b) <= tol, `${a} is not ${b}`);
/** Lines whose SELLING price is the given amount at the default markup. */
const selling = (component, price, classification) => line(component, price * (1 - resultingGpPct(LEVERS, 'gp')), classification);
function priced(lines, levers = LEVERS, optional = levers) {
  const boqLines = withLineSelling(lines, levers, optional);
  return { boqLines, pricing: priceCommercialRevision({ cogs: 0, vatPct: 0.14, ...levers, lines: boqLines }) };
}
function atGp(lines, gpPct, levers = LEVERS) {
  const solved = solveTarget({ levers, lines, category: PV, byCategory: false, target: { targetMode: 'gp', targetGpPct: gpPct, gpRule: 1, roundUp: true, standardProfitPct: levers.profitPct } });
  const optional = standardLevers({ levers: solved.levers, category: PV, stored: solved.record });
  return { ...priced(lines, solved.levers, optional), record: solved.record };
}

test('the brief example: 750,000 base, 75,000 optional, 825,000 with every option', () => {
  const option = priced([selling('A', 500000), selling('B', 200000), selling('C', 50000), selling('D', 75000, 'optional'), selling('E', 20000, 'excluded')]);
  const t = offerTotals(option);
  assert.deepEqual(t.base, { netExclVat: 750000, vatAmt: 105000, grossInclVat: 855000 });
  assert.deepEqual(t.optional, { netExclVat: 75000, vatAmt: 10500, grossInclVat: 85500 });
  assert.deepEqual(t.withAllOptions, { netExclVat: 825000, vatAmt: 115500, grossInclVat: 940500 });
  assert.deepEqual(t.counts, { included: 3, optional: 1, excluded: 1 });
});

test('lines without a classification price exactly as before', () => {
  const lines = [line('A', 600000), line('B', 250000)];
  const marked = lines.map(l => ({ ...l, classification: 'included' }));
  assert.deepEqual(priced(lines).pricing, priced(marked).pricing);
  assert.equal(fingerprints({ boqLines: lines }).technical, fingerprints({ boqLines: marked }).technical);
  assert.notEqual(fingerprints({ boqLines: lines }).technical, fingerprints({ boqLines: [lines[0], { ...lines[1], classification: 'optional' }] }).technical);
});

test('an excluded line has no selling price, keeps its cost and never blocks', () => {
  const { boqLines } = priced([line('A', 1000), line('X', 500, 'excluded')]);
  assert.equal(boqLines[1].lineSellingTotal, null);
  assert.equal(boqLines[1].total, 500);
  assert.equal(rules.unpricedLines([{ ...line('X', null, 'excluded'), unitPrice: null }]).length, 0);
  assert.equal(rules.unpricedLines([{ ...line('O', null, 'optional'), unitPrice: null }]).length, 1);
  assert.deepEqual(rules.customerLines(boqLines).map(l => l.component), ['A']);
});

for (const [gp, net] of [[0.4, 1666666.67], [0.35, 1538461.54], [0.3499, 1538224.89], [0.3, 1428571.43]]) {
  test(`cost 1,000,000 at ${gp * 100}% GP is ${net} and the lines add up to it`, () => {
    const lines = [line('A', 600000), line('B', 250000), line('C', 150000)];
    const { pricing, boqLines } = atGp(lines, gp);
    near(pricing.netExclVat, net, 1e-4);
    assert.ok(pricing.grossProfitPct >= gp - 1e-12, 'GP never lands under the target');
    near(boqLines.reduce((s, l) => s + l.lineSellingTotal, 0), pricing.netExclVat, 1e-4);
    assert.equal(pricing.cogs, 1000000);
    assert.deepEqual(boqLines.map(l => l.total), [600000, 250000, 150000]);
    near(boqLines[0].lineSellingTotal / boqLines[1].lineSellingTotal, 600000 / 250000, 1e-9);
  });
}

test('an adjustment lands on the target with awkward costs, additions, discounts and the older pricing method', () => {
  const lines = [{ ...line('A', 333333.33), categoryAdditionPct: 0.05 }, { ...line('B', 77777.77), discountPct: 0.03 }, { ...line('C', 1234.56), supplierDiscountPct: 0.1 }];
  for (const levers of [LEVERS, { ...LEVERS, pricingMethod: 'pool' }]) {
    const { pricing } = atGp(lines, 0.37, levers);
    assert.ok(pricing.grossProfitPct >= 0.37 - 1e-12 && pricing.grossProfitPct < 0.37 + 1e-6);
    assert.equal(pricing.pricingMethod, levers.pricingMethod);
  }
});

test('the adjustment ignores optional and excluded lines and leaves the optional price alone', () => {
  const lines = [line('A', 1000000), line('O', 100000, 'optional'), line('X', 900000, 'excluded')];
  const before = priced(lines).boqLines[1].lineSellingTotal;
  const { pricing, boqLines } = atGp(lines, 0.4);
  near(pricing.netExclVat, 1666666.67, 1e-4);
  near(boqLines[1].lineSellingTotal, before, 1e-6);
});

test('a target outside the profit limits is refused', () => {
  const lines = [line('A', 1000)];
  assert.throws(() => atGp(lines, 0.25), /profit lever must stay between/);
  assert.throws(() => atGp(lines, 0.6), /profit lever must stay between/);
});

test('a GP below 35% needs an approval for that cost', () => {
  const option = (gp, cost, approval) => ({ pricing: { cogs: cost, netExclVat: cost / (1 - gp) }, pricingConfigApplied: { levers: { targetMode: 'gp', gpRule: 1, ...(approval ? { gpApproval: approval } : {}) } } });
  assert.equal(gpApprovalProblem(option(0.35, 1000)), null);
  assert.match(gpApprovalProblem(option(0.3, 1000)), /no Managing Director approval/);
  assert.equal(gpApprovalProblem(option(0.3, 1000, { gpPct: 0.3, cost: 1000 })), null);
  assert.match(gpApprovalProblem(option(0.3, 1100, { gpPct: 0.3, cost: 1000 })), /cost changed/);
  assert.match(gpApprovalProblem(option(0.29, 1000, { gpPct: 0.3, cost: 1000 })), /approved/);
  // Prices set before this rule are not judged by it.
  assert.equal(gpApprovalProblem({ pricing: { cogs: 1000, netExclVat: 1200 }, pricingConfigApplied: { levers: { targetMode: 'gp' } } }), null);
  assert.equal(priceLines([line('A', 1)], LEVERS).length, 1);
});
