# Reservia ERP – Multi-Stage Workflow & Approval System: Implementation Report

**Date:** 19 December 2026
**Scope:** Configurable, role-based workflow for Expenses, Sales Invoices, Purchase Orders, Purchase Invoices and manual Journal Entries (GL posting).
**Status:** Implemented in the backend and the frontend, and tested locally. Committed and pushed to `main` on 19 December 2026, which deploys to production (Vercel). No workflow has been activated and no production data was read or changed.

The workflow is **off for every module until an administrator activates it**. Deploying the code changes nothing in how documents are created today.

### Names used in this report

The ERP screens and the code name some documents differently. This report uses the names on the screens.

| On screen | In the task | Model in the code | Workflow module key |
|---|---|---|---|
| Expense | Expenses | `Expense` | `expense` |
| Sales Invoice | Sales Orders | `SalesOrder` | `salesOrder` |
| Purchase Order | Purchase Orders | `Requisition` | `purchaseOrder` |
| Purchase Invoice | Posting operations | `PurchaseOrder` | `purchaseInvoice` |
| Journal Entry | Posting operations | `JournalEntry` | `journalEntry` |

Each module has its own independent workflow.

---

## 1. Implemented features

| Area | What it does |
|---|---|
| Configurable stages | Stages, their order, people, permissions and rules are data. No stage name, role or sequence is fixed in the code. |
| Administration | **Administration → Workflow Management**: per module, create a version, add / rename / reorder (drag and drop, or keyboard) / remove stages, choose the kind of stage (work step, approval, posting), required fields, editing, parking, rejecting (and where to), returning, next stage, and "the creator may not approve". |
| Permission matrix | Per stage, for roles and for specific people: View, Edit, Park, Complete, Approve, Reject, Return, Post, Reassign. |
| Versions | Draft → active → inactive. An activated version is locked; a change is a new version. New documents use the new version, open documents keep theirs until an administrator moves them. |
| Park | Saves everything, valid or not, and puts the document on hold at its stage. Never advances, approves or posts. |
| Save as Complete | Validates, saves, records who and when, moves to the next stage, notifies the next people. Errors are shown beside the fields. Never posts. |
| Approve / Reject / Return | Approve takes an optional comment. Reject and Return need a reason. Return lets the user choose the stage. The stages in between are done again. |
| Post | Only at the posting stage, only for people who have the stage's Post permission **and** the ERP's existing permission. Runs the existing creation / posting code. The document is locked afterwards. |
| Reassign / Cancel | One person can be made responsible for the current stage. The creator (at the first stage) or an administrator can cancel with a reason. |
| Dashboard | **Overview → Workflow**: My Pending Actions, Assigned to My Role, Parked, Waiting for Approval, Returned, Completed by Me, Posted, and All Documents. Counts, search, filters, sorting. Cards instead of a table on phones. |
| Timeline | On the workflow page and on every document's own page: completed, current, upcoming, rejected and returned stages, with people and times. Selecting a stage opens its details and history. |
| History | Every step with user, role, time, stages and comment. Append-only: the database model refuses updates and deletions. |
| Notifications | A bell in the navigation: waiting for you, assigned, returned, rejected, approved, parked, ready to post, posted. One per person per event, and never to the person who acted. |
| Attachments | PDFs can be attached before the document is recorded; they move to the real document when it is posted. |
| Languages and themes | English and Arabic (right to left), light and dark. |

### How each module works

- **Expenses, Sales Invoices, Purchase Invoices, Journal Entries.** In this ERP, creating one of these records it in the accounts immediately; they have no unposted state. Until Post, their data therefore lives only on the workflow record, and nothing is written to the accounting, stock or balance collections. Post then runs the existing creation code with that data.
- **Purchase Orders.** They already have a real draft. The draft is created when the first stage is completed, is changed only through the workflow, and Post *opens* it. Opening a Purchase Order creates no journal entry, as before.
- **Purchase requests from the Deal Engine** enter the Purchase Order workflow automatically while it is active.

---

## 2. Backend files

All paths are under `backend/server/`.

**New**

| File | Purpose |
|---|---|
| `models/workflow/workflowDefinitionModel.js` | One version of a module's workflow |
| `models/workflow/workflowInstanceModel.js` | One document travelling through a version |
| `models/workflow/workflowHistoryModel.js` | Append-only history |
| `models/system/notificationModel.js` | Internal notifications |
| `services/workflow/workflowConstants.js` | The vocabulary of actions and statuses |
| `services/workflow/workflowModules.js` | The adapter per module: fields, validation, summary, how it is posted |
| `services/workflow/workflowAccess.js` | Who may do what |
| `services/workflow/workflowDefinitionService.js` | Versions, checks, activation, migration |
| `services/workflow/workflowEngine.js` | Every action, in a transaction |
| `services/workflow/workflowQueryService.js` | Dashboard, document, timeline, history |
| `services/workflow/workflowGuard.js` | Stops the normal endpoints from bypassing an active workflow |
| `services/workflow/workflowIntegration.js` | Deal Engine purchase requests |
| `services/system/notificationService.js` | Creates and reads notifications |
| `controller/workflow/workflowController.js`, `routes/workflow/workflowRoute.js`, `routes/notificationRoute.js` | API |
| `services/purchases/purchaseInvoiceCreation.service.js` | Purchase Invoice creation, **moved unchanged** out of its controller |
| `services/vendor/requisitionService.js` | Purchase Order create / update / open / cancel, **moved unchanged** out of its controller |
| `services/accounting/manualJournalEntryService.js` | Manual journal entry create / post, **moved unchanged** out of its controller |
| `test/workflow/` | Fixtures and two test files |

**Changed**

| File | Change |
|---|---|
| `controller/PO/purchaseOrderController.js`, `controller/vendor/requisitionController.js`, `controller/accounting/journalEntryController.js` | Call the three moved services. Same behaviour and responses. |
| `controller/commercial/revisionController.js` | A purchase request created from the Deal Engine enters an active workflow |
| `routes/expenseRoutes.js`, `routes/sales/salesOrderRoute.js`, `routes/po/poRoute.js`, `routes/vendor/requisitionRoute.js`, `routes/accounting/journalEntryRoute.js` | Guards |
| `routes/import/importPurchaseOrderRoute.js`, `importPurchaseInvoiceRoute.js`, `importSalesInvoiceRoute.js` | Guards on the import commit |
| `routes/index.js` | Mounts the two new routes |
| `models/system/attachmentModel.js`, `services/files/attachmentService.js` | Attachments can belong to a workflow record |
| `services/shared/orderNumberService.js` | Number series for workflow records |

---

## 3. Frontend files

All paths are under `frontend/src/`.

**New**

| File | Purpose |
|---|---|
| `components/global/workflow/` | The one reusable set for all modules: `use-workflow-form.ts` and `workflow-form-actions.tsx` (Save / Park / Save as Complete on an existing form), `workflow-actions.tsx` (buttons and dialogs), `workflow-timeline.tsx`, `workflow-history.tsx`, `workflow-panel.tsx` (on document pages), `workflow-status.tsx`, `workflow-notice.tsx`, `notification-bell.tsx`, helpers, and `workflow.test.tsx` |
| `pages/admin/workflow/` | Dashboard, document page, edit page |
| `pages/admin/workflow-management/` | Module list, version editor, stage editor with the permission matrix, move-documents dialog |
| `types/workflow.d.ts` | Types |

**Changed**

| Area | Change |
|---|---|
| Expense, Sales Invoice, Purchase Order, Purchase Invoice and Journal Entry **forms** | Reused for the workflow: they show the workflow buttons when a workflow is active and can open a saved workflow document. With no active workflow they are as before. |
| The five **detail pages** | Workflow timeline; direct edit actions hidden while the document is in, or was posted through, a workflow |
| The five **list pages** | A short notice while a workflow is active; CSV import hidden where it would bypass it |
| `App.tsx`, `utils/constants/paths.ts`, navigation, icons, `layout-admin.tsx` | Routes, menu entries, the notification bell |
| `components/global/attachments/`, `types/attachment.d.ts`, `hooks/useInvoiceVat.ts`, `utils/helpers/format-date.ts` | Small extensions needed by the above |
| `components/global/vendor-search`, `components/global/customer-search` | One existing defect fixed: selecting a vendor or customer switched a dark page to light |
| `package.json` | The new component test added to `test:component` |

**UI library.** The task mentions MUI and FontAwesome. This frontend is built on **Mantine 7** with its own icon set, so the existing components and design tokens were used and no new UI library was added.

---

## 4. Database models

Four new collections. No existing collection or field was changed, renamed or removed.

| Model | Key fields | Database guarantees |
|---|---|---|
| `WorkflowDefinition` | module, version, status, stages (code, name, Arabic name, access matrix, required fields, rules, next stage, reject-to), who activated it and when | Unique module + version; **at most one active version per module** |
| `WorkflowInstance` | number, module, definition + version, document type / id / number, draft data, status, current stage, progress per stage, assignee, parked / posted by and at, journal entries, `revision` | Unique number; **one workflow per real document**; unique creation request |
| `WorkflowHistory` | instance, action, from / to stage and their names at the time, user, role, comment, time, request id, metadata | **Unique request per document**; updates and deletions refused by the model |
| `Notification` | user, type, English and Arabic text, linked record, read time | Unique event key per person |

The `Attachment` model accepts one more owner type. Version changes are also written to the existing audit log.

---

## 5. API endpoints

Base path `/api/v1`. Every route requires a signed-in user with active ERP access.

**Administration (ERP administrators only)**

| Method and path | Purpose |
|---|---|
| GET `/workflow/modules` | Modules, versions, available fields, roles and actions |
| GET `/workflow/users` | People a stage can name |
| POST `/workflow/definitions` | New draft version, optionally a copy |
| GET, PATCH, DELETE `/workflow/definitions/:id` | Read with its check results; edit or delete a draft |
| POST `/workflow/definitions/:id/activate` and `/deactivate` | Switch on or off |
| POST `/workflow/definitions/:id/migrate` | Move open documents to this version (preview or apply) |

**Documents**

| Method and path | Purpose |
|---|---|
| GET `/workflow/entry` | Which modules have a workflow, and what the user may do at the first stage |
| GET `/workflow/summary`, GET `/workflow/instances` | Dashboard counts and list (section, filters, search, sort, page) |
| POST `/workflow/instances` | Enter a document: save, park or complete |
| GET `/workflow/instances/:id`, GET `/workflow/instances/:id/history?stage=` | Document with timeline and allowed actions; history |
| POST `/workflow/instances/:id/actions/:action` | `save`, `park`, `resume`, `complete`, `approve`, `reject`, `return`, `reassign`, `cancel`, `post` |
| GET, POST `/workflow/instances/:id/attachments`; GET `/:attachmentId/download`; DELETE `/:attachmentId` | PDF attachments |
| GET `/workflow/by-document/:module/:documentId` | The workflow of an existing document |
| POST `/workflow/adopt` | Send an existing draft Purchase Order into the workflow |
| GET `/notifications`, POST `/notifications/read` | The user's own notifications |

**Existing endpoints.** Paths, inputs and responses are unchanged. While a module's workflow is active, the endpoints that would bypass it answer **409** with an explanation.

---

## 6. Permissions and security

Two checks always apply together, on the server, for every action:

1. **The ERP's existing permissions.** A workflow never gives anyone more than they already have.
2. **The stage's permission matrix.** Access to a module gives no workflow action by itself. This includes administrators, who approve or post only where a stage names them. Administration adds only seeing, reassigning and cancelling documents.

| Post in | Existing permission that is still required |
|---|---|
| Expenses | expenses: create |
| Sales Invoices | sales orders: create |
| Purchase Orders | purchase requisitions: approve, and the creator may not open their own |
| Purchase Invoices | purchase orders: create |
| Journal Entries | journal entries: update |

| Risk | Protection |
|---|---|
| Skipping a stage or changing it through the API | The stage comes from the stored document, never from the request |
| Two people, or a double click, at the same time | Each action names the revision the user saw; only one succeeds |
| A repeated request (slow network) | The request id is unique; the first result is returned |
| Duplicate journal entries | Document creation, journal entry and workflow update are one database transaction; one workflow per document is enforced by an index |
| A posting that fails halfway | Everything is rolled back; the reason is kept and Post can be tried again |
| Editing a completed or posted document | Refused by the server; posted expenses are also locked on the normal endpoint |
| Going around the workflow | Direct creation, opening, editing and import commits are refused while it is active |
| Extra fields or database operators in the data | Only each module's known fields are kept |
| Cost prices leaking to people without access | Product data sent to the workflow pages never includes cost |

---

## 7. Integration with the posting services

The accounting logic was **not rewritten or duplicated**. Post calls the same functions the normal screens call, inside the workflow's transaction.

| Module | Function that runs at Post |
|---|---|
| Expense | the existing expense creation service |
| Sales Invoice | the existing sales invoice creation service |
| Purchase Order | `requisitionService` (moved from the controller): draft → open |
| Purchase Invoice | `purchaseInvoiceCreation.service` (moved from the controller) |
| Journal Entry | `manualJournalEntryService` (moved from the controller) |

Before posting, the engine verifies that every stage on the path is complete, that the user is authorised, and that the document is not already posted. The existing validations then run as always: balanced entry, open accounts, stock, project rules, taxes. The document keeps the person who entered it as its creator; the workflow records who posted it.

The tests compare the result with a directly created document: the same journal entries, stock movement, balances and order allocation.

**Final approval never posts.** The configuration check refuses a stage that is both an approval and the posting stage.

---

## 8. Tests and results

Everything below was run on 19 December 2026 on a local database with invented data.

### Automated tests

| Suite | Result |
|---|---|
| New backend workflow tests | **30 of 30 passed** (18 lifecycle, 12 posting) |
| New frontend component tests | **12 of 12 passed** |
| All frontend component tests | 94 of 94 passed |
| Frontend unit tests | 82 of 82 passed |
| Type check, production build | Passed |
| Lint | No errors in any new or changed file; the number of warnings in the changed files is the same as before (22) |

### Backend regression

Every existing suite gives the same result as before this work. The failures listed were present before it, with the same test names.

| Suite | Passed / failed | Suite | Passed / failed |
|---|---|---|---|
| accounting | 406 / 22 | system | 36 / 3 |
| orders | 36 / 11 | commercial | 552 / 37 |
| vendor | 96 / 5 | go-live | 15 / 6 |
| import | 88 / 6 | hr | 122 / 7 |
| payments | 23 / 0 | user | 25 / 0 |
| project | 54 / 0 | | |

### Browser tests (Chrome, real backend, local database)

**141 of 141 checks passed** in four scripts, run one after the other from a clean workflow state, with separate signed-in users.

| Script | Checks | What was done on the screen |
|---|---|---|
| Administration | 6 | New version, add a stage, reorder by drag and drop, assign roles and people, save, activate |
| Expense lifecycle, five users | 24 | Park, resume, complete, return with a reason, attach a PDF, reject, approve, post; a second Post from an old tab is refused; locked expense page with its timeline and full history; notifications |
| The other four modules | 14 | Enter through the real form, save, reopen with the saved data, complete, approve, post, open the document's own page |
| Layouts and rules | 97 | Dashboard, document, edit, management and version pages at 390, 820, 1280 and 1440 px in English and Arabic (Arabic in the dark theme at 390, 820 and 1440 px); filters and search; refusals; sending an existing draft Purchase Order to the workflow; moving documents to a new version; turning the workflow off |

After these runs, the dashboard table spacing was adjusted by a few pixels. The dashboard was checked again at 1440 px in both languages: no row is cut off.

Phone and tablet widths were tested by resizing the desktop browser, not on real devices.

### Coverage of the requested test list

| Requested | Covered by |
|---|---|
| Configuration: create, edit, reorder, activate, roles, users, versions | Backend and browser |
| Lifecycle: create, park, resume, complete, approve, reject, return, resubmit, post | Backend and browser |
| Permissions: unauthorised view, edit, complete, approve, post, stage skipping, direct API | Backend; main refusals also in the browser |
| Accounting: same entries, balance, no posting before Post, no duplicates, rollback | Backend |
| Regression: existing modules with the workflow off | Existing suites; the normal expense form in the browser |

---

## 9. Known limitations

1. **Purchase Orders keep their existing release rule.** The person who posts one needs the "approve" permission on purchase requisitions and cannot be its creator. The document page says so when it applies.
2. **Stock, account status and balances are checked when posting**, not when a stage is completed, because they can change in between. A refused posting shows the reason and changes nothing.
3. **CSV import is refused** for Sales Invoices, Purchase Orders and Purchase Invoices while that module's workflow is active.
4. **Project cost-estimate entries.** Journal entry drafts that the system prepares itself are still posted directly and do not enter the workflow.
5. **The ERP's Viewer role cannot open ERP pages today**, so giving it a stage has no effect. This is existing behaviour.
6. **Attachments are PDF only** on workflow documents.
7. **Notifications are inside the ERP only** and refresh about once a minute. There is no email or phone notification.
8. **History is shown per stage.** People see the steps of the stages they may view; the page says when some are not listed. Give a role "View" on a stage to show it.
9. **On a phone**, the permission matrix scrolls sideways inside its card. Setting up a workflow is easier on a larger screen.
10. **Not tested:** other browsers, real phones or tablets, and the production environment.

---

## 10. Deployment and first use

Step 1 was done on 19 December 2026. The first-use steps have not been done.

**Deployment**

1. Commit and push to `main`. This deploys to production automatically.
2. No migration script is needed. The four collections and their indexes are created when the application first uses them.
3. No new environment variable or package is needed.

**First use**

1. An administrator opens **Administration → Workflow Management** and chooses *Set up workflow* for one module.
2. Add the stages and choose who does what at each. The page lists anything that would stop documents from moving.
3. Activate it. New documents of that module now go through the workflow. Existing documents are not touched.
4. Start with one module, for example Expenses, and run one real document through it before activating the others.

**Going back.** *Turn off* returns a module to its normal process immediately. Documents already in the workflow can still be finished there. Reverting the code leaves the four new collections unused and everything else as it was.

---

## 11. The new screens

Screenshots use invented data and are in [workflow-screenshots](workflow-screenshots/).

| Screen | Description |
|---|---|
| ![Management](workflow-screenshots/01-management.png) | **Workflow Management.** One section per module with its versions, status and open documents |
| ![Version editor](workflow-screenshots/02-version-editor.png) | **Version editor.** Stages on the side (drag to reorder), the selected stage's rules and its permission matrix |
| ![Dashboard](workflow-screenshots/03-dashboard.png) | **Workflow dashboard.** Seven counted sections, search and filters, one clear action per row |
| ![Form](workflow-screenshots/04-form.png) | **An existing form with a workflow.** Save, Park and Save as Complete replace the normal button |
| ![Post](workflow-screenshots/05-post.png) | **Posting.** The dialog states the amount and that it cannot be undone from the workflow |
| ![Expense](workflow-screenshots/06-expense-page.png) | **The expense's own page.** Timeline, history and journal entry link |
| ![Arabic](workflow-screenshots/07-arabic-dark.png) | **Arabic, dark theme.** A returned document with the reason |
| ![Phone](workflow-screenshots/08-phone.png) | **Phone.** The same document at 390 px |
