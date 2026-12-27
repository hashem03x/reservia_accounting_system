const { test } = require('node:test');
const assert = require('node:assert/strict');

// Social insurance (Law 148 of 2019) in the payroll, pure engine, every figure worked by hand.
// December 2026: employee 11%, employer 18.75%, insured wage 2,700 to 16,700.
// From January 2027: 11.5%, 19.25%, 3,200 to 19,300.
// Art. 115: nothing for the month insurance starts unless it starts on the 1st; the month service ends
// is due in full.

const P = require('../../services/hr/payrollEngine');
const SI = require('../../services/hr/socialInsurance');
const { slipRows, registerTable } = require('../../services/hr/hrPdf');

const emp = (over = {}) => ({ id: 'e1', code: 'T-01', name: 'Test Person', hire: '2025-01-01', end: '', city: 'Cairo', basic: 10000, transport: 0, incentive: 0, other: 0, commission: 0, ...over });
function engine(month, employees, cfg = {}) {
  return P.createEngine({ cfg, month, today: '2028-01-01', employees });
}
function pay(month, over = {}, cfg = {}) {
  const e = emp(over);
  return engine(month, [e], cfg).calcPay(e, month);
}
const near = (actual, expected, label) => assert.ok(typeof actual === 'number' && Math.abs(actual - expected) < 0.005, `${label}: expected ${expected}, got ${actual}`);
const ins = (row, insEmp, insEr, status, label = '') => {
  near(row.insEmp, insEmp, `${label} employee`);
  near(row.insEr, insEr, `${label} employer`);
  assert.equal(row.insStatus, status, `${label} status`);
};

test('registered: deducted before tax and from net; the employer share is apart', () => {
  // 11% and 18.75% of 10,000. Tax: (10,000 - 1,100) x 12 - 20,000 = 86,800 -> 7,110 a year.
  // Net 10,000 - 1,100 - 5 (Martyrs) - 592.50 = 8,302.50; the employer's 1,875 is not taken from it.
  const r = pay('2026-12');
  ins(r, 1100, 1875, 'due');
  assert.deepEqual([r.insBase, r.insWageSource, r.taxTrace.insuranceDeducted, r.taxTrace.annualInsurance], [10000, 'rule', 1100, 13200]);
  near(r.tax, 592.5, 'tax');
  near(r.net, 8302.5, 'net');
  near(r.cost, 11875, 'employer cost');
});

test('not registered: with a reason it is "not insured", without one "check setup"', () => {
  // (10,000 x 12) - 20,000 = 100,000 -> 9,750 a year; net 10,000 - 5 - 812.50.
  const withReason = pay('2026-12', { insCategory: 'none', insNote: 'Insured by another employer' });
  ins(withReason, 0, 0, 'notInsured');
  near(withReason.net, 9182.5, 'net');
  assert.equal(withReason.insNote, 'Insured by another employer');
  assert.equal(SI.insWord(withReason), 'Not insured');
  const without = pay('2026-12', { insCategory: 'none' });
  ins(without, 0, 0, 'review');
  assert.equal(SI.insWord(without), 'Check setup');
  // The old tickbox reads the same way.
  assert.equal(pay('2026-12', { insured: false }).insStatus, 'review');
});

test('each employee on their own wage, held to the minimum and the maximum of the month', () => {
  // [month, wage, insured wage, employee, employer]
  [
    ['2026-12', 2000, 2700, 297, 506.25],
    ['2026-12', 8000, 8000, 880, 1500],
    ['2026-12', 12500, 12500, 1375, 2343.75],
    ['2026-12', 40000, 16700, 1837, 3131.25],
    ['2027-01', 2000, 3200, 368, 616],
    ['2027-01', 8000, 8000, 920, 1540],
    ['2027-01', 40000, 19300, 2219.5, 3715.25],
  ].forEach(([month, basic, base, e, r]) => {
    const row = pay(month, { basic });
    ins(row, e, r, 'due', `${month} ${basic}`);
    assert.equal(row.insBase, base);
  });
});

test('the ceiling case end to end: 40,000 in December 2026', () => {
  // (40,000 - 1,837) x 12 - 20,000 = 437,956 -> 437,950; 74,750 + 37,950 x 25% = 84,237.50; / 12.
  const r = pay('2026-12', { basic: 40000 });
  near(r.insEmp, 1837, 'insurance');
  near(r.tax, 7019.7917, 'tax');
  near(r.martyrsAmt, 20, 'martyrs');
  near(r.net, 31123.2083, 'net');
});

test('joining: nothing after the 1st, the full month on the 1st', () => {
  const who = { basic: 37200 };
  const mid = pay('2026-12', { ...who, hire: '2026-12-20' });
  ins(mid, 0, 0, 'notDue', 'joined on the 20th');
  assert.equal(SI.insWord(mid), 'Not due (joined mid-month)');
  assert.equal(mid.taxTrace.annualInsurance, 0);
  ins(pay('2026-12', { ...who, hire: '2026-12-02' }), 0, 0, 'notDue', 'the 2nd');
  ins(pay('2026-12', { ...who, hire: '2026-12-31' }), 0, 0, 'notDue', 'the 31st');
  ins(pay('2026-12', { ...who, hire: '2026-12-01' }), 1837, 3131.25, 'due', 'the 1st');
  // The month after joining is normal.
  ins(pay('2027-01', { ...who, hire: '2026-12-20' }), 2219.5, 3715.25, 'due', 'next month');
});

test('leaving: the month is due in full, also when joined on the 1st of it', () => {
  const who = { basic: 37200 };
  const left = pay('2026-12', { ...who, end: '2026-12-10' });
  ins(left, 1837, 3131.25, 'due', 'left on the 10th');
  // 10 days of pay, the full contribution annualized by those days: 1,837 x 36.
  near(left.fixed, 12400, 'fixed');
  near(left.taxTrace.annualInsurance, 66132, 'annual insurance');
  ins(pay('2026-12', { ...who, hire: '2026-12-01', end: '2026-12-10' }), 1837, 3131.25, 'due', '1st to 10th');
  ins(pay('2026-12', { ...who, hire: '2026-12-05', end: '2026-12-10' }), 0, 0, 'notDue', '5th to 10th');
});

test('a part month can instead be prorated or charged in full by setting', () => {
  const who = { basic: 37200, hire: '2026-12-20' };
  near(pay('2026-12', who, { insPartMonth: 'prorate' }).insEmp, (1837 * 11) / 30, 'prorated');
  near(pay('2026-12', who, { insPartMonth: 'full' }).insEmp, 1837, 'full');
  // The older tickbox no longer decides from December 2026.
  near(pay('2026-12', who, { insProrate: false }).insEmp, 0, 'old setting ignored');
});

test('before December 2026 nothing changes, whatever the new fields say', () => {
  // 16/30 of 1,837 as before; the insurance start date and the part-month setting are not read.
  const r = pay('2026-11', { basic: 37200, hire: '2026-11-15', insStart: '2027-05-01' }, { insPartMonth: 'statutory' });
  near(r.insEmp, 979.7333, 'November');
  near(pay('2026-11', { basic: 37200, hire: '2026-11-15' }, { insProrate: false }).insEmp, 1837, 'full month setting');
});

test('insurance start date: nothing before it, and the start-month rule applies to it', () => {
  ins(pay('2026-12', { insStart: '2027-02-01' }), 0, 0, 'notDue', 'not started');
  const mid = pay('2026-12', { insStart: '2026-12-10' });
  ins(mid, 0, 0, 'notDue', 'started mid-month');
  assert.equal(SI.insWord(mid), 'Not due (insurance not started)');
  ins(pay('2026-12', { insStart: '2026-12-01' }), 1100, 1875, 'due', 'started on the 1st');
  ins(pay('2027-01', { insStart: '2026-12-10' }), 1150, 1925, 'due', 'next month');
  // A start date before joining does not move the start earlier.
  ins(pay('2026-12', { hire: '2026-12-20', insStart: '2026-01-01' }), 0, 0, 'notDue', 'hire is later');
  // Prorated by choice from the start date: 12 of 30 days (20 to 31).
  near(pay('2026-12', { insStart: '2026-12-20' }, { insPartMonth: 'prorate' }).insEmp, (1100 * 11) / 30, 'prorated from start');
});

test('the insured wage by month: the latest dated wage, else the override, else the rule', () => {
  const who = { insBase: 4000, insWages: [{ from: '2027-03', base: 9000 }, { from: '2027-01', base: 5000 }] };
  [['2026-12', 4000, 'override', 440], ['2027-01', 5000, 'dated', 575], ['2027-02', 5000, 'dated', 575], ['2027-03', 9000, 'dated', 1035], ['2027-09', 9000, 'dated', 1035]].forEach(([m, base, source, amount]) => {
    const r = pay(m, who);
    assert.deepEqual([r.insBase, r.insWageSource], [base, source], m);
    near(r.insEmp, amount, m);
  });
  // A dated wage is held to the limits too.
  assert.equal(pay('2027-01', { insWages: [{ from: '2027-01', base: 1000 }] }).insBase, 3200);
});

test('a zero rate or ceiling is flagged, not shown as a legitimate zero', () => {
  for (const cfg of [{ insEmp: 0 }, { insMax: 0 }]) {
    const r = pay('2026-12', {}, cfg);
    assert.equal(r.insStatus, 'misconfigured');
    assert.equal(SI.insWord(r), 'Check setup');
  }
  // With something still deducted the amount is shown, not the word.
  assert.equal(SI.insWord(pay('2026-12', {}, { insEr: 0 })), '');
});

test('the owner is unchanged: 25% of the whole wage, prorated by the days', () => {
  const r = pay('2026-12', { basic: 37200, hire: '2026-12-20', insCategory: 'owner' });
  assert.equal(r.insStatus, 'owner');
  near(r.insOwner, (9300 * 11) / 30, 'owner');
  near(r.insEmp + r.insEr, 0, 'no employee or employer share');
});

test('a choice of a dated figure stands until the next rule for it', () => {
  assert.equal(P.choiceTag('insMax', '2026-12'), 'insMax');
  assert.equal(P.choiceTag('insMax', '2027-04'), 'insMax@2027-01');
  assert.equal(P.choiceTag('taxMethod', '2027-04'), 'taxMethod');
  assert.equal(P.choiceTag('insPartMonth', '2027-04'), 'insPartMonth');
  assert.equal(P.choiceStands(['insMax'], 'insMax', '2026-12'), true);
  assert.equal(P.choiceStands(['insMax'], 'insMax', '2027-01'), false);
  assert.equal(P.choiceStands(['insMax', 'insMax@2027-01'], 'insMax', '2027-01'), true);
  assert.equal(P.choiceStands(['taxMethod'], 'taxMethod', '2027-06'), true);
});

// One payroll of different people. Employee share 1,100 + 1,837 = 2,937; employer 1,875 + 3,131.25.
const TEAM = [
  emp({ id: 'a', code: 'A', basic: 10000 }),
  emp({ id: 'b', code: 'B', basic: 40000 }),
  emp({ id: 'c', code: 'C', insCategory: 'none', insNote: 'Seconded' }),
  emp({ id: 'd', code: 'D', insCategory: 'none' }),
  emp({ id: 'e', code: 'E', basic: 37200, hire: '2026-12-20' }),
];

test('payroll totals, journal, payslip and register carry the same insurance', () => {
  const eng = engine('2026-12', TEAM);
  const rows = TEAM.map(e => eng.calcPay(e, '2026-12'));
  near(eng.sum(rows, 'insEmp'), 2937, 'employee total');
  near(eng.sum(rows, 'insEr'), 5006.25, 'employer total');

  const j = eng.erpJournal('2026-12', rows, 'draft', 'now');
  const total = (side, key) => j.lines.filter(l => !key || l.key === key).reduce((t, l) => t + l[side], 0);
  near(total('debit'), total('credit'), 'balanced');
  near(total('credit', 'insPay'), 7943.25, 'payable = employee + employer');
  near(total('debit', 'insEr'), 5006.25, 'employer expense');

  const cfg = eng.cfg;
  const line = r => slipRows(r, '2026-12', cfg, {}).find(x => x[0].startsWith('Social insurance'));
  assert.deepEqual(line(rows[0]), ['Social insurance, employee share 11% on 10,000', '-1,100']);
  assert.deepEqual(line(rows[1]), ['Social insurance, employee share 11% on 16,700', '-1,837']);
  assert.equal(line(rows[2])[1], 'Not insured: Seconded');
  assert.equal(line(rows[3])[1], 'Check setup');
  assert.equal(line(rows[4])[1], 'Not due (joined mid-month)');

  const { lines, totals } = registerTable(rows);
  assert.deepEqual(lines.map(l => l[10]), [-1100, -1837, 'None', 'Check', 'Not due']);
  assert.equal(totals[10], -2937);
  // A column with an owner's text still adds up, and nothing prints "-0".
  const owner = engine('2026-12', TEAM).calcPay(emp({ id: 'o', insCategory: 'owner' }), '2026-12');
  assert.equal(registerTable([rows[0], owner]).totals[10], -3600);
  assert.ok(!Object.is(registerTable([rows[2]]).totals[10], -0));
});

test('a row frozen before the status existed is read from its category', () => {
  assert.equal(SI.insWord({ insCategory: 'none', insEmp: 0 }), 'Not insured');
  assert.equal(SI.insWord({ insCategory: 'employee', insEmp: 0 }), '');
  assert.equal(SI.insWord({ insEmp: 673.57 }), '');
});
