const { Schema, model } = require('mongoose');

// DE-CR-CAT-01 Rev 03, C-02 - the Deal Engine's project categories as a settings table. A document
// here overrides the built-in definition of the same name, or adds a new category
// (utils/commercial/categoryRegistry.js merges the two). An empty collection means "all built-ins".
const text = max => ({ type: String, trim: true, maxlength: max });

const commercialCategorySchema = new Schema(
  {
    name: { ...text(60), required: true, unique: true },
    nameAr: text(60),
    // Earlier names of the category, still stored on older projects ("Street Lighting").
    aliases: { type: [String], default: undefined },
    codePrefix: { ...text(4), uppercase: true, match: /^[A-Z]{2,4}$/ },
    sizeLabelEn: text(80),
    sizeLabelAr: text(80),
    sizeUnit: text(20),
    sizeKind: { type: String, enum: ['kwp', 'lights', 'litres_per_day', 'number'] },
    inputForm: { type: String, enum: ['on_grid', 'off_grid', 'hybrid', 'pumping', 'lighting', 'water_heating', 'none'] },
    boqTemplate: { type: String, enum: ['pv', 'lighting', 'water_heating', 'generic'] },
    proposalTemplate: { type: String, enum: ['pv', 'lighting', 'water_heating', 'generic'] },
    isPv: Boolean,
    // Margin policy (B-11, B-12). Applied to the new categories and to any project in basic mode.
    targetGpPct: { type: Number, min: 0, max: 0.9 },
    gpFloorPct: { type: Number, min: 0, max: 0.9 },
    // Blank until Reservia sets it (section 10) - never guessed.
    minYearlyOmFeeEgp: { type: Number, min: 0, default: null },
    active: Boolean,
    order: Number,
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    updatedByName: { type: String, default: null },
  },
  { timestamps: true }
);

module.exports = model('CommercialCategory', commercialCategorySchema);
