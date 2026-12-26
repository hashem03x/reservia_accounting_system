const { test } = require('node:test');
const assert = require('node:assert/strict');

// Two payroll rules that start with payroll month 2026-12, checked against hand-worked figures:
//   1. a part month is paid on a 30-day month and the 31st is never an extra paid day;
//   2. the site allowance (the extra daily wage) is taxed; the per diem and receipted costs are not.
// Earlier months must keep their old figures. Pure engine: no database.
//
// Figures used throughout. "Fixed 37,200" = basic 29,200 + transport 4,000 + incentive 4,000, so one
// day = 37,200 / 30 = 1,240. Its insurable wage is held at the ceiling 16,700; the employee share is
// 11% = 1,837 for a full month. Martyrs fund = 0.05% of gross wages.
// Tax (group A, annual income under 600,000; income floored to 10): 0 to 40,000 at 0%, to 55,000 at
// 10% (1,500), to 70,000 at 15% (2,250), to 200,000 at 20% (26,000), to 400,000 at 22.5% (45,000),
// above at 25%.

const P = require('../../services/hr/payrollEngine');

const TODAY = '2027-12-31';

const emp = (over = {}) => ({ id: 'e1', code: 'T-01', name: 'Test Person', hire: '2025-01-01', end: '', city: 'Cairo', basic: 29200, transport: 4000, incentive: 4000, other: 0, commission: 0, ...over });

/** One employee's row for one month. `days` = attendance records by day of month. */
function pay(month, over = {}, { cfg = {}, days, visits = [], adjustments = [], expenses = [], today = TODAY } = {}) {
  const e = emp(over);
  const engine = P.createEngine({
    cfg,
    month,
    today,
    employees: [e],
    attendance: days ? { [`e1_${month}`]: { days } } : {},
    visits: visits.map(v => ({ empId: 'e1', status: 'Done', ...v })),
    adjustments: adjustments.map(a => ({ empId: 'e1', month, ...a })),
    expenses: expenses.map(x => ({ empId: 'e1', status: 'Approved', payMonth: month, ...x })),
  });
  return engine.calcPay(e, month);
}

const near = (actual, expected, label) => assert.ok(typeof actual === 'number' && Math.abs(actual - expected) < 0.005, `${label}: expected ${expected}, got ${actual}`);
const figures = (row, expected, label = '') => Object.entries(expected).forEach(([k, v]) => (typeof v === 'number' ? near(row[k], v, `${label} ${k}`) : assert.equal(row[k], v, `${label} ${k}`)));

const mark = (s, ...dayNumbers) => Object.fromEntries(dayNumbers.map(d => [String(d).padStart(2, '0'), { s }]));
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

// Full month: (37,200 - 1,837) x 12 = 424,356 -> 424,350; tax 74,750 + 24,350 x 25% = 80,837.50; / 12.
const FULL_TAX = 80837.5 / 12; // 6,736.458...
// Full month net: 37,200 - 1,837 - 18.60 - 6,736.4583 = 28,607.9417.
const FULL_NET = 28607.9417;

// Joined 20 Dec: 11/30 = 13,640; insurance 1,837 x 11/30 = 673.5667;
// (13,640 - 673.5667) x 12 = 155,597.2 -> 155,590; tax 3,750 + 85,590 x 20% = 20,868; / 12 = 1,739;
// net 13,640 - 673.5667 - 6.82 - 1,739 = 11,220.6133.
const JOIN20 = { fixed: 13640, insEmp: 673.5667, tax: 1739, martyrsAmt: 6.82, net: 11220.6133 };

test('the dated rules: from 2026-12 only, a stored value wins, no month means the old rules', () => {
  const dated = P.DATED_DEFAULTS;
  assert.ok(Object.isFrozen(dated), 'exported and frozen');
  assert.deepEqual(dated.map(d => [d.from, { ...d.values }]), [['2026-12', { skipDay31: true, siteTaxable: true, perDiemTaxable: false }]]);
  const pick = c => [c.skipDay31, c.siteTaxable, c.perDiemTaxable];
  assert.deepEqual(pick(P.config({}, '2026-12')), [true, true, false]);
  assert.deepEqual(pick(P.config(undefined, '2027-03')), [true, true, false]);
  assert.deepEqual(pick(P.config({}, '2026-11')), [false, false, true]);
  assert.deepEqual(pick(P.config({})), [false, false, true]);
  assert.deepEqual(pick(P.config({ skipDay31: false, siteTaxable: false, perDiemTaxable: true }, '2027-03')), [false, false, true]);
  assert.deepEqual([P.DEFAULTS.skipDay31, P.DEFAULTS.siteTaxable, P.DEFAULTS.perDiemTaxable], [false, false, true], 'DEFAULTS themselves are untouched');
});

test('full month: 100% of fixed pay in 28, 30 and 31-day months', () => {
  for (const month of ['2027-02', '2027-04', '2026-12', '2027-01']) {
    figures(pay(month), { fixed: 37200, basic: 29200, transport: 4000, incentive: 4000, payDays: 30, partMonth: false, insEmp: 1837, tax: FULL_TAX, net: FULL_NET }, month);
  }
});

test('joined on the 20th: 11/30 in a 31-day month, and the same in a 30-day month', () => {
  const r = pay('2026-12', { hire: '2026-12-20' });
  // 29,200 x 11/30 = 10,706.67; 4,000 x 11/30 = 1,466.67.
  figures(r, { ...JOIN20, basic: 10706.6667, transport: 1466.6667, incentive: 1466.6667, payDays: 11, partMonth: true }, 'Dec');
  assert.equal(r.t.emp, 12, 't.emp stays calendar days employed');
  figures(pay('2027-01', { hire: '2027-01-20' }), { fixed: 13640, payDays: 11 }, 'Jan');
  figures(pay('2027-04', { hire: '2027-04-20' }), { fixed: 13640, payDays: 11 }, 'April, 20 to 30');
});

test('February is not changed: joined 15 Feb 2027 is 14/30', () => {
  // 37,200 x 14/30 = 17,360.
  figures(pay('2027-02', { hire: '2027-02-15' }), { fixed: 17360, payDays: 14, partMonth: true });
});

test('other joiner and leaver dates', () => {
  // [hire, end, pay days, fixed pay = pay days x 1,240]
  const cases = [
    ['2026-12-20', '2026-12-30', 11, 13640],
    ['2026-12-02', '', 29, 35960],
    ['2026-12-31', '', 1, 1240],
    ['2025-01-01', '2026-12-30', 30, 37200],
    ['2025-01-01', '2026-12-19', 19, 23560],
    ['2026-12-10', '2026-12-20', 11, 13640],
    ['2026-12-02', '2026-12-31', 29, 35960],
    ['2026-12-01', '2026-12-31', 30, 37200],
  ];
  for (const [hire, end, payDays, fixed] of cases) figures(pay('2026-12', { hire, end }), { payDays, fixed }, `${hire} to ${end || 'open'}`);
});

test('a leaver on the 19th and a joiner on the 20th add up to one full salary', () => {
  const out = pay('2026-12', { end: '2026-12-19' });
  const inn = pay('2026-12', { hire: '2026-12-20' });
  near(out.fixed + inn.fixed, 37200, 'fixed');
  near(out.basic + inn.basic, 29200, 'basic');
  // 1,837 x 19/30 = 1,163.4333; with 673.5667 makes 1,837.
  near(out.insEmp, 1163.4333, 'leaver insurance');
  near(out.insEmp + inn.insEmp, 1837, 'insurance');
});

test('part month: present every day, and nothing recorded at all, both pay the 11 days', () => {
  const days = Object.fromEntries([20, 21, 22, 23, 24, 27, 28, 29, 30, 31].map(d => [String(d), { s: 'P', in: '09:00', out: '18:00' }]));
  figures(pay('2026-12', { hire: '2026-12-20' }, { days }), { ...JOIN20, absDed: 0, lateDed: 0, otPay: 0 }, 'all present');
  const blank = pay('2026-12', { hire: '2026-12-20' });
  figures(blank, { ...JOIN20, absDed: 0 }, 'unrecorded');
  assert.ok(blank.t.unrec >= 9, `the blank days are still reported (${blank.t.unrec})`);
});

test('part month: one absence, and unpaid leave', () => {
  // One day 1,240: taxable 12,400; (12,400 - 673.5667) x 12 = 140,717.2 -> 140,710;
  // tax 3,750 + 70,710 x 20% = 17,892; / 12 = 1,491. Net 13,640 - 1,240 - 673.5667 - 6.82 - 1,491.
  const one = pay('2026-12', { hire: '2026-12-20' }, { days: mark('A', 22) });
  figures(one, { fixed: 13640, absDed: 1240, tax: 1491, net: 10228.6133 }, 'one absence');
  figures(pay('2026-12', { hire: '2026-12-20' }, { days: mark('U', 28, 29) }), { fixed: 13640, absDed: 2480 }, 'unpaid leave');
});

test('the 31st is not paid, so an absence on it is not deducted - unless it is the only employed day', () => {
  figures(pay('2026-12', { hire: '2026-12-20' }, { days: mark('A', 31) }), { ...JOIN20, absDed: 0 }, 'joiner absent on the 31st');
  figures(pay('2026-12', { hire: '2026-12-31' }, { days: mark('A', 31) }), { payDays: 1, fixed: 1240, absDed: 1240 }, 'only the 31st');
  // A full month is not a part month: its 31st stays deductible as before.
  figures(pay('2026-12', {}, { days: mark('A', 31) }), { fixed: 37200, absDed: 1240 }, 'full month');
});

test('absences recorded outside the employment dates are ignored', () => {
  figures(pay('2026-12', { hire: '2026-12-20' }, { days: mark('A', ...range(1, 19)) }), { ...JOIN20, absDed: 0 }, 'before joining');
  figures(pay('2026-12', { end: '2026-12-19' }, { days: mark('A', ...range(20, 31)) }), { fixed: 23560, absDed: 0 }, 'after leaving');
});

test('part month: late minutes are deducted in full', () => {
  // 4 arrivals at 10:00 = 4 x 60 min, past the 15 min grace: 4 h x (37,200 / 30 / 8 = 155) = 620.
  const days = Object.fromEntries([20, 21, 22, 23].map(d => [String(d), { s: 'P', in: '10:00', out: '18:00' }]));
  const r = pay('2026-12', { hire: '2026-12-20' }, { days });
  figures(r, { fixed: 13640, lateDed: 620 });
  near(r.taxTrace.components.late, -620, 'late component');
});

test('every day absent never takes fixed pay below zero', () => {
  figures(pay('2026-12', { hire: '2026-12-20' }, { days: mark('A', ...range(20, 31)) }), { fixed: 13640, absDed: 13640, tax: 0 }, 'joiner');
  figures(pay('2026-12', {}, { days: mark('A', ...range(1, 31)) }), { fixed: 37200, absDed: 37200, tax: 0 }, 'full month, 31 marks');
  figures(pay('2026-12', { end: '2026-12-30' }, { days: mark('A', ...range(1, 31)) }), { fixed: 37200, absDed: 37200 }, 'left on the 30th');
  figures(pay('2026-12', { hire: '2026-12-02' }, { days: mark('A', ...range(1, 31)) }), { fixed: 35960, absDed: 35960 }, 'joined on the 2nd');
});

// Transport 1,500 + incentive 2,000 + other 500 on basic 10,000 = 14,000; insurance 11% = 1,540.
const ALLOW = { basic: 10000, transport: 1500, incentive: 2000, other: 500 };

test('several allowances are all taxed', () => {
  // (14,000 - 1,540) x 12 = 149,520; tax 3,750 + 79,520 x 20% = 19,654; / 12 = 1,637.8333.
  const r = pay('2026-12', ALLOW);
  figures(r, { fixed: 14000, insEmp: 1540, tax: 1637.8333 });
  near(r.taxTrace.periodTaxableEarnings, 14000, 'taxable earnings');
  near(r.taxTrace.components.fixed, 14000, 'fixed component');
});

test('taxable and non-taxable additions', () => {
  // Taxable 14,000 + 3,000 = 17,000; (17,000 - 1,540) x 12 = 185,520; tax 3,750 + 115,520 x 20% = 26,854;
  // / 12 = 2,237.8333. Martyrs on 18,000 = 9. Net 18,000 - 500 - 1,540 - 9 - 2,237.8333 = 13,713.1667.
  const r = pay('2026-12', ALLOW, { adjustments: [{ type: 'add', amount: 3000, taxable: true }, { type: 'add', amount: 1000, taxable: false }, { type: 'ded', amount: 500, taxable: true }] });
  figures(r, { addTx: 3000, addNo: 1000, ded: 500, tax: 2237.8333, net: 13713.1667 });
  near(r.taxTrace.periodTaxableEarnings, 17000, 'taxable earnings');
  near(r.taxTrace.components.additions, 3000, 'additions component');
});

// Aswan 22 Dec for 3 days: extra 1.0 x 1,240 x 3 = 3,720, per diem 3 x 250 = 750. Cairo on Friday
// 25 Dec: the higher of the site extra 0.5 and the Friday rate 2.0 = 2,480. Allowance 6,200.
const TRIP = [{ date: '2026-12-22', city: 'Aswan', days: 3 }, { date: '2026-12-25', city: 'Cairo', days: 1 }];

test('site pay: the allowance is taxed, the per diem and receipted costs are not', () => {
  // Taxable 37,200 + 6,200 = 43,400; (43,400 - 1,837) x 12 = 498,756 -> 498,750;
  // tax 74,750 + 98,750 x 25% = 99,437.50; / 12 = 8,286.4583.
  // Martyrs on 37,200 + 6,950 = 22.075. Net 44,150 - 1,837 - 22.075 - 8,286.4583 = 34,004.4667.
  const r = pay('2026-12', {}, { visits: TRIP });
  figures(r, { siteAllow: 6200, sitePd: 750, site: 6950, siteTaxed: 6200, tax: 8286.4583, net: 34004.4667 });
  near(r.taxTrace.periodTaxableEarnings, 43400, 'taxable earnings');
  near(r.taxTrace.components.site, 6200, 'site component');
  near(r.taxTrace.components.reimbursements, 0, 'reimbursements component');
  // Receipted costs: 300 + 1,200 + 200 on the visit and a 500 claim = 2,200, all outside tax.
  const receipts = pay('2026-12', {}, { visits: [{ ...TRIP[0], transport: 300, accom: 1200, meals: 200 }, TRIP[1]], expenses: [{ amount: 500, date: '2026-12-23' }] });
  figures(receipts, { reimb: 2200, siteTaxed: 6200, tax: 8286.4583, net: 36204.4667 });
});

test('a Friday site visit: the Friday rate is the taxed allowance', () => {
  const r = pay('2026-12', {}, { visits: [TRIP[1]] });
  // 2,480 allowance, no per diem in Cairo: taxable 39,680; (39,680 - 1,837) x 12 = 454,116 -> 454,110;
  // tax 74,750 + 54,110 x 25% = 88,277.50; / 12 = 7,356.4583.
  figures(r, { siteAllow: 2480, sitePd: 0, siteTaxed: 2480, tax: 7356.4583 });
});

test('a stored setting still decides what site pay is taxed', () => {
  // Stored off: tax as without the trip.
  figures(pay('2026-12', {}, { visits: TRIP, cfg: { siteTaxable: false } }), { siteTaxed: 0, tax: FULL_TAX }, 'site not taxable');
  // Stored per diem taxable: 44,150 taxable; (44,150 - 1,837) x 12 = 507,756 -> 507,750;
  // tax 74,750 + 107,750 x 25% = 101,687.50; / 12 = 8,473.9583.
  figures(pay('2026-12', {}, { visits: TRIP, cfg: { perDiemTaxable: true } }), { siteTaxed: 6950, tax: 8473.9583 }, 'per diem taxable');
});

test('part month with fixed allowances and site allowance, both tax methods', () => {
  // The site allowance uses the full daily wage and is not prorated: 6,200 and 750.
  // Taxable 13,640 + 6,200 = 19,840; (19,840 - 673.5667) x 12 = 229,997.2 -> 229,990 (now over
  // 200,000); tax 29,750 + 29,990 x 22.5% = 36,497.75; / 12 = 3,041.4792.
  // Martyrs (13,640 + 6,950) x 0.05% = 10.295. Net 20,590 - 673.5667 - 10.295 - 3,041.4792 = 16,864.6592.
  const r = pay('2026-12', { hire: '2026-12-20' }, { visits: TRIP });
  figures(r, { fixed: 13640, siteAllow: 6200, sitePd: 750, siteTaxed: 6200, tax: 3041.4792, net: 16864.6592 });
  near(r.taxTrace.periodTaxableEarnings, 19840, 'taxable earnings');
  // Full-month equivalent: (37,200 + 6,200 - 1,837) x 12 = 498,756 -> 99,437.50 / 12 x 11/30 = 3,038.3681.
  const f = pay('2026-12', { hire: '2026-12-20' }, { visits: TRIP, cfg: { taxMethod: 'fullMonthEquivalent' } });
  figures(f, { tax: 3038.3681, taxProrated: 3041.4792 });
  near(f.taxTrace.recurringMonthlyBasis, 43400, 'full basis');
});

test('part month under the full-month-equivalent method', () => {
  // 80,837.50 / 12 x 11/30 = 2,470.0347; net 13,640 - 673.5667 - 6.82 - 2,470.0347 = 10,489.5786.
  figures(pay('2026-12', { hire: '2026-12-20' }, { cfg: { taxMethod: 'fullMonthEquivalent' } }), { tax: 2470.0347, taxProrated: 1739, net: 10489.5786 });
});

test('the tax components add up to the taxable earnings under both methods', () => {
  for (const taxMethod of ['prorated', 'fullMonthEquivalent']) {
    const r = pay('2026-12', { hire: '2026-12-20' }, {
      cfg: { taxMethod },
      visits: TRIP,
      days: { ...mark('A', 27), 28: { s: 'P', in: '10:00', out: '20:00' } },
      adjustments: [{ type: 'add', amount: 1000, taxable: true }, { type: 'add', amount: 400, taxable: false }],
    });
    const c = r.taxTrace.components;
    assert.deepEqual(Object.keys(c).sort(), ['absence', 'additions', 'commission', 'fixed', 'late', 'overtime', 'reimbursements', 'site']);
    near(Object.values(c).reduce((a, b) => a + b, 0), r.taxTrace.periodTaxableEarnings, `${taxMethod} sum`);
    near(c.absence, -1240, `${taxMethod} absence`);
    near(c.additions, 1000, `${taxMethod} additions`);
  }
});

test('site allowance that crosses into a higher bracket', () => {
  // Fixed 12,000 (daily 400), insurance 1,320. Without site: (12,000 - 1,320) x 12 = 128,160;
  // tax 3,750 + 58,160 x 20% = 15,382; / 12 = 1,281.8333 (20% bracket).
  // Aswan 1 to 15 Dec: Fridays 4, 11 at 2.0, Saturdays 5, 12 at 1.5, 11 other days at 1.0
  // = 18 daily wages = 7,200; per diem 15 x 250 = 3,750 (not taxed).
  // (19,200 - 1,320) x 12 = 214,560; tax 29,750 + 14,560 x 22.5% = 33,026; / 12 = 2,752.1667.
  const who = { basic: 12000, transport: 0, incentive: 0 };
  figures(pay('2026-12', who), { tax: 1281.8333 }, 'without');
  figures(pay('2026-12', who, { visits: [{ date: '2026-12-01', city: 'Aswan', days: 15 }] }), { siteAllow: 7200, sitePd: 3750, tax: 2752.1667 }, 'with');
});

test('site allowance that moves the employee into the next income group', () => {
  // Fixed 50,000: (50,000 - 1,837) x 12 = 577,956 -> 577,950, group A;
  // tax 74,750 + 177,950 x 25% = 119,237.50; / 12 = 9,936.4583.
  const who = { basic: 50000, transport: 0, incentive: 0 };
  const a = pay('2026-12', who);
  figures(a, { tax: 9936.4583 });
  assert.equal(a.taxTrace.incomeGroup, 'A');
  // Aswan 3 weekdays at 1,666.667 = 5,000: (55,000 - 1,837) x 12 = 637,956 -> 637,950, group B
  // (0 to 55,000 at 10%): 5,500 + 2,250 + 26,000 + 45,000 + 237,950 x 25% = 138,237.50; / 12 = 11,519.7917.
  const b = pay('2026-12', who, { visits: [TRIP[0]] });
  figures(b, { siteAllow: 5000, tax: 11519.7917 });
  assert.equal(b.taxTrace.incomeGroup, 'B');
});

// November 2026 and earlier. These literals were taken from the engine as it was before this change
// (and agree with the same arithmetic done by hand under the old rules).
test('November 2026 and earlier keep the old rules', () => {
  // 16/30 = 19,840; insurance 979.7333; (19,840 - 979.7333) x 12 = 226,323.2 -> 226,320;
  // tax 29,750 + 26,320 x 22.5% = 35,672; / 12.
  figures(pay('2026-11', { hire: '2026-11-15' }), { fixed: 19840, insEmp: 979.7333, tax: 2972.6667, martyrsAmt: 9.92, net: 15877.68 }, 'November joiner');
  // October has 31 days: 20 to 31 is still 12/30 = 14,880.
  figures(pay('2026-10', { hire: '2026-10-20' }), { fixed: 14880, insEmp: 734.8, tax: 1974.8333, net: 12162.9267 }, 'October joiner');
  figures(pay('2026-10', {}), { fixed: 37200, tax: 6736.4583, net: 28607.9417 }, 'October full month');
  // The old absence rules: the 31st deducted, and no cap.
  figures(pay('2026-10', { hire: '2026-10-20' }, { days: mark('A', 31) }), { absDed: 1240 }, 'absent on 31 Oct');
  figures(pay('2026-10', {}, { days: mark('A', ...range(1, 31)) }), { fixed: 37200, absDed: 38440 }, '31 absences');
  // Site pay is not taxed before December.
  const visits = [{ date: '2026-11-24', city: 'Aswan', days: 3 }, { date: '2026-11-27', city: 'Cairo', days: 1 }];
  const r = pay('2026-11', {}, { visits });
  figures(r, { site: 6950, tax: 6736.4583, net: 35554.4667 }, 'November site pay');
  near(r.taxTrace.periodTaxableEarnings, 37200, 'November taxable earnings');
});
