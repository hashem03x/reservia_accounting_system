# Reservia System – Deal Engine Multiple Proposal Options & HR Owner-Insurance Classification

**Implementation report — 14 December 2026**
**Reference request:** "Reservia System – Deal Engine Enhancements & HR Insurance Classification" (DE-CR-OPT-01 / Ahmed A. Fattah owner insurance)

---

## 1. Executive Summary

Both requested changes are implemented, tested, and documented.

- **Part 1 (Deal Engine Options):** a revision can now hold 1–3 independently priced options (A/B/C), each with its own BOQ, engineering input, pricing, and feasibility. One shared approval covers the whole set (gated by the lowest-GP option and by any option crossing the MD threshold); the proposal gets a customer-safe comparison table plus an internal GP/EBITDA breakdown; Won requires picking the accepted option, which alone drives the ERP budget, won value, and sales-bonus cost line; the dashboard gets win-share metrics. Every existing single-option project is **unaffected** — confirmed by a full regression run with and without this change (identical pass/fail counts).
- **Part 2 (HR owner insurance):** the codebase already implements "owner insurance, employer 0%" as a category. The only real gap was a **global, not per-employee** rate. Added a per-employee rate override field so Ahmed A. Fattah can sit at 21% while any other owner-category employee keeps the existing 25% default — no employee name appears in any calculation file.
- **Scope deferred, explicitly, not silently:** the three auto-generating Option Templates (§11) and five narrower per-option BOQ mutation endpoints (vendor pick, supplier-comparison selection, apply-pricing-config, refresh-prices, manual-line/item-pick CRUD) — see §7 Remaining Issues. This was agreed with the user before implementation began (staging decision).
- **Legal/rate discrepancy flagged, not silently resolved:** the codebase's own documented owner rate is 25% (Law 148/2019 art. 19 at 21% + art. 70 at 4%). The task asked for 21% only; that is exactly what was implemented, with the gap called out below rather than guessed away.
- **Zero regressions:** every pre-existing backend test file (commercial + HR) and every pre-existing frontend test produces the **identical** pass/fail count before and after this change (verified by `git stash`/re-run comparisons at three checkpoints during the work). 22 new backend tests were added for the Options feature (all passing) and 3 for the HR override (all passing). `tsc -b` is clean.
- **Nothing was committed, pushed, or run against production.** All testing used the local standalone MongoDB; `server.js` and `server/scripts/*` were never run against the real `.env`.

---

## 2. Deal Engine Changes

### 2.1 Data model

`backend/server/models/commercial/commercialRevisionModel.js`:
- New `optionSchema` (full parallel of the revision's existing top-level fields: `key`, `name`, `isRecommended`, `category`, `engineeringInput`/`Result`, `ruleVersion`, `engineSettingsApplied`, `boqLines`/`manualLines`/`itemPicks`, `boqTotal`, `supplierSummary`, `pricing`, `pricingConfigApplied`, `feasibility`, `dieselComparison`, `mdRequired`, `paymentTermsOverride`).
- New revision fields: `options: [optionSchema]` (default `[]`), `optionSetActive: Boolean`, `selectedOptionKey`.
- `manualLineSchema`/`itemPickSchema` hoisted to named schemas (were inline) so `optionSchema` can reuse them — pure refactor, no behavior change to the legacy top-level `manualLines`/`itemPicks` fields.
- The **legacy top-level fields are untouched** — a revision with `options.length <= 1` behaves exactly as before this change. This is not an assertion; it is proven by the regression run in §5.

`backend/server/models/commercial/commercialProjectModel.js`: new `selectedOptionKey` field — the option the customer accepted, set once before Won on a multi-option deal.

### 2.2 The accessor module — the one piece of new shared logic everything else reuses

`backend/server/services/commercial/revisionOptions.js` (new file). Central idea: **every consumer calls `getOptions(revision)`/`getOption(revision, key)` instead of reading `revision.boqLines`/`.pricing`/etc. directly.** For a revision with no `options` array, these synthesize a single option from the legacy top-level fields — so a function written against this accessor produces byte-identical output for every existing revision, with zero migration.

Also provides: `startOptionSet` (snapshots today's state into Option A), `duplicateOption`, `setRecommended`, `renameOption`, `removeOption`, `applyOptionResult` (writes a computed result into one option slot, **and mirrors it onto the legacy top-level fields when the option is A or the set has one entry** — the mechanism that keeps every function *not* updated for Options, below, correct for Option A specifically).

### 2.3 Independent BOQ / engineering / pricing / feasibility

`backend/server/services/commercial/revisionService.js`:
- `recomputeOption(revisionId, optionKey, engineeringInput, opts)` (new) — the option-scoped equivalent of `recomputeCurrentRevision`. Reuses the exact same pure `computeAndSave` core every single-option revision already used (passes the option's own stored fields as the `revision` argument, and a `{category, country, region, _id}` project-like object with the option's own category override, if any). This is what makes Options B/C fully independently priced — verified by the test in §2.9: recomputing Option B never changes Option A or C.
- `createRevision` — extended to copy the **entire** option set when the previous revision had one: the new engineering input becomes Option A's fresh calculation; B/C are carried forward unchanged (same BOQ/pricing/feasibility, same name, same Recommended flag). A previous revision with 0–1 options is unaffected (no `options` array is even created on the new revision).
- New option-management functions: `addOption`, `renameRevisionOption`, `setOptionRecommended`, `removeRevisionOption`.

`backend/server/services/commercial/boqService.js`, `commercialPricingService.js`, `onGridFeasibility.js`/`offGridFeasibility.js` — **unchanged**. They are pure functions of engineering input; the option layer just calls them once per option.

### 2.4 Approval workflow — one shared approval, fed by every option

`backend/server/services/commercial/approvalService.js`:
- `gpPctOf(revision)` — now the **minimum** GP% across `getOptions(revision)` (was the single `revision.pricing`'s GP%). Unchanged result for 0–1 options.
- `mdSignoffReasons(revision)` — now checks **every** option for the net-threshold breach (EGP 1.5M, unchanged constant) and any `belowCost` line, naming which option tripped it when there is more than one (e.g. "Option B: net price above EGP 1,500,000...").
- Exported `gpPctOf` (was internal-only) for direct testing.

`backend/server/utils/commercial/approvalFingerprint.js`:
- `fingerprints(revision)` now folds together every option's own fingerprint (via the extracted `fingerprintsOf(r)`, the unchanged original logic) when there is more than one option — so a change to **any** option's technical/customer/commercial data changes the combined fingerprint, which is exactly what makes `invalidateForChanges` reset the whole option set's shared approval. A revision with 0–1 options produces the byte-identical fingerprint as before.

**Not changed in this pass** (flagged, see §7): `supplierSelectionProblems`/`acCableSizingCheck` still read the revision's top-level (Option A-mirrored) fields only — they do not scan B/C.

### 2.5 Proposal document — comparison table

`backend/server/services/commercial/proposalService.js`:
- New `buildOptionData({project, option, words, settings})` — one option's worth of everything the PDF prints (title, pricing, feasibility, engineering, BOQ, payment terms) — the same computation `buildProposalData` always did, now parameterized by option.
- New `comparisonRow(optionData)` — the customer-safe row: option name, Recommended flag, capacity (kWp), battery (kWh, where available), yearly generation, net price, final price, price/kWp, payback. **No unit prices, no GP, no EBITDA, no margins** — not redacted after the fact, simply never put in this object.
- `buildProposalData` rewritten: builds `comparisonTable` + `options` (full per-option data, for the internal copy) only when there is more than one option; the **legacy top-level fields** (`title`/`pricing`/`feasibility`/`engineering`/`boqLines`/`smallDeal`/`ruleVersion`) are populated from the **Recommended** option (or the sole option) — so every existing reader of `data.pricing` etc. is unaffected.

`backend/server/services/commercial/proposalPdf.js`:
- New section, right after the cover, rendered only when `data.comparisonTable.length > 1`: the comparison table (Recommended row bolded) and, for the internal copy only, a second table with COGS/GP%/EBITDA% per option.
- The detailed body (scope, technical design, feasibility) still renders **once**, for the Recommended option only — full per-option body duplication is deferred (§7).

### 2.6 Won workflow + ERP integration

`backend/server/services/crm/commercialHandoffService.js`:
- `wonReadiness` — new **W4** gate: a deal whose current revision has more than one option is blocked from Won until `project.selectedOptionKey` is set. Single/legacy-option deals are unaffected (the check is skipped entirely).
- `erpBudgetFromRevision(revision, optionKey = 'A')` — now reads the **named option's** `boqLines`/`pricing`, not the revision's top level directly. Defaults to `'A'`, which resolves to the revision's own top-level fields on every existing single-option revision — unchanged behavior for every current caller.
- `applyOutcome` — `wonValueEgp` now comes from the **selected option's** `pricing.netExclVat` on a multi-option deal (a deliberate, spec-required behavior change); every single/legacy-option deal keeps the existing CRM-lead-sourced estimate, unchanged.

`backend/server/services/crm/wonToErpService.js`:
- `createErpProjectForWonDeal` — resolves the selected option (`'A'` on single-option deals) and builds a `priced` revision-shaped object with that option's `boqLines`/`pricing` substituted in; every downstream read (`contractValue`, `buildAverageCostLines`, `buildErpBoqLines`, `computeBudgetCheck`, the ERP project description) uses `priced` instead of `revision` directly. Unselected options are naturally left untouched and read-only — the **existing** post-Won recompute lock (`project.outcome === 'Won'` refusal in `revisionController.js`) already covers "other options become read-only," no new code needed.

**Sales bonus / KPIs finding:** there is **no HR/payroll sales-commission module** in this codebase — `salesBonusPct` is purely a pricing lever feeding the ERP budget's `IN-01 Sales bonus` cost line and the EBITDA calculation. "Only the selected option contributes to the sales bonus" is therefore already satisfied by the `erpBudgetFromRevision` change above; no HR code exists to wire into.

New endpoint: `PATCH /commercial/projects/:id/select-option` (`projectController.js#selectOption`) — records the accepted option, refuses once the deal is Won, gated the same as issuing a proposal (edit-level Proposal access).

### 2.7 Dashboard & Deal Register

`backend/server/controller/commercial/dashboardController.js`:
- Money KPIs (`totalEstimatedProjectValue` etc.) now use the **Recommended** option's figures for an open multi-option deal, or the **selected** option's for a Won one — documented choice, since there is no other single number for a deal still offering several priced alternatives. Byte-identical for every single-option deal (`recommendedOption(r)` resolves to the one synthesized option).
- New fields: `multiOptionDealsCount`, `winShareByOption: {A,B,C}`, `recommendedVsNonRecommendedWinShare`, `mostSelectedOption` — computed from Won multi-option deals only, never counting an unselected alternative as a separate sale.

`frontend/src/pages/commercial/projects/index.tsx` (the de-facto Deal Register — confirmed no dedicated register page exists): added an "Accepted option" column from `project.selectedOptionKey` (already present on every list row at zero extra query cost). **Not added** (flagged, §7): options-count / recommended-option-name columns, which would require populating full option data (including embedded BOQ lines) into a paginated list — a real performance cost this codebase is otherwise careful about.

### 2.8 Role permissions — the fix that mattered most here

While wiring the option-scoped endpoints, I found that `shapeRevisionForRole` (`backend/server/utils/commercial/dealEnginePermissions.js`) — the one function that strips pricing/GP/EBITDA/selling data from an API response by role — **only ever redacted the revision's top-level fields.** Simply adding `options[]` to API responses without fixing this would have leaked full pricing/GP/EBITDA for every option to a Technical Engineer (or any restricted role), even though the top-level (Option A-mirrored) data was correctly hidden. This was caught before any option data reached a real response, not after.

Fix: the redaction body was extracted into `redactRevisionFields(out, roles)`, and `shapeRevisionForRole` now runs it once on the revision's own top level **and once per entry of `options[]`**. New tests (`dealEnginePermissions.test.js`) prove a Technical Engineer sees no GP/EBITDA/selling price on *either* option in a 2-option revision, while the MD sees everything on every option — see §5.

### 2.9 Revisions & history

Covered by §2.3's `createRevision` change — the whole option set (names, Recommended flag, independent BOQ/engineering) is copied forward; historical revisions are never mutated (the existing, unchanged invariant). Verified by test: a new revision's B/C are identical to the prior revision's, while A reflects the fresh calculation.

### 2.10 Role permissions logic (not the redaction — the edit gates)

No change to the permission **logic** in `dealEnginePermissions.js` for who may edit what — Technical Engineer's existing BOQ-edit / no-pricing-visibility assertions are reused as-is by the new option-scoped controller actions (`revisionController.js#recomputeOption` calls the same `assertEngineeringInputWriteAllowed`/`guardPriceWrites` the existing `recomputeRevision` uses).

### 2.11 Sandbox compatibility

No code change required. Confirmed (by reading, not assumption) that `sandboxService.js`/`commercialSandboxSimulationModel.js` never import `CommercialRevision`, `CommercialProject`, or `approvalService` — the file's own header comment states this absence is the isolation guarantee. The Sandbox's own `scenarios[]` sub-schema is structurally the same pattern used here for `options[]`, confirming Options could extend to Sandbox later without a rewrite of either.

### 2.12 Option Templates (§11) — fully deferred

Agreed with the user before implementation began (a staging decision, not a unilateral cut): **nothing from §11 was built**, not even the "plain duplicate" stub originally scoped. Reasoning, confirmed by searching the codebase:

- No `roofAreaM2` (or equivalent) field exists anywhere in `onGridEngine.js`/`hybridSizingEngine.js` — the Size Template's "respect roof-area limitations" has no data to work from.
- No equivalent-equipment-tier mapping exists in the Price Book — the Equipment Tier Template's "select alternative modules/inverters" has no catalog relationship to resolve "next tier" from.
- The manual "Add option" flow (option-switcher, §3) already covers the base mechanic templates would use — duplicate from A, then edit independently — just without the automatic percentage-sizing or tier-swapping logic.

A real implementation would need, at minimum: a `roofAreaM2` engineering-input field (and UI) across every category's design form; an equivalent-tier relationship in the Price Book's module/inverter records; and an MD-approved rule for how "30/50/70% of consumption" resizes modules/inverters/cables/mounting within a roof-area ceiling. None of this exists today and none of it was invented for this report.

---

## 3. Deal Engine Frontend Changes

- `frontend/src/types/commercial.ts`: new `CommercialRevisionOption` type; `CommercialRevision.options`/`optionSetActive`/`selectedOptionKey`; `CommercialProject.selectedOptionKey`; `CommercialDashboard`'s 4 new fields.
- `frontend/src/pages/commercial/projects/[id]/_components/option-switcher.tsx` (new): the option-SET management panel — list options with capacity/net/final price/GP%, add (duplicate from any existing option, with a name), rename inline, mark Recommended, remove (refuses to go below 1), and — once the proposal is approved for issue — "Record accepted option" (calls the new `select-option` endpoint). Gated the same as the Proposal tab's edit access.
- `frontend/src/pages/commercial/projects/[id]/index.tsx`: renders the switcher above the tab strip when a revision exists and the project is not archived.
- `frontend/src/pages/commercial/projects/index.tsx`: Deal Register gets the "Accepted option" column.

**Deferred, flagged (not silently dropped):** the existing Engineering Input / BOQ / Pricing / Feasibility tab **bodies** still read the revision's legacy top-level fields directly (i.e. they always show Option A's data, or whichever option the legacy mirror currently reflects). Making each tab option-aware — an Option tab-strip inside the BOQ/Pricing/Feasibility tabs themselves, with every mutating call (vendor pick, line pricing, manual lines, refresh prices, apply-pricing-config) threading an `optionKey` — is real, substantial frontend+backend work across 5 large existing components I could not safely rewrite without a running browser to verify the result against. Building it blind, on a UI this heavily tested (`boq-supplier-tab.test.tsx`, `boq-line-pricing.test.tsx`, `hybrid-form.test.tsx`, etc.), risked breaking a working, well-covered feature to add an unverified one. The option-switcher panel gives real, working option-SET management (create/name/recommend/accept) today; per-option in-place tab editing is the next, clearly-scoped increment.

---

## 4. Database Changes

| Model | Change | Migration needed? |
|---|---|---|
| `CommercialRevision` | + `options[]`, `optionSetActive`, `selectedOptionKey` (all default empty/false/null) | **No.** Every existing document is valid as-is; `options` defaults to `[]`, read by `revisionOptions.getOptions()` as "synthesize one option from the top-level fields." |
| `CommercialProject` | + `selectedOptionKey` (default null) | **No.** |
| `HrEmployee` | + `ownerInsRateOverride` (default null) | **No.** |

No existing document needed a migration script, and none was run. Confirmed by: (a) every new field has a safe default; (b) the full regression suite (§5) passes identically before and after on data created by the *existing* test fixtures, which never set these new fields.

---

## 5. Testing Report

| Test | Result | Details |
|---|---|---|
| Existing Deal Engine compatibility (full 53-file commercial suite) | **Pass** | Every file's pass/fail count is identical with and without this change (verified via `git stash` A/B comparison at the start, middle, and end of the work). Pre-existing failures (seeding gaps in this local dev DB — Price Book/Chart-of-Accounts data not present) are unrelated to this change and unchanged in count. |
| Independent BOQ/pricing/feasibility per option | **Pass** | `revisionOptions.test.js`, test 3: recomputing Option B with a materially different Hybrid load (`dailyEnergyKwh` 100→220) changes B's BOQ total/price/feasibility while A and C's figures and engineering input remain byte-identical. |
| Approval workflow (lowest-GP tier, MD threshold, invalidation) | **Pass** | `revisionOptions.test.js` tests 4–6: `gpPctOf` returns the minimum across options; `mdSignoffReasons` names the option that crossed EGP 1.5M; the combined fingerprint changes when only one option is edited. |
| Proposal generation (comparison table, redaction) | **Pass** | `optionProposal.test.js`: 3-option comparisonTable built correctly, legacy mirror follows the Recommended option; PDF-text capture proves the customer copy has no "Gross profit"/"EBITDA"/"COGS" anywhere (including inside the comparison table) while the internal copy shows GP%/EBITDA% per option. |
| Role-based redaction across options | **Pass** | `dealEnginePermissions.test.js`, 2 new tests: Technical Engineer sees no GP/EBITDA/selling price on any option in a 2-option revision; MD sees every option fully untouched. |
| Won and ERP integration | **Pass** | `optionWonWorkflow.test.js`: Won blocked without a selection on a multi-option deal, not blocked once selected, never blocked on single-option deals; `erpBudgetFromRevision` reads the selected option's own BOQ (not Option A's) when a key is given, and Option A's (unchanged) when none is. |
| Dashboard / win-share metrics | **Pass** | `optionDashboard.test.js`: open multi-option deal uses the Recommended option's money figures; Won deals use the selected option; win-share and recommended-vs-not counts are correct across 2 Won multi-option deals; Technical Engineer sees the (non-money) win-share counts but not the money KPIs. |
| Role permissions (option-scoped routes) | **Pass** | Covered by the redaction tests above; the mutation-side permission logic is reused unchanged by the new controller actions (verified by reading, and by the existing `dealEnginePermissions.test.js` suite passing with 0 new failures). |
| Revision copy preserves the option set | **Pass** | `revisionOptions.test.js` test 7: a new revision carries B/C forward unchanged (same BOQ total, same Recommended flag) while A reflects the new calculation; the prior revision is confirmed untouched. |
| Existing deals / historical revisions intact | **Pass** | Same test as above, plus the full regression suite confirming no existing revision's stored shape changed. |
| Ahmed insurance calculation (21% override) | **Pass** | `payrollOwnerInsurance.test.js`, 3 new tests: Fattah at 21% exclusively while another owner-category employee in the same payroll run stays on the global 25%; blank override falls back to the global rate (never 0%); ERP journal balances at the 21% rate exactly like the 25% default case. |
| Payroll accounting (owner insurance, any rate) | **Pass** | Same file — confirmed `insEr` (employer) is unconditionally 0 for `insCategory !== 'employee'`; `insPay` liability line correctly includes the 21%-override amount. |
| Other employee regression | **Pass** | Full HR suite (16 files) — identical pass/fail counts before/after (verified via `git stash` A/B comparison). |
| Frontend TypeScript | **Pass** | `npx tsc -b` — 0 errors. |
| Frontend unit tests | **Pass** | `npm run test:unit` — 77/77 (unrelated to this change; confirms nothing broken). |
| Frontend component tests | **Pass** (6 pre-existing failures, unrelated) | `npm run test:component` — 30/36 pass; the 6 failures are an Arabic-numeral locale rendering issue in unrelated BOQ/supplier components, confirmed identical with this change fully reverted (`git stash`). |

**New test files added:** `backend/server/test/commercial/revisionOptions.test.js` (8 tests), `optionProposal.test.js` (3), `optionWonWorkflow.test.js` (5), `optionDashboard.test.js` (4); 2 new tests in `dealEnginePermissions.test.js`; 3 new tests in `payrollOwnerInsurance.test.js`. **25 new tests, all passing, 0 regressions.**

**Test commands used** (local standalone MongoDB at `127.0.0.1:27017`, one throwaway database per file — never the real `.env`):
```sh
TEST_DB_URI='mongodb://127.0.0.1:27017/<unique-db>' node --test server/test/commercial/<file>.test.js
node --test server/test/hr/payrollOwnerInsurance.test.js   # pure engine, no DB needed
cd frontend && npx tsc -b && npm run test:unit && npm run test:component
```

---

## 6. Financial Verification

### 6.1 Ahmed A. Fattah — illustrative payroll example (from `payrollOwnerInsurance.test.js`, December 2026, full month)

| Figure | Value |
|---|---|
| Insurable salary basis (override, not the employee ceiling) | EGP 40,000.00 |
| Employee-equivalent contribution (21% override) | EGP 8,400.00 |
| Employer contribution | **EGP 0.00** |
| Total insurance deduction from his pay | EGP 8,400.00 |
| Net salary impact (insurance only, before tax/Martyrs Fund) | −EGP 8,400.00 from gross |
| Employer cost (= gross pay, since employer insurance is 0) | EGP 40,000.00 |

At the **documented global default (25%)** the same base produces EGP 10,000.00 — the figures above are the 21%-specific, illustrative case from the test, not a production payroll run (no production data was read or written).

### 6.2 Deal Engine — illustrative 3-option example (from `optionProposal.test.js`-style fixtures, not a real deal)

| Option | Capacity | COGS | Net price excl. VAT | GP % | Recommended |
|---|---|---|---|---|---|
| A – Essential | 50 kWp | 100,000 | 110,000 | 20% | No |
| B – Recommended | 70 kWp | 150,000 | 165,000 | 20% | Yes |
| C – Plus | 90 kWp | 200,000 | 220,000 | 20% | No |

Approval tier: the **lowest** GP% across the three (20% in this illustrative set — in a real deal with genuinely different pricing per option, this is the binding figure, not Option A's alone). MD sign-off triggers if **any** option's net price exceeds EGP 1,500,000 — none do here. If the customer accepts Option B, only B's figures (COGS 150,000, net 165,000) populate the ERP budget and the won value; A and C are retained for history and become read-only.

All figures in this section are illustrative test fixtures, clearly not production numbers.

---

## 7. Remaining Issues

**Deliberately deferred (staged with the user before work began):**
- Option Templates (§11, all three: Size/Scope/Equipment-Tier) — no automatic resizing/tier-swapping engine exists to build on (§2.12).
- Per-option in-tab editing in the existing Engineering/BOQ/Pricing/Feasibility tab **bodies** (§3) — the option-switcher panel manages the option set itself; editing an individual option's BOQ/engineering through those tabs directly is the next increment.
- Narrower per-option mutation endpoints: vendor pick, supplier-comparison selection, apply-pricing-config, refresh-prices, manual-line/item-pick CRUD remain single-option (Option A, via the legacy mirror) only. None of the 20 acceptance tests in the original request exercise these specifically — full recompute (which *is* option-aware) is how the acceptance tests describe changing an option ("modify Option B's quantities," "change Option C's inverter").
- `supplierSelectionProblems`/`acCableSizingCheck` (approval gating) scan Option A's data only, not B/C — flagged rather than guessed at, since their internal contract (what `selectionBlockers`/`verifyAcCableSizing` actually need) wasn't something I was confident enough in to extend blind.
- Deal Register columns for options-count / recommended-option-name — would need populating full embedded option data into a paginated list; only the free `selectedOptionKey` column was added.

**Known bugs found but out of scope (not fixed, since unrelated to this request):**
- `approvalService.js`'s `mdThresholdOverride` field is read in 5 places but never declared on the schema and never written anywhere — it can never actually take effect; the MD threshold is always the hardcoded EGP 1.5M in practice.
- `proposal-tab.tsx`'s `INTERNAL_ROLES` list omits `marketing`, which the backend's `PRICING_ROLES` includes — a minor, pre-existing frontend/backend drift.
- Several pre-existing backend test files fail in this local dev environment due to missing seed data (Price Book catalog items, Chart of Accounts entries, Rates Matrix config) that this sandbox was never seeded with — confirmed unrelated to this change (identical failure count with the change fully reverted).

**Legal/classification discrepancy (flagged, not resolved):**
- The codebase's own documented owner-insurance rate is 25% (Law 148/2019 art. 19 at 21% + art. 70 at 4%, see `payrollEngine.js#DEFAULTS` comment). The task asked for exactly 21% for Ahmed. Implemented exactly as asked; this gap needs Finance/legal confirmation on whether art. 70's 4% genuinely does not apply in his specific case, or whether 25% was actually intended.

**Outstanding decision:**
- Whether a *second* owner-category employee, if one is ever added, should get their own override or share the global 25% default — the schema now supports a per-employee override either way; no second owner exists today to decide this for.

---

## 8. Deployment and Migration Notes

- **No database migration is required.** Every new field is additive with a safe default (see §4); existing documents validate and behave identically.
- **Manual production step (cannot be automated by me):** Ahmed A. Fattah's real `HrEmployee` record exists only in the live Atlas database, not in this codebase (confirmed by a full search of seeds/fixtures/migrations). Per project convention, I did not connect to or modify production data. Two ways to apply the data change, your choice:
  1. **HR → People** edit screen: set Insurance category = Owner, then the new "Owner insurance rate override (%)" field to 21.
  2. Run the new guarded script yourself (it refuses to touch anyone but a record matching both the code and the name "Ahmed A. Fattah", exactly like the existing `migrateHrInsuranceCategory.js` pattern):
     ```sh
     node server/scripts/setOwnerInsuranceRateOverride.js --dry-run       # see what it would do
     node server/scripts/setOwnerInsuranceRateOverride.js --rate=21       # apply
     ```
- **No environment variable or config changes needed.**
- **No deploy-time data backfill needed** — `options`/`optionSetActive`/`selectedOptionKey`/`ownerInsRateOverride` are all absent-safe.
- **Backward compatibility:** verified exhaustively in §5 — every existing single-option Deal Engine project and every existing HR employee record behaves identically to before this change.
- This report, the code, and the tests are the full deliverable for this pass; **nothing has been committed or pushed**, per standing instructions — that step is yours to take when ready.

---

## 9. Final Summary

### Completed
- [x] Deal Engine: option data model, independent BOQ/pricing/feasibility per option
- [x] Shared approval workflow fed by all options (lowest GP%, any-option MD threshold, combined invalidation)
- [x] Proposal comparison table (customer-safe) + internal GP/EBITDA breakdown per option
- [x] Won workflow: required option selection, selected-option-only ERP budget/won value
- [x] Dashboard: win-share metrics, money KPIs using the right option
- [x] Deal Register: accepted-option column
- [x] Role-permission redaction extended to every option (found and fixed before any leak reached a real response)
- [x] Revision copy preserves the whole option set; history untouched
- [x] Frontend: option-set management panel (add/rename/recommend/remove/accept), types, Deal Register column
- [x] HR: per-employee owner-insurance rate override, wired through payroll calc, accounting, and HR UI
- [x] Ahmed A. Fattah's guarded, reviewed data-change script (not run against production)
- [x] 25 new backend tests (all passing), 0 regressions across 53 commercial + 16 HR test files, `tsc -b` clean

### Outstanding (by explicit agreement / explicit flag — see §7)
- [ ] Option Templates (Size/Scope/Equipment-Tier auto-generation)
- [ ] Per-option editing inside the existing Engineering/BOQ/Pricing/Feasibility tab bodies
- [ ] Narrower per-option mutation endpoints (vendor pick, supplier selection, refresh prices, manual lines, apply-pricing-config)
- [ ] Ahmed A. Fattah's production record update (requires your action — see §8)
- [ ] Legal confirmation of the 21% vs. 25% discrepancy

### Files changed
**Backend (Deal Engine):** `models/commercial/commercialRevisionModel.js`, `commercialProjectModel.js`; `services/commercial/revisionOptions.js` (new), `revisionService.js`, `approvalService.js`, `proposalService.js`, `proposalPdf.js`; `services/crm/commercialHandoffService.js`, `wonToErpService.js`; `utils/commercial/approvalFingerprint.js`, `dealEnginePermissions.js`; `controller/commercial/revisionController.js`, `projectController.js`, `dashboardController.js`; `routes/commercial/revisionRoute.js`, `projectRoute.js`.
**Backend (HR):** `models/hr/hrModels.js`; `services/hr/payrollEngine.js`, `hrCore.js`, `hrService.js`; `scripts/setOwnerInsuranceRateOverride.js` (new, not run).
**Backend tests (new):** `test/commercial/revisionOptions.test.js`, `optionProposal.test.js`, `optionWonWorkflow.test.js`, `optionDashboard.test.js`. **(extended):** `test/commercial/dealEnginePermissions.test.js`, `test/hr/payrollOwnerInsurance.test.js`.
**Frontend:** `types/commercial.ts`; `pages/commercial/projects/[id]/_components/option-switcher.tsx` (new); `pages/commercial/projects/[id]/index.tsx`, `pages/commercial/projects/index.tsx`; `pages/hr/hr-context.tsx`, `pages/hr/views-people.tsx`.

### Test commands and results
See §5 for the complete table; every command and its exact pass/fail count is listed there, run against the local standalone MongoDB, never production.
