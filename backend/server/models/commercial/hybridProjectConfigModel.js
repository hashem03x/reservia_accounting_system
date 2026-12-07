const { Schema, model } = require('mongoose');

// Project-specific Hybrid Sizing and Feasibility Rules (6 Dec 2026) - mirrors
// commercial/projectPricingConfigModel.js exactly: the settings ONE Hybrid project overrides on top
// of the global Hybrid Rules configuration (hybridSizingConfigModel.js, key 'default'). Only the
// overridden settings are stored, each as its path ("rules.maxDcAcRatio", ...) and value - a setting
// the project never changed keeps following the global configuration; an overridden one never moves
// when the global configuration changes. One record per project (unique), versioned; every change is
// in the same audit log as the global configuration (configKey "project:<id>").
const overrideSchema = new Schema(
  {
    path: { type: [String], required: true },
    value: { type: Schema.Types.Mixed, default: null },
    at: { type: Date, default: Date.now },
    byName: { type: String, default: null },
  },
  { _id: false }
);

const hybridProjectConfigSchema = new Schema(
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
hybridProjectConfigSchema.index({ project: 1 }, { unique: true });

module.exports = model('HybridProjectConfig', hybridProjectConfigSchema);
