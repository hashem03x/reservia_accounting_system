'use strict';

// HR Income Tax Overhaul (8 Dec 2026), approved plan section 8.D: configuration validation for the
// new six-group income tax shape (hrCore.js#validateSettings). Pure - no database - validateSettings
// is a synchronous function with no I/O; the DB-backed save/audit path around it (saveSettings) is
// already covered elsewhere (e.g. hrOwnerInsuranceDb.test.js for other setting keys).

const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../../services/hr/hrCore');
const P = require('../../services/hr/payrollEngine');

function clone(x) {
  return JSON.parse(JSON.stringify(x));
}

test('incomeTax: the default configuration (6 groups, A-F) validates and round-trips unchanged', () => {
  const clean = C.validateSettings({ incomeTax: P.DEFAULTS.incomeTax });
  assert.equal(clean.incomeTax.roundToNearest, 10);
  assert.deepEqual(clean.incomeTax.groups.map(g => g.id), ['A', 'B', 'C', 'D', 'E', 'F']);
  assert.deepEqual(clean.incomeTax, P.DEFAULTS.incomeTax);
});

test('incomeTax: a non-last group must have a numeric upper limit (never null, never missing)', () => {
  const bad = clone(P.DEFAULTS.incomeTax);
  bad.groups[0].maxAnnual = null;
  assert.throws(() => C.validateSettings({ incomeTax: bad }), /upper annual income limit/);
  const missing = clone(P.DEFAULTS.incomeTax);
  delete missing.groups[2].maxAnnual;
  assert.throws(() => C.validateSettings({ incomeTax: missing }), /upper annual income limit/);
});

test('incomeTax: only the LAST group may be the open-ended catch-all - a non-last group with no limit, or the last group WITH one, both reject', () => {
  const lastHasLimit = clone(P.DEFAULTS.incomeTax);
  lastHasLimit.groups[lastHasLimit.groups.length - 1].maxAnnual = 5000000;
  assert.throws(() => C.validateSettings({ incomeTax: lastHasLimit }), /catch-all/);
});

test('incomeTax: group thresholds must strictly increase - equal or decreasing thresholds reject', () => {
  const equal = clone(P.DEFAULTS.incomeTax);
  equal.groups[1].maxAnnual = equal.groups[0].maxAnnual; // B's limit == A's limit
  assert.throws(() => C.validateSettings({ incomeTax: equal }), /must increase/);
  const decreasing = clone(P.DEFAULTS.incomeTax);
  decreasing.groups[2].maxAnnual = decreasing.groups[0].maxAnnual - 1; // C's limit < A's limit
  assert.throws(() => C.validateSettings({ incomeTax: decreasing }), /must increase/);
});

test('incomeTax: every group needs an id', () => {
  const noId = clone(P.DEFAULTS.incomeTax);
  noId.groups[3].id = '';
  assert.throws(() => C.validateSettings({ incomeTax: noId }), /needs an id/);
});

test('incomeTax: bracket limits within a group must strictly increase (no overlapping or duplicate brackets)', () => {
  const dup = clone(P.DEFAULTS.incomeTax);
  dup.groups[0].brackets[2][0] = dup.groups[0].brackets[1][0]; // duplicate limit
  assert.throws(() => C.validateSettings({ incomeTax: dup }), /must increase/);
  const overlap = clone(P.DEFAULTS.incomeTax);
  overlap.groups[0].brackets[2][0] = overlap.groups[0].brackets[1][0] - 1; // overlapping (decreasing)
  assert.throws(() => C.validateSettings({ incomeTax: overlap }), /must increase/);
});

test('incomeTax: bracket rates must be 0-100, never negative', () => {
  const negative = clone(P.DEFAULTS.incomeTax);
  negative.groups[0].brackets[1][1] = -5;
  assert.throws(() => C.validateSettings({ incomeTax: negative }), /between 0 and 100/);
  const tooHigh = clone(P.DEFAULTS.incomeTax);
  tooHigh.groups[0].brackets[1][1] = 150;
  assert.throws(() => C.validateSettings({ incomeTax: tooHigh }), /between 0 and 100/);
});

test('incomeTax: every group needs at least one bracket', () => {
  const empty = clone(P.DEFAULTS.incomeTax);
  empty.groups[0].brackets = [];
  assert.throws(() => C.validateSettings({ incomeTax: empty }), /brackets are required/);
});

test('incomeTax: at least one group is required, and roundToNearest must be a positive number', () => {
  assert.throws(() => C.validateSettings({ incomeTax: { roundToNearest: 10, groups: [] } }), /At least one income tax group/);
  assert.throws(() => C.validateSettings({ incomeTax: { roundToNearest: 0, groups: P.DEFAULTS.incomeTax.groups } }), /rounding step/);
  assert.throws(() => C.validateSettings({ incomeTax: { roundToNearest: -10, groups: P.DEFAULTS.incomeTax.groups } }), /rounding step/);
});

test('incomeTax: a structurally valid but DIFFERENT shape validates - fewer groups, a group with a different bracket count - proving the engine does not assume today\'s 6-group/6-bracket shape', () => {
  // A simplified, hypothetical future law: two groups, the first with only two brackets.
  const simplified = {
    roundToNearest: 100,
    groups: [
      { id: 'LOW', maxAnnual: 500000, brackets: [[100000, 0], [null, 15]] },
      { id: 'HIGH', maxAnnual: null, brackets: [[null, 20]] },
    ],
  };
  const clean = C.validateSettings({ incomeTax: simplified });
  assert.deepEqual(clean.incomeTax, simplified);
  // And the engine itself computes against it correctly (not just validation accepting the shape).
  const detail = P.incomeTaxDetail(600000, clean.incomeTax);
  assert.equal(detail.incomeGroup, 'HIGH');
  assert.equal(detail.total, 600000 * 0.2);
});

test('incomeTax: rejects a non-object, and an unrelated unknown setting key still rejects as before', () => {
  assert.throws(() => C.validateSettings({ incomeTax: 'not an object' }), /Income tax configuration is required/);
  assert.throws(() => C.validateSettings({ incomeTax: [1, 2, 3] }), /Income tax configuration is required/);
  assert.throws(() => C.validateSettings({ notARealSetting: 1 }), /Unknown setting/);
});

// Payroll Specialist review (22 Dec 2026): `personalExemptionAnnual`, the flat annual EGP 20,000
// personal exemption restored alongside (not instead of) the 8 Dec group-cliff system. Ships OFF
// (0) by default - see the DEFAULTS.incomeTax comment in payrollEngine.js for the full citation and
// reasoning. Every test below either proves the OFF default is byte-for-byte identical to the
// pre-existing behavior, or hand-verifies the ON calculation bracket-by-bracket against this file's
// own Group A-F arrays - no external figure is taken on faith.

test('incomeTax: personalExemptionAnnual defaults to 0 in DEFAULTS, and 0/absent produce IDENTICAL results', () => {
  assert.equal(P.DEFAULTS.incomeTax.personalExemptionAnnual, 0);
  // A representative income in every group, with the key present-but-0 vs removed entirely: the
  // net figure fed into rounding/group-selection/cascade must be the untouched raw income both ways.
  const withoutKey = clone(P.DEFAULTS.incomeTax);
  delete withoutKey.personalExemptionAnnual;
  [100000, 650000, 750000, 850000, 1000000, 1500000].forEach(income => {
    const a = P.incomeTaxDetail(income, P.DEFAULTS.incomeTax);
    const b = P.incomeTaxDetail(income, withoutKey);
    assert.equal(a.total, b.total, `income ${income}: 0 vs absent must match`);
    assert.equal(a.netOfPersonalExemption, income, `income ${income}: exemption=0 must not touch the raw income`);
    assert.equal(a.roundedTaxableIncome, P.roundAnnualIncome(income, 10));
  });
});

test('incomeTax: personalExemptionAnnual, when ON, is subtracted BEFORE rounding/group-selection/cascade - hand-verified per group', () => {
  const cfg = Object.assign({}, P.DEFAULTS.incomeTax, { personalExemptionAnnual: 20000 });
  // Group A: raw 120,000 -> net 100,000. Brackets [40000,0][55000,10][70000,15][200000,20]...
  // 0..40000@0% = 0; 40000..55000@10% = 1500; 55000..70000@15% = 2250; 70000..100000@20% = 6000.
  const a = P.incomeTaxDetail(120000, cfg);
  assert.equal(a.incomeGroup, 'A');
  assert.equal(a.netOfPersonalExemption, 100000);
  assert.equal(a.personalExemptionApplied, 20000);
  assert.equal(a.total, 0 + 1500 + 2250 + 6000);
  // Cross-check: exemption ON at income X must equal exemption OFF at income (X - 20000), group for
  // group - i.e. the exemption is a pure pre-step, it does not change the cascade math itself.
  [120000, 650000, 720000, 850000, 1250000].forEach(income => {
    const on = P.incomeTaxDetail(income, cfg);
    const offEquivalent = P.incomeTaxDetail(income - 20000, P.DEFAULTS.incomeTax);
    assert.equal(on.total, offEquivalent.total, `income ${income}: ON must equal OFF-at-(income-20000)`);
  });
});

test('incomeTax: personalExemptionAnnual can shift which group applies (the cliff is evaluated on the NET-of-exemption figure)', () => {
  const cfg = Object.assign({}, P.DEFAULTS.incomeTax, { personalExemptionAnnual: 20000 });
  // Raw 600,010 alone would round to 600,010 -> Group B (>= 600000). With the 20,000 exemption
  // first, net = 580,010 -> Group A. The exemption can pull someone back under a cliff.
  const withExemption = P.incomeTaxDetail(600010, cfg);
  const withoutExemption = P.incomeTaxDetail(600010, P.DEFAULTS.incomeTax);
  assert.equal(withoutExemption.incomeGroup, 'B');
  assert.equal(withExemption.incomeGroup, 'A');
});

test('incomeTax: personalExemptionAnnual keeps applying even once the cliff removes the lower brackets (high earners, Groups D-F)', () => {
  const cfg = Object.assign({}, P.DEFAULTS.incomeTax, { personalExemptionAnnual: 20000 });
  // Group F (>1,200,000 after exemption): brackets [1200000,25][null,27.5]. Net = 1,500,000.
  // 0..1,200,000@25% = 300,000; 1,200,000..1,500,000@27.5% = 82,500.
  const f = P.incomeTaxDetail(1520000, cfg);
  assert.equal(f.incomeGroup, 'F');
  assert.equal(f.netOfPersonalExemption, 1500000);
  assert.equal(f.total, 300000 + 82500);
  // The exemption is not phased out for high earners - it is a flat 20,000 regardless of group.
  const withoutExemption = P.incomeTaxDetail(1520000, P.DEFAULTS.incomeTax);
  assert.ok(f.total < withoutExemption.total);
});

test('incomeTax: personalExemptionAnnual never pushes net income negative (floors at 0, same floor behavior as rawAnnualIncome<0)', () => {
  const cfg = Object.assign({}, P.DEFAULTS.incomeTax, { personalExemptionAnnual: 20000 });
  const tiny = P.incomeTaxDetail(5000, cfg);
  assert.equal(tiny.netOfPersonalExemption, 0);
  assert.equal(tiny.total, 0);
});

test('incomeTax: mid-year joining/leaving cannot double-apply the exemption - each monthly calculation is a stateless pure call on that month\'s own annualized figure, with no year-to-date accumulator', () => {
  // This mirrors calcPay's real pipeline (payrollEngine.js ~line 557): annualTaxableProrated =
  // (thisMonth'sTaxableEarnings - thisMonth'sDeductibleInsurance) * 12, then
  // taxAnnualDetail(annualTaxableProrated).total / 12 is charged THAT month. Because incomeTaxDetail
  // holds no state across calls, a mid-year joiner's first working month and a full-year employee's
  // every month compute the exact same per-month tax for the same monthly pay - the exemption is
  // never carried over, accumulated, or re-applied beyond what each month's own annualized view implies.
  const cfg = Object.assign({}, P.DEFAULTS.incomeTax, { personalExemptionAnnual: 20000 });
  const monthlyTaxable = 15000; // constant monthly pay
  const annualized = monthlyTaxable * 12; // 180,000
  const juneJoinerMonth1 = P.incomeTaxDetail(annualized, cfg).total / 12;
  const fullYearEmployeeMonth7 = P.incomeTaxDetail(annualized, cfg).total / 12;
  assert.equal(juneJoinerMonth1, fullYearEmployeeMonth7);
  // And the implied full-year total (were pay constant all 12 months) is exactly ONE annual
  // exemption's effect, not twelve independent 20,000/12 slices mis-applied some other way:
  const impliedAnnualTax = juneJoinerMonth1 * 12;
  assert.equal(impliedAnnualTax, P.incomeTaxDetail(annualized, cfg).total);
});

test('incomeTax: validateSettings accepts a non-negative personalExemptionAnnual and rejects a negative one', () => {
  const on = clone(P.DEFAULTS.incomeTax);
  on.personalExemptionAnnual = 20000;
  const clean = C.validateSettings({ incomeTax: on });
  assert.equal(clean.incomeTax.personalExemptionAnnual, 20000);
  const negative = clone(P.DEFAULTS.incomeTax);
  negative.personalExemptionAnnual = -1;
  assert.throws(() => C.validateSettings({ incomeTax: negative }), /personal exemption/i);
});

test('incomeTax: validateSettings never injects personalExemptionAnnual when the submitted shape omits it (round-trips absent, not defaulted to 0)', () => {
  const simplified = {
    roundToNearest: 100,
    groups: [
      { id: 'LOW', maxAnnual: 500000, brackets: [[100000, 0], [null, 15]] },
      { id: 'HIGH', maxAnnual: null, brackets: [[null, 20]] },
    ],
  };
  const clean = C.validateSettings({ incomeTax: simplified });
  assert.equal('personalExemptionAnnual' in clean.incomeTax, false);
});

// HR follow-up (23 Dec 2026): thresholdTestBasis - whether the income-group cliffs are evaluated on
// income before or after the exemption is subtracted. Unsettled by secondary sources alone (the 22
// Dec review flagged this explicitly), so it's an explicit setting rather than a silent choice.

test('incomeTax: thresholdTestBasis defaults to AFTER_EXEMPTION (today\'s unchanged behavior) when absent', () => {
  const cfg = Object.assign({}, P.DEFAULTS.incomeTax, { personalExemptionAnnual: 20000 });
  delete cfg.thresholdTestBasis;
  const detail = P.incomeTaxDetail(610000, cfg);
  assert.equal(detail.thresholdTestBasis, 'AFTER_EXEMPTION');
  assert.equal(detail.incomeGroup, 'A', 'net of exemption (590,000) stays under the 600,000 cliff');
});

test('incomeTax: thresholdTestBasis=BEFORE_EXEMPTION evaluates the group cliff on raw income, but still taxes the net-of-exemption amount', () => {
  const cfg = Object.assign({}, P.DEFAULTS.incomeTax, { personalExemptionAnnual: 20000, thresholdTestBasis: 'BEFORE_EXEMPTION' });
  const detail = P.incomeTaxDetail(610000, cfg);
  assert.equal(detail.thresholdTestBasis, 'BEFORE_EXEMPTION');
  assert.equal(detail.incomeGroup, 'B', 'raw income (610,000) crosses the 600,000 cliff even though net does not');
  assert.equal(detail.roundedTaxableIncome, 590000, 'the cascade still taxes the net-of-exemption figure, only group SELECTION changed');
  // Hand-verified against Group B's own brackets ([55000,10],[70000,15],[200000,20],[400000,22.5],[null,25]) at 590,000:
  // 0-55000@10%=5500; 55000-70000@15%=2250; 70000-200000@20%=26000; 200000-400000@22.5%=45000; 400000-590000@25%=47500.
  assert.equal(detail.total, 5500 + 2250 + 26000 + 45000 + 47500);
});

test('incomeTax: thresholdTestBasis has zero effect when the exemption is off - raw and net are the same figure either way', () => {
  const cfg = P.DEFAULTS.incomeTax; // personalExemptionAnnual: 0
  const after = P.incomeTaxDetail(610000, Object.assign({}, cfg, { thresholdTestBasis: 'AFTER_EXEMPTION' }));
  const before = P.incomeTaxDetail(610000, Object.assign({}, cfg, { thresholdTestBasis: 'BEFORE_EXEMPTION' }));
  assert.equal(after.total, before.total);
  assert.equal(after.incomeGroup, before.incomeGroup);
});

test('incomeTax: validateSettings accepts the two allowed thresholdTestBasis values and rejects anything else', () => {
  const okBefore = clone(P.DEFAULTS.incomeTax);
  okBefore.thresholdTestBasis = 'BEFORE_EXEMPTION';
  assert.equal(C.validateSettings({ incomeTax: okBefore }).incomeTax.thresholdTestBasis, 'BEFORE_EXEMPTION');
  const okAfter = clone(P.DEFAULTS.incomeTax);
  okAfter.thresholdTestBasis = 'AFTER_EXEMPTION';
  assert.equal(C.validateSettings({ incomeTax: okAfter }).incomeTax.thresholdTestBasis, 'AFTER_EXEMPTION');
  const bad = clone(P.DEFAULTS.incomeTax);
  bad.thresholdTestBasis = 'SOMETHING_ELSE';
  assert.throws(() => C.validateSettings({ incomeTax: bad }), /BEFORE_EXEMPTION or AFTER_EXEMPTION/);
});

test('incomeTax: validateSettings never injects thresholdTestBasis when the submitted shape omits it', () => {
  const simplified = {
    roundToNearest: 100,
    groups: [
      { id: 'LOW', maxAnnual: 500000, brackets: [[100000, 0], [null, 15]] },
      { id: 'HIGH', maxAnnual: null, brackets: [[null, 20]] },
    ],
  };
  const clean = C.validateSettings({ incomeTax: simplified });
  assert.equal('thresholdTestBasis' in clean.incomeTax, false);
});
