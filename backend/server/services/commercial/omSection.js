'use strict';

const ApiError = require('../../utils/apiError');
const { OM_TIERS, OM_TERMS, OM_SEGMENTS, SEGMENT_LABELS, tierPrice, omSegmentBasis } = require('../../utils/commercial/omPolicy');

// Developer Note Rev 01, M4 (17 Dec 2026) - the BOQ's "O&M (annual service)" section, off by default.
// Stored per option (revision.omSection / options[].omSection - only the CHOICE: enabled, tier, term,
// segment); the fee is computed whenever it is shown from the option's CURRENT design kWp and the MD's
// O&M policy (quantity = design kWp, unit = EGP per kWp per year, minimum fee applied), so it can never
// go stale after a recalculation. It is a separate annual fee: never added to the EPC net, the EPC GP,
// the EPC approval or the ERP budget.

/** Validates an O&M section choice; returns the value to store. */
function cleanOmSection(input = {}) {
  const enabled = !!input.enabled;
  if (!enabled) return { enabled: false, tier: null, termYears: null, segment: null };
  if (!OM_TIERS.includes(input.tier)) throw new ApiError(`Choose the O&M tier (${OM_TIERS.join(', ')}).`, 400);
  const term = Number(input.termYears);
  if (!OM_TERMS.includes(term)) throw new ApiError(`Choose the O&M term (${OM_TERMS.join(', ')} years).`, 400);
  if (input.segment != null && !OM_SEGMENTS.includes(input.segment)) throw new ApiError(`O&M segment must be one of ${OM_SEGMENTS.join(', ')}.`, 400);
  return { enabled: true, tier: input.tier, termYears: term, segment: input.segment || null };
}

/**
 * The O&M offer of one option (or a legacy revision's top level), or null when the section is off.
 * `incomplete` (with the reason) when the option has no design kWp yet - never priced from a guess.
 */
function omOfferFor(optionLike, project, policy) {
  const s = optionLike && optionLike.omSection;
  if (!s || !s.enabled) return null;
  // eslint-disable-next-line global-require
  const { optionCapacity } = require('./revisionOptions');
  const kwp = optionCapacity(optionLike).designKwp;
  // Client retest 18 Dec 2026 (M-T2): the segment - and so the A2 rate AND the minimum fee - is the one
  // chosen on the offer, else derived from the project (omSegmentBasis); both are returned so the BOQ
  // card, the proposal and the internal copy show which rate column was used and why.
  const derived = omSegmentBasis(project || {});
  const segment = s.segment || derived.segment;
  const segmentInfo = { segment, segmentLabel: SEGMENT_LABELS[segment] || segment, segmentSource: s.segment ? 'chosen' : 'project', segmentBasis: s.segment ? 'chosen on the offer' : derived.basis, derivedSegment: derived.segment };
  const price = tierPrice({ kwp, tier: s.tier, segment, termYears: s.termYears }, policy);
  if (!price) return { enabled: true, incomplete: true, reason: 'The option has no design kWp yet - calculate it first.', tier: s.tier, termYears: s.termYears, ...segmentInfo };
  return { enabled: true, ...price, ...segmentInfo, minimumFeeNote: minimumFeeNote(price), escalationPct: policy?.escalationPct ?? null };
}

const egp = v => `EGP ${Math.round(v).toLocaleString('en-US')}`;

/**
 * MD decision 17 Dec 2026 (M-T2): the minimum annual fee applies to the O&M section of an offer. When
 * it does, the BOQ line and the proposal say so: e.g. 100 kWp x EGP 400 = EGP 40,000 is below the
 * EGP 60,000 minimum, so the yearly fee is EGP 60,000 (EGP 180,000 over 3 years). null otherwise.
 */
function minimumFeeNote(price) {
  if (!price || !price.minimumFeeApplied) return null;
  return `Minimum annual fee applied: ${price.kwp} kWp x ${egp(price.ratePerKwpYear)} = ${egp(price.rateFee)} is below the ${egp(price.minimumFee)} minimum, so the yearly fee is ${egp(price.yearlyFee)}.`;
}

module.exports = { cleanOmSection, omOfferFor };
