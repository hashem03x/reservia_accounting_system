'use strict';

// Reservia HR Portal - the payroll engine (HR Portal Developer Spec section 6).
//
// A line-for-line port of the reference prototype's calculation layer (Reservia_HR_Portal.html:
// dayInfo, calcPay, visitParts, taxAnnual, commPaid, leaveEnt, docSt, trnStatus, erpJournal). The
// spec makes that prototype the acceptance target ("port it with unit tests on every branch"), so
// nothing here is a policy decision of the developer: every rate is a setting (section 5) with the
// prototype's defaults, and every rule is the prototype's. test/hr/payrollEngine.test.js runs the
// prototype's own code next to this module and requires identical figures.
//
// Pure: no database, no clock. The caller passes the data for the month and `today` (YYYY-MM-DD,
// Cairo date) - "today" matters because a blank working day only counts as unrecorded once it has
// passed, and document/training expiry is measured from it.

const SI = require('./socialInsurance');

/* ---------- date helpers (same semantics as the prototype) ---------- */
const pad = n => (n < 10 ? '0' : '') + n;
const ymd = d => {
  const x = new Date(d);
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
};
const r1 = n => Math.round((n || 0) * 10) / 10;
const r2 = n => Math.round((n || 0) * 100) / 100;
const MN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function daysIn(m) {
  const p = m.split('-');
  return new Date(+p[0], +p[1], 0).getDate();
}
function mLabel(m) {
  const p = m.split('-');
  return `${MN[+p[1] - 1]} ${p[0]}`;
}
function mAdd(m, k) {
  const p = m.split('-');
  const d = new Date(+p[0], +p[1] - 1 + k, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}
function dAdd(s, k) {
  const d = new Date(`${s}T00:00:00`);
  d.setDate(d.getDate() + k);
  return ymd(d);
}
function diffDays(a, b) {
  return Math.round((new Date(`${a}T00:00:00`) - new Date(`${b}T00:00:00`)) / 864e5);
}
function addMonthsTo(s, k) {
  const d = new Date(`${s}T00:00:00`);
  const day = d.getDate();
  d.setMonth(d.getMonth() + k);
  if (d.getDate() !== day) d.setDate(0);
  return ymd(d);
}
function mins(t) {
  if (!t) return null;
  const p = String(t).split(':');
  return +p[0] * 60 + (+p[1] || 0);
}
const dow = date => new Date(`${date}T00:00:00`).getDay();

/* ---------- defaults: the prototype's DEF (all editable in Settings) ---------- */
const DEFAULTS = Object.freeze({
  stdHours: 8, breakH: 1, shiftStart: '09:00', grace: 15, graceTimes: 3, lateDeduct: true, annualDays: 21,
  workWeek: [0, 1, 2, 3, 4],
  otDay: 1.35, otNight: 1.7, otFri: 2.0, otSat: 1.5, otHol: 3.0, nightFrom: 22, nightTo: 6, otBase: 'gross',
  siteGC: 1.5, siteOut: 2.0, perDiem: 250,
  insEmp: 11, insEr: 18.75, insMin: 2700, insMax: 16700,
  // Owner social insurance (HR.pdf "owner insurance and tax in HR portal payroll", 1 Dec 2026): Law 148
  // of 2019 art. 2 puts managers and owners of an LLC in the second category - they pay the whole
  // contribution themselves (art. 19 21% + art. 70 4% = 25%, configurable, to be confirmed by NOSI) on
  // their insurable income; the company pays nothing on top. The owner minimum / maximum insurable
  // income are NOT confirmed: null = no limit (never the employee floor / ceiling). The deductible
  // switch decides whether the owner's insurance reduces the salary-tax base (assumed yes).
  ownerInsRate: 25, ownerInsMin: null, ownerInsMax: null, ownerInsTaxDeductible: true,
  // HR Portal D5: on (today's existing behavior, matching the verified November 2026 reference
  // payroll) prorates the insurance base by the employed fraction of the month; off charges the
  // full month's insurance even for a partial month.
  insProrate: true,
  // From 2026-12 this replaces insProrate (socialInsurance.js): 'statutory' | 'prorate' | 'full'.
  insPartMonth: 'statutory',
  // Income tax method. 'prorated' annualizes the already-prorated month; 'fullMonthEquivalent'
  // annualizes the full-month fixed base and prorates the tax; 'annualizedDays' (the rule from
  // 2026-12, see DATED_DEFAULTS) annualizes what was actually earned by the days paid. All three
  // are always computed (calcPay: taxProrated / taxFullMonthEquivalent / taxAnnualizedDays).
  taxMethod: 'prorated',
  // Martyrs and Veterans of War Fund (30 Nov 2026, confirmed by the business): 0.05% of each
  // employee's GROSS wages, deducted from net pay (so it reduces Salaries payable) and posted to its
  // own payable account. A NEW key (the D6 `martyrsPct` key, 0 = off, was saved with every Settings
  // save, so a changed default there would never reach months whose stored settings say 0); the old
  // key is ignored.
  martyrsFundPct: 0.05,
  // Egyptian income tax (HR Income Tax Overhaul, 8 Dec 2026): the official rules are SIX complete
  // bracket schedules ("income groups"), selected by the employee's own TOTAL annual net income -
  // not one universal schedule with a flat personal exemption, which is what this file had before
  // (and which is WRONG against the official tables: a flat exemption on top of a single schedule
  // double-counts the allowance the official Group A schedule's own 0% band already provides, and
  // never reduces to a smaller allowance for someone whose income is high enough to lose it, the way
  // the real law does by dropping the low-rate brackets entirely once total income crosses each
  // group's threshold). There is deliberately no shared/derived master table across groups - each
  // group is its OWN independent, self-contained bracket array (the exact shape the engine already
  // used for the old single schedule) so a future law change to one group's thresholds, bracket
  // count or rates needs a Settings edit, never a code change. `roundToNearest`: annual income is
  // floored to this unit (the official rule: "تقريب... لأقرب عشرة جنيهات أقل") exactly once, before
  // group selection and before the bracket cascade - see roundAnnualIncome/selectIncomeGroup below.
  // Boundary convention (confirmed by the business, 8 Dec 2026): an income exactly ON a group's
  // `maxAnnual` belongs to the NEXT (upper) group, not this one - selectIncomeGroup uses a strict
  // `<` comparison for exactly this reason. From payroll month 2026-12 the owner's rule replaces this
  // (and turns the 20,000 exemption below on): see DATED_DEFAULTS.
  //
  // CORRECTION, Payroll Specialist review (22 Dec 2026): the 8 Dec reasoning above does not survive
  // independent verification. The Egyptian Tax Authority's own published guidance (eta.gov.eg/ar/
  // node/1382, "كيف يتم احتساب ضريبة المرتبات والأجور حالياً"), confirmed by several independent
  // professional sources (Andersen Egypt, a-h-g.net, ab-accountants.com), states the annual
  // personal exemption (EGP 20,000 under Law 7/2024, up from 15,000) is deducted from gross annual
  // income BEFORE the bracket table is applied - a step that is DISTINCT from, and additional to,
  // Group A's own 0-40,000 zero-rate band (so roughly the first EGP 60,000/yr is tax-free for a
  // Group-A earner, not 40,000). This is a different mechanism from the group-cliff system: the
  // cliffs (which group's bracket array applies, selected by 600k/700k/800k/900k/1.2M thresholds)
  // ARE correctly modelled by the six self-contained group arrays below and were NOT the problem -
  // worked examples hand-verified against this file's own Group A-F bracket arrays (see
  // test/hr/incomeTaxConfig.test.js "personalExemptionAnnual" section) reconcile with the general
  // shape professional sources describe: the exemption is subtracted FIRST, the group thresholds
  // are evaluated on that already-exempted net figure, and the exemption keeps applying even once
  // the cliff has eliminated the lower brackets. The 8 Dec change should
  // not have removed the flat exemption - it should have kept it ALONGSIDE the (correct) group
  // selection. `personalExemptionAnnual` below restores it, but ONLY as an opt-in: existing/
  // historical payroll must never change figures retroactively, and this has not been confirmed in
  // the official Gazette text itself (only secondary/professional sources), so it ships OFF (0) and
  // must be turned on deliberately by MD/HR/Finance in Settings once an accountant signs off.
  incomeTax: {
    roundToNearest: 10,
    // Flat annual personal exemption (EGP), subtracted from the raw annual taxable income BEFORE
    // rounding, group selection and the bracket cascade (see incomeTaxDetail below) - the same
    // point in the pipeline for every group, so it keeps applying even for an income high enough to
    // lose Group A's own 0% band under the cliff rule, exactly as the researched sources describe.
    // 0 = OFF (default): every existing stored Settings document and every closed/historical
    // payroll month lacks this key entirely, so `cfg.personalExemptionAnnual` reads as 0/undefined
    // and the calculation is BYTE-FOR-BYTE identical to before this key existed. A positive value
    // only takes effect once an accountant explicitly sets it in Settings for a future month -
    // following the same "0 = off until Finance sets a rate" convention already used by
    // `martyrsFundPct` in this same file.
    personalExemptionAnnual: 0,
    groups: [
      { id: 'A', maxAnnual: 600000, brackets: [[40000, 0], [55000, 10], [70000, 15], [200000, 20], [400000, 22.5], [null, 25]] },
      { id: 'B', maxAnnual: 700000, brackets: [[55000, 10], [70000, 15], [200000, 20], [400000, 22.5], [null, 25]] },
      { id: 'C', maxAnnual: 800000, brackets: [[70000, 15], [200000, 20], [400000, 22.5], [null, 25]] },
      { id: 'D', maxAnnual: 900000, brackets: [[200000, 20], [400000, 22.5], [null, 25]] },
      { id: 'E', maxAnnual: 1200000, brackets: [[400000, 22.5], [null, 25]] },
      { id: 'F', maxAnnual: null, brackets: [[1200000, 25], [null, 27.5]] },
    ],
  },
  // Commission (1 Dec 2026, business decision): paid PRO RATA to the target achieved - 50% achieved
  // pays 50% of the contract commission, capped at 150%. The old rule (in full at 100%, nothing
  // below) stays selectable in Settings (commPro: false).
  // skipDay31 and perDiemTaxable change from 2026-12 (DATED_DEFAULTS below). perDiemTaxable true = the
  // per diem follows siteTaxable.
  skipDay31: false, perDiemTaxable: true,
  siteTaxable: false, sickPaid: true, insBaseMode: 'all', commPro: true, reimbTaxable: false,
  // Signatory names print on payslips and the register; the real names are entered in Settings.
  hrName: 'HR Officer', mdName: 'Managing Director', erpName: '', erpUrl: '', erpCo: 'RIES', erpAuto: false,
  // ERP account mapping (HR > ERP link): each key holds {account, category} database references
  // chosen from the real Chart of Accounts / Expense Categories (services/hr/hrGlMapping.js). No
  // account is assumed: every key starts unmapped. (The prototype's placeholder codes 5100-2340
  // were never accounts of the platform's chart.) martyrsPay (HR Portal D6): the Martyrs Fund
  // deduction's own payable - without it the journal would not balance once a rate is set.
  gl: { sal: null, allow: null, ot: null, site: null, reimb: null, insEr: null, insPay: null, taxPay: null, net: null, martyrsPay: null },
  holidays: '2026-10-06\n2027-01-07\n2027-01-25\n2027-04-25\n2027-05-01\n2027-06-30\n2027-07-23',
  cities: [
    { n: 'Cairo', z: 'Greater Cairo' }, { n: 'Giza', z: 'Greater Cairo' }, { n: 'Qalyubia', z: 'Greater Cairo' },
    // F39: Sharqia/10th of Ramadan/Matrouh were missing from this list entirely, so a site visit
    // there had no zone to compute its allowance from. Zone placement is a judgment call (no
    // source table gave it); flagged for HR/MD to confirm, not treated as settled:
    // - 10th of Ramadan: an industrial satellite city ~45 min from Cairo, grouped with Greater
    //   Cairo the way most Cairo-based companies' travel policies already treat it.
    { n: '10th of Ramadan', z: 'Greater Cairo' },
    { n: 'Alexandria', z: 'Delta and North Coast' }, { n: 'Tanta', z: 'Delta and North Coast' }, { n: 'Mansoura', z: 'Delta and North Coast' },
    // - Sharqia: a Delta governorate, grouped with Tanta/Mansoura.
    // - Matrouh: the north-west coast, grouped with Alexandria (same coastal zone).
    { n: 'Sharqia', z: 'Delta and North Coast' }, { n: 'Matrouh', z: 'Delta and North Coast' },
    { n: 'Ismailia', z: 'Canal' }, { n: 'Suez', z: 'Canal' }, { n: 'Port Said', z: 'Canal' },
    { n: 'Fayoum', z: 'Upper Egypt near' }, { n: 'Beni Suef', z: 'Upper Egypt near' },
    { n: 'Minya', z: 'Upper Egypt' }, { n: 'Assiut', z: 'Upper Egypt' }, { n: 'Luxor', z: 'Upper Egypt' }, { n: 'Aswan', z: 'Upper Egypt' },
    { n: 'Hurghada', z: 'Red Sea and Sinai' }, { n: 'Sharm El-Sheikh', z: 'Red Sea and Sinai' }, { n: 'Remote desert site', z: 'Remote' },
  ],
  req: [
    { n: 'HSE induction', m: 12, d: 'all' }, { n: 'Fire safety', m: 12, d: 'all' },
    { n: 'First aid', m: 24, d: 'Technical' }, { n: 'Working at height', m: 12, d: 'Technical' }, { n: 'Electrical and LV safety', m: 12, d: 'Technical' },
  ],
});

/* ---------- reference lists (the prototype's constants) ---------- */
const DEPTS = ['Management', 'Admin', 'Sales', 'Technical', 'Commercial', 'Finance', 'Marketing', 'Operations'];
const EMP_STATUS = ['Active', 'Probation', 'Left'];
const EMP_TYPE = ['Full time', 'Contract', 'Part time', 'Intern'];
const PAY_METHODS = ['Bank transfer', 'Cash', 'Cheque'];
const DOCS = [
  { k: 'cv', n: 'CV', s: 'CV' }, { k: 'edu', n: 'Education certificate', s: 'Edu' }, { k: 'idc', n: 'National ID copy', s: 'ID' },
  { k: 'photo', n: 'Personal photo', s: 'Photo' }, { k: 'mil', n: 'Military service status', s: 'Mil' }, { k: 'crim', n: 'Criminal record certificate', s: 'Rec' },
  { k: 'med', n: 'Medical fitness certificate', s: 'Med', exp: 1 }, { k: 'ref', n: 'Reference check', s: 'Ref' },
  { k: 'offer', n: 'Signed offer letter', s: 'Offer' }, { k: 'contract', n: 'Signed employment contract (4 copies)', s: 'Contract' },
  { k: 'nda', n: 'Confidentiality undertaking', s: 'NDA' }, { k: 'si', n: 'Social insurance registration', s: 'SI' },
  { k: 'bank', n: 'Payroll payment form', s: 'Pay' }, { k: 'hse', n: 'HSE induction signed', s: 'HSE' },
  { k: 'asset', n: 'Asset handover receipt', s: 'Asset' }, { k: 'lic', n: 'Professional licence or syndicate card', s: 'Licence', exp: 1 },
  { k: 'nrea', n: 'NREA or vendor training certificates', s: 'NREA' }, { k: 'prev', n: 'Previous employer letter and last payslip', s: 'Prev' },
  { k: 'addr', n: 'Proof of address and emergency contacts', s: 'Addr' }, { k: 'dl', n: 'Driving licence copy', s: 'Driving', exp: 1 },
];
const STAGES = ['Applied', 'Screened', 'Interview', 'Offer', 'Documents', 'Hired', 'Rejected'];
const ATT_CODES = ['P', 'V', 'A', 'L', 'S', 'U', 'W', 'H'];
const PURPOSES = ['Site survey', 'Installation', 'Commissioning', 'Maintenance', 'Client meeting', 'Supplier or authority visit', 'Training'];
const VISIT_STATUS = ['Planned', 'Done', 'Cancelled'];
const ASSET_TYPES = ['Laptop', 'Mobile phone', 'SIM line', 'Vehicle', 'PPE set', 'Tools and meters', 'Access card or keys', 'Other'];
const EXPENSE_TYPES = ['Transport (taxi, fuel, parking)', 'Accommodation', 'Meals', 'Client hospitality', 'Supplies and materials', 'Phone and internet', 'Training fee', 'Other'];
const CERT_KINDS = ['Training course', 'Professional certification'];
const LEAVE_TYPES = ['Annual leave', 'Casual leave', 'Sick leave', 'Unpaid leave', 'Maternity leave', 'Paternity leave'];
const OT_KINDS = ['Weekday overtime', 'Friday (statutory rest day)', 'Saturday (company rest day)', 'Official holiday'];
const FORM_STATUS = ['Pending', 'Approved', 'Rejected'];
const LEAVE_CODE = { 'Annual leave': 'L', 'Casual leave': 'L', 'Sick leave': 'S', 'Unpaid leave': 'U', 'Maternity leave': 'L', 'Paternity leave': 'L' };

// Owner decisions that start on a payroll month, so earlier months (even still open) keep their figures:
// the 31st is not an extra paid day; the site allowance is taxed, the per diem is not; salary tax is
// annualized by days paid, with the 20,000 personal exemption, and an income exactly on a group limit
// stays in the lower group ("does not exceed 600,000" / "over 600,000"). `incomeTax` holds only the
// nested keys a rule sets - the brackets always come from the stored or default configuration.
// The social insurance figures come from socialInsurance.RULES.
const OWNER_RULES = Object.freeze({
  '2026-12': Object.freeze({
    skipDay31: true, siteTaxable: true, perDiemTaxable: false, taxMethod: 'annualizedDays',
    incomeTax: Object.freeze({ personalExemptionAnnual: 20000, limitInclusive: true }),
  }),
});
const DATED_DEFAULTS = Object.freeze(
  SI.RULES.map(({ from, ...insurance }) => Object.freeze({ from, values: Object.freeze({ ...OWNER_RULES[from], ...insurance }) }))
);

/** The dated-rule keys in force in `month` (nested ones as `incomeTax.name`), each with the month of its latest rule. */
function datedSince(month) {
  const since = {};
  DATED_DEFAULTS.filter(d => d.from <= month).forEach(d =>
    Object.entries(d.values).forEach(([k, v]) => {
      (k === 'incomeTax' ? Object.keys(v).map(n => `incomeTax.${n}`) : [k]).forEach(key => {
        since[key] = d.from;
      });
    })
  );
  return since;
}
const datedKeys = month => Object.keys(datedSince(month));

/**
 * How HrSettings.chosen records that a user set a dated key: the bare key under the first rule
 * (2026-12), `key@YYYY-MM` under a later one. A choice stands until a newer rule for that key starts.
 */
const choiceTag = (key, month) => {
  const from = datedSince(month)[key];
  return from === DATED_DEFAULTS[0].from ? key : `${key}@${from}`;
};
function choiceStands(chosen, key, month) {
  const from = datedSince(month)[key];
  return (chosen || []).some(entry => {
    const [name, tag = DATED_DEFAULTS[0].from] = entry.split('@');
    return name === key && tag >= from;
  });
}

/** Settings merged over the defaults (the prototype's C()), for payroll month `month` when given; a stored value wins. */
function config(stored, month) {
  const dated = month ? DATED_DEFAULTS.filter(d => d.from <= month).map(d => d.values) : [];
  const out = Object.assign({}, DEFAULTS, ...dated, stored || {});
  const taxRules = Object.assign({}, ...dated.map(d => d.incomeTax));
  if (Object.keys(taxRules).length) {
    const own = stored && stored.incomeTax;
    const incomeTax = { ...(own || DEFAULTS.incomeTax) };
    Object.entries(taxRules).forEach(([k, v]) => {
      if (!own || own[k] === undefined) incomeTax[k] = v;
    });
    out.incomeTax = incomeTax;
  }
  return out;
}

/**
 * Egyptian income tax (HR Income Tax Overhaul, 8 Dec 2026), the three building blocks - each a
 * pure, independently testable function, deliberately kept separate from each other:
 *
 *  - cascadeTax: the marginal bracket cascade over ONE already-chosen bracket array. No rounding,
 *    no group selection - exactly what taxAnnualDetail always did, just with the brackets passed
 *    in rather than closed over, so it can be exercised directly against any bracket array (a
 *    group's own, a hypothetical one in the Settings preview, or a test fixture).
 *  - roundAnnualIncome: the official rounding rule, floor to the nearest `step` (default 10 EGP),
 *    applied to a RAW annual income - never to an already-adjusted or per-bracket figure.
 *  - selectIncomeGroup: which of the configured income groups applies to a (rounded) annual
 *    income. By default (months before 2026-12) a group's own `maxAnnual` belongs to the NEXT group
 *    (strict `<`); with `inclusive` (incomeTax.limitInclusive, on from 2026-12) it stays in this
 *    group. The last group (`maxAnnual: null`) always matches as the catch-all.
 */
function cascadeTax(x, brackets) {
  let prev = 0;
  let total = 0;
  const out = [];
  for (let i = 0; i < brackets.length; i++) {
    const up = brackets[i][0];
    const r = brackets[i][1];
    const hi = up == null ? Infinity : up;
    if (x > prev) {
      const taxableAmount = Math.min(x, hi) - prev;
      const tax = (taxableAmount * r) / 100;
      total += tax;
      out.push({ from: prev, to: up == null ? null : hi, rate: r, taxableAmount, tax });
    }
    prev = hi;
    if (x <= hi) break;
  }
  return { taxableIncome: x, brackets: out, total };
}
function roundAnnualIncome(x, step) {
  const s = step > 0 ? step : 10;
  return Math.floor((x || 0) / s) * s;
}
function selectIncomeGroup(roundedAnnualIncome, groups, inclusive) {
  for (const g of groups) {
    if (g.maxAnnual == null || roundedAnnualIncome < g.maxAnnual || (inclusive && roundedAnnualIncome === g.maxAnnual)) return g;
  }
  return groups[groups.length - 1];
}
/** The whole pipeline for one raw annual income: [exempt] -> round -> select group -> cascade.
 * Used by both the engine's own taxAnnualDetail (below) and the Settings tax-preview endpoint, so
 * preview and the real payroll calculation can never disagree.
 *
 * Payroll Specialist review (22 Dec 2026): the only new step is the personal-exemption subtraction
 * - round/select/cascade are untouched (still the exact same pure functions, same call order).
 * `cfg.personalExemptionAnnual` defaults to 0 (see DEFAULTS.incomeTax above), and when it is 0 or
 * absent `netOfExemption` is `rawAnnualIncome` ITSELF (not `Math.max(0, rawAnnualIncome - 0)`,
 * which would also clamp a negative input to zero and change behavior nobody asked to change) -
 * so every existing Settings document and every historical payroll month computes exactly the same
 * number as before this key existed. Only a positive, explicitly-configured exemption changes
 * anything, and then it is subtracted once, before rounding/group-selection/cascade, so it applies
 * identically regardless of which group the (now smaller) net income lands in - including a group
 * whose cliff has eliminated the lower brackets, matching the researched sources (see the
 * DEFAULTS.incomeTax comment above for citations). Floored at 0: income cannot go tax-negative.
 *
 * `thresholdTestBasis` (HR follow-up, 23 Dec 2026): the one point the 22 Dec review flagged as
 * genuinely unsettled by secondary sources - whether the 600k/700k/800k/900k/1.2M group cliffs are
 * meant to be evaluated on income BEFORE or AFTER the exemption is subtracted. Rather than silently
 * picking one, it's an explicit, auditable setting: 'AFTER_EXEMPTION' (default - preserves exactly
 * what this file already did before this setting existed: group selection on the same rounded,
 * already-exempted figure the cascade itself taxes) or 'BEFORE_EXEMPTION' (group selection on the
 * raw rounded income, cascade still taxes the net-of-exemption figure - only WHICH bracket array
 * applies changes, never the amount the brackets are applied to). Absent/anything else defaults to
 * 'AFTER_EXEMPTION', so every settings document saved before this key existed is unaffected. */
function incomeTaxDetail(rawAnnualIncome, incomeTaxCfg) {
  const cfg = incomeTaxCfg || DEFAULTS.incomeTax;
  const exemption = typeof cfg.personalExemptionAnnual === 'number' && cfg.personalExemptionAnnual > 0 ? cfg.personalExemptionAnnual : 0;
  const netOfExemption = exemption > 0 ? Math.max(0, (rawAnnualIncome || 0) - exemption) : rawAnnualIncome;
  const rounded = roundAnnualIncome(netOfExemption, cfg.roundToNearest);
  const thresholdTestBasis = cfg.thresholdTestBasis === 'BEFORE_EXEMPTION' ? 'BEFORE_EXEMPTION' : 'AFTER_EXEMPTION';
  const roundedForGroupTest = thresholdTestBasis === 'BEFORE_EXEMPTION' ? roundAnnualIncome(rawAnnualIncome || 0, cfg.roundToNearest) : rounded;
  const group = selectIncomeGroup(roundedForGroupTest, cfg.groups, cfg.limitInclusive === true);
  const detail = cascadeTax(rounded, group.brackets);
  return {
    taxableIncome: rawAnnualIncome, personalExemptionApplied: exemption, netOfPersonalExemption: netOfExemption,
    roundedTaxableIncome: rounded, thresholdTestBasis, incomeGroup: group.id, brackets: detail.brackets, total: detail.total,
  };
}

/**
 * Builds the engine for one data snapshot.
 * data: { cfg, month (payroll month, for dated defaults), today, employees[], attendance{ `${empId}_${month}`: { days: { DD: {s,in,out,n} }, appr } },
 *         targets{ `${empId}_${month}`: pct }, visits[], expenses[], adjustments[], forms[], trainings[] }
 * Every record carries `id` (string); employees carry the prototype's field names.
 */
function createEngine(data) {
  const c = config(data.cfg, data.month);
  const TODAY = data.today;
  const employees = data.employees || [];
  const att = data.attendance || {};
  const tgts = data.targets || {};
  const visits = data.visits || [];
  const expenses = data.expenses || [];
  const adjustments = data.adjustments || [];
  const forms = data.forms || [];
  const trainings = data.trainings || [];
  const empIndex = new Map(employees.map(e => [String(e.id), e]));

  function hols() {
    const s = {};
    String(c.holidays || '').split(/[\s,;]+/).forEach(x => {
      if (/^\d{4}-\d{2}-\d{2}$/.test(x)) s[x] = 1;
    });
    return s;
  }
  const empById = id => empIndex.get(String(id)) || null;
  const emps = () =>
    employees.slice().sort((a, b) => String(a.code || '').localeCompare(String(b.code || '')) || String(a.name || '').localeCompare(String(b.name || '')));
  const inEmp = (e, date) => (!e.hire || e.hire <= date) && (!e.end || e.end >= date);
  function empsIn(m) {
    const f = `${m}-01`;
    const l = `${m}-${pad(daysIn(m))}`;
    return emps().filter(e => (!e.hire || e.hire <= l) && (!e.end || e.end >= f));
  }
  const grossOf = e => (+e.basic || 0) + (+e.transport || 0) + (+e.incentive || 0) + (+e.other || 0);
  function tgtOf(id, m) {
    const t = tgts[`${id}_${m}`];
    return t != null ? +t : null;
  }
  function commPaid(e, m) {
    const x = +e.commission || 0;
    if (!x) return 0;
    const p = tgtOf(e.id, m);
    if (p == null) return 0;
    if (c.commPro) return x * Math.min(1.5, Math.max(0, p / 100));
    return p >= 100 ? x : 0;
  }
  const expOf = (id, m) =>
    expenses.filter(x => String(x.empId) === String(id) && x.status === 'Approved' && String(x.payMonth || x.date || '').slice(0, 7) === m);
  const attDoc = (id, m) => att[`${id}_${m}`];

  function dayInfo(e, date, H) {
    H = H || hols();
    const w = dow(date);
    const o = { date, dow: w, emp: inEmp(e, date), rest: c.workWeek.indexOf(w) < 0, hol: !!H[date], s: '', in: '', out: '', n: '', worked: 0, ot: 0, otN: 0, sp: 0, spT: '', late: 0, unpaid: 0, present: 0, unrec: false };
    if (!o.emp) return o;
    const doc = attDoc(e.id, date.slice(0, 7));
    const rec = doc && doc.days && doc.days[date.slice(8)];
    if (rec) {
      o.s = rec.s || '';
      o.in = rec.in || '';
      o.out = rec.out || '';
      o.n = rec.n || '';
    }
    const off = o.rest || o.hol;
    o.unrec = !o.s && !off && date < TODAY;
    const a = mins(o.in);
    let b = mins(o.out);
    if (a != null && b != null) {
      if (b <= a) b += 1440;
      o.worked = (b - a) / 60;
      if (o.worked > 5) o.worked -= c.breakH;
      o.worked = Math.max(0, o.worked);
    }
    const special = o.s === 'W' || o.s === 'H' || ((o.s === 'P' || o.s === 'V') && off && o.worked > 0);
    if (special) {
      o.sp = o.worked;
      o.spT = o.s === 'H' || o.hol ? 'hol' : w === 5 ? 'fri' : 'sat';
    } else if ((o.s === 'P' || o.s === 'V') && o.worked > c.stdHours) {
      o.ot = o.worked - c.stdHours;
      const s2 = b - o.ot * 60;
      const e2 = b;
      const nf = c.nightFrom * 60;
      const nt = c.nightTo * 60;
      const ov = (x1, x2, y1, y2) => Math.max(0, Math.min(x2, y2) - Math.max(x1, y1));
      o.otN = (ov(s2, e2, nf, 1440 + nt) + ov(s2, e2, 0, nt) + ov(s2, e2, 1440 + nf, 2880)) / 60;
      o.otN = Math.min(o.otN, o.ot);
    }
    o.unpaid = o.s === 'A' || o.s === 'U' ? 1 : 0;
    o.present = o.s === 'P' || o.s === 'V' || o.s === 'W' || o.s === 'H' ? 1 : 0;
    const a0 = mins(o.in);
    const st = mins(c.shiftStart);
    if (o.s === 'P' && a0 != null && st != null && a0 - st > 0) {
      o.late = a0 - st;
      o.inGrace = a0 - st <= c.grace;
    }
    return o;
  }

  /**
   * HR Income Tax Overhaul (8 Dec 2026): `x` is a RAW annual income (no exemption subtracted - the
   * official groups' own first bracket already is the allowance). Rounds to the nearest
   * `c.incomeTax.roundToNearest`, selects the matching income group (A-F), then cascades through
   * that group's own bracket schedule - see `incomeTaxDetail` above, the single implementation
   * shared with the Settings tax-preview endpoint. Returns the same `{taxableIncome, brackets,
   * total}` shape as before plus two new fields (`roundedTaxableIncome`, `incomeGroup`).
   * `taxAnnual` remains a thin wrapper returning just the number - every existing caller unaffected.
   */
  function taxAnnualDetail(x) {
    return incomeTaxDetail(x, c.incomeTax);
  }
  function taxAnnual(x) {
    return taxAnnualDetail(x).total;
  }
  const visitsOf = (id, m) => visits.filter(v => String(v.empId) === String(id) && v.status === 'Done' && String(v.date || '').slice(0, 7) === m);
  function cityRate(n) {
    return c.cities.filter(x => x.n === n)[0] || { n, z: '' };
  }
  const isGC = city => cityRate(city).z === 'Greater Cairo';

  // Policy: Greater Cairo day = daily wage x 1.5 in total (extra 0.5 day, no meal allowance).
  // Outside Greater Cairo = daily wage x 2 in total (extra 1.0 day) plus the flat meal per diem.
  // A visit day on Friday, Saturday or a holiday pays the higher of the visit extra and the rest-day rate.
  function visitParts(v) {
    const e = empById(v.empId);
    const gross = e ? grossOf(e) : 0;
    const daily = gross / 30;
    const gc = isGC(v.city);
    const H = hols();
    const days = Math.max(1, +v.days || 1);
    let allow = 0;
    let pd = 0;
    for (let i = 0; i < days; i++) {
      const dt = dAdd(v.date, i);
      const dw = dow(dt);
      const extra = (gc ? c.siteGC : c.siteOut) - 1;
      const rest = H[dt] ? c.otHol : dw === 5 ? c.otFri : dw === 6 ? c.otSat : 0;
      allow += daily * Math.max(extra, rest);
      if (!gc && !v.mealsProvided) pd += c.perDiem;
    }
    const tr = +v.transport || 0;
    const ac = +v.accom || 0;
    const ml = +v.meals || 0;
    return { allow, pd, tr, ac, ml, reimb: tr + ac + ml, total: allow + pd + tr + ac + ml, gc, daily };
  }

  function calcPay(e, m) {
    const H = hols();
    const dim = daysIn(m);
    const t = { present: 0, absent: 0, uleave: 0, leave: 0, sick: 0, unrec: 0, emp: 0, otD: 0, otN: 0, otF: 0, otS: 0, otR: 0, otH: 0, late: 0, lateN: 0, graceUsed: 0, restWork: 0 };
    for (let i = 1; i <= dim; i++) {
      const inf = dayInfo(e, `${m}-${pad(i)}`, H);
      if (!inf.emp) continue;
      t.emp++;
      if (inf.present) t.present++;
      if (inf.s === 'A') t.absent++;
      if (inf.s === 'U') t.uleave++;
      if (inf.s === 'L') t.leave++;
      if (inf.s === 'S') t.sick++;
      if (inf.unrec) t.unrec++;
      t.otD += inf.ot - inf.otN;
      t.otN += inf.otN;
      if (inf.spT === 'fri') t.otF += inf.sp;
      if (inf.spT === 'sat') t.otS += inf.sp;
      if (inf.spT === 'hol') t.otH += inf.sp;
      if (inf.late) {
        t.lateN++;
        if (inf.inGrace) {
          t.graceUsed++;
          if (t.graceUsed > c.graceTimes) t.late += inf.late;
        } else t.late += inf.late;
      }
    }
    t.otR = t.otF + t.otS;
    const basic = +e.basic || 0;
    const tr = +e.transport || 0;
    const inc = +e.incentive || 0;
    const oth = +e.other || 0;
    const gross = basic + tr + inc + oth;
    // Part month on a 30-day basis: employed days / 30; every day of the month employed is always 100%,
    // whatever its length. From payroll month 2026-12 (skipDay31, see DATED_DEFAULTS) the 31st is never
    // an extra paid day (joined 20 Dec = 11/30), except when it is the only employed day (1/30). February
    // has no such day: joined 15 Feb = 14/30. f also prorates insurance and the fullMonthEquivalent tax.
    const partMonth = t.emp < dim;
    // Only the 31st can make the calendar count differ from the days numbered 1-30.
    const skipped31 = c.skipDay31 && partMonth && t.emp > 1 && inEmp(e, `${m}-31`) && dim === 31;
    const payDays = partMonth ? Math.min(skipped31 ? t.emp - 1 : t.emp, 30) : 30;
    const f = partMonth ? payDays / 30 : 1;
    const fixed = gross * f;
    const comm = commPaid(e, m);
    let unpaidDays = t.absent + t.uleave + (c.sickPaid ? 0 : t.sick);
    if (c.skipDay31) {
      // A 31st that is not paid is not deducted either, and no more than the paid days can be deducted.
      if (skipped31) {
        const s31 = dayInfo(e, `${m}-31`, H).s;
        if (s31 === 'A' || s31 === 'U' || (s31 === 'S' && !c.sickPaid)) unpaidDays--;
      }
      unpaidDays = Math.min(unpaidDays, payDays);
    }
    // All paid days unpaid: deduct exactly the fixed pay (no floating-point remainder).
    const absDed = c.skipDay31 && unpaidDays === payDays ? fixed : (unpaidDays * gross) / 30;
    const hr = ((c.otBase === 'gross' ? gross : basic) / 30) / c.stdHours;
    const lateDed = c.lateDeduct ? t.late * (gross / 30 / c.stdHours / 60) : 0;
    const otPay = hr * (t.otD * c.otDay + t.otN * c.otNight + t.otF * c.otFri + t.otS * c.otSat + t.otH * c.otHol);
    const vs = visitsOf(e.id, m);
    let site = 0;
    let siteAllow = 0;
    let sitePd = 0;
    let reimb = 0;
    vs.forEach(v => {
      const vp = visitParts(v);
      site += vp.allow + vp.pd;
      siteAllow += vp.allow;
      sitePd += vp.pd;
      reimb += vp.reimb;
    });
    const ex = expOf(e.id, m);
    ex.forEach(x => {
      reimb += +x.amount || 0;
    });
    const adjs = adjustments.filter(a => String(a.empId) === String(e.id) && a.month === m);
    let addTx = 0;
    let addNo = 0;
    let ded = 0;
    const adjAccounts = []; // adjustments with their own account: only the ERP journal reads them
    adjs.forEach(a => {
      const x = +a.amount || 0;
      if (a.account) adjAccounts.push({ account: String(a.account), ...(a.accountKey ? { accountKey: a.accountKey } : {}), type: a.type === 'add' ? 'add' : 'ded', amount: x });
      if (a.type === 'add') {
        if (a.taxable) addTx += x;
        else addNo += x;
      } else ded += x;
    });
    // Insurance category (HR.pdf): 'employee' (default), 'owner' (paid by the person, nothing by the
    // company) or 'none'. Records saved before the category existed read it from the old "insured"
    // tickbox. The calculation itself is socialInsurance.js.
    const insCategory = insuranceCategoryOf(e);
    const owner = insCategory === 'owner';
    const ins = SI.insuranceFor(e, m, c, { category: insCategory, gross, basic, other: oth, f, payDays });
    const { insBase, insEmp, insEr, insOwner, ownerInsRate, insTaxDeduction, insEmpFullMonth, insStatus, insNotDue, insWageSource } = ins;
    // Martyrs and Veterans of War Fund: `martyrsFundPct` (default 0.05%) of the gross wages of the
    // month - fixed pay (already prorated), overtime, commission, site allowances and additions,
    // before any deduction. Every employee, insured or not. Travel reimbursements are refunds of
    // expenses, not wages, so they are not in the base.
    const martyrsBase = fixed + otPay + comm + site + addTx + addNo;
    const martyrsAmt = (martyrsBase * (c.martyrsFundPct || 0)) / 100;
    const siteTaxed = !c.siteTaxable ? 0 : c.perDiemTaxable ? site : siteAllow;
    const reimbTaxed = c.reimbTaxable ? reimb : 0;
    const taxM = fixed - absDed - lateDed + otPay + comm + addTx + siteTaxed + reimbTaxed;
    // What entered taxM, line by line (payslip and payroll detail).
    const components = { fixed, absence: 0 - absDed, late: 0 - lateDed, overtime: otPay, commission: comm, additions: addTx, site: siteTaxed, reimbursements: reimbTaxed };
    // Three tax methods, all always computed so they can be compared; `taxMethod` picks the one
    // charged. 'prorated' and 'fullMonthEquivalent' are the methods for months before 2026-12.
    // `fullBasis` (fullMonthEquivalent only) is the recurring monthly gross with this period's variable
    // earnings added unscaled.
    //
    // 'annualizedDays' (from 2026-12; Egyptian Tax Authority payroll FAQ v4, March 2026, Q15/Q40):
    // annual = what was earned / days paid x 360, tax it, take days paid / 360 of the result. ALL
    // taxable pay earned in the period (overtime, commission, taxable additions, site allowance) is
    // scaled by the days - deliberately, replacing the 6 Dec 2026 decision not to scale one-off items.
    const annualTaxableProrated = Math.max(0, (taxM - insTaxDeduction) * 12);
    const taxProratedDetail = taxAnnualDetail(annualTaxableProrated);
    const taxProrated = taxProratedDetail.total / 12;
    const fullBasis = gross - absDed - lateDed + otPay + comm + addTx + siteTaxed + reimbTaxed;
    const annualTaxableFullMonth = Math.max(0, (fullBasis - insEmpFullMonth) * 12);
    const taxFullMonthEquivalentDetail = taxAnnualDetail(annualTaxableFullMonth);
    const taxFullMonthEquivalent = (taxFullMonthEquivalentDetail.total / 12) * f;
    // Floating point must not push an annual figure just under a multiple of the rounding step
    // (37,200 x 11/30 / 11 x 30 x 12), hence 6 decimals before the floor. No currency rounding.
    const r6 = n => Math.round(n * 1e6) / 1e6;
    const monthlyEquivalent = payDays > 0 ? (Math.max(0, taxM) / payDays) * 30 : 0;
    const annualGross = r6(monthlyEquivalent * 12);
    const annualInsurance = payDays > 0 ? r6((insTaxDeduction / payDays) * 30 * 12) : 0;
    const annualNetOfInsurance = r6(Math.max(0, annualGross - annualInsurance));
    // Personal exemption by eligibility: disability is +50% (Law 10/2018 art. 23), 'none' gets nothing.
    const baseExemption = +c.incomeTax.personalExemptionAnnual || 0;
    const uplift = typeof c.incomeTax.disabilityUpliftPct === 'number' ? c.incomeTax.disabilityUpliftPct : 50;
    const exemption = e.taxExemption === 'none' ? 0 : e.taxExemption === 'disability' ? r6(baseExemption * (1 + uplift / 100)) : baseExemption;
    const taxAnnualizedDaysDetail = incomeTaxDetail(annualNetOfInsurance, { ...c.incomeTax, personalExemptionAnnual: exemption });
    const taxAnnualizedDays = ((taxAnnualizedDaysDetail.total / 12) * payDays) / 30;
    const tax = c.taxMethod === 'annualizedDays' ? taxAnnualizedDays : c.taxMethod === 'fullMonthEquivalent' ? taxFullMonthEquivalent : taxProrated;
    // Full trace of whichever method is actually applied (requirement: HR/Finance must be able to
    // inspect taxable earnings, annualized earnings, the rounded income and selected income group,
    // per-bracket amounts, rate, annual tax, monthly tax and the actual period tax for every
    // payroll calculation).
    // HR follow-up (23 Dec 2026): personalExemptionApplied/netOfPersonalExemption/thresholdTestBasis
    // pass straight through from incomeTaxDetail (payroll detail/payslip must show the exemption
    // transparently, not just the final tax) - zero/absent when the setting is off, exactly like
    // every other field here.
    const taxTrace = c.taxMethod === 'annualizedDays'
      ? { method: 'annualizedDays', periodTaxableEarnings: taxM, insuranceDeducted: insTaxDeduction, workedDays: payDays, monthlyEquivalent, annualGross, annualInsurance, annualTaxableIncome: annualNetOfInsurance, personalExemptionApplied: taxAnnualizedDaysDetail.personalExemptionApplied, netOfPersonalExemption: taxAnnualizedDaysDetail.netOfPersonalExemption, thresholdTestBasis: taxAnnualizedDaysDetail.thresholdTestBasis, roundedAnnualIncome: taxAnnualizedDaysDetail.roundedTaxableIncome, incomeGroup: taxAnnualizedDaysDetail.incomeGroup, brackets: taxAnnualizedDaysDetail.brackets, annualTax: taxAnnualizedDaysDetail.total, monthlyTax: taxAnnualizedDaysDetail.total / 12, periodFraction: payDays / 30, periodTax: taxAnnualizedDays, components }
      : c.taxMethod === 'fullMonthEquivalent'
      ? { method: 'fullMonthEquivalent', periodTaxableEarnings: taxM, recurringMonthlyBasis: fullBasis, insuranceDeducted: insEmpFullMonth, annualTaxableIncome: annualTaxableFullMonth, personalExemptionApplied: taxFullMonthEquivalentDetail.personalExemptionApplied, netOfPersonalExemption: taxFullMonthEquivalentDetail.netOfPersonalExemption, thresholdTestBasis: taxFullMonthEquivalentDetail.thresholdTestBasis, roundedAnnualIncome: taxFullMonthEquivalentDetail.roundedTaxableIncome, incomeGroup: taxFullMonthEquivalentDetail.incomeGroup, brackets: taxFullMonthEquivalentDetail.brackets, annualTax: taxFullMonthEquivalentDetail.total, monthlyTax: taxFullMonthEquivalentDetail.total / 12, periodFraction: f, periodTax: taxFullMonthEquivalent, components }
      : { method: 'prorated', periodTaxableEarnings: taxM, insuranceDeducted: insTaxDeduction, annualTaxableIncome: annualTaxableProrated, personalExemptionApplied: taxProratedDetail.personalExemptionApplied, netOfPersonalExemption: taxProratedDetail.netOfPersonalExemption, thresholdTestBasis: taxProratedDetail.thresholdTestBasis, roundedAnnualIncome: taxProratedDetail.roundedTaxableIncome, incomeGroup: taxProratedDetail.incomeGroup, brackets: taxProratedDetail.brackets, annualTax: taxProratedDetail.total, monthlyTax: taxProratedDetail.total / 12, periodFraction: f, periodTax: taxProrated, components };
    const earn = fixed + otPay + comm + site + reimb + addTx + addNo;
    const net = earn - absDed - lateDed - ded - insEmp - insOwner - martyrsAmt - tax;
    return {
      id: e.id, name: e.name, code: e.code, dept: e.dept, role: e.role, email: e.email || '', t, gross, fixed,
      basic: basic * f, transport: tr * f, incentive: inc * f, other: oth * f, comm, commBase: +e.commission || 0, tgt: tgtOf(e.id, m),
      absDed, unpaidDays, lateDed, hr, otD: t.otD, otN: t.otN, otF: t.otF, otS: t.otS, otR: t.otR, otH: t.otH, otPay, site, reimb,
      payDays, partMonth, siteAllow, sitePd, siteTaxed,
      nVisits: vs.length, nExp: ex.length, addTx, addNo, ded, ...(adjAccounts.length ? { adjAccounts } : {}), insCategory, insBase, insEmp, insEr, insOwner, ownerInsRate: owner ? ownerInsRate : null, insStatus, insNotDue, insWageSource, insNote: insStatus === 'notInsured' ? String(e.insNote).trim() : '', martyrsBase, martyrsAmt, tax, taxProrated, taxFullMonthEquivalent, taxAnnualizedDays, net, earn,
      // Traceability (HR Payroll Overhaul, 6 Dec 2026, requirement 4): `taxTrace` explains the figure
      // actually charged (`tax`); the two `*Detail` objects expose the SAME bracket cascade for the
      // methods that are not applied, so they can always be inspected side by side.
      taxTrace, taxProratedDetail, taxFullMonthEquivalentDetail, taxAnnualizedDaysDetail,
      // Owner and None: employer insurance is 0, so the employer cost is the gross pay.
      cost: earn - 0 + insEr, otHours: t.otD + t.otN + t.otF + t.otS + t.otH,
    };
  }

  const sum = (rows, k) => rows.reduce((a, r) => a + (+r[k] || 0), 0);

  /** Rows frozen on close (the prototype's payclose): every number rounded to 2 dp, `t` kept as is. */
  function freezeRows(rows) {
    return rows.map(r => {
      const o = {};
      Object.keys(r).forEach(k => {
        o[k] = typeof r[k] === 'number' ? r2(r[k]) : r[k];
      });
      o.t = r.t;
      return o;
    });
  }

  /* documents and training status */
  function docSt(e, d) {
    const r = (e.docs || {})[d.k];
    if (!r || r.st === 'pending') return 'miss';
    if (r.st === 'na') return 'na';
    if (d.exp && r.exp) {
      const x = diffDays(r.exp, TODAY);
      if (x < 0) return 'exp';
      if (x <= 60) return 'soon';
    }
    return 'ok';
  }
  function docScore(e) {
    let a = 0;
    let ok = 0;
    DOCS.forEach(d => {
      const s = docSt(e, d);
      if (s === 'na') return;
      a++;
      if (s === 'ok' || s === 'soon') ok++;
    });
    return a ? ok / a : 1;
  }
  function trnStatus(e, rq) {
    if (rq.d !== 'all' && rq.d !== e.dept) return { s: 'na' };
    const rs = trainings.filter(t => String(t.empId) === String(e.id) && t.course === rq.n).sort((a, b) => String(b.date).localeCompare(String(a.date)));
    if (!rs.length) return { s: 'miss' };
    const r = rs[0];
    const ex = r.exp || (rq.m ? addMonthsTo(r.date, +rq.m) : '');
    if (!ex) return { s: 'ok', rec: r };
    const x = diffDays(ex, TODAY);
    return { s: x < 0 ? 'exp' : x <= 60 ? 'soon' : 'ok', rec: r, exp: ex };
  }

  /* leave */
  function wdList(e, from, to) {
    const out = [];
    const H = hols();
    if (!from || !to || to < from) return out;
    for (let d = from, n = 0; d <= to && n < 400; d = dAdd(d, 1), n++) {
      const w = dow(d);
      if (c.workWeek.indexOf(w) >= 0 && !H[d] && (!e || inEmp(e, d))) out.push(d);
    }
    return out;
  }
  const leaveUsed = (empId, year) =>
    forms
      .filter(f => f.ft === 'leave' && String(f.empId) === String(empId) && f.status === 'Approved' && (f.ltype === 'Annual leave' || f.ltype === 'Casual leave') && String(f.from).slice(0, 4) === String(year))
      .reduce((n, f) => n + (+f.days || 0), 0);
  const casualUsed = (empId, year) =>
    forms
      .filter(f => f.ft === 'leave' && String(f.empId) === String(empId) && f.status === 'Approved' && f.ltype === 'Casual leave' && String(f.from).slice(0, 4) === String(year))
      .reduce((n, f) => n + (+f.days || 0), 0);
  const otApproved = (empId, date) => forms.some(f => f.ft === 'ot' && String(f.empId) === String(empId) && f.odate === date && f.status === 'Approved');
  // Prorated for a mid-year hire AND symmetrically for a mid-year departure (e.end) - an employee
  // who leaves partway through the year is entitled to less than the full annualDays, the same way
  // one hired partway through it already was. Full entitlement only when employed the whole year.
  function leaveEnt(e, year) {
    const ys = `${year}-01-01`;
    const ye = `${year}-12-31`;
    if (e.hire && e.hire > ye) return 0;
    if (e.end && e.end < ys) return 0;
    const start = !e.hire || e.hire <= ys ? ys : e.hire;
    const end = !e.end || e.end >= ye ? ye : e.end;
    if (start === ys && end === ye) return c.annualDays;
    const days = diffDays(end, start) + 1;
    return Math.round((c.annualDays * days) / 365);
  }

  /* ERP journal (spec section 9 payload) */
  function erpJournal(m, rows, status, generatedAt) {
    const g = c.gl;
    const co = c.erpCo;
    const J = [];
    // `key` names the mapping (cfg.gl) the line posts through - what the ERP posting resolves.
    const add = (key, dr, cr, memo) => {
      if (Math.round(dr) || Math.round(cr)) J.push({ co, period: m, key, account: g[key], debit: r2(dr), credit: r2(cr), memo });
    };
    // Adjustments with their own account leave the mapped line and get one line per account and mapping
    // key. The lines add up to the same total, so the net salaries payable line never depends on the
    // accounts chosen (a chosen payable account moves what is owed on it: hrPayrollAccountingService.js).
    const addWithAdjustments = (key, type, total, memo, chosenMemo) => {
      const side = v => (type === 'add' ? [v, 0] : [0, v]);
      const chosen = new Map();
      rows.forEach(r => (r.adjAccounts || []).filter(x => x.type === type).forEach(({ account, accountKey, amount }) => {
        const id = `${account}|${accountKey || ''}`;
        chosen.set(id, { accountId: account, accountKey, v: r2((chosen.get(id)?.v || 0) + amount) });
      }));
      if (!chosen.size) {
        add(key, ...side(total), memo);
        return;
      }
      const line = (v, text, accountId, accountKey) => {
        const [debit, credit] = side(v);
        if (v) J.push({ co, period: m, key, account: g[key], ...(accountId ? { accountId } : {}), ...(accountKey ? { accountKey } : {}), debit, credit, memo: text });
      };
      line(r2(total - [...chosen.values()].reduce((a, x) => a + x.v, 0)), memo);
      chosen.forEach(x => line(x.v, chosenMemo, x.accountId, x.accountKey));
    };
    add('sal', sum(rows, 'basic'), 0, 'Basic salaries');
    addWithAdjustments('allow', 'add', sum(rows, 'transport') + sum(rows, 'incentive') + sum(rows, 'other') + sum(rows, 'comm') + sum(rows, 'addTx') + sum(rows, 'addNo'), 'Allowances, incentives, commission, adjustments', 'Manual payroll adjustments (additions), chosen account');
    add('ot', sum(rows, 'otPay'), 0, 'Overtime');
    add('site', sum(rows, 'site'), 0, 'Site and travel allowances');
    add('reimb', sum(rows, 'reimb'), 0, 'Travel reimbursements');
    add('insEr', sum(rows, 'insEr'), 0, 'Employer social insurance');
    // HR Portal D9: itemized (same credit account, g.sal - a deduction still reduces salary
    // expense) so a manual adjustment is never merged into, or mistaken for, absence/lateness.
    add('sal', 0, sum(rows, 'absDed'), 'Absence deduction');
    add('sal', 0, sum(rows, 'lateDed'), 'Late arrival deduction');
    addWithAdjustments('sal', 'ded', sum(rows, 'ded'), 'Manual payroll adjustments (deductions)', 'Manual payroll adjustments (deductions), chosen account');
    // Owner insurance (HR.pdf) is withheld from the owner's pay and owed to NOSI like the employee share.
    add('insPay', 0, sum(rows, 'insEmp') + sum(rows, 'insEr') + sum(rows, 'insOwner'), 'Social insurance payable');
    // HR Portal D6: only ever a nonzero line once Finance sets a rate - keeps the journal balanced
    // either way (net above is already net of this deduction).
    add('martyrsPay', 0, sum(rows, 'martyrsAmt'), 'Martyrs Fund payable');
    add('taxPay', 0, sum(rows, 'tax'), 'Income tax payable');
    // Go-live F14: Net salaries payable is the BALANCING FIGURE, not an independent sum of every
    // employee's own (separately rounded) `net` - across dozens of employees, r2(sum(basic)) -
    // r2(sum(deductions)) etc. does not always land on exactly r2(sum(net)) (a classic "sum of
    // rounded parts != round of the sum" drift of a cent or two), which the real posting this
    // journal now does (services/accounting/hrPayrollAccountingService.js) refuses outright - a
    // JournalEntry must balance exactly, by design, with no cent-level tolerance. Deriving net as
    // whatever makes the lines above balance is also the more correct definition of "net
    // payable" (gross minus every other line), not a plug for its own sake.
    const debitSoFar = J.reduce((s, l) => s + l.debit, 0);
    const creditSoFar = J.reduce((s, l) => s + l.credit, 0);
    const netPlug = r2(debitSoFar - creditSoFar);
    if (netPlug >= 0) add('net', 0, netPlug, 'Net salaries payable');
    else add('net', -netPlug, 0, 'Net salaries payable (negative - review payroll inputs)');
    return {
      company: co,
      period: m,
      status,
      generated: generatedAt,
      lines: J,
      employees: rows.map(r => ({
        code: r.code, name: r.name, dept: r.dept, fixed: r2(r.fixed), commission: r2(r.comm), overtime: r2(r.otPay), site: r2(r.site),
        reimbursements: r2(r.reimb), deductions: r2(r.absDed + r.lateDed + r.ded), insurance_employee: r2(r.insEmp), insurance_employer: r2(r.insEr), insurance_owner: r2(r.insOwner || 0), insurance_category: r.insCategory,
        tax: r2(r.tax), net: r2(r.net),
      })),
    };
  }

  return {
    cfg: c, today: TODAY, hols, emps, empById, inEmp, empsIn, grossOf, tgtOf, commPaid, expOf, dayInfo, taxAnnual, taxAnnualDetail, visitsOf, cityRate, isGC,
    visitParts, visitPay: v => visitParts(v).total, calcPay, sum, freezeRows, docSt, docScore, trnStatus, wdList, leaveUsed, casualUsed,
    otApproved, leaveEnt, erpJournal,
  };
}

/** Whole-EGP display rounding used on payslips and the register (spec section 6, Rounding). */
const fmt = n => Math.round(n || 0).toLocaleString('en-US');

const INS_CATEGORIES = ['employee', 'owner', 'none'];
/** An employee's insurance category; a record from before the category existed reads the old tickbox. */
function insuranceCategoryOf(e) {
  if (e && INS_CATEGORIES.includes(e.insCategory)) return e.insCategory;
  return e && e.insured === false ? 'none' : 'employee';
}

module.exports = {
  INS_CATEGORIES, insuranceCategoryOf,
  createEngine, config, datedKeys, choiceTag, choiceStands, DEFAULTS, DATED_DEFAULTS, DOCS, DEPTS, EMP_STATUS, EMP_TYPE, PAY_METHODS, STAGES, ATT_CODES, PURPOSES, VISIT_STATUS, ASSET_TYPES,
  EXPENSE_TYPES, CERT_KINDS, LEAVE_TYPES, OT_KINDS, FORM_STATUS, LEAVE_CODE,
  pad, ymd, r1, r2, fmt, daysIn, mLabel, mAdd, dAdd, diffDays, addMonthsTo, mins,
  cascadeTax, roundAnnualIncome, selectIncomeGroup, incomeTaxDetail,
};
