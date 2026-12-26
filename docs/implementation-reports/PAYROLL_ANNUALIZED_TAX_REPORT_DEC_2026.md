# Part-month salary tax: report

26 December 2026. Branch `fix/hr-annualized-part-month-tax`.

## 1. Root cause

1. The engine multiplied the part-month pay by 12 as if it were a full month's pay, so the annual income and the tax bracket were too low.
2. The EGP 20,000 personal exemption was off by default.
3. Every settings save copies all earlier settings, and a stored value always beat a newer rule. An old saved value could therefore block a new rule without anyone noticing.

## 2. Why the previous fix was not enough

It corrected the paid days (the 31st) and made the site allowance taxable. It did not change how tax is annualized, and it was exposed to cause 3. Whether production holds such old values was not checked, because production was not accessed.

## 3. Method from December 2026

1. Monthly equivalent = taxable pay for the period / days paid x 30
2. Annual gross = monthly equivalent x 12
3. Annual insurance = the period's insurance / days paid x 30 x 12
4. Annual taxable income = annual gross - annual insurance - personal exemption, never below 0
5. Round down to the nearest 10
6. Apply the tax schedule for that income (six schedules, editable in HR Settings)
7. Monthly tax = annual tax / 12
8. Tax for the period = monthly tax x days paid / 30
9. Net = actual pay - actual deductions - tax for the period

Earlier months keep their previous rules. Closed months are not touched. An income exactly on a limit, such as 600,000, stays in the lower schedule. A new employee field sets the exemption: standard, disability (+50%) or none.

Old saved values no longer block a dated rule. A setting changed for December 2026 or later, after this release, is recorded as a deliberate choice and does override it.

Sources: Egyptian Tax Authority payroll FAQ v4, March 2026 (Q15 and Q40: x 360 / days, tax, x days / 360, at most 30 days a month). Schedules and the 20,000 exemption: Andersen, "Egypt's Personal Income Tax in 2026". The law text itself was not checked.

## 4. The worked example (gross 18,880, 11 days, no insurance)

| EGP | Before | After | Required |
|---|---:|---:|---:|
| Monthly equivalent | not used | 51,490.91 | 51,490.91 |
| Annual gross | 226,560.00 | 617,890.91 | 617,890.91 |
| Annual insurance | 0.00 | 0.00 | 0.00 |
| Personal exemption | 0.00 | 20,000.00 | 20,000.00 |
| Annual taxable income | 226,560.00 | 597,890.91 | 597,890.91 |
| Rounded down | 226,560.00 | 597,890.00 | 597,890.00 |
| Annual tax | 35,726.00 | 124,222.50 | 124,222.50 |
| Monthly tax | 2,977.17 | 10,351.88 | 10,351.88 |
| Tax for 11 days | 2,977.17 | 3,795.69 | 3,795.69 |
| Net before Martyrs Fund | 15,902.83 | 15,084.31 | 15,084.31 |
| Net on the payslip, after the 0.05% fund (9.44) | 15,893.39 | 15,074.87 | |

Other December cases on a fixed 37,200 with insurance: full month tax 6,736.46 -> 6,319.79; joined 20 December 1,739.00 -> 2,317.26.

## 5. Files

- Backend: `services/hr/payrollEngine.js`, `hrCore.js`, `hrService.js`, `hrPdf.js`; `models/hr/hrModels.js`
- Frontend, `src/pages/hr/`: `hr-context.tsx`, `views-pay.tsx`, `views-admin.tsx`, `views-people.tsx`
- Tests: new `annualizedTax.test.js` and `annualizedTaxDb.test.js`; December figures updated in `payrollEngine.test.js`, `partMonthAndSiteTax.test.js` and `partMonthAndSiteTaxDb.test.js`; `views-pay.test.tsx` extended

The backend engine is the only calculator. The screens and the payslip show its figures.

## 6. Tests

| Check | Result |
|---|---|
| HR and go-live suites | 206 pass, 14 fail, 3 skipped. The same 14 fail on the original code |
| Separate calculation written from the brief, 10,000 generated payslips, all six schedules, 1 to 30 days | No differences. Three deliberate errors were each detected |
| Months before December 2026, 10,000 generated payslips | Identical to the live code |
| HR screen tests and type check | 3 of 3 pass, no type errors |
| Real app on a throwaway database, with an old conflicting setting saved | Every figure in section 4 reproduced in the payroll screen |

## 7. Remaining points

- One-off items in a part month (commission, bonus, site allowance) are scaled up for the tax bracket, as the method requires. This replaces the 6 December 2026 decision.
- The Tax Authority's system works on cumulative income since January. This engine taxes each month separately, so the annual settlement can differ for people whose pay changes during the year.
- A payroll that is approved but not closed is still recalculated live. This was already so. It affects December only if it is approved before the release.
- Absence reduces the taxable pay but not the days paid.
- The PDF payslip prints whole pounds and adds up the rounded lines, so its net can differ by EGP 1 from the screen.
- The accountant should confirm the tax treatment.
