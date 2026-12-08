const Counter = require('../../models/config/counterModel');
const ApiError = require('../../utils/apiError');

// MD Project Sandbox - simulation code generation. Mirrors projectCodeService.js's atomic counter
// pattern exactly (same Counter collection, same fast-path-then-seed-then-retry shape), but with
// its OWN sequence name - a different document in the `counters` collection, so a sandbox
// simulation can never collide with, or consume a slot from, a real project's numbering.
const SEQUENCE_NAME = 'commercialSandboxSimCode';
const RANGE_MIN = 1;
const RANGE_MAX = 999999;

function formatSimCode(seq) {
  return `SIM-${String(seq).padStart(6, '0')}`;
}

async function getNextSimulationCode(session) {
  let updated = await Counter.findOneAndUpdate(
    { _id: SEQUENCE_NAME, $expr: { $lt: ['$seq', '$max'] } },
    { $inc: { seq: 1 } },
    { new: true, session }
  );

  if (!updated) {
    try {
      await Counter.create([{ _id: SEQUENCE_NAME, seq: RANGE_MIN - 1, min: RANGE_MIN, max: RANGE_MAX }], { session });
    } catch (err) {
      if (err.code !== 11000) throw err;
    }
    updated = await Counter.findOneAndUpdate(
      { _id: SEQUENCE_NAME, $expr: { $lt: ['$seq', '$max'] } },
      { $inc: { seq: 1 } },
      { new: true, session }
    );
  }

  if (!updated) throw new ApiError('Sandbox simulation code range is exhausted. Ask an administrator to configure a new range.', 400);
  return formatSimCode(updated.seq);
}

module.exports = { getNextSimulationCode, formatSimCode, SEQUENCE_NAME };
