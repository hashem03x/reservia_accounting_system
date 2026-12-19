const { Schema, model } = require('mongoose');

// Internal (in-app) notifications: one row per recipient per event. `dedupeKey` is unique, so an event
// that is processed twice can never notify the same person twice.
const notificationSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    type: { type: String, required: true },
    titleEn: { type: String, required: true },
    titleAr: { type: String, required: true },
    bodyEn: { type: String, default: '' },
    bodyAr: { type: String, default: '' },
    // The record it is about; the client builds the link from it.
    entity: { type: String, default: null },
    entityId: { type: String, default: null },
    dedupeKey: { type: String, required: true, unique: true },
    readAt: { type: Date, default: null },
    createdAt: { type: Date, default: Date.now },
  },
  { versionKey: false }
);

notificationSchema.index({ user: 1, createdAt: -1 });
notificationSchema.index({ user: 1, readAt: 1 });

module.exports = model('Notification', notificationSchema);
