const asyncHandler = require('express-async-handler');
const apiResponse = require('../../utils/apiResponse');
const ApiError = require('../../utils/apiError');
const publicEstimatorService = require('../../services/commercial/publicEstimatorService');

// POST /api/v1/commercial/public/estimate - the public website's "Estimate Your Solar Project"
// calculator. Unauthenticated by design (no logged-in user on the public site), never unprotected:
// scoped CORS (middleware/publicEstimatorCors.js), a dedicated rate limit
// (middleware/publicEstimatorRateLimit.js) and shape/bounds validation
// (utils/validators/commercial/publicEstimatorValidators.js) all run before this handler.
//
// A validation/business-rule failure (ApiError, e.g. "Enter the desired system capacity (kWp).")
// is written to be read by the customer and is passed through as-is. Anything else (a bug, a
// transient DB error) is deliberately NOT passed through - a public, unauthenticated caller never
// sees an internal error message or stack, only a generic retry prompt.
exports.calculateEstimate = asyncHandler(async (req, res) => {
  let data;
  try {
    data = await publicEstimatorService.estimate({ category: req.body.category, governorate: req.body.governorate, customerInput: req.body.customerInput });
  } catch (err) {
    if (err instanceof ApiError) throw err;
    console.error('[public estimator] unexpected error:', err);
    throw new ApiError('Could not calculate an estimate right now. Please try again shortly.', 503);
  }
  res.status(200).json(apiResponse('Estimate calculated.', true, data));
});
