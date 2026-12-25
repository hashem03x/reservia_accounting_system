const assert = require('node:assert/strict');

// DE-CR-CAT-01 F-03: the seeded Price Book has no price for these two placeholders, and approval needs one.
const PLACEHOLDER_PRICES = { 'AC Cable Lugs': { unitPrice: 150 }, 'DC Circuit Breaker': { qty: 4, unitPrice: 750 } };

/** Completes a seeded PV deal's BOQ through the real route, so that it can be approved. */
module.exports = async function priceAllLines(api, user, revisionId) {
  const r = await api('PATCH', `/api/v1/commercial/revisions/${revisionId}`, { user, body: { manualOverrides: PLACEHOLDER_PRICES } });
  assert.equal(r.status, 200, r.text || JSON.stringify(r.body));
  return r.body.data;
};
