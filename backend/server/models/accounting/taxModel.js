const mongoose = require('mongoose');

// Reservia ERP - tax configuration (30 Nov 2026 Withholding Tax requirement). One collection for the
// taxes a document can carry: VAT and Withholding Tax (WHT), each with any number of rates. A WHT rate
// carries the liability account it is posted to (default: Withholding Taxes Payable, 31000012).
//
// WHT is DEDUCTED from what the vendor is owed - it is never an extra expense and never changes a
// purchase, inventory or asset cost: Dr cost (+ Input VAT) / Cr vendor (cost + VAT - WHT) / Cr WHT
// Payable (WHT). The VAT default rate keeps living in Company Settings (vatDefaultPct); VAT rows here
// are the named rates a document may use.
const TAX_TYPES = ['VAT', 'WHT'];
const TRANSACTION_TYPES = ['purchase', 'fixed_asset', 'sales', 'expense'];

const taxSchema = new mongoose.Schema(
  {
    type: { type: String, enum: TAX_TYPES, required: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    // Stable reference stored on documents (e.g. "WHT-3"); unique, upper case.
    code: { type: String, required: true, trim: true, uppercase: true, maxlength: 30, unique: true },
    ratePct: { type: Number, required: true, min: 0, max: 100 },
    active: { type: Boolean, default: true },
    appliesTo: { type: [{ type: String, enum: TRANSACTION_TYPES }], default: ['purchase', 'fixed_asset'] },
    effectiveFrom: { type: Date, default: null },
    effectiveTo: { type: Date, default: null },
    // Chart of Accounts code of the liability the tax is posted to (WHT: Withholding Taxes Payable).
    liabilityAccountCode: { type: String, trim: true, default: null },
    notes: { type: String, trim: true, maxlength: 500, default: '' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

taxSchema.index({ type: 1, active: 1 });

module.exports = mongoose.models.Tax || mongoose.model('Tax', taxSchema);
module.exports.TAX_TYPES = TAX_TYPES;
module.exports.TRANSACTION_TYPES = TRANSACTION_TYPES;
