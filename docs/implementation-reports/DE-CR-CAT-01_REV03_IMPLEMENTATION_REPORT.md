# DE-CR-CAT-01 Rev 03: implementation report

Solar lighting, solar water heating and the basic project mode. 25 December 2026.

## 1. Executive summary

- All 26 acceptance tests (T-01 to T-26) pass, and all 14 trial faults (F-01 to F-14) are repaired.
- The full backend test run found no new failures. 101 tests fail, and the same 101 fail on the original code.
- The work is committed to a feature branch. It is not merged into `main`, and no production data was read or changed.
- All 37 labour, plant and transport rates start blank, as the specification asks. Until Operations and Procurement enter them, those lines show "Price needed" and must be priced by hand.
- After deployment, a PV project still waiting for approval is stopped if a line with a quantity has no price, or a price of 0 with no reason. This is F-03. The team should know before release day.

| Check | Result |
|---|---|
| Acceptance tests T-01 to T-26 | 26 of 26 pass |
| Trial faults F-01 to F-14 | 14 of 14 repaired and tested |
| Permission and lock checks (SEC-1 to SEC-9) | 9 of 9 pass |
| Backend, all suites | 241 files: 2,412 pass, 101 fail, 68 skipped; 0 new failures |
| Frontend component tests | 163 of 163 pass (English number format) |
| Frontend unit tests | 92 of 92 pass |
| Type check and production build | Pass |

## 2. Agent execution

The Opus lead did the discovery, architecture, shared contracts, conflict decisions, review, live browser check and final regression. Eight Sonnet workers built and tested in parallel, with one writer per file.

| Agent | Task | Status | Main files |
|---|---|---|---|
| Opus lead | Plan, contracts, review, browser check, regression, this report | Complete | `DE-CR-CAT-01_REV03_ARCHITECTURE_PLAN.md`, `categoryRegistry.js`, `boqLineRules.js`, `migrateSolarLightingName.js` |
| Worker A | Backend: basic mode, manual lines, pricing, approvals, extra scopes | Complete | `revisionService.js`, `boqController.js`, `scopeEngine.js`, `targetPricing.js`, `approvalService.js` |
| Worker A2 | Frontend: basic mode, BOQ, pricing and approval screens | Complete | `projects/[id]`: BOQ tab, line, import, template and clash dialogs |
| Worker B | Solar lighting calculation and form | Complete | `lightingEngine.js`, `lighting-form.tsx` |
| Worker C | Solar water heating calculation and form | Complete | `waterHeatingEngine.js`, `water-heating-form.tsx` |
| Worker D | CRM, ERP handoff, dashboards | Complete | `leadModel.js`, `categoryFilter.js`, `categoryBreakdown.js` |
| Worker D2 | Price Book, rates, category settings | Complete | `serviceRates.js`, `savePriceBookItem.js`, Pricing Config cards |
| Worker E | Proposal and customer copy | Complete | `proposalPdf.js`, `proposalScopes.js` |
| Worker F | Independent acceptance tests | Complete | `acceptanceRev03.test.js` |

The lead's review found defects that the workers then fixed. The main ones:

- A GP of exactly 35% was sent to the MD because of a rounding error.
- A locked safety line could be set to zero through a second route.
- Engineering showed Complete while a calculation still had open items, so an offer could go out without the budget-offer text.
- Several new endpoints did not check the user's role.
- The clash dialog could be passed without a choice.

## 3. Requirements implemented

Tests named here are in `backend/server/test/commercial/`. "Browser" means the lead also checked it in the running app with test data.

### Categories

| ID | Requirement | Implemented | Tested | Evidence |
|---|---|---|---|---|
| C-01 | Solar Lighting (renamed) and Solar Water Heating, codes SLT and SWH; issued numbers stay | Yes | Yes | T-01, T-02, scopeContracts, categorySettings |
| C-02 | Categories in a settings table | Yes | Yes | categorySettings (4 tests) |
| C-03 | Chosen on the lead; can change until the first BOQ line | Yes | Yes | categoryHandoff, basicProjectMode |
| C-04 | Extra scopes inside a PV project | Yes, option A only | Yes | T-12, scopePricing |
| C-05 | PV figures come from the PV scope only | Yes | Yes | T-12, scopePricing (equal to the cent) |
| C-06 | Value and GP by category; kWp totals leave the new categories out | Yes | Yes | categoryHandoff |
| C-07 | A won deal hands the category and every BOQ line to the ERP | Yes | Yes | categoryHandoff, browser |

### Basic mode

| ID | Requirement | Implemented | Tested | Evidence |
|---|---|---|---|---|
| B-01 to B-05 | Two start buttons, short form, normal number, engineering status, clear empty tabs | Yes | Yes | T-01, basicProjectMode, browser |
| B-06, B-07 | Add, edit, copy, reorder, remove, history with old and new values, Manual tag | Yes | Yes | T-06, T-08, basicProjectMode |
| B-08 | Paste or import CSV and Excel; bad rows listed, good rows loaded | Yes | Yes | basicProjectMode, boqGuards |
| B-09 | Save to Price Book, waiting for approval; offers "Update price" | Yes | Yes | T-07, priceBookNewCategories |
| B-10 | Manual lines in every BOQ; recalculation never changes them | Yes | Yes | F-02 test, scopePricing |
| B-11, B-12 | 38% target; below 35% the MD must approve | Yes, scope confirmed by the owner | Yes | T-03, T-05, boqGuards |
| B-13 | Any line change after approval resets it | Yes | Yes | T-06 |
| B-14 | The approver sees engineering status, manual share, missing quote files, outdated prices, warnings | Yes | Yes | approval-facts test, browser |
| B-15 | Budget offer text when engineering is not complete | Yes | Yes | T-08, proposalScopes, boqGuards |
| B-16 to B-18 | Add engineering later, side-by-side clashes, new revision, old one readable | Yes | Yes | T-11, scopePricing, browser |

### Solar lighting

| Requirement | Implemented | Tested | Evidence |
|---|---|---|---|
| Inputs, lighting classes, calculation (3.1 to 3.4) | Yes | Yes | T-09, T-10, lightingEngine (18 tests), browser |
| BOQ template LB-01 to LB-37 and quantities (3.5, 3.6) | Yes | Yes | T-22, T-23, T-26 |
| O&M (3.7) | Yes | Yes | T-24 |

### Solar water heating

| Requirement | Implemented | Tested | Evidence |
|---|---|---|---|
| Packaged and central inputs, demand, calculation (4.1 to 4.5) | Yes | Yes | T-13, T-14, T-15, waterHeatingEngine (22 tests), browser |
| BOQ template and labour (4.6, 4.7) | Yes. No part picker per line in the form | Yes | T-25 |
| O&M (4.8) | Yes | Yes | T-25 |

### Combined projects, CRM, Price Book, ERP, proposal, O&M

| Area | Implemented | Tested | Evidence |
|---|---|---|---|
| Combined projects: one approval, one proposal, transport once | Yes, option A only | Yes | T-12, scopePricing |
| CRM: category, size and unit on the lead; no kWp for the new categories | Yes | Yes | T-02, categoryHandoff |
| Price Book PB-01 to PB-06: new item categories, filter, picker, CSV | Yes | Yes | T-07, T-18, priceBookNewCategories |
| Rates PB-07 and sun values PB-08 | Yes. Three lines have no rate (WB-21, WB-23, WM-08) | Yes | serviceRates |
| Job actuals PB-09 | Yes | Yes | SEC-4, basicProjectMode |
| ERP handoff | Yes | Yes | categoryHandoff, browser |
| Proposal PR-01 to PR-06 | Yes. English only | Yes | T-08, T-12, T-16, T-20, proposalScopes, proposalRepairs |
| O&M: one statement, from the project | Yes | Yes | F-12 test, T-24, T-25 |
| Acceptance tests | Yes | Yes | Section 10 |
| Regression tests | Yes | Yes | Section 11 |

## 4. Bugs fixed

| ID | Fault in the trial | Now | Test |
|---|---|---|---|
| F-01 | New categories opened an empty tab and blocked the rest | Both have forms; later tabs open without a calculation | F-01: PASS |
| F-02 | A small PV system had to be invented to reach the BOQ | A project can hold manual lines only; removed lines return only when asked | F-02: PASS |
| F-03 | A cost of 0 counted as "Fully priced" | Blank shows "Price needed"; blank or unexplained 0 blocks approval and release | F-03, T-04, T-19: PASS |
| F-04 | Customer copy promised work with quantity 0 | Only sections with a quantity above 0 print | F-04, T-20: PASS |
| F-05 | Other 0 lines also printed | Same rule | F-05, T-20: PASS |
| F-06 | Internal words printed for the customer | Separate customer description and internal note | F-06: PASS |
| F-07 | Expired prices on 0 lines blocked release | Checked only above quantity 0 | T-21: PASS |
| F-08 | Lighting offer titled as an off-grid PV system | Title, summary and table follow the category | F-08, T-16: PASS |
| F-09 | PV exclusions on lighting offers | Text comes from the scope and the BOQ | F-09, T-16: PASS |
| F-10 | Price per kWp and a false capacity warning | Price per light, heater or m² of collector | F-10: PASS |
| F-11 | Installation and transport priced per kWp | Own lines for labour, plant and trips | F-11: PASS |
| F-12 | Two different O&M statements, priced per kWp | One statement, built from visits and parts | F-12: PASS |
| F-13 | Every line under "Equipment" | Fixed sections with subtotals | F-13: PASS |
| F-14 | Water heaters missing from the Materials filter | Every category in use is listed | F-14, T-18: PASS |

## 5. New functionality

- **Start with basics.** Open a project from a few details, type or import the BOQ, set a target price and send a budget offer.
- **Lighting and water heating calculations.** Each produces a full BOQ with quantities, warnings and an O&M estimate.
- **Extra scopes.** Add lights or water heating to a PV project, with their own subtotals.
- **Target price.** Type a net price and see the GP and whether the MD must approve it.
- **Settings pages.** Categories, scope defaults, service rates and sun values are edited in Pricing Config, with a reason and a history.
- **Job actuals.** After a deal is won, record real person-days, crane days and trips beside the estimate.

## 6. Database changes

All changes add to what exists. No migration is needed to deploy.

- **New collections:** category settings and service rates. Built-in categories work with no stored rows.
- **Projects:** estimated size, basic start, scope line, next step, engineering status with who, when and why, job actuals.
- **Revisions:** section, customer description, internal note, brand, supplier, VAT basis, quote dates and file, zero-cost reason, removed lines, extra scopes, scope totals, O&M build.
- **Leads:** category, size value and unit. **ERP projects:** category and the deal's BOQ lines. **Pricing Config:** scope defaults.
- **Optional script, not run on real data:** `scripts/migrateSolarLightingName.js` renames stored "Street Lighting" to "Solar Lighting". It only reports unless run with `--yes`. The system reads the old name correctly without it.

## 7. API changes

All under `/api/v1/commercial`. Existing endpoints keep working.

| Area | New or extended |
|---|---|
| Projects | `POST /projects` (basic start), `PATCH /projects/:id` (category), `GET /projects/form-options`, `PATCH /:id/engineering-status`, `PUT /:id/job-actuals` |
| BOQ entry | `GET /:id/boq-template`, `POST /:id/manual-lines`, `/bulk`, `/parse` |
| Engineering | `POST /:id/engineering/preview`, `/clashes` |
| Revisions | Manual lines: edit, delete, reorder, copy, save to Price Book. Calculated lines: edit, restore. `PUT` and `DELETE /scopes/:key`, `PATCH /warnings/:code`, `PUT /target-price`, `GET /boq-export?customer=true` |
| Settings | `GET`, `POST /categories`, `PUT /categories/:name`, `GET`, `POST /service-rates`, `GET /materials/categories` |
| CRM | `GET` lead categories |

## 8. Frontend changes

- **New Project:** two start buttons; category, size and unit follow the lead.
- **Project page:** status bar, engineering status, files card, clear empty tabs.
- **Engineering:** lighting and water heating forms with live results.
- **BOQ:** sections and subtotals, Manual and "Price needed" badges, import, template, clash dialog, target price.
- **Approvals:** the facts the approver needs, including lines above the quote-file limit.
- **Pricing Config:** cards for categories, scope defaults and service rates.
- **CRM, Materials, dashboards, sandbox:** new categories and units.

The new screens are in English and Arabic. They were checked at 1366 px and 375 px, in light and dark themes, as five roles: MD, BDM, Sales, Technical and Procurement.

## 9. Calculation verification

| Case and inputs | Expected | Actual |
|---|---|---|
| Seven typed lines, cost 553,100.00, GP 38%, VAT 14% | Net 892,096.77; VAT 124,893.55; total 1,016,990.32 | 892,096.774; 124,893.548; 1,016,990.323 |
| Same cost, price 850,000 | GP 34.9%, MD approval | 34.9%, MD approval |
| Same cost, the 35% limit | 850,923.08 without the MD | 850,923.08 releases; 850,923.07 needs the MD |
| Road example, 3.4 | 30 lights, 8.96 lux, 259 Wh, 0.8 night, 132 Wp | Same; 26 by light, 30 by spacing |
| 47 lights on 8 m poles, 3.6 | Quantities of 3.6 | 16.92 / 17.77 / 1,015; 55 person-days; 4 crane days; 2 trucks; 2 trips |
| Same, precast bases | No concrete or steel; civil 12, supervisor 9, 1 trip | 0 / 0 / 12 / 9 / 1 |
| Lighting O&M, 47 lights, 4 visits | 16 person-days, 8 vehicle days, 9.4 batteries | Same |
| Villa, 4.5 | 1 unit, 65.8% with a warning, 400 kg | Same |
| Hotel, 4.5 | 77 collectors, 154 m², 6,160 L, 60.3%, 97.7 kW | Same; 12,600 L a day, 586.15 kWh a day, 129,002 kWh a year |
| Hotel labour and pipe, 4.7 | 66 m loop pipe, 146 person-days, 2 trucks, 16 O&M person-days | Same |

The customer PDF rounds to whole pounds, so the first case prints a total of 1,016,991. That is how the PDF rounded before this work.

## 10. Acceptance tests

All in `acceptanceRev03.test.js`, run on a disposable test database. They work through the API and the generated PDF.

| Test | Checks | Result |
|---|---|---|
| T-01 | Lighting project from basics, no size | PASS |
| T-02 | Water heating lead with no kWp | PASS |
| T-03 | Seven lines: cost, net, VAT, total | PASS |
| T-04 | Line with no cost stops Ready for pricing | PASS |
| T-05 | 850,000 shows 34.9% and waits for the MD | PASS |
| T-06 | 47 to 48 resets approval, kept in history | PASS |
| T-07 | Pole saved to the Price Book waits for approval | PASS |
| T-08 | Budget offer shows nothing internal | PASS |
| T-09 | Road example | PASS |
| T-10 | Client quantity 47, no area | PASS |
| T-11 | Engineering added later; no typed line lost | PASS |
| T-12 | Lighting inside a PV project | PASS |
| T-13 | Villa example | PASS |
| T-14 | Hotel example | PASS |
| T-15 | 55 °C refused; relief valve line locked | PASS |
| T-16 | No PV words on the new proposals | PASS |
| T-17 | Three existing PV projects unchanged | PASS |
| T-18 | Materials filter lists both categories | PASS |
| T-19 | Cost 0 with no reason blocks a PV project | PASS |
| T-20 | Quantity 0 never prints | PASS |
| T-21 | Expired price blocks only above quantity 0 | PASS |
| T-22 | 47 lights on 8 m poles | PASS |
| T-23 | Precast bases | PASS |
| T-24 | Lighting O&M | PASS |
| T-25 | Hotel labour, pipe and O&M | PASS |
| T-26 | Bases by the client | PASS |

T-17 used test projects, not live ones: three issued PV projects (20, 30 and 45 kWp) created with the original code, then opened with the new code. There were no differences.

## 11. Regression

| Suite | Pass | Fail | New failures | Result |
|---|---|---|---|---|
| Deal Engine, 77 files | 723 | 36 | 0 | PASS |
| CRM, projects, workflow, vendors, 50 files | 554 | 10 | 0 | PASS |
| Accounting, HR, imports, orders, website, others, 114 files | 1,135 | 55 | 0 | PASS |
| Frontend component tests | 163 | 0 | 0 | PASS |
| Frontend unit tests | 92 | 0 | 0 | PASS |

- **The 101 failures are old.** 41 are in the baseline taken before the work. The other 60 are in 19 files the baseline did not cover; those files were run on the untouched original code and the same 60 tests failed. One test that used to fail now passes.
- **After the last edit** (the quote-file limit), the six affected Deal Engine suites were run again: 97 pass, 1 old failure.
- **Not run:** `portal/systemAccess.test.js`, because it loads the production settings.
- **Number format:** on this PC, set to Arabic formatting, 10 component tests fail because they expect English digits. All 163 pass with English formatting.
- **Lint:** no errors in the changed files. Three errors remain in website and CSV helper files this work did not touch.

## 12. Remaining issues

**Blocker:** none known.

**High**

1. **Rates are blank.** Calculated labour, plant and transport lines need typed prices until the rates are entered.
2. **PV deals waiting for approval** with an unpriced line will stop until it is priced, or marked 0 with a reason. A revision already approved for issue keeps its release until it changes. As before, no offer can be issued with a blank price.
3. **101 old test failures** still need their own clean-up. They can hide future faults.

**Medium**

1. Extra scopes, project lines and job actuals work on option A only.
2. WB-21, WB-23 and WM-08 have no rate, so their prices are always typed.
3. PV offers keep the fixed inclusions paragraph (PR-04), even when installation has quantity 0.
4. The ERP project shows the deal's unit costs to everyone who can read ERP projects.
5. If only the old system-type field is changed on a lead whose project has BOQ lines, the lead changes and the project does not. A timeline note records it.
6. The existing O&M margin check still compares exactly, so a margin right at its limit can be affected by rounding.

**Low**

1. Customer PDFs and BOQ line names are in English only.
2. Some older screens have weak contrast in the dark theme. The O&M table in Pricing Config is 8 px too wide on a small phone. Approval stage names stay in English in the Arabic view.
3. The water heating form has no Price Book picker for each part.

**Not tested:** production data, many users at once, real phones, and the rename script on real data.

## 13. Configuration that needs Reservia's confirmation

Already confirmed on 25 December 2026: codes SLT and SWH; and the 35% floor and 38% target for the new categories and basic projects only, with engineered PV staying at 15%.

### Values from section 10 of the specification

| Value | Default in use | Who confirms |
|---|---|---|
| Quote file needed above | EGP 50,000 a line | Managing Director |
| Lighting class, use factor, maintenance factor, lumens per watt | P3, 0.40, 0.80, 160 | Engineering |
| Lighting hours and dimming | 5 h full, 8 h at 30% | Engineering, with the supplier |
| Lighting work speeds and crews | 6 bases and 12 lights a day; crews of 3 and 4 | Operations |
| Foundation sizes, steel, wind speed | Table 3.5, 60 kg per m³, 150 km/h | Structural engineer |
| Water heating labour | 0.8 person-day per m², 3 per packaged unit | Operations |
| Accommodation starts above | 100 km | Operations |
| Contingency | 5% | Managing Director |
| O&M visits, battery life, call-outs, minimum yearly fee | 4 and 1 to 4; 5 years; 3.7 and 4.8; blank | Managing Director and Operations |
| Guests per room, occupancy, cold water | 2, 70%, 20 °C | Engineering |
| Solar fraction, efficiency, reheat time | 70% packaged, 60% central; 45%; 6 h | Engineering |
| Roof area factor, pipe run, pipe allowance | 2.0, 15 m, 10% | Engineering |
| Sun values outside Cairo | Blank; uses Cairo and shows a flag | Engineering |
| All 37 rates in 6.1 | Blank | Operations and Procurement |

### Choices made where the specification was open

**Lighting**

- Design days (LB-02, and WB-02 for water heating) round up.
- Vehicle days include the night test. The 1.25 slower-work factor applies to person-days.
- With no new poles, the per-pole transport and lifting quantity (LB-28) uses the number of lights.
- Heavy dust doubles the cleaning visits. The default mounting height is the middle of the range.
- On public roads the quantity comes from the uploaded lighting study.
- If the client supplies the poles, only the pole and bracket lines (LB-10 and LB-11) become client work. If the client builds the bases, civil supervision and the second trip are removed.
- Rates chosen for lines the specification left open: LB-05 truck, LB-22 commissioning technician, LB-36 repair call-out, LM-03 crane, LM-07 night test.

**Water heating**

- Summer is June to August. Measured demand replaces the people and occupancy figures.
- There is one mixing valve per system (WB-09). The packaged crew is 2 and can be changed.
- A heater with its own backup element needs no separate backup (WB-20). Hotels have a return loop by default.

**Commercial**

- Extra scopes inside engineered PV use the PV pricing and its 15% floor.
- The Won step asks for installation and transport lines on engineered PV only.
- A basic start asks for channel and source only when it creates a new customer.
- BDM and Sales cannot add BOQ lines. Sales can see GP. Both follow the existing permission table.
- The project's distance is asked for when it has no area.

## 14. Git

| Item | State |
|---|---|
| Branch | `feature/de-cr-cat-01-rev03`, not merged into `main` |
| Based on | `main` at `5ebcc2b524dcf7eccd2fc7a878116bde262b5205`, the same as the remote on 25 December 2026 |
| Commits | Backend `5f89ce0`, frontend `87fa97d`, then the documents |
| Changed files | 104 (4,016 lines added, 712 removed) |
| New files | 83, including this report |
| New packages | None |
| Areas | Backend Deal Engine, CRM, ERP project; frontend Deal Engine, CRM, Materials, dashboards; supplier price list template; documents |

Four PDF files in the project root are not part of this work and were left out of the commits.
