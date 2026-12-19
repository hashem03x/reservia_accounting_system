const { Schema, model } = require('mongoose');
const { MODULE_KEYS } = require('../../services/workflow/workflowConstants');

// One document travelling through one workflow version.
//
// `draft` holds the document's input BEFORE it is posted. Expenses, Sales Invoices, Purchase Invoices
// and manual Journal Entries have no unposted state of their own (creating one posts it, in one
// transaction), so nothing is written to those collections until the workflow's Post step runs the
// existing creation service with this input. `documentId` is then the real document. A Purchase Order
// has a real draft of its own: from its first completed stage the document itself is the source and
// `draft` is cleared.
const progressSchema = new Schema(
  {
    stage: { type: String, required: true },
    state: { type: String, enum: ['pending', 'current', 'completed', 'rejected', 'returned'], default: 'pending' },
    enteredAt: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
    by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    action: { type: String, default: null },
    comment: { type: String, default: null },
  },
  { _id: false }
);

const pendingSchema = new Schema({ key: { type: String, required: true }, actions: [{ type: String }] }, { _id: false });

const workflowInstanceSchema = new Schema(
  {
    number: { type: String, required: true, unique: true },
    module: { type: String, enum: MODULE_KEYS, required: true },
    definition: { type: Schema.Types.ObjectId, ref: 'WorkflowDefinition', required: true },
    definitionVersion: { type: Number, required: true },

    // The real document, once it exists.
    documentType: { type: String, default: null },
    documentId: { type: Schema.Types.ObjectId, default: null },
    documentNumber: { type: String, default: null },
    draft: { type: Schema.Types.Mixed, default: null },
    // What lists and notifications show, recomputed by the server on every save.
    summary: {
      partyName: { type: String, default: null },
      projectLabel: { type: String, default: null },
      amount: { type: Number, default: 0 },
      currency: { type: String, default: 'EGP' },
      date: { type: Date, default: null },
      reference: { type: String, default: null },
    },

    status: { type: String, enum: ['active', 'parked', 'returned', 'rejected', 'posted', 'cancelled'], default: 'active' },
    statusBeforePark: { type: String, default: null },
    currentStage: { type: String, required: true },
    stageEnteredAt: { type: Date, required: true },
    // Copied from the current stage so the dashboard can filter without loading definitions.
    stageNeedsApproval: { type: Boolean, default: false },
    stageIsPosting: { type: Boolean, default: false },
    stageBlocksCreator: { type: Boolean, default: false },
    stageName: { type: String, default: '' },
    // Who may do what right now ('role:<role>' / 'user:<id>'), and everyone any stage names.
    pending: { type: [pendingSchema], default: [] },
    viewerKeys: { type: [String], default: [] },
    // A specific person made responsible for the current stage (Reassign); cleared on every move.
    assignee: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    progress: { type: [progressSchema], default: [] },
    completedBy: [{ type: Schema.Types.ObjectId, ref: 'User' }],

    parkedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    parkedAt: { type: Date, default: null },
    startedAt: { type: Date, default: Date.now },
    lastActivityAt: { type: Date, default: Date.now },
    completedAt: { type: Date, default: null },
    postedAt: { type: Date, default: null },
    postedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    journalEntries: [{ type: Schema.Types.ObjectId, ref: 'JournalEntry' }],
    // The last failed Post attempt (the attempt itself changed nothing).
    lastPostError: { message: { type: String, default: null }, at: { type: Date, default: null } },

    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    // Incremented by every change; an action names the revision it saw, so two people (or a double
    // click) can never act on the same state twice.
    revision: { type: Number, default: 0 },
    // The client's id for the create request - a retried request returns the same document.
    startRequestId: { type: String, default: undefined },
  },
  { timestamps: true, minimize: false }
);

workflowInstanceSchema.index({ startRequestId: 1 }, { unique: true, partialFilterExpression: { startRequestId: { $type: 'string' } } });
// One workflow per real document.
workflowInstanceSchema.index({ module: 1, documentId: 1 }, { unique: true, partialFilterExpression: { documentId: { $type: 'objectId' } } });
workflowInstanceSchema.index({ status: 1, module: 1, lastActivityAt: -1 });
workflowInstanceSchema.index({ 'pending.key': 1, status: 1 });
workflowInstanceSchema.index({ viewerKeys: 1, status: 1 });
workflowInstanceSchema.index({ completedBy: 1 });
workflowInstanceSchema.index({ definition: 1 });

module.exports = model('WorkflowInstance', workflowInstanceSchema);
