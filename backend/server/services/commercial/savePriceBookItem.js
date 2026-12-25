'use strict';

// DE-CR-CAT-01 Rev 03, B-09 - "Save to Price Book" on a manual BOQ line. A new item waits for
// approval (utils/commercial/itemRating.js#waitingApproval); an existing brand + model is never
// duplicated - its price is updated only when asked.

const ApiError = require('../../utils/apiError');
const MaterialItem = require('../../models/commercial/materialItemModel');
const Supplier = require('../../models/commercial/supplierModel');
const auditService = require('../system/auditService');
const { flagOpenRevisions } = require('./priceListUploadService');
const { normalizeUnit } = require('./supplierPricing');
const { ENGINE_SPECS } = require('../../utils/commercial/engineSpecs');
const { MANUAL_LINE_SOURCE, waitingApproval } = require('../../utils/commercial/itemRating');
const { canonicalizePart } = require('../../utils/commercial/materialKey');
const { assertCanAccessEnginePage, assertCanSeeCosts } = require('../../utils/commercial/dealEnginePermissions');

const OWN_WORK = 'Reservia own work';
const SECTION_CATEGORY = { lights: 'Solar Light', poles: 'Pole and Bracket', safety: 'Hot Water Part', pipework: 'Hot Water Part' };
const TEMPLATE_CATEGORY = { 'WB-03': 'Solar Water Heater', 'WB-04': 'Solar Collector', 'WB-06': 'Hot Water Part' };
const round2 = n => Math.round(n * 100) / 100;

/** `unitPrice` on a line is already ex-VAT; a line carrying only the typed cost is converted here. */
function priceExVat(line, vatPct) {
  if (typeof line.unitPrice === 'number' && line.unitPrice > 0) return round2(line.unitPrice);
  const typed = Number(line.typedUnitCost);
  if (!(typed > 0)) return null;
  const vat = Number(vatPct) > 0 ? Number(vatPct) : 0;
  if (line.vatBasis === 'incl' && !vat) throw new ApiError('The VAT rate is needed to store this price without VAT.', 400);
  return round2(line.vatBasis === 'incl' ? typed / (1 + vat) : typed);
}

/** The line's own category when it names a Price Book category, else by its template line or section. */
async function categoryFor(line) {
  const given = String(line.costGroup || '').trim();
  if (given && given.toLowerCase() !== 'manual') {
    const known = [...new Set([...Object.keys(ENGINE_SPECS), ...(await MaterialItem.distinct('category', { archived: false }))])];
    const match = known.find(c => c.toLowerCase() === given.toLowerCase());
    if (match) return match;
  }
  return TEMPLATE_CATEGORY[line.templateCode] || SECTION_CATEGORY[line.section] || (given && given.toLowerCase() !== 'manual' ? given : 'Other');
}

async function findSupplier(line) {
  if (line.ownWork || !line.supplierNameTyped) return null;
  const wanted = canonicalizePart(line.supplierNameTyped);
  const all = await Supplier.find({ status: { $ne: 'Removed' } }).select('code legalName tradeName status').lean();
  return all.find(s => [s.legalName, s.tradeName, s.code].some(n => n && canonicalizePart(n) === wanted)) || null;
}

const supplierEntry = (supplier, price, line) => ({
  supplier: supplier._id, supplierCode: supplier.code, unitPrice: price, currency: 'EGP', checkedAt: line.quoteDate || new Date(),
  validUntil: line.quoteValidUntil || null, sourceFile: MANUAL_LINE_SOURCE, unit: normalizeUnit(line.unit),
});

const shape = item => {
  const m = item.toObject ? item.toObject() : item;
  return { ...m, waitingApproval: waitingApproval(m) };
};

/**
 * @param {object} line - the revision's manual line
 * @param {number} vatPct - VAT as a fraction (0.14)
 * @returns {{ status: 'created'|'exists'|'updated', item }}
 */
async function saveManualLineToPriceBook({ line: input, vatPct, updateExisting = false, user, roles } = {}) {
  assertCanAccessEnginePage(roles, 'materials', 'edit');
  assertCanSeeCosts(roles, 'Price Book prices');
  const line = input && input.toObject ? input.toObject() : input;
  if (!line) throw new ApiError('Manual line not found.', 404);

  if (line.materialItemKey) {
    const linked = await MaterialItem.findOne({ key: line.materialItemKey, archived: false });
    if (linked) return { status: 'exists', item: shape(linked) };
  }
  const words = String(line.brandModel || '').trim().split(/\s+/).filter(Boolean);
  if (words.length < 2) throw new ApiError('Enter the brand and model on the line first (for example "Brand Model-100").', 400);
  const price = priceExVat(line, vatPct);
  if (price === null) throw new ApiError('Enter the unit cost on the line first - a Price Book item needs a price.', 400);
  const unit = normalizeUnit(line.unit);
  if (!unit) throw new ApiError('Enter the unit on the line first.', 400);

  const supplier = await findSupplier(line);
  const category = await categoryFor(line);
  const wanted = canonicalizePart(words.join(' '));
  const items = await MaterialItem.find({ archived: false }).select('category brand model supplierPrices').lean();
  const matches = items.filter(i => canonicalizePart(`${i.brand} ${i.model}`) === wanted);
  const rank = i => (supplier && (i.supplierPrices || []).some(sp => String(sp.supplier) === String(supplier._id)) ? 2 : 0) + (i.category === category ? 1 : 0);
  const match = matches.sort((a, b) => rank(b) - rank(a))[0];
  const actor = user ? { _id: user._id, name: user.name, email: user.email } : null;
  const audit = (item, action, before) => auditService.record({ user: actor, role: (roles || [])[0] || null, module: 'COMMERCIAL', entity: 'MaterialItem', entityId: item._id, entityLabel: item.key, action, before, after: { price, supplierCode: supplier?.code || null, category: item.category } });

  if (match) {
    const item = await MaterialItem.findById(match._id);
    if (!updateExisting) return { status: 'exists', item: shape(item) };
    if (normalizeUnit(item.unit) !== unit) throw new ApiError(`"${item.key}" is priced per ${item.unit} - this line is per ${line.unit}, so its price was not copied.`, 400);
    const previous = supplier ? (item.supplierPrices || []).find(sp => String(sp.supplier) === String(supplier._id)) : null;
    const before = { price: supplier ? previous?.unitPrice ?? null : item.unitPrice };
    if (supplier) {
      item.supplierPrices = [...item.supplierPrices.filter(sp => String(sp.supplier) !== String(supplier._id)), supplierEntry(supplier, price, line)];
    } else {
      item.unitPrice = price;
      item.currency = 'EGP';
      item.effectiveDate = new Date();
      item.referenceCheckedAt = line.quoteDate || new Date();
      item.referenceValidUntil = line.quoteValidUntil || null;
    }
    item.priceHistory.push({ price, currency: 'EGP', effectiveDate: new Date(), changedBy: user?._id || null });
    await item.save();
    await flagOpenRevisions([{ key: item.key, model: item.model }]);
    await audit(item, 'material.manualLine.updatePrice', before);
    return { status: 'updated', item: shape(item) };
  }

  const [brand, ...rest] = words;
  const model = rest.join(' ');
  const key = `${brand} | ${model} | `;
  if (await MaterialItem.exists({ key })) throw new ApiError(`"${brand} ${model}" is an archived Price Book item - restore or rename it in the Price Book first.`, 409);
  const quotedBy = line.ownWork ? OWN_WORK : String(line.supplierNameTyped || '').trim();
  const item = await MaterialItem.create({
    category, brand, model, spec: '', unit, key,
    unitPrice: price, status: 'PLACEHOLDER', sourceWorkbook: MANUAL_LINE_SOURCE, sourceSheet: String(line.component).slice(0, 120),
    attrs: quotedBy && !supplier ? { quotedSupplier: quotedBy.slice(0, 160) } : {},
    supplierPrices: supplier ? [supplierEntry(supplier, price, line)] : [],
    referenceCheckedAt: line.quoteDate || null, referenceValidUntil: line.quoteValidUntil || null,
    priceHistory: [{ price, currency: 'EGP', effectiveDate: new Date(), changedBy: user?._id || null }],
    createdBy: user?._id || null,
  });
  await audit(item, 'material.manualLine.create', null);
  return { status: 'created', item: shape(item) };
}

module.exports = { saveManualLineToPriceBook, priceExVat };
