'use strict';

// HR Salary & Budget Overhaul (6 Dec 2026, Part 2) - company-wide and department salary budgets.
//
// Every actual-cost figure here is computed by REUSING hrPayrollService.payRows() - the SAME
// function the Payroll page itself calls (frozen figures for a closed month, live calcPay()
// otherwise) - so there is no second payroll calculation anywhere in this file. "Total employment
// cost" is calcPay's own `cost` field (earn + employer insurance), not a re-derived approximation.

const ApiError = require('../../utils/apiError');
const M = require('../../models/hr/hrModels');
const C = require('./hrCore');
const payroll = require('./hrPayrollService');
const { DEPTS } = require('./payrollEngine');

const { assertRole, audit } = C;
// Setting a budget is a policy decision - same tier as every other "full admin" HR action
// (services/hr/hrCore.js#EDIT_ROLES). Reading budget performance is open to every pay-visible role.
const MANAGE_ROLES = ['md', 'hr'];
const VIEW_ROLES = ['md', 'hr', 'finance'];

function assertYear(year) {
  const y = Number(year);
  if (!Number.isInteger(y) || y < 2000 || y > 2100) throw new ApiError('Year must be a valid 4-digit year.', 400);
  return y;
}
function assertDepartmentOrNull(scope, department) {
  if (scope === 'company') {
    if (department) throw new ApiError('A company-wide budget has no department.', 400);
    return null;
  }
  if (scope !== 'department') throw new ApiError('Budget scope must be "company" or "department".', 400);
  if (!DEPTS.includes(department)) throw new ApiError(`Unknown department: ${department}.`, 400);
  return department;
}

async function getActiveBudget(scope, department, year) {
  return M.HrBudget.findOne({ scope, department: department || null, year, isActive: true }).lean();
}

/**
 * Sets (or corrects) a budget. Never edits a saved budget in place - the prior active one (if any)
 * is deactivated and a new document is inserted pointing back at it (`supersedes`), so the full
 * history of what a budget WAS at any point in time is preserved, never overwritten.
 */
async function setBudget({ scope, department, year, annualAmount, note }, ctx) {
  assertRole(ctx, MANAGE_ROLES, 'set a salary budget');
  const y = assertYear(year);
  const dept = assertDepartmentOrNull(scope, department);
  const amt = Number(annualAmount);
  if (!Number.isFinite(amt) || amt < 0) throw new ApiError('Annual budget amount must be a non-negative number.', 400);
  if (!note || String(note).trim().length < 3) throw new ApiError('Give a reason for this budget (who approved it, or what changed).', 400);
  const prior = await M.HrBudget.findOne({ scope, department: dept, year: y, isActive: true });
  if (prior) {
    prior.isActive = false;
    await prior.save();
  }
  const doc = await M.HrBudget.create({
    scope, department: dept, year: y, annualAmount: amt, note: String(note).trim(),
    supersedes: prior ? prior._id : null, createdBy: ctx.user?._id,
  });
  await audit(ctx, 'hr_budgets', doc._id, prior ? 'update' : 'create', prior ? { annualAmount: prior.annualAmount } : null, { annualAmount: amt }, note);
  return doc.toObject();
}

async function budgetHistory(scope, department, year, ctx) {
  assertRole(ctx, VIEW_ROLES, 'see budget history');
  const dept = assertDepartmentOrNull(scope, department);
  return M.HrBudget.find({ scope, department: dept, year: assertYear(year) }).sort({ createdAt: -1 }).lean();
}

/**
 * Real actual payroll cost for one month, optionally scoped to one department - frozen for a closed
 * month, live otherwise (payRows already implements exactly this distinction; reused verbatim).
 */
async function actualCostForMonth(month, department = null) {
  const { rows } = await payroll.payRows(month);
  const scoped = department ? rows.filter(r => r.dept === department) : rows;
  return {
    cost: scoped.reduce((s, r) => s + (+r.cost || 0), 0),
    net: scoped.reduce((s, r) => s + (+r.net || 0), 0),
    headcount: scoped.length,
  };
}

/** YYYY-MM for every month of `year` up to and including `uptoMonth` (string comparison - both are zero-padded YYYY-MM, so this is safe). */
function monthsOfYear(year, uptoMonth) {
  const out = [];
  for (let m = 1; m <= 12; m++) {
    const mm = `${year}-${String(m).padStart(2, '0')}`;
    if (mm <= uptoMonth) out.push(mm);
  }
  return out;
}

function budgetPerformance({ budget, monthly }) {
  const actualAnnualCostSoFar = monthly.reduce((s, m) => s + m.actualCost, 0);
  // The run-rate denominator is months that actually had any staff cost - NOT every calendar month
  // since January. A department/company that only started incurring cost partway through the year
  // (a new department, a company's first hire) would otherwise have its forecast diluted by the
  // leading zero-cost months, understating the run rate rather than reflecting it.
  const activeMonths = monthly.filter(m => m.headcount > 0).length;
  const annualAmount = budget ? budget.annualAmount : null;
  return {
    actualAnnualCostSoFar,
    remainingBudget: annualAmount != null ? annualAmount - actualAnnualCostSoFar : null,
    utilizationPct: annualAmount ? actualAnnualCostSoFar / annualAmount : null,
    forecastYearEndCost: activeMonths ? (actualAnnualCostSoFar / activeMonths) * 12 : null,
    forecastBasis: activeMonths ? `run-rate over ${activeMonths} month(s) that actually had staff cost - not a guarantee` : 'no months with any staff cost yet this year',
  };
}

/** Company-wide budget performance for a year, up to and including `uptoMonth` (default: the real current Cairo month). */
async function companyBudgetSummary(year, ctx, { uptoMonth } = {}) {
  assertRole(ctx, VIEW_ROLES, 'see the company salary budget');
  const y = assertYear(year);
  const budget = await getActiveBudget('company', null, y);
  const upto = uptoMonth || C.todayCairo().slice(0, 7);
  const monthly = [];
  for (const m of monthsOfYear(y, upto)) {
    // eslint-disable-next-line no-await-in-loop
    const a = await actualCostForMonth(m);
    monthly.push({ month: m, actualCost: a.cost, headcount: a.headcount });
  }
  return {
    year: y,
    budget: budget ? { annualAmount: budget.annualAmount, monthlyAmount: budget.annualAmount / 12, note: budget.note, setAt: budget.createdAt } : null,
    actualMonthlyCostLatest: monthly.length ? monthly[monthly.length - 1].actualCost : 0,
    monthly,
    ...budgetPerformance({ budget, monthly }),
  };
}

/** Same shape, for one department. Vacant positions are explicitly NOT reported - this system has no approved-headcount/position model to compare current headcount against. */
async function departmentBudgetSummary(department, year, ctx, { uptoMonth } = {}) {
  assertRole(ctx, VIEW_ROLES, 'see a department salary budget');
  if (!DEPTS.includes(department)) throw new ApiError(`Unknown department: ${department}.`, 400);
  const y = assertYear(year);
  const budget = await getActiveBudget('department', department, y);
  const upto = uptoMonth || C.todayCairo().slice(0, 7);
  const monthly = [];
  for (const m of monthsOfYear(y, upto)) {
    // eslint-disable-next-line no-await-in-loop
    const a = await actualCostForMonth(m, department);
    monthly.push({ month: m, actualCost: a.cost, headcount: a.headcount });
  }
  return {
    department, year: y,
    budget: budget ? { annualAmount: budget.annualAmount, monthlyAmount: budget.annualAmount / 12, note: budget.note, setAt: budget.createdAt } : null,
    currentHeadcount: monthly.length ? monthly[monthly.length - 1].headcount : 0,
    vacantPositions: null,
    monthly,
    ...budgetPerformance({ budget, monthly }),
  };
}

/** Company-wide totals plus a per-department breakdown in one call (the Budget page's main view). */
async function allDepartmentsSummary(year, ctx, opts = {}) {
  assertRole(ctx, VIEW_ROLES, 'see department salary budgets');
  const company = await companyBudgetSummary(year, ctx, opts);
  const departments = [];
  for (const d of DEPTS) {
    // eslint-disable-next-line no-await-in-loop
    departments.push(await departmentBudgetSummary(d, year, ctx, opts));
  }
  return { company, departments };
}

/** One employee's current employment-cost picture (requirement 9 - "employee-level budget"). */
async function employeeBudgetImpact(employeeId, month, ctx) {
  assertRole(ctx, VIEW_ROLES, "see an employee's employment cost");
  const { rows } = await payroll.payRows(month);
  const r = rows.find(x => String(x.id) === String(employeeId));
  if (!r) throw new ApiError('No payroll figure for this employee in this month (not employed, or not yet calculated).', 404);
  return {
    employeeId, month,
    grossSalary: r.gross, employerInsurance: r.insEr, totalEmploymentCost: r.cost,
    monthlyBudgetImpact: r.cost, annualBudgetImpact: r.cost * 12,
    annualBudgetImpactBasis: "this month's total employment cost x 12 - a run-rate projection, not a guarantee of 12 unchanged months",
  };
}

module.exports = { setBudget, getActiveBudget, budgetHistory, companyBudgetSummary, departmentBudgetSummary, allDepartmentsSummary, employeeBudgetImpact, actualCostForMonth };
