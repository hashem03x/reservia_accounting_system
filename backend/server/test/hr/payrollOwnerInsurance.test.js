const { test } = require('node:test');
const assert = require('node:assert/strict');
const P = require('../../services/hr/payrollEngine');

// HR.pdf "Developer note: owner insurance and tax in HR portal payroll" (Ahmed A. Fattah, MD, 1 Dec
// 2026). Owner category: insurable income = override if above 0 else total fixed wage, owner min / max
// only when set (never the employee floor 2,700 / ceiling 16,700), insurance paid by the person =
// income x owner rate (25%), employer insurance 0, employer cost = gross; tax on gross minus the owner's
// insurance (deductible switch on), x 12, through the configured income-tax groups, / 12; Martyrs
// Fund 0.05% of gross unchanged. Employee and None unchanged. Pure engine - no database.
//
// HR Income Tax Overhaul (8 Dec 2026): every tax/net figure below is recomputed under the new
// rules (no flat exemption - Group A's own 0% band is the allowance; annual income rounds down to
// the nearest 10 EGP; one of six income-dependent groups applies, selected by total annual income).
// Every OTHER owner-insurance assertion in this file (category logic, proration, min/max caps, the
// deductibility switch itself, ERP journal balancing) is unrelated to this change and unchanged.

const MONTH = '2026-12';
const TODAY = '2026-12-31';
const close = (a, b, label) => assert.ok(Math.abs(a - b) < 0.005, `${label}: ${a} vs ${b}`);

const FATTAH = { id: 'f', code: 'EMP-01', name: 'Ahmed A. Fattah', hire: '2025-01-01', basic: 40000, insBase: 40000 };
const MOUBAREK = { id: 'm', code: 'EMP-02', name: 'Ahmed Moubarek', hire: '2025-01-01', basic: 92000, insCategory: 'none' };
const ABDOU = { id: 'a', code: 'EMP-03', name: 'Mohamed Abdou', hire: '2025-01-01', basic: 30000, insCategory: 'none' };

function pay(employees, cfg = {}) {
  const eng = P.createEngine({ cfg, today: TODAY, employees });
  return Object.fromEntries(eng.empsIn(MONTH).map(e => [e.code, eng.calcPay(e, MONTH)]));
}

test('defaults: owner rate 25%, owner minimum and maximum blank (no limit), owner insurance deductible for salary tax', () => {
  assert.equal(P.DEFAULTS.ownerInsRate, 25);
  assert.equal(P.DEFAULTS.ownerInsMin, null);
  assert.equal(P.DEFAULTS.ownerInsMax, null);
  assert.equal(P.DEFAULTS.ownerInsTaxDeductible, true);
  // Existing settings unchanged.
  assert.deepEqual([P.DEFAULTS.insEmp, P.DEFAULTS.insEr, P.DEFAULTS.insMin, P.DEFAULTS.insMax, P.DEFAULTS.martyrsFundPct], [11, 18.75, 2700, 16700, 0.05]);
});

test('HR.pdf page 2 - December 2026 full month: Fattah (Owner), Moubarek (None), Abdou (None) - every figure', () => {
  const r = pay([{ ...FATTAH, insCategory: 'owner' }, MOUBAREK, ABDOU]);
  const eng = P.createEngine({ cfg: {}, today: TODAY, employees: [] });
  // HR Income Tax Overhaul: Moubarek's annual taxable (1,104,000) now falls in income Group E
  // (900,000-1,200,000), not Group A - the whole point of the six-group schedule.
  const expected = {
    'EMP-01': { category: 'owner', gross: 40000, ins: 10000, annualTaxable: 360000, group: 'A', annualTax: 65750, monthlyTax: 5479.17, martyrs: 20, net: 24500.83, cost: 40000 },
    'EMP-02': { category: 'none', gross: 92000, ins: 0, annualTaxable: 1104000, group: 'E', annualTax: 266000, monthlyTax: 22166.67, martyrs: 46, net: 69787.33, cost: 92000 },
    'EMP-03': { category: 'none', gross: 30000, ins: 0, annualTaxable: 360000, group: 'A', annualTax: 65750, monthlyTax: 5479.17, martyrs: 15, net: 24505.83, cost: 30000 },
  };
  for (const [code, x] of Object.entries(expected)) {
    const row = r[code];
    assert.equal(row.insCategory, x.category, code);
    close(row.fixed, x.gross, `${code} gross`);
    close(row.insOwner + row.insEmp, x.ins, `${code} insurance paid`);
    const detail = eng.taxAnnualDetail(x.annualTaxable);
    close(detail.total, x.annualTax, `${code} annual tax on the annual taxable (no exemption)`);
    assert.equal(detail.incomeGroup, x.group, `${code} income group`);
    close((row.fixed - (row.insOwner + row.insEmp)) * 12, x.annualTaxable, `${code} annual taxable (no exemption any more)`);
    close(row.tax, x.monthlyTax, `${code} monthly tax`);
    close(row.martyrsAmt, x.martyrs, `${code} Martyrs Fund`);
    close(row.net, x.net, `${code} net pay`);
    close(row.cost, x.cost, `${code} employer cost`);
    assert.equal(row.insEr, 0, `${code}: no employer insurance`);
  }
  // The owner's deduction is owner insurance - never the employee share.
  assert.equal(r['EMP-01'].insEmp, 0);
  assert.equal(r['EMP-01'].insOwner, 10000);
  assert.equal(r['EMP-01'].insBase, 40000, 'the 40,000 override is used - not the employee ceiling 16,700');
  assert.equal(r['EMP-01'].ownerInsRate, 25);
});

test('HR.pdf cross-check: Fattah as Employee keeps net 30,706.54 (insurance 1,837.00, employer 3,131.25, cost 43,131.25)', () => {
  // HR Income Tax Overhaul: net recomputed (no exemption; annual taxable 457,956 rounds to
  // 457,950, still Group A) - every insurance figure here is unaffected by this change.
  const r = pay([{ ...FATTAH, insCategory: 'employee' }])['EMP-01'];
  assert.equal(r.insBase, 16700, 'Employee keeps the ceiling; the override does not lift it');
  close(r.insEmp, 1837, 'employee insurance');
  close(r.insEr, 3131.25, 'employer insurance');
  close(r.net, 30706.54, 'net');
  close(r.cost, 43131.25, 'employer cost');
  assert.equal(r.insOwner, 0);
  // A record from before the category existed (insured tickbox) gives the same.
  const legacy = pay([{ ...FATTAH, insured: true }])['EMP-01'];
  assert.equal(legacy.insCategory, 'employee');
  close(legacy.net, 30706.54, 'legacy net');
});

test('None: no employee, employer or owner insurance; employer cost = gross; a legacy unticked record is None', () => {
  const r = pay([{ ...ABDOU }, { ...ABDOU, id: 'x', code: 'EMP-09', insCategory: undefined, insured: false }]);
  for (const code of ['EMP-03', 'EMP-09']) {
    assert.equal(r[code].insCategory, 'none');
    assert.equal(r[code].insEmp + r[code].insEr + r[code].insOwner, 0);
    close(r[code].cost, 30000, `${code} cost`);
  }
});

test('owner, partial month: insurance prorated with the days employed, 30-day convention', () => {
  // HR follow-up (23 Dec 2026): proration is days-employed / 30 (capped), not / actual calendar
  // days in the month - December has 31, so 16 days employed is 16/30, not the old 16/31.
  const r = pay([{ ...FATTAH, insCategory: 'owner', hire: '2026-12-16' }])['EMP-01'];
  const f = 16 / 30;
  close(r.fixed, 40000 * f, 'prorated gross');
  close(r.insOwner, 10000 * f, 'prorated owner insurance');
  assert.equal(r.insEr, 0);
  close(r.cost, r.earn, 'employer cost = gross pay');
});

test('owner insurable income: total fixed wage without an override; the owner min/max apply only when set; the employee floor/ceiling never do', () => {
  const noOverride = pay([{ ...FATTAH, insCategory: 'owner', insBase: 0, basic: 35000, transport: 5000 }])['EMP-01'];
  assert.equal(noOverride.insBase, 40000, 'total fixed wage (basic + transport)');
  close(noOverride.insOwner, 10000, 'owner insurance on the fixed wage');
  const capped = pay([{ ...FATTAH, insCategory: 'owner' }], { ownerInsMax: 30000 })['EMP-01'];
  assert.equal(capped.insBase, 30000);
  close(capped.insOwner, 7500, 'capped at the owner maximum');
  const floored = pay([{ ...FATTAH, insCategory: 'owner', insBase: 0, basic: 2000 }], { ownerInsMin: 5000 })['EMP-01'];
  assert.equal(floored.insBase, 5000);
  const small = pay([{ ...FATTAH, insCategory: 'owner', insBase: 0, basic: 2000 }])['EMP-01'];
  assert.equal(small.insBase, 2000, 'no owner minimum set: not raised to the employee floor 2,700');
});

test('owner rate is configurable; with the deductible switch OFF the tax is on the full gross', () => {
  const r21 = pay([{ ...FATTAH, insCategory: 'owner' }], { ownerInsRate: 21 })['EMP-01'];
  close(r21.insOwner, 8400, '21%');
  const notDeductible = pay([{ ...FATTAH, insCategory: 'owner' }], { ownerInsTaxDeductible: false })['EMP-01'];
  const eng = P.createEngine({ cfg: {}, today: TODAY, employees: [] });
  // HR Income Tax Overhaul: no exemption subtraction any more - tax is on the full annualized gross.
  close(notDeductible.tax, eng.taxAnnual(40000 * 12) / 12, 'tax on the full gross');
  close(notDeductible.net, 40000 - 10000 - notDeductible.tax - 20, 'net');
});

test('Deal Engine CR Part 2 (14 Dec 2026): per-employee owner rate override is exclusive to the one employee it is set on', () => {
  // Fattah at his own 21% override; Abdou reclassified to owner too but WITHOUT an override, so he
  // must stay on the global default (25%) in the exact same payroll run - proving the override
  // never leaks to any other 'owner'-category employee, and no employee name is read anywhere in
  // payrollEngine.js to produce this isolation (only e.ownerInsRateOverride on each employee's own
  // record, and the global HrSettings.ownerInsRate as the fallback).
  const r = pay([
    { ...FATTAH, insCategory: 'owner', ownerInsRateOverride: 21 },
    { ...ABDOU, insCategory: 'owner', insBase: 30000 },
  ]);
  close(r['EMP-01'].insOwner, 8400, "Fattah's own override: 21% of 40,000");
  assert.equal(r['EMP-01'].ownerInsRate, 21);
  assert.equal(r['EMP-01'].insEr, 0, 'Fattah: no employer insurance');
  close(r['EMP-03'].insOwner, 7500, 'the other owner stays on the global default: 25% of 30,000');
  assert.equal(r['EMP-03'].ownerInsRate, 25);
  assert.equal(r['EMP-03'].insEr, 0, 'the other owner: no employer insurance either');
});

test('owner rate override left blank falls back to the global rate, not 0%', () => {
  const r = pay([{ ...FATTAH, insCategory: 'owner', ownerInsRateOverride: null }])['EMP-01'];
  close(r.insOwner, 10000, 'falls back to the global 25% rate, never 0%, when the override is unset');
  assert.equal(r.ownerInsRate, 25);
});

test('Deal Engine CR Part 2: the ERP journal balances with Fattah at his 21% override, exactly like the 25% default case', () => {
  const eng = P.createEngine({ cfg: {}, today: TODAY, employees: [{ ...FATTAH, insCategory: 'owner', ownerInsRateOverride: 21 }, MOUBAREK, { ...ABDOU, insCategory: 'employee' }] });
  const rows = eng.empsIn(MONTH).map(e => eng.calcPay(e, MONTH));
  const j = eng.erpJournal(MONTH, rows, 'draft', TODAY);
  const dr = j.lines.reduce((s, l) => s + l.debit, 0);
  const cr = j.lines.reduce((s, l) => s + l.credit, 0);
  close(dr, cr, 'balanced at the 21% override rate');
  const fattahRow = rows.find(r => r.code === 'EMP-01');
  close(fattahRow.insOwner, 8400, '21% of the 40,000 insurable base');
  const insPay = j.lines.find(l => l.key === 'insPay');
  const expected = rows.reduce((s, r) => s + r.insEmp + r.insEr + r.insOwner, 0);
  close(insPay.credit, Math.round(expected * 100) / 100, 'insurance payable includes the 21%-override owner insurance');
  assert.equal(j.employees.find(x => x.code === 'EMP-01').insurance_owner, 8400);
});

test('the ERP journal balances with an owner: the owner insurance is credited to Social insurance payable', () => {
  const eng = P.createEngine({ cfg: {}, today: TODAY, employees: [{ ...FATTAH, insCategory: 'owner' }, MOUBAREK, { ...ABDOU, insCategory: 'employee' }] });
  const rows = eng.empsIn(MONTH).map(e => eng.calcPay(e, MONTH));
  const j = eng.erpJournal(MONTH, rows, 'draft', TODAY);
  const dr = j.lines.reduce((s, l) => s + l.debit, 0);
  const cr = j.lines.reduce((s, l) => s + l.credit, 0);
  close(dr, cr, 'balanced');
  const insPay = j.lines.find(l => l.key === 'insPay');
  const expected = rows.reduce((s, r) => s + r.insEmp + r.insEr + r.insOwner, 0);
  close(insPay.credit, Math.round(expected * 100) / 100, 'insurance payable includes the owner insurance');
  const net = j.lines.find(l => l.key === 'net');
  close(net.credit, Math.round(rows.reduce((s, r) => s + r.net, 0) * 100) / 100, 'net salaries payable = sum of net pay');
  assert.equal(j.employees.find(x => x.code === 'EMP-01').insurance_owner, 10000);
});
