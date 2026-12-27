'use strict';

// HR Portal Developer Spec section 11, test rules: "Unit tests for every calculation branch in
// section 6 with the prototype's example team as fixtures; expected figures are in the prototype's
// register". When the prototype is on disk (reports & requirments/Reservia_HR_Portal.html, or
// HR_PROTOTYPE_PATH) the engine is compared with the prototype's own calcPay for every employee,
// across several dates and every setting branch. Without it, the committed November 2026 register
// snapshot is the reference. Pure - no database.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const P = require('../../services/hr/payrollEngine');
const { buildExampleTeam } = require('../../services/hr/exampleTeam');
const oracle = require('./prototypeOracle');

const SNAPSHOT = path.join(__dirname, 'fixtures', 'prototype-register-2026-11.json');
const HAVE_PROTOTYPE = !!oracle.load('2026-11-13');

/** Engine input built from our own example-team port (keys as ids). */
function ourData(today, cfg, extra = {}) {
  const t = buildExampleTeam(today, {}); // the prototype seeds with the default settings, then applies the variant
  const id = r => r.empKey;
  const attendance = {};
  t.att.forEach(a => {
    attendance[`${a.empKey}_${a.month}`] = { days: a.days };
  });
  const targets = {};
  t.tgt.forEach(g => {
    targets[`${g.empKey}_${g.month}`] = g.pct;
  });
  return {
    // The prototype has no Martyrs Fund levy: parity is checked with it off (0%).
    cfg: Object.assign({ martyrsFundPct: 0, commPro: false }, cfg),
    today,
    employees: t.emp.map(e => Object.assign({}, e, { id: e.key })).concat(extra.employees || []),
    attendance: Object.assign(attendance, extra.attendance || {}),
    targets,
    visits: t.vis.map(v => Object.assign({}, v, { id: v.key, empId: id(v) })).concat(extra.visits || []),
    expenses: t.exp.map(v => Object.assign({}, v, { id: v.key, empId: id(v) })),
    adjustments: extra.adjustments || [],
    forms: t.frm.map(v => Object.assign({}, v, { id: v.key, empId: id(v) })),
    trainings: t.trn.map(v => Object.assign({}, v, { id: v.key, empId: id(v) })),
  };
}

const NUM_KEYS = ['gross', 'fixed', 'basic', 'transport', 'incentive', 'other', 'comm', 'commBase', 'absDed', 'unpaidDays', 'lateDed', 'hr', 'otD', 'otN', 'otF', 'otS', 'otR', 'otH', 'otPay', 'site', 'reimb', 'nVisits', 'nExp', 'addTx', 'addNo', 'ded', 'insBase', 'insEmp', 'insEr', 'tax', 'net', 'earn', 'cost', 'otHours'];
// HR Income Tax Overhaul (8 Dec 2026): the external prototype oracle (prototypeOracle.js) hard-codes
// the SUPERSEDED flat-exemption, single-schedule tax model (it is a frozen client HTML file, not
// something this change can or should patch). It remains the authority on everything upstream of
// tax - attendance, insurance, commission, visits, ERP line shape - but never on `tax`/`net`
// (net = earn - ... - tax) once compared against it. The always-on snapshot test below keeps using
// the full NUM_KEYS, since there both sides are OUR engine under the new rules.
const NUM_KEYS_NO_TAX = NUM_KEYS.filter(k => k !== 'tax' && k !== 'net');

function assertRowsEqual(actual, expected, label, keys = NUM_KEYS) {
  assert.equal(actual.length, expected.length, `${label}: row count`);
  expected.forEach((e, i) => {
    const a = actual[i];
    assert.equal(String(a.code), String(e.code), `${label}: order`);
    keys.forEach(k => {
      const x = +a[k] || 0;
      const y = +e[k] || 0;
      assert.ok(Math.abs(x - y) < 1e-6, `${label} ${e.code} ${k}: engine ${x} vs prototype ${y}`);
    });
    assert.deepEqual(JSON.parse(JSON.stringify(a.t)), JSON.parse(JSON.stringify(e.t)), `${label} ${e.code} day counts`);
    assert.equal(a.tgt, e.tgt == null ? null : e.tgt, `${label} ${e.code} target`);
  });
}

/** HR Income Tax Overhaul: the prototype's own income-tax-payable amount reflects the superseded
 * model, so it is excluded (on both sides) before comparing journal lines - every other line
 * (salaries, insurance, Martyrs Fund, net payable) must still match exactly. */
function stripTaxLine(lines) {
  return lines.filter(l => l.memo !== 'Income tax payable');
}

/** HR Portal D9: collapses our engine's itemized absence/late/adjustment deduction lines back
 * into the prototype's single "Absence, late and other deductions" line, for comparing against
 * the (unitemized) prototype oracle's own journal output. */
function mergeDeductionLines(allLines) {
  // `key` is ours, and `account` is now a database reference chosen on HR > ERP link (never the
  // prototype's placeholder text) - lines are compared on everything else: order, memo, amounts.
  const lines = allLines.map(({ key, account, ...l }) => l);
  const names = ['Absence deduction', 'Late arrival deduction', 'Manual payroll adjustments (deductions)'];
  const merged = lines.filter(l => !names.includes(l.memo));
  const ded = lines.filter(l => names.includes(l.memo)).reduce((s, l) => s + l.credit, 0);
  if (ded) {
    const sal = merged.findIndex(l => l.memo === 'Basic salaries');
    const salLine = merged[sal];
    merged.splice(sal + 1, 0, { co: salLine.co, period: salLine.period, debit: 0, credit: ded, memo: 'Absence, late and other deductions' });
  }
  return merged;
}

/** Edge records added to both sides: every calculation branch the example team does not reach. */
function edgeCases(month) {
  const d = n => `${month}-${P.pad(n)}`;
  const employees = [
    // Not insured; part month (joins on the 10th, leaves on the 25th).
    { id: 'z1', code: 'EMP-91', name: 'Edge Uninsured', role: 'Technician', dept: 'Technical', status: 'Active', hire: d(10), end: d(25), basic: 9000, transport: 500, incentive: 0, other: 700, commission: 0, insured: false },
    // Insurable wage override below the floor; commission with no target.
    { id: 'z2', code: 'EMP-92', name: 'Edge Override', role: 'Sales Engineer', dept: 'Sales', status: 'Active', hire: '2025-01-01', basic: 40000, transport: 2000, incentive: 1500, other: 0, commission: 5000, insured: true, insBase: 1000 },
  ];
  const attendance = {};
  attendance[`z1_${month}`] = {
    days: {
      [P.pad(11)]: { s: 'P', in: '20:00', out: '02:00', n: '' }, // crosses midnight: night overtime
      [P.pad(12)]: { s: 'H', in: '09:00', out: '15:00', n: '' }, // holiday work code
      [P.pad(13)]: { s: 'S', in: '', out: '', n: '' },
      [P.pad(14)]: { s: 'U', in: '', out: '', n: '' },
      [P.pad(15)]: { s: 'P', in: '09:10', out: '18:00', n: '' }, // late inside the grace
      [P.pad(16)]: { s: 'P', in: '09:12', out: '18:00', n: '' },
      [P.pad(17)]: { s: 'P', in: '09:05', out: '18:00', n: '' },
      [P.pad(18)]: { s: 'P', in: '09:14', out: '18:00', n: '' }, // fourth grace use: deducted
      [P.pad(19)]: { s: 'P', in: '10:00', out: '23:30', n: '' }, // late beyond grace + night overtime
      [P.pad(20)]: { s: 'A', in: '', out: '', n: '' },
    },
  };
  attendance[`z2_${month}`] = {
    days: {
      [P.pad(2)]: { s: 'V', in: '07:00', out: '21:00', n: '' },
      [P.pad(3)]: { s: 'P', in: '09:00', out: '13:00', n: '' }, // short day: no break taken
    },
  };
  // Every weekday-of-the-month for z2 recorded present on rest days too (Friday / Saturday work).
  for (let i = 4; i <= 10; i++) attendance[`z2_${month}`].days[P.pad(i)] = { s: 'P', in: '08:00', out: '17:00', n: '' };
  const visits = [
    { id: 'zv1', empId: 'z2', date: d(5), city: 'Luxor', site: 'Edge farm', status: 'Done', days: 4, nights: 3, transport: 700, accom: 0, meals: 0, mealsProvided: true },
    { id: 'zv2', empId: 'z2', date: d(9), city: 'Giza', site: 'Edge villa', status: 'Done', days: 2, nights: 0 },
    { id: 'zv3', empId: 'z1', date: d(21), city: 'Suez', site: 'Planned only', status: 'Planned', days: 1 },
  ];
  const adjustments = [
    { id: 'za1', empId: 'z2', month, label: 'Bonus', type: 'add', amount: 2500, taxable: true },
    { id: 'za2', empId: 'z2', month, label: 'Travel grant', type: 'add', amount: 800, taxable: false },
    { id: 'za3', empId: 'z2', month, label: 'Advance', type: 'ded', amount: 1200, taxable: true },
    { id: 'za4', empId: 'ex1', month, label: 'Penalty', type: 'ded', amount: 300, taxable: true },
  ];
  return { employees, attendance, visits, adjustments };
}

function injectIntoPrototype(Pr, extra) {
  extra.employees.forEach(e => {
    const o = Object.assign({}, e);
    delete o.id;
    Pr.D.emp[e.id] = o;
  });
  Object.keys(extra.attendance).forEach(k => {
    Pr.D.att[k] = extra.attendance[k];
  });
  extra.visits.forEach(v => {
    const o = Object.assign({}, v);
    delete o.id;
    Pr.D.vis[v.id] = o;
  });
  extra.adjustments.forEach(a => {
    const o = Object.assign({}, a);
    delete o.id;
    Pr.D.adj[a.id] = o;
  });
}

const VARIANTS = [
  {},
  { commPro: true },
  { otBase: 'basic', sickPaid: false, lateDeduct: false },
  { insBaseMode: 'basic', siteTaxable: true, reimbTaxable: true },
  { insBaseMode: 'basicother', graceTimes: 1, grace: 5, stdHours: 7 },
  { workWeek: [0, 1, 2, 3, 4, 6], holidays: '2026-11-15\n2026-12-03\n2027-01-07', perDiem: 300, siteGC: 1.6 },
];
const DATES = ['2026-11-13', '2026-11-30', '2026-12-01', '2026-12-20', '2027-01-09'];

test('the example-team port produces the same records as the prototype seed', { skip: !HAVE_PROTOTYPE && 'prototype not on disk' }, () => {
  for (const today of DATES) {
    const Pr = oracle.load(today);
    Pr.seedExamples();
    const ours = buildExampleTeam(today, {});
    const strip = o => {
      const x = JSON.parse(JSON.stringify(o));
      ['key', 'example', 'empKey', 'empId', 'email', 'mgr', 'mgrKey', 'desc', 'month'].forEach(k => delete x[k]);
      return x;
    };
    const map = { emp: 'emp', vis: 'vis', exp: 'exp', trn: 'trn', cand: 'cand', ast: 'ast', perf: 'perf', frm: 'frm' };
    Object.keys(map).forEach(col => {
      ours[col].forEach(r => {
        const theirs = Pr.D[map[col]][r.key];
        assert.ok(theirs, `${today} ${col} ${r.key} exists in the prototype`);
        assert.deepEqual(strip(r), strip(theirs), `${today} ${col} ${r.key}`);
        if (r.empKey) assert.equal(r.empKey, theirs.empId, `${today} ${col} ${r.key} employee`);
      });
      assert.equal(ours[col].length, Object.keys(Pr.D[map[col]]).length, `${today} ${col} count`);
    });
    ours.att.forEach(a => assert.deepEqual(a.days, Pr.D.att[a.key].days, `${today} attendance ${a.key}`));
    ours.tgt.forEach(g => assert.equal(g.pct, Pr.D.tgt[g.key].pct));
  }
});

test('calcPay equals the prototype for every employee, date and setting branch', { skip: !HAVE_PROTOTYPE && 'prototype not on disk' }, () => {
  let compared = 0;
  for (const today of DATES) {
    const month = today.slice(0, 7);
    for (const cfg of VARIANTS) {
      for (const withEdges of [false, true]) {
        const Pr = oracle.load(today);
        Pr.seedExamples();
        if (Object.keys(cfg).length) Pr.saveCfg(cfg);
        const extra = withEdges ? edgeCases(month) : { employees: [], attendance: {}, visits: [], adjustments: [] };
        if (withEdges) injectIntoPrototype(Pr, extra);
        const theirs = Pr.empsIn(month).map(e => Pr.calcPay(Object.assign({ id: e.id }, e), month));
        // Our engine from the PROTOTYPE's data (isolates the calculation)... tax/net excluded from
        // this comparison (NUM_KEYS_NO_TAX, see its definition above): the prototype reflects the
        // tax model this overhaul intentionally supersedes, so it is no longer an authority on tax.
        const engA = P.createEngine(oracle.engineData(Pr, today));
        assertRowsEqual(engA.empsIn(month).map(e => engA.calcPay(e, month)), theirs, `${today} ${JSON.stringify(cfg)} edges=${withEdges} (prototype data)`, NUM_KEYS_NO_TAX);
        // ...and from OUR example-team port (the seeder end to end).
        const engB = P.createEngine(ourData(today, cfg, extra));
        assertRowsEqual(engB.empsIn(month).map(e => engB.calcPay(e, month)), theirs, `${today} ${JSON.stringify(cfg)} edges=${withEdges} (our seeder)`, NUM_KEYS_NO_TAX);
        // ERP journal: identical lines, and balanced. Income tax payable is stripped from both sides
        // first (same reason as NUM_KEYS_NO_TAX above - see stripTaxLine).
        const jA = engA.erpJournal(month, theirs, 'draft', 'x');
        const jP = Pr.erpJournal(month);
        // HR Portal D9: our engine itemizes absence/late/manual-adjustment deductions into three
        // lines (same credit account, g.sal) instead of the prototype's one combined line - a
        // deliberate, required change, not a drift. Merged back into the prototype's shape here so
        // this still verifies every OTHER line matches exactly.
        assert.deepEqual(stripTaxLine(mergeDeductionLines(jA.lines)), stripTaxLine(JSON.parse(JSON.stringify(jP.lines)).map(({ account, ...l }) => l)), 'ERP journal lines');
        assert.deepEqual(jA.employees, JSON.parse(JSON.stringify(jP.employees)), 'ERP journal employees');
        const dr = jA.lines.reduce((a, l) => a + l.debit, 0);
        const cr = jA.lines.reduce((a, l) => a + l.credit, 0);
        assert.ok(Math.abs(dr - cr) < 0.05, `journal balances (${dr} vs ${cr})`);
        compared += theirs.length;
      }
    }
  }
  assert.ok(compared > 300, `compared ${compared} payroll rows`);
});

test('documents, training and leave entitlement equal the prototype', { skip: !HAVE_PROTOTYPE && 'prototype not on disk' }, () => {
  for (const today of DATES) {
    const Pr = oracle.load(today);
    Pr.seedExamples();
    const eng = P.createEngine(oracle.engineData(Pr, today));
    eng.emps().forEach(e => {
      P.DOCS.forEach(d => assert.equal(eng.docSt(e, d), Pr.docSt(e, d), `${today} ${e.code} ${d.k}`));
      eng.cfg.req.forEach(rq => assert.equal(eng.trnStatus(e, rq).s, Pr.trnStatus(e, rq).s, `${today} ${e.code} ${rq.n}`));
      ['2026', '2027'].forEach(y => assert.equal(eng.leaveEnt(e, y), Pr.leaveEnt(e, y), `${today} ${e.code} entitlement ${y}`));
    });
    // HR Income Tax Overhaul (8 Dec 2026): no taxAnnual-vs-prototype comparison here any more - the
    // prototype's taxAnnual implements the flat-exemption, single-schedule model this overhaul
    // intentionally replaces with six income-dependent progressive groups, so the two are expected
    // to disagree. Tax correctness is now verified against hand-computed brackets in this file's
    // dedicated income-tax tests, never against the prototype.
  }
});

test('leaveEnt prorates for a mid-year departure symmetrically with a mid-year hire, never the full annualDays for a partial year', () => {
  const eng = P.createEngine({ cfg: {}, today: '2026-11-30', employees: [] });
  // Employed the whole year: full 21 days.
  assert.equal(eng.leaveEnt({ hire: '2020-01-01' }, '2026'), 21);
  // Hired mid-year, still employed: existing proration, unaffected by this fix.
  assert.equal(eng.leaveEnt({ hire: '2026-07-01' }, '2026'), Math.round((21 * 184) / 365));
  // Employed the whole prior history, but leaves mid-year: 181 days (Jan 1 - Jun 30 inclusive).
  assert.equal(eng.leaveEnt({ hire: '2020-01-01', end: '2026-06-30' }, '2026'), Math.round((21 * 181) / 365));
  // Hired AND departs within the same year: 184 days (Mar 1 - Aug 31 inclusive).
  assert.equal(eng.leaveEnt({ hire: '2026-03-01', end: '2026-08-31' }, '2026'), Math.round((21 * 184) / 365));
  // Left before this year even began: zero entitlement for this year, not the full amount.
  assert.equal(eng.leaveEnt({ hire: '2020-01-01', end: '2025-06-01' }, '2026'), 0);
  // Not yet hired this year (unaffected by this fix, pre-existing behaviour).
  assert.equal(eng.leaveEnt({ hire: '2027-01-01' }, '2026'), 0);
});

test('November 2026 register: the engine reproduces the prototype register (committed snapshot)', () => {
  const today = '2026-11-30';
  const month = '2026-11';
  const eng = P.createEngine(ourData(today, {}));
  const rows = eng.empsIn(month).map(e => eng.calcPay(e, month));
  const shaped = rows.map(r => {
    const o = { code: r.code, t: r.t, tgt: r.tgt };
    NUM_KEYS.forEach(k => {
      o[k] = P.r2(r[k]);
    });
    return o;
  });
  if (HAVE_PROTOTYPE) {
    const Pr = oracle.load(today);
    Pr.seedExamples();
    const theirs = Pr.empsIn(month).map(e => Pr.calcPay(Object.assign({ id: e.id }, e), month));
    assertRowsEqual(rows, theirs, 'November register vs prototype');
    if (process.env.UPDATE_HR_SNAPSHOT === '1' || !fs.existsSync(SNAPSHOT)) {
      fs.mkdirSync(path.dirname(SNAPSHOT), { recursive: true });
      fs.writeFileSync(SNAPSHOT, `${JSON.stringify({ today, month, rows: shaped }, null, 2)}\n`);
    }
  }
  const snap = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8'));
  assert.deepEqual(shaped, snap.rows);
  // Spot figures a reviewer can check on the prototype's November register.
  const net = Object.fromEntries(rows.map(r => [r.code, Math.round(r.net)]));
  assert.equal(Object.keys(net).length, 6);
});

// Bug report (Nov 2026 QA, issue 2.5): "payroll tax appears to annualize part-month salary,
// possibly understating tax for mid-month joiners". The engine's method (annualize this month's
// ACTUAL taxable pay x12, run it through the annual brackets, divide by 12) is the standard
// monthly-withholding-by-annualization method; changing IT is a tax-policy decision that needs the
// accountant's sign-off (see the UI copy in views-pay.tsx: "should be confirmed with your
// accountant"), not something to alter unverified. These tests do NOT change that formula - they
// pin its current, verified-by-hand behavior with concrete figures so a future change is caught,
// and they make the part-month behavior the bug report flagged explicit and checkable. No database
// and no prototype file needed, so these always run.
//
// HR Income Tax Overhaul (8 Dec 2026): the flat 20,000 EGP `exemption` no longer exists - Group A's
// own 0% band (0-40,000/yr) is the allowance now - and the annual figure is rounded down to the
// nearest 10 EGP before bracket selection. Every figure below is recomputed under the new rules;
// none of the proration/annualization MECHANISM these tests pin down has changed.
test('income tax: full month baseline matches hand-computed bracket math', () => {
  // basic=30000, full month (30/30 days employed), uninsured to isolate the tax math.
  // annual = 30000*12 = 360000 (no exemption, already a multiple of 10) -> Group A ->
  // 0 + 1500 + 2250 + 26000 + 36000 = 65750/yr.
  const eng = P.createEngine({
    cfg: { martyrsFundPct: 0 }, today: '2026-11-30',
    employees: [{ id: 'a', code: 'A', hire: '2025-01-01', basic: 30000, insured: false }],
  });
  const r = eng.calcPay(eng.empsIn('2026-11')[0], '2026-11');
  assert.equal(eng.taxAnnual(360000), 65750);
  assert.ok(Math.abs(r.tax - 65750 / 12) < 1e-6, `tax ${r.tax}`);
  assert.ok(Math.abs(r.net - (30000 - 65750 / 12)) < 1e-6, `net ${r.net}`);
});

test('income tax: mid-month joiner annualizes the prorated salary, not the full-rate salary', () => {
  // Joins 16 Nov (November has 30 days) -> employed days 16..30 = 15 of 30 -> f = 0.5.
  // fixed = 30000*0.5 = 15000; the engine annualizes THIS prorated figure (15000*12=180000), not
  // the employee's true full-rate annual pay (30000*12=360000) - exactly the behavior the bug
  // report describes. annual = 180000 (no exemption, Group A) -> 0+1500+2250+22000 = 25750/yr.
  const eng = P.createEngine({
    cfg: { martyrsFundPct: 0 }, today: '2026-11-30',
    employees: [{ id: 'a', code: 'A', hire: '2026-11-16', basic: 30000, insured: false }],
  });
  const r = eng.calcPay(eng.empsIn('2026-11')[0], '2026-11');
  assert.ok(Math.abs(r.fixed - 15000) < 1e-6, `fixed ${r.fixed}`);
  assert.equal(eng.taxAnnual(180000), 25750);
  assert.ok(Math.abs(r.tax - 25750 / 12) < 1e-6, `tax ${r.tax}`);
  assert.ok(Math.abs(r.net - (15000 - 25750 / 12)) < 1e-6, `net ${r.net}`);
});

test('income tax: mid-month leaver prorates and annualizes the same way', () => {
  // Leaves 20 Nov -> employed days 1..20 = 20 of 30 -> f = 2/3. basic=60000 -> fixed = 40000.
  // annual = 40000*12 = 480000 (no exemption, Group A) -> 0+1500+2250+26000+45000+20000=94750/yr.
  const eng = P.createEngine({
    cfg: { martyrsFundPct: 0 }, today: '2026-11-30',
    employees: [{ id: 'a', code: 'A', hire: '2025-01-01', end: '2026-11-20', basic: 60000, insured: false }],
  });
  const r = eng.calcPay(eng.empsIn('2026-11')[0], '2026-11');
  assert.ok(Math.abs(r.fixed - 40000) < 1e-6, `fixed ${r.fixed}`);
  assert.equal(eng.taxAnnual(480000), 94750);
  assert.ok(Math.abs(r.tax - 94750 / 12) < 1e-6, `tax ${r.tax}`);
  assert.ok(Math.abs(r.net - (40000 - 94750 / 12)) < 1e-6, `net ${r.net}`);
});

test('HR Portal D4: income tax method setting - the November 2026 reference payroll\'s own worked example (Yasser, joined 15 Nov, basic 20000)', () => {
  // DEFAULTS as found: 30-day month, insurance 11%/18.75%, ceiling 16700 (unaffected by the Income
  // Tax Overhaul). Joined 15 Nov -> employed days 15..30 = 16 of 30 -> f = 16/30.
  // HR Income Tax Overhaul (8 Dec 2026): both tax figures below are recomputed under the new
  // six-group, no-exemption, 10-EGP-rounded rules (insurance is untouched by this change).
  const eng = P.createEngine({
    cfg: {}, today: '2026-11-30',
    employees: [{ id: 'a', code: 'A', hire: '2026-11-15', basic: 20000 }],
  });
  const r = eng.calcPay(eng.empsIn('2026-11')[0], '2026-11');
  assert.ok(Math.abs(r.insEmp - 980) < 1, `insurance ${r.insEmp} (expected ~980, prorated ceiling)`);
  assert.ok(Math.abs(r.taxProrated - 1083.17) < 1, `taxProrated ${r.taxProrated} (expected ~1,083.17)`);
  assert.ok(Math.abs(r.taxFullMonthEquivalent - 1501.72) < 1, `taxFullMonthEquivalent ${r.taxFullMonthEquivalent} (expected ~1,501.72)`);
  // Default method is 'prorated' - unchanged behavior until the accountant confirms otherwise.
  assert.ok(Math.abs(r.tax - r.taxProrated) < 1e-9);
});

test('HR Portal D4: switching the taxMethod setting to fullMonthEquivalent changes which figure is charged', () => {
  const eng = P.createEngine({
    cfg: { taxMethod: 'fullMonthEquivalent' }, today: '2026-11-30',
    employees: [{ id: 'a', code: 'A', hire: '2026-11-15', basic: 20000 }],
  });
  const r = eng.calcPay(eng.empsIn('2026-11')[0], '2026-11');
  assert.ok(Math.abs(r.tax - r.taxFullMonthEquivalent) < 1e-9);
  assert.ok(Math.abs(r.tax - 1501.72) < 1);
});

test('HR Portal D5: insurance proration is a setting - on (default) matches the verified reference payroll; off charges the full month even for a partial-month joiner', () => {
  const base = { id: 'a', code: 'A', hire: '2026-11-15', basic: 20000 };
  const on = P.createEngine({ cfg: {}, today: '2026-11-30', employees: [base] });
  const off = P.createEngine({ cfg: { insProrate: false }, today: '2026-11-30', employees: [base] });
  const rOn = on.calcPay(on.empsIn('2026-11')[0], '2026-11');
  const rOff = off.calcPay(off.empsIn('2026-11')[0], '2026-11');
  assert.ok(Math.abs(rOn.insEmp - 980) < 1, `prorated insurance ${rOn.insEmp}`);
  assert.ok(Math.abs(rOff.insEmp - 1837) < 1, `full-month insurance ${rOff.insEmp} (16700 ceiling x 11%, unprorated)`);
});

test('Martyrs Fund: 0.05% of GROSS wages by default, for every employee (insured or not), deducted from net pay only', () => {
  // basic 20000 + transport 1000, full month; 10 OT hours; an uninsured colleague is levied too.
  const emp = { id: 'a', code: 'A', hire: '2025-01-01', basic: 20000, transport: 1000, insured: true };
  const unins = { id: 'b', code: 'B', hire: '2025-01-01', basic: 8000, insured: false };
  const on = P.createEngine({ cfg: {}, today: '2026-11-30', employees: [emp, unins] });
  const off = P.createEngine({ cfg: { martyrsFundPct: 0 }, today: '2026-11-30', employees: [emp, unins] });
  assert.equal(P.DEFAULTS.martyrsFundPct, 0.05);
  const [rOn, uOn] = on.empsIn('2026-11').map(e => on.calcPay(e, '2026-11'));
  const [rOff, uOff] = off.empsIn('2026-11').map(e => off.calcPay(e, '2026-11'));
  assert.equal(rOn.martyrsBase, 21000, 'gross wages, not the insurance base');
  assert.ok(Math.abs(rOn.martyrsAmt - 10.5) < 1e-9, `21000 x 0.05% = 10.50, got ${rOn.martyrsAmt}`);
  assert.ok(Math.abs(uOn.martyrsAmt - 4) < 1e-9, `uninsured 8000 x 0.05% = 4.00, got ${uOn.martyrsAmt}`);
  assert.equal(rOff.martyrsAmt, 0);
  assert.ok(Math.abs(rOff.net - rOn.net - rOn.martyrsAmt) < 1e-6, 'the levy reduces net pay by exactly its own amount');
  assert.equal(rOn.tax, rOff.tax, 'income tax unchanged');
  assert.equal(rOn.insEmp, rOff.insEmp, 'social insurance unchanged');
  assert.equal(uOn.net, uOff.net - 4);
});

test('HR Portal D6: the ERP journal still balances once a Martyrs Fund rate is configured (its own payable line, not absorbed into net)', () => {
  const employees = [
    { id: 'a', code: 'A', hire: '2025-01-01', basic: 20000, insured: true },
    { id: 'b', code: 'B', hire: '2026-11-15', basic: 30000, transport: 1000, insured: true },
  ];
  const eng = P.createEngine({ cfg: {}, today: '2026-11-30', employees });
  const rows = eng.empsIn('2026-11').map(e => eng.calcPay(e, '2026-11'));
  assert.ok(rows.some(r => r.martyrsAmt > 0), 'at least one row actually carries the levy');
  const j = eng.erpJournal('2026-11', rows, 'draft', '2026-11-30');
  const dr = j.lines.reduce((s, l) => s + l.debit, 0);
  const cr = j.lines.reduce((s, l) => s + l.credit, 0);
  assert.ok(Math.abs(dr - cr) < 0.01, `journal balances (debit ${dr} vs credit ${cr})`);
  const martyrsLine = j.lines.find(l => l.memo === 'Martyrs Fund payable');
  assert.ok(martyrsLine && martyrsLine.credit > 0);
});

// HR Income Tax Overhaul (8 Dec 2026): this test's original premise (sub-cent precision one cent
// into a bracket) is no longer meaningful - every annual income is now floored to the nearest 10
// EGP (c.incomeTax.roundToNearest) before any bracket math runs, so taxAnnual(40000.01) rounds
// DOWN to 40000 first and reports 0, not a fraction of a cent of tax. Rewritten to test what the
// new rules actually guarantee: Group A's own bracket boundaries are still inclusive to the lower
// bracket (using multiples of 10 so rounding never interferes with the assertion).
test('taxAnnual: Group A bracket boundaries are inclusive to the lower bracket, no double-counting', () => {
  const eng = P.createEngine({ cfg: {}, today: '2026-11-30', employees: [] });
  assert.equal(eng.taxAnnual(0), 0);
  assert.equal(eng.taxAnnual(40000), 0, 'exactly at the 0% ceiling');
  assert.equal(eng.taxAnnual(40010), 1, 'ten EGP into the 10% bracket (the smallest step the rounding rule allows)');
  assert.equal(eng.taxAnnual(55000), 1500, 'exactly at the 10% ceiling');
  assert.equal(eng.taxAnnual(70000), 1500 + 2250, 'exactly at the 15% ceiling');
  assert.equal(eng.taxAnnual(200000), 1500 + 2250 + 26000, 'exactly at the 20% ceiling');
  assert.equal(eng.taxAnnual(400000), 1500 + 2250 + 26000 + 45000, 'exactly at the 22.5% ceiling');
});

// HR Income Tax Overhaul (8 Dec 2026): there is no longer a separate flat "exemption" - Group A's
// OWN 0% band (0 to 40,000/yr) is the allowance now, and it is reached by ordinary bracket math,
// never a subtraction. Rewritten from the old "at or below the exemption" test to the equivalent
// concept under the new rules, and extended to show the mandatory rounding step is what actually
// decides the boundary (40,008 rounds down to 40,000 and still pays zero).
test('income tax: annual income within Group A\'s own 0% band pays zero tax, including after rounding', () => {
  const employees = [{ id: 'a', code: 'A', hire: '2025-01-01', basic: 3000, insured: false }];
  const eng = P.createEngine({ cfg: { martyrsFundPct: 0 }, today: '2026-11-30', employees });
  const r = eng.calcPay(eng.empsIn('2026-11')[0], '2026-11');
  assert.equal(eng.taxAnnual(36000), 0, 'basic 3000/mo -> annual 36000, inside the 0% band');
  assert.equal(r.tax, 0);
  assert.ok(Math.abs(r.net - 3000) < 1e-6, `net ${r.net}`);
  // 3,334/mo -> annual 40,008 -> rounds DOWN to 40,000 -> still exactly the 0% ceiling -> zero tax.
  const rounds = P.createEngine({ cfg: { martyrsFundPct: 0 }, today: '2026-11-30', employees: [{ id: 'a', code: 'A', hire: '2025-01-01', basic: 3334, insured: false }] });
  assert.equal(rounds.taxAnnual(40008), 0, 'rounds down to 40000 before bracket selection, still zero');
});

test('income tax: the group schedules are read from config, never hardcoded', () => {
  // basic=30000/month, full month, uninsured -> annual 360000, Group A. Default Group A's first
  // bracket is 0% up to 40000, so some of this income is untaxed. Overriding that bracket's RATE in
  // config (0% -> 5%) must change the resulting tax by exactly the overridden bracket's own share -
  // proving the engine reads c.incomeTax.groups, never a literal copy of the schedule.
  const employees = [{ id: 'a', code: 'A', hire: '2025-01-01', basic: 30000, insured: false }];
  const withDefault = P.createEngine({ cfg: { martyrsFundPct: 0 }, today: '2026-11-30', employees });
  const rDefault = withDefault.calcPay(withDefault.empsIn('2026-11')[0], '2026-11');
  assert.equal(rDefault.tax, 65750 / 12);
  const custom = JSON.parse(JSON.stringify(P.DEFAULTS.incomeTax));
  custom.groups[0].brackets[0][1] = 5; // Group A's 0-40000 band: 0% -> 5%.
  const withCustom = P.createEngine({ cfg: { martyrsFundPct: 0, incomeTax: custom }, today: '2026-11-30', employees });
  const rCustom = withCustom.calcPay(withCustom.empsIn('2026-11')[0], '2026-11');
  // The extra tax is exactly 40000 * 5% = 2000/yr more than the default.
  assert.ok(Math.abs(withCustom.taxAnnual(360000) - (65750 + 2000)) < 1e-6);
  assert.ok(Math.abs(rCustom.tax - rDefault.tax - 2000 / 12) < 1e-6, `custom tax ${rCustom.tax} vs default ${rDefault.tax}`);
});

test('commission rules: PRO RATA by default (50% achieved pays 50%), capped at 150%; the old rule (full at 100%, nothing below) when set', () => {
  const emp = { id: 'a', code: 'A', hire: '2025-01-01', basic: 10000, commission: 4000 };
  const pro = P.createEngine({ cfg: {}, today: '2026-11-30', employees: [emp], targets: { 'a_2026-11': 50 } });
  assert.equal(P.DEFAULTS.commPro, true);
  assert.equal(pro.commPaid(emp, '2026-11'), 2000, '50% of the target pays 50% of the commission');
  assert.equal(P.createEngine({ cfg: {}, today: '2026-11-30', employees: [emp], targets: { 'a_2026-11': 0 } }).commPaid(emp, '2026-11'), 0);
  assert.equal(P.createEngine({ cfg: {}, today: '2026-11-30', employees: [emp], targets: {} }).commPaid(emp, '2026-11'), 0, 'no target entered: nothing yet');
  const r = pro.calcPay(pro.empsIn('2026-11')[0], '2026-11');
  assert.equal(r.comm, 2000, 'the payslip carries it');
  const base = { cfg: { commPro: false }, today: '2026-11-30', employees: [emp], targets: { 'a_2026-11': 80 } };
  let eng = P.createEngine(base);
  assert.equal(eng.commPaid(base.employees[0], '2026-11'), 0);
  eng = P.createEngine(Object.assign({}, base, { targets: { 'a_2026-11': 100 } }));
  assert.equal(eng.commPaid(base.employees[0], '2026-11'), 4000);
  eng = P.createEngine(Object.assign({}, base, { cfg: { commPro: true }, targets: { 'a_2026-11': 180 } }));
  assert.equal(eng.commPaid(base.employees[0], '2026-11'), 6000);
  eng = P.createEngine(Object.assign({}, base, { targets: {} }));
  assert.equal(eng.commPaid(base.employees[0], '2026-11'), 0, 'no target entered = 0');
});

// HR Salary & Budget Overhaul (6 Dec 2026, Part 1) - the mandatory Yasser test case from the
// supplied specification, resolved: the spec's own worked arithmetic (gross up the WHOLE period's
// actual taxable earnings - fixed pay and the one-time commission together - by 30/16, then
// annualize that) was reviewed against the engine's existing, already-built, already-client-
// communicated `taxFullMonthEquivalent` formula and REJECTED by the business (6 Dec 2026): it
// re-scales a one-time commission as if it recurred every month, which is exactly what the spec's
// OWN "additional mandatory test" (below) says the engine must never do. The authoritative formula
// is, and remains, the existing one: annualize the employee's TRUE recurring monthly gross, add
// THIS period's actual variable earnings unscaled, then prorate the resulting tax by days employed.
// HR Income Tax Overhaul (8 Dec 2026): the point of this test - that the engine's real formula
// (annualize the true recurring gross, add this period's actual variable pay unscaled) disagrees
// with the spec's rejected gross-up formula (scale the WHOLE period's pay, one-time items
// included, up to a full month) - is unrelated to and unaffected by the exemption/rounding/group
// change, and is preserved exactly. Only the intermediate and final tax figures are recomputed:
// neither formula subtracts an "exemption" any more, and both now round their annual figure down
// to the nearest 10 EGP before bracket selection (isolating the comparison to the ONE thing this
// test is actually about: gross-up method, not these unrelated rule changes).
test('Mandatory test case (HR Salary & Budget Overhaul spec): Yasser - real taxable earnings for 16 days ~12,167 (fixed 10,666.67 + commission 1,500), full-month-equivalent tax is 1,902.22, NOT the rejected gross-up formula\'s 2,059.72', () => {
  const eng = P.createEngine({
    cfg: { taxMethod: 'fullMonthEquivalent' }, today: '2026-11-30',
    employees: [{ id: 'a', code: 'A', hire: '2026-11-15', basic: 12000, transport: 4000, incentive: 3000, other: 1000, commission: 3000, insured: false }],
    targets: { 'a_2026-11': 50 }, // commPro default: 50% of target pays 50% of the 3,000 commission = 1,500.
  });
  const r = eng.calcPay(eng.empsIn('2026-11')[0], '2026-11');
  assert.ok(Math.abs(r.t.emp - 16) < 1e-9, `employed days ${r.t.emp} (expected 16 of 30)`);
  assert.ok(Math.abs(r.comm - 1500) < 1e-6, `commission ${r.comm}`);
  const periodTaxableEarnings = r.fixed + r.comm; // taxM with no absence/late/OT/insurance (uninsured here).
  assert.ok(Math.abs(periodTaxableEarnings - 12166.67) < 1, `period taxable earnings ${periodTaxableEarnings} (the spec's "12,167")`);

  // The REJECTED gross-up arithmetic, computed here only to prove it is NOT what the engine
  // produces (no exemption on either side any more - isolating the gross-up-method difference).
  const rejectedMonthlyEquivalent = (periodTaxableEarnings / 16) * 30;
  const rejectedAnnual = rejectedMonthlyEquivalent * 12;
  const rejectedTax = (eng.taxAnnual(rejectedAnnual) / 12) * (16 / 30);
  assert.ok(Math.abs(rejectedTax - 2059.72) < 1, `the rejected gross-up formula gives ${rejectedTax} (~2,059.72) - confirmed, and confirmed NOT applied below`);

  // What the engine actually charges: true recurring monthly gross (20,000) + this period's ACTUAL
  // commission unscaled (1,500) = 21,500/month -> annual 258,000 (Group A, no exemption) ->
  // bracket tax 42,800/yr -> 3,566.67/mo -> x 16/30 = 1,902.22 for the period.
  assert.ok(Math.abs(r.tax - 1902.22) < 1, `tax actually applied ${r.tax} (expected 1,902.22, not the rejected formula's 2,059.72)`);
  assert.ok(Math.abs(r.tax - rejectedTax) > 100, 'the two formulas must visibly disagree - this is the point of the test');

  // Traceability (requirement 4): every figure that went into the applied tax must be inspectable.
  assert.equal(r.taxTrace.method, 'fullMonthEquivalent');
  assert.equal(r.taxTrace.incomeGroup, 'A');
  assert.ok(Math.abs(r.taxTrace.roundedAnnualIncome - 258000) < 1e-6);
  assert.ok(Math.abs(r.taxTrace.annualTaxableIncome - 258000) < 1);
  assert.ok(Math.abs(r.taxTrace.periodTax - r.tax) < 1e-9, 'taxTrace.periodTax must equal the figure actually charged');
  const sumOfBracketTax = r.taxTrace.brackets.reduce((s, b) => s + b.tax, 0);
  assert.ok(Math.abs(sumOfBracketTax - r.taxTrace.annualTax) < 1e-6, 'the bracket breakdown must sum to the annual tax exactly - no silent drift');
  r.taxTrace.brackets.forEach(b => {
    assert.ok(Number.isFinite(b.taxableAmount) && b.taxableAmount >= 0, 'every bracket slice is a finite, non-negative amount');
    assert.ok(Math.abs(b.tax - (b.taxableAmount * b.rate) / 100) < 1e-9, 'each bracket\'s tax is its own taxable amount x its own rate');
  });
});

// The spec's own "additional mandatory test": 12,167 EGP as a FULL MONTH's taxable salary (not 16
// days of it) must not be annualized as though it were partial-period earnings - f = 1 means no
// proration anywhere, and both methods must agree exactly (there is nothing to gross up or down).
test('Mandatory test case: 12,167 EGP as a FULL MONTH salary is never confused with 12,167 EGP of partial-period earnings', () => {
  const eng = P.createEngine({
    cfg: {}, today: '2026-11-30',
    employees: [{ id: 'a', code: 'A', hire: '2025-01-01', basic: 12167, insured: false }], // full month, f = 1.
  });
  const r = eng.calcPay(eng.empsIn('2026-11')[0], '2026-11');
  assert.equal(r.t.emp, 30, 'employed the full month');
  assert.ok(Math.abs(r.fixed - 12167) < 1e-6, 'no proration at all for a full-month employee');
  // At f = 1 the prorated and full-month-equivalent methods are mathematically identical - annualizing
  // "the actual period earnings" and annualizing "the true recurring rate" are the same number when
  // the period IS the whole month. This is the formula-level guarantee behind the spec's warning.
  assert.ok(Math.abs(r.taxProrated - r.taxFullMonthEquivalent) < 1e-6, `taxProrated ${r.taxProrated} must equal taxFullMonthEquivalent ${r.taxFullMonthEquivalent} at f=1`);
  // annual = 12167*12 = 146,004 (no exemption), rounds down to 146,000 -> Group A ->
  // 0+1500+2250+(146000-70000)*20%=15,200 -> total 18,950/yr.
  assert.equal(eng.taxAnnual(146004), 18950, 'sanity-checked by hand against the real bracket table');
  assert.ok(Math.abs(r.tax - 18950 / 12) < 1, `tax ${r.tax}`);
});

// HR Income Tax Overhaul (8 Dec 2026): no single group's schedule has 7 brackets any more (the old
// universal schedule did), so this test is redirected to the new low-level `cascadeTax` utility -
// the one mechanical bracket-cascade implementation shared by every group, the engine's own
// taxAnnualDetail, and the Settings tax-preview endpoint - exercised directly against an explicit,
// synthetic multi-bracket array, independent of which (or how many) groups exist today.
test('cascadeTax: the per-bracket trace reconciles exactly with its own total for a value spanning every bracket', () => {
  const brackets = [[40000, 0], [55000, 10], [70000, 15], [200000, 20], [400000, 22.5], [1200000, 25], [null, 27.5]];
  const x = 1500000; // spans every one of these 7 brackets, including the open-ended top one.
  const detail = P.cascadeTax(x, brackets);
  assert.equal(detail.brackets.length, brackets.length, 'every bracket is crossed and reported, including the open-ended top one');
  assert.equal(detail.brackets.at(-1).to, null, 'the open-ended top bracket reports to: null, never Infinity (not JSON-safe)');
  const reconciled = detail.brackets.reduce((s, b) => s + b.taxableAmount, 0);
  assert.ok(Math.abs(reconciled - x) < 1e-6, 'the bracket slices must sum back to the full taxable income');
  const total = detail.brackets.reduce((s, b) => s + b.tax, 0);
  assert.ok(Math.abs(total - detail.total) < 1e-9, 'the bracket breakdown must sum to the reported total exactly');
});

// The engine's own taxAnnualDetail (round -> select group -> cascade) must reconcile the same way
// for an income landing in each of the six configured groups, not only a synthetic array.
test('taxAnnualDetail: the per-bracket trace reconciles for an income in every configured income group', () => {
  const eng = P.createEngine({ cfg: {}, today: '2026-11-30', employees: [] });
  const samples = { A: 500000, B: 650000, C: 750000, D: 850000, E: 1000000, F: 1300000 };
  Object.entries(samples).forEach(([group, x]) => {
    const detail = eng.taxAnnualDetail(x);
    assert.equal(detail.incomeGroup, group, `income ${x} should select group ${group}`);
    assert.ok(Math.abs(detail.total - eng.taxAnnual(x)) < 1e-9, 'taxAnnual must remain a thin wrapper over taxAnnualDetail - one calculation, not two');
    assert.equal(detail.brackets.at(-1).to, null, 'the open-ended top bracket of the selected group reports to: null');
    const reconciled = detail.brackets.reduce((s, b) => s + b.taxableAmount, 0);
    assert.ok(Math.abs(reconciled - detail.roundedTaxableIncome) < 1e-6, `group ${group}: bracket slices must sum back to the rounded taxable income`);
  });
});

/* =================================================================================================
 * HR Income Tax Overhaul (8 Dec 2026) - plan section 8 test matrix (approved implementation plan,
 * "peaceful-dancing-pixel"): rounding (A), income-group boundaries (B), progressive totals checked
 * against independently hand-verified figures (C). Configuration validation (D) lives in
 * incomeTaxConfig.test.js (hrCore.js#validateSettings, not the calculation engine); full payroll
 * integration including the closed-run immutability check (E) lives in hrPortal.test.js, next to
 * the other DB-backed close/reopen/rulesVersion coverage.
 * ===============================================================================================*/

test('income tax rounding (plan 8.A): annual income floors to the nearest configured step, exactly once, before any bracket math', () => {
  assert.equal(P.roundAnnualIncome(123456, 10), 123450);
  assert.equal(P.roundAnnualIncome(123450, 10), 123450, 'already a multiple of the step: unchanged');
  assert.equal(P.roundAnnualIncome(9, 10), 0);
  assert.equal(P.roundAnnualIncome(0, 10), 0);
  assert.equal(P.roundAnnualIncome(599999.99, 10), 599990);
  // A different configured step rounds differently - proving the step itself is configurable, not
  // a literal 10 baked into the rounding function.
  assert.equal(P.roundAnnualIncome(123456, 100), 123400);
  // incomeTaxDetail applies the configured c.incomeTax.roundToNearest, not a hardcoded 10.
  const cfg100 = { roundToNearest: 100, groups: P.DEFAULTS.incomeTax.groups };
  assert.equal(P.incomeTaxDetail(123456, cfg100).roundedTaxableIncome, 123400);
});

test('income group selection (plan 8.B): boundary-inclusive-upper at every one of the five group thresholds', () => {
  const eng = P.createEngine({ cfg: {}, today: '2026-11-30', employees: [] });
  const thresholds = [[600000, 'A', 'B'], [700000, 'B', 'C'], [800000, 'C', 'D'], [900000, 'D', 'E'], [1200000, 'E', 'F']];
  thresholds.forEach(([t, below, atAndAbove]) => {
    assert.equal(eng.taxAnnualDetail(t - 10).incomeGroup, below, `${t - 10} (just below ${t}) -> group ${below}`);
    assert.equal(eng.taxAnnualDetail(t).incomeGroup, atAndAbove, `${t} (exactly at the threshold) -> group ${atAndAbove}, not ${below}`);
    assert.equal(eng.taxAnnualDetail(t + 10).incomeGroup, atAndAbove, `${t + 10} (just above ${t}) -> group ${atAndAbove}`);
  });
  // The last group (F) is the open-ended catch-all: nothing is ever "above" it.
  assert.equal(eng.taxAnnualDetail(50000000).incomeGroup, 'F');
});

// Every row below was independently hand-verified against the supplied Section 3 tables (see the
// approved plan's "Tax table verification" section): each group's bracket schedule applied
// progressively (marginal, never flat), using the group's OWN income-group-selection boundary
// (boundary-inclusive-upper, confirmed) and the mandatory 10-EGP rounding. Two of the originally
// supplied reference figures (700,000 EGP under the label "Group C, 163,000" and 900,000 EGP under
// "Group E, 90,000") could not be reconciled with the marginal bracket math under any boundary
// convention and are documented, not forced to match, per the explicit instruction in the spec:
// "If any supplied reference values conflict with the mathematically calculated results, document
// the discrepancy rather than changing the formula to force a match." The values used here
// (156,500 and 215,000) are this engine's own, shown-working computation - see the plan file.
test('progressive annual tax (plan 8.C): hand-verified totals for a representative income in every group', () => {
  const eng = P.createEngine({ cfg: {}, today: '2026-11-30', employees: [] });
  const cases = [
    ['A', 500000, 99750], // 0+1,500+2,250+26,000+45,000+25,000 (worked example in the approved plan)
    ['B', 600000, 128750],
    ['C', 700000, 156500], // documented discrepancy vs. the supplied 163,000 - see comment above
    ['D', 800000, 185000],
    ['E', 900000, 215000], // documented discrepancy vs. the supplied 90,000 - see comment above
    ['F', 1200000, 300000],
    ['F', 1300000, 327500],
  ];
  cases.forEach(([group, income, expected]) => {
    const detail = eng.taxAnnualDetail(income);
    assert.equal(detail.incomeGroup, group, `${income} should select group ${group}`);
    assert.equal(detail.total, expected, `${income} (group ${group}): expected annual tax ${expected}`);
  });
});

/* ---------- rules dated from payroll month 2026-12: 30-day month and taxed site allowance ---------- */
const FIXED = { id: 'a', code: 'A', hire: '2025-01-01', basic: 29200, transport: 4000, incentive: 4000 };
/** One employee's row for `month`, with the config that month's dated defaults give. */
function monthRow(month, emp = {}, { cfg = {}, days, visits, adjustments } = {}) {
  const e = { ...FIXED, ...emp };
  const eng = P.createEngine({
    cfg, month, today: `${month}-01`, employees: [e], visits, adjustments,
    attendance: days ? { [`a_${month}`]: { days } } : {},
  });
  return eng.calcPay(eng.empById('a'), month);
}
const close = (a, b, label) => assert.ok(Math.abs(a - b) < 0.005, `${label || ''} ${a} != ${b}`);
const allDays = s => Object.fromEntries(Array.from({ length: 31 }, (_, i) => [P.pad(i + 1), { s }]));

test('dated defaults: merged from 2026-12, unchanged without a month or before it, and a stored value wins', () => {
  assert.deepEqual(P.config({}), P.config({}, '2026-11'));
  assert.deepEqual([P.config({}).skipDay31, P.config({}).siteTaxable, P.config({}).perDiemTaxable], [false, false, true]);
  ['2026-12', '2027-03'].forEach(m => {
    const c = P.config({}, m);
    assert.deepEqual([c.skipDay31, c.siteTaxable, c.perDiemTaxable], [true, true, false], m);
  });
  const stored = P.config({ skipDay31: false, siteTaxable: false, perDiemTaxable: true }, '2026-12');
  assert.deepEqual([stored.skipDay31, stored.siteTaxable, stored.perDiemTaxable], [false, false, true]);
  assert.ok(Object.isFrozen(P.DATED_DEFAULTS) && Object.isFrozen(P.DATED_DEFAULTS[0].values));
});

test('part month from December 2026: the 31st is never an extra paid day; February and November as before', () => {
  const r = monthRow('2026-12', { hire: '2026-12-20' });
  assert.deepEqual([r.payDays, r.partMonth, r.t.emp], [11, true, 12]);
  close(r.fixed, 13640);
  close(r.basic, 10706.67);
  close(r.transport, 1466.67);
  close(r.incentive, 1466.67);
  // Law 148 art. 115: no insurance for a month joined after the 1st.
  close(r.insEmp, 0);
  // Annualized by days with the 20,000 exemption (see annualizedTax.test.js).
  close(r.tax, 2485.69);
  close(r.net, 11147.49);
  close(monthRow('2026-12', { hire: '2026-12-20', end: '2026-12-30' }).net, 11147.49);
  [
    ['2026-12', { end: '2026-12-19' }, 19], ['2026-12', { hire: '2026-12-02' }, 29], ['2026-12', { end: '2026-12-30' }, 30],
    ['2026-12', {}, 30], ['2026-12', { hire: '2026-12-31' }, 1], ['2027-02', { hire: '2027-02-15' }, 14],
    ['2027-02', {}, 30], ['2026-11', { hire: '2026-11-15' }, 16], ['2026-10', { hire: '2026-10-20' }, 12],
  ].forEach(([m, emp, days]) => {
    const x = monthRow(m, emp);
    assert.equal(x.payDays, days, `${m} ${JSON.stringify(emp)}`);
    close(x.fixed, (37200 * days) / 30, `${m} ${JSON.stringify(emp)}`);
  });
});

test('absence and the 31st: not deducted when that day is not paid; never more than the paid days', () => {
  const day31 = { 31: { s: 'A' } };
  const part = monthRow('2026-12', { hire: '2026-12-20' }, { days: day31 });
  assert.deepEqual([part.t.absent, part.unpaidDays, part.absDed], [1, 0, 0]);
  const only31 = monthRow('2026-12', { hire: '2026-12-31' }, { days: day31 });
  assert.equal(only31.fixed - only31.absDed, 0);
  assert.equal(monthRow('2026-12', {}, { days: day31 }).unpaidDays, 1, 'a full month still deducts it');
  [['2026-12', {}], ['2026-12', { hire: '2026-12-20' }], ['2026-12', { hire: '2026-12-31' }], ['2026-12', { end: '2026-12-19', basic: 29201 }], ['2027-02', { hire: '2027-02-15' }]].forEach(([m, emp]) => {
    const x = monthRow(m, emp, { days: allDays('A') });
    assert.equal(x.fixed - x.absDed, 0, `${m} ${JSON.stringify(emp)}`);
    assert.equal(x.unpaidDays, x.payDays);
  });
  // Unchanged by design: a full February has 28 days on a 30-day basis, so 2 days' pay remains.
  const feb = monthRow('2027-02', {}, { days: allDays('A') });
  assert.deepEqual([feb.unpaidDays, feb.fixed - feb.absDed], [28, 2480]);
});

test('November 2026 figures do not change: same as the engine without a month', () => {
  const days = { ...allDays('P'), 16: { s: 'A' } };
  const visits = [{ id: 'v', empId: 'a', status: 'Done', city: 'Aswan', date: '2026-11-22', days: 3 }];
  const emp = { hire: '2026-11-15' };
  const dated = monthRow('2026-11', emp, { days, visits });
  const eng = P.createEngine({ cfg: {}, today: '2026-11-01', employees: [{ ...FIXED, ...emp }], visits, attendance: { 'a_2026-11': { days } } });
  assert.deepEqual(dated, eng.calcPay(eng.empById('a'), '2026-11'));
  assert.equal(dated.siteTaxed, 0);
});

test('December site pay: the extra daily wage is taxed, the per diem and reimbursements are not', () => {
  const visits = [
    { id: 'v1', empId: 'a', status: 'Done', city: 'Aswan', date: '2026-12-22', days: 3, transport: 500 },
    { id: 'v2', empId: 'a', status: 'Done', city: 'Cairo', date: '2026-12-25', days: 1 },
  ];
  const r = monthRow('2026-12', {}, { visits });
  assert.deepEqual([r.siteAllow, r.sitePd, r.site, r.siteTaxed], [6200, 750, 6950, 6200]);
  close(r.taxTrace.periodTaxableEarnings, 43400);
  assert.equal(monthRow('2026-12', {}, { visits, cfg: { siteTaxable: false } }).siteTaxed, 0);
  assert.equal(monthRow('2026-12', {}, { visits, cfg: { perDiemTaxable: true } }).siteTaxed, 6950);
});

test('taxTrace components add up to the taxable earnings, for both tax methods', () => {
  ['prorated', 'fullMonthEquivalent'].forEach(taxMethod => {
    const r = monthRow('2026-12', { hire: '2026-12-02', commission: 1000 }, {
      cfg: { taxMethod, reimbTaxable: true },
      days: { 10: { s: 'A' }, 13: { s: 'P', in: '10:00', out: '20:00' } },
      visits: [{ id: 'v', empId: 'a', status: 'Done', city: 'Aswan', date: '2026-12-22', days: 2, meals: 90 }],
      adjustments: [{ empId: 'a', month: '2026-12', type: 'add', taxable: true, amount: 300 }, { empId: 'a', month: '2026-12', type: 'add', taxable: false, amount: 700 }],
    });
    const c = r.taxTrace.components;
    assert.deepEqual(Object.keys(c), ['fixed', 'absence', 'late', 'overtime', 'commission', 'additions', 'site', 'reimbursements']);
    assert.ok(c.absence < 0 && c.late < 0 && c.overtime > 0);
    assert.deepEqual([c.additions, c.site, c.reimbursements], [300, r.siteAllow, 90]);
    close(Object.values(c).reduce((a, b) => a + b, 0), r.taxTrace.periodTaxableEarnings, taxMethod);
  });
});
