# Reservia: Developer Note Rev 01 Implementation Report

**Reference:** Developer Note "O&M Contracts and Proposal Options", Rev 01, 15 Dec 2026 (DE-CR-OM-01 and DE-CR-OPT-01 Rev 01).
**Report date:** 17 Dec 2026.
**Order of work:** as the note requires. Part B (P1 to P6, then P7 to P9) came first, then Part C (L1 to L6), then Part A (M1 to M12).

Status words in this report:
- **Completed:** built and verified by automated tests.
- **Partially Completed:** some of the requirement is built and verified; the missing part is listed.
- **Not Implemented:** nothing was built.
- **Blocked:** it cannot be built safely without data or a decision that does not exist yet.

---

## A. Repository Baseline

| Item | Value |
|---|---|
| Repository | https://github.com/hashem03x/reservia_accounting_system.git |
| Branch | `main` |
| Initial commit (fresh clone, baseline) | `bea530f` (docs: implementation report for Deal Engine options + HR owner insurance) |
| Latest commit used | `bd3591d`, which is `bea530f` plus two commits approved and pushed during this work: `0ae8e15` (Technical sees the supplier discount) and `bd3591d` (Technical edits the supplier discount) |
| Baseline confirmation | All work was done in a fresh clone of the latest GitHub `main` (`d:\hashem\work\Reservia\reservia_latest`). The older local copy (`Reservia Portal`) was not used or changed. |

---

## B. Implementation Summary

### Proposal Options (Part B)
- **Option-scoped editing (P2).** An A | B | C switcher sits above the tabs. Every option tab shows an "Editing option B" label. Every revision request carries `?option=`, and a request-scoped "option view" on the server makes each save, recalculation, line override, supplier or vendor choice, item pick, manual line, price refresh, applied pricing config and BOQ export read and write that option only.
- **Option management.**
  - **P3:** removing an option asks for confirmation, names the option and says it cannot be undone. The server and the UI refuse to remove the Recommended option, the accepted option or the last option.
  - **P4:** the capacity column shows design kWp, plus battery kWh for hybrid.
  - **P5:** "Set as Recommended" is in the Actions menu.
  - **P1:** each option has an "Include in proposal" tick. At least one option stays ticked, and the Recommended option is always ticked.
- **Proposal (P1).**
  - The customer copy has a 9-column comparison table on the first price page: option, kWp, battery kWh, yearly generation, price excl. VAT, price incl. VAT, price per kWp, payback and warranty. The Recommended row is bold. After it comes one section per option.
  - The internal copy adds COGS, GP %, EBITDA %, the approval tier and the reasons, per option.
  - The Opportunity Executive Review did not exist in the codebase. It is new: a side-by-side panel of the options on the Approvals tab, shown to the selling roles on deals above EGP 1.5M.
- **Approvals (P6).**
  - One approval covers the whole set. Its tier comes from the lowest-GP option, and the Approvals tab shows it as "Tier set by option C, GP 36.0%"; roles that may not see GP get the text without the figure.
  - Any edit to any option, and adding or removing an option, resets the set's approval.
- **Won (P8).** Won already required the accepted option. Recording it now writes the accepted option to the stored revision fields that Create PR, the ERP budget, the exports and the bonus read, so only the accepted option flows downstream.
- **Missing technical data (P9).** The error now names every missing battery field per item, for example "capacity (Ah); rated discharge power (kW)", and returns `details.missingTechnicalData`. On every engineering form and the BOQ tab, the item name links to Materials, already searched for that item. No value is ever filled in.
- **Templates (P7).** Partial. Only the Scope template C, "with O&M", is built. See F.

### CRM Lead Form (Part C)
- **L1 Comments:** a box of up to 1,000 characters on New Lead and Edit Lead, and as a timeline entry type. Each comment is a timeline entry with its author and date. Proposals never read the timeline (guarded by a test).
- **L2 / L6 Size:** "Approx. system size (kWp)" is required: above 0, at most 2 decimals. The error names the field. On O&M-contract and service-call leads the field is called "Installed system size (kWp)".
- **L3 Size helper:** a server-side port of the website configurator.
  - Homes use the household tariff slabs, 95% of use, rounded down to 0.5 kWp.
  - Factories and other sites use EGP 2.55/kWh.
  - Farms use HP × 0.746 × 1.4.
  - The yield is 1,951 kWh/kWp, as the note says. A villa with a EGP 3,500 bill gives 7.0 kWp; a farm with a 40 HP pump gives 41.8 kWp.
  - The user presses "Use" to accept the suggestion, or types over it.
- **L4 Size everywhere:**
  - "Estimated capacity, kWp" is mandatory on the Deal Engine New Project form, with the same rule.
  - CSV, website and ad leads without a size are still saved, and show a "Size missing" badge in the lead list and on the lead.
  - A new stage rule, `SIZE_REQUIRED`, blocks any move past Contacted until a size is entered. The MD cannot override it.
- **L5 Gap flag:** the project shows "Estimate vs design" with the gap %. It is flagged red above 30% in either direction. Example: lead 50 kWp, design 80 kWp gives +60%, flagged.

### O&M Contracts (Part A)
- **New record type.** `CommercialOmContract`, category "O&M Services", code series OMS-000001. It is never a solar project, so the EPC revisions, approvals and ERP project of a parent deal are only read, never written.
- **Three ways to create one:**
  - **M5, from a Won project:** "Add O&M contract" gives DEAL-xxx-OM1, then OM2.
  - **M6, standalone:** for any existing customer, ours or a third-party system.
  - **M1, from a CRM lead:** a lead with Deal type "O&M contract" or "Service call" opens an O&M record at Request Proposal instead of a solar project.
- **Lead fields (M1 to M3).**
  - **M1:** Deal type has four values: New system (default), O&M contract, Expansion, Service call.
  - **M2:** O&M leads also capture the inverter brand, commissioning year and "Built by Reservia". A third-party system needs a condition survey before pricing.
  - **M3:** a search of existing customers by name, phone or customer number lists each customer's projects. Linking never creates a duplicate.
- **M4: O&M section on a solar offer.**
  - The BOQ gets an "O&M (annual service)" section, off by default, set per option. For example, option C "with 3-year O&M".
  - Quantity is the design kWp; the rate is the policy's EGP per kWp per year; the minimum fee applies.
  - The proposal prints it as a separate yearly fee under the EPC price. It never enters the EPC net, GP, approval or ERP budget.
- **M7 / M8: cost build and price.**
  - **M7:** the cost build uses the note's section A4 line types, each with quantity, unit, rate, region and a reason. "Insurance and other" requires a reason.
  - **M8:** price = cost × the O&M markup, but never below the minimum fee.
  - The screen shows the price per kWp per year, the tier price and the minimum fee. Red flags appear when the price is below cost, the cost is above the tier price, or the fee is below the tier price.
- **M9 approval.** The MD must sign, with a reason, when the contract value is above EGP 1.5M, the GP is below 15%, or there is any red flag. A price change after approval resets the approval.
- **M10 proposal.** An O&M proposal PDF on the company letterhead: scope by tier, visit calendar, response times, exclusions, yearly fee, escalation ("to be agreed" until the MD decides), term, quarterly-in-advance payment and renewal terms.
- **M11 Won.** Won creates the service-contract schedule on the record:
  - quarterly invoices in advance, summing exactly to the yearly fee × the term;
  - visit and cleaning work orders, per the tier's scope;
  - a renewal reminder 60 days before expiry, which is also written to the CRM lead's timeline.
- **Policy as data.** The tier rates, minimum fees, escalation, payment terms and reminder days live on the versioned, audited pricing configuration (`engine.om`). The MD edits rates, minimum fees and escalation on a new Pricing Config card.

### ERP Integration
- **No change to the EPC Won → ERP handover.** O&M records never call it.
- **M11 builds a schedule only.** It does not create ERP invoices or journal entries; nothing is posted to accounting automatically (see F).

### Dashboard and Reporting (M12)
- The Deal Engine dashboard has a separate O&M row: active and won contracts, open O&M pipeline, recurring O&M revenue a year, and won O&M contract value. The money figures are for selling roles only.
- O&M contracts never count in the EPC project value, GP or win share.
- The codebase has no separate "Deal Register" screen. O&M contracts are listed on their own "O&M Contracts" page (see F).

### Security and Permissions
- **O&M money is selling information.**
  - Prices, cost builds, GP, invoice amounts and the proposal PDF go to the selling roles only (MD, S&C Director, BDM, Marketing, Sales). The API strips them for everyone else.
  - Creating, editing, issuing, Won and Lost on O&M contracts are for the MD, S&C Director and BDM. Approval follows M9: the MD is required whenever the price needs it.
- **O&M section on a solar offer:** the MD, S&C Director, BDM and Sales can set it. Technical cannot.
- **Option-scope parameter:** only A, B or C is accepted (400 otherwise). Purchase requests and their procurement status ignore it and always read the accepted option.
- **GP figures:** the P6 tier text and the Executive Review strip GP for roles without selling access.
- **No new admin rights**, and no new dependencies.

---

## C. Detailed Change Log

### Part B, Proposal Options

| ID | What was changed | Created | Modified | DB | Status |
|---|---|---|---|---|---|
| **P1** | Comparison table on the first price page with all 9 columns, Recommended highlighted, then one section per option. The internal copy adds COGS, GP %, EBITDA %, approval tier and reasons per option. "Include in proposal" per option: at least one, Recommended always, server-enforced. The Opportunity Executive Review is a new side-by-side panel on the Approvals tab (selling roles, deals above EGP 1.5M). The short warranty text for the comparison table is a Pricing Config setting. | `option-set-approval.tsx` | `proposalService.js`, `proposalPdf.js`, `revisionOptions.js`, `revisionService.js`, `revisionController.js`, `revisionRoute.js` (`PATCH /:id/options/:key/include`), `approvalService.js` (`executiveReview`), `dealEngineSettings.js` (`warrantySummary`), `option-switcher.tsx`, `approvals-tab.tsx`, `proposal-text-card.tsx`, `types/commercial.ts` | Additive: `options[].includeInProposal` (default true) | **Completed** (MD visual review of the PDFs is in the B3 retest) |
| **P2** | A, B, C pills above the tabs and an "Editing option X" label on the Engineering Input, BOQ, Pricing, Pricing Config and Feasibility tabs. A request-scoped option view in `AsyncLocalStorage`, plus model hooks: the loaded revision shows the chosen option, saves write back into that option, and the stored top level always holds the accepted option, else A. Every revision request from the project page carries `?option=` (`usePrivateRequest` plus `OptionViewContext`). | `middleware/commercialOptionScope.js`, `_shared/optionView.ts` | `revisionOptions.js` (rewritten), `commercialRevisionModel.js` (hooks), `revisionService.js`, `approvalFingerprint.js`, `revisionRoute.js`, `revisionController.js`, `hooks/usePrivateRequest.ts`, `projects/[id]/index.tsx` | None (in-memory view; storage shape unchanged) | **Completed** (one known limitation, see F) |
| **P3** | The confirmation names the option and says it cannot be undone. Removing the Recommended, accepted or last option is refused by the server, and the UI hides Remove for them. Removing an option resets the set's approval. | n/a | `revisionOptions.js`, `revisionService.js`, `option-switcher.tsx` | None | **Completed** |
| **P4** | Capacity = design kWp, plus battery kWh for hybrid, read from the option's stored result. Shows "-" when the result has no figure (never estimated). | n/a | `revisionOptions.js` (`optionCapacity`), `revisionController.js`, `option-switcher.tsx` | None | **Completed** |
| **P5** | "Set as Recommended" in Actions; exactly one option is Recommended, and it is always included in the proposal. | n/a | `revisionOptions.js`, `option-switcher.tsx` | None | **Completed** |
| **P6** | One approval for the set, with its tier from the lowest-GP option: "Tier set by option C, GP 36.0%" on the Approvals tab (GP hidden for roles without selling access). Any edit to any option, or adding or removing one, resets the set. | n/a | `approvalService.js` (`optionTierSummary`, `optionTierSummaryForRole`), `revisionController.js`, `approvals-tab.tsx`, `option-set-approval.tsx` | None | **Completed** |
| **P7** | Scope template C, "with O&M": "Add option" can create the copy with the O&M section already on (tier and term chosen). The Size and Equipment-tier templates were not built. | n/a | `revisionService.js` (`addOption`), `revisionController.js`, `option-switcher.tsx` | None | **Partially Completed** (Size and Equipment tier **Blocked**, see F) |
| **P8** | Won requires the accepted option (existing). Recording it now makes the accepted option the stored top level, so Create PR, the ERP budget, BOQ exports, bonus and dashboard read only that option; no option is overwritten. | n/a | `projectController.js` (`selectOption`), `revisionOptions.js` (`setAcceptedOption`) | None | **Completed** (live Won test by the MD still to do) |
| **P9** | The error names every missing battery field per item (voltage, capacity (Ah), rated discharge power) and returns `details.missingTechnicalData`. The item key links to Materials, already searched for that item, on the hybrid, on-grid, off-grid and pumping forms and the BOQ tab. Nothing is fabricated. | `_shared/ErrorWithItemLinks.tsx` | `boqService.js` (`missingBatteryData`), `materials/index.tsx` (`?q=`), the four engineering forms, `boq-tab.tsx` | None | **Completed** (the Newmax battery data is a Procurement task) |

Backend changes, frontend changes and integration changes for each item are the files listed above. No external integration changed for Part B.

### Part C, CRM Lead Form

| ID | What was changed | Created | Modified | DB | Status |
|---|---|---|---|---|---|
| **L1** | Comments box (up to 1,000 characters) on New Lead and Edit Lead, and as an entry type on the timeline form. Each comment is a `comment` timeline activity with its author and date; Edit adds a new comment and never rewrites an old one. Proposals never read lead activities (test-guarded). | `crm/_shared/lead-size-field.tsx` (`LeadCommentsField`) | `utils/crm/constants.js`, `leadValidators.js`, `leadService.js` (`addComment`), `leadController.js`, `leadRoute.js` (`POST /leads/:id/comments`), `lead-modal/index.tsx`, `lead-edit-details.tsx`, `leads/[id]/index.tsx`, `types/crm.ts` | Additive enum value `comment` | **Completed** |
| **L2** | "Approx. system size (kWp)" is required on New Lead: above 0, at most 2 decimals, and the error names the field. On Edit, the size may be left out but never cleared or made invalid. | `utils/crm/leadSize.js`, `crm/_shared/lead-size.ts` | `leadValidators.js`, `leadService.js`, `lead-modal/index.tsx`, `lead-edit-details.tsx` | None (`systemSizeKwp` existed) | **Completed** |
| **L3** | Size helper: the website configurator rules ported to the server, with the note's 1,951 kWh/kWp. Endpoint `POST /crm/leads/size-suggestion`; the UI asks the server and the user accepts or overwrites. | `utils/crm/leadSize.js` (`suggestSize`), `lead-size-field.tsx` | `leadController.js`, `leadRoute.js` | None | **Completed** (yield decision in F) |
| **L4** | The same size rule on the Deal Engine New Project form ("Estimated capacity, kWp" required). CSV, website and ad leads without a size are saved with "Size missing" (lead list and detail). New stage rule `SIZE_REQUIRED`: no move past Contacted without a size; not overridable. A repeat enquiry that brings a size fills a missing one. | n/a | `stageRules.js`, `leadService.js`, `dealEngineLeadService.js`, `create-project-modal.tsx`, `leads/index.tsx`, `leads/[id]/index.tsx` | None | **Completed** (behaviour change for older leads, see F) |
| **L5** | The lead size travels as the project's estimated capacity (existing handoff). "Estimate vs design" with gap % on the project Overview, flagged above 30%. Also returned as `capacityCheck` on the project and `capacity` on the revision. | `utils/commercial/capacityGap.js` | `projectController.js`, `revisionController.js`, `overview-tab.tsx`, `types/commercial.ts` | None | **Completed** |
| **L6** | O&M-contract and service-call leads label the field "Installed system size (kWp)", and it is mandatory. | n/a | `leadSize.js`, `lead-size.ts` | None | **Completed** |

### Part A, O&M Contracts

| ID | What was changed | Created | Modified | DB | Status |
|---|---|---|---|---|---|
| **M1** | Deal type on New Lead and Edit Lead: New system (default), O&M contract, Expansion, Service call. O&M contract and Service call open an O&M record at Request Proposal instead of a solar project. Their Won is gated on that record being issued, and Won or Lost in the CRM flows to it. | n/a | `leadModel.js` (`dealType`), `leadSize.js`, `leadValidators.js`, `leadService.js`, `commercialHandoffService.js` (`syncOmLeadEvent`, Won gate), `lead-modal/index.tsx`, `lead-edit-details.tsx`, `lead-size.ts` | Additive field (default `new_system`) | **Completed** ("Expansion" behaves as New system, see F) |
| **M2** | O&M lead fields: installed size, inverter brand, commissioning year, built by Reservia. A third-party system makes a condition survey mandatory before approval or pricing. | `crm/_shared/lead-om-fields.tsx` | `leadModel.js` (`om.*`), `leadValidators.js`, `leadService.js` | Additive sub-document | **Completed** |
| **M3** | O&M lead links to an existing customer: search by name, phone or customer number, which lists that customer's projects (`GET /crm/leads/customer-search`). The lead stores `customer` and `om.project`. The O&M record uses that customer, or the existing customer with the lead's phone; no duplicate customer is created. | `lead-om-fields.tsx` | `leadController.js`, `leadRoute.js`, `leadService.js` (`assertOmLinks`), `omContractService.js` | Additive field `customer` | **Completed** |
| **M4** | The BOQ's "O&M (annual service)" section, off by default and set per option (only the choice is stored). The fee is computed when shown, from the current design kWp and the MD's policy, with the minimum fee applied. The proposal prints it under the EPC price as a separate fee; EPC net, GP, approval and ERP budget are untouched. | `services/commercial/omSection.js` | `commercialRevisionModel.js` (`omSection`), `revisionOptions.js` (`OPTION_FIELDS`), `revisionService.js` (`setOmSection`, carry-forward), `revisionController.js`, `revisionRoute.js` (`GET`/`PATCH /:id/om-section`), `proposalService.js`, `proposalPdf.js`, `boq-tab.tsx`, `om-project-panels.tsx` | Additive Mixed fields | **Completed** (M-T2 figure conflict, see F) |
| **M5** | "Add O&M contract" on a Won project (MD, S&C Director, BDM) creates DEAL-xxx-OM1, then OM2. The installed size is the accepted revision's design kWp, else the project's estimated capacity. The EPC project and revision are proven unchanged by a test. | `om-project-panels.tsx` (`OmContractsPanel`) | `projects/[id]/index.tsx` | New collection (below) | **Completed** |
| **M6** | Standalone O&M project for any existing customer, ours or third-party, one or more sites. Category "O&M Services", code OMS-000001. | `models/commercial/commercialOmContractModel.js`, `services/commercial/omContractService.js`, `controller/commercial/omContractController.js`, `routes/commercial/omContractRoute.js`, `om-contracts/index.tsx`, `om-contracts/[id]/index.tsx`, `om-contracts/_shared.tsx` | `projectCodeService.js` (OMS prefix), `routes/index.js`, `App.tsx`, `paths.ts`, `layout-commercial.tsx` | New collection `commercialomcontracts` | **Completed** |
| **M7** | Cost build lines from the note's section A4 list (personnel, transport, vehicle, equipment, per diem, accommodation, consumables, spares, monitoring, subcontract, insurance and other). Each line has quantity, unit, rate, region and reason; "other" needs a reason. Total = Σ qty × rate. Rates are entered by the user; they are not pulled automatically from HR, the Rates matrix or an instrument register. | `utils/commercial/omPolicy.js` (`COST_LINE_TYPES`, `costLine`) | n/a | Stored on the O&M record | **Partially Completed** (automatic rate sources, see F) |
| **M8** | Price = cost × O&M markup (same markup formula as EPC), never below the minimum fee. The screen shows the price per kWp per year, tier price and minimum fee. Red flags: below cost, cost above tier price, fee below tier price. Tier rates, minimum fees and escalation are MD-editable data on the pricing config. O&M levers are validated on the server (`engine.om.levers`), but there is no UI field for them yet; until set, the EPC levers apply and the screen says so. | `omPolicy.js` (`priceContract`, `validateOm`, `OM_DEFAULTS`), `pricing-config/om-policy-card.tsx` | `dealEngineSettings.js` (`engine.om`), `pricing-config/index.tsx` | Config block (no schema change) | **Partially Completed** (O&M lever UI) |
| **M9** | GP on the yearly value. The MD must sign, with a reason, if the contract value (fee × years) is above EGP 1.5M, the GP is below 15%, or there is any red flag; otherwise the MD, S&C Director or BDM approve. Issue needs an approved, unchanged price; a price change resets the approval. | n/a | `omContractService.js` (`approve`, `issue`, fingerprint) | n/a | **Completed** (single sign-off, not the EPC 3-stage workflow, see F) |
| **M10** | O&M proposal PDF on the letterhead: systems covered, scope by tier, visit calendar, response times, exclusions, fee, escalation, term, payment and renewal. Draft watermark until issued; selling roles only. | `services/commercial/omProposalPdf.js` | `proposalPdf.js` (exports the letterhead helpers) | n/a | **Completed** (wording, especially exclusions, needs MD/legal review) |
| **M11** | Won creates the service contract SC-OMS-xxxxxx on the record: quarterly invoices in advance, visit and cleaning work orders, renewal reminder 60 days before expiry (also on the CRM lead timeline), and `GET /commercial/om-contracts/renewals`. | n/a | `omContractService.js` (`buildSchedule`, `markWon`) | Stored on the record | **Partially Completed** (no ERP invoices, contract module or work-order module, see F) |
| **M12** | Separate O&M KPIs on the Deal Engine dashboard; O&M never counted in EPC totals. "O&M Contracts" list page. | n/a | `dashboardController.js`, `dashboard/index.tsx` | n/a | **Partially Completed** (no Deal Register screen exists; O&M bonus rule is an MD decision) |

---

## D. Testing Report

All database tests ran against a **local** MongoDB replica set (`127.0.0.1:27017`, replSet `testset`), one database per file. The production `.env` database was never touched.

### New tests (all passing)

| File | Tests | Covers |
|---|---|---|
| `backend/server/test/commercial/optionsDevNoteRev01.test.js` | 13 | P2 (recompute, line pricing, read view, create revision in scope), P3, P5, P1 include and Executive Review, P4, P6, P8, P9 (two tests) |
| `backend/server/test/commercial/optionProposal.test.js` | 4 (1 new, 1 adjusted) | P1 proposal data |
| `backend/server/test/crm/leadSizeCommentsRev01.test.js` | 16 | L-T1 to L-T6, L1 to L6 |
| `backend/server/test/commercial/omContractsRev01.test.js` | 16 | M-T1 to M-T8, M4 per option, M9, M10, P7 Scope template, policy validation |
| `frontend/.../rev01-options.test.tsx` | 11 | P1, P2, P3, P4, P5, P6 UI, P9 link |
| `frontend/src/pages/crm/_shared/lead-size.test.tsx` | 7 | L-T1, L1, L2, L3 helper, L5, L6 |
| `frontend/src/pages/commercial/om-contracts/om-rev01.test.tsx` | 6 | M1, M2, M3, M4 card, M5 panel |

### Regression

Each suite is compared with the same suite on HEAD `bea530f`/`bd3591d`, before this work.

| Suite | Before | After | Same failures as before? |
|---|---|---|---|
| Backend `test/commercial` | 485 pass / 37 fail | 515 pass / 37 fail (+30 new tests) | Yes - the identical 37 failing tests |
| Backend `test/crm` | 281 pass / 5 fail | 297 pass / 5 fail (+16 new tests) | Yes - the identical 5 |
| Backend `test/import` | 88 pass / 6 fail | 88 pass / 6 fail | Yes - the identical 6 |
| Frontend `tsc -b` | clean | clean | n/a |
| Frontend `npm run test:unit` | 77 pass | 77 pass / 0 fail | n/a |
| Frontend `npm run test:component` | 7 files | 10 files, 63 pass / 0 fail | n/a |
| Frontend `vite build` | ok | ok | n/a |

**Fixture updates.** Some existing fixtures created leads or projects without a size and then moved them forward. The new L4 rule refuses that, so those fixtures were given one:
- CRM fixtures: `systemSizeKwp: 10`.
- Deal Engine project fixtures: `estimatedKwp: 80`.

No assertion was weakened.

**Pre-existing failures.** These fail identically on HEAD and are not caused by this work:
- `commercialWorkflow` (10).
- `supplierDiscountIntegration` (3): "Daily energy use (kWh) is required" fixtures.
- `linePricing` (2).
- `confidentialityApprovals` (1): this one is a real finding. On HEAD, the Procurement role receives a price. It was not fixed here; see F.
- `priceBookA4A5` (1), `pricingV13` (2), `projectPricingConfig` (4), `pricingConfigSalesLimits` (1), `supplierApproval` (1), `wonToErpHandover` (2).
- CRM: `leadService` (4, 403 fixtures) and `changeRequest2Acceptance` (1).
- Import: 6.

### Acceptance tests from the note

| Test | Result |
|---|---|
| L-T1 Save without size | Pass: blocked; message names "Approx. system size (kWp)" |
| L-T2 Villa EGP 3,500 | Pass: 7.0 kWp, user accepts or edits |
| L-T3 Farm 40 HP | Pass: 41.8 kWp |
| L-T4 Two comments, two users | Pass: both on the timeline with author and date; not in any proposal |
| L-T5 CSV row without size | Pass: imported, "Size missing", blocked past Contacted (even for an MD override) |
| L-T6 50 kWp vs 80 kWp | Pass: +60%, flagged |
| M-T1 O&M lead, existing customer | Pass: linked, no duplicate customer, no solar project. The O&M record is opened at Request Proposal, the stage at which every lead reaches the Deal Engine. |
| M-T2 100 kWp factory, Standard, 3 years | **Pass with a conflict.** The section, separate fee and unchanged EPC net/GP all pass. But the minimum fee applies (EGP 60,000/yr), so the result is not the note's 100 × 400 × 3. See F. |
| M-T3 5 kWp home Essential | Pass: EGP 14,500 |
| M-T4 Add O&M on Won | Pass: DEAL-xxx-OM1, then OM2; EPC project and revision byte-identical |
| M-T5 Standalone third-party | Pass: O&M Services, OMS-000001, condition survey required before pricing |
| M-T6 Cost above tier | Pass: red flag; BDM refused; MD needs a reason |
| M-T7 Won O&M | Pass: 12 quarterly invoices in advance (3 years), visits and cleanings, renewal reminder 60 days before expiry, CRM note |
| M-T8 Dashboard | Pass: separate O&M KPIs |

**Not tested:**
- The PDFs were checked for generation and data, not looked at visually.
- No live browser session was run against the real app.
- DE-CR-OPT-01 retest items T1 to T7 and T10 on ONG-000005 are the MD's B3 retest.

---

## E. Database and Deployment Notes

**New collection:** `commercialomcontracts` (model `CommercialOmContract`). Indexes:
- unique `code`;
- `customer`;
- `status`;
- unique (`parentProject`, `sequence`) when `parentProject` is set.

**Additive fields** (no migration needed; older documents read the defaults):
- `CrmLead`: `dealType` (default `new_system`), `om { inverterBrand, commissioningYear, builtByReservia, project }`, `customer`.
- `CrmActivity.type`: new enum value `comment`.
- `CommercialRevision`: `omSection` (top level and per option); `options[].includeInProposal` (default true).
- Pricing configuration: `engine.om` (stored in the existing Mixed `engine` block) and `proposal.warrantySummary`.
- Counters: a new sequence `commercialProjectCode:OMS`, created on first use.

**Environment variables:** none new.

**Backfill:** none required. Existing leads without a size show "Size missing" and cannot move past Contacted until a size is entered (see F).

**Deployment steps:** deploy the backend and frontend together, because the frontend sends `?option=` and calls the new endpoints. No scripts to run.

**MD configuration after deployment** (Pricing Config, global):
1. Confirm or edit the O&M tier rates and minimum fees (A2 proposed starting values are pre-filled).
2. Set the yearly escalation, or leave it as "to be agreed".
3. Edit the warranty short text for the comparison table if needed.
4. If the O&M markup should differ from EPC, give the O&M levers. This is API-only for now.

---

## F. Remaining Issues

### Development work still required
1. **P7, Size and Equipment-tier templates: Partially Completed (18 Dec 2026, see I6).** Built for On-Grid C&I and Utility Scale: Size = % of yearly consumption at the design yield, sized by the existing engine; Equipment tier = the module / inverter the MD sets in Pricing Config.
   - Still open: there is no roof-area limit in the Deal Engine (the engineer checks the roof), and no rule for scaling Hybrid, Off-Grid or Pumping designs.
   - The DE-CR-OPT-01 §3/§11 text is still not in the repository; the MD should confirm the behaviour.
2. **P2, known limitation.** A few background writers update only the stored top level, which is the accepted option (or A): the Price Book admin's "price changed" flags, the price-list upload flags and Create PR's ordered quantities. So a "prices changed" flag can be missed on a non-viewed option until it is recalculated. User edits are fully option-scoped. There is also no optimistic locking, the same as before this work.
3. **M7, automatic rate sources.** The rates are typed in; the region is recorded per line. Pulling them from HR salary data, the Rates matrix (transport, hotel) and an instrument register needs those sources to be agreed and an instrument register built.
4. ~~**M8, O&M lever UI.**~~ **Done 18 Dec 2026** (see I5): the five O&M levers are editable on the O&M policy card.
5. **M11, ERP side.**
   - The service contract, quarterly invoice schedule and work orders are stored on the O&M record and shown on its page. No ERP sales invoices, journal entries or ERP work-order records are created; the ERP has no service-contract module, and automatic posting must not be guessed.
   - The renewal reminder is a CRM timeline entry plus the `/renewals` list. It is not an e-mail or task notification.
6. **M12.**
   - There is no separate "Deal Register" screen in the codebase to extend. O&M has its own list and dashboard KPIs.
   - CRM reports, such as the CRM dashboard and lead export, do not yet split by deal type.
7. **M9.** O&M uses one approval step (MD when required, else MD, S&C Director or BDM), not the EPC 3-stage workflow. The note says "the current GP approval matrix applies to the yearly O&M value"; the MD should confirm whether Stage 1 and Stage 2 sign-offs are also wanted for O&M.
8. **M1, "Expansion".** It behaves like New system (opens a solar project). The note gives no other rule.
9. **Pre-existing security finding (not fixed, out of scope).** On HEAD, Procurement receives a price, caught by the `confidentialityApprovals` A1 test. It should be fixed separately.

### Decisions requiring MD approval
Items 1, 2, 4 (escalation) and 5 were decided by the MD on 17 Dec 2026 and are now built; see **H**.

1. ~~**M-T2 conflict.**~~ **Decided:** the minimum fee applies (see H1).
2. ~~**L3 yield.**~~ **Decided:** one yield in Pricing Config, 1,951 for now (see H2).
3. **A2 rates and minimum fees** stay the "proposed starting rates" until the MD approves them (confirmed 17 Dec 2026). They are pre-filled and editable.
4. **A7 decisions:**
   - O&M markup policy: until set, the EPC levers apply.
   - Yearly escalation: **decided**, a fixed 10% (see H4).
   - O&M bonus rule: **confirmed 17 Dec 2026**, M12 stays as written. O&M does not count toward the EPC won bonus until the MD sets the rule.
5. ~~**L4 effect on existing leads.**~~ **Decided:** leads already past Contacted are not blocked (see H3).
6. **M10 wording.** The O&M proposal's exclusions and response-time text need MD and legal review before first external use.

### Procurement data requirements
- **P9:** complete the battery technical data, nominal voltage, capacity (Ah) and rated discharge power (kW), for the Newmax LiFePO4 items. The error now names exactly which fields are missing per item and links to it.

### Deployment tasks
- Deploy the backend and frontend together.
- Then the MD reviews the O&M policy card, and runs the B3 retest on ONG-000005: three options, customer and internal copies, Executive Review, and removing the Recommended option blocked.

---

## H. MD Decisions of 17 Dec 2026 (follow-up)

Committed and pushed (Portal `bb60ca8`, website `27ea090`); not deployed (see G).

### H1. Minimum fee in the offer's O&M section (M-T2): Completed
- The minimum annual fee applies.
- A 100 kWp factory on Standard for 3 years: 100 × 400 = EGP 40,000 is below the EGP 60,000 minimum. So the fee is EGP 60,000 a year, and EGP 180,000 over 3 years.
- The offer now carries a `minimumFeeNote`. The BOQ's O&M card shows it as a note under the fee, and the solar proposal's O&M line says "minimum annual fee of EGP 60,000 applied".
- Files:
  - `services/commercial/omSection.js`, `services/commercial/proposalPdf.js`;
  - `om-project-panels.tsx`;
  - tests: `omContractsRev01.test.js` (M-T2 now asserts 60,000 / 180,000 and the note), `om-rev01.test.tsx`.

### H2. One yield for the CRM size helper and the website calculator (L3): Completed
- **The value.** Pricing Config holds the one value: `engine.yield.quickEstimateKwhPerKwp`, default 1,951, editable between 800 and 2,600 on the Deal Engine settings card.
  - The Deal Engine design yield (1,734, used to price proposals) is separate and unchanged.
- **CRM size helper.** `POST /crm/leads/size-suggestion` reads the value through `pricingConfigService.quickEstimateYield()`.
  - That read never creates a config.
  - The basis text shows the yield used.
- **Website.** The public feed `GET /website/public/site` carries it as the optional `estimator.yieldKwhPerKwp`.
  - It is part of the content hash, so the live-status card shows the website as behind until a rebuild.
  - Saving a new value in Pricing Config starts the same website rebuild a Publish does. This is best-effort and does nothing where the deploy hook is not configured.
- **Website repository (`reservia_website`).**
  - The calculator's `YIELD` comes from the feed; the default, without a feed, is 1,951.
  - The assumptions line prints the yield.
  - The Residential "Example villa" figures and the villa landing-page stat used to be typed in. They are now computed by the calculator (`referenceVilla()`), so they follow the yield.
- **Effect on the public website at 1,951** (it was 1,750). These are calculator output, not new assumptions:

| Figure | At 1,750 | At 1,951 |
|---|---|---|
| Reference villa (1,200 kWh/month, 120 m²): size and price | 6 kWp, about EGP 184,000 | unchanged |
| Reference villa: production | about 10,500 kWh | about 11,700 kWh |
| Reference villa: saving | about EGP 36,800 a year | about EGP 38,900 a year |
| Reference villa: payback | 5.3 years (4.8 with tariffs up 5%) | 5.0 years (4.6) |

- **FAQ copy.** The FAQ text "Do small homes pay back?" (keys `tk6_d` and `a_small`) was changed to match the calculator at 1,951:
  - "under about 400 kWh: 10 years or more" became "under about 350 kWh";
  - "8 to 10 years" became "about 8 to 9 years".
  - The calculator gives 10.2 years at 300–350 kWh, 9.3 years at 400 kWh and 7.8 years at 1,000 kWh.
  - **The MD or marketing should review this public wording before the website is deployed.**

### H3. "Size missing" on existing leads (L4): Completed
- `SIZE_REQUIRED` now applies only to a lead moving **from New or Contacted** to a later stage.
- Every new lead and every import starts at New, so it is still covered.
- A lead already past Contacted is never blocked. It keeps the "Size missing" flag on the lead list and detail until sales enter the size.
- Files: `utils/crm/stageRules.js`; test: `leadSizeCommentsRev01.test.js`.

### H4. O&M escalation (A7): Completed
- The policy's `escalationPct` defaults to **10%** and stays editable on the O&M policy card in Pricing Config.
- The O&M proposal prints: "10% a year. The yearly fee is fixed for this term; renewal fees rise by 10% a year."
- The solar proposal's O&M section and the BOQ card show the same.
- **How it is applied.** The contract value stays yearly fee × term, as M-T2 requires (60,000 × 3 = 180,000), so the escalation applies from the first renewal.
  - The system does not yet compute a renewal's escalated fee: a renewal is priced from the policy then in force.
  - **For the MD:** if the 10% should also apply inside a multi-year term (year 2 = 66,000, year 3 = 72,600, total 198,600), that is a change to the contract value and the invoice schedule.

### H5. Unchanged by decision
- O&M tier rates stay as the starting values until the MD approves them.
- The O&M bonus rule stays as M12 is written.

### H6. Tests
- **Backend** (local Mongo replica set only).
  - Commercial: 515 pass / 37 fail. No new failure; one earlier failure ("repeat enquiry on a Lost lead") now passes.
  - CRM: 299 / 5, the same 5 as before.
  - Import: 88 / 6, the same 6 as before.
  - Website: 146 / 1. The one failure, `blogPosts.test.js` "cron tick response reports blog posts too", fails the same way on an untouched copy of `019ed78`.
  - New tests:
    - the yield setting and its validation;
    - the size helper at a given yield;
    - the feed's `estimator`, including that reading it creates no pricing config;
    - L4 for leads past Contacted;
    - M-T2 at 60,000 / 180,000 with the note;
    - escalation at 10%.
- **Frontend.** tsc clean; unit tests 77 pass; component tests 63 pass; vite build OK.
- **Website.**
  - tsc clean; vitest 223 pass, 2 fail. The 2 failures are the same `attribution.test.ts` failures as before the change.
  - A local prerender build shows the new figures in English and Arabic.

---

## I. Client Retest on ONG-000005 (18 Dec 2026): Fixes

The client's retest on ONG-000005 passed P1 to P5, the O&M section under the EPC price, and the 10% escalation in the proposal. These are kept, and are re-checked by the tests in I12. ONG-000005 itself was not opened or changed: there is no production access from this environment, and none was used. Everything below was reproduced and tested on the local test database only.

**Committed and pushed to `main`; not deployed.**

### Status summary

| # | Issue | Status |
|---|---|---|
| I1 | L-T1: Create Lead enabled without a system size | **Completed** |
| I2 | M-T2: C&I project priced at the Home O&M rate | **Completed** (the ONG-000005 sub-type is not confirmed; see I2) |
| I3 | Missing BOQ prices and "PRICE / SIZE NOT AVAILABLE" in the customer proposal | **Completed** (the three lines still need prices; see I3) |
| I4 | C&I payment terms 90/10 instead of 70/20/10 | **Completed**; the milestone wording **Requires MD Approval** |
| I5 | M8: O&M markup policy | **Completed** |
| I6 | P7: Size, Scope and Equipment-tier templates | **Partially Completed** (On-Grid C&I and Utility Scale only; no roof-area check) |
| I7 | Warranty text | **Completed** for the text the company has given; battery warranty **Requires MD / Procurement data** |
| I8 | L5: estimated vs design capacity gap | **Completed** |
| I9 | Feasibility: O&M-included line | **Completed** |
| I10 | O&M rows in the option comparison | **Completed** |
| I11 | Yield 1,951 vs 1,734 | **Investigated**: different by design. A hybrid sizing unit bug was found and fixed; the values **Require MD confirmation** |

### I1. L-T1: mandatory system size: Completed
- **Issue.** On New Lead, the Create Lead button stayed enabled with no system size.
- **Root cause.** Frontend only. The button's `disabled` rule did not include the size check, and the error under the field showed only after a first submit. The backend already refused a lead without a size.
- **Backend.** No change needed. Verified by a new API test: the real `createLeadValidator` and `createLead` behind a stubbed login.
  - `POST /crm/leads` without a size, with 0, or with 3 decimals (7.125) returns **400** with a message naming the field. For an O&M lead the message names "Installed System Size (kWp)".
  - Nothing is saved. 12.5 kWp returns 201.
- **Other entry points (L4).** Deal Engine's own lead step requires `estimatedKwp`. CSV import, the website form, ad leads and WhatsApp still create the lead with the "Size missing" flag. As decided on 17 Dec (H3), the stage move past Contacted is blocked until the size is entered.
- **Frontend.** `components/global/lead-modal/index.tsx`:
  - Create Lead is disabled while the size is missing or invalid.
  - The error shows beside the field as soon as it is touched.
  - A line under the buttons says why Create Lead is disabled.
  - The O&M label "Installed System Size (kWp)" is unchanged.
- **Tests.** `leadSizeCommentsRev01.test.js` (new API test, 19/19 pass); `lead-size.test.tsx` (new test: button disabled, message, 0 refused, 12.5 accepted; 8/8 pass).

### I2. M-T2: O&M rate and minimum fee by segment: Completed
- **Issue.** A C&I project was priced at EGP 650/kWp (Home Standard) instead of EGP 400 (Factory/Commercial Standard), so the EGP 60,000 minimum never applied.
- **Root cause.** `omSegmentFor` matched the words "villa", "home" or "residential" **anywhere in the project sub-type**, before looking at the category. A C&I project whose sub-type mentions a villa (for example the "Villa / Building" choice, or free text such as "factory near the villas") got the Home column, and with it the Home minimum.
  - I could not read ONG-000005's actual sub-type: production is not accessible from here. **The client should confirm which sub-type ONG-000005 carries.**
- **Fix.** `utils/commercial/omPolicy.js`, new `omSegmentBasis`, in this order:
  1. Agriculture Pumping is Farm.
  2. Then the CRM lead segment.
  3. Then the exact Deal Engine sub-type: Villa / Building is Home; Factory, Compound / Commercial, Office / Mall / Retail and O&G Camp are Commercial; Farm is Farm.
  4. Then free text: Home only when it has a dwelling word and no commercial word.
  5. Otherwise Commercial.
- **One segment everywhere.** The same segment chooses the rate **and** the minimum fee. `omOfferFor` (`services/commercial/omSection.js`) is the one function the BOQ card, the customer proposal, the internal copy, the Executive Review and the comparison all read.
  - It returns the segment, its label and the reason ("sub-type Factory", "chosen on the offer").
  - The BOQ card shows "Rate and minimum fee: Factory / commercial (sub-type Factory)".
  - A **Rate segment** selector (Automatic / Factory-commercial / Home / Farm) lets the engineer override it per offer. The choice is saved on the option's O&M section as `segment`.
  - The proposal's O&M line names the rate ("factory / commercial rate").
- **Result for 100 kWp factory, Standard, 3 years.** 100 × EGP 400 = 40,000, below the 60,000 minimum, so EGP 60,000 a year and **EGP 180,000** over 3 years. The minimum-fee note is printed.
  - Escalation is unchanged: fixed within the term, +10% a year from the first renewal (H4).
- **Files.**
  - `utils/commercial/omPolicy.js`, `services/commercial/omSection.js`, `services/commercial/revisionService.js` (`segment` saved);
  - `om-project-panels.tsx`;
  - tests: `clientRetest18Dec.test.js`, `omContractsRev01.test.js`, `om-rev01.test.tsx`.
- **Database.** One optional field, `omSection.segment` (null = automatic). No migration.

### I3. Missing BOQ prices and internal placeholders: Completed
- **Issue.** The customer proposal printed "AC distribution board PRICE / SIZE NOT AVAILABLE"; three BOQ lines had no price.
- **Root cause.**
  - The on-grid engine wrote the internal note "PRICE / SIZE NOT AVAILABLE" **into the line description** when no AC distribution board in the Price Book covers the system size. The proposal printed descriptions as they are.
  - Nothing stopped a customer proposal from being produced with unpriced lines.
- **The three lines.** I rebuilt a design of the same kind locally (On-Grid C&I, about 293 kWp, Hangar Roof) on the bundled Price Book. It leaves exactly three lines without a price. This matches the client's count, but **ONG-000005's own BOQ was not read** (no production access).
  1. **AC Distribution Board.** The largest board in the Price Book is for 100 kWp. This is a Price Book gap.
  2. **AC Cable.** No cable in the Price Book is rated for the AC breaker (above 95 mm²). This is a Price Book gap; issuing was already refused for it.
  3. **DC Circuit Breaker.** A deliberate manual-entry line: the engineer picks the item on the BOQ tab.
  - On a smaller design, AC Cable Lugs can also be unpriced.
  - **No price was invented for any of them.** Procurement must add the board and the cable to the Price Book, or the engineer prices the lines on the BOQ tab.
- **Fix.**
  - `onGridEngine.js`: an uncovered board is now a normal "AC distribution board" line with no price and an internal flag ("No AC distribution board in the Price Book covers 293 kWp (the largest is for 100 kWp) - enter the board and its price on the BOQ tab"). No placeholder text in the description.
  - `proposalPdf.js`: the scope text never prints a board size that is unpriced, or any text matching an internal placeholder.
  - `proposalService.js`: new `unpricedProposalLines`. The **customer** preview and **Issue** are refused (400, with the list of lines) while any line of any printed option has no price. A line with quantity 0 counts as "not needed". The internal copy still previews.
  - Proposal tab: Customer preview and Issue are disabled and a red box lists "Option X (name): line". The `release-check` response carries `unpricedLines`.
- **Tests.**
  - `clientRetest18Dec.test.js`: board flag; unpriced lines per printed option.
  - `boqSupplierComparison.test.js` test 17 was updated: its fixture has unpriced lines, so the customer copy is now refused, naming them, and the internal copy renders.
  - A local PDF render of a three-option revision confirmed the customer copy is refused with the list.

### I4. C&I payment terms 70/20/10: Completed (wording needs MD approval)
- **Issue.** The C&I proposal printed 90/10.
- **Root cause.** The code has no 90/10 text. The default is 40/30/30, so the 90/10 text comes from the **stored production Pricing Config**. There was only one payment-terms text for every category.
- **Fix.** Payment terms by category:
  - `proposal.paymentTerms.byCategory` in Pricing Config (`dealEngineSettings.js`), with the default `'On-Grid C&I': '70% with order, 20% on delivery of modules and inverter to site, 10% on commissioning.'`;
  - `paymentTermsFor(settings, category)` picks the category's text, else the standard text;
  - each option uses its own category, and an option-level override still wins;
  - the small-deal rule is unchanged, and every other category keeps the standard terms;
  - Pricing Config > Proposal has a new field "Payment terms - C&I projects".
- **Requires MD Approval.** The milestone wording of 70/20/10 is mine: it follows the three milestones of the existing standard terms. The MD should confirm or edit it in Pricing Config.
- **Tests.** C&I gets 70/20/10 when the stored standard text is 90/10; Off-Grid and Hybrid keep the standard text; an unknown category is refused. The local PDF render prints 70/20/10 in every option section.

### I5. M8: O&M markup policy: Completed
- **Before.** The O&M levers were validated on the server, but there was no way to set them in the UI.
- **Fix.** The O&M policy card in Pricing Config has a switch "O&M has its own markup".
  - It edits overhead, contingency, profit, sales bonus and engineering incentive (in %), independently of the EPC levers, which are shown alongside for reference.
  - Save is refused if bonus + incentive is 100% or more.
  - Off means the EPC levers apply, as before.
- **Already in place (unchanged, re-tested by M-T6).**
  - The O&M contract page shows the cost build, the markup price, the selected tier rate, the minimum annual fee, the price per kWp a year, the contract value and the GP.
  - Below cost (`BELOW_COST`), cost above the tier price, or below the tier rate needs the **MD with a recorded reason** before the contract can be approved and issued.
- **Files.** `om-policy-card.tsx`, `pricing-config/index.tsx`.
- **Tests.** `omContractsRev01.test.js` 16/16; frontend type check.

### I6. P7: option templates: Partially Completed
- **Before.** Only Scope C ("with O&M") existed.
- **Now.** Pricing Config > **Option templates** (`engine.optionTemplates`) holds two settings:
  - **Size template percentages.** Default 30 / 50 / 70% of yearly consumption, the DE-CR-OPT-01 values quoted in the options report.
  - **Equipment tiers.** Each tier is a name, a PV module and optionally an inverter, picked from the Price Book. The list is empty until the MD sets it, because the Price Book has no "equivalent tier" link and none is guessed.
- **Add option.** The dialog has a **Template** choice: Plain copy / Size X% of consumption / Equipment tier. The Scope switch "with O&M" is still there.
  - **Size template.** It copies the base option, sets kWp = X% × the yearly consumption on its Engineering Input ÷ the design yield (the same yield the feasibility uses, including a site override), then calculates it through the normal engine. Modules, inverter, cables and boards are sized by the existing rules.
  - Without a yearly consumption it is refused; nothing is guessed. The new option's note says the roof must be checked.
  - **Equipment-tier template.** It copies the base option with the tier's module (and inverter, if set), drops any BOQ-tab item pick for those lines, and calculates.
  - A template that cannot be calculated, for example a module missing from the Price Book, adds nothing and resets nothing: it is dry-run first.
- **Limits (why Partial).**
  1. The Deal Engine holds **no roof area**, so the Size template cannot respect a roof limit. The engineer checks it.
  2. Size and Equipment tier are offered for **On-Grid C&I and Utility Scale** only, whose design takes a typed kWp and module. Hybrid, Off-Grid and Pumping size from loads, pumps and batteries, and a rule for scaling them was not given.
  3. The DE-CR-OPT-01 §3/§11 text is not in the workspace. The behaviour follows the description quoted in the earlier options report; **the MD should confirm it.**
- **Files.**
  - backend: `dealEngineSettings.js` (`optionTemplates`, validation), `revisionService.js` (`templateInput`, `addOptionFromTemplate`), `revisionController.js`, `revisionRoute.js` (`GET /revisions/:id/options/templates`, `POST /revisions/:id/options/template`);
  - frontend: new `option-templates-card.tsx`, `pricing-config/index.tsx`, `option-switcher.tsx`.
- **Tests.**
  - Templates as validated Pricing Config data.
  - Size kWp formula, with a site yield; refused without consumption, with an unknown %, or with no tier.
  - Equipment tier input.
  - **End to end on the local database:** an 80 kWp on-grid deal gets B "50% of consumption" = 44.69 kWp (0.5 × 155,000 ÷ 1,734), priced by the engine, with A unchanged, then C at 30%. A fourth option is refused. Hybrid is refused.

### I7. Warranty text: Completed for the given text; battery Requires data
- **Issue.** The comparison's warranty text was incomplete.
- **Root cause.**
  - The **Price Book holds no warranty data at all**; no item has a warranty field.
  - The comparison printed one fixed short text (`warrantySummary`) for every option, whatever equipment it contained, without the brands. It also did not match the fuller delivery-and-warranty paragraph.
- **Fix.** New `proposal.warrantyByEquipment` in Pricing Config: modules, inverter, battery, workmanship.
  - The defaults are **taken word for word from the existing delivery-and-warranty paragraph**: modules "12-year product and 25-year linear performance warranty (manufacturer)", inverter "5-year manufacturer warranty, extendable", workmanship "2 years by Reservia".
  - **Battery is empty**: no battery warranty has been given, so none is printed.
  - `optionWarranty` builds each option's warranty from the equipment **it actually contains** (BOQ lines with a quantity), with the **selected brand** ("Modules (JinkoSolar): …; Inverter (Huawei): …; Workmanship: …").
  - It is printed in the comparison's Warranty column and as a "Warranty:" line in each option's section. An option's own text still wins.
  - Equipment present without a warranty text (for example a battery) is left off the PDF. The Proposal tab shows a yellow "No warranty text for some equipment" box (`release-check` `warrantyGaps`); this does not block.
  - Pricing Config > Proposal has the four fields.
- **Requires data.** The MD or Procurement must give the battery warranty. Per-product warranties would need a warranty field on Price Book items, which is a separate change.
- **Tests.** Equipment-based items with brands; battery gap; per-option gaps. The local PDF render shows the per-option warranty lines.

### I8. L5: estimated vs design capacity: Completed
- **Before.** The check showed only when both figures existed, and read only the project's own estimate.
- **Fix.**
  - The estimate is the project's `estimatedKwp`, else the **CRM lead's system size**, and its source is returned.
  - The design is the saved design kWp of the shown option, plus a check per option.
  - The Overview row is always shown ("not entered on the CRM lead" / "not calculated yet").
  - A red **capacity gap banner** shows on the project page when any option differs from the estimate by more than 30% (50 → 80 kWp = +60%).
  - It is computed on every project read, so it follows a recalculation.
- **Files.** `projectController.js` (`capacityCheckFor`), `types/commercial.ts`, `overview-tab.tsx` (`CapacityGapBanner`), `projects/[id]/index.tsx`.
- **Tests.** 50/80 is +60% and flagged; per option; a redesign to 60 kWp is not flagged; lead fallback on the local database. Component test updated.

### I9. Feasibility: O&M-included line: Completed
- A new box at the top of the Feasibility tab, for the option being viewed: **O&M included** Yes/No, tier, contract duration, yearly fee and contract value, from the same server offer as the BOQ card.
- It says O&M is a separate fee, not in the project cost, price or payback. O&M is not added to the EPC cost, CapEx or GP.
- A role that may not see selling figures sees included / tier / term only.
- **Files.** `om-project-panels.tsx` (`FeasibilityOmIndicator`), `feasibility-tab.tsx`. Component tests added.
- **Note for the MD (existing text, not changed).** The feasibility paragraph prints "O&M is included in the Reservia offer, so nothing is deducted for it" (the `omIncludedInEpc` assumption). The default inclusions text also says O&M is included during the warranty period. With a paid O&M option this may read as a contradiction. **The MD should review that wording.**

### I10. O&M rows in the option comparison: Completed
- Each comparison row now carries `omIncluded`, `omTier`, `omTermYears`, `omYearlyFee` and `omContractValue` from the option's own saved O&M section. The EPC prices are untouched.
- **Customer and internal PDF.** When any option has O&M, a table "O&M (annual service) per option - separate from the system price" follows the comparison (Option / O&M included / tier / duration / yearly fee / contract value), plus the escalation sentence.
  - Local render: A "No - -", B "No - -", C "Yes, Standard, 3 years, EGP 60,000, EGP 180,000".
- **Executive Review.** Five O&M rows per option, using the same `omOfferFor`.
- **Files.** `proposalService.js` (`omComparisonFields`), `proposalPdf.js`, `approvalService.js` (`executiveReview`), `option-set-approval.tsx`, `types/commercial.ts`.
- **Tests.** Comparison rows; Executive Review component test.

### I11. Yield 1,951 vs 1,734: Investigated
Three yields exist, and they are separate on purpose:

| Yield | Where it is set | Value | Used for |
|---|---|---|---|
| Design / feasibility yield | Pricing Config `engine.yield.defaultKwhPerKwp` and `byRegion` (site override per revision) | 1,734 kWh/kWp/yr | Every proposal's yearly generation, payback, NPV and LCOE (on-grid and utility); the Size template; hybrid PV sizing (÷ 365) |
| Quick-estimate yield | Pricing Config `engine.yield.quickEstimateKwhPerKwp` | 1,951 | The CRM lead size helper and the public website calculator only (MD decision 17 Dec, H2) |
| Legacy fallback | `onGridFeasibility.js` `CUSTOMER_FEASIBILITY_DEFAULTS.yieldKwhPerKwp` | 1,800 | Only when no Pricing Config is supplied (old test paths). Not used by any live calculation |

- **1,734 is intentional, not a stray hardcoded value.** It is the C4 Cairo reference. Its recorded basis is "NREL ATB 2024 Class 1; measured Helwan system 1,725 to 1,734 kWh/kWp". It is editable per region.
- **1,951 is the Developer Note L3 value** for quick sizing.
- **Effect.**
  - The website and the CRM helper estimate about **12.5% more generation** per kWp than the proposal. So for the same consumption they suggest a smaller system (×1,734/1,951 ≈ 0.89).
  - The website's savings and payback look better than the proposal's for the same kWp.
  - Proposals, feasibility and payback are **not** affected by 1,951.
- **Bug found and fixed: hybrid PV sizing.** The hybrid rule needs a **daily** yield (kWh/kWp/**day**; its default is 4.75). But whenever the full Pricing Config was supplied, which is every real calculation, the code passed the **annual** 1,734. That sizes hybrid PV about 365 times too small.
  - It now divides by 365: 1,734 ÷ 365 = 4.75, the rule's own default, so the two documented values agree.
  - File: `boqService.js` (`annualToDailyYield`).
  - **Effect:** hybrid revisions calculated before this fix may have far too little PV, and should be recalculated after deployment. Hybrid tests pass (the existing tests used the 4.75 default), and a test was added.
- **Labels.** The Pricing Config card now titles the design yield "Deal Engine design and feasibility yield" and says what it drives, and that the quick-estimate yield is separate.
- **No value was changed.**
- **Proposed correction (Requires MD Approval).** Keep them separate: design and feasibility stay at the conservative measured 1,734; quick estimates at 1,951. If the MD wants the website and the CRM helper to match proposals, set the quick-estimate yield to 1,734 in Pricing Config. That needs no code change and rebuilds the website.

### I12. Tests executed (local MongoDB replica set only)

| Area | Result | Compared with before |
|---|---|---|
| Backend, commercial | 531 pass, 37 fail | The same 37 pre-existing failures (by name); +16 new tests (`clientRetest18Dec.test.js`, all pass) |
| Backend, CRM | 300 pass, 5 fail | The same 5; +1 new test (L-T1 API) |
| Backend, import | 88 pass, 6 fail | The same 6 |
| Backend, website | 146 pass, 1 fail | The same 1 (`blogPosts` cron) |
| Portal frontend | tsc clean; unit 77 pass; component 67 pass; vite build OK | +4 component tests (L-T1 button, Executive Review O&M, Feasibility O&M ×2); 2 updated (`segment` in the PATCH; the L5 row is always shown) |
| Local PDF render | Three-option on-grid revision: customer copy refused (6 unpriced lines listed); internal copy prints the O&M table, per-option warranty with brands, and 70/20/10 | n/a |

- One commercial test briefly went to 38 failures: `boqSupplierComparison` test 17, because the new missing-price block refused its customer preview. The test was updated (I3) and passes.
- **Regression coverage of what passed the retest.**
  - P1–P6: `optionsDevNoteRev01`, `optionProposal`, `revisionOptions`, `optionWonWorkflow`, `optionDashboard`, `rev01-options.test.tsx` all pass.
  - O&M escalation, M-T1 to M-T8: `omContractsRev01` 16/16.
  - L-T1 to L-T6: `leadSizeCommentsRev01` 19/19 and `lead-size.test.tsx` 8/8.
  - The Technical-role supplier discount: `technicalSupplierDiscountVisibility.test.js` 6/6 and `boq-line-pricing.test.tsx` pass.
- **Not done here.** A manual retest on ONG-000005 or a production copy. That is the client's retest after deployment.

### I13. For the MD / client before deployment
1. Confirm or edit the C&I payment-terms wording (I4).
2. Give the battery warranty text, or confirm none is printed (I7).
3. Set the equipment tiers if the Equipment-tier template is wanted, and confirm the Size template rule (I6).
4. Price the three unpriced lines on ONG-000005, or have Procurement add a board above 100 kWp and a cable above 95 mm² to the Price Book (I3).
5. Confirm ONG-000005's sub-type; the Rate segment selector can also set it per offer (I2).
6. Decide on the yields (I11) and review the feasibility "O&M is included" wording (I9).
7. After deployment, recalculate open hybrid revisions (I11).

---

## G. Final Git Status

| Item | Value |
|---|---|
| Baseline commit | `bd3591d` (`main`) |
| Rev 01 commit | `1ffd1e3` feat: Developer Note Rev 01 - proposal options, lead size/comments, O&M contracts (95 files: 67 modified, 28 new) |
| Report status commits | `86d664d` and the commit after it (fixes this table) |
| Current branch | `main` |
| Committed | **Yes**, on the user's explicit approval (17 Dec 2026), with explicit pathspecs |
| Pushed | **Yes**, to `origin/main` |
| Earlier commits made with approval | `0ae8e15` and `bd3591d` (supplier discount for Technical: view, then edit) |
| Deployed | **No.** Deploying to production needs separate approval; see E for the steps. |
| Client retest fixes (section I) | **Committed and pushed to `origin/main`, not deployed.** 33 files in the Portal repo (31 modified, 2 new), committed by explicit path; nothing in the website repo. |
| MD decisions follow-up (section H) | **Committed and pushed** on the user's approval (17 Dec 2026): Portal `bb60ca8` and website `27ea090` (rebased onto `121b4b3`), both on `origin/main`. **Not deployed.** |
