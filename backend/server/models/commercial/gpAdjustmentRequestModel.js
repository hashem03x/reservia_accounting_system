const mongoose = require('mongoose');

// An overall GP below 35% waiting for (or decided by) the Managing Director (29 Dec 2026).
const { ObjectId } = mongoose.Schema.Types;
const STATUSES = ['pending', 'approved', 'rejected', 'withdrawn', 'stale'];

const gpAdjustmentRequestSchema = new mongoose.Schema(
  {
    project: { type: ObjectId, ref: 'CommercialProject', required: true, index: true },
    revision: { type: ObjectId, ref: 'CommercialRevision', required: true },
    revisionNumber: Number,
    optionKey: { type: String, enum: ['A', 'B', 'C'], required: true },
    dealNumber: String,
    requestedBy: { type: ObjectId, ref: 'User', required: true },
    requestedByName: String,
    requestedByRole: String,
    note: String,
    requestedGpPct: { type: Number, required: true },
    currentGpPct: Number,
    currentPrice: Number,
    requestedPrice: Number,
    priceDifference: Number,
    totalCost: Number,
    // What the request was made on: the option's fingerprints and its exact cost and net price.
    basis: { technical: String, customer: String, commercial: String, cogs: Number, netExclVat: Number },
    status: { type: String, enum: STATUSES, default: 'pending' },
    submittedAt: { type: Date, default: Date.now },
    decidedBy: { type: ObjectId, ref: 'User', default: null },
    decidedByName: { type: String, default: null },
    decidedAt: { type: Date, default: null },
    comment: { type: String, default: null },
  },
  { timestamps: true }
);

gpAdjustmentRequestSchema.index({ revision: 1, optionKey: 1 }, { unique: true, partialFilterExpression: { status: 'pending' } });
gpAdjustmentRequestSchema.index({ status: 1, revision: 1 });

module.exports = mongoose.model('CommercialGpRequest', gpAdjustmentRequestSchema);
