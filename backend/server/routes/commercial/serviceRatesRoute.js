const express = require('express');
const authController = require('../../controller/user/authController');
const controller = require('../../controller/commercial/serviceRatesController');
const { requireReadAccess, requireManageAccess } = require('../../controller/commercial/pricingConfigController');

// Mounted at /api/v1/commercial/service-rates (DE-CR-CAT-01 6.1). MD only, like Pricing Config.
const router = express.Router();

router.use(authController.protect);

router.route('/').get(requireReadAccess, controller.get).post(requireManageAccess, controller.save);

module.exports = router;
