const express = require('express');
const authController = require('../../controller/user/authController');
const { requireCrmAccess, requireCrmRole } = require('../../middleware/crmAccess');
const reportController = require('../../controller/crm/reportController');

const router = express.Router();

// Every CRM role may read these - the controller itself scopes a non-manager caller to their own
// leads (see controller/crm/reportController.js#resolveOwnerId); there is no separate write
// action here to gate.
router.use(authController.protect, requireCrmAccess);

// 30 Nov 2026 (Part B2): the Technical Engineer has no Dashboard; Performance is for the MD, BDM,
// Marketing Coordinator (and admin / S&C Director) - not Sales or Technical.
router.get('/dashboard', requireCrmRole('md', 'admin', 'bdm', 'marketing', 'commercial_director', 'sales', 'sales_viewer'), reportController.getDashboard);
router.get('/performance', requireCrmRole('md', 'admin', 'bdm', 'marketing', 'commercial_director'), reportController.getPerformance);

module.exports = router;
