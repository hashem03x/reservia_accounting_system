const { Schema, model } = require('mongoose');

// Deal Engine C21-C24 / Spec Part 2 section 5 - one supplier price list upload: what was read, how
// it was mapped, the preview, and (after confirm) every price it changed with the value before, so
// the upload alone can be rolled back. Nothing is written to the Price Book until confirm.
const changeSchema = new Schema(
  {
    item: { type: Schema.Types.ObjectId, ref: 'CommercialMaterialItem', required: true },
    itemKey: { type: String, required: true },
    created: { type: Boolean, default: false }, // the upload created this Price Book item
    before: { type: Schema.Types.Mixed, default: null }, // this supplier's previous price entry, or null
    after: { type: Schema.Types.Mixed, required: true },
  },
  { _id: false }
);

const priceListUploadSchema = new Schema(
  {
    supplier: { type: Schema.Types.ObjectId, ref: 'CommercialSupplier', required: true },
    supplierCode: { type: String, required: true },
    // The supplier's name and status at upload time (the history shows the CURRENT ones - see
    // priceListUploadService.js#withSupplier); only Approved/Conditional suppliers price a BOQ.
    supplierName: { type: String, default: null },
    supplierStatus: { type: String, default: null },
    // A blanket percentage discount applied across this supplier's current prices
    // (priceListUploadService.js#applyPercentageDiscount), without re-uploading a whole list -
    // uses this SAME record shape (changes/rollback/C24 open-revision flagging) so the existing
    // history and rollback already work for it, never a second bookkeeping path.
    kind: { type: String, enum: ['file', 'discount'], default: 'file' },
    discountPct: { type: Number, default: null },
    fileName: { type: String, required: true },
    validityDate: { type: Date, default: null }, // the quote validity typed in by Procurement
    mapping: { type: Schema.Types.Mixed, required: true }, // Price Book field -> file header
    headers: { type: [String], default: [] },
    rows: { type: [Schema.Types.Mixed], default: [] }, // preview rows (see priceListUploadService)
    summary: { type: Schema.Types.Mixed, default: {} },
    // 'rollingBack' (A5, 30 Nov 2026): a rollback is running - claimed atomically, so a second click
    // (or a reload while it runs) can not start it again; `rollback` carries its progress.
    status: { type: String, enum: ['previewed', 'confirmed', 'rollingBack', 'rolledBack'], default: 'previewed' },
    rollback: {
      type: new Schema({ total: Number, done: Number, startedAt: Date, heartbeatAt: Date, by: { type: Schema.Types.ObjectId, ref: 'User' }, byName: String, error: String }, { _id: false }),
      default: null,
    },
    // A4: the MD set "Approved for pricing" on every item this upload wrote.
    approvedForPricing: { type: new Schema({ at: Date, by: { type: Schema.Types.ObjectId, ref: 'User' }, byName: String, items: Number }, { _id: false }), default: null },
    uploadedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    uploadedByName: { type: String, default: null },
    confirmedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    confirmedAt: { type: Date, default: null },
    changes: { type: [changeSchema], default: [] },
    flaggedRevisions: { type: Number, default: 0 },
    rolledBackBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    rolledBackAt: { type: Date, default: null },
  },
  { timestamps: true }
);
priceListUploadSchema.index({ supplier: 1, createdAt: -1 });

module.exports = model('CommercialPriceListUpload', priceListUploadSchema);
