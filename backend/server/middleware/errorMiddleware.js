const ApiError = require('../utils/apiError');

const sendErrForDev = (err, res) => {
  const response = {
    status: err.status,
    error: err,
    message: err.message,
    stack: err.stack,
  };

  // Include additional error details if available
  if (err.details) {
    response.details = err.details;
  }

  return res.status(err.statusCode).json(response);
};

const sendErrForProd = (err, res) => {
  const response = {
    status: err.status,
    message: err.message,
  };

  // Include validation errors in production for better user feedback
  if (err.details && err.details.validationErrors) {
    response.validationErrors = err.details.validationErrors;
  }

  // CRM stage rules (Change Request 2, item 1): tells the MD's UI that this rejection can be
  // overridden with a reason. Only rule codes, never data.
  if (err.details && err.details.overridable) {
    response.overridable = true;
    response.rules = err.details.rules;
  }

  // Deal Engine delete refused (services/commercial/projectLifecycleService.js): why, and that the
  // project can be archived instead. Plain reasons only.
  if (err.details && Array.isArray(err.details.blockers)) {
    response.blockers = err.details.blockers;
    response.canArchive = !!err.details.canArchive;
  }

  return res.status(err.statusCode).json(response);
};

const handleJwtInvalidSignture = () => new ApiError('Invalid token, please login again..', 401);

const handleJwtExpired = () => new ApiError('Expired token, please login again..', 401);

//============================================//

const globalError = (err, req, res, next) => {
  err.statusCode = err.statusCode || 500;
  err.status = err.status || 'error';

  // Log errors in both environments
  console.error(`Error: ${err.message}`);
  if (err.details) {
    console.error('Error details:', JSON.stringify(err.details, null, 2));
  }

  if (process.env.NODE_ENV === 'development') {
    sendErrForDev(err, res);
  } else {
    // Anything that isn't exactly 'development' (production, staging, alpha, or unset) gets the
    // safe response path - previously this was an `else if (NODE_ENV === 'production')`, so any
    // other value silently sent no response at all and left the caller hanging until its own
    // timeout, rather than a fast, correct error.
    if (err.name === 'JsonWebTokenError') err = handleJwtInvalidSignture();
    if (err.name === 'TokenExpiredError') err = handleJwtExpired();

    sendErrForProd(err, res);
  }
};

module.exports = globalError;
