const { Schema, model } = require('mongoose');

// Reservia CRM Contacts tab (Developer Request, 22 Dec 2026, section 3): "Import log showing how
// many rows were added, updated or rejected." One document per completed import run (preview never
// writes one - only a real commit does), kept so the admin screen can show a history log of past
// imports, not just the result of the one just run.
const contactImportLogSchema = new Schema(
  {
    fileName: { type: String, trim: true, maxlength: 300, default: null },
    totalRows: { type: Number, default: 0 },
    createdCount: { type: Number, default: 0 },
    updatedCount: { type: Number, default: 0 },
    skippedCount: { type: Number, default: 0 },
    failedCount: { type: Number, default: 0 },
    // The duplicate-resolution strategy this run used (request section 3: "choice to skip, merge or
    // update") for every row matched as a duplicate (by mobile or email) against an existing contact.
    duplicateResolution: { type: String, enum: ['skip', 'merge', 'update'], default: 'skip' },
    // Gap-fill (23 Dec 2026): how many of those duplicate rows the admin overrode AWAY from the
    // global `duplicateResolution` above, on a per-row basis, in the preview step - 0 for the
    // (expected to be typical) run that never used the override at all.
    overrideCount: { type: Number, default: 0 },
    importedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    // A bounded sample of failures (never the full set, which could be thousands of rows on a bad
    // file) - enough for "how many rows were rejected, and why" without an unbounded document.
    // Named `rowErrors`, not `errors` - the latter is a reserved Mongoose document pathname.
    rowErrors: {
      type: [{ _id: false, row: Number, message: { type: String, maxlength: 500 } }],
      default: [],
    },
  },
  { timestamps: true }
);

contactImportLogSchema.index({ createdAt: -1 });

contactImportLogSchema.pre(/^find/, function (next) {
  this.populate({ path: 'importedBy', select: 'name' });
  next();
});

module.exports = model('CrmContactImportLog', contactImportLogSchema);
