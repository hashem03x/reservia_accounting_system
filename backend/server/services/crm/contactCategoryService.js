'use strict';

const ApiError = require('../../utils/apiError');
const ContactCategory = require('../../models/crm/contactCategoryModel');
const { DEFAULT_CONTACT_CATEGORIES } = require('../../utils/crm/contactConstants');

// services/accounting/currencyService.js's own local convention (no shared util for this in the
// codebase) - escapes a free-text string for safe use inside a `new RegExp(...)`.
const escapeRegExp = value => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Reservia CRM Contacts tab - the admin-editable category list (Developer Request section 1:
// "Category... (editable list)"). `ensureSeeded` self-heals an empty collection (first-ever read in
// a fresh/production database) with the request's own 9 categories, so this feature never needs a
// one-off seed SCRIPT run against the live database (this codebase's .env points at a live Atlas
// instance - see the repo's own CLAUDE.md note - so "run a seed script" is not an option here; a
// plain, idempotent upsert on first read is).
async function ensureSeeded(userId = null) {
  const count = await ContactCategory.countDocuments({});
  if (count > 0) return;
  await ContactCategory.insertMany(
    DEFAULT_CONTACT_CATEGORIES.map(c => ({ ...c, system: true, createdBy: userId })),
    { ordered: false }
  ).catch(err => {
    // A concurrent request already seeded it (race on first use) - the unique index on `key`
    // rejects the duplicates; that is success, not a failure to surface.
    if (err?.code !== 11000) throw err;
  });
}

/** Every category, active first then inactive, in their configured display order. */
async function listCategories({ includeInactive = true } = {}) {
  await ensureSeeded();
  const filter = includeInactive ? {} : { active: true };
  return ContactCategory.find(filter).sort({ active: -1, order: 1, labelEn: 1 }).lean();
}

/** The live set of category keys a contact may currently be filed under (active only). */
async function activeCategoryKeys() {
  const rows = await listCategories({ includeInactive: false });
  return new Set(rows.map(r => r.key));
}

/** Resolves free text (a key or either label, case-insensitive) to a category's canonical key, or null. */
async function resolveCategoryKey(value) {
  if (!value) return null;
  const rows = await listCategories();
  const want = String(value).trim().toLowerCase();
  const hit = rows.find(r => r.key === want || r.labelEn.toLowerCase() === want || (r.labelAr && r.labelAr === String(value).trim()));
  return hit ? hit.key : null;
}

/** Throws ApiError(409) if another category (active OR inactive - retired categories are never
 * deleted, so their name is still "taken") already uses this exact name, case-insensitively. Catches
 * the case the `key` collision check below cannot: two labels that are textually different enough to
 * derive different keys (e.g. punctuation differences) but would still show the SAME name to users. */
async function assertNoDuplicateLabel(labelEn, { excludeId = null } = {}) {
  const filter = { labelEn: new RegExp(`^${escapeRegExp(labelEn)}$`, 'i') };
  if (excludeId) filter._id = { $ne: excludeId };
  const dup = await ContactCategory.findOne(filter);
  if (dup) throw new ApiError('A category with this name already exists.', 409);
}

async function createCategory(input, { userId = null } = {}) {
  await ensureSeeded();
  const labelEn = String(input.labelEn || '').trim();
  if (!labelEn) throw new ApiError('A category name (English) is required.', 400);
  await assertNoDuplicateLabel(labelEn);
  const key = String(input.key || labelEn)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
  if (!key) throw new ApiError('Could not derive a key from this category name - try a simpler name.', 400);
  const existing = await ContactCategory.findOne({ key });
  if (existing) throw new ApiError('A category with this key already exists.', 409);
  const maxOrder = await ContactCategory.findOne().sort({ order: -1 }).select('order').lean();
  return ContactCategory.create({
    key,
    labelEn,
    labelAr: input.labelAr ? String(input.labelAr).trim() : null,
    order: (maxOrder?.order || 0) + 1,
    active: true,
    system: false,
    createdBy: userId,
  });
}

async function updateCategory(id, input) {
  const category = await ContactCategory.findById(id);
  if (!category) throw new ApiError('Category not found.', 404);
  if (input.labelEn !== undefined) {
    const labelEn = String(input.labelEn).trim();
    if (!labelEn) throw new ApiError('A category name (English) is required.', 400);
    if (labelEn.toLowerCase() !== category.labelEn.toLowerCase()) await assertNoDuplicateLabel(labelEn, { excludeId: category._id });
    category.labelEn = labelEn;
  }
  if (input.labelAr !== undefined) category.labelAr = input.labelAr ? String(input.labelAr).trim() : null;
  if (input.order !== undefined) category.order = Number(input.order) || 0;
  // A system default may be deactivated (hidden from new/edited contacts) but never reactivated-off
  // its own seed identity - `system` itself is never settable through this path.
  if (input.active !== undefined) category.active = !!input.active;
  await category.save();
  return category;
}

module.exports = { ensureSeeded, listCategories, activeCategoryKeys, resolveCategoryKey, createCategory, updateCategory };
