const mongoose = require('mongoose');

// Reservia – one audit trail for the 30 Nov 2026 requirements ("every change goes to the audit log
// with user, time, old and new value"). The existing domain logs (Deal Engine approval log, CRM stage
// history, HR audit, platform admin log) stay as they are - they hold history the screens already
// show; this collection records every NEW sensitive action with a uniform shape so one report can
// answer "who changed what, when, from what to what". Append-only: nothing updates or deletes rows.
const auditLogSchema = new mongoose.Schema(
  {
    at: { type: Date, required: true, default: Date.now },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    userName: { type: String, default: null },
    // The login (email) at the time of the action - the spec matches people by login.
    userLogin: { type: String, default: null },
    userRole: { type: String, default: null },
    module: { type: String, required: true, enum: ['CRM', 'COMMERCIAL', 'ERP', 'HR', 'PORTAL'] },
    entity: { type: String, required: true }, // e.g. 'CrmLead', 'CommercialRevision', 'MaterialItem', 'Tax'
    entityId: { type: String, default: null },
    entityLabel: { type: String, default: null }, // human reference (lead ref, project code, item key...)
    action: { type: String, required: true }, // e.g. 'lead.stage.change', 'boq.discount.change'
    before: { type: mongoose.Schema.Types.Mixed, default: null },
    after: { type: mongoose.Schema.Types.Mixed, default: null },
    reason: { type: String, default: null },
  },
  { versionKey: false }
);

auditLogSchema.index({ at: -1 });
auditLogSchema.index({ module: 1, entity: 1, entityId: 1, at: -1 });
auditLogSchema.index({ user: 1, at: -1 });

// Append-only: refuse updates and deletes through the model.
for (const op of ['updateOne', 'updateMany', 'findOneAndUpdate', 'deleteOne', 'deleteMany', 'findOneAndDelete']) {
  auditLogSchema.pre(op, function refuse(next) {
    next(new Error('The audit log is append-only.'));
  });
}

module.exports = mongoose.models.AuditLog || mongoose.model('AuditLog', auditLogSchema);
