const { Schema, model } = require('mongoose');

// Deal Engine project lifecycle audit (2 Dec 2026): one append-only row per MD archive, restore or
// permanent delete - who, when, the project id, Deal Number and reason, what was linked at that
// moment (CRM lead, ERP project, dependency counts) and, for a deletion, a snapshot of everything
// that was removed (project, revisions, approvals, proposals, attachment list), so the history of a
// deleted deal is never lost. Written only by services/commercial/projectLifecycleService.js.
const commercialProjectLifecycleLogSchema = new Schema(
  {
    action: { type: String, enum: ['archive', 'restore', 'delete', 'delete_blocked'], required: true },
    project: { type: Schema.Types.ObjectId, required: true }, // no ref: the project may no longer exist
    dealNumber: { type: String, default: null },
    projectCode: { type: String, default: null },
    projectName: { type: String, default: null },
    actor: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    actorName: { type: String, default: null },
    reason: { type: String, trim: true, maxlength: 500, default: null },
    crmLead: { type: Schema.Types.ObjectId, default: null },
    crmLeadRef: { type: String, default: null },
    erpProject: { type: Schema.Types.ObjectId, default: null },
    erpProjectNumber: { type: String, default: null },
    dependencies: { type: Schema.Types.Mixed, default: null },
    snapshot: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: { createdAt: 'at', updatedAt: false } }
);

commercialProjectLifecycleLogSchema.index({ project: 1, at: -1 });
commercialProjectLifecycleLogSchema.index({ at: -1 });

module.exports = model('CommercialProjectLifecycleLog', commercialProjectLifecycleLogSchema);
