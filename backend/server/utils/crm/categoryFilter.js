'use strict';

const categoryRegistry = require('../commercial/categoryRegistry');
const { SYSTEM_TYPE_TO_CATEGORY } = require('../commercial/constants');

/** Leads of a category: stored under any of its names, or (no category stored) derived from the system type. */
function categoryFilter(category) {
  const name = categoryRegistry.canonical(category);
  const types = Object.keys(SYSTEM_TYPE_TO_CATEGORY).filter(t => SYSTEM_TYPE_TO_CATEGORY[t] === name);
  const stored = { category: { $in: categoryRegistry.namesFor(name) } };
  return types.length ? { $or: [stored, { category: null, systemType: { $in: types } }] } : stored;
}

module.exports = { categoryFilter };
