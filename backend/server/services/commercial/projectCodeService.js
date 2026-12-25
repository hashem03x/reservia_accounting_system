const Counter = require('../../models/config/counterModel');
const ApiError = require('../../utils/apiError');
const categoryRegistry = require('../../utils/commercial/categoryRegistry');

// Reservia Commercial - project code generation. Mirrors
// services/project/projectNumberService.js's atomic counter pattern exactly (same Counter
// collection, same fast-path-then-seed-then-retry shape), parameterized by category instead of
// sector: format is `<CATEGORY_PREFIX>-<6-digit seq>`, one independent sequence per category so
// "On-Grid" and "Agriculture Pumping" projects are numbered in their own counters.
// Project categories take their prefix from the registry (C-01: SLT / SWH; an STL number already issued
// is never changed). Only codes that are not a project category are listed here.
const OTHER_PREFIXES = {
  // Developer Note Rev 01, M6: O&M contracts (standalone and added to a Won project) - OMS-000001.
  'O&M Services': 'OMS',
};
const prefixFor = category => OTHER_PREFIXES[category] || categoryRegistry.get(category)?.codePrefix || null;

const RANGE_MIN = 1;
const RANGE_MAX = 999999;

function sequenceNameFor(prefix) {
  return `commercialProjectCode:${prefix}`;
}

function formatProjectCode(prefix, seq) {
  return `${prefix}-${String(seq).padStart(6, '0')}`;
}

async function getNextProjectCode(category, session) {
  const prefix = prefixFor(category);
  if (!prefix) throw new ApiError(`Unknown Deal Engine project category: "${category}"`, 400);
  const sequenceName = sequenceNameFor(prefix);

  let updated = await Counter.findOneAndUpdate(
    { _id: sequenceName, $expr: { $lt: ['$seq', '$max'] } },
    { $inc: { seq: 1 } },
    { new: true, session }
  );

  if (!updated) {
    try {
      await Counter.create([{ _id: sequenceName, seq: RANGE_MIN - 1, min: RANGE_MIN, max: RANGE_MAX }], { session });
    } catch (err) {
      if (err.code !== 11000) throw err;
    }
    updated = await Counter.findOneAndUpdate(
      { _id: sequenceName, $expr: { $lt: ['$seq', '$max'] } },
      { $inc: { seq: 1 } },
      { new: true, session }
    );
  }

  if (!updated) {
    throw new ApiError(`Deal Engine project code range for "${category}" is exhausted. Ask an administrator to configure a new range.`, 400);
  }

  return formatProjectCode(prefix, updated.seq);
}

module.exports = { getNextProjectCode, prefixFor, formatProjectCode };
