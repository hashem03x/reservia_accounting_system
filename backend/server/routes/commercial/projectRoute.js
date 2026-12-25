const express = require('express');
const authController = require('../../controller/user/authController');
const { requireCommercialAccess, requireCommercialRole } = require('../../middleware/commercialAccess');
const projectController = require('../../controller/commercial/projectController');
const boqController = require('../../controller/commercial/boqController');
const handoffController = require('../../controller/commercial/handoffController');
const projectAttachmentRoute = require('./projectAttachmentRoute');
const requireActiveProject = require('../../middleware/commercialProjectActive');
const pricingConfigController = require('../../controller/commercial/pricingConfigController');
const hybridSizingConfigController = require('../../controller/commercial/hybridSizingConfigController');

// Mounted at /api/v1/commercial/projects. Central Business Portal SSO (same JWT session as the
// rest of the app): authController.protect loads the real user and its systemMemberships from the
// database on every request; requireCommercialAccess then checks THAT, never anything the client
// sent - "hiding a menu item is not authorization" (the project's own rule, same one CRM follows).
const router = express.Router();

router.use(authController.protect, requireCommercialAccess);

router.get('/form-options', projectController.getFormOptions);
router.get('/project-managers', projectController.listProjectManagers);
router.get('/customers', projectController.searchCustomers);
router.post('/customers', projectController.createCustomer);

router.route('/').get(projectController.listProjects).post(projectController.createProject);
router.route('/:id').get(projectController.getProject).patch(projectController.updateProject).delete(requireCommercialRole('md'), projectController.deleteProject);
// MD only (2 Dec 2026, services/commercial/projectLifecycleService.js): archive / restore / delete.
router.patch('/:id/archive', requireCommercialRole('md'), projectController.archiveProject);
router.patch('/:id/restore', requireCommercialRole('md'), projectController.restoreProject);
// DE-CR-OPT-01 (14 Dec 2026): records the option the customer accepted - required before Won on a multi-option deal.
router.patch('/:id/select-option', projectController.selectOption);
router.get('/:id/delete-check', requireCommercialRole('md'), projectController.deleteCheck);
router.get('/:id/lifecycle', projectController.getLifecycle);
router.post('/:id/duplicate', projectController.duplicateProject);
router.get('/:id/revisions', projectController.listRevisions);
// Link the REAL ERP project once the ERP has created it (never fabricated) - MD / Commercial Director.
router.patch('/:id/erp-project', requireCommercialRole('md', 'commercial_director'), requireActiveProject('project'), handoffController.linkErpProject);
// Project-level Pricing Config (2 Dec 2026): the global configuration's fields, for THIS project only.
// MD only (same gate as the global page - DB-loaded memberships, never a platform-admin shortcut).
router.get('/:id/pricing-config', pricingConfigController.requireReadAccess, pricingConfigController.getProjectConfig);
router.put('/:id/pricing-config', pricingConfigController.requireManageAccess, requireActiveProject('project'), pricingConfigController.updateProjectConfig);
router.post('/:id/pricing-config/reset', pricingConfigController.requireManageAccess, requireActiveProject('project'), pricingConfigController.resetProjectConfig);
router.get('/:id/pricing-config/history', pricingConfigController.requireReadAccess, pricingConfigController.getProjectHistory);
// Project-specific Hybrid Sizing and Feasibility Rules (6 Dec 2026 completion): read by any Deal
// Engine member (requireCommercialAccess above); the MD-only write gate is enforced in
// hybridSizingConfigService.js itself, never only here.
router.get('/:id/hybrid-config', hybridSizingConfigController.getProjectConfig);
router.put('/:id/hybrid-config', requireActiveProject('project'), hybridSizingConfigController.updateProjectConfig);
router.post('/:id/hybrid-config/reset', requireActiveProject('project'), hybridSizingConfigController.resetProjectConfig);
router.get('/:id/hybrid-config/history', hybridSizingConfigController.getProjectHistory);
// DE-CR-CAT-01 Rev 03: basic mode, the BOQ template and import, engine preview, engineering status.
const { optionAOnly, requireEngineeringEditor } = boqController;
router.patch('/:id/engineering-status', optionAOnly, requireActiveProject('project'), boqController.setEngineeringStatus);
router.get('/:id/boq-template', optionAOnly, boqController.getBoqTemplate);
router.post('/:id/manual-lines', optionAOnly, requireActiveProject('project'), boqController.addManualLine);
router.post('/:id/manual-lines/bulk', optionAOnly, requireActiveProject('project'), boqController.addBulkLines);
router.post('/:id/manual-lines/parse', optionAOnly, requireActiveProject('project'), boqController.receiveLineFile, boqController.parseLines);
router.post('/:id/engineering/preview', optionAOnly, requireEngineeringEditor, boqController.previewEngineering);
router.post('/:id/engineering/clashes', optionAOnly, requireEngineeringEditor, boqController.findClashes);
router.put('/:id/job-actuals', optionAOnly, requireActiveProject('project'), boqController.saveJobActuals);
router.use('/:projectId/attachments', projectAttachmentRoute);

module.exports = router;
