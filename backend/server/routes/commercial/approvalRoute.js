const express = require('express');
const authController = require('../../controller/user/authController');
const requireActiveProject = require('../../middleware/commercialProjectActive');
const { requireCommercialAccess } = require('../../middleware/commercialAccess');
const approvalController = require('../../controller/commercial/approvalController');

// Mounted at /api/v1/commercial/approvals. Role-per-stage is enforced INSIDE
// approvalService.js#setStageStatus (against req.commercialRole, read from the DB-backed
// membership, never from the request) - not re-litigated here, same shape CRM's
// requireCrmRole-per-route uses, just data-driven by stage instead of fixed per route.
const router = express.Router();

router.use(authController.protect, requireCommercialAccess);

// Before the /:id routes: the signed-in user's own pending approval tasks.
router.get('/tasks', approvalController.listMyTasks);
router.patch('/:id/:stage', requireActiveProject('revision'), approvalController.setStageStatus);
router.get('/:id/log', approvalController.getApprovalLog);
router.get('/:id/workflow', approvalController.getWorkflow);

module.exports = router;
