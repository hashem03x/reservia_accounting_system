# Reservia Deal Engine & CRM Enhancements: Implementation Report

Date: 1 December 2026. Commits on `main`: `cbfe6a3`, `3127244`, `4642c10` (and this report).

Decisions taken with the product owner before building:

| Topic | Decision |
|---|---|
| DC Circuit Breaker sizing | No approved sizing rule exists, so the line is a placeholder the engineer completes (quantity and unit price). |
| Who creates Deal Engine projects | Only the MD and the BDM. Every project they create gets its CRM lead. |
| Customer phone already has a CRM lead | If that lead has no Deal Engine project, it is linked. Otherwise the creation is refused. A non-Egyptian phone is also refused. |
| CRM channel and source | Asked in the New Project form. Estimated kWp and value are optional fields there. |

---

## 1. Requested changes and status

| # | Requirement | Status |
|---|---|---|
| 1 | DC Circuit Breaker directly below AC Circuit Breaker (On-Grid C&I and Utility Scale BOQs) | **Done, tested** |
| 1 | Add / edit / remove / recalculate; category addition and discount; summary; export; proposal | **Done, tested** |
| 1 | Supplier comparison and switching for the DC breaker | **Not applicable.** See below. |
| 2 | Creating a project from the Deal Engine also creates a CRM lead (initial stage "New"), mapped, linked both ways | **Done, tested** |
| 2 | MD / BDM only, enforced in the frontend and the backend | **Done, tested** |
| 2 | No duplicates on retry; one transaction; error handling and logging; who and when recorded | **Done, tested** |
| 3 | Approval Tasks tab: role-specific pending tasks from the database, task details, opens the deal's Approvals tab, loading / empty / error states | **Done.** Backend tested. UI type-checked and built, not clicked through in a browser. |
| 3 | Existing approval sequence and authority unchanged; no pricing exposed | **Done, tested** |
| 4 | Final Unit Selling Price / Line Selling Total Price columns | **Done** (BOQ tab, export, internal proposal) |
| 4 | Discount kept through recalculation, supplier switching, refresh, overrides; summary = sum of lines | **Done, tested.** Includes one backend bug fix (section 6). |
| 5 | Tests | Done (section 7) |
| 6 | This report | Done |

Why supplier comparison doesn't apply to the DC breaker: the placeholder is not a Price Book item, so it has no supplier offers to compare. Supplier comparison can be added once DC breakers are added to the Price Book and a sizing rule is approved.

## 2. Files modified and created

**Backend: created**

- `backend/server/services/commercial/dealEngineLeadService.js`: creates the project and its CRM lead in one transaction.
- `backend/server/test/commercial/dealEngineEnhancements.test.js`: 10 tests covering all four parts.

**Backend: modified**

- `services/commercial/onGridEngine.js`: the DC Circuit Breaker line, 7.1.
- `services/commercial/boqService.js`: the line's flag clears once it is completed.
- `services/commercial/revisionService.js`: the Sales-limit fix.
- `services/commercial/boqExportService.js`: final selling columns, the selling total and the pricing build-up.
- `services/commercial/proposalPdf.js`: Protection scope and internal BOQ selling columns.
- `services/commercial/approvalService.js`: `listApprovalTasks`.
- `controller/commercial/approvalController.js`, `routes/commercial/approvalRoute.js`.
- `controller/commercial/projectController.js`: role gate, lead creation and form options.
- `models/commercial/commercialProjectModel.js`: `crmLeadLink`, `createRequestId`.
- `services/crm/leadService.js`: shared `newLeadFields`, plus `createLeadInSession`.
- `services/crm/commercialHandoffService.js`: a lead rename no longer renames a project created in the Deal Engine.
- Tests: `boqService.test.js` (line counts). Project-creation calls in 11 existing commercial test files now use the MD and send a CRM channel and source.

**Frontend: created**

- `frontend/src/pages/commercial/approval-tasks/index.tsx`

**Frontend: modified**

- `App.tsx`, `utils/constants/paths.ts`, `pages/routes/layout-commercial.tsx`: route and navigation.
- `pages/commercial/projects/_components/create-project-modal.tsx`: CRM lead section and request id.
- `pages/commercial/projects/index.tsx`: "New Project" shown to MD / BDM only.
- `pages/commercial/projects/[id]/index.tsx`: supports `?tab=approvals`.
- `pages/commercial/projects/[id]/_components/overview-tab.tsx`: shows where the CRM lead came from.
- `pages/commercial/projects/[id]/_components/boq-tab.tsx`: final selling columns, unsaved preview, recalculation held while edits are unsaved.
- `pages/commercial/projects/[id]/_components/boq-price-summary.tsx`: base price row.
- `types/commercial.ts`

## 3. Backend APIs, models and services

**`POST /api/v1/commercial/projects`**

- MD / BDM only (403 for every other role).
- New body fields: `crmLead { channel, source, governorate?, partnerName?, estimatedKwp?, estimatedValueEgp? }` and `requestId`.
- The response adds `crmLead { _id, refCode, stage, mode: created | linked }`.
- A repeated `requestId` returns 200 with `duplicate: true` and creates nothing.

**`GET /api/v1/commercial/projects/form-options`** adds `canCreateProject` and `crmLead { channels, sources, governorates }`.

**`GET /api/v1/commercial/approvals/tasks`** (new):

- Returns the stages the signed-in user may sign now.
- Each task has: deal #, project code, project name, customer, category, stage, requested action, the user's role, stage approvers, submission date, status and workflow status.
- No price, cost, gross profit, supplier or commission field is returned.
- For MD tasks only, it also says why the MD must sign.

**Model `CommercialProject`** (new optional fields):

- `crmLeadLink { origin, mode, at, by, byName }`
- `createRequestId`, with a unique partial index.

**CRM lead fields filled from the project:**

| Lead field | Value |
|---|---|
| name, phone, email | from the customer |
| channel, source, partner | from the form |
| segment | from the project sub-type / category |
| system type | from the category |
| governorate | from the form |
| regionOverride | the project's Rates region |
| systemSizeKwp, valueEgp | from the form |
| stage | `new` |
| createdBy | the MD / BDM who created the project |
| owner | the creator, if they are a CRM user; otherwise unassigned |
| `commercial.project`, deal and proposal numbers | the new project |

The project name, its deal number and who created it are also written in the lead's timeline entry.

When the lead later reaches **Proposal sent** in the CRM, the existing handoff finds this project, so no second project is created (tested).

## 4. Frontend screens

**New Project**

- Visible to MD / BDM only.
- New "CRM lead" section: channel (required), source (required, except for WhatsApp), governorate, dealer name, estimated kWp and estimated value.
- The success message names the CRM lead that was created or linked.

**Project Overview** shows "CRM lead origin": created or linked, by whom, and when. The existing links work both ways: project → CRM lead, and lead → Deal #.

**Approval Tasks** (new Deal Engine navigation item)

- Columns: deal and project code, customer, project and category, approval stage, requested action, your role, submitted date, and status with workflow status.
- Has Refresh, loading, empty and error states.
- Clicking a row opens the deal's Approvals tab, where the approval itself is made with all the existing checks.

**BOQ tab**

- Columns "Unit Selling Price" and "Line Selling Total Price", each labelled as final (after category addition and discount, excl. VAT).
- An edited but unsaved category addition or discount shows a preview of the final unit price, line total and net, marked "unsaved", with Save and Discard buttons.
- While edits are unsaved, Recalculate BOQ, Refresh prices and Save Overrides are disabled with the reason shown. Before this change they silently dropped the unsaved edits, so the discount looked lost.
- The price summary now shows the base price, so cost → base → category addition → discount → net is visible.

## 5. Permissions and role checks

- **Project creation (with its lead):** MD or BDM, checked on the server (`dealEngineLeadService.assertCanCreate`). Direct API calls by the S&C Director, Sales or Technical get 403 and nothing is written (tested). The button is also hidden.
- **Approval tasks:** built from the same server rule (`approvalService.refusal`) that the decision endpoint and the Approvals tab buttons use. That rule covers:
  - stage roles and stage order;
  - Draft revisions and already-decided stages;
  - a Sales Engineer may only sign on deals they own;
  - one person signs at most one stage;
  - MD sign-off only when it is required.
- **No admin shortcut:** a platform super admin without an explicit MD membership gets no MD task (tested). Procurement gets 403. Approving through the API is still checked by the unchanged `setStageStatus` (tested: Sales approving Stage 2 → 403).
- **Approval workflow:** unchanged. The live workflow is workflow 3:
  - Stage 1: Sales Engineer (own deals) or Technical Engineer.
  - Stage 2: BDM and S&C Director, both required.
  - MD sign-off: only above EGP 1.5M net, for a line discounted below cost, or for gross profit below the floor.

  The request described the sequence as "Technical → Sales/BDM → S&C/MD", which is the older workflow 2. As instructed, the existing rules were kept and not changed.
- **Unit costs:** only the Technical Engineer or the MD can enter the DC breaker's unit price (tested: Sales → 403).

## 6. Pricing: formulas, and behaviour before and after the fix

The formula is unchanged (`commercialPricingService.priceLines`):

```
markup factor          = 1 + (overhead + contingency + profit) x (1 + sales bonus + engineering incentive)
unit selling price     = unit cost x markup factor x (1 + category addition %) x (1 - discount %)
line selling total     = qty x unit selling price
net price excl. VAT    = sum of line selling totals
```

Supplier base prices and costs are never changed by a discount (tested).

**Bug found and fixed (calculation level).**

- **Before:** every recalculation by a BDM, Sales Engineer or Technical Engineer re-checked the whole deal's effective discount against the Sales limits. The same check ran on supplier switches and overrides, which recalculate too. So once the MD or S&C Director had approved a discount above the Sales limit (for example 8% against a 5% limit), those roles could no longer:
  - recalculate the BOQ;
  - save an override;
  - switch a supplier.

  Each attempt was refused with "Discount 8% is above the 5% allowed for Sales".
- **After:** the Sales limits are checked only when the request itself changes pricing. Setting a line's discount or category addition still has its own per-line and per-person limit checks, unchanged. A gross profit below the floor stays an MD sign-off, not a block.

**Verified behaviour.** Each line's category addition and discount are kept, and the selling prices recomputed, after each of these:

- recalculation by the MD and by the Technical Engineer;
- an engineering-input change (kWp 30 → 40);
- quantity and unit-cost overrides;
- Refresh prices;
- switching to a dearer supplier, and resetting to the Best Price.

After each one, every line's selling total equals cost × markup × (1 + CA) × (1 − D). The lines add up to the net price (difference under 0.005 EGP). The supplier's base prices are unchanged.

**Frontend fix.** Unsaved category-addition or discount edits were silently dropped by Recalculate / Save Overrides while the inputs kept showing the typed values. That is the "discount stops applying" effect users saw. Now those actions wait for Save or Discard, and the selling columns preview the result.

**Rounding.** Line values are stored unrounded, so the stored lines add up exactly to the net price. The export writes those exact values: its "Line Selling Total Price" column and total row equal the net price, and the internal proposal table uses 2 decimals. On screen each line is rounded to 2 decimals, so adding the rounded lines by hand can differ from the rounded total by at most 0.5 piastre per line.

## 7. Tests executed and results

All backend tests ran on a local, throw-away MongoDB replica set. Production was never touched.

| Suite | Result |
|---|---|
| New `dealEngineEnhancements.test.js` | **10 / 10 pass** |
| Commercial test folder (37 files) | 30 files fully pass. 7 files have failures, and each fails identically on the untouched code before these changes (same tests, verified side by side). |
| CRM tests | `leadService` (4) and `changeRequest2Acceptance` (1) failures are identical on the untouched code. Every other CRM file passes. |
| Frontend `tsc -b --force` | clean |
| `npm run test:unit` | 66 / 66 |
| Vitest, commercial components (BOQ tab included) | 24 / 24 |
| ESLint on the changed files | clean |
| Production build (`vite build`) | OK |

What the 10 new tests cover:

- **Discount persistence (part 4):** the discount survives every recalculation path, and suppliers' base prices are untouched.
- **DC breaker (part 1):**
  - position directly under the AC breaker, placeholder, override and flag behaviour, proposal scope;
  - the full pipeline: entered by Technical, refused for Sales, category addition and discount, kept on recalculation, reset, and export position and totals.
- **Approval tasks (part 3):**
  - Technical, Sales (owner and non-owner), BDM, S&C Director and MD lists;
  - tasks disappear after approval and after rejection;
  - direct-API refusal; procurement 403; no pricing in the response;
  - MD task only when required, never for a super admin; Draft, Lost and archived deals have no tasks.
- **CRM lead (part 2):**
  - MD and BDM create, with the mapping and both links checked;
  - the later Proposal-sent handoff creates no second project, and a lead rename doesn't rename the project;
  - other roles get 403 and nothing is written; missing or automated channels are refused;
  - concurrent duplicate requests give one project and one lead;
  - a second project for the same customer gets 409; a non-Egyptian phone gets 400;
  - an existing lead is linked unchanged;
  - a simulated CRM failure leaves no project and no lead, and the retry works.

Already failing before these changes (unrelated to them): `commercialWorkflow` (9), `pricingConfigSalesLimits` (1), `pvModuleSpecs` (1), `supplierApproval` (1), `ratesMatrix` (1), `wonToErpHandover` (2), `workbookImport` (1). They relate to earlier role-matrix changes and the ERP catalog.

## 8. Remaining limitations

- **DC breaker is manual.** There is no sizing rule and no Price Book category for it yet, so there is no automatic quantity, rating or supplier comparison. Until the engineer completes it, the line shows "No price", which blocks marking the deal Won. Quantity 0 and price 0 mean "not needed".
- **Existing revisions.** Already-calculated On-Grid / Utility revisions gain the DC breaker line only when they are next recalculated. The approvals that recalculation resets follow the existing rules.
- **One CRM lead per customer phone owns one project.** A second Deal Engine project for the same customer is refused with the reason, as decided. Duplicate on the first project still works (that workflow is unchanged).
- **Non-Egyptian customers.** Projects for customers without an Egyptian mobile number can't be created from the Deal Engine, because the CRM only holds Egyptian numbers. This was decided as "refuse".
- **Numbering gaps.** If a creation fails, the project and deal counters it already used are not reused.
- **No browser test.** The new UI (Approval Tasks page, New Project CRM section, BOQ unsaved preview) was type-checked, linted and built, but not clicked through in a browser. Check it once on the deployed site.
- **Rounding on screen:** see section 6.

## 9. Migrations and configuration

- **No data migration and no destructive change.** All new fields are optional; existing projects, leads and revisions are unchanged until someone acts on them.
- **New index:** `CommercialProject.createRequestId`, unique and partial (only documents that have the field). Mongoose creates it at startup when auto-indexing is on. Otherwise create it once (non-destructive):
  `db.commercialprojects.createIndex({ createRequestId: 1 }, { unique: true, partialFilterExpression: { createRequestId: { $type: "string" } } })`
- **Configuration:** none required.
  - Users who should create projects need an active Deal Engine membership with the `md` or `bdm` role.
  - For the BDM / MD to become the lead's owner, they need an active CRM membership; otherwise the lead is unassigned for the CRM managers to assign.
- **Optional:** add DC breakers to the Price Book and approve a sizing rule, so the DC breaker line can later be sized and priced automatically.
