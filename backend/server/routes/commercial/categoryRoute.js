const express = require('express');
const authController = require('../../controller/user/authController');
const controller = require('../../controller/commercial/categoryController');
const { requireReadAccess, requireManageAccess } = require('../../controller/commercial/pricingConfigController');

// Mounted at /api/v1/commercial/categories (DE-CR-CAT-01 C-02). MD only, like Pricing Config.
// No delete: a category is deactivated.
const router = express.Router();

router.use(authController.protect);

router.route('/').get(requireReadAccess, controller.list).post(requireManageAccess, controller.create);
router.put('/:name', requireManageAccess, controller.update);

module.exports = router;
