'use strict';

// Reservia HR Portal - Employee payroll report (1 Dec 2026): every employee's payroll month by month
// - what each run paid them (fixed pay, overtime, commission, allowances, reimbursements, additions,
// deductions, insurance, Martyrs Fund, income tax, net) and the employer cost - with totals per
// employee and overall. Filterable (month range, search by name or code, department, one employee,
// status) and exportable as CSV.
//
// Source of truth: a CLOSED month is read from its frozen register (HrPayrollRun.rowsBox - exactly
// what was paid and what the payslips show); a month that is not closed yet is included only on
// request (`includeOpen`) and is the live calculation, flagged as such. Pay figures go to the pay
// roles only (MD, HR, Finance - same rule as the register); the CSV export follows the register CSV
// rule (MD or HR).

const ApiError = require('../../utils/apiError');
const M = require('../../models/hr/hrModels');
const C = require('./hrCore');
const P = require('./payrollEngine');
const { insWord } = require('./socialInsurance');
const { payRows } = require('./hrPayrollService');

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const MAX_MONTHS = 60;

function monthsBetween(from, to) {
  const out = [];
  let m = from;
  while (m <= to && out.length <= MAX_MONTHS) {
    out.push(m);
    m = P.mAdd(m, 1);
  }
  return out;
}

const FIGURES = ['fixed', 'otPay', 'comm', 'site', 'reimb', 'additions', 'deductions', 'insEmp', 'insOwner', 'martyrsAmt', 'tax', 'net', 'insEr', 'cost'];

/** One employee-month line from a payroll row (frozen or live). */
function lineFrom(r, month, run, frozen) {
  const n = v => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  return {
    month,
    status: run ? run.status : 'draft',
    frozen,
    daysPresent: r.t ? n(r.t.present) : 0,
    unpaidDays: n(r.unpaidDays),
    otHours: n(r.otHours),
    fixed: n(r.fixed),
    otPay: n(r.otPay),
    comm: n(r.comm),
    site: n(r.site),
    reimb: n(r.reimb),
    additions: n(r.addTx) + n(r.addNo),
    deductions: n(r.absDed) + n(r.lateDed) + n(r.ded),
    insEmp: n(r.insEmp),
    insOwner: n(r.insOwner),
    insStatus: r.insStatus || (r.insCategory === 'none' ? 'notInsured' : ''),
    insNotDue: r.insNotDue || '',
    martyrsAmt: n(r.martyrsAmt),
    tax: n(r.tax),
    net: n(r.net),
    insEr: n(r.insEr),
    cost: n(r.cost),
  };
}

function sumLines(lines) {
  const t = Object.fromEntries(FIGURES.map(k => [k, 0]));
  for (const l of lines) for (const k of FIGURES) t[k] += l[k];
  for (const k of FIGURES) t[k] = P.r2(t[k]);
  return t;
}

/**
 * @param {object} query - { from, to (YYYY-MM), q, dept, employee, status ('Active'|'Left'|''), includeOpen }
 */
async function employeeReport(query, ctx) {
  C.assertRole(ctx, C.PAY_ROLES, 'open the employee payroll report');
  const today = C.todayCairo().slice(0, 7);
  const to = query.to ? String(query.to) : today;
  const from = query.from ? String(query.from) : P.mAdd(to, -11);
  if (!MONTH_RE.test(from) || !MONTH_RE.test(to)) throw new ApiError('Months are YYYY-MM.', 400);
  if (from > to) throw new ApiError('"From" must not be after "To".', 400);
  const range = monthsBetween(from, to);
  if (range.length > MAX_MONTHS) throw new ApiError(`At most ${MAX_MONTHS} months in one report.`, 400);
  const includeOpen = query.includeOpen === true || query.includeOpen === '1' || query.includeOpen === 'true';

  const runs = await M.HrPayrollRun.find({ month: { $gte: from, $lte: to } }).lean();
  const runByMonth = new Map(runs.map(r => [r.month, r]));
  const months = range.filter(m => {
    const run = runByMonth.get(m);
    if (run && run.status === 'closed') return true;
    return includeOpen && (run || m === today);
  });

  const visible = await C.visibleEmployeeIds(ctx);
  const employees = await M.HrEmployee.find({}, { name: 1, code: 1, dept: 1, role: 1, status: 1 }).lean();
  const master = new Map(employees.map(e => [String(e._id), e]));

  const byEmployee = new Map();
  for (const month of months) {
    // eslint-disable-next-line no-await-in-loop
    const { rows, frozen, run } = await payRows(month);
    for (const r of rows) {
      const id = String(r.id);
      if (visible && !visible.includes(id)) continue;
      if (!byEmployee.has(id)) {
        const e = master.get(id) || {};
        byEmployee.set(id, { id, code: e.code || r.code || '', name: e.name || r.name || '(removed)', dept: e.dept || r.dept || '', role: e.role || r.role || '', status: e.status || '', months: [] });
      }
      byEmployee.get(id).months.push(lineFrom(r, month, run, frozen));
    }
  }

  const q = String(query.q || '').trim().toLowerCase();
  const dept = String(query.dept || '').trim();
  const only = String(query.employee || '').trim();
  const status = String(query.status || '').trim();
  let list = [...byEmployee.values()];
  if (q) list = list.filter(e => e.name.toLowerCase().includes(q) || String(e.code).toLowerCase().includes(q));
  if (dept) list = list.filter(e => e.dept === dept);
  if (only) list = list.filter(e => e.id === only);
  if (status) list = list.filter(e => (status === 'Left' ? e.status === 'Left' : e.status !== 'Left'));
  list.sort((a, b) => String(a.code).localeCompare(String(b.code), undefined, { numeric: true }) || a.name.localeCompare(b.name));
  for (const e of list) {
    e.months.sort((a, b) => b.month.localeCompare(a.month)); // newest first
    e.totals = sumLines(e.months);
    e.monthsPaid = e.months.length;
    e.averageNet = e.months.length ? P.r2(e.totals.net / e.months.length) : 0;
  }

  return {
    from,
    to,
    includeOpen,
    months: months.map(m => ({ month: m, status: runByMonth.get(m)?.status || 'draft', frozen: runByMonth.get(m)?.status === 'closed' })),
    departments: [...new Set(employees.map(e => e.dept).filter(Boolean))].sort(),
    employees: list,
    totals: sumLines(list.flatMap(e => e.months)),
  };
}

const CSV_HEAD = ['Code', 'Name', 'Department', 'Role', 'Employee status', 'Month', 'Payroll status', 'Source', 'Days present', 'Unpaid days', 'Overtime hours', 'Fixed pay', 'Overtime pay', 'Commission', 'Site allowances', 'Reimbursements', 'Additions', 'Deductions', 'Employee insurance', 'Owner insurance', 'Martyrs Fund', 'Income tax', 'Net payout', 'Employer insurance', 'Employer cost', 'Insurance status'];
const money = v => P.r2(v);

/** CSV of the same filtered report: one row per employee-month, a total row per employee, a grand total. MD or HR (as the register CSV). */
async function employeeReportCsv(query, ctx) {
  C.assertRole(ctx, ['md', 'hr'], 'export the employee payroll report');
  const rep = await employeeReport(query, ctx);
  const rows = [CSV_HEAD];
  const figures = l => [money(l.fixed), money(l.otPay), money(l.comm), money(l.site), money(l.reimb), money(l.additions), money(l.deductions), money(l.insEmp), money(l.insOwner), money(l.martyrsAmt), money(l.tax), money(l.net), money(l.insEr), money(l.cost)];
  for (const e of rep.employees) {
    for (const l of e.months) {
      rows.push([e.code, e.name, e.dept, e.role, e.status, l.month, l.status, l.frozen ? 'Closed register' : 'Live calculation (not closed)', l.daysPresent, l.unpaidDays, P.r1(l.otHours), ...figures(l), insWord(l)]);
    }
    rows.push([e.code, e.name, e.dept, e.role, e.status, `TOTAL (${e.monthsPaid} months)`, '', '', '', '', '', ...figures(e.totals), '']);
  }
  rows.push(['', 'ALL EMPLOYEES', '', '', '', `${rep.from} to ${rep.to}`, '', '', '', '', '', ...figures(rep.totals), '']);
  return { rows, name: `reservia_employee_payroll_${rep.from}_${rep.to}.csv` };
}

module.exports = { employeeReport, employeeReportCsv };
