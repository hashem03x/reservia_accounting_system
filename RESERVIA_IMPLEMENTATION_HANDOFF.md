# Reservia implementation handoff (30 Nov 2026 requirements + Withholding Tax)

Living document. Update it after every phase, schema change, test run or blocker.
Status keys: `[x]` completed and verified by an executed test · `[~]` implemented, not fully verified ·
`[ ]` not started · `[!]` blocked or needs a decision.

---

## 1. Requirements and references

| Source | Where | Notes |
|---|---|---|
| **Reservia systems: developer requirements, access and approvals** (12 pages, 30 Nov 2026) | `d:\hashem\work\Reservia\Reservia systems developer requirements, access and approvals.pdf` (outside the repo) | **Primary source of truth.** Replaces the two 30 Nov developer notes and the CRM + Deal Engine parts of the 23 Nov Access and Approval Matrix. ERP and HR rules of 23 Nov stay in force (Part B4). |
| **Developer note: Price Book, BOQ pricing and supplier fixes** (4 pages, 30 Nov 2026) | `C:\Users\moham\Downloads\Developer note Price Book, BOQ pricing and supplier fixes.pdf` (outside the repo) | Supporting detail for A4/A5 (acceptance tests on page 4). |
| Withholding Tax (WHT) requirements | The user's prompt of 30 Nov 2026 (sections 10 and 11) | Not in either PDF. |
| 23 Nov Access and Approval Matrix | Not in the workspace | Referenced by Part B4 (ERP/HR). Ask the user for `Reservia_Access_and_Approval_Matrix_2026-11-23.docx` if an ERP/HR detail is unclear. |

The PDFs are not committed (repo is public; `reports & requirments/` and `xlsx data/` stay out of git). Text extraction: `pdftotext -f N -l N "<pdf>" -` (`/ucrt64/bin/pdftotext`; use **non-layout** mode — layout mode scrambles the B3 and C tables).

### Matrices as reconstructed from the PDF (verify against the PDF before changing)

**B3 Deal Engine** (MD | BDM | Marketing | Sales Eng | Technical Eng):
- Dashboard: Full | View | Hidden | Hidden | View
- Pricing Configuration: Full | Hidden | Hidden | Hidden | Hidden
- Suppliers: Full | View, edit | Admin (add, edit) | View only | View, edit
- Materials (Price Book): Full | View, edit | Admin (add, edit) | View only | View, edit
- Project: Overview, Engineering Input: Full | View, edit | View only | View only | View, edit
- BOQ quantity and unit cost: Full | View only | View only | View only | View, edit
- BOQ category addition % and discount %: Full | Edit | View only | Edit | Edit (sees % only)
- BOQ selling prices, margins, price summary: Full | View | View | View | Hidden
- Feasibility: Full | View | View | View | Hidden
- Proposal: Full | View; print Draft | View | View | Final issued proposal only
- Sign Stage 1: No | No | No | Yes | Yes
- Sign Stage 2: No | Yes | No | No | No (S&C Director also signs Stage 2)
- MD sign-off: Yes | No | No | No | No
- "Hidden" = removed from the page AND refused by the API, including exports and BOQ downloads.

**B2 CRM** (MD | BDM | Marketing | Sales Eng | Technical Eng):
- Dashboard: View, edit | View, edit | View, edit | View | No access
- Leads and pipeline: edit all | edit all | edit all | view all, edit assigned | view assigned only
- Create lead: Yes | Yes | Yes | Yes | No
- Assign "Handled by": Yes | Yes | Yes | No | No
- New → Contacted: Yes | Yes | Yes | assigned leads | No
- Site Visit, Request Proposal: Yes | Yes | Yes | No | assigned tasks only
- → Negotiation: Yes | Yes | Yes | assigned leads | hands back after Request Proposal
- Won/Lost: Yes | Yes | Yes | assigned leads | No (S&C Director keeps setting Won, 23 Nov matrix)
- Performance: View, edit | View, edit | View, edit | No | No
- Integrations: Full admin | No | No | No | No
- Users/roles/settings: Full admin | No | No | No | No

**C Approvals:** Stage 1 = Sales Eng OR Technical Eng (one signature). Stage 2 = BDM AND S&C Director. MD sign-off after Stage 2 only above EGP 1.5M net excl. VAT; MD never signs Stage 1/2. Below-cost discount → MD. Draft print → BDM only. Final issue → BDM, S&C Director or Sales Eng once all stages signed. Won (CRM) → assigned Sales, BDM, Marketing, S&C; MD too above 1.5M. New supplier → proposer (Technical, Marketing, BDM) prepares, S&C Director approves, MD may override, proposer can't approve. Approved for pricing → MD. Supplier delete / item merge → MD only. PO → BDM/Sales/Marketing draft, MD approves and opens, preparer can't approve. HR → line manager then MD; payroll → MD.

---

## 2. Task checklist (phases in the prompt's order)

### Phase 0 – Investigation and continuity
- [x] Read both PDFs fully; reconstructed the B2/B3/C matrices (above)
- [x] Mapped architecture (section 11)
- [x] Created this file and `RESERVIA_NEXT_SESSION.md`
- [x] Baseline build/test status recorded (section 13; executed this session at 1e7782f)

### Phase 1 – Access control and approval foundation
- [x] Generic audit log: `models/system/auditLogModel.js` (append-only), `services/system/auditService.js` (`record`, `list`), `GET /api/v1/audit-log` (MD or platform admin) — tested in `approvalWorkflow3.test.js`. Wiring into each later feature is part of that feature.
- [x] Deal Engine B3 matrix applied (D-8): `utils/commercial/dealEnginePermissions.js` — new matrices (rows boqMarkup, boqSelling, dashboard added), `PRICING_ROLES` = selling (md, cd, bdm, marketing, sales), `canSeeCosts`, `canEditCosts`, `costBoqLine`, `SELLING_INPUT_KEYS`/`COST_INPUT_KEYS`, `guardPriceWrites` (unit cost = md/technical), `shapeRevisionForRole` (Technical gets costs, never selling). Call sites re-routed: materialController + supplierController (costs), revisionController (summaryForRole, PO/procurement status = costs), boqExportService (costs vs pricing summary), createPrService, revisionService.selectBoqLineSupplier (cost editors), dashboardController (dashboard page gate + KPI split), supplierService.EDIT_ROLES (+marketing, technical; sales note removed), proposalController (draft print md/bdm/cd; Technical: issued proposals only, customer copy).
  - Frontend mirror done: `_shared/dealEnginePermissions.ts` (same matrices, `canSeeCosts`, `canEditCosts`, `withoutPriceInputs(input, allowAll, {costs, selling})`), `usePricingAccess` (+canSeeCosts, canEditCosts), nav (`layout-commercial.tsx`: dashboard + Pricing Config by matrix row), on-/off-grid forms, materials page + edit modal (costs), project page (Pricing tab = selling roles only), dashboard (material cost for cost roles), BOQ tab (costs for cost roles; unit cost + supplier choice for cost editors), supplier drawer text. tsc clean.
  - Tests rewritten to Part B3/C: `dealEnginePermissions.test.js` 50/50, `confidentialityApprovals.test.js` 4/4 (A1-A3 B3 visibility incl. Technical costs-not-selling, MD-only Pricing Config, draft print, issued-only proposals; B1-B3 replaced by approvalWorkflow3.test.js; B4 now v1→v3), `commercialWorkflow` "pricing configuration ... MD only" passes (the other 9 failures pre-exist on HEAD), frontend `boq-supplier-tab.test.tsx` 7/7.
  - Real leak found and fixed by the new tests: the recalculation summary sent net/gross to Technical (`revisionController.summaryForRole` now requires selling access).
- [x] Pricing Configuration MD-only (API read + write: `pricingConfigService.canManagePricingConfig` = md; nav link by `pricingPolicy` row) — tested (confidentialityApprovals A1, commercialWorkflow B3)
- [x] Technical Engineer: costs yes, selling never (revision, project, list, dashboard, approvals, recalculation summary, BOQ export, proposals: issued customer copy only) — tested (confidentialityApprovals A1/A2/A3)
- [x] Approval workflow 3 (Part C): Stage 1 = sales (own deal) OR technical; Stage 2 = bdm AND commercial_director (two signatures, `stage2.signatures`); MD sign-off only when required (net > 1.5M, below-cost line `belowCost`, GP < floor = D-7); one person one stage; any change resets all sign-offs; workflow-2 revisions move to 3 on next recalculation. `approvalWorkflow3.test.js` 10/10. Frontend approvals tab shows signatures + MD reasons (tsc clean).
- [x] Proposal: Draft print md/bdm/commercial_director (Sales, Marketing, Technical refused); final issue md/cd/bdm/sales only when APPROVED FOR ISSUE (existing gate); Technical lists issued proposals (no snapshots) and opens the customer PDF — tested (confidentialityApprovals A1)
- [ ] Sales approval limits per person: enforcement hook (limits blank) — moved to Phase 4 (limits apply to the per-line discount); today per-category limits exist (`assertSalesPricingWithinLimits`)
- [x] Roles to create (B1): all already exist in `utils/systemsRegistry.js` (ERP viewer/po_drafter, HR employee/line_manager, CRM bdm/sales/marketing, COMMERCIAL bdm/sales/marketing/technical) — no change needed; provisioning real accounts is an admin task (logins in the PDF, Marketing login "to be issued").
- [~] Security regression tests (Deal Engine done; CRM/ERP/HR in their phases)

### Phase 2 – CRM (A1, B2)
- [x] "Handled by" mandatory (D-2: = `lead.owner`): `stageRules` HANDLED_BY_REQUIRED (403, exact message), can't be cleared (`reassignLead` refuses null), shown as "Handled by" with a red "Not assigned" on the lead page
- [x] BDM assignment list: `GET /api/v1/crm/leads?unassigned=1` (md/admin/bdm/marketing/cd; leads stay where they are)
- [x] "Proposal Sent" → "Request Proposal" (backend `STAGE_LABELS`, frontend `pages/crm/_shared/stage.ts`, lead page help text; key `proposal_sent` + history kept)
- [x] Technical task (D-3): `lead.technicalAssignee` (+At/By, populated), `PATCH /api/v1/crm/leads/:id/technical-assignee` (md/admin/bdm/marketing/cd), lead page control; stage rules SALES_NOT_ASSIGNED / SALES_STAGE_RESTRICTED / TECHNICAL_NOT_ASSIGNED (403)
- [x] Sales edits only leads they handle (PATCH lead, activities, sync retry) but views all; Technical sees only assigned leads (list, detail, pipeline counts, sync log, attachments) — `leadController.leadAccess`
- [x] Performance: md/admin/bdm/marketing/cd (not Sales/Technical); Integrations: md/admin only; CRM Dashboard: not Technical — API routes + nav + route guards (App.tsx)
- [x] Won > EGP 1.5M net needs MD (existing `MD_APPROVAL_REQUIRED`, server); Marketing may set Won (N2)
- [x] D-9: sending a CRM quotation moves the lead to Request Proposal only if the sender may make that move; otherwise it stays with the reason on the timeline
- [x] Audit: `lead.stage.change`, `lead.handledBy.change`, `lead.technicalAssignee.change`
- Tests: new `server/test/crm/crmAccess30Nov.test.js` 10/10 (Part E CRM); existing CRM tests updated to the 30 Nov rules (fixtures now give leads a "Handled by"; Sales no longer moves into Site survey; unassign refused; Marketing may Won): stageRules 21/21, quotationService 5/5, leadAssignment 14/14, leadService 10 pass + 4 pre-existing, changeRequest2Acceptance 25 + 1 pre-existing (all = HEAD baseline).

### Phase 3 – Hybrid (A2)
- [x] CRM lead `systemType` (`on_grid` / `off_grid` / `hybrid` / null = not set; `utils/crm/constants.js#SYSTEM_TYPES`): New Lead modal, lead edit (timeline entry), lead page row, leads list column + filter (`GET /crm/leads?systemType=hybrid|...|none`), export column `SystemType` (appended), dashboard block `systemTypes` (open count/value, won count/value, lost per type; `reportService.getSystemTypeBlock`).
- [x] Lead → Deal Engine: `commercialHandoffService.sectorForLead` - the lead's system type decides the category (on_grid → On-Grid C&I, off_grid → Off-Grid, hybrid → Hybrid); without one the segment mapping is unchanged; sub-type still from the segment. Changing the system type after the project exists never re-types the deal: the lead timeline says to change the project's category (or duplicate it if it has a revision).
- [x] Deal Engine category `Hybrid` (`CATEGORIES`, frontend `COMMERCIAL_CATEGORIES`/`CATEGORIES_WITH_ENGINE`, label "هجين"), project code `HYB-000001` (own counter; ONG/OFG unchanged), proposal wording "hybrid solar PV system with hybrid inverter and lithium battery storage".
- [x] Hybrid BOQ (`boqService.runHybrid`, D-12): NO sizing - engineer picks hybrid inverter (Price Book category `Hybrid Inverter`) + lithium battery (`Lithium Batteries`) + optional PV module, types every quantity, and adds balance-of-system lines (description/unit/qty/unit cost). Items priced from the Price Book with the supplier comparison; wrong category refused; an item with no valid price (null/0) refuses the calculation (never 0); feasibility not calculated (`engineeringResult.feasibilityNote`, Feasibility tab says so). `balanceOfSystem` is a COST input (backend + frontend `PRICE_INPUT_KEYS`): Sales can't set it, Technical/MD can, forms that don't show it keep the stored lines. `engineSpecs['Hybrid Inverter']` = optional ratedKw/batteryVoltageV (informative only). Frontend `projects/[id]/_components/hybrid-form.tsx`.
- [x] ERP: `Project.systemType` (on_grid/off_grid/hybrid/null, indexed) set by `wonToErpService` from the deal category (`systemTypeOfCategory`); shown on the ERP project page next to the deal numbers. The ERP sector stays the deal category: a Hybrid Won needs an active ERP Sector named **"Hybrid"** (Admin → Sectors) - project numbers then come out `HYB-0000001`; without it the handover refuses clearly and creates nothing (sectors are admin-managed; not auto-created). Sector reports (projects by sector, sector profitability/cash flows) therefore break Hybrid out automatically.
- Tests: `server/test/commercial/hybridLifecycle.test.js` 7/7 (mapping, cost-input guard, BOQ rules incl. missing price / wrong category, full CRM → HYB project → revision → proposal wording → Won → ERP project HYB/hybrid, no-sector refusal, CRM edit/export/dashboard, re-type warning); frontend `hybrid-form.test.tsx` 3/3.

### Phase 4 – Deal Engine per-line pricing (A3)
- [x] Per-line category addition % and discount % (D-13): `CommercialRevision.boqLines[].categoryAdditionPct/discountPct` (fractions) + calculated `unitSellingPrice`, `lineSellingTotal`, `lineMargin`, `lineMarginPct`, `belowCost`. Unit selling price = unit cost × markup build (overhead, contingency, profit on cost, then sales bonus + engineering incentive on that pool - Pricing Configuration only) × (1 + category addition) × (1 − discount); line total = qty × unit selling price (`commercialPricingService.priceLines`). `priceCommercialRevision({..., lines})` sums the two amounts over the lines; the revision's `pricing.categoryAdditionPct/discountPct` are now the effective (weighted) values. Same % on every line = exactly the old revision-level price (tested).
- [x] Defaults/carry-over (`revisionService.withLineLevers`): new line = the category's configured category addition, 0% discount; a recalculation keeps each line's values by component; a revision priced before this change seeds every line with its revision-level values, so recalculating it does not move its price (tested); a revision-level `pricingOverrides.categoryAdditionPct/discountPct` from an older client applies to every line.
- [x] `PATCH /api/v1/commercial/revisions/:id/line-pricing { lines: [{component, categoryAdditionPct?, discountPct?}] }` (MD, S&C Director, BDM, Sales, Technical = `boqMarkup` edit; Marketing view): re-prices IN PLACE (stored costs kept, no engine run), recomputes feasibility, resets every sign-off when a value really changed (no-op otherwise), refuses superseded / Won / Draft revisions and values outside 0-50%. Technical gets the percentages back and never a selling figure.
- [x] Policy levers: `pricingOverrides` with overhead/contingency/profit/sales bonus/engineering incentive is refused (403) for every role incl. the MD - "comes only from Pricing Configuration".
- [x] Below-cost line → `belowCost` → MD sign-off reason (approvalService, existing hook) + warning on the BOQ.
- [x] Frontend: Pricing tab removed (`pricing-tab.tsx` deleted); BOQ tab has Category addition % / Discount % inputs, Unit selling price / Line selling total (selling roles), below-cost badges, "Save category addition and discount", and the read-only price summary at the bottom (`boq-price-summary.tsx`; selling roles only). BOQ export: % columns for cost roles, selling columns for selling roles only.
- [x] Feasibility and Proposal read the revision's `pricing`, which is now the sum of the lines - no code change needed there.
- [x] D10 per-person limits (blank by default): `PricingConfig.personalLimits[{user, userName, discountMaxPct, netApprovalLimitEgp}]` (MD, Pricing Configuration page card "Personal limits", `GET /commercial/pricing-config/people`); a line discount above the person's maximum is refused (not for the MD); a Stage 1/2 signature on a deal whose net is above the signer's limit is stored with `aboveOwnLimitEgp` and adds an MD sign-off reason.
- Sector Sales limits now apply per changed line (min/max category addition, max discount) + deal-level GP floor / concession (`assertLinePricingWithinLimits`).
- Tests: `server/test/commercial/linePricing.test.js` 8/8 (pure equivalence + formula; Part E acceptance: one line 10%/5% changes only that line, summary + feasibility follow, sign-offs reset; Technical saves %, sees no selling price / summary / selling export; Sales/BDM unit cost refused; MD/S&C policy lever refused; below cost → MD reason; recalculation keeps values; legacy revision price unchanged; D10 personal discount + approval limit). Frontend `boq-line-pricing.test.tsx` 3/3.

### Phase 5 – Price Book (A4)
- [x] Item ID (D-4): the unique, immutable `key` is the item ID - dropdowns, BOQ lines and revisions store it (1e7782f); `PATCH /materials/:id` can no longer change `key`, `keyNorm`, archive, merge or approval fields. Labels: brand + model + rating.
- [x] Merge tool (MD only): `POST /commercial/materials/merge { keepId, mergeIds }` (`priceBookAdminService.mergeItems`) - same category only; per supplier the most recently checked price moves to the kept item; price history and missing technical data / ERP link / approval carried over; merged items archived with `mergedInto` (+ `mergedAt/By`) - every key lookup follows it (`priceBookLookup.findLiveItemByKey`), so historical revisions still resolve; OPEN revisions' BOQ line keys and engineering selections move to the kept item (flagged "prices changed"); Won and superseded revisions untouched; a later rollback of an old upload is applied to the kept item; audited `material.merge`. Frontend: Materials > select > "Merge selected" (MD).
- [x] Upload matching on brand + model + rating (preview): exact canonical key first; else same category + brand + model (+ rated value when given) matches ONE existing item (`matchedBy`, warning "Matched to the existing item ..."); several candidates -> warning to give the rating or merge. New rows: "Possible duplicate of ..." (same brand and rating). Rows with errors are not fuzzy-matched.
- [x] Lowest valid price across items (D-5, `services/commercial/equivalentPricing.js`, `utils/commercial/itemRating.js`): AUTO lines of simple rated items (On-Grid breaker by `ratingA` (+type/poles when both state them), lugs by size, MC4 by category) take the lowest VALID supplier price (Approved/Conditional, not expired) among all priceable items meeting the requirement; the line shows supplier and valid-to; none valid -> the engine item's REFERENCE price marked RECHECK PRICE. OVERRIDE lines keep their price and get `cheaperQuote`. A manual supplier choice wins. Engineering-critical items (modules, inverters, batteries, AC cable) keep the engine's own pick.
- [x] Refresh prices (`POST /commercial/revisions/:id/refresh-prices`, Technical/MD, `revisionService.refreshPrices`): AUTO Price Book lines re-read their item's current price, then the equivalents rule; quantities kept; OVERRIDE flagged; manual selections re-applied; a line whose item no longer exists keeps its price and is named (`missingItem`); re-priced with the per-line category addition / discount, feasibility recomputed, sign-offs reset when a price moved; refused on Won / superseded / Draft revisions and on a revision already ISSUED to the client. Frontend: BOQ tab "Refresh prices" + line flags.
- [x] Technical data: `engineSpecs` adds the spec's fields (PV dimensions; inverter max input current per MPPT; Hybrid inverter MPPT fields; battery kWh / cycles / DoD; AC & DC cable cores, size, conductor, insulation, current rating; AC Breaker rated current (required) / poles / breaking capacity; pumps / motors / drives kW, HP, voltage, phase, flow, head) - new fields optional except the breaker's rated current, so no Available item changes status; text fields supported. Edit dialog renders them. Supplier template: extra columns named like a field fill a new item (complete data -> Available) and only the MISSING fields of an existing item. Bulk upload: `POST /commercial/materials/technical-data` (preview; `?apply=1` writes; audited) + "Technical data upload" dialog.
- [x] "Approved for pricing" (MD only): per item `PATCH /materials/:id/approved-for-pricing` (Edit dialog switch) and per upload `POST /suppliers/price-lists/:uploadId/approve-for-pricing`; allowed for breakers, protection, MC4, lugs, trays, accessories, mounting, panels, pumps, motors, pipes, well accessories; refused for PV modules, inverters, batteries, AC cable (an upload containing any is refused whole); a rated item needs its rated value; engines then use PLACEHOLDER items carrying it (`priceBookLookup.PRICEABLE`); audited.
- Tests: `server/test/commercial/priceBookA4A5.test.js` 8/8 (every A4/A5 acceptance case of the spec and the developer note).

### Phase 6 – Suppliers (A5)
- [x] Delete (MD only): `DELETE /commercial/suppliers/:id { confirmCode }` - status Removed, no confirmed / rolling-back uploads, the code typed back; removes the supplier, its upload history and leftover price entries; the ERP vendor is kept (MD decides); audited `supplier.delete` with the deleted record. Frontend: supplier page "Delete supplier" (Removed + MD).
- [!] SUP-0001..0007 wipe + code restart: **dry-run report only** - `GET /commercial/suppliers/cleanup-plan` (MD): per supplier uploads, notes, price items, ERP vendor, whether Delete would accept it now, the code counter. Changes nothing. Executing the wipe, restarting codes at SUP-0001 and the ERP vendors #2000, #2001, #2009-#2013 wait for the MD.
- [x] Rollback: confirmation dialog (file name, number of prices, "This restores the earlier prices"); the upload is claimed atomically (`rollingBack`) so it can not run twice (a second click / tab / reload gets 409); runs in the background with progress on the upload (`rollback.done/total`, `GET /price-lists/:id/status`), the page polls (also after a reload) and the button stays locked; batched `bulkWrite` (was item-by-item saves); idempotent - a run stopped by a restart (no heartbeat for 10 min) may be started again; audited `upload.rollback`.
- [x] Upload history shows "Loading..." until it is loaded.
- [x] Choosing a vendor on a BOQ line no longer reloads the table while there are unsaved quantity / price / % edits (the vendor shown from the response).
- [x] Missing Price Book item: Refresh prices names the line and keeps its price; Recalculate stops with a message naming each BOQ line and its missing item ("nothing was changed") when the design needs that item (an engineering selection by key, or an engine's bare "not in the Price Book"); the engines' own actionable messages (archived module, incomplete data) are unchanged.
- Frontend tests: `price-list-rollback.test.tsx` 2/2.

### Phase 7 – ERP Withholding Tax (done 30 Nov, before Phase 3 at the user's request)
- [x] Tax configuration (D-6): `models/accounting/taxModel.js` (type VAT/WHT, code, ratePct, active, appliesTo purchase/fixed_asset/sales/expense, effective dates, liabilityAccountCode), `services/accounting/taxService.js` (list/create/update + audit, `resolveWht`, `whtAccountCodeFor`, `ensureDefaults` seeds WHT-1/3/5 = the earlier fixed list), `GET/POST/PATCH /api/v1/taxes` (read: any ERP user; manage: ERP admin / platform admin / MD = D-10). Frontend: `pages/admin/taxes` (route `/admin/taxes`, nav after Currencies).
- [x] Vendor WHT defaults: `Vendor.whtApplicable`, `Vendor.whtTaxCode`; `PATCH /api/v1/vendors/:id/withholding-tax` (vendors:update, audited); the general vendor PUT ignores these fields. Frontend card on the vendor page.
- [x] Purchase invoice (= Purchase Order in this ERP): fixed enum 0/1/3/5 removed from the model; `withholdingTaxCode` added; the controller resolves the rate (code / configured percentage / vendor default; explicit choice differing from the vendor default = audited `tax.wht.override`); goods-receipt posting credits the rate's own liability account. Payments already settle grandTotal (net of WHT) - no double deduction (existing `purchaseOrderPaymentService`). Order tax section loads the configured rates and pre-fills the vendor default.
  - Limitations: PO invoice import still accepts 0/1/3/5 only; Sales Order model keeps its fixed WHT enum (sales WHT rates other than 1/3/5 would be refused there).

### Phase 8 – Fixed Assets WHT
- [x] Acquisition with WHT: cost/bookValue unchanged; Dr asset, Dr Input VAT / Cr Suppliers (cost + VAT - WHT) / Cr WHT liability; `FixedAsset.withholdingTaxCode/Percentage/Amount`, `grossAmount` (cost + VAT), `totalAmount` = net payable; vendor balance += net; audited `fixedAsset.acquisition` (+ override). Frontend: WHT select + summary in the create modal.
- [x] Payments limited to the net payable (payable read from the entry's Suppliers credit); partial payments; WHT liability stays until settled.
- [x] Reversal reverses the WHT line with the entry; vendor balance restored by the Suppliers credit (no code change needed).
- Tests: `server/test/accounting/withholdingTax.test.js` 6/6 (tax config + permissions + audit, resolveWht, 100,000 + 14,000 VAT - 3,000 WHT = 111,000 payable with asset cost 100,000, vendor default / non-subject vendor / own liability account, payments + no double deduction, reversal).

### Cash module (user request, 30 Nov)
- [x] `services/cash/cashTransactionService.js` + `GET /api/v1/payment/cash-transactions` (cash:read): every POSTED (or later reversed) journal line on a Cash & Cash Equivalents account - payments, any expense (vendor or not), transfers, manual Journal Entries; payment method = the account moved through (+ legacy paymentMethod); filters account/direction/from/to; totals. Draft JEs excluded. Frontend `pages/admin/cash/index.tsx` rewritten on this feed (Transfer Money and Warehouse Balances kept).
- Tests: `server/test/accounting/cashTransactions.test.js` 1/1.

### HR payroll – Martyrs Fund 0.05% (user request, 30 Nov)
- [x] `payrollEngine.js`: new setting `martyrsFundPct` (default **0.05**%) on each employee's GROSS wages (prorated fixed pay + overtime + commission + site allowances + additions; reimbursements excluded), every employee (insured or not); deducted from net pay, so it is consumed from Net salaries payable, and posted as its own row "Martyrs Fund payable" (`gl.martyrsPay`, default `2340`) in the month journal, the HR "Journal for month" table, the journal CSV and the ERP post. Row result carries `martyrsBase`; payslip PDF/screen show "x% on <gross>".
- Why a new key: the D6 key `martyrsPct` (0 = off) was saved with every HR Settings save, so a new default under that key would never reach production months; `martyrsPct` is now ignored. Editable in HR Settings (0 turns it off). Go-live: the ERP chart needs account **2340 Martyrs Fund payable** (or repoint the mapping), else Post to ERP returns the named missing-account error.
- Tests: new `server/test/hr/hrPostToErpMartyrs.test.js` 1/1 (local Mongo only - refuses any non-localhost URI); `payrollEngine.test.js` D6 test rewritten for the 0.05%-of-gross default, prototype-parity and hand-computed tax tests run with the levy off (the prototype has none) - 16/17, the 1 failure ("calcPay equals the prototype", ERP journal line order after merging D9 deduction lines) is identical on HEAD; hrPayrollAccounting 5, hrPortal 16, hrGoLive 11, hrPdf 3, hrDocuments 5, hrEmployeeAccess 5 - all = HEAD.

### HR Employee payroll report (user request, 1 Dec)
- [x] `services/hr/hrEmployeeReportService.js`: `GET /api/v1/hr/reports/employees?from&to&q&dept&employee&status&includeOpen` (MD, HR, Finance) - every employee's payroll month by month (days, fixed, overtime, commission, site, reimbursements, additions, deductions, employee insurance, Martyrs Fund, income tax, net, employer insurance, employer cost), newest first, with per-employee totals / months paid / average net and overall totals. CLOSED months come from the frozen register (`HrPayrollRun.rowsBox`, exactly what was paid); months not closed are included only with `includeOpen`, flagged as the live calculation. Max 60 months per report. `GET /api/v1/hr/reports/employees.csv` (MD or HR, like the register CSV): one row per employee-month, a TOTAL row per employee, an ALL EMPLOYEES row.
- [x] Frontend: HR portal > Pay > "Employee report" (`pages/hr/views-report.tsx`): month range, search (name or code), department, current/former, include open months; expandable month history per employee; Export CSV (MD/HR).
- Tests: `server/test/hr/hrEmployeeReport.test.js` 2/2 (local Mongo only - refuses any non-localhost URI).

### Expenses - Withholding Tax (user request, 1 Dec)
- [x] Vendor expenses take WHT like Purchase Orders and Fixed Assets: `withholdingTaxCode` / `withholdingTaxPercentage` on create, else the vendor's default; rates usable for an expense = active WHT rates with `appliesTo` 'expense' OR 'purchase' (the rates seeded before this carry 'purchase' only - no data migration needed; new installs seed 'expense' too). WHT = rate x amount before VAT. Journal: Dr expense (unchanged) + Dr Input VAT (unchanged) / Cr Suppliers (amount + VAT - WHT) / Cr the rate's WHT liability account. `Expense.grossAmount` (amount + VAT), `withholdingTaxCode/Percentage/Amount`; `totalAmount` = what the vendor is owed (net), so payments and the vendor balance settle the net (no double deduction). Audited `expense.withholdingTax`, and `tax.wht.override` when the rate differs from the vendor default. Salary and liability expenses refuse WHT (no vendor). Tax report documents now show the expense / fixed asset WHT rate.
- [x] Frontend: Add Expense modal - Withholding Tax select (vendor expenses; vendor default pre-filled; clearable) with the net payable; expense page shows invoice total, WHT and "Payable to the vendor".
- Regression (1 Dec): accounting / hr / payments / reports / vendor / orders - 49 files green; the rest identical to the baseline (chartOfAccountParent 7, depreciationReporting 2, ledgerPucPurchases 5, projectCostsProfitability 1, reversalEngine 8, shareholder 1, payrollEngine 1, requisition 4, requisitionInvoiceLinking 1, purchaseInvoicePucCashChangeRequest 1, salesOrderProjectCostJE 10). Frontend: tsc -b clean, build OK, unit 63/63, component 22/22.
- Tests: `server/test/accounting/withholdingTax.test.js` 8/8 (2 new: WHT split, net payable, payments limited to the net, WHT liability kept, audit + override; vendor default, 0% clears it, inactive rate refused, liability expense refused).

### Phase 9 – Full regression · Phase 10 – Final report
- [x] Phase 9 (1 Dec 2026): every backend test file (178; `test/portal/systemAccess.test.js` skipped - never run, it reaches production), local replica-set Mongo, one database per file: 177 run, 1834 tests pass, 76 fail, 4 skipped. All 76 failures are in 24 files that fail identically on a clean copy of HEAD and, for the four not previously recorded (import/poInvoiceImport 4, import/salesInvoiceImport 2, system/superAdmin 3, website/blogPosts 1), also on b17fa7f (before this session's WHT work) - i.e. pre-existing, none introduced. Frontend: tsc -b clean, build OK, test:unit 63/63, test:component 24/24 (6 files).
- [x] `RESERVIA_IMPLEMENTATION_FINAL_REPORT.md` (Phase 10).

---

## 3. Overall status

All phases (0-10) done and tested (1 Dec 2026), plus the user requests made along the way (Cash module, HR Martyrs Fund, HR Employee report, Expense WHT). Open items waiting for decisions are listed in RESERVIA_IMPLEMENTATION_FINAL_REPORT.md.

## 4–6. Completed / partial / not started
See the checklist in section 2.

## 7. Files created and modified (this task)
- `RESERVIA_IMPLEMENTATION_HANDOFF.md`, `RESERVIA_NEXT_SESSION.md` (new)
- Phase 1: `backend/server/models/system/auditLogModel.js` (new), `backend/server/services/system/auditService.js` (new), `backend/server/routes/portal/auditLogRoute.js` (new), `backend/server/routes/index.js` (mount), `backend/server/models/commercial/commercialRevisionModel.js` (`approvalStageSchema.signatures`), `backend/server/services/commercial/approvalService.js` (workflow 3), `backend/server/services/commercial/revisionService.js` (approvalWorkflow 3), `backend/server/test/commercial/approvalWorkflow3.test.js` (new); frontend `_shared/approvalStages.ts` (STAGE_META_V3, stageMetaFor), `types/commercial.ts`, `projects/[id]/_components/approvals-tab.tsx`, `overview-tab.tsx`

## 8. Database models and schema changes
- New collection `auditlogs` (AuditLog), append-only.
- `CommercialRevision.stage1/stage2/md.signatures[]` (default []), additive.
- `CommercialRevision.approvalWorkflow` now 3 for new calculations (field existed).
- Phase 3: `Lead.systemType` (enum on_grid/off_grid/hybrid/null, default null, indexed); `Project.systemType` (same, indexed); Deal Engine category `Hybrid` (string field, no migration). Existing records read as null = not set. No backfill.

## 9. API endpoints changed or added
- `GET /api/v1/audit-log?module&entity&entityId&action&user&from&to&page&limit` — MD (any system) or platform admin.
- Phase 3: `GET /api/v1/crm/leads?systemType=on_grid|off_grid|hybrid|none`; `POST /crm/leads` and `PATCH /crm/leads/:id` accept `systemType`; CRM dashboard payload adds `systemTypes[]`; lead CSV export appends `SystemType`; Deal Engine form options list `Hybrid`; Hybrid engineering input = `hybridInverterKey/Qty`, `batteryKey/Qty`, `pvModuleKey/Qty` (optional), `balanceOfSystem[]`.
- `PATCH /api/v1/commercial/approvals/:revisionId/:stage` — rules now workflow 3 (Part C); response unchanged. `GET .../workflow` adds `stages[].signatures`, `missingSigners`, `reasons`, top-level `mdSignoffReasons`, `workflowVersion` 3.

## 10. Migrations and backfills
None yet. Rule: additive fields with backward-compatible defaults; no destructive migration; backfill scripts run only with the user's approval (scripts in `server/scripts/` ALWAYS reach PRODUCTION — see 18).

## 11. Architectural discoveries (read before coding)

**Repo:** git root is `Reservia Portal/` (branch `main`, remote `origin` = public GitHub). Backend `backend/` (Express, Mongoose, CommonJS, `server/`); frontend `frontend/` (React, Vite, Mantine 7, TypeScript, Tailwind).

**Auth / roles:** `User.systemMemberships[] = {system: ERP|HR|CRM|COMMERCIAL|WEBSITE, role, isActive}`; registry `server/utils/systemsRegistry.js` (allowed roles per system):
- CRM: md, admin, sales, technical, bdm, commercial_director, sales_viewer, marketing
- COMMERCIAL (Deal Engine): md, commercial_director, sales, technical, procurement, member, bdm, marketing
- HR: md, hr, manager, finance, employee, line_manager
- ERP: admin, moderator, operator, viewer, po_drafter (ERP permissions still come from `User.role`/`permissions`)
- Platform admin never grants business roles (explicit rule already in code).
- Middleware: `middleware/crmAccess.js` (`req.crmRole`), `middleware/commercialAccess.js` (`req.commercialRole(s)`), `middleware/hrAccess.js`, `hasPermission.js` (ERP).

**CRM:** `models/crm/leadModel.js` — stages `new, contacted, qualified, site_survey, proposal_sent, negotiation, won, lost` (`utils/crm/constants.js`); `owner` = assignee (this is what the spec calls "Handled by"); `segment` (villa, compound, farm…), no system type field; `mdApproved`; stage history `models/crm/stageHistoryModel.js` (`changedBy`). Stage rules `utils/crm/stageRules.js` (MD threshold 1,500,000 already, `technical` limited to site_survey/proposal_sent). Stage change in `services/crm/leadService.js` (`handledBy` input today = attribution of who did the step, optional). No task-assignment concept for Technical Engineers. Frontend: `frontend/src/pages/crm/**` (`_shared/lead-display.ts` stage labels, pipeline quick-stage-change modal, lead page).

**Deal Engine:** categories `utils/commercial/constants.js#CATEGORIES`; code prefixes `services/commercial/projectCodeService.js` (ONG, OFG, PMP, UTL, STL, SWH). Permissions `utils/commercial/dealEnginePermissions.js` (`PROJECT_TAB_MATRIX`, `PRICING_ROLES = md, commercial_director, sales`, `shapeRevisionForRole`, `technicalBoqLine`, `guardPriceWrites`). Approvals `services/commercial/approvalService.js` (3-stage v2: `STAGE_ROLES_V2 = {STAGE1:[technical], STAGE2:[sales,bdm], MD:[commercial_director, md]}` — **differs from the 30 Nov spec**), fingerprints `utils/commercial/approvalFingerprint.js`. Pricing: cost-plus, `boqService.priceBoq → commercialPricingService.priceCommercialRevision({cogs: boqTotal, levers})`; levers (overhead, contingency, profit, salesBonus, engineeringIncentive, categoryAddition, discount) live on the revision/pricing config — **category addition and discount are currently revision-level**. BOQ build: `boqService.buildBoq` (per category) → `applyManualOverrides` → `boqSupplierSelection.applySupplierSelections`. Recalc: `revisionService.computeAndSave / recomputeCurrentRevision`. Proposal: `proposalService.js`, `proposalPdf.js`. Frontend project page `frontend/src/pages/commercial/projects/[id]/` (tabs incl. a Pricing tab).

**Price Book / suppliers:** `models/commercial/materialItemModel.js` (unique `key` = "brand | model | spec", `keyNorm`, `supplierPrices[]` per supplier, `status` Available/PLACEHOLDER/Discontinued, `attrs` tech data); spec fields `utils/commercial/engineSpecs.js`; supplier price comparison `services/commercial/supplierPricing.js` (`compareOffers`, `effectivePrice`); uploads `services/commercial/priceListUploadService.js` (preview/confirm/rollback); suppliers `models/commercial/supplierModel.js`, `services/commercial/supplierService.js` (statuses Candidate/Approved/Conditional/Suspended/Removed, ERP vendor link).

**ERP:** projects `models/project/projectModel.js` (sector-based `projectNumber`, no system type); Won handover `services/crm/wonToErpService.js` (`buildErpBoqLines`). Purchase orders `models/vendor/purchaseOrder.js` **already have `withholdingTaxPercentage` (enum 0/1/3/5) and `withholdingTaxAmount`**; goods receipt posting `services/accounting/accountingEventService.js` already credits `AutomaticJournalAccountCodes.withholdingTaxPayable` and reduces the supplier payable (cost + VAT − WHT). Sales orders have the same fields. **There is no standalone Taxes module:** VAT default lives in `models/config/companySettingModel.js` (`vatDefaultPct`, `vatTreatmentDefault`) and per document (`vatTreatment`, `utils/vatTreatment.js`). Vendors `models/vendor/vendor.js`; invoices `models/vendor/invoiceModel.js`; JEs `models/accounting/journalEntryModel.js`; reversals `services/accounting/reversalService.js`.

**Fixed assets:** `models/fixedAssets.js` (vendor, cost, vatPercentage/vatAmount/vatTreatment, payments), routes `routes/fixedAssetRoute.js`; acquisition reversal fixed in commit 4d49603.

**HR:** `services/hr/hrCore.js` (roles, line manager, `audit()` into an HR audit table, payroll month open/locked checks), models `models/hr/hrModels.js`.

**Audit logs (all narrow, domain-specific):** `models/platformAuditLogModel.js` (user/system admin only), `roleChangeLogModel.js` (ERP role), CRM `stageHistoryModel`, Deal Engine `commercialApprovalModel` (approval log), HR audit (hrCore), `models/system/superAdminOverrideLogModel.js`. No generic "user, time, entity, old, new" log.

## 12. Existing bugs discovered
- Fixed-asset numbers come from a counter outside the acquisition transaction: if MongoDB retries the transaction (e.g. a collection created while it is open) a number is skipped. Mitigated for the new collections (taxes, auditlogs are created when their modules load, `auditService.record` awaits `AuditLog.init()`); the counter design itself is unchanged.
- WHT regression run (30 Nov): accounting/orders/vendor failures identical to the pre-change baseline (chartOfAccountParent 7, depreciationReporting 2 - date-dependent, ledgerPucPurchases 5, projectCostsProfitability 1, reversalEngine 8, shareholder 1, purchaseInvoicePucCashChangeRequest 1, salesOrderProjectCostJE 10, requisition 4, requisitionInvoiceLinking 1).
- `POST /api/v1/commercial/materials` without `sourceWorkbook`/`sourceSheet` returns 500 (Mongoose validation) instead of 400.
- `approvalService` reads `revision.mdThresholdOverride`, which is not a schema field (never stored) — the per-revision MD threshold override does not exist in practice.
- Node 26 hides jsdom's `localStorage` in Vitest; fixed in `frontend/src/test/setup.ts` (commit 1e7782f).
- `node --test` treats `[id]` in a path as a glob class — keep node-run unit tests outside `pages/**/[id]/`.

## 13. Tests executed (baseline)
- Backend (HEAD 1e7782f, local Mongo): commercial suite — all pass except `commercialWorkflow` (9) and `wonToErpHandover` (2), both pre-existing. CRM/orders/vendor pre-existing failures: changeRequest2Acceptance 1, leadService 4, purchaseInvoicePucCashChangeRequest 1, salesOrderProjectCostJE 10, requisition 4, requisitionInvoiceLinking 1 (verified identical on HEAD).
- Frontend (1e7782f): `tsc -b` clean, `npm run build` OK, `npm run test:unit` 63/63, `npm run test:component` 15/15.
- Phase 3 regression (30 Nov, local Mongo, one DB per file; every difference re-run on a clean `git archive` of HEAD 706c237): test/commercial, test/crm, test/project, test/golive, test/reports. 55 files fully green incl. dealEnginePermissions 50/50, boqSupplierComparison 19/19, approvalWorkflow3 10/10, hybridLifecycle 7/7. Failures identical on HEAD (pre-existing): commercialWorkflow 9, wonToErpHandover 2, pricingConfigSalesLimits 1 (R8 expects the S&C Director to save the pricing config - superseded by "Pricing Configuration MD-only"), pvModuleSpecs 1 (expects Technical refused on the Price Book - superseded by B3), ratesMatrix 1 (same pricing-config rule), supplierApproval 1, workbookImport 1, changeRequest2Acceptance 1, leadService 4, golive/acceptanceScenarios 6 (8.1.x go-live role rules superseded by 30 Nov). Rewrite these superseded expectations in Phase 9. One test changed by Phase 3: `crm/performanceReportService` now checks the last-touch export columns by position (the new `SystemType` column is appended) - 8/8.
- Phase 4 regression (1 Dec, local Mongo): commercial / CRM / project suites identical to the Phase 3 run (commercialWorkflow 9, wonToErpHandover 2, pricingConfigSalesLimits 1, pvModuleSpecs 1, ratesMatrix 1, supplierApproval 1, workbookImport 1, changeRequest2Acceptance 1, leadService 4 - all pre-existing); golive/acceptanceScenarios 6 (pre-existing). Updated to the A3 rule: dealEnginePermissions (policy levers refused for every role incl. MD/S&C; message "comes only from Pricing Configuration") 50/50, golive 8.1.2 message. New: linePricing 8/8. Frontend: tsc -b clean, build OK, test:unit 63/63, test:component 22/22.
- Phase 3 frontend: `tsc -b` clean, `npm run build` OK, `test:unit` 63/63, `test:component` 19/19 (adds `hybrid-form.test.tsx`).

## 14. Tests not yet executed / to rewrite
Tests that encode the SUPERSEDED 26 Nov / go-live rules and must be rewritten to Part B3/C (do not delete their intent - adapt the expected roles):
- `server/test/commercial/dealEnginePermissions.test.js` - 14 failing (matrix levels, BDM limited, technical hidden, pricing write rules)
- `server/test/commercial/confidentialityApprovals.test.js` - 7 failing (A1 who sees prices, A2 export, A3 write side, B1-B4 workflow 2)
- `server/test/commercial/commercialWorkflow.test.js` - "U4/U5/U6 production approval roles" now fails (was 9 pre-existing failures, now 10)
Run the commercial suite again after the frontend mirror to see the full list (log: scratchpad/regress-p1a.log was taken mid-change).

## 15. Build status
Green at 1e7782f (see 13).

## 16. Known blockers
- [!] SUP-0001..0007 cleanup and ERP vendors #2000, #2001, #2009–#2013: MD decision required; dry-run only.
- [!] The 23 Nov Access and Approval Matrix (ERP/HR detail) is not in the workspace.
- [!] Production data can't be inspected (backend `.env` = production; never connect to it for tests).

## 17. Environment variables
No new ones yet. Tests use `TEST_DB_URI=mongodb://127.0.0.1:27017/<db>?replicaSet=testset`.

## 18. Deployment considerations
- Backend `.env` points at PRODUCTION Atlas and `server/config/env.js` loads it with `override: true`. **Never run `server.js` or `server/scripts/*` locally** — they reach production. Use local Mongo only.
- Never run `server/test/portal/systemAccess.test.js`.
- Never commit: `.env`, `reports & requirments/`, `xlsx data/`, the staged `analytics.png`, `frontend/src/pages/outer/components/o-auth.tsx`, the Arabic CSV at the repo root. Commit with explicit paths.
- Phase 3 (Hybrid) go-live step for an admin: create an active ERP Sector named exactly "Hybrid" before the first Hybrid deal is marked Won (otherwise its ERP handover is refused with "\"Hybrid\" is not a valid sector" and can be retried after). Optionally create `Hybrid Inverter` Price Book items with a price.
- 30 Nov 2026: the user asked to push each completed phase to `main` (pushes may trigger the hosting deploy from `main`). No other deploy action, no destructive cleanup, without explicit approval.

## 19. Exact next steps
See `RESERVIA_NEXT_SESSION.md`.

### Phase 2 design (CRM, A1 + B2) - next
- Pure rules in `server/utils/crm/stageRules.js#evaluateStageTransition` get new ctx fields `actorId`, `ownerId` (= "Handled by" = `lead.owner`, D-2), `technicalAssigneeId`:
  - `HANDLED_BY_REQUIRED` (not overridable): any move with no owner -> "Assign Handled by before moving this lead." (HTTP 403 per the prompt).
  - Sales: only on leads they own (actor == owner); never Site Visit (`site_survey`) or Request Proposal (`proposal_sent`).
  - Technical: only `site_survey` / `proposal_sent` (existing) AND only when actor == `technicalAssignee` ("assigned task"); hands back after Request Proposal (Sales moves to Negotiation).
  - md, admin, bdm, marketing, commercial_director: every stage (S&C keeps 23 Nov CRM rights incl. Won). Won above EGP 1.5M net keeps the existing MD gate (`MD_APPROVAL_REQUIRED` / `mdApproved`).
- Lead model: add `technicalAssignee` (User ref, null) + who/when; assigning it = md/admin/bdm/marketing/cd (and the lead's Sales owner may request? spec: Technical works "on an assigned task" - assignment by the managers).
- Edit/visibility (B2): Sales edits assigned leads only (view all); Technical sees ONLY leads where they are `technicalAssignee` (list + detail + activities), no Dashboard, Performance or Integrations; Sales no Performance/Integrations; BDM/Marketing no Integrations; create lead: not Technical; assign Handled by: md/admin/bdm/marketing/cd only; Handled by can't be cleared (reassign only to a person).
- BDM assignment list: `GET /api/v1/crm/leads?unassigned=1` (or a dedicated endpoint) listing leads with `owner: null`, not moved automatically.
- Rename label "Proposal Sent" -> "Request Proposal": `utils/crm/constants.js#STAGE_LABELS` (+ exports, notifications, reports) and frontend `pages/crm/_shared/lead-display.ts`; the key `proposal_sent` and history stay.
- The optional "Handled by" picker on stage changes (attribution) is relabelled "Worked by" (D-2) - it does not change the lead's owner.
- Audit: stage changes and owner/technical assignment changes -> `auditService.record({module:'CRM', entity:'CrmLead', ...})`.
- Files: `server/utils/crm/stageRules.js`, `server/services/crm/leadService.js`, `server/controller/crm/leadController.js`, `server/routes/crm/*.js`, `server/models/crm/leadModel.js`, `server/utils/crm/constants.js`, frontend `pages/crm/**`.

### In-flight design: B3 visibility (Phase 1, next)
Matrix targets (`utils/commercial/dealEnginePermissions.js`): pricingPolicy → md only; new dashboard row (md full, bdm view, technical view, marketing/sales hidden, cd view); suppliers/materials edit for md, cd, bdm, marketing, technical, procurement (sales view); priceLists edit for md, cd, bdm, marketing, technical (sales view; procurement/member hidden); boqLines qty: edit md, cd, technical; view bdm, marketing, sales; boqCosts: edit md, technical; view cd, bdm, marketing, sales; selling (pricing stack, overviewPricing, feasibility, proposal values): md, cd, bdm, marketing, sales; technical hidden (proposal: final issued only). Call sites to re-route: materialController (14), revisionController (8), revisionService, createPrService, boqExportService, supplierController, proposalController, pricingConfigController, dashboardController, approvalController; frontend `usePricingAccess` + 11 files.

## 20. Decisions (and why)
- **D-1 Audit log:** add ONE generic `AuditLog` (user id, login, time, module, entity, entity id, action, before, after, reason) for the new requirements; keep the existing domain logs (approval log, stage history, HR audit) as they are — they already hold history the UI shows. Why: the spec requires old/new value for every change, none of the existing logs is generic, and replacing them would break existing screens.
- **D-2 "Handled by" = `lead.owner`.** The spec's "Assigned = the lead's Handled by (Sales)" is exactly the existing owner/assignee. The optional "Handled by" picker on stage changes (attribution) is relabelled so the two are not confused.
- **D-3 Technical task:** add an explicit technical assignee on the lead (who may work Site Visit / Request Proposal); the spec's "owner of the stage task".
- **D-4 Item ID:** the unique `key` stays the item ID (BOQ lines, revisions, supplier selections and dropdowns already store it; switching to `_id` would rewrite every stored revision). It is now immutable through the API, and merges keep old keys resolvable (`mergedInto`).
- **D-5 Lowest valid price across items:** applied only to simple items whose requirement is fully described by category + rating (breakers, lugs, MC4). For modules, inverters, batteries and AC cable the engine's chosen item stands (its own lowest valid supplier offer), because string sizing, the DC/AC ratio and cable derating depend on that exact item's data. The no-valid-quote fallback is the engine item's reference price marked RECHECK PRICE.
- **D-15 Missing items:** Refresh prices keeps a missing item's line price and names it; Recalculate cannot size without an item the design needs, so it stops with a named message and changes nothing (never zeroes, never a generic failure).
- **D-16 Rollback runs in the background:** claimed atomically with progress on the upload; the HTTP call returns 202 and the page polls. Internal callers and tests run it to completion (`wait`).
- **D-17 Supplier wipe:** only the per-supplier Delete (Removed, no confirmed uploads, code typed back, audited) is built; the SUP-0001..0007 wipe and the code restart are a read-only dry-run report until the MD decides.
- **D-7 GP floor under workflow 3:** gross profit below the existing 15% floor (an earlier "ASSUMPTION" in approvalService) becomes an MD sign-off reason, so a low-GP deal needs the MD instead of being impossible to release (workflow 2 enforced it at its Stage 3, which no longer exists for small deals).
- **D-8 Cost vs selling visibility (B3):** `canSeePricing` = SELLING roles (md, commercial_director, bdm, marketing, sales); new `canSeeCosts` = selling roles + technical; new `canEditCosts` = md, technical (A3 "Unit cost: Technical Engineer, MD"). procurement/member (not in the spec) keep today's "no prices". The supplier choice on a BOQ line changes the unit cost → cost editors (supersedes "pricing roles only" from commit 1e7782f).
- **D-9 CRM quotation and Request Proposal:** sending a CRM quotation used to move the lead to "Proposal sent" for the sender. With the 30 Nov meaning (the Technical Engineer requests the Deal Engine proposal), the quote is still sent and recorded, but the lead moves only when the sender may make that move (manager or the assigned Technical Engineer); otherwise it stays with the reason on its timeline.
- **D-10 Tax settings permissions:** no ERP permission resource for taxes exists; managing taxes = ERP admin role, platform admin, or an MD membership; reading = any ERP user (forms need the rates).
- **D-11 Cash module source:** the Cash list is read from the ledger (cash/bank account lines of posted entries) instead of Payment documents, so every cash movement appears exactly once with the account it used.
- **D-12 Hybrid without sizing rules:** until the MD approves hybrid sizing rules, a Hybrid revision is a manual Price Book selection plus engineer-typed balance-of-system lines; nothing is estimated (kWp is only modules × Pmax when PV is picked) and no feasibility is produced. The ERP sector "Hybrid" is created by an admin (not seeded) because sectors are admin-managed and creating production records was not approved.
- **D-13 Per-line pricing (A3):** the markup build stays one factor from Pricing Configuration; each line carries only its own category addition and discount, so the revision total equals the old stack when the percentages are uniform and no existing revision's price moves. Line re-pricing is done in place (costs not re-read) so changing a discount never silently picks up new supplier prices; a full Recalculate still does. The line percentages are NOT part of the approval fingerprint (that would reset every signed revision on its next recalculation); the line-pricing endpoint resets the sign-offs explicitly instead, and a recalculation that changes the price is caught by the pricing part of the fingerprint as before.
- **D-14 Per-person limits (D10):** two limits per person, both blank by default - maximum line discount (hard refusal) and net approval limit (signing above it is allowed but requires the MD's sign-off, consistent with workflow 3's "MD only when required").
- **D-6 Taxes module:** none exists; build a `Tax` configuration model (VAT entries mirror company settings; WHT rates configurable) and replace the PO's hard-coded 0/1/3/5 enum with configured rates while keeping old values valid.
