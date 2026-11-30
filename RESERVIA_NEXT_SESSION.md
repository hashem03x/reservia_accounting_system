# Reservia – next session

**IMPORTANT: This is a continuation of an existing Reservia implementation session. Read this file and RESERVIA_IMPLEMENTATION_HANDOFF.md first. Inspect the current Git status and recent commits. Do not restart the project, repeat completed work, or overwrite existing implementation. Continue from the first incomplete task.**

## Current repository state
- Repo: `d:\hashem\work\Reservia\Reservia Portal` (git root), branch `main`.
- Phases 1-2 pushed to main as `b17fa7f` (30 Nov 2026). The user asked (30 Nov): **push each completed phase to `main`**, do not only commit locally. Still: no production deploy actions, no destructive cleanup.
- Pre-existing staged files that must NEVER be committed: `analytics.png`, `frontend/src/pages/outer/components/o-auth.tsx`, the Arabic-named CSV at the repo root. Always commit with explicit paths.

## Current phase
Phases 0-2 done and pushed (`b17fa7f`). Withholding Tax (Phases 7-8) and the Cash module changes are done (see handoff). Next: Phase 3 - Hybrid.

## Completed in the last session
- Phase 0: specs read, architecture mapped, decisions D-1..D-9 (handoff section 20).
- Phase 1: generic audit log (+ GET /api/v1/audit-log), approval workflow 3 (Part C), Deal Engine B3 cost/selling split (backend + frontend), Pricing Configuration MD-only, proposal print/issue rules.
- Phase 2: CRM mandatory Handled by, Request Proposal rename, technical task + stage ownership, Sales/Technical scoping, Performance/Integrations/Dashboard access, quotation D-9, audit.
- Superseded tests rewritten to the 30 Nov rules; all suites at HEAD baseline (handoff section 13/14).

## What remains
Phases 3-10 (handoff section 2). Phase 4 also owns the per-person sales approval limits.

## Files to inspect first
1. `RESERVIA_IMPLEMENTATION_HANDOFF.md` (sections 1, 2, 11, 20)
2. `backend/server/utils/commercial/dealEnginePermissions.js`
3. `backend/server/services/commercial/approvalService.js`
4. `backend/server/utils/crm/stageRules.js`, `backend/server/services/crm/leadService.js`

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
Phase 3 (Hybrid): add 'Hybrid' to `backend/server/utils/commercial/constants.js#CATEGORIES` and `services/commercial/projectCodeService.js` (prefix HYB, keep ONG/OFG), a CRM lead system type (On-Grid/Off-Grid/Hybrid...) carried into the Deal Engine project (`services/crm/commercialHandoffService.js`), an ERP project system type set by `services/crm/wonToErpService.js`, and a Hybrid engineering form with MANUAL hybrid inverter + lithium battery selection from the Price Book (no fake sizing; see the Off-Grid form for the Price Book Select pattern). Test the CRM -> Deal Engine -> Won -> ERP lifecycle.

## Known issues – do not repeat
- Never run `server.js` or `server/scripts/*` locally: backend `.env` is PRODUCTION and loads with override.
- Never run `server/test/portal/systemAccess.test.js`.
- One shared `TEST_DB_URI` across parallel test files makes them wipe each other – one DB per file.
- Bash heredocs containing backticks break; write patch scripts with the Write tool.
- `node --test` treats `[id]` in paths as a glob class.
- PDF text: use non-layout `pdftotext` (layout mode scrambles the tables).
- The supplier cleanup (SUP-0001..0007) is dry-run only until the MD approves.
