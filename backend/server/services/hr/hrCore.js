'use strict';

// Reservia HR Portal - shared core: settings (versioned), audit log, role scope, record shaping and
// the bridge from the database to the pure payroll engine (services/hr/payrollEngine.js).

const ApiError = require('../../utils/apiError');
const M = require('../../models/hr/hrModels');
const P = require('./payrollEngine');
const SI = require('./socialInsurance');
const crypto = require('./hrCrypto');

const PAY_ROLES = ['md', 'hr', 'finance']; // spec section 2: pay fields go only to MD, HR and Finance
const EDIT_ROLES = ['md', 'hr']; // full admin: people, contracts, documents, time, visits, claims for ANYONE
// Go-live Developer Pack section 5.7/D7: line_manager is functionally identical to the original
// manager role - approves (and sees the time of) their own direct reports via HrEmployee.mgrId.
// Added as a SEPARATE go-live role (not a rename of `manager`) because systemMemberships allows
// only one HR role per person, and the go-live roster's BDM needs this capability under a role
// name distinct from the generic legacy `manager`.
const LINE_MANAGER_ROLES = ['manager', 'line_manager'];
const PAY_FIELDS = ['basic', 'transport', 'incentive', 'commission', 'other', 'insBase'];

const canSeePay = role => PAY_ROLES.includes(role);
const userName = user => (user && (user.name || user.email)) || 'Unknown user';

function assertRole(ctx, roles, what) {
  if (!roles.includes(ctx.role)) throw new ApiError(`Your HR role (${ctx.role}) cannot ${what}.`, 403);
}

/** Today's date in Cairo (YYYY-MM-DD) - the company's working day, whatever the server's zone. */
function todayCairo(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
function assertMonth(m, label = 'Month') {
  if (!MONTH_RE.test(String(m || ''))) throw new ApiError(`${label} must be YYYY-MM.`, 400);
  return m;
}
function assertDate(d, label = 'Date', optional = false) {
  if (optional && !d) return '';
  if (!DATE_RE.test(String(d || ''))) throw new ApiError(`${label} must be a date (YYYY-MM-DD).`, 400);
  return d;
}
function num(v, label, { min = 0, max = 1e9, optional = true } = {}) {
  if (v === '' || v === null || v === undefined) {
    if (optional) return undefined;
    throw new ApiError(`${label} is required.`, 400);
  }
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new ApiError(`${label} must be a number between ${min} and ${max}.`, 400);
  return n;
}
const str = (v, max = 500) => (v === undefined || v === null ? undefined : String(v).trim().slice(0, max));

/** One bracket schedule (the shape the engine has always used: [[upperLimit, rate], ..., [null,
 * topRate]]) - shared by every income tax group, each validated identically (section 8.D: no
 * missing/negative/overlapping brackets, strictly increasing limits, rates 0-100). */
function validateBracketArray(v, label) {
  if (!Array.isArray(v) || !v.length) throw new ApiError(`${label} brackets are required.`, 400);
  const out = v.map((b, i) => {
    const last = i === v.length - 1;
    const up = last ? null : num(b && b[0], `${label} bracket limit`, { optional: false });
    return [up, num(b && b[1], `${label} bracket rate`, { min: 0, max: 100, optional: false })];
  });
  for (let i = 1; i < out.length - 1; i++) if (out[i][0] <= out[i - 1][0]) throw new ApiError(`${label} bracket limits must increase.`, 400);
  return out;
}

/* ---------- audit ---------- */
function redactPay(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const o = JSON.parse(JSON.stringify(obj));
  // Pay stays boxed in the audit trail too; the box itself is kept so a change can be proven.
  if (o.pay) o.pay = crypto.seal(o.pay);
  return o;
}
async function audit(ctx, table, rowId, action, before, after, note) {
  await M.HrAudit.create({ table, rowId: String(rowId || ''), action, before: redactPay(before), after: redactPay(after), user: ctx.user?._id, userName: userName(ctx.user), note });
}

/* ---------- settings (spec section 5, versioned) ---------- */
/**
 * A dated rule (P.DATED_DEFAULTS) beats a stored value of the same key unless a user chose that value
 * under that rule (HrSettings.chosen, P.choiceStands). Every version copies the earlier values, so
 * without this a value saved before a rule existed would silently block it.
 */
function dropUnchosen(values, month, chosen) {
  P.datedKeys(month)
    .filter(key => !P.choiceStands(chosen, key, month))
    .forEach(key => {
      const [top, nested] = key.split('.');
      if (!nested) delete values[top];
      else if (values[top]) {
        values[top] = { ...values[top] };
        delete values[top][nested];
      }
    });
}
const settingAt = (cfg, key) => key.split('.').reduce((v, part) => v?.[part], cfg);
async function settingsFor(month) {
  const [doc, global] = await Promise.all([
    M.HrSettings.findOne({ effectiveMonth: { $lte: month } }).sort({ effectiveMonth: -1, createdAt: -1 }).lean(),
    require('./hrGlMapping').getGlobalGl(), // eslint-disable-line global-require
  ]);
  // The ERP account mapping is GLOBAL (one for every payroll month, hrGlMapping.js#getGlobalGl) - it
  // replaces whatever an old month Settings version still carries.
  const values = { ...(doc ? doc.values : {}), gl: global.gl };
  dropUnchosen(values, month, doc?.chosen);
  return { values, version: doc ? { id: doc._id, effectiveMonth: doc.effectiveMonth, at: doc.createdAt, byName: doc.byName } : null, glSource: global.source };
}

const SETTING_KEYS = Object.keys(P.DEFAULTS);
const ERP_KEYS = ['erpName', 'erpUrl', 'erpCo', 'erpAuto', 'gl'];

function validateSettings(patch) {
  const out = {};
  Object.keys(patch || {}).forEach(k => {
    if (!SETTING_KEYS.includes(k)) throw new ApiError(`Unknown setting: ${k}.`, 400);
    const def = P.DEFAULTS[k];
    const v = patch[k];
    if (k === 'ownerInsMin' || k === 'ownerInsMax') {
      // Optional owner limits (HR.pdf): blank = no limit - never the employee floor / ceiling.
      out[k] = v === null || v === undefined || v === '' ? null : num(v, k === 'ownerInsMin' ? 'Owner minimum insurable income' : 'Owner maximum insurable income', { min: 0, max: 1e7, optional: false });
    } else if (k === 'ownerInsRate') out[k] = num(v, 'Owner insurance rate', { min: 0, max: 100, optional: false });
    else if (typeof def === 'number') out[k] = num(v, k, { min: 0, max: 1e7, optional: false });
    else if (typeof def === 'boolean') out[k] = !!v;
    else if (typeof def === 'string') {
      out[k] = String(v ?? '').slice(0, 4000);
      if (k === 'shiftStart' && !TIME_RE.test(out[k])) throw new ApiError('Shift start must be HH:MM.', 400);
      if (k === 'otBase' && !['gross', 'basic'].includes(out[k])) throw new ApiError('Overtime base must be gross or basic.', 400);
      if (k === 'insPartMonth' && !SI.PART_MONTH.includes(out[k])) throw new ApiError('Insurance for a part month is statutory, prorate or full.', 400);
      if (k === 'insBaseMode' && !['all', 'basicother', 'basic'].includes(out[k])) throw new ApiError('Insurable wage base is all, basicother or basic.', 400);
      if (k === 'taxMethod' && !['prorated', 'fullMonthEquivalent', 'annualizedDays'].includes(out[k])) throw new ApiError('Income tax method is prorated, fullMonthEquivalent or annualizedDays.', 400);
      if (k === 'erpUrl' && out[k] && !/^https:\/\//.test(out[k])) throw new ApiError('The ERP endpoint must start with https://', 400);
    } else if (k === 'workWeek') {
      if (!Array.isArray(v) || v.some(d => !Number.isInteger(d) || d < 0 || d > 6)) throw new ApiError('Working days are weekday numbers 0 (Sun) to 6 (Sat).', 400);
      out[k] = [...new Set(v)].sort();
    } else if (k === 'incomeTax') {
      // HR Income Tax Overhaul (8 Dec 2026): six independent income-dependent groups (A-F), each
      // with its own complete bracket schedule - NOT a shared/derived master table, since a future
      // law change may add/remove a group or change one group's bracket count without touching any
      // other group (explicit requirement - do not assume future schedules mirror today's shape).
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw new ApiError('Income tax configuration is required.', 400);
      const roundToNearest = num(v.roundToNearest, 'Income tax rounding step', { min: 1, max: 100000, optional: false });
      if (!Array.isArray(v.groups) || !v.groups.length) throw new ApiError('At least one income tax group is required.', 400);
      out[k] = {
        roundToNearest,
        groups: v.groups.map((g, i) => {
          const last = i === v.groups.length - 1;
          const id = String((g && g.id) || '').trim().slice(0, 10);
          if (!id) throw new ApiError('Each income tax group needs an id.', 400);
          if (last) {
            if (g.maxAnnual !== null && g.maxAnnual !== undefined) throw new ApiError(`Group ${id} is the catch-all (last) group and must have no upper limit.`, 400);
            return { id, maxAnnual: null, brackets: validateBracketArray(g.brackets, `Group ${id}`) };
          }
          const maxAnnual = num(g && g.maxAnnual, `Group ${id} upper annual income limit`, { optional: false });
          return { id, maxAnnual, brackets: validateBracketArray(g.brackets, `Group ${id}`) };
        }),
      };
      // Thresholds must strictly increase, and only the last group may be the open-ended catch-all -
      // otherwise some income would match no group (section 3, validation requirement).
      for (let i = 1; i < out[k].groups.length; i++) {
        const prevMax = out[k].groups[i - 1].maxAnnual;
        if (prevMax == null) throw new ApiError('Only the last income tax group may have no upper limit.', 400);
        if (out[k].groups[i].maxAnnual != null && out[k].groups[i].maxAnnual <= prevMax) throw new ApiError('Income tax group thresholds must increase.', 400);
      }
      // Payroll Specialist review (22 Dec 2026): the flat annual personal exemption is OPTIONAL in
      // this validated shape - deliberately NOT defaulted to 0 here the way every other numeric
      // setting is, because doing so would inject a new key into every config that validates (in
      // particular P.DEFAULTS.incomeTax's own round-trip, and the "structurally valid but DIFFERENT
      // shape" test in incomeTaxConfig.test.js, which proves a hypothetical future law's config can
      // have a totally different shape and must come back byte-for-byte unchanged - a shape with no
      // such key at all). Present (including 0, the shipped default): validated as a non-negative
      // EGP amount and carried through. Absent: left absent, so the engine's own fallback (0/off)
      // in incomeTaxDetail is what applies, and a config saved before this key existed round-trips
      // with no new key appearing.
      // Opus review (22 Dec 2026, finding 10): max was 1e7 (EGP 10,000,000) - wide enough that a
      // fat-finger of 200000 for 20000 would silently zero income tax for every employee under
      // ~EGP 240k/yr. The real exemption is a flat, law-set figure in the tens of thousands; 100000
      // is a generous ceiling for a future law change while still catching an extra zero or two.
      if (v.personalExemptionAnnual !== undefined && v.personalExemptionAnnual !== null && v.personalExemptionAnnual !== '') {
        out[k].personalExemptionAnnual = num(v.personalExemptionAnnual, 'Income tax personal exemption', { min: 0, max: 100000, optional: false });
      }
      // HR follow-up (23 Dec 2026): thresholdTestBasis, same "optional, never defaulted-in" rule as
      // personalExemptionAnnual above - absent means the engine's own 'AFTER_EXEMPTION' fallback
      // applies (today's unchanged behavior), so a config saved before this key existed still
      // round-trips with no new key appearing. A value present but not one of the two allowed
      // strings is rejected outright rather than silently coerced to a default.
      if (v.thresholdTestBasis !== undefined && v.thresholdTestBasis !== null && v.thresholdTestBasis !== '') {
        if (v.thresholdTestBasis !== 'BEFORE_EXEMPTION' && v.thresholdTestBasis !== 'AFTER_EXEMPTION') {
          throw new ApiError('Income tax threshold test basis must be BEFORE_EXEMPTION or AFTER_EXEMPTION.', 400);
        }
        out[k].thresholdTestBasis = v.thresholdTestBasis;
      }
      // Optional in the same way: an income exactly on a group limit stays in the lower group, and the
      // exemption uplift for an employee with a disability.
      if (v.limitInclusive !== undefined && v.limitInclusive !== null && v.limitInclusive !== '') out[k].limitInclusive = !!v.limitInclusive;
      if (v.disabilityUpliftPct !== undefined && v.disabilityUpliftPct !== null && v.disabilityUpliftPct !== '') {
        out[k].disabilityUpliftPct = num(v.disabilityUpliftPct, 'Disability exemption uplift %', { min: 0, max: 100, optional: false });
      }
    } else if (k === 'cities') {
      if (!Array.isArray(v)) throw new ApiError('Cities must be a list.', 400);
      out[k] = v.map(c => ({ n: String(c.n || '').trim().slice(0, 80), z: String(c.z || '').trim().slice(0, 80) })).filter(c => c.n);
    } else if (k === 'req') {
      if (!Array.isArray(v)) throw new ApiError('Required training must be a list.', 400);
      out[k] = v.map(r => ({ n: String(r.n || '').trim().slice(0, 120), m: num(r.m, 'Validity (months)', { min: 0, max: 240, optional: false }), d: r.d === 'all' || P.DEPTS.includes(r.d) ? r.d : 'all' })).filter(r => r.n);
    } else if (k === 'gl') {
      // Database references, checked against the live Chart of Accounts / Expense Categories in
      // saveSettings (async) - services/hr/hrGlMapping.js#validateGlPatch.
      out[k] = v;
    }
  });
  return out;
}

const INS_FIGURES = { insEmp: 'Employee insurance rate', insEr: 'Employer insurance rate', insMin: 'Minimum insured wage', insMax: 'Maximum insured wage' };
/**
 * A zero rate or limit, or a minimum above the maximum, silently switches insurance off. Only figures
 * this save changes are checked, so a value already stored does not block saving other settings.
 */
function assertInsuranceValues(clean, resolved) {
  const changed = Object.keys(INS_FIGURES).filter(k => clean[k] !== undefined && clean[k] !== resolved[k]);
  changed.forEach(k => {
    if (!(clean[k] > 0)) throw new ApiError(`${INS_FIGURES[k]} must be more than 0. To leave someone out of insurance, set their insurance category to None.`, 400);
  });
  const min = clean.insMin ?? resolved.insMin;
  const max = clean.insMax ?? resolved.insMax;
  if (changed.some(k => k === 'insMin' || k === 'insMax') && min > max) {
    throw new ApiError(`Minimum insured wage (${min}) cannot be above the maximum (${max}).`, 400);
  }
}

async function saveSettings(patch, effectiveMonth, ctx, note) {
  const keys = Object.keys(patch || {});
  if (!keys.length) throw new ApiError('Nothing to change.', 400);
  // Finance maintains the ERP link and account mapping (spec section 9); MD and HR the rest.
  if (ctx.role === 'finance') {
    if (keys.some(k => !ERP_KEYS.includes(k))) throw new ApiError('Finance can change the ERP link and account mapping only.', 403);
  } else assertRole(ctx, EDIT_ROLES, 'change HR settings');
  assertMonth(effectiveMonth, 'Effective month');
  const clean = validateSettings(patch);
  // The account mapping is saved GLOBALLY (every payroll month), never as a month version.
  let mapping = null;
  if ('gl' in clean) {
    mapping = await require('./hrGlMapping').saveGlobalGl(clean.gl, { user: ctx.user, byName: userName(ctx.user) }); // eslint-disable-line global-require
    await audit(ctx, 'erp_mapping', 'global', 'update', { gl: mapping.before }, { gl: mapping.after }, note);
    delete clean.gl;
    if (!Object.keys(clean).length) return { global: true, gl: mapping.after };
  }
  const cur = await settingsFor(effectiveMonth);
  const prev = await M.HrSettings.findOne({ effectiveMonth: { $lte: effectiveMonth } }).sort({ effectiveMonth: -1, createdAt: -1 }).lean();
  // Month versions carry no mapping of their own any more (the global one is read for every month).
  const base = { ...(prev ? prev.values : {}) };
  delete base.gl;
  // A dated key inside incomeTax that this save does not mention keeps its stored value.
  if (clean.incomeTax && base.incomeTax) {
    ['personalExemptionAnnual', 'limitInclusive'].forEach(n => {
      if (clean.incomeTax[n] === undefined && base.incomeTax[n] !== undefined) clean.incomeTax[n] = base.incomeTax[n];
    });
  }
  // Dated-rule keys this save really changes, for a month their rule covers, are the user's choice.
  const resolved = P.config(cur.values, effectiveMonth);
  assertInsuranceValues(clean, resolved);
  const chosen = new Set(prev?.chosen || []);
  P.datedKeys(effectiveMonth).forEach(key => {
    const next = settingAt(clean, key);
    if (next !== undefined && next !== settingAt(resolved, key)) chosen.add(P.choiceTag(key, effectiveMonth));
  });
  const values = Object.assign(base, clean);
  const doc = await M.HrSettings.create({ effectiveMonth, values, chosen: [...chosen], note: str(note), by: ctx.user?._id, byName: userName(ctx.user) });
  const before = { ...cur.values };
  delete before.gl;
  await audit(ctx, 'settings', doc._id, 'update', { effectiveMonth, values: before }, { effectiveMonth, values }, note);
  return doc;
}

/* ---------- scope ---------- */
async function myEmployee(ctx) {
  if (!ctx.user?._id) return null;
  return M.HrEmployee.findOne({ user: ctx.user._id }).lean();
}

/**
 * Employee ids the caller may see: everyone for MD/HR/Finance; the direct reports (and self) for a
 * line manager; ONLY self for the plain employee role.
 *
 * Go-live Developer Pack section 5.7/D6: "Self-service is the same for every employee - own
 * attendance, site visits, expense claims" describes a READ scope too, not just the write-side
 * assertCanActOnEmployee below - before this fix, 'employee' fell through to the `return null`
 * (unrestricted) branch like Finance, so GET /hr/state would hand every one of the 6 newly
 * provisioned employee-role staff accounts the WHOLE company's attendance, site visits and leave
 * balances. Caught by re-reading this function against the brief's own self-service principle,
 * not by a failing test - there was no prior test exercising a plain 'employee' read at all.
 */
async function visibleEmployeeIds(ctx) {
  if (ctx.role === 'employee') {
    const me = await myEmployee(ctx);
    return me ? [String(me._id)] : [];
  }
  if (!LINE_MANAGER_ROLES.includes(ctx.role)) return null; // null = no restriction (MD/HR/Finance)
  const me = await myEmployee(ctx);
  if (!me) return [];
  const team = await M.HrEmployee.find({ mgrId: me._id }, { _id: 1 }).lean();
  return [String(me._id), ...team.map(t => String(t._id))];
}

/** A line manager may decide only for a direct report; MD and HR for anyone. */
async function assertCanDecideFor(ctx, employeeId) {
  if (EDIT_ROLES.includes(ctx.role)) return;
  if (!LINE_MANAGER_ROLES.includes(ctx.role)) throw new ApiError('Your HR role cannot approve this.', 403);
  const me = await myEmployee(ctx);
  const emp = await M.HrEmployee.findById(employeeId, { mgrId: 1 }).lean();
  if (!me || !emp || String(emp.mgrId || '') !== String(me._id)) throw new ApiError('A line manager can approve only for their direct reports.', 403);
}

/**
 * Go-live Developer Pack section 5.7/D6: "Self-service is the same for every employee" - own
 * attendance, site visits, expense claims, documents. md/hr act on ANYONE's record (unchanged);
 * every other HR role (employee/line_manager/manager/finance) may act ONLY on their own linked
 * employee record, never another person's - never trusts an employee id from the request body to
 * decide ownership, only the authenticated user's own HrEmployee.user link (myEmployee above).
 */
async function assertCanActOnEmployee(ctx, employeeId, what) {
  if (EDIT_ROLES.includes(ctx.role)) return;
  if (!employeeId) throw new ApiError(`Your HR role (${ctx.role}) cannot ${what}.`, 403);
  const me = await myEmployee(ctx);
  if (!me || String(me._id) !== String(employeeId)) {
    throw new ApiError(`Your HR role (${ctx.role}) can only ${what} for your own record, not another employee's.`, 403);
  }
}

/**
 * Read access to one employee's records (their attendance, visits, claims and the documents on
 * them): the employee themself, their line manager, and MD / HR / Finance. The SAME scope GET
 * /hr/state uses (visibleEmployeeIds), applied to a single record fetched by id - so a hand-made
 * request for another employee's record or file is refused, never answered.
 */
async function canViewEmployee(ctx, employeeId) {
  const visible = await visibleEmployeeIds(ctx);
  return visible === null || visible.includes(String(employeeId));
}
async function assertCanViewEmployee(ctx, employeeId, label = 'record') {
  // 404, not 403: a caller outside the scope is not told the record exists.
  if (!(await canViewEmployee(ctx, employeeId))) throw new ApiError(`${label} not found.`, 404);
}

/* ---------- shaping ---------- */
function payOf(emp) {
  return crypto.open(emp.payBox, {}) || {};
}
const docsObj = docs => (docs instanceof Map ? Object.fromEntries(docs) : docs || {});

/** The engine's view of an employee (prototype field names, pay opened). */
function engineEmployee(e) {
  const pay = payOf(e);
  const o = {
    id: String(e._id), code: e.code, name: e.name, role: e.role, dept: e.dept, status: e.status, type: e.type, hire: e.hire, end: e.end || '',
    city: e.city, mgr: e.mgr, insured: e.insured !== false, insCategory: P.insuranceCategoryOf(e), docs: docsObj(e.docs), probEnd: e.probEnd, cend: e.cend, email: e.email,
    // Plain field (not inside payBox) - kept as a real number or null, never coerced to 0, so
    // payrollEngine's `typeof e.ownerInsRateOverride === 'number'` check can tell "no override" from "0%".
    ownerInsRateOverride: typeof e.ownerInsRateOverride === 'number' ? e.ownerInsRateOverride : null,
    taxExemption: e.taxExemption || 'standard',
    insStart: e.insStart || '', insNote: e.insNote || '', insWages: pay.insWages || [],
  };
  PAY_FIELDS.forEach(k => {
    o[k] = +pay[k] || 0;
  });
  return o;
}

/** An employee as returned by the API: pay only for pay roles. */
function shapeEmployee(e, role) {
  const o = {
    _id: String(e._id), code: e.code, name: e.name, role: e.role, dept: e.dept, status: e.status, type: e.type, hire: e.hire, end: e.end || '',
    city: e.city, mgr: e.mgr, mgrId: e.mgrId ? String(e.mgrId) : null, user: e.user ? String(e.user) : null, phone: e.phone, email: e.email,
    emg: e.emg, emgp: e.emgp, file: e.file, nat: e.nat, sin: e.sin, sinRegDate: e.sinRegDate, insStart: e.insStart || '', insNote: e.insNote || '', edu: e.edu, cno: e.cno, offerDate: e.offerDate, cstart: e.cstart,
    cend: e.cend, probEnd: e.probEnd, paym: e.paym, insured: e.insured !== false, insCategory: P.insuranceCategoryOf(e), docs: docsObj(e.docs),
    exit: e.exit ? { last: e.exit.last, reason: e.exit.reason, steps: docsObj(e.exit.steps) } : null, example: !!e.example,
  };
  // Line managers (both role names) see their team's time, not personal file data or payment details.
  if (LINE_MANAGER_ROLES.includes(role)) {
    delete o.docs;
    delete o.sin;
    delete o.sinRegDate;
    delete o.insStart;
    delete o.insNote;
    delete o.paym;
  }
  if (canSeePay(role)) {
    const pay = payOf(e);
    PAY_FIELDS.forEach(k => {
      o[k] = +pay[k] || 0;
    });
    o.insWages = pay.insWages || [];
    o.ownerInsRateOverride = typeof e.ownerInsRateOverride === 'number' ? e.ownerInsRateOverride : null;
    o.taxExemption = e.taxExemption || 'standard';
  }
  return o;
}

/* ---------- engine bridge ---------- */
const monthRange = m => ({ first: `${m}-01`, last: `${m}-${P.pad(P.daysIn(m))}` });

/**
 * Loads everything the engine needs for `month` (plus the year, for leave balances) and returns
 * { engine, cfgVersion, raw } where raw holds the lean documents for shaping.
 */
async function loadMonth(month, { today = todayCairo(), employeeFilter = null } = {}) {
  const year = month.slice(0, 4);
  const [cfg, employees, attendance, targets, visits, expenses, adjustments, forms, trainings] = await Promise.all([
    settingsFor(month),
    M.HrEmployee.find(employeeFilter ? { _id: { $in: employeeFilter } } : {}).lean(),
    M.HrAttendance.find({ month: { $gte: `${year}-01`, $lte: `${year}-12` } }).lean(),
    M.HrTarget.find({ month }).lean(),
    M.HrVisit.find({}).lean(),
    M.HrExpense.find({}).lean(),
    M.HrAdjustment.find({ month }).lean(),
    M.HrForm.find({}).lean(),
    M.HrTraining.find({}).lean(),
  ]);
  const att = {};
  attendance.forEach(a => {
    att[`${a.employee}_${a.month}`] = { days: a.days || {}, appr: a.approval?.at ? a.approval : null };
  });
  const tg = {};
  targets.forEach(t => {
    tg[`${t.employee}_${t.month}`] = t.pct;
  });
  const withEmp = r => Object.assign({}, r, { id: String(r._id), empId: String(r.employee) });
  const engine = P.createEngine({
    cfg: cfg.values,
    month,
    today,
    employees: employees.map(engineEmployee),
    attendance: att,
    targets: tg,
    visits: visits.map(withEmp),
    expenses: expenses.map(withEmp),
    adjustments: adjustments.map(withEmp),
    forms: forms.map(withEmp),
    trainings: trainings.map(withEmp),
  });
  return { engine, cfgVersion: cfg.version, raw: { employees, attendance, targets, visits, expenses, adjustments, forms, trainings }, today };
}

/* ---------- month locks (spec section 7) ---------- */
async function runOf(month) {
  return M.HrPayrollRun.findOne({ month }).lean();
}
/** Inputs of a month can change only while its payroll is a Draft. */
async function assertMonthOpen(month) {
  const run = await runOf(month);
  const st = run?.status || 'draft';
  if (st === 'closed') throw new ApiError(`${P.mLabel(month)} payroll is closed. The MD can reopen it on the Payroll page.`, 409);
  if (st === 'review' || st === 'approved') throw new ApiError(`${P.mLabel(month)} payroll is ${st === 'review' ? 'under review' : 'approved'} and read-only. Send it back to HR to change it.`, 409);
}
async function assertTimesheetOpen(employeeId, month) {
  const a = await M.HrAttendance.findOne({ employee: employeeId, month }, { approval: 1 }).lean();
  if (a?.approval?.at) throw new ApiError(`The ${P.mLabel(month)} timesheet of this employee is approved. Reopen it first.`, 409);
}

module.exports = {
  PAY_ROLES, EDIT_ROLES, LINE_MANAGER_ROLES, PAY_FIELDS, canSeePay, userName, assertRole, todayCairo, assertMonth, assertDate, num, str, TIME_RE, DATE_RE,
  audit, settingsFor, saveSettings, validateSettings, myEmployee, visibleEmployeeIds, assertCanDecideFor, assertCanActOnEmployee, canViewEmployee, assertCanViewEmployee, payOf, engineEmployee, shapeEmployee, loadMonth,
  monthRange, runOf, assertMonthOpen, assertTimesheetOpen, docsObj,
};
