const express = require('express');
const authController = require('../../controller/user/authController');
const { requireCommercialAccess } = require('../../middleware/commercialAccess');
const revisionController = require('../../controller/commercial/revisionController');

// Mounted at /api/v1/commercial/revisions.
const router = express.Router();

router.use(authController.protect, requireCommercialAccess);

router.get('/:id', revisionController.getRevision);
router.get('/:id/boq-export', revisionController.exportBoq);
router.patch('/:id', revisionController.recomputeRevision);
// Part A3: per-line category addition % and discount %.
router.patch('/:id/line-pricing', revisionController.setLinePricing);
// A4: Refresh prices (AUTO lines re-priced, quantities kept).
router.post('/:id/refresh-prices', revisionController.refreshPrices);
router.post('/project/:projectId', revisionController.createRevisionForProject);
router.patch('/:id/boq-lines/:component/vendor', revisionController.setBoqLineVendor);
router.patch('/:id/boq-lines/:component/supplier', revisionController.selectBoqLineSupplier);
// 1 Dec 2026: lines added on the BOQ tab, and the Price Book item of a placeholder line (DC Circuit Breaker).
router.post('/:id/manual-lines', revisionController.addManualLine);
router.patch('/:id/manual-lines/:lineId', revisionController.updateManualLine);
router.delete('/:id/manual-lines/:lineId', revisionController.removeManualLine);
router.put('/:id/boq-lines/:component/item', revisionController.setItemPick);
router.delete('/:id/boq-lines/:component/item', revisionController.setItemPick);
router.get('/:id/boq-lines/:component/procurement-status', revisionController.getBoqLineProcurementStatus);
router.post('/:id/boq-lines/:component/create-pr', revisionController.createPr);

module.exports = router;
