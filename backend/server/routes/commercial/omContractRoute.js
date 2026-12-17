const express = require('express');
const authController = require('../../controller/user/authController');
const { requireCommercialAccess } = require('../../middleware/commercialAccess');
const omContractController = require('../../controller/commercial/omContractController');

// Developer Note Rev 01, Part A (DE-CR-OM-01): O&M contracts. Mounted at /api/v1/commercial/om-contracts.
const router = express.Router();
router.use(authController.protect, requireCommercialAccess);

router.get('/policy', omContractController.policy);
router.get('/summary', omContractController.summary);
router.get('/renewals', omContractController.renewals);
router.get('/customers/:customerId/projects', omContractController.customerProjects);
router.post('/from-project/:projectId', omContractController.createFromProject);
router.route('/').get(omContractController.list).post(omContractController.createStandalone);
router.route('/:id').get(omContractController.get).patch(omContractController.update);
router.post('/:id/approve', omContractController.approve);
router.post('/:id/issue', omContractController.issue);
router.post('/:id/won', omContractController.won);
router.post('/:id/lost', omContractController.lost);
router.get('/:id/pdf', omContractController.pdf);

module.exports = router;
