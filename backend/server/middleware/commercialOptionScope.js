const ApiError = require('../utils/apiError');
const { OPTION_KEYS, runInOptionScope } = require('../services/commercial/revisionOptions');

/**
 * Developer Note Rev 01, P2 (17 Dec 2026): the option a Deal Engine revision request reads or edits -
 * `?option=B` (or `optionKey` in the JSON body). Every revision loaded while the request runs is the
 * VIEW of that option (services/commercial/revisionOptions.js), so the existing endpoints -
 * recalculate, line pricing, supplier / vendor choice, BOQ-tab lines, item picks, refresh prices,
 * apply pricing config, BOQ export - read and write that option only. No option named = Option A
 * (the stored top level), exactly as before.
 */
// Purchase requests and their status always read the ACCEPTED option (the stored top level) - a
// PR is raised after Won, for what the customer bought, never for the option being viewed.
const ACCEPTED_OPTION_ONLY = /\/boq-lines\/[^/]+\/(create-pr|procurement-status)$/;

function commercialOptionScope(req, res, next) {
  if (ACCEPTED_OPTION_ONLY.test(req.path)) return next();
  const raw = (req.query && req.query.option) || (req.body && typeof req.body === 'object' ? req.body.optionKey : null) || null;
  if (raw == null || raw === '') return next();
  const key = String(raw).trim().toUpperCase();
  if (!OPTION_KEYS.includes(key)) return next(new ApiError(`Option must be one of ${OPTION_KEYS.join(', ')}.`, 400));
  req.optionKey = key;
  return runInOptionScope(key, () => next());
}

module.exports = commercialOptionScope;
