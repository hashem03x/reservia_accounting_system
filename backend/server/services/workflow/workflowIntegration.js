const { activeDefinition } = require('./workflowDefinitionService');

/**
 * Puts a draft Purchase Order another module just created (Deal Engine "Create PR") into the active
 * workflow. With none active it does nothing. A failure here never undoes the Purchase Order: the draft
 * cannot be opened outside the workflow anyway (workflowGuard), and can be sent to it from its page.
 */
async function submitToWorkflow(requisitionId, user) {
  try {
    if (!(await activeDefinition('purchaseOrder'))) return null;
    return await require('./workflowEngine').adopt('purchaseOrder', requisitionId, user, { system: true }); // eslint-disable-line global-require
  } catch (err) {
    console.error(`Purchase Order ${requisitionId} could not be added to its workflow:`, err.message); // eslint-disable-line no-console
    return null;
  }
}

module.exports = { submitToWorkflow };
