const { Schema, model } = require('mongoose');

// DE-CR-CAT-01 Rev 03, PB-07 / 6.1 - labour, plant, civil, transport and service rates for solar
// lighting and solar water heating. Versioned like the Rates matrix: every save is a new document, so
// a rate change never alters a revision already calculated. All rates exclude VAT.
//
// There are no default figures: a rate with no row is "rate not entered" and its BOQ lines show
// "Price needed" (utils/commercial/serviceRateKeys.js lists the rates that can be entered).
const rateSchema = new Schema(
  {
    key: { type: String, required: true, trim: true },
    // null = every region / every distance band.
    region: { type: String, trim: true, default: null },
    band: { type: String, enum: ['Near', 'Medium', 'Far', null], default: null },
    value: { type: Number, required: true, min: 0 },
    validUntil: { type: Date, default: null },
  },
  { _id: false }
);

const serviceRatesSchema = new Schema(
  {
    country: { type: String, required: true, trim: true, default: 'Egypt' },
    effectiveDate: { type: Date, required: true, default: Date.now },
    rates: { type: [rateSchema], default: [] },
    note: { type: String, trim: true, maxlength: 500, default: '' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    createdByName: { type: String, default: null },
  },
  { timestamps: true }
);
serviceRatesSchema.index({ country: 1, effectiveDate: -1 });

module.exports = model('CommercialServiceRates', serviceRatesSchema);
