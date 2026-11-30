const express = require('express');

const router = express.Router();

const authController = require('../../controller/user/authController');
const { Resources, Actions } = require('../../utils/appConstant');
const { checkUserPermissions } = require('../../middleware/hasPermission');

const { createPurchasePaymentValidator, createSalesPaymentValidator } = require('../../utils/validators/paymentValidator');
const { createPurchasePayment, createSalesPayment, getAllPayments, getPayment, exportPayments } = require('../../controller/PO/PaymentController');

router.use(authController.protect);

router.route('/purchase').post(checkUserPermissions({ resource: Resources.purchaseOrders, action: Actions.update }), createPurchasePaymentValidator, createPurchasePayment);

router.route('/sales').post(checkUserPermissions({ resource: Resources.salesOrders, action: Actions.update }), createSalesPaymentValidator, createSalesPayment);

router.route('/').get(getAllPayments);
router.route('/export').get(exportPayments);
// The Cash module list (30 Nov 2026): every posted cash / bank movement from the ledger - payments, any
// expense (vendor or not), transfers and manual Journal Entries - with the account it moved through.
router.get('/cash-transactions', checkUserPermissions({ resource: Resources.cash, action: Actions.read }), require('express-async-handler')(async (req, res) => {
  const { listCashTransactions } = require('../../services/cash/cashTransactionService');
  res.status(200).json({ status: 'success', data: await listCashTransactions(req.query) });
}));

router.route('/:id').get(getPayment);

module.exports = router;
