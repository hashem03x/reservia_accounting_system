const express = require('express');
const authController = require('../../controller/user/authController');
const { requireCommercialAccess } = require('../../middleware/commercialAccess');
const requireActiveProject = require('../../middleware/commercialProjectActive');
const commercialOptionScope = require('../../middleware/commercialOptionScope');
const gpAdjustmentController = require('../../controller/commercial/gpAdjustmentController');

// Mounted at /api/v1/commercial/gp-adjustments. Who may do what is enforced in gpAdjustmentService.js;
// the /requests routes check the archived project there, as :requestId names no revision.
const router = express.Router();

router.use(authController.protect, requireCommercialAccess);
router.use(commercialOptionScope);

router.get('/revisions/:id', gpAdjustmentController.getAdjustment);
router.post('/revisions/:id/preview', requireActiveProject('revision'), gpAdjustmentController.preview);
router.post('/revisions/:id', requireActiveProject('revision'), gpAdjustmentController.submit);
router.patch('/requests/:requestId', gpAdjustmentController.decide);
router.patch('/requests/:requestId/withdraw', gpAdjustmentController.withdraw);

module.exports = router;
