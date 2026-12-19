const express = require('express');
const router = express.Router();

const authController = require('../../controller/user/authController');
const { checkUserPermissions } = require('../../middleware/hasPermission');
const { Resources, Actions } = require('../../utils/appConstant');
const {
  createJournalEntry,
  getJournalEntries,
  createJournalEntryFilterObject,
  getJournalLineRules,
  getJournalEntry,
  getJournalEntriesForProject,
  getJournalEntriesForSalesOrder,
  getJournalEntriesForPurchaseOrder,
  getJournalEntriesForAdvancedPayment,
  updateJournalEntry,
  postJournalEntry,
  reverseJournalEntry,
  getGeneralLedger,
} = require('../../controller/accounting/journalEntryController');
const { createJournalEntryValidators, updateJournalEntryValidators, reverseJournalEntryValidators } = require('../../utils/validators/journalEntryValidators');

const { blockDirectCreate, guardJournalEntry } = require('../../services/workflow/workflowGuard');

router.use(authController.protect);

// Registered before '/:id' so "general-ledger" is never matched as an :id param (same convention
// as advancedPaymentRoute.js's '/available').
router.get('/general-ledger', checkUserPermissions({ resource: Resources.journalEntries, action: Actions.read }), getGeneralLedger);

router.get('/line-rules', checkUserPermissions({ resource: Resources.journalEntries, action: Actions.read }), getJournalLineRules);
router.get('/project/:projectId', checkUserPermissions({ resource: Resources.journalEntries, action: Actions.read }), getJournalEntriesForProject);
router.get('/sales-order/:salesOrderId', checkUserPermissions({ resource: Resources.journalEntries, action: Actions.read }), getJournalEntriesForSalesOrder);
router.get('/purchase-order/:purchaseOrderId', checkUserPermissions({ resource: Resources.journalEntries, action: Actions.read }), getJournalEntriesForPurchaseOrder);
router.get('/advanced-payment/:advancedPaymentId', checkUserPermissions({ resource: Resources.journalEntries, action: Actions.read }), getJournalEntriesForAdvancedPayment);

router
  .route('/')
  .get(checkUserPermissions({ resource: Resources.journalEntries, action: Actions.read }), createJournalEntryFilterObject, getJournalEntries)
  .post(checkUserPermissions({ resource: Resources.journalEntries, action: Actions.create }), blockDirectCreate('journalEntry'), createJournalEntryValidators, createJournalEntry);

router
  .route('/:id')
  .get(checkUserPermissions({ resource: Resources.journalEntries, action: Actions.read }), getJournalEntry)
  .patch(checkUserPermissions({ resource: Resources.journalEntries, action: Actions.update }), guardJournalEntry('edit'), updateJournalEntryValidators, updateJournalEntry);

router.post('/:id/post', checkUserPermissions({ resource: Resources.journalEntries, action: Actions.update }), guardJournalEntry('post'), postJournalEntry);
router.post('/:id/reverse', checkUserPermissions({ resource: Resources.journalEntries, action: Actions.update }), reverseJournalEntryValidators, reverseJournalEntry);

module.exports = router;
