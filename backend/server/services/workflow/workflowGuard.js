const mongoose = require('mongoose');
const asyncHandler = require('express-async-handler');
const WorkflowInstance = require('../../models/workflow/workflowInstanceModel');
const ApiError = require('../../utils/apiError');
const { MODULES } = require('./workflowModules');
const { OPEN_STATUSES } = require('./workflowConstants');
const { activeDefinition } = require('./workflowDefinitionService');

// Route guards that keep the normal endpoints from going around an active workflow. With no active
// workflow (the default) they let everything through, so the modules work exactly as before. They sit
// on the ROUTES, not in the services: the workflow's own Post runs those same services.

const refuse = (message, moduleKey, instance) => {
  throw new ApiError(message, 409, { workflow: { module: moduleKey, instance: instance ? String(instance._id) : null } });
};

/** POST (and CSV import commit) that creates the document directly. */
const blockDirectCreate = moduleKey =>
  asyncHandler(async (req, res, next) => {
    if (await activeDefinition(moduleKey)) refuse(`${MODULES[moduleKey].label.en} follow an approval workflow. Enter the document through its workflow instead.`, moduleKey);
    next();
  });

const isId = v => mongoose.Types.ObjectId.isValid(String(v));
const instanceOf = (moduleKey, documentId) => (isId(documentId) ? WorkflowInstance.findOne({ module: moduleKey, documentId }).select('number status') : null);

/**
 * PATCH / open / cancel of a Purchase Order. One that is in a workflow changes only through it. One
 * that is not, but was drafted while a workflow is active, has to enter it first; older drafts keep the
 * normal process.
 */
const guardPurchaseOrder = action =>
  asyncHandler(async (req, res, next) => {
    const instance = await instanceOf('purchaseOrder', req.params.id);
    if (instance && OPEN_STATUSES.includes(instance.status)) refuse(`This Purchase Order is in workflow ${instance.number}. Use the workflow to change it.`, 'purchaseOrder', instance);
    if (!instance && action !== 'cancel' && isId(req.params.id)) {
      const definition = await activeDefinition('purchaseOrder');
      if (definition) {
        const doc = await mongoose.model('Requisition').findById(req.params.id).select('status createdAt').lean();
        if (doc?.status === 'draft' && doc.createdAt >= definition.activatedAt) refuse('Purchase Orders follow an approval workflow. Send this draft to the workflow first.', 'purchaseOrder');
      }
    }
    next();
  });

/** PATCH of an expense: one that was posted through a workflow is locked. */
const guardExpenseEdit = asyncHandler(async (req, res, next) => {
  const instance = await instanceOf('expense', req.params.id);
  if (instance) refuse(`This expense was posted through workflow ${instance.number} and is locked.`, 'expense', instance);
  next();
});

/**
 * Draft journal entries while the workflow is active. Editing one would be a way to post an entry
 * nobody approved, so it is refused; posting stays possible for drafts the system prepared (a project's
 * cost-estimate adjustment) and for drafts entered before the workflow was switched on.
 */
const guardJournalEntry = action =>
  asyncHandler(async (req, res, next) => {
    const definition = await activeDefinition('journalEntry');
    if (!definition) return next();
    if (action === 'edit') refuse('Journal entries follow an approval workflow, so a draft can no longer be edited here. Enter the corrected entry through the workflow.', 'journalEntry');
    if (isId(req.params.id)) {
      const entry = await mongoose.model('JournalEntry').findById(req.params.id).select('status sourceType createdAt').lean();
      if (entry?.status === 'draft' && (!entry.sourceType || entry.sourceType === 'manual') && entry.createdAt >= definition.activatedAt) refuse('Journal entries follow an approval workflow. Enter this entry through the workflow.', 'journalEntry');
    }
    return next();
  });

module.exports = { blockDirectCreate, guardPurchaseOrder, guardExpenseEdit, guardJournalEntry };
