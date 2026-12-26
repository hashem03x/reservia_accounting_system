# Payroll fix and Charges expense: combined report

26 December 2026

| Part | State |
|---|---|
| A. Payroll: part months and taxable site allowance | Live in production, commit `b8bf45c` |
| B. Charges expense type and Expenses by Category filters | Built and tested. Not committed, not deployed |

## A. Payroll

### Root causes

1. **Part months.** In a 31-day month the 31st was counted as an extra paid day. Joining on 20 December gave 12/30 of the monthly pay. This followed the rule set on 23 December, so the policy changed, not the arithmetic.
2. **Taxable allowances.** Transport, incentive and other fixed allowances were already taxed. Site visit allowance was not, because the setting "Treat site allowances as taxable pay" was off by default.

Both were in the backend payroll engine. The frontend only displays the engine's figures.

### Rules from December 2026

- A month is 30 days. For people who join or leave during the month, the 31st is not an extra paid day. Someone whose only employed day is the 31st is paid 1/30.
- Site visit allowance is taxed. Per diem and repayments against receipts are not.
- Months before December 2026 keep the old rules, even if they are still open. Closed months are not recalculated.
- Both rules are settings in HR Settings, stored by month.

### Before and after (EGP, fixed monthly total 37,200)

| Case | Before | After |
|---|---|---|
| Joined 20 December: paid days | 12/30 | 11/30 |
| Joined 20 December: pay before deductions | 14,880.00 | 13,640.00 |
| Joined 20 December: insurance | 734.80 | 673.57 |
| Joined 20 December: tax | 1,974.83 | 1,739.00 |
| Joined 20 December: net | 12,162.93 | 11,220.61 |
| Joined 2 December: pay before deductions | 37,200.00 (30/30) | 35,960.00 (29/30) |
| Left 19 December: pay before deductions | 23,560.00 | 23,560.00 |
| Full month, site allowance 6,200 and per diem 750: taxable pay | 37,200.00 | 43,400.00 |
| Same case: tax | 6,736.46 | 8,286.46 |
| Same case: net | 36,054.47 | 34,504.47 |

### Files

- Backend, `server/services/hr/`: `payrollEngine.js`, `hrCore.js`, `hrPayrollService.js`, `hrService.js`, `hrPdf.js`
- Frontend, `src/pages/hr/`: `hr-context.tsx`, `ui.tsx`, `views-pay.tsx`, `views-admin.tsx`
- Tests: `payrollEngine.test.js`, `hrPdf.test.js`, `partMonthAndSiteTax.test.js`, `partMonthAndSiteTaxDb.test.js`, `views-pay.test.tsx`

### Open points

- If "off" was ever saved for the site allowance setting in production, it overrides the new default. Check HR Settings for December.
- The accountant should confirm the tax treatment of site allowance and per diem.
- Existing behaviour, not changed: someone absent all month still has insurance deducted, so net pay can be negative; lateness and overtime recorded on the 31st still count; in a full February with every day absent, 2 days are still paid.
- The regression test uses the salary figures given for this case (37,200). Rana's real record was not read.

## B. Charges and the category report

### Findings

- Vendor, salary and liability expenses first record a debt, then settle it through a separate payment. Charges need neither.
- Several places treated "no vendor" as an old-style expense. Each one was checked and updated where Charges would have been misread.
- Expense categories have no account of their own. The connected account is the one saved on each expense, so the filter uses that.

### Charges: how it works

| Account | Debit | Credit |
|---|---:|---:|
| Selected expense account | Amount | 0 |
| Selected Cash & Cash Equivalent account | 0 | Amount |

- One journal entry with two lines. No liability line and no payment record.
- Saved as Paid, with remaining 0.
- The cash account is mandatory and must be an active Cash or Cash Equivalent account. The server checks this as well as the form.
- The amount is the full sum paid, VAT included. The server refuses a vendor, liability account, VAT, withholding tax or payment on a charge.
- Editing changes the reference, notes and category only, and never posts again. To correct an amount or account, reverse the entry and record the charge again.
- A reversed charge nets to zero in the ledger, leaves the report totals and shows as "Reversed".
- Closed accounting periods refuse charges. Approval workflows support them.

### Report filters

- One or several categories, including "No category", and one or several connected accounts. They combine with each other and with the date and supplier filters.
- The account list narrows to the accounts used by the chosen categories.
- Filtering happens in the database query, so rows, pages, totals and percentages all follow it.
- Charges are now included. Salary and liability expenses stay out, as before.

### Files

- Backend: `models/expense/expenseModel.js`, `services/expenses/expenseService.js`, `controller/expenseController.js`, `utils/chargesExpense.js` (new), `utils/validators/expenseValidator.js`, `services/workflow/workflowModules.js`, `services/reports/expenseCategoryReports.js`, `services/reports/reportRegistry.js`, `controller/reports/accountingReportsController.js`, `routes/accountingReportsRoute.js`
- Frontend: expense list, details and form; `expense-category-filters.tsx` (new); `report-filters.tsx`; `filter-labels.ts`; types; `package.json`
- Tests: `chargesExpense.test.js`, `expensesByCategoryFilters.test.js`, `expense-modal.test.tsx`, `expense-category-filters.test.tsx`

### Open points

- **Warehouse treasury balance.** A charge reduces the cash account in the ledger but not a warehouse's treasury balance. "Pay now" on other expenses reduces both.
- **VAT on charges cannot be reclaimed,** because it is not split out. Record an invoice with recoverable VAT as a vendor expense.
- Users need permission to read accounts to pick the cash account.
- The Excel export prints record ids, not names, in its filter line. This was already so.
- Existing problem, not changed: a vendor, salary or liability expense can still be paid after its journal entry is reversed.

## Test results

| Check | Result |
|---|---|
| HR suites and go-live scenarios | 182 pass, 14 fail, 3 skipped. The same 14 fail on the original code |
| Old and new payroll compared on 12,000 generated payslips | No differences before December 2026 |
| Accounting, reports, workflow, go-live, dashboard, cash flow, payments, projects, vendors, system, analytics | 700 pass, 34 fail, 65 skipped. The same 34 fail on the original code |
| New Charges and report tests | 16 of 16 pass |
| Frontend component tests for expenses, report filters, workflow, HR and cash | 22 of 22 pass |
| Type check and lint | No errors |

The go-live scenarios (6 of the failures) are counted in both the first and third rows.

Both parts were also opened in a browser on a throwaway database: a charge was recorded through the form, the report was filtered by category and by account, and the December payroll and HR Settings screens were checked. The live system was only read, never logged in to.

## Integration

The two parts share only `frontend/package.json` (the list of component tests), so B can be released on its own after A. Neither needs a data migration.
