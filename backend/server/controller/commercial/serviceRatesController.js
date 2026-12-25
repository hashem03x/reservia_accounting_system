const asyncHandler = require('express-async-handler');
const apiResponse = require('../../utils/apiResponse');
const serviceRates = require('../../services/commercial/serviceRates');

// DE-CR-CAT-01 Rev 03, 6.1 / PB-09 - the rates page. Averages are shown, never applied.

async function jobAverages() {
  let actuals;
  try {
    // eslint-disable-next-line global-require
    actuals = require('../../services/commercial/jobActuals');
  } catch (err) {
    if (err.code !== 'MODULE_NOT_FOUND' || !/jobActuals['"]?/.test(err.message)) throw err;
    return null;
  }
  return actuals.averages ? actuals.averages(5) : null;
}

exports.get = asyncHandler(async (req, res) => {
  const [view, averages] = await Promise.all([serviceRates.getView(req.query.country || 'Egypt'), jobAverages()]);
  res.status(200).json(apiResponse('Service rates', true, { ...view, jobAverages: averages }));
});

exports.save = asyncHandler(async (req, res) => {
  const version = await serviceRates.saveVersion(req.body?.country || 'Egypt', req.body || {}, req.user);
  res.status(201).json(apiResponse('Rates saved as a new version.', true, version));
});
