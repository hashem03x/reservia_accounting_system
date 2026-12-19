const { Schema, model } = require('mongoose');
const { MODULE_KEYS, STAGE_ACTIONS } = require('../../services/workflow/workflowConstants');

// One VERSION of one module's approval workflow. Stages, their order, who acts on them and what they
// may do are data an administrator edits (ERP > Workflow Management) - nothing here is a fixed
// sequence. A version is editable only while it is a draft: once activated it is frozen, so a document
// that started on it always keeps the rules it started with. A change is a new version.
const accessSchema = new Schema(
  {
    // Either an ERP role or one specific user, with the exact actions it may take AT THIS STAGE.
    kind: { type: String, enum: ['role', 'user'], required: true },
    role: { type: String, default: null },
    user: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    actions: [{ type: String, enum: STAGE_ACTIONS }],
  },
  { _id: false }
);

const stageSchema = new Schema(
  {
    // Stable identifier inside the module: kept when a stage is renamed or moved, so a document can be
    // migrated between versions by matching codes.
    code: { type: String, required: true, trim: true, maxlength: 60 },
    name: { type: String, required: [true, 'Every stage needs a name'], trim: true, maxlength: 80 },
    nameAr: { type: String, trim: true, maxlength: 80, default: '' },
    description: { type: String, trim: true, maxlength: 300, default: '' },
    order: { type: Number, required: true, min: 1 },
    access: { type: [accessSchema], default: [] },
    requiredFields: [{ type: String, trim: true }],
    // true: the stage is left with Approve (or Reject); false: with Save as Complete.
    approvalRequired: { type: Boolean, default: false },
    allowEditing: { type: Boolean, default: false },
    allowParking: { type: Boolean, default: true },
    allowRejecting: { type: Boolean, default: false },
    allowReturning: { type: Boolean, default: false },
    // The person who created the document may not approve it here.
    blockCreator: { type: Boolean, default: false },
    // The stage where the document is finally posted. Always the last one.
    isPosting: { type: Boolean, default: false },
    // Stage codes; null = the stage after this one / the stage before this one.
    nextStage: { type: String, default: null },
    rejectTo: { type: String, default: null },
  },
  { _id: false }
);

const workflowDefinitionSchema = new Schema(
  {
    module: { type: String, enum: MODULE_KEYS, required: true },
    name: { type: String, required: [true, 'The workflow needs a name'], trim: true, maxlength: 120 },
    description: { type: String, trim: true, maxlength: 500, default: '' },
    version: { type: Number, required: true, min: 1 },
    // draft: never activated, still editable. active: the one new documents use. inactive: was active.
    status: { type: String, enum: ['draft', 'active', 'inactive'], default: 'draft' },
    stages: { type: [stageSchema], default: [] },
    activatedAt: { type: Date, default: null },
    activatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    deactivatedAt: { type: Date, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

workflowDefinitionSchema.index({ module: 1, version: 1 }, { unique: true });
// At most one active version per module - enforced by the database, not only by the service.
workflowDefinitionSchema.index({ module: 1 }, { unique: true, partialFilterExpression: { status: 'active' }, name: 'one_active_per_module' });

module.exports = model('WorkflowDefinition', workflowDefinitionSchema);
