const { AsyncLocalStorage } = require('async_hooks');
const ApiError = require('../../utils/apiError');
const { inBase } = require('../../utils/commercial/boqLineRules');

// Deal Engine Change Request DE-CR-OPT-01 (14 Dec 2026) - the one accessor every consumer (approval,
// proposal, Won/ERP, dashboard) uses instead of reading a revision's legacy top-level fields
// (boqLines/pricing/feasibility/...) directly. A revision with no `options` (every revision that
// existed before this change, and every brand-new single-option revision) is represented as a
// single synthesized option built from those legacy fields - so "getOptions(revision)" always
// returns at least one option, and a caller never needs its own "is this a legacy revision" branch.
//
// Mirroring: the revision's legacy top-level fields always hold the MIRROR option (Option A, or the
// first remaining option once A was removed) - the stored invariant every older reader relies on.
//
// Developer Note Rev 01, P2 (17 Dec 2026) - option-scoped editing. Every existing revision write
// path (recalculate, line pricing, supplier choice, vendor, manual lines, item picks, refresh
// prices, apply pricing config) reads and writes the top-level fields. Instead of forking each of
// them per option, a request names the option it edits (`?option=B`, see
// middleware/commercialOptionScope.js) and the revision is loaded as an OPTION VIEW:
//   - on load (model post-init hook) the option's own fields are put on the top level, in memory;
//   - on save (pre-save hook) the top-level fields are written back into THAT option, and the
//     stored top level is restored to the mirror option - so Option A's mirror never changes
//     because Option B was edited;
//   - after save the view is put back in memory, so the response shows the option that was edited.
// Outside an option view, the pre-save hook keeps the mirror option equal to the top level (so a
// top-level-only write path - vendor pick, apply pricing config... - updates Option A itself, not
// just the mirror). Switching options therefore never overwrites another option.
const OPTION_FIELDS = [
  'category', 'engineeringInput', 'engineeringResult', 'ruleVersion', 'engineSettingsApplied',
  'priceChangedSinceCalculation', 'priceChangedItems', 'boqLines', 'manualLines', 'itemPicks',
  'boqTotal', 'supplierSummary', 'pricing', 'pricingConfigApplied', 'feasibility', 'dieselComparison', 'mdRequired',
  // Developer Note Rev 01, M4: each option's own O&M section choice (e.g. only option C "with 3-year O&M").
  'omSection',
  // Region Management (18 Dec 2026): the site pricing (region, area, distance band, rate sources) it was calculated with.
  'regionPricing',
  // DE-CR-CAT-01 Rev 03: basic mode, removed / edited lines, extra scopes, warnings and the O&M build.
  'engineeringMode', 'removedLines', 'lineEdits', 'extraScopes', 'scopeTotals', 'engineeringWarnings', 'omBuild',
];
// The fields written between the top level and an option (the revision has no top-level `category`).
const MIRRORED_FIELDS = OPTION_FIELDS.filter(f => f !== 'category');
const OPTION_KEYS = ['A', 'B', 'C'];
const DEFAULT_NAMES = { A: 'Essential', B: 'Recommended', C: 'Plus' };

const plain = v => (v && typeof v.toObject === 'function' ? v.toObject() : v);
/** Deep copy that keeps Dates, ObjectIds and Buffers (and turns Mongoose documents/arrays into plain values). */
function clone(v) {
  if (v == null || typeof v !== 'object') return v;
  if (typeof v.toObject === 'function') return clone(v.toObject());
  if (Array.isArray(v)) return v.map(clone);
  if (v instanceof Date) return new Date(v.getTime());
  if (v._bsontype || Buffer.isBuffer(v)) return v;
  const out = {};
  for (const [k, x] of Object.entries(v)) out[k] = clone(x);
  return out;
}
const isDoc = r => !!(r && typeof r.toObject === 'function' && r.$locals);

// ------------------------------------------------------------------ option scope (P2)
const scope = new AsyncLocalStorage();

/** Runs `fn` with every CommercialRevision loaded inside it viewed as option `key` (null = the mirror). */
function runInOptionScope(key, fn) {
  return scope.run({ optionKey: key || null }, fn);
}
function currentOptionKey() {
  return scope.getStore()?.optionKey || null;
}

function pickOptionFields(source) {
  const out = {};
  for (const f of OPTION_FIELDS) out[f] = plain(source?.[f]) ?? (Array.isArray(source?.[f]) ? [] : null);
  // Arrays default to [] (not null) to match the schema's own array defaults.
  for (const f of ['boqLines', 'manualLines', 'itemPicks', 'priceChangedItems']) if (out[f] == null) out[f] = [];
  return out;
}

/**
 * The option the legacy top-level fields mirror in storage: the option the customer accepted (P8 -
 * so every top-level reader after acceptance - Create PR, exports, dashboards - uses that option),
 * else A, else the first remaining option.
 */
function mirrorKey(revision) {
  const opts = revision?.options || [];
  if (!opts.length) return 'A';
  const accepted = revision.selectedOptionKey && opts.find(o => o.key === revision.selectedOptionKey);
  return (accepted || opts.find(o => o.key === 'A') || opts[0]).key;
}

/**
 * P8: records the accepted option on the revision and makes it the stored mirror - the current
 * mirror's top-level data is filed back into its own option first, so no option is overwritten.
 */
function setAcceptedOption(revision, key) {
  if (revision.optionSetActive && revision.options?.length) {
    if (isDoc(revision) && revision.$locals.optionView) {
      writeTopLevelInto(revision, revision.$locals.optionView);
      delete revision.$locals.optionView;
    } else {
      writeTopLevelInto(revision, mirrorKey(revision));
    }
    revision.selectedOptionKey = key;
    writeLegacyMirror(revision, plain(revision.options.find(o => o.key === mirrorKey(revision))));
  } else {
    revision.selectedOptionKey = key;
  }
}

/** The option whose data the top-level fields hold right now (in memory): the viewed option, else the mirror. */
function liveKey(revision) {
  return (isDoc(revision) && revision.$locals.optionView) || mirrorKey(revision);
}

/** The single implicit option a legacy (no `options`) revision represents. */
function synthesizeOptionA(revision) {
  return { key: 'A', name: 'Essential', isRecommended: true, includeInProposal: true, ...pickOptionFields(revision) };
}

/**
 * Every option on this revision - always at least one, never requires the caller to special-case
 * legacy revisions. For a loaded document, the option the top level currently holds (the viewed
 * option, or the mirror) is read from the top level - so an edit made through the top-level write
 * paths is visible to the approval fingerprint and the tier BEFORE it is saved into the option.
 */
function getOptions(revision) {
  if (revision?.options?.length) {
    const opts = revision.options.map(plain);
    if (isDoc(revision) && revision.optionSetActive) {
      const key = liveKey(revision);
      const i = opts.findIndex(o => o.key === key);
      if (i >= 0) {
        const live = pickOptionFields(revision);
        delete live.category; // the option keeps its own category
        opts[i] = { ...opts[i], ...live };
      }
    }
    return opts;
  }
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

/** Options printed on the proposal (P1: "Include in proposal"; an option without the flag is included). */
function proposalOptions(revision) {
  return getOptions(revision).filter(o => o.includeInProposal !== false);
}

/** Writes `source`'s option fields onto the revision's top-level fields. */
function writeLegacyMirror(revision, source) {
  for (const f of MIRRORED_FIELDS) revision[f] = clone(source[f]);
}

/** Copies the revision's top-level fields into option `key` (the stored array entry). */
function writeTopLevelInto(revision, key) {
  const opt = revision.options.find(o => o.key === key);
  if (!opt) return;
  for (const f of MIRRORED_FIELDS) opt[f] = clone(revision[f]);
  revision.markModified('options');
}

/**
 * P2: puts option `key`'s data on the top level IN MEMORY and records the view, so the next save
 * writes the top level back into that option (syncBeforeSave). No-op for the mirror option, for an
 * unknown key, or for a revision without an option set.
 */
function applyOptionView(revision, key) {
  if (!key || !revision?.optionSetActive || !revision.options?.length) return false;
  if (key === mirrorKey(revision)) return false;
  const opt = revision.options.find(o => o.key === key);
  if (!opt) return false;
  writeLegacyMirror(revision, plain(opt));
  revision.$locals.optionView = key;
  return true;
}

/** Model pre-save: the top level goes into the option it currently holds; the stored top level stays the mirror. */
function syncBeforeSave(revision) {
  if (!revision.optionSetActive || !revision.options?.length) return;
  const view = revision.$locals.optionView;
  const mirror = mirrorKey(revision);
  if (view && view !== mirror && revision.options.some(o => o.key === view)) {
    writeTopLevelInto(revision, view);
    writeLegacyMirror(revision, plain(revision.options.find(o => o.key === mirror)));
    revision.$locals.restoreView = view;
  } else {
    writeTopLevelInto(revision, mirror);
  }
}

/** Model post-save: back to the edited option in memory (the response shows what was edited). */
function restoreAfterSave(revision) {
  const view = revision.$locals.restoreView;
  if (!view) return;
  delete revision.$locals.restoreView;
  const opt = revision.options.find(o => o.key === view);
  if (opt) writeLegacyMirror(revision, plain(opt));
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
  const from = getOptions(revision).find(o => o.key === fromKey);
  if (!from) throw new ApiError(`Option ${fromKey} not found on this revision.`, 404);
  const copy = { ...clone(pickOptionFields(from)), key: toKey, name: (name || '').trim() || DEFAULT_NAMES[toKey] || toKey, isRecommended: false, includeInProposal: true };
  revision.options.push(copy);
  revision.options.sort((a, b) => a.key.localeCompare(b.key));
  revision.markModified('options');
  return copy;
}

/** P5: exactly one option is Recommended; marking one un-marks every other. The Recommended option is always in the proposal. */
function setRecommended(revision, key) {
  if (!revision.options?.length) throw new ApiError('This revision has no option set yet.', 400);
  if (!revision.options.some(o => o.key === key)) throw new ApiError(`Option ${key} not found on this revision.`, 404);
  revision.options.forEach(o => {
    o.isRecommended = o.key === key;
    if (o.key === key) o.includeInProposal = true;
  });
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
 * P1: ticks / unticks an option for the proposal. At least one option stays included, and the
 * Recommended option (highlighted in the comparison) can not be left out.
 */
function setIncludeInProposal(revision, key, include) {
  const opt = revision.options?.find(o => o.key === key);
  if (!opt) throw new ApiError(`Option ${key} not found on this revision.`, 404);
  if (!include) {
    if (opt.isRecommended) throw new ApiError(`Option ${key} (${opt.name}) is the Recommended option - it is always in the proposal. Set another option as Recommended first.`, 400);
    const others = revision.options.filter(o => o.key !== key && o.includeInProposal !== false);
    if (!others.length) throw new ApiError('At least one option must be included in the proposal.', 400);
  }
  opt.includeInProposal = !!include;
  revision.markModified('options');
}

/**
 * Writes a `computeAndSave`-shaped result into one option slot (creating the option set from the
 * legacy fields first if this is the revision's first-ever option-scoped write). When `key` is the
 * option the top level currently holds (the mirror, or the viewed option), the top level is written
 * too - the pre-save hook then files it where it belongs.
 */
function applyOptionResult(revision, key, computed) {
  startOptionSet(revision);
  let opt = revision.options.find(o => o.key === key);
  if (!opt) {
    if (revision.options.length >= 3) throw new ApiError('A revision can hold at most 3 options (A, B, C).', 400);
    opt = { key, name: DEFAULT_NAMES[key] || key, isRecommended: revision.options.length === 0, includeInProposal: true };
    revision.options.push(opt);
    opt = revision.options[revision.options.length - 1];
  }
  for (const f of OPTION_FIELDS) if (computed[f] !== undefined) opt[f] = computed[f];
  revision.markModified('options');
  if (key === liveKey(revision)) writeLegacyMirror(revision, { ...pickOptionFields(revision), ...computed });
  return opt;
}

/**
 * P3: removes one option. Blocked for the Recommended option, the option the customer accepted
 * (`acceptedKey` - CommercialProject.selectedOptionKey) and the last option. Removing the mirror
 * option re-points the stored top level to the new mirror.
 */
function removeOption(revision, key, { acceptedKey = null } = {}) {
  if (!revision.options?.length) throw new ApiError('This revision has no option set.', 400);
  const idx = revision.options.findIndex(o => o.key === key);
  if (idx === -1) throw new ApiError(`Option ${key} not found on this revision.`, 404);
  const opt = revision.options[idx];
  if (revision.options.length <= 1) throw new ApiError('A revision must keep at least one option - the last option can not be removed.', 400);
  if (opt.isRecommended) throw new ApiError(`Option ${key} (${opt.name}) is the Recommended option and can not be removed. Set another option as Recommended first.`, 400);
  if (acceptedKey && acceptedKey === key) throw new ApiError(`Option ${key} (${opt.name}) is the option the customer accepted and can not be removed.`, 400);
  const wasMirror = key === mirrorKey(revision);
  // The top level may hold this option (mirror or view): put the surviving mirror back on it first.
  revision.options.splice(idx, 1);
  if (!revision.options.some(o => o.includeInProposal !== false)) revision.options[0].includeInProposal = true;
  if (wasMirror || (isDoc(revision) && revision.$locals.optionView === key)) {
    if (isDoc(revision)) delete revision.$locals.optionView;
    writeLegacyMirror(revision, plain(revision.options.find(o => o.key === mirrorKey(revision))));
  }
  revision.markModified('options');
}

/**
 * P4: an option's capacity - the design kWp and, for a battery system, the battery kWh - from the
 * option's OWN data (pricing.designKwp, else the engineering result/input), never the revision's.
 * Not money: shown to every role that sees the option.
 */
function optionCapacity(option) {
  const o = plain(option) || {};
  const er = o.engineeringResult || {};
  const ei = o.engineeringInput || {};
  const num = v => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
  const designKwp = num(o.pricing?.designKwp) ?? num(er.designKwp) ?? num(er.pv?.kWp) ?? num(er.pv?.selectedCapacityKwp) ?? num(er.installedKwp) ?? num(ei.kWp) ?? null;
  const batteryLine = (o.boqLines || []).find(l => /batter/i.test(l.component || ''));
  // Off-Grid: usable / nameplate capacity; Hybrid: the installed bank (voltage x Ah x qty).
  // A battery that is only optional or excluded is not part of the offered system.
  const batteryKwh = batteryLine && !inBase(batteryLine) ? null : num(er.battery?.usableCapacityKwh) ?? num(er.battery?.nameplateCapacityKwh) ?? num(er.battery?.totalKwh)
    ?? (batteryLine && num(batteryLine.unitCapacityKwh) ? num(batteryLine.qty * batteryLine.unitCapacityKwh) : null);
  return { designKwp: designKwp != null ? Math.round(designKwp * 100) / 100 : null, batteryKwh: batteryKwh != null ? Math.round(batteryKwh * 100) / 100 : null };
}

module.exports = {
  OPTION_FIELDS, MIRRORED_FIELDS, OPTION_KEYS, DEFAULT_NAMES,
  getOptions, getOption, recommendedOption, proposalOptions, startOptionSet, duplicateOption, setRecommended, renameOption,
  setIncludeInProposal, applyOptionResult, removeOption, synthesizeOptionA, pickOptionFields, optionCapacity,
  mirrorKey, liveKey, setAcceptedOption, applyOptionView, syncBeforeSave, restoreAfterSave, writeLegacyMirror,
  runInOptionScope, currentOptionKey,
};
