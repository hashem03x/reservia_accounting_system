const asyncHandler = require('express-async-handler');
const ApiError = require('../../utils/apiError');
const apiResponse = require('../../utils/apiResponse');
const registry = require('../../utils/commercial/categoryRegistry');
const Category = require('../../models/commercial/commercialCategoryModel');
const CommercialProject = require('../../models/commercial/commercialProjectModel');
const { Audit } = require('../../models/commercial/pricingConfigModel');

// DE-CR-CAT-01 Rev 03, C-02 - the category settings. Versionless: every save is one row of the
// pricing configuration audit log under its own configKey.

const AUDIT_KEY = 'categories';
const TEXT_FIELDS = { nameAr: 60, sizeLabelEn: 80, sizeLabelAr: 80, sizeUnit: 20 };
// The calculation behind a built-in category is code; a later category has none.
const CODE_BOUND = ['sizeKind', 'inputForm', 'boqTemplate', 'proposalTemplate'];
const CUSTOM_CHOICES = { sizeKind: ['lights', 'litres_per_day', 'number'], inputForm: ['none', 'lighting', 'water_heating'], boqTemplate: ['generic', 'lighting', 'water_heating'], proposalTemplate: ['generic', 'lighting', 'water_heating'] };
// Issued to another kind of number: O&M contracts, and lighting projects numbered before the rename.
const RESERVED_PREFIXES = { OMS: 'O&M contracts', STL: 'projects already numbered as Street Lighting' };

const isBuiltIn = name => registry.BUILT_IN.some(c => c.name === name);
const inUse = name => CommercialProject.exists({ category: { $in: registry.namesFor(name) } });
const lower = s => String(s).trim().toLowerCase();

function assertNameFree(name, self = null) {
  const clash = registry.list().find(c => c.name !== self && [c.name, ...(c.aliases || [])].some(n => lower(n) === lower(name)));
  if (clash) throw new ApiError(`A category named "${name}" already exists.`, 400);
}

function reasonOf(body) {
  const note = String(body?.note || '').trim().slice(0, 500);
  if (!note) throw new ApiError('A reason is required to save a category.', 400);
  return note;
}

function cleanName(v) {
  const name = String(v || '').trim();
  if (!name || name.length > 60 || /[/\\$]/.test(name)) throw new ApiError('Give the category a name of at most 60 characters, without / \\ or $.', 400);
  return name;
}

/** The changed settings of `body` against the category `current`; blank text is left as it is. */
function cleanPatch(body, current, builtIn) {
  const out = {};
  for (const [k, max] of Object.entries(TEXT_FIELDS)) {
    if (body[k] === undefined) continue;
    const v = String(body[k] ?? '').trim().slice(0, max);
    if (v && v !== current[k]) out[k] = v;
  }
  if (body.codePrefix !== undefined) {
    const prefix = String(body.codePrefix).trim().toUpperCase();
    if (!/^[A-Z]{2,4}$/.test(prefix)) throw new ApiError('The code prefix is 2 to 4 letters (A to Z).', 400);
    if (prefix !== current.codePrefix) {
      const clash = registry.list().find(c => c.name !== current.name && c.codePrefix === prefix);
      if (clash) throw new ApiError(`The prefix ${prefix} is already used by ${clash.name}.`, 400);
      if (RESERVED_PREFIXES[prefix]) throw new ApiError(`The prefix ${prefix} is kept for ${RESERVED_PREFIXES[prefix]}.`, 400);
      out.codePrefix = prefix;
    }
  }
  for (const k of CODE_BOUND) {
    if (body[k] === undefined || body[k] === current[k]) continue;
    if (builtIn) throw new ApiError(`The form and templates of ${current.name} are part of its calculation and can not be changed.`, 400);
    if (!CUSTOM_CHOICES[k].includes(body[k])) throw new ApiError(`${k} must be one of: ${CUSTOM_CHOICES[k].join(', ')}.`, 400);
    out[k] = body[k];
  }
  for (const k of ['targetGpPct', 'gpFloorPct']) {
    if (body[k] === undefined || body[k] === null || body[k] === '') continue;
    const v = Number(body[k]);
    if (!(v >= 0 && v <= 0.9)) throw new ApiError('A GP percentage is a fraction between 0 and 0.9.', 400);
    if (v !== current[k]) out[k] = v;
  }
  if ((out.gpFloorPct ?? current.gpFloorPct) > (out.targetGpPct ?? current.targetGpPct)) throw new ApiError('The floor GP can not be above the target GP.', 400);
  if (body.minYearlyOmFeeEgp !== undefined) {
    const blank = body.minYearlyOmFeeEgp === null || body.minYearlyOmFeeEgp === '';
    const v = blank ? null : Number(body.minYearlyOmFeeEgp);
    if (!blank && !(v > 0 && v <= 1e9)) throw new ApiError('The minimum yearly O&M fee is an amount above 0, or blank until it is set.', 400);
    if (v !== current.minYearlyOmFeeEgp) out.minYearlyOmFeeEgp = v;
  }
  if (body.active !== undefined && (body.active === true) !== (current.active !== false)) out.active = body.active === true;
  return out;
}

async function record(req, note, before, after) {
  const version = (await Audit.countDocuments({ configKey: AUDIT_KEY })) + 1;
  await Audit.create({ configKey: AUDIT_KEY, version, before, after, note, changedBy: req.user._id, changedByName: req.user.name || null });
}

async function view() {
  await registry.load({ force: true });
  const categories = await Promise.all(registry.list().map(async c => ({ ...c, builtIn: isBuiltIn(c.name), inUse: !!(await inUse(c.name)) })));
  const history = await Audit.find({ configKey: AUDIT_KEY }).sort({ version: -1 }).limit(20).lean();
  return { categories, history };
}

exports.list = asyncHandler(async (req, res) => {
  res.status(200).json(apiResponse('Categories', true, await view()));
});

exports.create = asyncHandler(async (req, res) => {
  const note = reasonOf(req.body);
  await registry.load({ force: true });
  const name = cleanName(req.body.name);
  assertNameFree(name);
  if (!req.body.codePrefix) throw new ApiError('A new category needs a code prefix.', 400);
  const base = registry.merge([{ name }]).find(c => c.name === name);
  const set = { ...cleanPatch(req.body, base, false), order: 100, updatedBy: req.user._id, updatedByName: req.user.name || null };
  await Category.create({ name, ...set });
  await record(req, note, null, { name, ...set });
  res.status(201).json(apiResponse('Category added.', true, await view()));
});

exports.update = asyncHandler(async (req, res) => {
  const note = reasonOf(req.body);
  await registry.load({ force: true });
  const current = registry.list().find(c => c.name === req.params.name);
  if (!current) throw new ApiError('Category not found.', 404);
  const builtIn = isBuiltIn(current.name);
  const patch = cleanPatch(req.body, current, builtIn);
  if (req.body.name !== undefined && String(req.body.name).trim() !== current.name) {
    const name = cleanName(req.body.name);
    if (builtIn || (await inUse(current.name))) {
      throw new ApiError(`${current.name} ${builtIn ? 'is a built-in category' : 'is in use'} and keeps its name. Change its Arabic name or its size label instead.`, 400);
    }
    assertNameFree(name, current.name);
    patch.name = name;
  }
  if (Object.keys(patch).length) {
    const before = Object.fromEntries(Object.keys(patch).map(k => [k, current[k] ?? null]));
    await Category.updateOne(
      { name: current.name },
      { $set: { ...patch, updatedBy: req.user._id, updatedByName: req.user.name || null } },
      { upsert: true, runValidators: true }
    );
    await record(req, note, { name: current.name, ...before }, { name: current.name, ...patch });
  }
  res.status(200).json(apiResponse('Category saved. Numbers already issued stay as they are.', true, await view()));
});
