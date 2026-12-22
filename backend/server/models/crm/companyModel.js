const { Schema, model } = require('mongoose');
const { companyNameKey } = require('../../utils/crm/contactConstants');

// Reservia CRM Contacts tab (Developer Request, 22 Dec 2026, section 1: "Company: free text, linked
// to company record where it exists"). A deliberately LIGHTWEIGHT company record - this is not a
// full accounts/vendors-style entity (the ERP already has Vendor/Customer for that); it exists only
// so typing the same company name on several contacts links them to one place instead of creating a
// fresh free-text string each time. `nameKey` (utils/crm/contactConstants.js#companyNameKey) is the
// real de-duplication identity - a real unique index, same "even a race can't create a duplicate"
// guarantee as CrmLead.phoneE164 (see leadModel.js's own header comment) - so two concurrent
// "create contact at Company X" requests can never create two Company X records.
const companySchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 200 },
    nameKey: { type: String, required: true, trim: true, lowercase: true, maxlength: 200 },
    website: { type: String, trim: true, maxlength: 300, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    // Soft deletion only, matching Lead's own convention (leadModel.js) - a company is never hard
    // deleted while contacts may still reference it.
    archived: { type: Boolean, default: false },
    archivedAt: { type: Date, default: null },
    archivedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

companySchema.index({ nameKey: 1 }, { unique: true });

companySchema.pre('validate', function (next) {
  if (this.name !== undefined) this.name = String(this.name).trim().replace(/\s+/g, ' ');
  this.nameKey = companyNameKey(this.name);
  next();
});

module.exports = model('CrmCompany', companySchema);
