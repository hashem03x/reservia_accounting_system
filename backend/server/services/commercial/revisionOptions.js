const ApiError = require('../../utils/apiError');

// Deal Engine Change Request DE-CR-OPT-01 (14 Dec 2026) - the one accessor every consumer (approval,
// proposal, Won/ERP, dashboard) uses instead of reading a revision's legacy top-level fields
// (boqLines/pricing/feasibility/...) directly. A revision with no `options` (every revision that
// existed before this change, and every brand-new single-option revision) is represented as a
// single synthesized option built from those legacy fields - so "getOptions(revision)" always
// returns at least one option, and a caller never needs its own "is this a legacy revision" branch.
//
// Mirroring: whenever Option A is written (recomputed, re-priced), this module ALSO writes the
// SAME values onto the revision's legacy top-level fields. That is what keeps every function that
// was not updated for Options (vendor pick, supplier-comparison selection, apply-pricing-config,
// refresh-prices, manual-line/item-pick CRUD - see the implementation report for the full list)
// correct for Option A specifically: they still read/write the top-level fields exactly as before,
// which, after this mirroring, ARE Option A. They simply cannot reach Option B/C yet - a deliberate,
// reported scope boundary, not a bug.
const OPTION_FIELDS = [
  'category', 'engineeringInput', 'engineeringResult', 'ruleVersion', 'engineSettingsApplied',
  'priceChangedSinceCalculation', 'priceChangedItems', 'boqLines', 'manualLines', 'itemPicks',
  'boqTotal', 'supplierSummary', 'pricing', 'pricingConfigApplied', 'feasibility', 'dieselComparison', 'mdRequired',
];
const OPTION_KEYS = ['A', 'B', 'C'];
const DEFAULT_NAMES = { A: 'Essential', B: 'Recommended', C: 'Plus' };

const plain = v => (v && typeof v.toObject === 'function' ? v.toObject() : v);

function pickOptionFields(source) {
  const out = {};
  for (const f of OPTION_FIELDS) out[f] = plain(source?.[f]) ?? (Array.isArray(source?.[f]) ? [] : null);
  // Arrays default to [] (not null) to match the schema's own array defaults.
  for (const f of ['boqLines', 'manualLines', 'itemPicks', 'priceChangedItems']) if (out[f] == null) out[f] = [];
  return out;
}

/** The single implicit option a legacy (no `options`) revision represents. */
function synthesizeOptionA(revision) {
  return { key: 'A', name: 'Essential', isRecommended: true, ...pickOptionFields(revision) };
}

/** Every option on this revision - always at least one, never requires the caller to special-case legacy revisions. */
function getOptions(revision) {
  if (revision?.options?.length) return revision.options.map(plain);
  return [synthesizeOptionA(revision)];
}

function getOption(revision, key) {
  const opts = getOptions(revision);
  return opts.find(o => o.key === key) || (opts.length === 1 ? opts[0] : null);
}

function recommendedOption(revision) {
  const opts = getOptions(revision);
  return opts.find(o => o.isRecommended) || opts[0];
}

/** Writes `source`'s OPTION_FIELDS onto the revision's top-level fields - the Option-A mirror. */
function writeLegacyMirror(revision, source) {
  for (const f of OPTION_FIELDS) {
    if (f === 'category') continue; // the revision itself has no top-level `category` field - only the project does
    revision[f] = source[f];
  }
}

/**
 * Starts the option set: snapshots the revision's current (legacy) state into Option A, so the
 * revision's `options` array becomes the one source of truth going forward. Idempotent - calling it
 * again on a revision that already has an option set does nothing and returns the existing options.
 */
function startOptionSet(revision) {
  if (revision.optionSetActive && revision.options?.length) return revision.options;
  const a = synthesizeOptionA(revision);
  revision.options = [a];
  revision.optionSetActive = true;
  return revision.options;
}

/** Deep-copies one option's data into a brand-new option slot. Enforces the 1-3 option cap and unique keys. */
function duplicateOption(revision, fromKey, toKey, name) {
  if (!OPTION_KEYS.includes(toKey)) throw new ApiError(`Option key must be one of ${OPTION_KEYS.join(', ')}.`, 400);
  startOptionSet(revision);
  if (revision.options.length >= 3) throw new ApiError('A revision can hold at most 3 options (A, B, C).', 400);
  if (revision.options.some(o => o.key === toKey)) throw new ApiError(`Option ${toKey} already exists on this revision.`, 409);
  const from = revision.options.find(o => o.key === fromKey);
  if (!from) throw new ApiError(`Option ${fromKey} not found on this revision.`, 404);
  const copy = { ...pickOptionFields(from), key: toKey, name: (name || '').trim() || DEFAULT_NAMES[toKey] || toKey, isRecommended: false };
  revision.options.push(copy);
  revision.markModified('options');
  return copy;
}

/** Exactly one option is Recommended; marking one un-marks every other. */
function setRecommended(revision, key) {
  if (!revision.options?.length) throw new ApiError('This revision has no option set yet.', 400);
  if (!revision.options.some(o => o.key === key)) throw new ApiError(`Option ${key} not found on this revision.`, 404);
  revision.options.forEach(o => { o.isRecommended = o.key === key; });
  revision.markModified('options');
}

function renameOption(revision, key, name) {
  const opt = revision.options?.find(o => o.key === key);
  if (!opt) throw new ApiError(`Option ${key} not found on this revision.`, 404);
  const trimmed = (name || '').trim();
  if (!trimmed) throw new ApiError('An option needs a name.', 400);
  opt.name = trimmed.slice(0, 80);
  revision.markModified('options');
}

/**
 * Writes a `computeAndSave`-shaped result into one option slot (creating the option set from the
 * legacy fields first if this is the revision's first-ever option-scoped write). When `key` is 'A'
 * (or this is still a single-option revision), the legacy top-level fields are mirrored too - see
 * the module header.
 */
function applyOptionResult(revision, key, computed) {
  startOptionSet(revision);
  let opt = revision.options.find(o => o.key === key);
  if (!opt) {
    if (revision.options.length >= 3) throw new ApiError('A revision can hold at most 3 options (A, B, C).', 400);
    opt = { key, name: DEFAULT_NAMES[key] || key, isRecommended: revision.options.length === 0 };
    revision.options.push(opt);
    opt = revision.options[revision.options.length - 1];
  }
  for (const f of OPTION_FIELDS) if (computed[f] !== undefined) opt[f] = computed[f];
  revision.markModified('options');
  if (key === 'A' || revision.options.length === 1) writeLegacyMirror(revision, computed);
  return opt;
}

function removeOption(revision, key) {
  if (!revision.options?.length) throw new ApiError('This revision has no option set.', 400);
  if (revision.options.length <= 1) throw new ApiError('A revision must keep at least one option.', 400);
  const idx = revision.options.findIndex(o => o.key === key);
  if (idx === -1) throw new ApiError(`Option ${key} not found on this revision.`, 404);
  const wasRecommended = revision.options[idx].isRecommended;
  revision.options.splice(idx, 1);
  if (wasRecommended) revision.options[0].isRecommended = true;
  revision.markModified('options');
}

module.exports = {
  OPTION_FIELDS, OPTION_KEYS, DEFAULT_NAMES,
  getOptions, getOption, recommendedOption, startOptionSet, duplicateOption, setRecommended, renameOption,
  applyOptionResult, removeOption, synthesizeOptionA, pickOptionFields,
};
