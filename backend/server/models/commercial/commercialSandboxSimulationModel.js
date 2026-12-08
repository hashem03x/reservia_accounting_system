const { Schema, model } = require('mongoose');

// MD Project Sandbox (Deal Engine simulation feature, 8 Dec 2026) - a private technical/pricing
// simulation, deliberately a COMPLETELY SEPARATE collection from CommercialProject/
// CommercialRevision. It is never a real Deal Engine project: no projectCode/dealNumber (those
// come from projectCodeService.js/dealNumberService.js, both atomic Counter sequences this model
// never touches), no customer, no approval workflow, no ERP/CRM linkage. `simCode` is its own
// identifier (SIM-000001...), minted from a separate Counter sequence (sandboxCodeService.js) so
// it can never collide with or consume a real project/deal number.
//
// `lastResult`/`scenarios[].result` store whatever revisionService.js#calculateDeal returned
// (engineeringResult, boqLines, boqTotal, pricing, feasibility, ...) verbatim - the exact same
// shape a real revision's fields would carry, so the sandbox UI can render it with the same
// building blocks, without a second result schema to keep in sync.

const scenarioSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    engineeringInput: { type: Schema.Types.Mixed, default: {} },
    pricingOverrides: { type: Schema.Types.Mixed, default: {} },
    result: { type: Schema.Types.Mixed, default: null },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: true }
);

const commercialSandboxSimulationSchema = new Schema(
  {
    simCode: { type: String, required: true, unique: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 200 },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    category: { type: String, required: true },
    country: { type: String, default: null },
    region: { type: String, default: null },
    engineeringInput: { type: Schema.Types.Mixed, default: {} },
    pricingOverrides: { type: Schema.Types.Mixed, default: {} },
    // The full calculateDeal() result for the CURRENT inputs above - never persisted anywhere else,
    // never fed back into a real project/revision.
    lastResult: { type: Schema.Types.Mixed, default: null },
    lastCalculatedAt: { type: Date, default: null },
    scenarios: { type: [scenarioSchema], default: [] },
    status: { type: String, enum: ['draft', 'calculated'], default: 'draft' },
  },
  { timestamps: true }
);

module.exports = model('CommercialSandboxSimulation', commercialSandboxSimulationSchema);
