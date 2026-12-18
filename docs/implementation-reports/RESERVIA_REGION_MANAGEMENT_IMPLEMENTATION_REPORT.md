# Reservia Deal Engine – Region Management & Pricing Updates: Implementation Report

**Date:** 18 December 2026
**Scope:** Complete region list, distance-based transport pricing, regional yield configuration, region-change audit history, BOQ repricing and approval reset.
**Status:** Implemented and tested locally; committed and pushed to `main` on 18 Dec 2026, which deploys to production (Vercel). No production data was read or changed, and the migration script has not been run.

Decisions taken with the user before implementation (18 Dec 2026):

| Question | Decision |
|---|---|
| The 9 requested regions vs the 8 existing Rates Matrix regions | **Add alongside.** The 8 existing regions stay; 8 new ones are added (Cairo is the existing Cairo row). 16 regions in total. |
| Starting Near / Medium / Far transport rates | **The MD enters them.** No band rates are invented. Until they are entered, the original regions keep their own transport row and the new distance-based regions show a clear "enter the band rates" message instead of a price. |
| Installation rates for the new regions | **The row used today.** Each new region starts from the installation row its locations are priced on today, so no installation price changes. The MD can edit each row. |

---

## 1. Summary of completed changes

| Area | Status |
|---|---|
| Region list (16 regions) with areas and road distances from Cairo | Completed |
| Dahab moved to South Sinai; 6th of October and Sheikh Zayed in Giza at Cairo rates | Completed |
| Distance bands Near / Medium / Far (150 km and 400 km limits, configurable) | Completed |
| Transport and travel priced by distance band, never by region name | Completed (band rates to be entered by the MD) |
| Per-region yield, edited one region at a time, with "last updated" | Completed |
| Pricing Config "Regions & yield" table (region, areas, band, yield, last updated, edit) | Completed |
| Rates Matrix "Transport by distance band" section | Completed |
| Project form: region and area selectors kept in step, band shown, validation | Completed |
| Project history: region changes recorded server-side with old → new values, user, time, reason | Completed |
| Automatic BOQ repricing of every option on a region/area change; approvals reset | Completed |
| Migration script (report, optional idempotent city-table update) | Completed, **not run** against any real database |
| Automated tests (backend and frontend) | Completed: 21 backend + 11 frontend new tests pass |

---

## 2. Files created and modified

### Backend (`backend/`)

| File | Change |
|---|---|
| `server/utils/commercial/regions.js` | Single source of the region list: `LEGACY_REGIONS` (8), `ADDED_REGIONS` (8), `EGYPT_REGIONS` (16); `REGION_DEFINITIONS` (transport basis, install row source, yield source, areas with km); `DISTANCE_BANDS`, `distanceBand()`, `locate()`, `resolveProjectArea()`; governorate mapping updated (each moved entry keeps its `previous` region). |
| `server/services/commercial/siteRates.js` (**new**) | Resolves the installation row, transport row and travel fare for a project's region + area: Cairo rates, band rates, the region's own row, or a clear problem message. |
| `server/services/commercial/projectSiteService.js` (**new**) | `repriceAfterSiteChange()`: snapshots every option's figures, recalculates the mirror option and every other option, records before/after; on failure leaves the revision in Draft with the reason. |
| `server/services/commercial/dealEngineSettings.js` | Per-region yield merge with `byRegionUpdatedAt`; `regionAreas` and `distanceBands` settings with validation; city table defaults updated; `regionTable()` for the Pricing Config table; yield resolution own → followed region → Egypt default. |
| `server/services/commercial/ratesMatrix.js` | 16 rows (new regions prefilled from the row used today); Near/Medium/Far transport rates and per-band travel fare; validation (original regions need their own transport row; bands all-five-or-blank). |
| `server/models/commercial/ratesConfigModel.js` | `transportRatesEgpByBand`, `travelFareEgpByBand`. |
| `server/models/commercial/commercialProjectModel.js` | `area`; history entries gain `kind`, `reason`, `approvalsReset`, `repricing`. |
| `server/models/commercial/commercialRevisionModel.js`, `services/commercial/revisionOptions.js` | `regionPricing` stored per revision and per option (region, area, km, band, sources). |
| `server/services/commercial/boqService.js` | On-grid, utility, off-grid and hybrid engines read the site rates (area aware); band travel fare; feasibility records the yield basis. |
| `server/services/commercial/onGridEngine.js` | Site costs accept the "local" (Cairo-rates) flag. |
| `server/services/commercial/revisionService.js` | Passes the area through every calculation; stores `regionPricing`; keeps the list of reset sign-offs. |
| `server/controller/commercial/projectController.js` | `area` editable; region/area validation; `changeReason`; history entry written before the save; repricing straight after; region details in the form options. |
| `server/controller/commercial/pricingConfigController.js` | Returns the `regions` table with the configuration. |
| `server/controller/commercial/revisionController.js`, `services/commercial/approvalService.js`, `services/commercial/boqExportService.js` | Select `area` with the project so every recalculation path uses it. |
| `server/services/commercial/workbookImport/importService.js` | Keeps the new regions' rows and the band rates when a workbook is imported. |
| `server/utils/commercial/dealEnginePermissions.js` | Repricing figures in the history follow the existing pricing/cost visibility rules. |
| `server/utils/commercial/publicEstimatorInput.js` | The public website estimator keeps today's mapping (no price change on the website). |
| `server/scripts/migrateRegionManagement.js` (**new**), `package.json` | Report / optional city-table migration (`npm run db:migrate-region-management`). |
| Tests | `test/commercial/regionManagement.test.js` (**new**, 21 tests); updated `ratesMatrix.test.js`, `commercialWorkflow.test.js`, `test/crm/commercialHandoffRegion.test.js`, `test/crm/governorateNormalization.test.js`. |

### Frontend (`frontend/`)

| File | Change |
|---|---|
| `src/types/commercial.ts` | 16 regions; types for areas, bands, region table, region pricing, history entries. |
| `src/pages/commercial/projects/_components/create-project-modal.tsx` | Searchable region select; area select for the chosen region; "Transport pricing" shows Cairo rates or the band and km; area required for a new project or changed region; repricing warning with reason field. |
| `src/pages/commercial/pricing-config/regions-yield-card.tsx` (**new**) | Regions & yield table; edit modal (yield, areas and distances); band limits. |
| `src/pages/commercial/pricing-config/rates-matrix-card.tsx` | 16 rows; new regions show "Priced by distance band"; installation "Prefilled from …"; Near/Medium/Far transport and travel fare section with a "not entered yet" warning. |
| `src/pages/commercial/pricing-config/engine-settings-card.tsx` | Per-region yield table moved to Regions & yield; Egypt default and quick-estimate yield stay. |
| `src/pages/commercial/pricing-config/index.tsx` | Renders the Regions & yield card (global and project scope). |
| `src/pages/commercial/projects/[id]/_components/project-history-card.tsx` (**new**) | Project History timeline. |
| `src/pages/commercial/projects/[id]/_components/overview-tab.tsx` | Area row, transport pricing row, Project History card. |
| Tests | `pricing-config/region-management.test.tsx` (**new**, 7 tests), `projects/_components/project-region-area.test.tsx` (**new**, 4 tests); both added to `test:component` in `package.json`. |

---

## 3. Database schema and migration

**Schema additions (all optional fields; no field removed or renamed):**

- `CommercialProject.area: String`.
- `CommercialProject.editHistory[]`: `kind` (`edit` | `region`), `reason`, `approvalsReset [String]`, `repricing` (status, revision number, per-option before/after figures, or the error).
- `CommercialRevision.regionPricing` and `options[].regionPricing`: the site the figures were calculated with.
- `RatesConfig.transportRatesEgpByBand {Near, Medium, Far: [5 numbers]}` and `travelFareEgpByBand {Near, Medium, Far}`.
- Pricing Config `engine`: `yield.byRegionUpdatedAt`, `regionAreas`, `distanceBands {nearMaxKm, mediumMaxKm}`.

**No migration is needed for the feature to work.** The region list, areas, distances, bands, Giza following Cairo and the installation rows of the new regions all come from code defaults. Existing region values are unchanged: the 8 original region keys are the same strings, so every existing project, revision and approval still points at a valid region.

**`server/scripts/migrateRegionManagement.js`:**

- **Report mode** (default) lists projects per stored region, any value that is not a region, the Rates Matrix in force (which new regions still use the row used today; whether band rates are entered), and what the city table change would be.
- **`--apply`** saves one new Pricing Config version through the normal versioned, audited save. In it, the city → region table moves Dahab and the cities of the new regions to their new regions. Only cities still on their old default are moved, so an MD's own choice is kept.
- It is idempotent: a second run finds nothing to change (covered by a test).
- **It changes no project, revision or price.** It connects through the existing `dbSafety` checks used by the other scripts.
- It has **not** been run against any real database. Running `--apply` in production needs your approval.

---

## 4. Final region and area mapping

Distances are road distances from central Cairo, entered as **initial estimates**. They decide the band and are editable per region in Pricing Config → Regions & yield.

| Region | Areas (km from Cairo) | Transport | Installation row | Yield |
|---|---|---|---|---|
| Cairo – 10th of Ramadan | Cairo 0, New Cairo 25, Obour 35, 10th of Ramadan City 55 | Cairo rates | Own | Own (1,734 kept) |
| **Giza** (new) | 6th of October 35, Sheikh Zayed 30 | **Cairo rates** | Cairo row | **Follows Cairo** until set |
| Sharqia – Ismailia | Zagazig 85, Ismailia 130 | Band (Near) | Own | Default until set |
| Banha – Tanta – Menoufia | Banha 50, Shebin El Kom 85, Tanta 95 | Band (Near) | Own | Default until set |
| Damanhour – Kafr El Sheikh – Mansoura | Mansoura 125, Kafr El Sheikh 135, Damanhour 160 | Band (Near/Medium by area) | Own | Default until set |
| Fayoum – Beni Suef | Fayoum 100, Beni Suef 125 | Band (Near) | Own | Default until set |
| Minya – Sohag – Assiut | Minya 245, Assiut 375, Sohag 470 | Band (Medium/Far by area) | Own | Default until set |
| Qena – Luxor – Aswan | Qena 600, Luxor 660, Aswan 880 | Band (Far) | Own | Default until set |
| Kharga – Dakhla – Farafra Oases | Kharga 600, Farafra 630, Dakhla 790 | Band (Far) | Own | Default until set |
| **Cairo–Alexandria Desert Road** (new) | Sadat City 95, Wadi El Natrun 100, Nubaria 140 | Band (Near) | Damanhour row | Default until set |
| **Alexandria** (new) | Alexandria 220, Borg El Arab 210 | Band (Medium) | Damanhour row | Default until set |
| **North Coast** (new) | El Alamein 250, Matrouh 520 | Band (Medium/Far by area) | Damanhour row | Default until set |
| **Suez** (new) | Suez 135, Ain Sokhna 125 | Band (Near) | Sharqia row | Default until set |
| **Port Said – Damietta** (new) | Port Said 200, Damietta 200 | Band (Medium) | Sharqia row | Default until set |
| **Red Sea** (new) | Hurghada 460, El Gouna 440, Marsa Alam 730 | Band (Far) | Qena row | Default until set |
| **South Sinai** (new) | Sharm El Sheikh 500, **Dahab 590** | Band (Far) | Qena row | Default until set |

- **Dahab** is an area of South Sinai only. An area may belong to one region only; the server refuses a second one.
- The CRM governorate → region mapping follows: Alexandria → Alexandria, Matrouh → North Coast, Suez → Suez, Port Said and Damietta → Port Said – Damietta, Red Sea → Red Sea, South Sinai → South Sinai. Every moved entry keeps its previous region on record.
- The city table defaults follow (40 cities): Dahab → South Sinai, 6th of October and Sheikh Zayed → Giza, and so on.

---

## 5. Distance bands and initial assignments

| Band | Distance from Cairo | Rule |
|---|---|---|
| Near | 0 – 150 km | 150 km is Near |
| Medium | above 150 up to 400 km | 150.1 is Medium; 400 is Medium |
| Far | above 400 km | 400.1 is Far |

- The limits are stored in Pricing Config (`distanceBands`) and editable by the MD; the Near limit must be below the Medium limit.
- A project's band comes from its **area's** distance. If no area is set, the band is the one shared by all of the region's areas (e.g. Red Sea is always Far). A region whose areas span two bands (North Coast, Minya – Sohag – Assiut, Damanhour – Kafr El Sheikh – Mansoura) needs the area.
- **Transport is never keyed by region name.** Every region in the same band uses the same Near/Medium/Far row. A new area needs only a name and a distance: it falls into a band and uses that band's existing rates.
- Cairo and Giza use the Cairo transport row and no travel fares, as Cairo did before.

---

## 6. How existing transport rates were mapped

Per your decision, **no band rates were invented or derived.** The existing per-region rows could not be mapped to three bands without choosing between values. For the smallest size band, for example, near-Cairo regions charge 1,800, 2,000 or 2,500 today.

| Situation | Transport used |
|---|---|
| Cairo, Giza | The existing Cairo row (unchanged) |
| An original region, band rates **not** entered | The region's own existing row: **no price change** |
| An original region, band rates entered | The band rate for its area's band. The region's own row is used only when no band can be determined (no area, areas in two bands). |
| A new region, band rates entered | The band rate |
| A new region, band rates **not** entered | A clear message: "No Far band transport rates yet … Enter the Near / Medium / Far rates on Pricing Config → Rates Matrix → Transport by distance band." The revision is not priced at zero or at a borrowed rate. |

- The travel fare per person can be set per band. If it is blank, the engineer's/project fare is used as today.
- **Once the MD enters band rates, the original regions start using them on their next recalculation.** This is the requested behaviour, but it is a price change for those regions (see section 11).

---

## 7. How regional yield is stored and applied

- **Storage.** `engine.yield.byRegion` holds `{region: kWh/kWp/yr}` and `engine.yield.byRegionUpdatedAt` holds `{region: timestamp}`. Each save sends only the region being edited; the server merges per region, so editing one region never touches another. A blank value clears that region's own value.
- **Resolution** for a BOQ/feasibility calculation:
  1. The revision's site override, if the engineer entered one.
  2. Otherwise the region's own value.
  3. Otherwise the region it follows (Giza → Cairo).
  4. Otherwise the Egypt default (1,734).
- The yield used and its source are stored with the feasibility (`feasibility.assumptions.yieldKwhPerKwp` and the yield basis text), so existing revisions keep their figures until recalculated.
- **Cairo's 1,734 is preserved.** No other region has its own value yet, so all of them currently use the default: the same result as before.
- **UI.** Pricing Config → Regions & yield shows Region | Included areas | Distance band | Yield (own / follows … / Egypt default) | Last updated | Edit. Only the MD can save, through the existing `requireManageAccess` rule. In a project's own Pricing Config only the yields can be set; areas and band limits are global.
- The CRM size helper and website calculator still use the separate quick-estimate yield (1,951), as you decided on 17 Dec.

---

## 8. How project history records region changes

- **Server-side only.** In `projectController.updateProject`, the change list (`field`, `from`, `to`) is built from the stored project **before** anything is overwritten. It is pushed to `editHistory` with:
  - the user and their name;
  - the time;
  - `kind: 'region'`;
  - the optional reason (`changeReason`, up to 500 characters);
  - the sign-offs that were reset;
  - the repricing result.

  It is saved in the same write as the change.
- **A failed update records nothing.** Validation runs first, so an invalid region or area returns 400 before any history is written (covered by a test).
- **Every path is covered.** Region and area can only be changed through this endpoint (`PATCH /commercial/projects/:id`); project duplication copies the area.
- **Display.** Overview → Project History lists the entries newest first:
  - A region change shows "Region updated", a **Pricing impact** badge, and region and area old → new.
  - It also shows the user and time, the reason, "Approvals reset – must be signed again: Stage 1, …", and per option the band, yield, installation, transport, travel, cost, net price and gross margin before → after.
  - Figures follow the existing role rules: selling figures only with pricing access, costs only with cost access; the API strips them otherwise.
  - Ordinary edits show "Project details edited" without the badge.

Example (from the component test): *Region updated · Pricing impact. Region: Sharqia – Ismailia → South Sinai. Area: Ismailia → Dahab. Ahmed · 18 Dec 2026. Reason: Site is in Dahab. Approvals reset: Stage 1, Stage 2. Revision 2 repriced: Transport band — → Far, Yield 1734 → 2050 …*

---

## 9. How BOQ repricing and approval reset work

When the region or area of a project with a revision changes:

1. **Validate.** The region must be a Rates region and the area one of that region's areas. The form asks for an area whenever the region changes. The server insists on one only where the band cannot be known without it: a new region whose areas span two bands, such as North Coast.
2. **Record and invalidate.**
   - The old values are recorded (section 8).
   - The project is updated.
   - The current revision is **invalidated** through the existing `invalidateCurrentRevision`: Draft, every sign-off reset, the project rollups back to PENDING.
   - This happens even when the price does not change, because the classification changed.
3. **Reprice (`repriceAfterSiteChange`).**
   - Each option's figures are snapshotted.
   - The revision (the mirror option) is recalculated through the existing `recomputeCurrentRevision`, and every other option through `recomputeOption`.
   - Each option is recalculated with the new installation row, distance-band transport, travel fare and regional yield.
   - Cost, selling price, GP and feasibility are refreshed by the existing engines.
4. **No duplicate or lost lines.** The BOQ is rebuilt by the normal recalculation, so lines are replaced, not appended (tested). Manual BOQ lines, overrides and the pricing levers set on the revision are kept exactly as a normal recalculation keeps them.
5. **Approval restarts.** The revision comes back as Calculated with Stage 1 Pending, so it must go through the approval workflow again; the earlier sign-offs no longer count.
6. **Result recorded.** The before/after figures are saved on the same history entry.
7. **Failure.** If repricing fails (e.g. the new region needs band rates not yet entered), the revision stays in **Draft** with the reason. The history records "Repricing failed …", and the user gets a message saying what to do.
8. **Won deals** are not repriced (their revision is locked). The history records "skipped" with the reason.

Earlier revisions and issued proposals (with their stored PDFs) are not touched. The before figures are kept on the history entry.

---

## 10. Tests executed and results

All tests ran on the local MongoDB replica set only.

### New tests

| Suite | Result |
|---|---|
| `backend/server/test/commercial/regionManagement.test.js` | **21 / 21 pass** |
| `frontend/src/pages/commercial/pricing-config/region-management.test.tsx` | **7 / 7 pass** |
| `frontend/src/pages/commercial/projects/_components/project-region-area.test.tsx` | **4 / 4 pass** |

These tests cover every item in the requested test list:

- **Region selection:**
  - 16 regions, no duplicates;
  - every area in the right region;
  - Dahab under South Sinai;
  - Giza at Cairo rates;
  - the region/area selectors in the form.
- **Distance:**
  - 150 → Near, 150.1 → Medium, 400 → Medium, 400.1 → Far;
  - regions in the same band get the same rate;
  - a new area at 200 km is priced at the Medium rates with no new configuration.
- **Yield:**
  - independent per region;
  - Cairo 1,734 preserved;
  - editing one region leaves the others unchanged (service, HTTP and UI);
  - the BOQ/feasibility uses the selected region's yield.
- **Audit:**
  - previous/new region and area, user and time, reason, persisted and read back from the database;
  - a failed update records nothing.
- **BOQ and approvals:**
  - a region change reprices every option at the right band and yield;
  - approvals reset and the workflow restarts at Stage 1;
  - no duplicate BOQ lines;
  - a repricing failure leaves Draft with the reason;
  - an area-only change reprices.
- **Pricing Config over HTTP** with the exact payloads the new cards send:
  - only the MD can save;
  - areas are validated (duplicate region refused, distance required);
  - a band must be all five values or blank;
  - original regions keep their row.
- **Regression:**
  - an existing Cairo project with no area recalculates to exactly the same transport, installation and net price;
  - a name change keeps approvals;
  - role shaping of the history figures.
- **Migration:** idempotent; an MD's own city choice is kept.

### Existing suites (compared by test name with the baseline taken before this work)

| Suite | Before | After | New failures |
|---|---|---|---|
| Backend commercial | 530 pass / 38 fail | **552 / 37** | **None**; one earlier failure now passes |
| Backend CRM | 300 / 5 | **300 / 5** | None |
| Backend import | 88 / 6 | **88 / 6** | None |
| Frontend type check (`tsc -b`) | clean | **clean** | — |
| Frontend unit tests | 82 pass | **82 / 82** | — |
| Frontend component tests | — | **81 pass, 1 fail** | The 1 failure is in the blog rich-text editor, which the separate blog task is changing; it does not involve region code. |
| Frontend production build | OK | **OK** | — |

- **The 37 commercial failures are pre-existing.** They include B1 in `commercialWorkflow.test.js`, which I updated to the new region-change behaviour; it still fails at an earlier, pre-existing step.
- **Not tested:** the screens were not clicked through in a running browser. The end-to-end path (form payload → API → repricing → history → API response) is covered by the backend HTTP tests and the component tests, which use the same payloads.

---

## 11. Unresolved issues and business decisions needed

| # | Item | Needed from |
|---|---|---|
| 1 | **Near / Medium / Far transport rates are blank.** Until they are entered, projects in the 7 distance-priced new regions cannot be calculated; the user gets a clear message. Optional per-band travel fares too. | MD (Pricing Config → Rates Matrix) |
| 2 | **Entering band rates changes prices for the original regions** on their next recalculation (they move from their own row to the band row). Confirm this is intended, or tell me to keep the original regions on their own rows permanently. | MD |
| 3 | **The road distances are estimates** and decide the band. Please verify them, especially near the limits: Mansoura 125 / Damanhour 160 around 150 km; Assiut 375 / Sohag 470 around 400 km. | MD / Operations |
| 4 | **Yields for the new regions are not set.** They use the Egypt default (1,734); Giza follows Cairo. Enter regional values when available. | MD / Engineering |
| 5 | **The city table in production** still maps Dahab, Hurghada, Alexandria and others to their old regions until the migration is applied. This affects CRM → Deal Engine handoff defaults only, not existing projects. | Your approval to run `--apply` |
| 6 | **Existing projects in the original regions have no area.** They keep their own transport row (or the region's single band once rates exist). Projects in a two-band region need an area set before band pricing applies. | Sales / Engineering, as projects are edited |
| 7 | The **public website estimator** keeps the previous governorate → region mapping, so website figures do not change. Moving it to the new regions is a separate decision. | MD |
| 8 | **New regions can only be added in code** (the region list is the Rates Matrix key). New **areas** can be added in Pricing Config without code. | Information |
| 9 | The **Deal Engine sandbox** (quick calculation) has no area field; it uses the region's single band or its own row. | Information |

---

## 12. Preservation of existing data and workflows

- **No existing region value was renamed or removed.** The 8 original region keys are unchanged, so every stored project, revision, approval, ERP handover and CRM link still resolves.
- **No project is repriced or changed by the deployment.** A project is repriced only when its region or area is explicitly changed, or when it is recalculated as today. A Cairo project without an area recalculates to exactly the same figures (tested).
- **Prices are unchanged:**
  - original regions' transport and installation rows are untouched;
  - Cairo's yield (1,734) is preserved;
  - the new regions start from the installation rows their locations use today.
- **Existing approval, pricing-confidentiality and role rules are reused unchanged:** `invalidateCurrentRevision`, the stage workflow, `requireManageAccess`, and the role shaping.
- **Configuration is versioned:** every Pricing Config and Rates Matrix change creates a new version with its audit row, as before.
- **Nothing outside the region work was changed.** No production data was read or written.
