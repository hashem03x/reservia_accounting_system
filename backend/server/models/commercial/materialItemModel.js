const { Schema, model } = require('mongoose');
const { canonicalMaterialKey } = require('../../utils/commercial/materialKey');
// Explicit require (not just the string `ref:` name) - mirrors productModel.js's own identical
// comment for its `pucAccount` populate. Without this, any caller that queries MaterialItem
// without having separately loaded the Product model first (most of them - this schema's own
// erpProduct populate below is a recent addition) hits Mongoose's MissingSchemaError.
require('../inventory/productModel');

// Reservia Commercial - the Price Book / material catalog. Stores each of the three source
// workbooks' own price-list sheets (On_Grid.xlsx's Material Price List, Off_Grid.xlsx's inline
// BOQ prices, Solar_Pumping3.xlsx's five separate price-list sheets) under one shape so the
// calculation services (services/commercial/*Engine.js) can all read from one collection via
// priceBookLookup.js, never a hardcoded number. `sourceWorkbook`/`sourceSheet` keep each item
// traceable back to exactly where it was extracted from (see services/commercial/materialSeed.js).
//
// Price edits APPEND to `priceHistory` rather than overwriting it - a later price change must
// never alter a Commercial revision/proposal that already captured the price it used at the time
// (the same "history is kept, one row per change" rule CRM's quotationModel.js already follows
// for a different reason).
const priceHistoryEntrySchema = new Schema(
  { price: { type: Number, required: true, min: 0 }, currency: { type: String, required: true }, effectiveDate: { type: Date, required: true }, changedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null } },
  { _id: false }
);

// Deal Engine C19/C21/C23: a price quoted by a supplier on the approved supplier list. The item's own
// unitPrice stays as the "Reference" price (from the masters, no supplier). The BOQ uses the lowest
// Available price of an Approved supplier; Conditional only when no Approved price exists (flagged);
// Suspended and Removed suppliers never price (services/commercial/supplierPricing.js).
const supplierPriceSchema = new Schema(
  {
    supplier: { type: Schema.Types.ObjectId, ref: 'CommercialSupplier', required: true },
    supplierCode: { type: String, required: true },
    unitPrice: { type: Number, required: true, min: 0 }, // EGP, as used by the BOQ
    foreignPrice: { type: Number, default: null }, // the quoted price when not in EGP
    currency: { type: String, enum: ['EGP', 'USD', 'EUR', 'CNY'], default: 'EGP' },
    fxRate: { type: Number, default: null }, // Pricing Config rate on the upload date
    availability: { type: String, enum: ['In stock', 'Lead time'], default: 'In stock' },
    leadTimeDays: { type: Number, default: null },
    minQuantity: { type: Number, default: null },
    // The unit the supplier quoted in, when the price list stated one (null: assumed to be the item's
    // own unit, as for every price recorded before this field). An offer in another unit is not
    // compared with the others (supplierPricing.js#scoreOffer).
    unit: { type: String, default: null },
    checkedAt: { type: Date, required: true }, // check date = upload date
    validUntil: { type: Date, default: null },
    sourceFile: { type: String, default: null },
    upload: { type: Schema.Types.ObjectId, ref: 'CommercialPriceListUpload', default: null },
  },
  { _id: false }
);

const materialItemSchema = new Schema(
  {
    category: { type: String, required: true, trim: true },
    brand: { type: String, required: true, trim: true },
    model: { type: String, required: true, trim: true },
    spec: { type: String, trim: true, default: '' },
    unit: { type: String, required: true, trim: true },
    // Numeric attributes used by the calculation engines (rated W/kW/V, Ah, etc.) - kept generic
    // rather than one column per possible attribute, since each category uses different ones.
    n1: { type: Number, default: null },
    n2: { type: Number, default: null },
    // Full category-specific technical datasheet (PV module Vmp/Imp/Voc/Isc/temp-coeff, inverter
    // MPPT window/DC-input count, etc.) - kept here too (not only in n1/n2) so the ENTIRE Price
    // Book, specs included, is centralized and admin-editable in one place, per the project's own
    // "calculations must reference the centralized material database" rule. Shape differs per
    // category; services/commercial/priceBookLookup.js#toEngineShape documents each one it reads.
    attrs: { type: Schema.Types.Mixed, default: {} },
    unitPrice: { type: Number, required: true, min: 0 },
    currency: { type: String, required: true, default: 'EGP' },
    countryStock: { type: String, default: 'Egypt' },
    status: { type: String, enum: ['Available', 'PLACEHOLDER', 'Discontinued'], default: 'Available' },
    supplier: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    sourceWorkbook: { type: String, required: true },
    sourceSheet: { type: String, required: true },
    effectiveDate: { type: Date, required: true, default: Date.now },
    priceHistory: { type: [priceHistoryEntrySchema], default: [] },
    supplierPrices: { type: [supplierPriceSchema], default: [] },
    // When the Reference price was last checked (null = its effectiveDate) and until when it holds.
    referenceCheckedAt: { type: Date, default: null },
    referenceValidUntil: { type: Date, default: null },
    // Unique composite key (brand | model | spec) - mirrors the Price Book's own `key` convention
    // in the Developer Brief, used by priceBookLookup.js to resolve an engineering selection.
    // Exact string, case-preserving - kept for the human-readable audit trail; NOT what duplicate
    // detection runs against any more (see `keyNorm`).
    key: { type: String, required: true, unique: true, trim: true },
    // 2026 QA fix: the CANONICAL matching key (utils/commercial/materialKey.js) - auto-computed
    // below from brand/model/spec on every save, so it is always correct regardless of which
    // caller created/edited the document. Case/whitespace/punctuation/common-unit-format
    // insensitive, so "SUN2000-60KTL-M0"/"60 kW" and "sun2000 60ktl m0"/"60kw" resolve to the SAME
    // item instead of silently creating a duplicate Price Book entry. Unique + sparse so a legacy
    // document saved before this field existed (null until its next save) can never collide.
    keyNorm: { type: String, default: null },
    archived: { type: Boolean, default: false },
    archivedAt: { type: Date, default: null },
    archivedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    // ERP BOQ mapping fix: the real, Purchasing-confirmed ERP catalog Product this Price Book item
    // corresponds to. Never inferred/guessed - wonToErpService.js#buildErpBoqLines uses this exact
    // link (via a BOQ line's materialItemKey -> this MaterialItem -> this Product) as its ONLY
    // trustworthy match; a line whose material has no erpProduct set falls back to a stricter,
    // flagged-as-uncertain text match, or is reported as unmatched - never guessed from this field
    // being absent. Null means "Purchasing has not linked a real Product yet".
    erpProduct: { type: Schema.Types.ObjectId, ref: 'Product', default: null },
    // Price Book A4 (30 Nov 2026) merge tool: an item merged into another is archived with the KEPT
    // item's key here - lookups by key follow it (priceBookLookup.js), so a historical revision that
    // still names the merged item resolves to the kept one. Never set on a live item.
    mergedInto: { type: String, default: null },
    mergedAt: { type: Date, default: null },
    mergedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    // A4 "Approved for pricing" (MD only, per item or per upload): the engines may use this item's
    // price with the minimum data (rated value + unit) even while it is PLACEHOLDER (NEEDS TECHNICAL
    // DATA). Simple categories only (utils/commercial/itemRating.js#APPROVABLE_CATEGORIES).
    approvedForPricing: {
      type: new Schema({ at: Date, by: { type: Schema.Types.ObjectId, ref: 'User' }, byName: String, upload: { type: Schema.Types.ObjectId, default: null } }, { _id: false }),
      default: null,
    },
  },
  { timestamps: true }
);

materialItemSchema.index({ category: 1, archived: 1 });
materialItemSchema.index({ brand: 'text', model: 'text', spec: 'text' });
// Sparse: a legacy document saved before `keyNorm` existed has it as `null` until its next save,
// and `null` is never considered a duplicate of another `null` under a sparse unique index.
materialItemSchema.index({ keyNorm: 1 }, { unique: true, sparse: true });

materialItemSchema.pre('save', function (next) {
  if (this.isModified('brand') || this.isModified('model') || this.isModified('spec') || this.isNew) {
    this.keyNorm = canonicalMaterialKey({ brand: this.brand, model: this.model, spec: this.spec });
  }
  next();
});

// Backstop (the request validator/controller is only the fast pre-check): erpProduct must point at
// a real, non-deleted, physical (type:'product', not 'service') catalog item - the same shape
// buildErpBoqLines() itself requires, checked again here so a raw script or a future caller can
// never leave a dangling/wrong-type reference behind.
materialItemSchema.pre('save', async function (next) {
  try {
    if (!this.isModified('erpProduct') || !this.erpProduct) return next();
    const Product = require('../inventory/productModel'); // eslint-disable-line global-require
    const product = await Product.findOne({ _id: this.erpProduct, isDeleted: { $ne: true } }).select('type').session(this.$session());
    if (!product) throw new Error('The selected ERP product does not exist (or is deleted).');
    if (product.type !== 'product') throw new Error('Only a physical catalog product (not a service) can be linked here.');
    next();
  } catch (error) {
    next(error);
  }
});

materialItemSchema.pre(/^find/, function (next) {
  this.populate({ path: 'erpProduct', select: 'title sku model' });
  next();
});

module.exports = model('CommercialMaterialItem', materialItemSchema);
