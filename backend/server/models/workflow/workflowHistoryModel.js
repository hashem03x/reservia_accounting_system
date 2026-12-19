const { Schema, model } = require('mongoose');
const { MODULE_KEYS, HISTORY_ACTIONS } = require('../../services/workflow/workflowConstants');

// Everything that ever happened to a document in its workflow. Append-only: a return or a rejection
// adds rows, it never rewrites or removes the earlier ones.
const workflowHistorySchema = new Schema(
  {
    instance: { type: Schema.Types.ObjectId, ref: 'WorkflowInstance', required: true },
    module: { type: String, enum: MODULE_KEYS, required: true },
    documentType: { type: String, default: null },
    documentId: { type: Schema.Types.ObjectId, default: null },
    action: { type: String, enum: HISTORY_ACTIONS, required: true },
    fromStage: { type: String, default: null },
    toStage: { type: String, default: null },
    // Names at the time, so a later rename of the stage (a new version) does not rewrite the past.
    fromStageName: { type: String, default: null },
    toStageName: { type: String, default: null },
    performedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    performedByName: { type: String, default: null },
    performedByRole: { type: String, default: null },
    comment: { type: String, default: null, maxlength: 2000 },
    at: { type: Date, default: Date.now, required: true },
    requestId: { type: String, default: undefined },
    metadata: { type: Schema.Types.Mixed, default: null },
  },
  { versionKey: false }
);

workflowHistorySchema.index({ instance: 1, at: 1 });
// A retried request can never be recorded (or applied) twice.
workflowHistorySchema.index({ instance: 1, requestId: 1 }, { unique: true, partialFilterExpression: { requestId: { $type: 'string' } } });

for (const op of ['updateOne', 'updateMany', 'findOneAndUpdate', 'deleteOne', 'deleteMany', 'findOneAndDelete']) {
  workflowHistorySchema.pre(op, function refuse(next) {
    next(new Error('The workflow history is append-only.'));
  });
}

module.exports = model('WorkflowHistory', workflowHistorySchema);
