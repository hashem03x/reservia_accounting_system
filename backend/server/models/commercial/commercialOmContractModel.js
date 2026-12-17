const { Schema, model } = require('mongoose');
const { OM_TIERS, OM_SEGMENTS, OM_TERMS, COST_LINE_TYPES } = require('../../utils/commercial/omPolicy');

// Developer Note Rev 01, Part A (DE-CR-OM-01, 17 Dec 2026) - an O&M contract in the Deal Engine.
//
// A separate record, never a CommercialProject/CommercialRevision: the EPC deal it may belong to
// (M5 "Add O&M contract" on a Won project) keeps its revisions, approvals and ERP project locked and
// unchanged (M-T4) - this record only points at it. Category "O&M Services" with its own code series
// (OMS-000001, M6). Created three ways: from a Won project (dealNumber DEAL-2026-008-OM1, OM2...),
// standalone for any customer / site incl. systems another company built (M6), or from a CRM lead
// with Deal type "O&M contract" / "Service call" at Request Proposal (M1).

const siteSchema = new Schema(
  {
    // An installed system - ours (a Deal Engine project) or third-party (no project).
    project: { type: Schema.Types.ObjectId, ref: 'CommercialProject', default: null },
    name: { type: String, trim: true, maxlength: 200, required: true },
    kwp: { type: Number, min: 0, required: true },
    inverterBrand: { type: String, trim: true, maxlength: 100, default: null },
    commissioningYear: { type: Number, min: 1990, max: 2100, default: null },
    builtByReservia: { type: Boolean, default: false },
    region: { type: String, trim: true, maxlength: 100, default: null },
  },
  { _id: true }
);

const costLineSchema = new Schema(
  {
    type: { type: String, enum: Object.keys(COST_LINE_TYPES), required: true },
    description: { type: String, trim: true, maxlength: 200 },
    qty: { type: Number, min: 0, required: true },
    unit: { type: String, trim: true, maxlength: 30, default: '' },
    rate: { type: Number, min: 0, required: true },
    region: { type: String, trim: true, maxlength: 100, default: null },
    reason: { type: String, trim: true, maxlength: 300, default: null },
    total: { type: Number, min: 0, required: true },
  },
  { _id: false }
);

const scheduleItemSchema = new Schema(
  {
    kind: { type: String, enum: ['invoice', 'visit', 'cleaning', 'renewal_reminder'], required: true },
    dueDate: { type: String, required: true }, // 'YYYY-MM-DD'
    amountEgp: { type: Number, default: null },
    label: { type: String, trim: true, maxlength: 200 },
    status: { type: String, enum: ['scheduled', 'done', 'cancelled'], default: 'scheduled' },
  },
  { _id: true }
);

const omContractSchema = new Schema(
  {
    code: { type: String, required: true, unique: true, trim: true }, // OMS-000001
    category: { type: String, enum: ['O&M Services'], default: 'O&M Services' },
    // How it was created (M4 is a BOQ section, not a contract): M5 'project' / M6 'standalone' / M1 'lead'.
    origin: { type: String, enum: ['project', 'standalone', 'lead'], required: true },
    dealNumber: { type: String, trim: true, required: true, index: true },
    parentProject: { type: Schema.Types.ObjectId, ref: 'CommercialProject', default: null },
    parentDealNumber: { type: String, trim: true, default: null },
    sequence: { type: Number, default: null }, // OM1, OM2... under the parent deal
    customer: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    crmLead: { type: Schema.Types.ObjectId, ref: 'CrmLead', default: null },
    name: { type: String, trim: true, maxlength: 200, required: true },
    serviceCall: { type: Boolean, default: false },
    sites: { type: [siteSchema], default: [] },
    segment: { type: String, enum: OM_SEGMENTS, required: true },
    // Chosen by the user; null on a Draft created from a CRM lead (priced only once both are set).
    tier: { type: String, enum: [...OM_TIERS, null], default: null },
    termYears: { type: Number, enum: [...OM_TERMS, null], default: null },
    startDate: { type: String, default: null }, // 'YYYY-MM-DD', set at Won when not given
    // M2: a third-party system needs a condition survey before pricing.
    conditionSurvey: {
      required: { type: Boolean, default: false },
      done: { type: Boolean, default: false },
      at: { type: Date, default: null },
      by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
      note: { type: String, trim: true, maxlength: 1000, default: null },
    },
    costLines: { type: [costLineSchema], default: [] },
    // The last calculated price (utils/commercial/omPolicy.js#priceContract) - recalculated on every save.
    pricing: { type: Schema.Types.Mixed, default: null },
    status: { type: String, enum: ['Draft', 'Approved', 'Issued', 'Won', 'Lost'], default: 'Draft' },
    approval: {
      approvedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
      approvedByName: { type: String, default: null },
      approvedRole: { type: String, default: null },
      approvedAt: { type: Date, default: null },
      reason: { type: String, trim: true, maxlength: 500, default: null },
      // The price the approval was given for - any change to it resets the approval.
      fingerprint: { type: String, default: null },
    },
    issuedAt: { type: Date, default: null },
    wonAt: { type: Date, default: null },
    lostAt: { type: Date, default: null },
    lostReason: { type: String, trim: true, maxlength: 300, default: null },
    // M11: the ERP service contract created at Won (not an EPC project).
    serviceContract: {
      number: { type: String, default: null },
      startDate: { type: String, default: null },
      endDate: { type: String, default: null },
      yearlyFeeEgp: { type: Number, default: null },
      schedule: { type: [scheduleItemSchema], default: [] },
      renewalReminderAt: { type: String, default: null },
      createdAt: { type: Date, default: null },
    },
    history: {
      type: [{ at: Date, by: { type: Schema.Types.ObjectId, ref: 'User' }, byName: String, action: String, note: String, _id: false }],
      default: [],
    },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

omContractSchema.index({ customer: 1 });
omContractSchema.index({ parentProject: 1, sequence: 1 }, { unique: true, partialFilterExpression: { parentProject: { $type: 'objectId' } } });
omContractSchema.index({ status: 1 });

omContractSchema.virtual('totalKwp').get(function () {
  return (this.sites || []).reduce((s, x) => s + (Number(x.kwp) || 0), 0);
});

module.exports = model('CommercialOmContract', omContractSchema);
