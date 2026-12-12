const express = require('express');
const publicEstimatorCors = require('../../middleware/publicEstimatorCors');
const publicEstimatorRateLimit = require('../../middleware/publicEstimatorRateLimit');
const { publicEstimatorValidators } = require('../../utils/validators/commercial/publicEstimatorValidators');
const publicEstimatorController = require('../../controller/commercial/publicEstimatorController');

// Public Project Estimator ("Estimate Your Solar Project", Reservia website) - mounted at
// /api/v1/commercial/public/estimate. Deliberately NOT behind authController.protect/
// requireCommercialAccess (there is no logged-in user on the public marketing site) and NOT
// mounted under the authenticated /api/v1/commercial/* tree - a sibling of the existing public
// lead-intake route (routes/crm/publicLeadRoute.js), same isolation shape: its own CORS, its own
// rate limit, no auth, no access to any authenticated Commercial route or model.
const router = express.Router();

router.use(publicEstimatorCors);

router.post('/', publicEstimatorRateLimit, publicEstimatorValidators, publicEstimatorController.calculateEstimate);

module.exports = router;
