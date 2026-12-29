'use strict';

const crypto = require('crypto');
const { CUSTOMER_INPUT_KEYS, PRICE_INPUT_KEYS, scrubMoneyText } = require('./dealEnginePermissions');

// Deal Engine 3-stage approval (26 Nov 2026) - what each approval stage actually signed, as three
// fingerprints of the calculated revision. A recalculation compares them before/after and resets
// ONLY the approvals whose underlying data changed (approvalService.js#invalidateForChanges):
//
//   technical  - the engineering inputs (design, without customer feasibility and price inputs) and
//                the BOQ's technical content (components, descriptions, units, quantities)
//                -> Stage 1 Technical, and everything after it
//   customer   - the customer / opportunity inputs (bills, consumption, tariff, escalation...)
//                -> Stage 2 Sales/BDM, and Stage 3
//   commercial - the prices: BOQ unit prices, totals and supplier sources, price inputs, the full
//                pricing stack (levers, commission, margins, final price)
//                -> Stage 3 Final Commercial only
//
// A recalculation that changes none of them invalidates nothing.

function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v instanceof Date) return JSON.stringify(v.toISOString());
  if (v && typeof v === 'object' && !v._bsontype) {
    return `{${Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
  }
  if (v && v._bsontype) return JSON.stringify(String(v));
  return JSON.stringify(v === undefined ? null : v);
}
const hash = v => crypto.createHash('sha1').update(stable(v)).digest('hex').slice(0, 16);
const round = n => (typeof n === 'number' ? Math.round(n * 100) / 100 : n ?? null);

function pick(obj, keys, include) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) if (keys.includes(k) === include) out[k] = v;
  return out;
}

/** The three fingerprints of one option (or a legacy revision's own top-level fields - same shape). */
function fingerprintsOf(r) {
  const input = r.engineeringInput || {};
  const lines = r.boqLines || [];
  const technicalInput = pick(pick(input, CUSTOMER_INPUT_KEYS, false), PRICE_INPUT_KEYS, false);
  // DE-CR-CAT-01: each new field is included only when a line has it, so an earlier PV revision keeps
  // the fingerprints it was signed with (stable() drops undefined keys).
  const technicalDetail = l => ({
    cd: l.customerDescription || undefined, bm: l.brandModel || undefined, se: l.section || undefined, sh: l.showToCustomer === false ? false : undefined,
    bc: l.byClient === true ? true : undefined, zr: l.zeroCostReason || undefined, in: l.internalNote || undefined, sk: l.scopeKey && l.scopeKey !== 'main' ? l.scopeKey : undefined,
    cl: l.classification && l.classification !== 'included' ? l.classification : undefined,
  });
  const commercialDetail = l => ({
    vb: l.vatBasis || undefined, tc: l.typedUnitCost ?? undefined, sn: l.supplierNameTyped || undefined, ow: l.ownWork || undefined,
    qd: l.quoteDate || undefined, qv: l.quoteValidUntil || undefined, qf: l.quoteFile || undefined,
  });
  const scopes = (r.extraScopes || []).map(s => ({ key: s.key, input: s.engineeringInput }));
  return {
    technical: hash({ input: technicalInput, lines: lines.map(l => ({ c: l.component, d: scrubMoneyText(l.description || ''), u: l.unit, q: round(l.qty), ...technicalDetail(l) })), scopes: scopes.length ? scopes : undefined, mode: r.engineeringMode === 'basic' ? 'basic' : undefined }),
    customer: hash(pick(input, CUSTOMER_INPUT_KEYS, true)),
    commercial: hash({
      prices: pick(input, PRICE_INPUT_KEYS, true),
      lines: lines.map(l => ({ c: l.component, p: round(l.unitPrice), t: round(l.total), s: l.priceSource || null, sc: l.supplierCode || null, ...commercialDetail(l) })),
      om: r.omBuild ? { price: r.omBuild.yearlyPrice ?? null, years: r.omBuild.years ?? null } : undefined,
      pricing: Object.fromEntries(Object.entries(r.pricing || {}).map(([k, v]) => [k, round(v)])),
    }),
  };
}

/**
 * The three fingerprints of a calculated revision (plain object or document). Deal Engine Change
 * Request DE-CR-OPT-01 (14 Dec 2026): when the revision holds more than one option, each
 * fingerprint folds together every option's own fingerprint, so a change to ANY option's technical
 * /customer/commercial data changes the combined one - exactly what makes `invalidateForChanges`
 * reset the WHOLE option set's shared approval, not just the option that was actually edited. A
 * revision with 0-1 options is byte-identical to before this change (fingerprintsOf of its own
 * top-level fields) - no behavior change for any existing revision.
 */
function fingerprints(revision) {
  const r = typeof revision.toObject === 'function' ? revision.toObject() : revision;
  // Developer Note Rev 01, P2: a loaded revision's options as they are NOW (the option the top level
  // holds is read from the top level - revisionOptions.js#getOptions), so an edit to any option,
  // made through any write path, changes the fingerprint before it is saved.
  // eslint-disable-next-line global-require
  const options = r.options && r.options.length ? require('../../services/commercial/revisionOptions').getOptions(revision) : null;
  if (options && options.length > 1) {
    const perOption = options.map(fingerprintsOf);
    return {
      technical: hash(perOption.map(f => f.technical)),
      customer: hash(perOption.map(f => f.customer)),
      commercial: hash(perOption.map(f => f.commercial)),
    };
  }
  return fingerprintsOf(options && options.length === 1 ? options[0] : r);
}

/** Which fingerprint changed between two calculations ({technical, customer, commercial} booleans). */
function changedParts(before, after) {
  const b = before || {};
  return {
    technical: !b.technical || b.technical !== after.technical,
    customer: !b.customer || b.customer !== after.customer,
    commercial: !b.commercial || b.commercial !== after.commercial,
  };
}

module.exports = { fingerprints, changedParts, stable };
