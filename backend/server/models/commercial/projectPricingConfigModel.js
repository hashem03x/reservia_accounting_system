const { Schema, model } = require('mongoose');

// Project-level Pricing Config (2 Dec 2026): the settings ONE Deal Engine project overrides on top of
// the global Pricing Configuration (pricingConfigModel.js, key 'default'). Only the overridden
// settings are stored - each as its path in the configuration ("levers.profitPct",
// "salesLimits.gpFloorPct", "engine.mc4.rule", ...) and its value - so every setting the project
// does not override keeps following the global configuration, and an overridden one never moves
// when the global configuration changes. One record per project (unique), versioned; every change
// is in the same audit log as the global configuration (configKey "project:<id>").
const overrideSchema = new Schema(
  {
    path: { type: [String], required: true },
    value: { type: Schema.Types.Mixed, default: null },
    at: { type: Date, default: Date.now },
    byName: { type: String, default: null },
  },
  { _id: false }
);

const projectPricingConfigSchema = new Schema(
  {
    project: { type: Schema.Types.ObjectId, ref: 'CommercialProject', required: true },
    version: { type: Number, required: true, default: 1 },
    overrides: { type: [overrideSchema], default: [] },
    note: { type: String, trim: true, maxlength: 500, default: '' },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    updatedByName: { type: String, default: null },
  },
  { timestamps: true, minimize: false }
);
projectPricingConfigSchema.index({ project: 1 }, { unique: true });

module.exports = model('CommercialProjectPricingConfig', projectPricingConfigSchema);
