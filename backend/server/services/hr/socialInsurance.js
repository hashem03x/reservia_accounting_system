'use strict';

// Social insurance (Law 148 of 2019): the one place a month's insurance is calculated. Pure.

/**
 * The statutory figures by the payroll month they start on. payrollEngine feeds them into its dated
 * defaults, so Settings can still override them until the next row for the same figure starts.
 * insPartMonth 'statutory' (art. 115): nothing for the month insurance starts unless it starts on the
 * 1st; the month service ends is due in full. No day proration.
 */
const RULES = Object.freeze(
  [
    { from: '2026-12', insEmp: 11, insEr: 18.75, insMin: 2700, insMax: 16700, insPartMonth: 'statutory' },
    { from: '2027-01', insEmp: 11.5, insEr: 19.25, insMin: 3200, insMax: 19300 },
  ].map(Object.freeze)
);
const PART_MONTH = Object.freeze(['statutory', 'prorate', 'full']);

const positive = v => +v > 0;

/** The insured wage before the limits: the latest dated wage, else the override, else the settings rule. */
function declaredWage(e, month, cfg, { gross, basic, other }) {
  const dated = (e.insWages || [])
    .filter(w => w.from <= month && positive(w.base))
    .sort((a, b) => b.from.localeCompare(a.from))[0];
  if (dated) return { wage: +dated.base, source: 'dated' };
  if (positive(e.insBase)) return { wage: +e.insBase, source: 'override' };
  const wage = cfg.insBaseMode === 'basic' ? basic : cfg.insBaseMode === 'basicother' ? basic + other : gross;
  return { wage, source: 'rule' };
}

/** The share of a month's contribution due for an insured employee, and why when nothing is due. */
function dueShare(e, month, cfg, { f, payDays }) {
  // Before the first rule: the older behaviour, whatever the insurance start date.
  if (month < RULES[0].from) return { share: cfg.insProrate === false ? 1 : f, notDue: '' };
  const last = `${month}-31`;
  const hire = e.hire || '';
  const later = !!e.insStart && e.insStart > hire;
  const start = later ? e.insStart : hire;
  const why = later ? 'start' : 'joined';
  if (start > last) return { share: 0, notDue: why };
  if (!payDays) return { share: 0, notDue: 'joined' };
  const startsNow = start.slice(0, 7) === month;
  if (cfg.insPartMonth === 'full') return { share: 1, notDue: '' };
  if (cfg.insPartMonth === 'prorate') {
    const share = later && startsNow ? Math.min(f, Math.max(0, 31 - +start.slice(8)) / 30) : f;
    return { share, notDue: share ? '' : why };
  }
  return startsNow && start.slice(8) !== '01' ? { share: 0, notDue: why } : { share: 1, notDue: '' };
}

/**
 * One employee's insurance for `month`. `category` is employee | owner | none; `f` is the employed
 * fraction of the month and `payDays` the paid days of 30.
 */
function insuranceFor(e, month, cfg, { category, gross, basic, other, f, payDays }) {
  const none = { insBase: 0, insEmp: 0, insEr: 0, insOwner: 0, ownerInsRate: null, insEmpFullMonth: 0, insTaxDeduction: 0, insWageSource: 'rule', insNotDue: '' };
  if (category === 'none') return { ...none, insStatus: String(e.insNote || '').trim() ? 'notInsured' : 'review' };

  const { wage, source } = declaredWage(e, month, cfg, { gross, basic, other });
  if (category === 'owner') {
    // The owner's insurable income is held to the OWNER limits only when set, prorated by the employed
    // fraction of the month, and paid entirely by the person.
    let insBase = wage;
    if (typeof cfg.ownerInsMin === 'number' && Number.isFinite(cfg.ownerInsMin)) insBase = Math.max(cfg.ownerInsMin, insBase);
    if (typeof cfg.ownerInsMax === 'number' && Number.isFinite(cfg.ownerInsMax)) insBase = Math.min(cfg.ownerInsMax, insBase);
    // This employee's own rate when set, else the global one.
    const rate = typeof e.ownerInsRateOverride === 'number' ? e.ownerInsRateOverride : cfg.ownerInsRate || 0;
    const insOwner = ((insBase * rate) / 100) * f;
    const deductible = cfg.ownerInsTaxDeductible !== false;
    return { ...none, insBase, insOwner, ownerInsRate: rate, insEmpFullMonth: deductible ? (insBase * rate) / 100 : 0, insTaxDeduction: deductible ? insOwner : 0, insWageSource: source, insStatus: 'owner' };
  }

  const insBase = Math.min(cfg.insMax, Math.max(cfg.insMin, wage));
  const { share, notDue } = dueShare(e, month, cfg, { f, payDays });
  const insEmp = ((insBase * cfg.insEmp) / 100) * share;
  const insEr = ((insBase * cfg.insEr) / 100) * share;
  const set = positive(cfg.insEmp) && positive(cfg.insEr) && positive(cfg.insMax);
  return {
    ...none, insBase, insEmp, insEr, insWageSource: source, insNotDue: set ? notDue : '',
    insEmpFullMonth: share ? (insBase * cfg.insEmp) / 100 : 0, insTaxDeduction: insEmp,
    insStatus: !set ? 'misconfigured' : notDue ? 'notDue' : 'due',
  };
}

/**
 * The word shown instead of a zero amount, or '' when the amount itself is shown. A row frozen before
 * the status existed is read from its category.
 */
function insWord(r) {
  if (r.insEmp || r.insOwner) return '';
  const status = r.insStatus || (r.insCategory === 'none' ? 'notInsured' : '');
  if (status === 'notInsured') return 'Not insured';
  if (status === 'review' || status === 'misconfigured') return 'Check setup';
  if (status === 'notDue') return r.insNotDue === 'start' ? 'Not due (insurance not started)' : 'Not due (joined mid-month)';
  return '';
}

module.exports = { RULES, PART_MONTH, insuranceFor, insWord };
