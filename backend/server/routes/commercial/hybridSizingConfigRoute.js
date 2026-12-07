const express = require('express');
const authController = require('../../controller/user/authController');
const { requireCommercialAccess } = require('../../middleware/commercialAccess');
const controller = require('../../controller/commercial/hybridSizingConfigController');

// Mounted at /api/v1/commercial/hybrid-config (Hybrid Sizing and Feasibility Rules, 6 Dec 2026
// completion). Read: any Deal Engine member (unlike the pricing configuration, these rules are
// engineering parameters, not financially sensitive levers). Write: MD only - enforced in
// hybridSizingConfigService.js itself, never only here or only on the frontend.
const router = express.Router();

router.use(authController.protect, requireCommercialAccess);

router.get('/', controller.getGlobalConfig);
router.put('/', controller.updateGlobalConfig);
router.get('/history', controller.getGlobalHistory);

module.exports = router;
