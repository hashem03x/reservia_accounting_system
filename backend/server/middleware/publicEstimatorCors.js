const cors = require('cors');
const { isAllowedWebsiteOrigin } = require('../utils/crm/publicLeadOrigins');

// The CORS policy of the PUBLIC estimator route (/api/v1/commercial/public/*): no credentials (an
// anonymous estimate carries no cookies/auth) and the SAME real-marketing-website origin allow-list
// the public lead intake route already uses (utils/crm/publicLeadOrigins.js) - never a wildcard.
// Same two-places convention as publicLeadCors.js: app.js applies this early (before
// ensureDbConnected, so a preflight never touches the database) and the route applies it again for
// the actual POST.
module.exports = cors({
  origin(origin, callback) {
    if (isAllowedWebsiteOrigin(origin)) return callback(null, true);
    console.warn(`[CORS] Rejected public estimator request from disallowed origin: ${origin}`);
    return callback(null, false);
  },
  credentials: false,
  methods: ['POST', 'OPTIONS'],
  allowedHeaders: ['Content-Type'],
});
