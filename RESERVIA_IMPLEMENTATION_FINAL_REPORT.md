# Reservia implementation - final report

Scope: "Reservia systems developer requirements, access and approvals" (30 Nov 2026), the developer note "Price Book, BOQ pricing and supplier fixes" (30 Nov 2026), the Withholding Tax requirements, and the requests made during the work (Cash module, HR Martyrs Fund, HR Employee report, WHT on expenses).
Date: 1 Dec 2026. Branch: `main`. Detail of every change, file and decision: `RESERVIA_IMPLEMENTATION_HANDOFF.md`.

## 1. Result

All phases are done, tested and pushed to `main`. Nothing was deployed by hand, no production database was touched, and no destructive cleanup ran.

| Phase | What it covers | Commit |
|---|---|---|
| Pre-work | Duplicate Select options fix, supplier-aware BOQ | `1e7782f` |
| 0-2 | Audit log, approval workflow 3, cost/selling visibility, CRM access (Handled by, technical tasks, Request Proposal) | `b17fa7f` |
| 7-8 + Cash | Withholding Tax (tax settings, vendors, purchase invoices, fixed assets); ledger-based Cash module | `706c237` |
| 3 | Hybrid as a system type: CRM, Deal Engine (HYB), Won, ERP | `c670eec` |
| HR | Martyrs Fund 0.05% of gross wages, own journal row, taken from Salaries payable | `5e50c34` |
| 4 | Per-line category addition and discount; Pricing tab removed; per-person limits | `6cb39d4` |
| HR + ERP | HR Employee payroll report; WHT on vendor expenses | `3ad0890` |
| 5-6 | Price Book (merge, lowest valid price, Refresh prices, technical data, Approved for pricing); suppliers (delete, rollback, missing items) | final commit |
| 9-10 | Full regression; this report | final commit |

## 2. What changed, by area

**Access and approvals (Phases 1-2)**
- A generic audit log (user, time, module, record, old and new value). The MD and platform admins read it at `/api/v1/audit-log`.
- Approval workflow 3:
  - Stage 1: the Sales Engineer on their own deal, or the Technical Engineer.
  - Stage 2: both the BDM and the S&C Director.
  - MD sign-off only when required: net above EGP 1.5M, a line below cost, gross profit below the floor, or a signer above their own limit.
  - The same person can never sign two stages, and any change resets the sign-offs.
- Cost and selling information are separate. The Technical Engineer sees costs but never selling prices or margins. Pricing Configuration is MD only.
- CRM:
  - Every move needs a "Handled by".
  - Sales works only on its own leads; Technical only on leads assigned to it.
  - "Proposal Sent" is renamed "Request Proposal", and the BDM gets an assignment list.

**Withholding Tax and Cash (Phases 7-8)**
- Tax settings: configurable VAT and WHT rates, each with its liability account.
- Vendors: a WHT default rate per vendor.
- Where WHT applies: purchase invoices, fixed assets and, since 1 Dec, vendor expenses take the chosen or default rate.
- How it is booked:
  - WHT is never an expense and never changes a cost.
  - The vendor is owed amount + VAT − WHT, and payments settle that net.
  - A rate different from the vendor default is audited.
- The Cash module now lists every posted cash or bank movement from the ledger: journal entries, any expense and payments. Each row shows the account used as its payment method.

**Hybrid (Phase 3)**
- Lead system type (On-Grid / Off-Grid / Hybrid) on the lead form, filters, export and dashboard.
- A Hybrid lead opens as a Hybrid Deal Engine project with code `HYB-000001`.
- BOQ: until hybrid sizing rules exist, the engineer picks the hybrid inverter and lithium battery from the Price Book and enters the quantities. Nothing is estimated, and no feasibility is calculated.
- A Won Hybrid deal creates an ERP project typed Hybrid.

**Per-line pricing (Phase 4)**
- Each BOQ line has a category addition % and a discount %. Unit selling price = unit cost × configured markup × (1 + addition) × (1 − discount).
- The Pricing tab is gone; the price summary sits under the BOQ. Overhead, contingency, profit, bonus and incentive come only from Pricing Configuration.
- Who edits: the MD, BDM, Sales and Technical can edit the percentages (Technical without seeing selling prices).
- Below-cost lines need the MD's sign-off.
- Per-person limits (maximum discount, net approval limit) are blank until the MD sets them on Pricing Configuration.
- Existing revisions keep their price.

**Price Book and suppliers (Phases 5-6)**
- One item per product:
  - The merge tool (MD) keeps one item and moves supplier prices and open-revision references onto it. Old keys still resolve.
  - Supplier uploads match on brand + model + rating and flag likely duplicates.
- Lowest valid price: AUTO breaker, lug and MC4 lines take the cheapest valid quote among all matching items. With no valid quote, they use the reference price marked RECHECK PRICE.
- Refresh prices (BOQ tab, Technical/MD):
  - Re-prices AUTO lines and keeps quantities.
  - Flags OVERRIDE lines when a cheaper valid quote exists.
  - Names lines whose item is gone.
  - Never runs on a revision already issued to the client.
- Recalculate names a missing item instead of failing silently.
- Technical data:
  - The spec's fields are in the Edit dialog, in extra upload columns and in a bulk technical-data upload.
  - A breaker with its rated current leaves "Needs technical data".
- "Approved for pricing" (MD) works per item or per upload, for simple categories only. It is refused for PV modules, inverters, batteries and AC cable.
- Rollback:
  - Asks for confirmation (file name, number of prices) first.
  - Runs in batches in the background with progress shown.
  - Is locked while it runs, so it can no longer run twice.
- Upload history shows "Loading" while it loads, and choosing a vendor keeps unsaved BOQ edits.
- Suppliers: the MD can delete a Removed supplier with no confirmed uploads; this is audited.

**HR**
- Martyrs Fund: 0.05% of each employee's gross wages. It is deducted from net pay and posted as its own journal row (account 2340), including on Post to ERP.
- Employee report (Pay > Employee report): each employee's payroll month by month.
  - Closed months show exactly what was paid.
  - Filters: date range, search, department and status.
  - CSV export with totals.

## 3. Before go-live (admin steps, no code)

1. ERP > Sectors: create an active sector named exactly **Hybrid** before the first Hybrid deal is marked Won. Otherwise that handover is refused with a clear message and can be retried.
2. ERP chart of accounts: account **2340 Martyrs Fund payable** must exist, or the HR "Martyrs Fund payable" mapping must point at a real liability account. Otherwise Post to ERP returns the named missing-account error.
3. Optional: create Price Book items in the "Hybrid Inverter" category with prices, and MD per-person limits on Pricing Configuration.
4. Pushing to `main` may trigger the hosting deploy. No database migration is needed: every new field is additive and existing records read as before.

## 4. Waiting for an MD decision (nothing done automatically)

- **Supplier wipe (SUP-0001 to SUP-0007):** the complete wipe and restarting codes at SUP-0001.
  - Built so far: the per-supplier Delete, and a read-only dry-run report at `GET /api/v1/commercial/suppliers/cleanup-plan` (MD).
  - The ERP vendors #2000, #2001 and #2009 to #2013 were not touched (keep or unlink is the MD's call).
- **Per-person sales limits:** the enforcement is built, and the values are blank until the MD sets them.
- **Hybrid sizing and feasibility rules:** to be approved. Until then, Hybrid BOQs are manual selections.

## 5. Known limitations

- **Older tests:**
  - The 24 test files that already failed before this work fail the same way today.
  - Several of them encode rules the 30 Nov requirements replaced (for example, the S&C Director saving the pricing configuration, or the go-live role rules), so their expectations should be rewritten.
  - List: handoff section 13.
- **WHT gaps:** purchase-invoice import still accepts only WHT 0/1/3/5, and Sales Orders keep their fixed WHT list.
- **"Lowest valid price across items"** covers breakers, lugs and MC4 only. Modules, inverters, batteries and AC cable keep the engine's own pick, because sizing depends on that exact item.
- **Interrupted rollback:** if the server restarts during a rollback, it can be started again after 10 minutes without a heartbeat. It is safe to re-run.
- **Existing bugs found during the work, not fixed (out of scope):**
  - A material created without a source workbook returns a 500 error.
  - `mdThresholdOverride` is not a stored field.
  - The fixed-asset number counter sits outside the transaction.
- **Missing reference:** the 23 Nov Access and Approval Matrix (ERP/HR detail) was not in the workspace.

## 6. Test evidence (1 Dec 2026)

**Backend**
- 178 test files. `test/portal/systemAccess.test.js` was not run: it reaches production.
- 177 run on a local database: 1,834 passed, 76 failed, 4 skipped.
- All 76 failures are pre-existing. They fail identically on the code before these changes (checked file by file on clean copies of earlier commits).
- New test files written in this work, all passing:
  - approval workflow 3 (10);
  - CRM access (10);
  - withholding tax (8);
  - cash (1);
  - Hybrid lifecycle (7);
  - HR Post to ERP Martyrs Fund (1);
  - line pricing (8);
  - HR employee report (2);
  - Price Book / suppliers A4-A5 (8).

**Frontend**
- Type check clean, production build OK.
- Unit tests 63/63.
- Component tests 24/24, of which these were added in this work:
  - Hybrid form (3);
  - BOQ line pricing (3);
  - supplier rollback (2).

## 7. Safety rules followed

- **Local data only:** no run of `server.js` or any `server/scripts/*`; tests used local MongoDB only, and the HR test files refuse any non-local database.
- **Nothing destructive:**
  - no production data was read or changed;
  - no historical approved revision was rewritten (merges skip Won and superseded revisions);
  - the supplier cleanup stayed a dry run.
- **Pricing and approval rules respected:**
  - VAT unchanged;
  - no zero used for a missing price;
  - WHT never an expense and never a cost reduction;
  - no self-approval and no two stages by one person;
  - MD rights never granted from platform-admin status alone;
  - selling prices never sent to the Technical Engineer.
- **Repository hygiene:**
  - every commit used explicit file paths;
  - nothing secret was committed;
  - `analytics.png`, `o-auth.tsx` and the Arabic CSV were never committed;
  - `reports & requirments/` and `xlsx data/` stayed out of git.
