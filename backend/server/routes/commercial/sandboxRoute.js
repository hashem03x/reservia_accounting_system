const express = require('express');
const authController = require('../../controller/user/authController');
const { requireCommercialAccess, requireCommercialRole } = require('../../middleware/commercialAccess');
const sandboxController = require('../../controller/commercial/sandboxController');
const exportController = require('../../controller/commercial/sandboxExportController');

// MD Project Sandbox (Deal Engine simulation feature, 8 Dec 2026). Mounted at
// /api/v1/commercial/sandbox. EVERY route is MD-only - requireCommercialRole('md') directly after
// requireCommercialAccess, with no other role ever let through (not even a Commercial Director or
// a platform/global admin - the same real, DB-loaded systemMemberships check every other MD-only
// Commercial route already uses, never a client-trusted flag). Nothing here reuses or mounts
// alongside the real project/revision routes - a completely separate router, separate controller,
// separate service, separate collection.
const router = express.Router();

router.use(authController.protect, requireCommercialAccess, requireCommercialRole('md'));

router.route('/').get(sandboxController.listSimulations).post(sandboxController.createSimulation);
router.route('/:id').get(sandboxController.getSimulation).patch(sandboxController.renameSimulation).delete(sandboxController.deleteSimulation);
router.post('/:id/duplicate', sandboxController.duplicateSimulation);
router.post('/:id/calculate', sandboxController.calculateSimulation);
router.post('/:id/scenarios', sandboxController.addScenario);
router.delete('/:id/scenarios/:scenarioId', sandboxController.removeScenario);
router.get('/:id/scenarios/compare', sandboxController.compareScenarios);
router.get('/:id/export.xlsx', exportController.exportXlsx);
router.get('/:id/export-summary.pdf', exportController.exportSummaryPdf);

module.exports = router;
