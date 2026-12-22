const { Schema, model } = require('mongoose');

// Reservia CRM Contacts tab (Developer Request, 22 Dec 2026, section 1: "Category... (editable
// list)"). A small, admin-editable collection rather than a hard schema enum - see
// utils/crm/contactConstants.js's header comment for why. `key` is the stable value stored on
// Contact.category; `labelEn`/`labelAr` are what the UI shows. `system: true` marks one of the
// request's own seeded defaults (services/crm/contactCategoryService.js#ensureSeeded) - an admin may
// deactivate it (so it stops being OFFERED for new/edited contacts) but it is never deleted outright,
// so a historical contact's category value always still resolves to a real label.
const contactCategorySchema = new Schema(
  {
    key: { type: String, required: true, trim: true, lowercase: true, maxlength: 60, unique: true },
    labelEn: { type: String, required: true, trim: true, maxlength: 100 },
    labelAr: { type: String, trim: true, maxlength: 100, default: null },
    order: { type: Number, default: 0 },
    active: { type: Boolean, default: true },
    system: { type: Boolean, default: false },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

contactCategorySchema.index({ order: 1 });

module.exports = model('CrmContactCategory', contactCategorySchema);
