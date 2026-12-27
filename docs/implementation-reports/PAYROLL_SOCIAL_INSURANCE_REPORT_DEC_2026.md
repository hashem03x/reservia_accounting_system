# Payroll social insurance: fix report

Date: 27 December 2026. Branch: `fix/hr-social-insurance`.

## 1. Problem and root cause

The Insurance column showed `-0` for all six employees in December 2026.

- **Calculation:** it already existed, was called, and fed tax and net pay. It was not a display fault.
- **Cause:** stored data switched it off. An employee in insurance category "None", or a rate or wage ceiling saved as 0 in HR Settings, gives 0. Running the supplied table with insurance off reproduced four of the six rows to the pound. The other two have extra items not included in the supplied columns.
- **Which of the two applies in production is not confirmed**, because production records were not read. After release the payroll table shows it: "Not insured" or "Check setup" with a warning means category None.
- **Why nobody noticed:** the system accepted zero rates, showed "None" and a missing setup in the same way as a real zero, and gave no warning.

Two rules were also wrong or missing:

- Part months were prorated by days. Law 148 of 2019, article 115, does not prorate.
- The January 2027 rates and limits were not in the system.

## 2. Rules now applied

| | December 2026 | From January 2027 |
|---|---:|---:|
| Employee share | 11% | 11.5% |
| Employer share | 18.75% | 19.25% |
| Minimum insured wage (EGP) | 2,700 | 3,200 |
| Maximum insured wage (EGP) | 16,700 | 19,300 |

- **Month of joining:** nothing is due unless insurance starts on the 1st.
- **Month of leaving:** the full month is due.
- **Insured wage used:** the employee's dated insured wage, else the override, else the rule in Settings; always held between the minimum and maximum.
- **Tax:** the employee share for the period is annualized by days paid (/ days x 30 x 12) and deducted before tax. Net pay is reduced by the actual period share only.
- **Employer share:** kept separate. It never reduces net pay.
- **Months before December 2026** keep their figures. Closed months stay frozen.

The figures sit in one dated table, `backend/server/services/hr/socialInsurance.js`. A figure changed in Settings stands until the next legal change starts.

## 3. What changed for users

- The payroll table, payslip, register and exports show "Not insured", "Not due" or "Check setup" instead of `-0`.
- Payroll checks name anyone with no insurance and no recorded reason.
- The employee form has an insurance start date, insured wages by month, and a reason for not being insured.
- Settings refuses a zero rate or limit, and a minimum above the maximum.
- The register PDF's insurance total, which was wrong before, now adds up.

## 4. Before and after (December 2026, EGP)

"After" assumes the employee is registered and the insured wage reaches the 16,700 ceiling. The insured wages are not confirmed.

| Employee | Insurance | Tax before | Tax after | Net before | Net after |
|---|---:|---:|---:|---:|---:|
| Ahmed A. Fattah | 1,837 | 7,479 | 7,020 | 32,501 | 31,123 |
| Ahmed Moubarek | 1,837 | 28,685 | about 28,180 | 87,754 | about 86,420 |
| Yasser Helal | 1,837 | 3,529 | 3,116 | 19,459 | 18,036 |
| Mohamed Abdou | 1,837 | 6,004 | 5,591 | 28,179 | about 26,755 |
| Abdullah Mostafa | 1,837 | 3,754 | 3,341 | 20,234 | 18,810 |
| Rana Sameh | 0, not due | 3,486 | 3,486 | 14,146 | 14,146 |

Employer share: 3,131.25 for each registered full-month employee at the ceiling.

## 5. Checks

- **Separate calculation:** 24,000 generated payslips from December 2026 on, 0 mismatches in insurance, tax or net. The checker caught all four errors planted to test it.
- **Earlier months:** 24,000 generated payslips from August to November 2026, identical to the live code.
- **Tests:** 20 new backend tests pass. HR and go-live suites: 226 pass, 14 fail, 3 skipped. The same 14 fail on the original code. HR screen tests: 4 of 4 pass. Type check clean.
- **Real app on a test database:** payroll table, drawer, employee form, settings, two payslips and the register, with old zero settings stored. English and Arabic table, no browser errors.
- Existing tests with December 2026 or later part-month insurance were updated to the article 115 figures.

## 6. Needed before December is approved

For each employee: whether they are registered, the registration date, and the insured wage registered with the insurance authority. For anyone not registered, the reason.

Ahmed A. Fattah: employee or owner. An owner pays 25% of insurable income, with no company share, unless a personal rate or income is set.

## 7. Open points for the accountant

- The transport allowance counts toward the insured wage under the current setting. The law's definition lists it among excluded allowances. This only matters where the wage without it is below the ceiling.
- The 2027 owner rate is left at 25%. The law suggests 26%, but no announcement confirms it.
- Someone leaving early in a month pays a full month's insurance, so net pay can be very low or negative.
- Someone who joined on the 2nd because the 1st was a holiday is treated as joining mid-month.
- Any insurance rate or limit saved in Settings before this change is ignored from December 2026.

## 8. Sources

- Law 148 of 2019, articles 19, 46, 70, 86 and 115: https://lawhub.info/eg/?p=11342
- 2027 limits and pension rate: https://dailynewsegypt.com/2026/12/22/minimum-insurable-wage-in-egypt-to-rise-to-egp-3200-in-january-as-contributions-go-up/
- 2027 total rates: https://staffona.com/resources/social-insurance-2027-egypt
- 2026 limits: https://www.zawya.com/en/economy/north-africa/egypt-nosi-raises-insurable-wage-limits-starting-january-2026-lv4id0fw

The official gazette was not checked.
