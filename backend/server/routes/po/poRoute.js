const { Router } = require('express');

const authController = require('../../controller/user/authController');
const { createPurchaseOrderValidate } = require('../../utils/validators/poValidator');
const { createPO, getAllPO, updatePO, getPO, deletePO, getPOByCode, getProjectAllocation, allocateToProject, getPurchaseOrderPayments } = require('../../controller/PO/purchaseOrderController');
const { checkUserPermissions } = require('../../middleware/hasPermission');
const { Resources, Actions } = require('../../utils/appConstant');

const { blockDirectCreate } = require('../../services/workflow/workflowGuard');

const router = Router();

router.use(authController.protect);

router.use('/returns', require('./poReturnRoute'));

router
  .route('/')
  .post(checkUserPermissions({ resource: Resources.purchaseOrders, action: Actions.create }), blockDirectCreate('purchaseInvoice'), createPurchaseOrderValidate, createPO)
  .get(checkUserPermissions({ resource: Resources.purchaseOrders, action: Actions.read }), getAllPO);

router
  .route('/:id/project-allocation')
  .get(checkUserPermissions({ resource: Resources.purchaseOrders, action: Actions.read }), getProjectAllocation)
  .post(checkUserPermissions({ resource: Resources.purchaseOrders, action: Actions.update }), allocateToProject);
router.get('/:id/payments', checkUserPermissions({ resource: Resources.purchaseOrders, action: Actions.read }), getPurchaseOrderPayments);
router.route('/:id').get(checkUserPermissions({ resource: Resources.purchaseOrders, action: Actions.read }), getPO);

// Get purchase order by code
router.route('/code/:code').get(checkUserPermissions({ resource: Resources.purchaseOrders, action: Actions.read }), getPOByCode);

module.exports = router;
