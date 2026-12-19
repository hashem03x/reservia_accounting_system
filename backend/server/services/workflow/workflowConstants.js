// The vocabulary of the workflow engine. Stage NAMES, their order and who acts on them are never
// listed here - they live in the workflow versions an administrator configures.

const { SYSTEMS } = require('../../utils/systemsRegistry');

const MODULE_KEYS = ['expense', 'salesOrder', 'purchaseOrder', 'purchaseInvoice', 'journalEntry'];

// The per-stage permission matrix.
const STAGE_ACTIONS = ['view', 'edit', 'park', 'complete', 'approve', 'reject', 'return', 'post', 'reassign'];

// The actions that move a document on - what "waiting for me" means.
const ADVANCE_ACTIONS = ['complete', 'approve', 'post'];

const HISTORY_ACTIONS = ['created', 'edited', 'parked', 'resumed', 'completed', 'approved', 'rejected', 'returned', 'reassigned', 'posted', 'post_failed', 'cancelled', 'migrated', 'attachment_added', 'attachment_removed'];

const OPEN_STATUSES = ['active', 'returned', 'rejected', 'parked'];

// ERP roles a stage can be given to. 'po_drafter' is the legacy stored name of 'bdm' (userModel.js).
const ASSIGNABLE_ROLES = SYSTEMS.ERP.roles;
const effectiveRole = role => (role === 'po_drafter' ? 'bdm' : role);
const storedRoles = role => (role === 'bdm' ? ['bdm', 'po_drafter'] : [role]);

module.exports = { MODULE_KEYS, STAGE_ACTIONS, ADVANCE_ACTIONS, HISTORY_ACTIONS, OPEN_STATUSES, ASSIGNABLE_ROLES, effectiveRole, storedRoles };
