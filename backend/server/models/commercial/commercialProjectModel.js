const { Schema, model } = require('mongoose');
const { SCOPES } = require('../../utils/commercial/constants');
const categoryRegistry = require('../../utils/commercial/categoryRegistry');
// Explicit require (not just the string `ref:` name) - same reasoning as supplierModel.js's own
// import on this file: whichever caller populates `projectManager` first must never hit Mongoose's
// MissingSchemaError depending on what else happened to load first.
require('../project/projectManagerModel');

// Reservia Commercial - the stable project header. Reuses the existing User collection for the
// customer reference (role 'user', per userModel.js) rather than a duplicate Customer model -
// same convention Sales/Purchase already follow. Engineering calculations, BOQ, pricing and
// feasibility all live on the CURRENT CommercialRevision (commercialRevisionModel.js), never on
// this header - the header only tracks which revision is current and a fast-glance approval
// rollup for list views.
const commercialProjectSchema = new Schema(
  {
    projectCode: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true, trim: true, maxlength: 200 },
    customer: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    country: { type: String, required: true, trim: true },
    region: { type: String, trim: true, default: null },
    // Region Management (18 Dec 2026): the area within the region (e.g. Dahab in South Sinai) - its
    // distance from Cairo decides the transport band. Null on projects created before it existed.
    area: { type: String, trim: true, default: null },
    // A category of the settings table (DE-CR-CAT-01 C-02), or an earlier name of one.
    category: { type: String, required: true, validate: { validator: categoryRegistry.isKnown, message: '"{VALUE}" is not a Deal Engine category.' } },
    subCategory: { type: String, trim: true, default: null },
    currency: { type: String, required: true, default: 'EGP' },
    fxRate: { type: Number, default: null, min: 0 },
    scope: { type: String, enum: SCOPES, default: 'Supply & Installation' },
    designerUser: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    // Go-live Developer Pack section 5.4/5.8: the Sales Engineer who owns this deal - the ONLY
    // basis for "a Sales Engineer may sign Stage 1 only on deals they own" (approvalService.js).
    // Copied from CrmLead.owner at handoff (services/crm/commercialHandoffService.js) and
    // preserved through later revisions/edits; settable directly for a Deal Engine project created
    // without a CRM lead (controller/commercial/projectController.js). Never inferred from
    // `createdBy`, which is whoever triggered the sync/creation, not necessarily the deal's owner.
    owner: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    // B5 - the SAME admin-managed Project Manager list the ERP Project uses (models/project/
    // projectManagerModel.js), never a duplicate. Settable on the deal at any time; carried over to
    // the real ERP Project when it is created on Won (services/crm/wonToErpService.js) and pushed
    // through to it again on a later change (services/commercial/projectService.js#
    // syncProjectManagerToErp) - the one Deal Engine field this codebase keeps live-synced after
    // handoff, because an unassigned/wrong PM on an active ERP project is an operational gap, not
    // just a stale decorative copy.
    projectManager: { type: Schema.Types.ObjectId, ref: 'ProjectManager', default: null },
    currentRevision: { type: Schema.Types.ObjectId, ref: 'CommercialRevision', default: null },
    // Fast-glance rollup only - the authoritative per-stage status lives on the current revision
    // (commercialRevisionModel.js) and its append-only approval log (commercialApprovalModel.js).
    engineeringApprovalRollup: { type: String, enum: ['PENDING', 'APPROVED'], default: 'PENDING' },
    commercialApprovalRollup: { type: String, enum: ['PENDING', 'APPROVED'], default: 'PENDING' },
    archived: { type: Boolean, default: false },
    archivedAt: { type: Date, default: null },
    archivedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    // MD archive / restore (2 Dec 2026, services/commercial/projectLifecycleService.js): the reason of
    // the CURRENT archive, and the append-only trail of every archive and restore (who, when, why).
    // Absent on projects never archived through it. The full audit, including permanent deletions,
    // is also in CommercialProjectLifecycleLog.
    archiveReason: { type: String, trim: true, maxlength: 500, default: undefined },
    lifecycle: {
      type: [
        {
          action: { type: String, enum: ['archived', 'restored'], required: true },
          at: { type: Date, required: true },
          by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
          byName: { type: String, default: null },
          reason: { type: String, trim: true, maxlength: 500, default: null },
          _id: false,
        },
      ],
      default: undefined,
    },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },

    // ---- Deal identifier chain (Developer Brief 5/6.1 + the reference build's "Leads and ID
    // chain"): Lead # (CRM) -> Commercial deal # -> Proposal # (deal # + revision suffix) -> ERP
    // project # (proposed now, the real one returned by the ERP when its project is created).
    dealNumber: { type: String, trim: true, default: undefined },
    proposalNumber: { type: String, trim: true, default: null }, // the number the next/last issued proposal carries
    proposedErpProjectNumber: { type: String, trim: true, default: null },
    // Set ONLY when a real ERP project exists and is linked - never fabricated (QA / brief 6.2).
    erpProject: { type: Schema.Types.ObjectId, ref: 'Project', default: null },
    erpProjectNumber: { type: String, trim: true, default: null },

    // ---- CRM linkage (QA finding B5). Idempotency key for the handoff: one lead -> one project.
    crmLead: { type: Schema.Types.ObjectId, ref: 'CrmLead', default: undefined },
    crmLeadRef: { type: String, trim: true, default: null },
    // Deal Engine -> CRM (1 Dec 2026, dealEngineLeadService.js): set when the project was created from the
    // Deal Engine together with its CRM lead - whether the lead was created or an existing one linked,
    // who did it and when. Absent on projects that came from the CRM (Proposal sent) and older ones.
    crmLeadLink: {
      type: new Schema(
        {
          origin: { type: String, enum: ['deal_engine'], required: true },
          mode: { type: String, enum: ['created', 'linked'], required: true },
          at: { type: Date, required: true },
          by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
          byName: { type: String, default: null },
        },
        { _id: false }
      ),
      default: undefined,
    },
    // The New Project form's request id (one per form session): a retried / double-submitted create
    // returns this project instead of creating a second one (unique when set).
    createRequestId: { type: String, trim: true, default: undefined },
    crmSync: {
      status: { type: String, enum: ['synced', 'failed', null], default: null },
      lastEvent: { type: String, enum: ['proposal', 'won', 'lost', null], default: null },
      lastSyncAt: { type: Date, default: null },
      lastError: { type: String, default: null },
    },
    // Prefilled from the lead at handoff - an estimate for the estimator, never a priced figure.
    estimatedValueEgp: { type: Number, min: 0, default: null },
    estimatedKwp: { type: Number, min: 0, default: null },
    // DE-CR-CAT-01 Rev 03, 5.1 (B-02 to B-04). The size in the category's own unit; estimatedKwp above
    // stays the PV figure and is never filled for lighting or water heating.
    estimatedSize: { type: new Schema({ value: { type: Number, min: 0, default: null }, unit: { type: String, default: null } }, { _id: false }), default: undefined },
    startedBasic: { type: Boolean, default: undefined },
    oneLineScope: { type: String, trim: true, maxlength: 300, default: undefined },
    nextStep: { type: String, trim: true, maxlength: 300, default: undefined },
    nextStepDate: { type: Date, default: undefined },
    // Absent = decided from the current revision, as on every project created before this field.
    engineeringStatus: { type: String, enum: ['Not started', 'In progress', 'Complete', 'Not needed'], default: undefined },
    engineeringStatusReason: { type: String, trim: true, maxlength: 500, default: undefined },
    engineeringStatusBy: { type: Schema.Types.ObjectId, ref: 'User', default: undefined },
    engineeringStatusByName: { type: String, default: undefined },
    engineeringStatusAt: { type: Date, default: undefined },
    // PB-09: the real person-days, crane days and trips of the finished job.
    jobActuals: { type: Schema.Types.Mixed, default: undefined },
    // Deal Engine C8: the customer's tariff band and voltage level (EgyptERA tariffs differ by both).
    tariffBand: { type: String, trim: true, maxlength: 80, default: null },
    voltageLevel: { type: String, enum: ['LV', 'MV', 'HV', null], default: null },
    leadSource: { type: String, trim: true, default: null },
    leadCampaign: { type: String, trim: true, default: null },
    // e.g. "Region mapped from governorate Alexandria (nearest Rates region) - confirm install/transport rates."
    regionNote: { type: String, trim: true, default: null },

    // ---- Register outcome (brief 5 RegisterRow / 6.1 Won-Lost events).
    outcome: { type: String, enum: ['Open', 'Won', 'Lost'], default: 'Open' },
    outcomeAt: { type: Date, default: null },
    lostReason: { type: String, trim: true, default: null },
    wonValueEgp: { type: Number, default: null },
    // Deal Engine Change Request DE-CR-OPT-01 (14 Dec 2026): the option (A/B/C) the customer
    // accepted - required before Won whenever the current revision's option set has more than one
    // option (services/crm/commercialHandoffService.js#wonReadiness). Null for every project whose
    // current revision has 0-1 options (unaffected by this change). Lives on the project (not just
    // the revision) so it survives for the Deal Register even after later revisions are created.
    selectedOptionKey: { type: String, enum: ['A', 'B', 'C', null], default: null },
    // Cost-only ERP budget lines captured on Won (brief 3.5 / 6.2: "Profit is never sent"). A
    // snapshot for the ERP project setup - creating it here posts NOTHING to accounting.
    erpBudget: {
      lines: { type: [{ costCode: String, line: String, budgetEgp: Number, _id: false }], default: undefined },
      totalBudgetEgp: { type: Number, default: null },
      check: { type: Number, default: null },
      capturedAt: { type: Date, default: null },
      revision: { type: Schema.Types.ObjectId, ref: 'CommercialRevision', default: null },
    },

    // ---- Edit audit trail (QA finding B1) - append-only, newest last.
    editHistory: {
      type: [
        {
          at: { type: Date, required: true },
          by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
          byName: { type: String, default: null },
          changes: [{ field: String, from: Schema.Types.Mixed, to: Schema.Types.Mixed, _id: false }],
          revisionReset: { type: Boolean, default: false },
          // Region Management (18 Dec 2026): a region/area change is a pricing-impacting event -
          // 'region' entries carry the reason given, the sign-offs it reset and the repricing result
          // (services/commercial/projectSiteService.js). Other edits are 'edit' (or unset on older entries).
          kind: { type: String, enum: ['edit', 'region', null], default: null },
          reason: { type: String, trim: true, maxlength: 500, default: null },
          approvalsReset: { type: [String], default: undefined },
          repricing: { type: Schema.Types.Mixed, default: null },
          _id: false,
        },
      ],
      default: [],
    },
  },
  { timestamps: true }
);

commercialProjectSchema.index({ dealNumber: 1 }, { unique: true, partialFilterExpression: { dealNumber: { $type: 'string' } } });
// One CRM lead can never create two Commercial projects (QA B5: "Idempotent on the CRM lead ID").
commercialProjectSchema.index({ crmLead: 1 }, { unique: true, partialFilterExpression: { crmLead: { $type: 'objectId' } } });
commercialProjectSchema.index({ outcome: 1, archived: 1 });
commercialProjectSchema.index({ createRequestId: 1 }, { unique: true, partialFilterExpression: { createRequestId: { $type: 'string' } } });

commercialProjectSchema.index({ category: 1, archived: 1 });
commercialProjectSchema.index({ customer: 1 });
commercialProjectSchema.index({ createdAt: -1 });
commercialProjectSchema.index({ name: 'text', projectCode: 'text' });

commercialProjectSchema.pre(/^find/, function (next) {
  this.populate({ path: 'customer', select: 'name email phone customerNumber' })
    .populate({ path: 'createdBy', select: 'name' })
    .populate({ path: 'designerUser', select: 'name' })
    .populate({ path: 'owner', select: 'name email' })
    .populate({ path: 'projectManager', select: 'name email phone isActive' });
  next();
});

module.exports = model('CommercialProject', commercialProjectSchema);
