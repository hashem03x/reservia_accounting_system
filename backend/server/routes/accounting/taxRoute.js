const express = require('express');
const asyncHandler = require('express-async-handler');
const authController = require('../../controller/user/authController');
const taxService = require('../../services/accounting/taxService');
const apiResponse = require('../../utils/apiResponse');
const ApiError = require('../../utils/apiError');
const { hasActiveErpMembership } = require('../../utils/systemAccess');

// /api/v1/taxes - the ERP tax configuration (VAT and Withholding Tax rates). Any ERP user reads it (the
// Purchase Order, vendor and fixed asset forms pick from it); accounting administrators / the MD
// manage it (taxService.canManageTaxes, enforced in the service too).
const router = express.Router();
router.use(authController.protect);
router.use((req, res, next) => {
  if (taxService.canManageTaxes(req.user) || hasActiveErpMembership(req.user)) return next();
  return next(new ApiError('You do not have access to the ERP tax settings.', 403));
});

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { type, appliesTo } = req.query;
    const rows = await taxService.listTaxes({ type: type || undefined, appliesTo: appliesTo || undefined, activeOnly: req.query.active === 'true' });
    res.status(200).json(apiResponse('Taxes', true, { taxes: rows, canManage: taxService.canManageTaxes(req.user) }));
  })
);
router.post(
  '/',
  asyncHandler(async (req, res) => {
    res.status(201).json(apiResponse('Tax created', true, await taxService.createTax(req.body || {}, req.user)));
  })
);
router.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    res.status(200).json(apiResponse('Tax updated', true, await taxService.updateTax(req.params.id, req.body || {}, req.user)));
  })
);

module.exports = router;
