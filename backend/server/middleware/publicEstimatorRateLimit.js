const rateLimit = require('express-rate-limit');

// A dedicated rate limit for the PUBLIC estimator endpoint, on top of (not instead of) app.js's
// global limiter (1000 req/min, shared across the whole API). Higher ceiling than the public lead
// endpoint's (publicLeadRateLimit.js, 8/10min) by design: a real visitor recalculates a few times
// per session while adjusting inputs before deciding whether to request a quotation - this limit
// gates REPEATED CALCULATION BURSTS from one source (abuse/scraping of the Price Book-backed
// pricing), not normal back-and-forth use.
//
// Configurable via PUBLIC_ESTIMATOR_RATE_LIMIT_MAX / PUBLIC_ESTIMATOR_RATE_LIMIT_WINDOW_MIN
// (minutes) so it can be tuned post-launch without a code change; sane defaults otherwise.
const windowMinutes = Math.max(1, Number(process.env.PUBLIC_ESTIMATOR_RATE_LIMIT_WINDOW_MIN) || 10);
const max = Math.max(1, Number(process.env.PUBLIC_ESTIMATOR_RATE_LIMIT_MAX) || 30);

module.exports = rateLimit({
  windowMs: windowMinutes * 60 * 1000,
  max,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many estimate requests. Please try again later.' },
});
