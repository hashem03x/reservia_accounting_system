const express = require('express');
const authController = require('../../controller/user/authController');
const { requireCommercialAccess, requireCommercialRole } = require('../../middleware/commercialAccess');
const revisionController = require('../../controller/commercial/revisionController');
const { optionAOnly, requireEngineeringEditor } = require('../../controller/commercial/boqController');
const requireActiveProject = require('../../middleware/commercialProjectActive');
const commercialOptionScope = require('../../middleware/commercialOptionScope');

// Mounted at /api/v1/commercial/revisions.
const router = express.Router();

router.use(authController.protect, requireCommercialAccess);
// Developer Note Rev 01, P2: ?option=B scopes every revision read/write below to that option.
router.use(commercialOptionScope);

router.get('/:id', revisionController.getRevision);
router.get('/:id/boq-export', revisionController.exportBoq);
// MD only (2 Dec 2026): the BOQ Pricing tab's full breakdown - supplier prices, costs, markup, GP, margins.
router.get('/:id/pricing-breakdown', requireCommercialRole('md'), revisionController.getPricingBreakdown);
router.patch('/:id', requireActiveProject('revision'), revisionController.recomputeRevision);
// Part A3: per-line category addition % and discount %.
router.patch('/:id/line-pricing', requireActiveProject('revision'), revisionController.setLinePricing);
// Project Pricing Config tab: re-price the current revision's stored BOQ with the project's configuration (MD only).
router.post('/:id/apply-pricing-config', requireCommercialRole('md'), requireActiveProject('revision'), revisionController.applyPricingConfig);
// A4: Refresh prices (AUTO lines re-priced, quantities kept).
router.post('/:id/refresh-prices', requireActiveProject('revision'), revisionController.refreshPrices);
router.post('/project/:projectId', requireActiveProject('project'), revisionController.createRevisionForProject);
router.patch('/:id/boq-lines/:component/vendor', requireActiveProject('revision'), revisionController.setBoqLineVendor);
router.patch('/:id/boq-lines/:component/classification', requireActiveProject('revision'), revisionController.classifyBoqLine);
router.patch('/:id/boq-lines/:component/supplier', requireActiveProject('revision'), revisionController.selectBoqLineSupplier);
// 1 Dec 2026: lines added on the BOQ tab, and the Price Book item of a placeholder line (DC Circuit Breaker).
router.post('/:id/manual-lines', requireActiveProject('revision'), revisionController.addManualLine);
router.patch('/:id/manual-lines/reorder', requireActiveProject('revision'), revisionController.reorderManualLines);
router.post('/:id/manual-lines/:lineId/copy', requireActiveProject('revision'), revisionController.copyManualLine);
router.post('/:id/manual-lines/:lineId/save-to-price-book', requireActiveProject('revision'), revisionController.saveToPriceBook);
router.patch('/:id/manual-lines/:lineId', requireActiveProject('revision'), revisionController.updateManualLine);
router.delete('/:id/manual-lines/:lineId', requireActiveProject('revision'), revisionController.removeManualLine);
router.post('/:id/generated-lines/restore-all', requireActiveProject('revision'), revisionController.restoreAllLines);
router.patch('/:id/generated-lines/:component', requireActiveProject('revision'), revisionController.editGeneratedLine);
router.put('/:id/scopes/:key', optionAOnly, requireEngineeringEditor, requireActiveProject('revision'), revisionController.setScope);
router.delete('/:id/scopes/:key', optionAOnly, requireEngineeringEditor, requireActiveProject('revision'), revisionController.removeScope);
router.patch('/:id/warnings/:code', requireEngineeringEditor, requireActiveProject('revision'), revisionController.setWarningReason);
router.put('/:id/target-price', requireActiveProject('revision'), revisionController.setTargetPrice);
router.put('/:id/boq-lines/:component/item', requireActiveProject('revision'), revisionController.setItemPick);
router.delete('/:id/boq-lines/:component/item', requireActiveProject('revision'), revisionController.setItemPick);
router.get('/:id/boq-lines/:component/procurement-status', revisionController.getBoqLineProcurementStatus);
router.post('/:id/boq-lines/:component/create-pr', requireActiveProject('revision'), revisionController.createPr);

// Options (DE-CR-OPT-01, 14 Dec 2026) - up to 3 priced alternatives (A/B/C) inside one revision.
router.post('/:id/options', requireActiveProject('revision'), revisionController.addOption);
router.get('/:id/options/templates', revisionController.getOptionTemplates);
router.post('/:id/options/template', requireActiveProject('revision'), revisionController.addOptionFromTemplate);
router.patch('/:id/options/:key', requireActiveProject('revision'), revisionController.renameOption);
router.patch('/:id/options/:key/recommend', requireActiveProject('revision'), revisionController.setRecommendedOption);
router.patch('/:id/options/:key/recompute', requireActiveProject('revision'), revisionController.recomputeOption);
router.delete('/:id/options/:key', requireActiveProject('revision'), revisionController.removeOption);
// Developer Note Rev 01, P1: "Include in proposal" per option.
router.patch('/:id/options/:key/include', requireActiveProject('revision'), revisionController.setOptionIncludeInProposal);
// Developer Note Rev 01, M4: the BOQ's "O&M (annual service)" section of the edited option.
router.get('/:id/om-section', revisionController.getOmSection);
router.patch('/:id/om-section', requireActiveProject('revision'), revisionController.setOmSection);

module.exports = router;
