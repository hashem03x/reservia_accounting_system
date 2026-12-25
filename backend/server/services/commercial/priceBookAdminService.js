'use strict';

const mongoose = require('mongoose');
const ApiError = require('../../utils/apiError');
const MaterialItem = require('../../models/commercial/materialItemModel');
const CommercialRevision = require('../../models/commercial/commercialRevisionModel');
const auditService = require('../system/auditService');
const { ENGINE_SPECS, missingSpecs, completeSpecs, cleanSpecPatch } = require('../../utils/commercial/engineSpecs');
const { EQUIVALENT_CATEGORIES, ratingOf, isApprovable, fromManualLine, approvalGated } = require('../../utils/commercial/itemRating');
const { canonicalMaterialKey } = require('../../utils/commercial/materialKey');
const { assertCanAccessEnginePage } = require('../../utils/commercial/dealEnginePermissions');

// Price Book A4 (30 Nov 2026) administration: the merge tool, "Approved for pricing" and the bulk
// technical-data upload. MD-only actions check the Commercial MD role from the DB-loaded memberships
// (req.commercialRoles); every change is written to the audit log with user, time, old and new value.

const INPUT_ITEM_KEYS = ['moduleKey', 'batteryKey', 'inverterKey', 'pvModuleKey', 'hybridInverterKey', 'pumpKey', 'motorKey'];

function assertMd(roles, what) {
  if (!(roles || []).includes('md')) throw new ApiError(`Only the MD can ${what}.`, 403);
}
const actorOf = user => (user ? { _id: user._id, name: user.name, email: user.email } : null);
const brief = it => ({ key: it.key, category: it.category, brand: it.brand, model: it.model, spec: it.spec, status: it.status, supplierPrices: (it.supplierPrices || []).length });

/* ------------------------------------------------------------------ merge tool */

/**
 * Keeps one item and merges the others into it: every supplier price moves to the kept item (per
 * supplier the most recently checked one wins), price history and missing technical data are
 * carried over, the merged items are archived with `mergedInto` (lookups follow it, so historical
 * revisions still resolve), and the OPEN revisions' references (BOQ lines, engineering selections)
 * move to the kept item - a Won or superseded revision is never rewritten.
 */
async function mergeItems({ keepId, mergeIds } = {}, { user, roles }) {
  assertMd(roles, 'merge Price Book items');
  const ids = [...new Set((mergeIds || []).map(String))];
  if (!mongoose.isValidObjectId(keepId) || !ids.length || ids.some(id => !mongoose.isValidObjectId(id))) throw new ApiError('Choose the item to keep and at least one item to merge into it.', 400);
  if (ids.includes(String(keepId))) throw new ApiError('The kept item can not also be merged.', 400);
  if (ids.length > 50) throw new ApiError('Merge at most 50 items at a time.', 400);
  const keep = await MaterialItem.findOne({ _id: keepId, archived: false });
  if (!keep) throw new ApiError('The item to keep was not found (or is archived).', 404);
  const others = await MaterialItem.find({ _id: { $in: ids }, archived: false });
  if (others.length !== ids.length) throw new ApiError('Some of the items to merge were not found (or are already archived).', 404);
  const otherCategory = others.find(o => o.category !== keep.category);
  if (otherCategory) throw new ApiError(`"${otherCategory.brand} ${otherCategory.model}" is a ${otherCategory.category}, not a ${keep.category} - only items of one category are merged.`, 400);

  const before = { kept: brief(keep.toObject()), merged: others.map(o => brief(o.toObject())) };
  const bySupplier = new Map((keep.supplierPrices || []).map(sp => [String(sp.supplier), sp.toObject ? sp.toObject() : sp]));
  for (const o of others) {
    for (const raw of o.supplierPrices || []) {
      const sp = raw.toObject ? raw.toObject() : raw;
      const cur = bySupplier.get(String(sp.supplier));
      if (!cur || new Date(sp.checkedAt || 0) > new Date(cur.checkedAt || 0)) bySupplier.set(String(sp.supplier), sp);
    }
    for (const h of o.priceHistory || []) keep.priceHistory.push(h.toObject ? h.toObject() : h);
    for (const [k, v] of Object.entries(o.attrs || {})) if (keep.attrs == null || keep.attrs[k] == null) keep.attrs = { ...(keep.attrs || {}), [k]: v };
    if (!keep.erpProduct && o.erpProduct) keep.erpProduct = o.erpProduct._id || o.erpProduct;
    if (!keep.approvedForPricing && o.approvedForPricing) keep.approvedForPricing = o.approvedForPricing;
  }
  keep.supplierPrices = [...bySupplier.values()];
  keep.priceHistory.sort((a, b) => new Date(a.effectiveDate) - new Date(b.effectiveDate));
  if (keep.status === 'PLACEHOLDER' && !approvalGated(keep) && completeSpecs(keep.category, keep.attrs)) keep.status = 'Available';
  keep.markModified('attrs');
  await keep.save();

  const now = new Date();
  await MaterialItem.updateMany({ _id: { $in: others.map(o => o._id) } }, { $set: { archived: true, archivedAt: now, archivedBy: user?._id || null, mergedInto: keep.key, mergedAt: now, mergedBy: user?._id || null } });

  // Open revisions: move their references to the kept item (and flag them - prices may differ).
  const mergedKeys = others.map(o => o.key);
  const or = [{ 'boqLines.materialItemKey': { $in: mergedKeys } }, ...INPUT_ITEM_KEYS.map(f => ({ [`engineeringInput.${f}`]: { $in: mergedKeys } }))];
  const revisions = await CommercialRevision.find({ isCurrent: true, $or: or }).populate({ path: 'project', select: 'outcome' }).select('boqLines engineeringInput project priceChangedItems').lean();
  let updated = 0;
  for (const r of revisions) {
    if (r.project && r.project.outcome === 'Won') continue;
    const boqLines = (r.boqLines || []).map(l => (mergedKeys.includes(l.materialItemKey) ? { ...l, materialItemKey: keep.key } : l));
    const engineeringInput = { ...(r.engineeringInput || {}) };
    for (const f of INPUT_ITEM_KEYS) if (mergedKeys.includes(engineeringInput[f])) engineeringInput[f] = keep.key;
    // eslint-disable-next-line no-await-in-loop
    await CommercialRevision.updateOne({ _id: r._id }, { $set: { boqLines, engineeringInput, priceChangedSinceCalculation: true }, $addToSet: { priceChangedItems: keep.key } });
    updated += 1;
  }
  await auditService.record({ user: actorOf(user), role: 'md', module: 'COMMERCIAL', entity: 'MaterialItem', entityId: keep._id, entityLabel: keep.key, action: 'material.merge', before, after: { kept: brief(keep.toObject()), mergedInto: keep.key, revisionsUpdated: updated } });
  return { kept: keep, merged: mergedKeys, revisionsUpdated: updated };
}

/* ------------------------------------------------------------------ approved for pricing */

function approvalProblem(item) {
  if (!isApprovable(item)) {
    return `"${item.brand} ${item.model}" is a ${item.category} - "Approved for pricing" is not allowed for PV modules, inverters, batteries or AC cable; those need full technical data.`;
  }
  if (EQUIVALENT_CATEGORIES.includes(item.category) && ratingOf(item) === null) {
    return `"${item.brand} ${item.model}" has no rated value (e.g. 200 A) - enter it first; it is the minimum data a BOQ line is matched on.`;
  }
  return null;
}

/** MD sets or clears "Approved for pricing" on one item. */
async function setItemApproval(itemId, approved, { user, roles }) {
  assertMd(roles, 'set "Approved for pricing"');
  if (!mongoose.isValidObjectId(itemId)) throw new ApiError('Invalid item id.', 400);
  const item = await MaterialItem.findOne({ _id: itemId, archived: false }).lean();
  if (!item) throw new ApiError('Price Book item not found.', 404);
  if (approved) {
    const problem = approvalProblem(item);
    if (problem) throw new ApiError(problem, 400);
  }
  const value = approved ? { at: new Date(), by: user?._id || null, byName: user?.name || null, upload: null } : null;
  // A saved manual line of a category with no technical data has nothing else to wait for.
  const status = fromManualLine(item) && !ENGINE_SPECS[item.category] ? { status: approved ? 'Available' : 'PLACEHOLDER' } : {};
  await MaterialItem.updateOne({ _id: item._id }, { $set: { approvedForPricing: value, ...status } });
  await auditService.record({ user: actorOf(user), role: 'md', module: 'COMMERCIAL', entity: 'MaterialItem', entityId: item._id, entityLabel: item.key, action: approved ? 'material.approvedForPricing.set' : 'material.approvedForPricing.clear', before: { approvedForPricing: item.approvedForPricing || null }, after: { approvedForPricing: value } });
  return MaterialItem.findById(item._id);
}

/** MD sets "Approved for pricing" on every item a confirmed upload wrote - refused if any is not allowed. */
async function approveUploadForPricing(uploadId, { user, roles }) {
  assertMd(roles, 'set "Approved for pricing"');
  // eslint-disable-next-line global-require
  const Upload = require('../../models/commercial/priceListUploadModel');
  if (!mongoose.isValidObjectId(uploadId)) throw new ApiError('Invalid upload id.', 400);
  const upload = await Upload.findById(uploadId);
  if (!upload) throw new ApiError('Upload not found.', 404);
  if (upload.status !== 'confirmed') throw new ApiError('Only a confirmed upload can be approved for pricing.', 400);
  const items = await MaterialItem.find({ _id: { $in: upload.changes.map(c => c.item) }, archived: false }).lean();
  const problems = items.map(approvalProblem).filter(Boolean);
  if (problems.length) {
    throw new ApiError(`This upload can not be approved for pricing: ${problems.slice(0, 5).join(' ')}${problems.length > 5 ? ` (and ${problems.length - 5} more)` : ''}`, 400, { problems });
  }
  const value = { at: new Date(), by: user?._id || null, byName: user?.name || null, upload: upload._id };
  await MaterialItem.updateMany({ _id: { $in: items.map(i => i._id) } }, { $set: { approvedForPricing: value } });
  upload.approvedForPricing = { at: value.at, by: value.by, byName: value.byName, items: items.length };
  await upload.save();
  await auditService.record({ user: actorOf(user), role: 'md', module: 'COMMERCIAL', entity: 'PriceListUpload', entityId: upload._id, entityLabel: upload.fileName, action: 'upload.approvedForPricing', before: null, after: { items: items.map(i => i.key) } });
  // eslint-disable-next-line global-require
  const { flagOpenRevisions } = require('./priceListUploadService');
  await flagOpenRevisions(items.map(i => ({ key: i.key, model: i.model })));
  return upload;
}

/* ------------------------------------------------------------------ technical data */

const hnorm = h => String(h ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');

/** The spec field a column header names for a category (by key, label, or "label (unit)"), or null. */
function specFieldForHeader(category, header) {
  const h = hnorm(header);
  if (!h) return null;
  return (ENGINE_SPECS[category] || []).find(f => [f.key, f.label, `${f.label} ${f.unit || ''}`, `${f.label} (${f.unit || ''})`].some(c => hnorm(c) === h)) || null;
}

/** Technical data on one file row, for its category: { attrs, unknown } (unknown = columns no field matched). */
function techDataFromRow(category, row, ignoredHeaders = []) {
  const attrs = {};
  for (const [header, value] of Object.entries(row || {})) {
    if (ignoredHeaders.includes(header)) continue;
    if (value === undefined || value === null || String(value).trim() === '') continue;
    const field = specFieldForHeader(category, header);
    if (field) attrs[field.key] = value;
  }
  return attrs;
}

/**
 * Bulk technical-data upload for existing items: a file with a Key column (or Brand, Model, Spec)
 * and one column per technical field (key, label or "label (unit)"). `apply` false = preview only.
 * Values are checked like the Edit dialog; a PLACEHOLDER item whose required data becomes complete
 * becomes Available.
 */
async function importTechnicalData({ rows }, { user, roles, apply = false }) {
  assertCanAccessEnginePage(roles, 'materials', 'edit');
  if (!Array.isArray(rows) || !rows.length) throw new ApiError('The file has no rows.', 400);
  if (rows.length > 2000) throw new ApiError('At most 2000 rows per technical-data upload.', 400);
  const pick = (row, names) => {
    const h = Object.keys(row).find(k => names.includes(hnorm(k)));
    return h ? String(row[h] ?? '').trim() : '';
  };
  const out = [];
  for (const [i, row] of rows.entries()) {
    const key = pick(row, ['key', 'pricebookkey', 'itemkey']);
    const brand = pick(row, ['brand']);
    const model = pick(row, ['model']);
    const spec = pick(row, ['spec', 'specification']);
    // eslint-disable-next-line no-await-in-loop
    const item = key
      ? await MaterialItem.findOne({ $or: [{ key }, { keyNorm: canonicalMaterialKey({ brand: key.split('|')[0] || '', model: key.split('|')[1] || '', spec: key.split('|')[2] || '' }) }], archived: false })
      : brand && model
        ? await MaterialItem.findOne({ keyNorm: canonicalMaterialKey({ brand, model, spec }), archived: false })
        : null;
    if (!item) {
      out.push({ rowNo: i + 2, key: key || `${brand} | ${model} | ${spec}`, status: 'Error', errors: ['No Price Book item with this key (or brand + model + spec).'] });
      continue;
    }
    const raw = techDataFromRow(item.category, row, []);
    if (!Object.keys(raw).length) {
      out.push({ rowNo: i + 2, key: item.key, category: item.category, status: 'Unchanged', errors: [], changes: {} });
      continue;
    }
    const { attrs, errors } = cleanSpecPatch(item.category, raw);
    const changes = {};
    for (const [k, v] of Object.entries(attrs)) if ((item.attrs || {})[k] !== v) changes[k] = { from: (item.attrs || {})[k] ?? null, to: v };
    const nextAttrs = { ...(item.attrs || {}), ...attrs };
    const becomesAvailable = item.status === 'PLACEHOLDER' && !approvalGated(item) && completeSpecs(item.category, nextAttrs);
    out.push({ rowNo: i + 2, key: item.key, category: item.category, status: errors.length ? 'Error' : Object.keys(changes).length ? 'Update' : 'Unchanged', errors, changes, becomesAvailable, missingAfter: missingSpecs(item.category, nextAttrs) });
    if (apply && !errors.length && Object.keys(changes).length) {
      item.attrs = nextAttrs;
      if (becomesAvailable) item.status = 'Available';
      item.markModified('attrs');
      // eslint-disable-next-line no-await-in-loop
      await item.save();
    }
  }
  const summary = out.reduce((s, r) => ({ ...s, [r.status]: (s[r.status] || 0) + 1 }), { total: out.length });
  if (apply && summary.Update) {
    await auditService.record({ user: actorOf(user), role: (roles || [])[0] || null, module: 'COMMERCIAL', entity: 'MaterialItem', entityId: null, entityLabel: 'technical data upload', action: 'material.technicalData.import', before: null, after: { updated: out.filter(r => r.status === 'Update').map(r => ({ key: r.key, changes: r.changes })) } });
  }
  return { rows: out, summary, applied: !!apply };
}

module.exports = { mergeItems, setItemApproval, approveUploadForPricing, importTechnicalData, specFieldForHeader, techDataFromRow, approvalProblem };
