# DE-CR-CAT-01 Rev 03 - architecture, contracts and ownership

Status: plan, 25 December 2026. Written by the lead architect before implementation starts.
Source of truth: `Reservia_Deal_Engine_Lighting_Water_Heating_Basic_Mode_DE-CR-CAT-01_Rev03.pdf` (24 Dec 2026).
Where the implementation prompt and the PDF differ, the PDF's formulas and tests win.

## 1. What exists today (verified in code)

| Area | Today | File |
|---|---|---|
| Categories | Hard-coded list of 7, incl. `Street Lighting` and `Solar Water Heating` | `utils/commercial/constants.js` |
| Codes | Hard-coded prefixes; lighting is `STL`, water heating already `SWH` | `services/commercial/projectCodeService.js` |
| BOQ build | `buildBoq` dispatches per category and **throws** for the two new ones | `services/commercial/boqService.js` |
| Manual lines | Stored on the revision, rebuilt into the BOQ on every calculation; need an existing revision | `services/commercial/boqManualLines.js` |
| Pricing | Cost x markup levers; GP is a result, there is no target GP | `services/commercial/commercialPricingService.js` |
| Approvals | Workflow 3, GP floor **15%** hard-coded | `services/commercial/approvalService.js` |
| Unpriced lines | Only `null` prices block; a cost of 0 passes | `proposalService.js#unpricedProposalLines` |
| Expired prices | Checked on every line, quantity 0 included | `supplierPricing.js#releaseBlockers` |
| Customer scope | `1 lot` / `1 set` printed whatever the quantity | `proposalPdf.js#scopeRows` |
| Options A/B/C | Every revision field below is mirrored per option | `services/commercial/revisionOptions.js` |
| Tabs | BOQ, Pricing, Approvals, Proposal disabled without a revision | frontend `projects/[id]/index.tsx` |
| CRM | `systemType` on_grid / off_grid / hybrid; size is kWp only | `utils/crm/constants.js`, `leadSize.js` |

## 2. Conflicts found and the choice made

Each is the choice that changes least for live PV projects. They are listed again in the final report for confirmation.

| # | Conflict | Choice |
|---|---|---|
| K-1 | Spec 5.3: below **35%** GP needs the MD. System: floor is **15%**. Spec 9: "do not change approval limits". | 35% floor and 38% target apply to Solar Lighting, Solar Water Heating and any project in **basic mode**. Engineered PV projects keep 15%. Both are category settings. **Confirmed by the owner, 25 Dec 2026.** |
| K-2 | Spec: net = cost / (1 - GP). System: price comes from levers. | No second pricing method. For the projects in K-1 the **profit lever is solved** so the existing `gp` method lands exactly on the target GP. |
| K-3 | Spec wants `SLT`; the code has `STL`. | New projects take `SLT`. Any `STL` number already issued stays. **Confirmed by the owner, 25 Dec 2026.** |
| K-4 | Renaming the category would orphan stored `Street Lighting` projects and the ERP Sector of that name. | The old name is an **alias**: read as Solar Lighting, matched in filters and for the ERP Sector. No production data is rewritten. A dry-run migration script is supplied, not run. |
| K-5 | Category cannot change once a revision exists (today) / once the first BOQ line exists (C-03). | Follow C-03: blocked once the current revision has a BOQ line. |
| K-6 | Prompt: fixed lines removed "do not silently reappear"; spec F-02: "Recalculate brings them back only when asked". | `removedLines` is kept on the revision and survives recalculation; restoring is an explicit action. |

## 3. Shared contracts (frozen - workers code against these)

### 3.1 Category registry - `utils/commercial/categoryRegistry.js`
Built-in definitions in code, overridden by documents in `CommercialCategory` (settings table, C-02).
Each definition: `name, nameAr, aliases[], codePrefix, sizeLabel{en,ar}, sizeUnit, sizeKind ('kwp'|'lights'|'litres_per_day'), inputForm, boqTemplate, proposalTemplate, isPv, sections[{key,en,ar}], targetGpPct, gpFloorPct, minYearlyOmFeeEgp, active, order`.
API: `list()`, `get(name)`, `canonical(name)`, `isPv(name)`, `namesFor(name)` (name + aliases, for queries), `sectionsFor(name)`, `refresh()`.

### 3.2 BOQ line fields (added, all optional, on boqLines and manualLines)
`section, customerDescription, internalNote, brandModel, zeroCostReason, showToCustomer (default true), byClient, scopeKey ('main'|'lighting'|'water_heating'), templateCode ('LB-13'), locked, vatBasis ('excl'|'incl'|'not_stated'), typedUnitCost, supplierNameTyped, ownWork, quoteDate, quoteValidUntil, quoteFile, sortOrder`.

### 3.3 Line rules - `utils/commercial/boqLineRules.js` (the ONLY implementation of F-03 to F-07)
`lineStatus(line)` -> `not_supplied` (qty 0) | `by_client` | `price_needed` | `zero_needs_reason` | `zero_with_reason` | `outdated` | `priced`.
`unpricedLines(lines)`, `customerLines(lines)` (qty > 0, shown to customer), `customerText(line)` (never falls back to an internal note). A blank quantity on an engine placeholder is `price_needed`, never 0.

### 3.4 Engines (pure, no database, no pricing)
`lightingEngine.calculate(input, { settings, light, region })` and `waterHeatingEngine.calculate(input, { settings, unit, region })` return
`{ result, warnings:[{code,message,reasonKey}], errors:[], lines:[], om:{ lines:[], tasks:[] } }`.
A line: `{ templateCode, section, component, customerDescription, unit, qty, rateKey|materialItemKey|priceSource:'manual', byClient, locked, zeroCostReason }`.
Pricing happens afterwards in the core, from `serviceRates` or the Price Book. An engine never invents a price.

### 3.5 Service rates - spec 6.1
`CommercialServiceRates`, versioned like the Rates matrix. Every rate starts **blank**; a blank rate makes the line `price_needed`. `serviceRates.resolve(rateKey, { region, distanceKm, at })` -> `{ unitPrice|null, validUntil, note }`.

### 3.6 Revision and option fields (added)
`engineeringMode ('engineered'|'basic')`, `removedLines[]`, `extraScopes[{ key, category, engineeringInput, engineeringResult }]`, `scopeTotals[]`, `engineeringWarnings[]`, `omBuild`. All are added to `OPTION_FIELDS` so options A/B/C carry them.
Project: `engineeringStatus (Not started|In progress|Complete|Not needed)` with reason and actor, `startedBasic`, `estimatedSize { value, unit }`, `oneLineScope`, `nextStep`, `nextStepDate`.

### 3.7 Combined projects
PV lines are `scopeKey: 'main'`. Capacity, EGP per kWp, yield, payback and feasibility are computed from the main scope's lines only, by pricing that subset separately. LB-38 shared lines carry `zeroCostReason: 'Shared with PV'`.

## 4. Ownership (one writer per file)

| Stream | Owns | Must not touch |
|---|---|---|
| Lead | registry, line rules, service-rates model, schemas, this document | - |
| A Core | `boqService`, `boqManualLines`, `revisionService`, `approvalService`, `supplierPricing`, `projectCodeService`, `projectController`, `revisionController` + routes; frontend project page, new-project form, BOQ tab and line form, pricing tab | engines, proposal, CRM |
| B Lighting | `lightingEngine.js` + tests, frontend `lighting-form.tsx` | everything else |
| C Water heating | `waterHeatingEngine.js` + tests, frontend `water-heating-form.tsx` | everything else |
| D CRM / Price Book / ERP | CRM lead files, `dealEngineLeadService`, `commercialHandoffService`, `wonToErpService`, material files, dashboards; their frontend pages | core, proposal |
| E Proposal | `proposalService`, `proposalPdf`, `omSection`, `boqExportService`; frontend proposal tab | core, CRM |
| F QA | tests and fixtures only | implementation files |

## 5. Order

1. Baseline tests on untouched code.
2. Lead: contracts in section 3.
3. A repairs F-03 to F-07 (they affect live PV offers); B and C build engines in parallel; D and E start.
4. A wires engines, basic mode and combined scopes.
5. F runs T-01 to T-26 and the regression suites against the baseline.
6. Lead review, fixes, final report.

## 6. Safety

Local feature branch only. No commit, push, deploy or migration without the owner's approval. Tests use a disposable
local replica set, never `.env` (which points at production). Existing prices, rates, margins, tariffs and approval
limits for engineered PV projects do not change.
