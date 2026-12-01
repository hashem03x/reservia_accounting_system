# Reservia Deal Engine, CRM & ERP: Implementation Report

Date: 1 December 2026. Everything below is on `main`:

| Commit | What it contains |
|---|---|
| `cbfe6a3` | DC breaker line, discount fix, approval tasks API |
| `3127244` | CRM lead on project creation |
| `4642c10` | Dashboard screens |
| `de20636` | "Price after category addition / after discount" columns |
| `a3a1697` | CRM Sales stage moves |
| `5457a98` | Add BOQ line, DC breaker item picker |
| `2d06c92` | ERP BDM role |
| `0c69a01` | BOQ tab fixes found in the browser check |

**Decisions taken with the product owner before building:**

- **DC Circuit Breaker:** no automatic sizing (no approved rule). The engineer picks a Price Book item and quantity, or types qty and price.
- **Creating projects:** only the MD and the BDM. Each project they create gets its CRM lead.
- **Existing CRM lead for the customer's phone:** an unlinked lead is linked. A lead already linked to another project, or a non-Egyptian phone, refuses the creation.
- **CRM channel and source:** asked in the New Project form.
- **BOQ columns:** "Price after category addition" and "Price after discount" replace the old columns. Each shows the line amount and the unit price.
- **CRM:** the role `sales` moves the leads it handles; `sales_viewer` is unchanged (view only).
- **ERP:** `po_drafter` is renamed to `bdm` for all 4 accounts that hold it (the BDM, two Sales Engineers and the Marketing Coordinator).

---

## 1. Requested changes and status

| # | Requirement | Status |
|---|---|---|
| 1 | DC Circuit Breaker directly below AC Circuit Breaker (On-Grid C&I / Utility) | **Done, tested** (API and browser) |
| 1 | Item selection, quantity, supplier comparison and switching, category addition, discount, recalculation, export, proposal | **Done, tested** |
| 2 | Project from the Deal Engine creates its CRM lead (initial stage), mapped, linked both ways; MD / BDM only (frontend and backend); no duplicates; one transaction; who and when recorded | **Done, tested** |
| 3 | CRM: Sales moves the leads it handles; another Sales user's lead is refused (direct API too); no ownership change; validations and audit kept | **Done, tested** |
| 4 | Approval Tasks tab: role-specific, from the database, details, opens the deal's Approvals tab, loading / empty / error states, no pricing | **Done.** Backend tested; UI built and type-checked. |
| 5 | Selling-price columns; discount kept after Recalculate BOQ; summary = lines; supplier switching keeps the discount | **Done, tested** (API and browser: 18/18) |
| 6 | Add BOQ Line on the BOQ tab: persistent, kept and not duplicated by Recalculate, priced like any line, edit / remove | **Done, tested** (API and browser) |
| 7 | ERP: `po_drafter` → `bdm`; Projects, Sales & Purchasing, Inventory; migration | **Done, tested.** The migration script was **not run on any real database** (see section 6). |
| 9 | This report | Done |

## 2. Files modified and created

**Backend: created**

- `services/commercial/dealEngineLeadService.js`: project and CRM lead in one transaction.
- `services/commercial/boqManualLines.js`: BOQ-tab lines and the DC breaker item pick.
- `scripts/migrateErpPoDrafterToBdm.js`: ERP role migration (dry run, apply, revert).
- `test/commercial/dealEngineEnhancements.test.js`: 12 tests.
- `test/golive/erpBdmRole.test.js`: 4 tests.

**Backend: modified, Deal Engine**

- `services/commercial/onGridEngine.js`
- `services/commercial/boqService.js`
- `services/commercial/revisionService.js`
- `services/commercial/commercialPricingService.js`
- `services/commercial/boqExportService.js`
- `services/commercial/proposalPdf.js`
- `services/commercial/approvalService.js`
- `services/commercial/workbookImport/erpProductSync.js`
- `controller/commercial/approvalController.js`, `controller/commercial/revisionController.js`, `controller/commercial/projectController.js`
- `routes/commercial/approvalRoute.js`, `routes/commercial/revisionRoute.js`
- `models/commercial/commercialRevisionModel.js`, `models/commercial/commercialProjectModel.js`
- `utils/commercial/dealEnginePermissions.js`, `utils/commercial/itemRating.js`

**Backend: modified, CRM**

- `services/crm/leadService.js`
- `services/crm/commercialHandoffService.js`
- `models/crm/stageHistoryModel.js`

**Backend: modified, ERP and platform**

- `utils/appConstant.js`, `models/userModel.js`
- `utils/systemsRegistry.js`, `utils/systemAccess.js`
- `scripts/restoreSystemAccess.js`, `scripts/provisionGoLiveStaffAccounts.js`

**Backend: tests updated**

- `boqService`, `linePricing`, `crmAccess30Nov`, `acceptanceScenarios`.
- Project creation in 11 commercial test files now goes through the MD with a CRM channel.

**Frontend: created**

- `pages/commercial/approval-tasks/index.tsx`
- `pages/commercial/projects/[id]/_components/boq-line-modal.tsx`

**Frontend: modified**

- Routing and navigation: `App.tsx`, `utils/constants/paths.ts`, `pages/routes/layout-commercial.tsx`, `components/global/navigation-admin/nav-config.ts`.
- Deal Engine projects:
  - `pages/commercial/projects/index.tsx`
  - `projects/_components/create-project-modal.tsx`
  - `projects/[id]/index.tsx`
  - `projects/[id]/_components/overview-tab.tsx`, `boq-tab.tsx`, `boq-price-summary.tsx`, `boq-line-pricing.test.tsx`
- Price Book category list: `pages/commercial/materials/index.tsx`, `materials/_components/edit-material-modal.tsx`, `pages/commercial/suppliers/types.ts`.
- CRM: `pages/crm/_shared/lead-display.ts` (+ test), `components/global/lead-card/index.tsx`, `pages/crm/leads/[id]/index.tsx`.
- Roles and types: `utils/constants/roles.ts`, `types/user.d.ts`, `types/commercial.ts`.

## 3. Backend APIs, models and services

**Projects**

- `POST /commercial/projects`:
  - MD / BDM only (403 for others).
  - New body fields: `crmLead { channel, source, governorate?, partnerName?, estimatedKwp?, estimatedValueEgp? }` and `requestId`.
  - The response adds `crmLead { _id, refCode, stage, mode }`.
  - A repeated `requestId` returns the same project (`duplicate: true`).
- `GET /commercial/projects/form-options` adds `canCreateProject` and the CRM channel / source / governorate lists.

**Approvals**

- `GET /commercial/approvals/tasks` returns the stages the signed-in user may sign now. It carries no pricing.

**BOQ**

| Endpoint | Purpose |
|---|---|
| `POST /commercial/revisions/:id/manual-lines` | Add a BOQ-tab line |
| `PATCH /commercial/revisions/:id/manual-lines/:lineId` | Edit it |
| `DELETE /commercial/revisions/:id/manual-lines/:lineId` | Remove it |
| `PUT /commercial/revisions/:id/boq-lines/:component/item` | Pick the DC breaker's Price Book item and quantity |
| `DELETE /commercial/revisions/:id/boq-lines/:component/item` | Clear the pick |

Each change recalculates the revision through the normal path.

**Models**

- `CommercialRevision`:
  - `manualLines[]` and `itemPicks[]`;
  - per BOQ line: `manualLineId`, `itemPicked`, `lineAfterCategoryAddition`, `unitAfterCategoryAddition`.
- `CommercialProject`: `crmLeadLink { origin, mode, at, by, byName }` and `createRequestId` (unique when set).
- `CrmStageHistory`: `appliedBy`.
- `User.role`: adds `bdm`. `po_drafter` is kept as a legacy value only.

**Services**

- `leadService.createLeadInSession` and the shared `newLeadFields`.
- `boqService.buildBoq` applies the BOQ-tab lines and item picks on every calculation.
- `revisionService`:
  - `addManualLine`, `updateManualLine`, `removeManualLine`, `setItemPick`;
  - the Sales-limit fix (section 7).
- `approvalService.listApprovalTasks`.
- `commercialPricingService.priceLines` also returns the price after category addition.

## 4. Frontend screens

- **New Project** (MD / BDM only): a CRM lead section with channel, source, governorate, dealer name, estimated kWp and value.
- **Project Overview:** shows where the CRM lead came from. Links run both ways: project → lead, and lead → Deal #.
- **Approval Tasks** (Deal Engine menu): deal, customer, project, stage, requested action, your role, submitted date and status. Clicking a task opens the deal's Approvals tab.
- **BOQ tab:**
  - Columns "Price after category addition" and "Price after discount" (final), each with the line amount and the unit price.
  - Unsaved category-addition or discount edits show a marked preview. Recalculate, Refresh prices and Save Overrides wait until those edits are saved or discarded.
  - "Add BOQ line", plus Edit / Remove on added lines.
  - "Choose Price Book item" on the DC Circuit Breaker.
- **Price summary:** now shows the base price, so the build-up reconciles.
- **CRM pipeline and lead page:** a Sales user is offered moves only on leads they handle. A card with no allowed move can't be dragged.
- **ERP:**
  - "BDM" role label and picker; `po_drafter` is no longer offered.
  - BDM can open the ERP screens; each page still checks its own permission.
  - The Expenses menu and route follow the expenses permission.

## 5. Permissions and role checks

All checks are enforced on the server; the screens only reflect them.

- **Project creation (with lead):** MD or BDM (`dealEngineLeadService.assertCanCreate`). Tested: S&C Director, Sales and Technical get 403 and nothing is written.
- **Approval tasks:** built from the same `refusal()` rule as the approval decision itself. That rule covers:
  - stage roles and stage order;
  - Draft revisions and already-decided stages;
  - Sales only on deals they own;
  - one person signs at most one stage;
  - MD sign-off only when required.

  A platform super admin without an MD membership gets no MD task. Procurement gets 403. Approval itself is still checked by the unchanged `setStageStatus`.
- **Approval workflow:** unchanged. The live workflow is: Stage 1 = Sales or Technical Engineer; Stage 2 = BDM **and** S&C Director; MD only when needed. The spec's "Technical → Sales/BDM → S&C/MD" describes the older workflow 2; as instructed, existing rules were kept.
- **CRM stage moves:**
  - `sales` moves only leads it handles (`SALES_NOT_ASSIGNED`, 403).
  - A stage change never changes the owner. The "Handled by" field on the stage form only labels the history row.
  - Reassigning the owner stays with MD / Admin / BDM / S&C Director / Marketing.
  - `sales_viewer` stays view-only.
  - The history now records who actually applied each change (`appliedBy`).
- **BOQ-tab lines:** adding, editing or removing needs a role that edits the BOQ (MD, S&C Director, Technical). Only the Technical Engineer or the MD can type a unit cost. Roles without cost access never receive a typed cost.
- **ERP BDM:** create / read / update in Projects, Sales & Purchasing and Inventory. Excluded:
  - purchase-order approval (stays the MD's; the drafter can never approve their own);
  - deletes;
  - accounts (chart of accounts, trial balance), cash, journal entries, expenses, reports, users, permissions and settings.

  The ERP `bdm` role is not MD authority, and Deal Engine / CRM memberships are separate and unchanged.

## 6. ERP role migration

**Accounts affected.** Per `scripts/provisionGoLiveStaffAccounts.js`, the go-live setup has 4 accounts on `po_drafter`:

- the BDM (Ahmed Moubarek);
- the Sales Engineers (Mohamed Abdou, Yasser Helal);
- the Marketing Coordinator.

The live database was **not** read or changed; run the dry run to see the real list.

**What the migration does** (`server/scripts/migrateErpPoDrafterToBdm.js`):

- For every account whose ERP role or ERP membership is `po_drafter`, it sets both to `bdm` and recomputes the stored permissions.
- Before changing an account, it records the before and after state in `erprolemigrations`.
- Password, other systems' memberships, history and documents are untouched.

**Safety**

- The default run is a dry run.
- Writing requires `--apply --confirm-db=<db>`.
- It is idempotent: already-migrated accounts are skipped.
- `--revert --apply` restores exactly the recorded state, except for accounts whose role changed since.

**No lockout in between.** Until the migration runs, a `po_drafter` account keeps ERP access: the legacy role is still accepted and gets the BDM permissions on its next save. `restoreSystemAccess` never resets it. New accounts can't be given `po_drafter`.

**Results:** verified on a local test database with 4 legacy accounts and 1 viewer:

- the dry run wrote nothing;
- apply migrated all 4 (role, ERP membership, permissions), left other systems' roles and the viewer unchanged, and logged 4 rows;
- a second run changed 0 accounts;
- revert restored all 4.

**Verification plan for production:**

1. Run the dry run and check the list.
2. Apply.
3. Confirm the script's verification line reports "0 accounts still on po_drafter".
4. Have the BDM log in and open Projects, Sales Invoices, Purchase Orders and Products.
5. Confirm Accounts, Cash and Reports are not offered.

## 7. Pricing: formulas, and behaviour before and after

The formula order is unchanged:

```
markup factor             = 1 + (overhead + contingency + profit) x (1 + sales bonus + engineering incentive)
price after cat. addition = line cost x markup factor x (1 + category addition %)
price after discount      = price after category addition x (1 - discount %)   <- the final selling price
net price excl. VAT       = sum of the "price after discount" column
```

The discount is applied once, after the category addition. Supplier base prices and costs are never changed by a discount (tested).

**Fixes, before → after**

- **Recalculation refused by the Sales limit (server).** Before: any recalculation by BDM, Sales or Technical re-checked the whole deal's discount against the Sales limit. Supplier switches, overrides and refreshes recalculate too, so they were refused as well. So a discount the MD had approved above the limit blocked those users ("Discount 8% is above the 5% allowed for Sales"). After: the limit is checked only when the request itself changes pricing; setting a line's discount keeps its own per-line and per-person limits.
- **Unsaved edits silently dropped (BOQ tab).** Before: Recalculate and Save Overrides discarded typed but unsaved discount edits while the inputs still showed them, so the discount looked lost. After: those actions wait for Save or Discard, and the columns preview the result.
- **Unclear columns.** Before: the selling columns didn't show where the category addition and discount applied. After: two ordered columns, "after category addition" then "after discount", and the summary shows the base price.

**Verified behaviour.** Discount and category addition are kept, and prices recomputed correctly, through each of these:

- recalculation by the MD and the Technical Engineer;
- an engineering change;
- quantity and cost overrides;
- refresh prices;
- switching supplier, and resetting to the Best Price;
- adding a BOQ line.

**Rounding.** Stored values are unrounded, so the lines add up to the net price exactly (difference under 0.005 EGP). The export and the internal proposal use 2 decimals, and their "Price after discount" total equals the net price. On screen each line is rounded to 2 decimals.

## 8. Manual BOQ lines: persistence and recalculation

**Stored outside the engineering input.** Lines added on the BOQ tab live on the revision as `manualLines`, never in the engineering input, so engineering lines aren't touched.

**Rebuilt on every calculation.** `boqService.buildBoq` runs on every Recalculate, engineering change, supplier switch and new revision. After the engine's own lines, it:

1. applies the DC breaker item pick;
2. appends the manual lines, numbered M1, M2, …;
3. then applies the existing supplier-price rule and manual supplier choices.

So a line can't disappear or be duplicated: it is rebuilt from the stored record each time. If an engine line later takes the same name, the manual line becomes "… (manual)" instead of merging.

**Pricing.**

- **With a Price Book item:** the item's effective price, the supplier comparison and switching (by line name), and Refresh prices.
- **With a typed cost:** Technical Engineer or MD only.
- Category addition and discount are kept per line by name, like every line.
- The summary, gross profit, export, proposal (customer scope and internal table) and ERP budget all include the line.

**Editing.** Each add / edit / remove recalculates the revision through the normal path, so the usual approval resets apply. A line already in a purchase request can't be removed or reduced below the requested quantity. A new revision keeps the lines.

**DC breaker.** The picked item and quantity are stored in `itemPicks` and rebuilt the same way. Picking an item clears any typed override; clearing the pick returns the placeholder.

## 9. Tests executed and results

All backend tests ran on a local, throw-away MongoDB replica set. Production was never touched.

| Suite | Result |
|---|---|
| `dealEngineEnhancements.test.js` (new) | **12 / 12** |
| `crmAccess30Nov.test.js` (with the new Sales API test) | **11 / 11** |
| `erpBdmRole.test.js` (new) | **4 / 4** |
| Commercial folder (37 files) and CRM folder | No new failures. The same 7 commercial and 2 CRM files fail exactly as on the code before these changes (verified side by side). |
| `golive/acceptanceScenarios` | 11 pass, 6 fail, identical to the code before these changes |
| Portal and user tests (7 files; `systemAccess.test.js` deliberately not run) | all pass |
| Frontend `tsc -b --force` / production build | clean / OK |
| `npm run test:unit` | **67 / 67** |
| Vitest, Deal Engine components | **25 / 25** |
| ESLint on changed files | clean (one warning in the CRM lead page was already there) |
| **Browser** (local backend + dashboard, Chrome) | **18 / 18** (details below) |

What the 18 browser checks covered:

- the new columns are shown;
- an unsaved 10% discount previews correctly and holds Recalculate;
- saved: the screen equals the stored value;
- after Recalculate BOQ: the discount is still 10%, the final price = after category addition × 0.9 on screen and stored, the net is unchanged, and the lines add up to the net;
- an added BOQ line survives Recalculate exactly once and keeps the discount;
- no page errors.

What the new automated tests cover:

- **DC breaker:** position under the AC breaker, placeholder, picker with supplier comparison and switching, discount, Recalculate, clearing the pick, export, proposal scope.
- **BOQ-tab lines:** validation, permissions, Price Book or typed cost, supplier switch, discount, two Recalculates without duplicates, edit, reopen, removal, export, hiding the cost from roles without cost access.
- **CRM lead:** MD and BDM create, field mapping, both links, the later Proposal-sent handoff creates no second project, 403 for other roles, concurrent duplicates, 409 for a second project on the same lead, refusal of a non-Egyptian phone, linking an existing lead unchanged, rollback when the CRM write fails.
- **Approval tasks:** each role's list, tasks leaving after approval or return, direct-API refusal, no pricing in the response, MD tasks only when required, never for a super admin.
- **CRM Sales:** own lead moves, another Sales user refused (also with "Handled by" in the request), owner unchanged, audit row.
- **ERP BDM:** allowed and refused permissions, legacy access kept, migration dry run / apply / idempotent / revert.

The pre-existing failures, unrelated to this work (all verified identical on the old code):

- **Commercial:** `commercialWorkflow` (9), `pricingConfigSalesLimits` (1), `pvModuleSpecs` (1), `supplierApproval` (1), `ratesMatrix` (1), `wonToErpHandover` (2), `workbookImport` (1).
- **CRM:** `leadService` (4), `changeRequest2Acceptance` (1).
- **Go-live acceptance:** 6 approval / marketing scenarios.

## 10. Remaining limitations and open items

- **DC breaker sizing:** there is no automatic rule. Until an item is picked or a price typed, the line shows "No price", which blocks marking a deal Won. Quantity 0 and price 0 mean "not needed".
- **Existing revisions** gain the DC breaker line only when recalculated. The approval resets that follow use the existing rules.
- **One CRM lead per phone owns one project.** A second Deal Engine project for the same customer is refused; Duplicate still works. Customers without an Egyptian mobile number can't get a project from the Deal Engine.
- **Project-creation numbering:** if a creation fails, the counters it already used are not reused (a gap appears).
- **ERP sidebar, admin-only pages:**
  - Project Managers and Sectors (Projects group) are admin-only master-data settings, and the server only lets admins change them. They stay admin-only; BDM can still choose project managers on projects.
  - In Inventory, Categories are read-only for BDM (the server lets only admins change them).
- **ERP features left to the MD / accounting** (they need accounts or cash rights): recording invoice payments through cash, PUC / COGS account postings, and money transfers.
- **ERP `viewer` role:** the ERP screens' outer guard still excludes it, as before this work. That's an existing gap and was not changed.
- **Not clicked through in a browser:** the Approval Tasks page, the CRM screens and the ERP BDM screens. They are covered by API tests, type check and build.
- **Telegram commit notifications:** not sent. There is no Telegram bot or connection configured in this environment.

## 11. Database migrations and configuration

- **No destructive change.** All new fields are optional. Existing projects, leads, revisions and users are unchanged until someone acts on them.
- **ERP role:** run `scripts/migrateErpPoDrafterToBdm.js` with a dry run first, then `--apply --confirm-db=<db>`. It is reversible with `--revert`. See section 6.
- **New indexes,** created by Mongoose at startup when auto-indexing is on; otherwise create them once:
  - `CommercialProject.createRequestId`: unique, partial (only documents that have the field).
  - `erprolemigrations`: written only by the migration.
- **Configuration:**
  - MD / BDM need an active Deal Engine membership to create projects.
  - A creator with an active CRM membership becomes the lead's owner; otherwise the lead is unassigned for the CRM managers.
  - Optionally, add DC breakers to the Price Book (new category "DC Breaker") so the picker lists them first.
