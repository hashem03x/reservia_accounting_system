const { Schema, model } = require('mongoose');

// Deal Engine Change: Hybrid Sizing and Feasibility Rules, approved by the MD on 6 Dec 2026, rule-set
// version 1. ONE configuration record (key 'default'), versioned exactly like
// commercial/pricingConfigModel.js: every save increments `version` and appends an immutable row to
// HybridSizingConfigAudit; a later change NEVER alters an already-calculated revision (the revision
// stores its own rule-version snapshot - commercialRevisionModel.js#hybridSizingApplied).

const rulesSchema = new Schema(
  {
    backupHoursCommercial: { type: Number, min: 0, max: 72, required: true },
    backupHoursRemoteCamp: { type: Number, min: 0, max: 72, required: true },
    defaultDodPct: { type: Number, min: 1, max: 100, required: true }, // percentage (0-100), converted to decimal at calculation time
    inverterSizingFactor: { type: Number, min: 1, max: 3, required: true }, // minimum hybrid inverter kW = critical load kW x this
    maxDcAcRatio: { type: Number, min: 1, max: 3, required: true },
    dcAcRatioFlagCeiling: { type: Number, min: 1, max: 3, required: true },
    paybackPassYears: { type: Number, min: 0, max: 50, required: true },
    paybackFlagCeilingYears: { type: Number, min: 0, max: 50, required: true },
    marketBenchmarkMeanYears: { type: Number, min: 0, max: 50, required: true },
    marketBenchmarkMinYears: { type: Number, min: 0, max: 50, required: true },
    marketBenchmarkMaxYears: { type: Number, min: 0, max: 50, required: true },
  },
  { _id: false }
);

const hybridSizingConfigSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, default: 'default' },
    version: { type: Number, required: true, default: 1 },
    rules: { type: rulesSchema, required: true },
    note: { type: String, trim: true, maxlength: 500, default: '' },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    updatedByName: { type: String, default: null },
  },
  { timestamps: true }
);

const hybridSizingConfigAuditSchema = new Schema(
  {
    configKey: { type: String, required: true, default: 'default' },
    version: { type: Number, required: true },
    before: { type: Schema.Types.Mixed, default: null },
    after: { type: Schema.Types.Mixed, required: true },
    note: { type: String, default: '' },
    changedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    changedByName: { type: String, default: null },
  },
  { timestamps: true }
);
hybridSizingConfigAuditSchema.index({ configKey: 1, version: -1 });

module.exports = model('HybridSizingConfig', hybridSizingConfigSchema);
module.exports.Audit = model('HybridSizingConfigAudit', hybridSizingConfigAuditSchema);
