const { test } = require('node:test');
const assert = require('node:assert/strict');

// Salary tax from payroll month 2026-12: annualize what was earned by the days paid (x 360 / days),
// take off insurance (annualized the same way) and the 20,000 personal exemption, floor to 10, tax,
// and take days / 360 of the result. Pure engine: no database.
// Expected values are literals or come from `expected()` below - a separate, direct statement of the
// law and the method that shares no code with the engine.

const P = require('../../services/hr/payrollEngine');

// Law 7/2024: each group's limit (inclusive) and its [upper limit, rate] steps.
const LAW = [
  [600000, [[40000, 0], [55000, 10], [70000, 15], [200000, 20], [400000, 22.5], [Infinity, 25]]],
  [700000, [[55000, 10], [70000, 15], [200000, 20], [400000, 22.5], [Infinity, 25]]],
  [800000, [[70000, 15], [200000, 20], [400000, 22.5], [Infinity, 25]]],
  [900000, [[200000, 20], [400000, 22.5], [Infinity, 25]]],
  [1200000, [[400000, 22.5], [Infinity, 25]]],
  [Infinity, [[1200000, 25], [Infinity, 27.5]]],
];
function expected(G, W, SI = 0, exemption = 20000) {
  const annual = (G * 360) / W - (SI * 360) / W - exemption;
  const rounded = Math.floor(Math.round(Math.max(0, annual) * 100) / 1000) * 10;
  const steps = LAW.find(([limit]) => rounded <= limit)[1];
  let from = 0;
  let annualTax = 0;
  for (const [to, rate] of steps) {
    if (rounded > from) annualTax += ((Math.min(rounded, to) - from) * rate) / 100;
    from = to;
  }
  return { rounded, annualTax, tax: (annualTax * W) / 360 };
}

const emp = (over = {}) => ({ id: 'e1', code: 'T-01', name: 'Test Person', hire: '2025-01-01', end: '', city: 'Cairo', basic: 37200, transport: 0, incentive: 0, other: 0, commission: 0, insCategory: 'none', ...over });

function pay(month, over = {}, { cfg = {}, days, visits = [], adjustments = [] } = {}) {
  const e = emp(over);
  const engine = P.createEngine({
    cfg: { martyrsFundPct: 0, ...cfg },
    month,
    today: '2028-12-31',
    employees: [e],
    attendance: days ? { [`e1_${month}`]: { days } } : {},
    visits: visits.map(v => ({ empId: 'e1', status: 'Done', ...v })),
    adjustments: adjustments.map(a => ({ empId: 'e1', month, type: 'add', taxable: true, ...a })),
  });
  return engine.calcPay(e, month);
}

const near = (actual, want, label, tol = 0.005) => assert.ok(typeof actual === 'number' && Math.abs(actual - want) < tol, `${label}: expected ${want}, got ${actual}`);
const mark = (s, ...list) => Object.fromEntries(list.map(d => [String(d).padStart(2, '0'), { s }]));
const day = d => String(d).padStart(2, '0');

/** A row taxed by the new method, checked against the direct formula for G, W and SI. */
function check(r, G, W, SI = 0, exemption = 20000, label = '') {
  const x = expected(G, W, SI, exemption);
  assert.equal(r.taxTrace.method, 'annualizedDays', label);
  assert.equal(r.taxTrace.workedDays, W, `${label} days`);
  assert.equal(r.taxTrace.roundedAnnualIncome, x.rounded, `${label} rounded`);
  near(r.taxTrace.annualTax, x.annualTax, `${label} annual tax`);
  near(r.tax, x.tax, `${label} tax`);
  assert.equal(r.tax, r.taxAnnualizedDays, label);
  assert.equal(r.tax, r.taxTrace.periodTax, label);
}

// Joined 20 Dec 2026: 11 days of 37,200 = 13,640, plus a 5,240 taxable addition = 18,880.
const CASE = [{ hire: '2026-12-20' }, { adjustments: [{ amount: 5240 }] }];

test('the owner\'s worked case: every step', () => {
  const r = pay('2026-12', ...CASE);
  const t = r.taxTrace;
  assert.deepEqual([t.method, t.workedDays, t.periodTaxableEarnings], ['annualizedDays', 11, 18880]);
  near(t.monthlyEquivalent, 51490.91, 'monthly equivalent');
  near(t.annualGross, 617890.91, 'annual gross');
  assert.equal(t.annualInsurance, 0);
  near(t.netOfPersonalExemption, 597890.91, 'annual taxable');
  assert.equal(t.personalExemptionApplied, 20000);
  assert.equal(t.roundedAnnualIncome, 597890);
  assert.equal(t.incomeGroup, 'A');
  near(t.annualTax, 124222.5, 'annual tax');
  near(t.monthlyTax, 10351.88, 'monthly tax');
  near(r.tax, 3795.69, 'period tax');
  near(r.net, 15084.31, 'net');
});

test('the worked case with the default Martyrs Fund: 9.44 lower net, same tax', () => {
  const r = pay('2026-12', CASE[0], { ...CASE[1], cfg: { martyrsFundPct: 0.05 } });
  near(r.tax, 3795.69, 'tax');
  near(r.martyrsAmt, 9.44, 'fund');
  near(r.net, 15074.87, 'net');
});

test('joined 1st, 10th, 20th, left mid-month, full month', () => {
  check(pay('2026-12', { hire: '2026-12-01' }), 37200, 30, 0, 20000, '1st');
  // 10 to 31 Dec = 22 calendar days; the 31st is not paid: 21 days of 1,240.
  check(pay('2026-12', { hire: '2026-12-10' }), 26040, 21, 0, 20000, '10th');
  check(pay('2026-12', { hire: '2026-12-20' }), 13640, 11, 0, 20000, '20th');
  check(pay('2026-12', { end: '2026-12-15' }), 18600, 15, 0, 20000, 'left 15th');
  const full = pay('2026-12');
  check(full, 37200, 30, 0, 20000, 'full');
  assert.equal(full.taxTrace.monthlyEquivalent, 37200, 'a full month is its own equivalent');
});

test('W = 1, 11, 15, 20, 30: floating point never drops the annual figure below its multiple of 10', () => {
  // April has 30 days: hired on day d = 31 - d days paid. 446,400 - 20,000 = 426,400 for every W.
  for (let W = 1; W <= 30; W++) {
    const r = pay('2027-04', { hire: `2027-04-${day(31 - W)}` });
    assert.equal(r.taxTrace.annualGross, 446400, `W=${W} gross`);
    assert.equal(r.taxTrace.roundedAnnualIncome, 426400, `W=${W} rounded`);
    if ([1, 11, 15, 20, 30].includes(W)) check(r, 1240 * W, W, 0, 20000, `W=${W}`);
  }
  // The 31st alone is one day.
  check(pay('2026-12', { hire: '2026-12-31' }), 1240, 1, 0, 20000, 'the 31st');
});

test('February and 31-day months', () => {
  check(pay('2027-02'), 37200, 30, 0, 20000, 'Feb full');
  check(pay('2027-02', { hire: '2027-02-15' }), 17360, 14, 0, 20000, 'Feb 15th');
  check(pay('2028-02', { hire: '2028-02-15' }), 18600, 15, 0, 20000, 'leap Feb');
  check(pay('2027-01'), 37200, 30, 0, 20000, 'Jan full');
  check(pay('2027-01', { hire: '2027-01-02' }), 35960, 29, 0, 20000, 'Jan 2nd');
});

test('absence and unpaid leave reduce the earnings, not the days', () => {
  check(pay('2026-12', { hire: '2026-12-20' }, { days: mark('A', 22) }), 12400, 11, 0, 20000, 'one absence');
  check(pay('2026-12', {}, { days: mark('U', 1, 2) }), 34720, 30, 0, 20000, 'unpaid leave');
  const all = pay('2026-12', { hire: '2026-12-20' }, { days: mark('A', 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30) });
  assert.deepEqual([all.tax, all.taxTrace.annualGross], [0, 0]);
});

test('taxable allowances are annualized by the days, non-taxable ones are not taxed', () => {
  const who = { basic: 29200, transport: 4000, incentive: 4000, hire: '2026-12-20' };
  const r = pay('2026-12', who, { adjustments: [{ amount: 3000 }, { amount: 1000, taxable: false }] });
  check(r, 16640, 11, 0, 20000, 'additions');
  near(r.net, 17640 - expected(16640, 11).tax, 'net includes the untaxed 1,000');
  // Site allowance 6,200 is inside the taxable pay and scaled too; the per diem 750 is not taxed.
  const trip = pay('2026-12', who, { visits: [{ date: '2026-12-22', city: 'Aswan', days: 3 }, { date: '2026-12-25', city: 'Cairo', days: 1 }] });
  check(trip, 19840, 11, 0, 20000, 'site');
});

test('insurance: the employee share and the owner\'s own are annualized; the employer share is not', () => {
  // 11% of the ceiling 16,700 = 1,837, due in full for the month of leaving; 19 days of pay (23,560).
  const r = pay('2026-12', { end: '2026-12-19', insCategory: 'employee' });
  near(r.insEmp, 1837, 'deducted', 0.001);
  near(r.taxTrace.annualInsurance, (1837 / 19) * 360, 'annualized', 0.001);
  check(r, 23560, 19, 1837, 20000, 'employee');
  near(r.net, 23560 - 1837 - r.tax, 'net deducts the actual contribution');
  assert.ok(r.insEr > 0, 'employer share exists but is not in the tax');
  // Owner: 25% of the insurable 37,200 = 9,300 a month.
  const o = pay('2026-12', { hire: '2026-12-20', insCategory: 'owner' });
  near(o.taxTrace.annualInsurance, 111600, 'owner annual');
  check(o, 13640, 11, 3410, 20000, 'owner');
  const notDeductible = pay('2026-12', { insCategory: 'owner' }, { cfg: { ownerInsTaxDeductible: false } });
  assert.equal(notDeductible.taxTrace.annualInsurance, 0);
});

/** A full month with no insurance whose taxable income is exactly `annual` after the exemption. */
const at = (annual, month = '2027-04') => pay(month, { basic: (annual + 20000) / 12 });

test('every income group, above 600,000 and 1,200,000, and the exact limits (inclusive)', () => {
  const rows = [
    // [annual taxable, group, annual tax]
    [600000, 'A', 124750], [600010, 'B', 128752.5], [700000, 'B', 153750], [700010, 'C', 156502.5],
    [800000, 'C', 181500], [800010, 'D', 185002.5], [900000, 'D', 210000], [900010, 'E', 215002.5],
    [1200000, 'E', 290000], [1200010, 'F', 300002.75], [2000000, 'F', 520000],
  ];
  for (const [annual, group, tax] of rows) {
    const r = at(annual);
    assert.deepEqual([r.taxTrace.roundedAnnualIncome, r.taxTrace.incomeGroup], [annual, group], String(annual));
    near(r.taxTrace.annualTax, tax, `tax at ${annual}`);
    near(r.tax, tax / 12, `month at ${annual}`);
  }
  // Under 40,000 nothing is due.
  assert.equal(at(40000).tax, 0);
});

test('rounding: floored to 10, no rounding to currency before that', () => {
  assert.equal(at(426409.99).taxTrace.roundedAnnualIncome, 426400);
  assert.equal(at(426410).taxTrace.roundedAnnualIncome, 426410);
  assert.equal(at(600009.99).taxTrace.incomeGroup, 'A', 'floors back onto the limit');
});

test('eligibility: disability +50%, none, and the configured uplift', () => {
  const who = exemption => ({ hire: '2026-12-20', taxExemption: exemption });
  check(pay('2026-12', who('standard')), 13640, 11, 0, 20000, 'standard');
  check(pay('2026-12', who(undefined)), 13640, 11, 0, 20000, 'absent');
  const d = pay('2026-12', who('disability'));
  assert.equal(d.taxTrace.personalExemptionApplied, 30000);
  check(d, 13640, 11, 0, 30000, 'disability');
  const n = pay('2026-12', who('none'));
  assert.equal(n.taxTrace.personalExemptionApplied, 0);
  check(n, 13640, 11, 0, 0, 'none');
  const incomeTax = { ...P.DEFAULTS.incomeTax, personalExemptionAnnual: 20000, disabilityUpliftPct: 100 };
  check(pay('2026-12', who('disability'), { cfg: { incomeTax } }), 13640, 11, 0, 40000, 'uplift 100%');
});

test('nobody employed in the month: zero, never NaN', () => {
  const r = pay('2026-12', { hire: '2027-03-01' });
  assert.deepEqual([r.payDays, r.tax, r.net, r.taxTrace.annualGross], [0, 0, 0, 0]);
});

test('the dated rules fill the exemption and limit rule without touching the brackets or DEFAULTS', () => {
  const c = P.config({}, '2026-12');
  assert.deepEqual([c.taxMethod, c.incomeTax.personalExemptionAnnual, c.incomeTax.limitInclusive], ['annualizedDays', 20000, true]);
  assert.equal(c.incomeTax.groups, P.DEFAULTS.incomeTax.groups);
  assert.deepEqual([P.DEFAULTS.incomeTax.personalExemptionAnnual, P.DEFAULTS.incomeTax.limitInclusive, P.DEFAULTS.taxMethod], [0, undefined, 'prorated']);
  const own = { roundToNearest: 10, groups: [{ id: 'Z', maxAnnual: null, brackets: [[null, 10]] }] };
  assert.deepEqual(P.config({ incomeTax: own }, '2027-05').incomeTax, { ...own, personalExemptionAnnual: 20000, limitInclusive: true });
  assert.equal(P.config({ incomeTax: { ...own, personalExemptionAnnual: 0 } }, '2027-05').incomeTax.personalExemptionAnnual, 0, 'a value passed in wins');
  const nov = P.config({}, '2026-11');
  assert.equal(nov.incomeTax, P.DEFAULTS.incomeTax);
  assert.equal(nov.taxMethod, 'prorated');
});

test('November 2026: the old method, limits and figures', () => {
  const r = pay('2026-11', { hire: '2026-11-15', insCategory: 'employee', basic: 29200, transport: 4000, incentive: 4000 });
  assert.equal(r.taxTrace.method, 'prorated');
  assert.deepEqual(['workedDays', 'annualGross'].filter(k => k in r.taxTrace), []);
  near(r.tax, 2972.6667, 'tax');
  // Exactly 600,000 belongs to the upper group before December.
  const limit = pay('2026-11', { basic: 50000 });
  assert.equal(limit.taxTrace.incomeGroup, 'B');
  assert.equal(P.selectIncomeGroup(600000, P.DEFAULTS.incomeTax.groups).id, 'B');
  assert.equal(P.selectIncomeGroup(600000, P.DEFAULTS.incomeTax.groups, true).id, 'A');
});
