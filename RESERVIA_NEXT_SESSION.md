# Reservia – next session

**IMPORTANT: This is a continuation of an existing Reservia implementation session. Read this file and RESERVIA_IMPLEMENTATION_HANDOFF.md first. Inspect the current Git status and recent commits. Do not restart the project, repeat completed work, or overwrite existing implementation. Continue from the first incomplete task.**

## Current repository state
- Repo: `d:\hashem\work\Reservia\Reservia Portal` (git root), branch `main`.
- Pushed to main (30 Nov 2026): Phases 1-2 (`b17fa7f`), Withholding Tax + Cash (`706c237`), Phase 3 Hybrid (`c670eec`), HR Martyrs Fund 0.05% (`5e50c34`), Phase 4 per-line pricing (see `git log`). The user asked: **push each completed phase to `main`**, do not only commit locally. Still: no production deploy actions, no destructive cleanup.
- Pre-existing staged files that must NEVER be committed: `analytics.png`, `frontend/src/pages/outer/components/o-auth.tsx`, the Arabic-named CSV at the repo root. Always commit with explicit paths.

## Current phase
Phases 0-4, 7-8, the Cash module and the HR Martyrs Fund change are done and pushed. Next: Phase 5 - Price Book (A4).

## Completed in the last session
- Phase 4 (A3 + D10): per-line category addition / discount with unit selling price and line selling total, Pricing tab removed, price summary under the BOQ (selling roles), line re-pricing endpoint (in place, resets sign-offs), policy levers locked to Pricing Configuration, below-cost → MD sign-off, per-person limits (blank). Decisions D-13, D-14. Tests linePricing 8/8, boq-line-pricing 3/3; superseded expectations in dealEnginePermissions updated.
- HR: Martyrs Fund 0.05% of gross wages (new key `martyrsFundPct`), own journal row, reduces Net salaries payable; test hrPostToErpMartyrs (local Mongo only).
- Phase 3 Hybrid (A2): CRM lead `systemType` (form, edit, filter, list column, export, dashboard), lead system type -> Deal Engine category (`sectorForLead`), category `Hybrid` with code `HYB-NNNNNN`, manual Hybrid BOQ (`boqService.runHybrid` - Price Book picks + typed quantities + balance-of-system lines, no sizing, no feasibility, missing price refused), proposal wording, ERP `Project.systemType` from the Won deal. Tests: `server/test/commercial/hybridLifecycle.test.js` 7/7, frontend `hybrid-form.test.tsx` 3/3. Decision D-12.
- Go-live note for an admin: create the ERP Sector "Hybrid" before the first Hybrid Won (handoff section 18).

## What remains
Phases 5, 6, 9, 10 (handoff section 2).

## Files to inspect first
1. `RESERVIA_IMPLEMENTATION_HANDOFF.md` (sections 1, 2, 11, 20)
2. `backend/server/models/commercial/materialItemModel.js`, `services/commercial/priceBookLookup.js`, `supplierPricing.js` (compareOffers / effectivePrice)
3. `backend/server/services/commercial/priceListUploadService.js` (preview / confirm / rollback, RATED matching)
4. `backend/server/controller/commercial/materialController.js`, frontend `pages/commercial/materials/`

## Commands
```sh
# local Mongo (never production) – run in the scratchpad, background
C:/Users/moham/.cache/mongodb-binaries/mongod-x64-win32-7.0.14.exe --port 27017 --dbpath ./mongo-db --replSet testset --bind_ip 127.0.0.1 --quiet
# one backend test file, its own DB
cd backend && TEST_DB_URI='mongodb://127.0.0.1:27017/<db>?replicaSet=testset' node --test --test-concurrency=1 server/test/commercial/<file>.test.js
# frontend (move src/pages/outer/components/o-auth.tsx aside for tsc/build, then restore it)
cd frontend && npx tsc -b && npm run build && npm run test:unit && npm run test:component
```

## Exact next task
Phase 5 (A4, Price Book): decide D-4 (item key vs _id in dropdowns) and D-5 (lowest valid price across items matching category + rating); MD merge tool for duplicate items; upload matching on brand + model + rating with likely duplicates shown in the preview; Refresh prices button (AUTO vs OVERRIDE lines, flag a cheaper quote); technical data fields in the Edit dialog and the template/bulk upload; "Approved for pricing" (MD, per item / per upload, category whitelist). Read spec Part A4 first (non-layout pdftotext).

## Known issues – do not repeat
- Never run `server.js` or `server/scripts/*` locally: backend `.env` is PRODUCTION and loads with override.
- Never run `server/test/portal/systemAccess.test.js`.
- One shared `TEST_DB_URI` across parallel test files makes them wipe each other – one DB per file.
- Bash heredocs containing backticks break; write patch scripts with the Write tool.
- `node --test` treats `[id]` in paths as a glob class.
- PDF text: use non-layout `pdftotext` (layout mode scrambles the tables).
- The supplier cleanup (SUP-0001..0007) is dry-run only until the MD approves.
- A test that needs the lead linked to its Deal Engine project must go through `commercialHandoffService.onStageChanged` (it sets `lead.commercial`), not `ensureProjectForLead` alone.
