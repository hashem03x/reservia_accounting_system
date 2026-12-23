const { Schema, model } = require('mongoose');

// Reservia CRM Contacts tab (Developer Request, 22 Dec 2026): "holding all Reservia contacts in one
// spreadsheet-style list". A Contact is a distinct entity from CrmLead - a Lead is one sales
// enquiry/pipeline opportunity keyed by phone number (leadModel.js); a Contact is a PERSON (client,
// supplier, dealer/well driller, partner, consultant, government contact, media, ...) who may or may
// not ever have been a sales lead. Deliberately NO schema change to leadModel.js/leadService.js -
// "Linked leads and deals" (section 1 of the request) are derived at READ time by matching
// CrmLead.phoneE164 against this contact's mobileE164 (services/crm/contactService.js#linkedLeadsAndDeals),
// never stored here - this keeps the heavily-tested Lead intake/merge/dedupe logic completely
// untouched, and the link is always live (a contact's linked leads/deals can never go stale).
//
// Audit fields (createdBy/updatedBy, archived/archivedAt/archivedBy/archiveReason) mirror Lead's own
// convention exactly (leadModel.js) - soft deletion only, per this codebase's documented preference.
const contactSchema = new Schema(
  {
    // Developer request: "Contact name - Arabic and English supported." At least one of the two is
    // required (service-layer check, contactService.js) - a Contact (unlike a Lead, which may arrive
    // from a bare WhatsApp message with literally nothing else) always represents a named person.
    nameEn: { type: String, trim: true, maxlength: 150, default: null },
    nameAr: { type: String, trim: true, maxlength: 150, default: null },
    jobTitle: { type: String, trim: true, maxlength: 150, default: null },
    // "Company: free text, linked to company record where it exists" - `company` is the real link
    // (services/crm/companyService.js#findOrCreateCompany dedupes by normalized name);
    // `companyName` is kept as a plain denormalized string so the grid/export never needs an extra
    // populate just to show it, and so an edit that clears the link still remembers what was typed.
    company: { type: Schema.Types.ObjectId, ref: 'CrmCompany', default: null },
    companyName: { type: String, trim: true, maxlength: 200, default: null },
    // References CrmContactCategory.key (contactCategoryModel.js) - validated against the LIVE,
    // admin-editable list at the service layer (services/crm/contactService.js), never a hard
    // Mongoose `enum:` here, so adding a category is a data change, never a code deploy.
    category: { type: String, trim: true, lowercase: true, maxlength: 60, default: null },
    // "Mobile / WhatsApp - +20 format, validated" - optional (a contact may be office-phone-only),
    // but when present is always the canonical '+20...' form from utils/crm/phone.js, exactly like
    // CrmLead.phoneE164 - this is what "Linked leads and deals" matches against.
    mobileE164: { type: String, trim: true, default: null },
    officePhone: { type: String, trim: true, maxlength: 40, default: null },
    email: { type: String, trim: true, lowercase: true, maxlength: 200, default: null },
    website: { type: String, trim: true, maxlength: 300, default: null },
    linkedin: { type: String, trim: true, maxlength: 300, default: null },
    city: { type: String, trim: true, maxlength: 100, default: null },
    // "City and region - same regions as the Deal Engine" - governorate drives the region via
    // utils/commercial/regions.js#regionForGovernorate (same table CrmLead's own CRM->Commercial
    // handoff already uses - see utils/crm/constants.js GOVERNORATES / GOVERNORATE_TO_REGION). Region
    // is stored (not purely computed) so it can be filtered/sorted/exported directly, but is always
    // RE-derived from governorate on save when governorate changes (contactService.js) - an explicit
    // region is only kept as-is when there is no governorate to derive it from (e.g. imported data
    // that only had a free-text region/city, or a non-Egyptian contact).
    governorate: { type: String, trim: true, maxlength: 100, default: null },
    region: { type: String, trim: true, maxlength: 150, default: null },
    // Contact's OWN lead-source vocabulary (utils/crm/contactConstants.js CONTACT_LEAD_SOURCES) -
    // deliberately different from CrmLead.source/SOURCES, see that file's header comment.
    leadSource: { type: String, trim: true, maxlength: 60, default: null },
    owner: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    tags: { type: [String], default: [] },
    notes: { type: String, trim: true, maxlength: 5000, default: null },
    // Provenance when this contact was created automatically from a CrmLead (access/links section:
    // "Contacts from the website form and other lead sources appear here automatically") - see
    // services/crm/contactAutoCreateService.js. Never set on a manually/import-created contact.
    sourceLead: { type: Schema.Types.ObjectId, ref: 'CrmLead', default: null },
    autoCreated: { type: Boolean, default: false },

    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },

    // Soft deletion only (matches leadModel.js's own convention exactly) - "Only admins can bulk
    // import or delete contacts" (request section 4) is enforced at the route layer
    // (middleware/crmAccess.js#requireCrmRole), not by ever hard-deleting the document.
    archived: { type: Boolean, default: false },
    archivedAt: { type: Date, default: null },
    archivedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    archiveReason: { type: String, trim: true, maxlength: 300, default: null },
  },
  { timestamps: true }
);

contactSchema.index({ mobileE164: 1 });
contactSchema.index({ email: 1 });
contactSchema.index({ archived: 1 });
contactSchema.index({ owner: 1 });
contactSchema.index({ company: 1 });
contactSchema.index({ category: 1 });
contactSchema.index({ createdAt: -1 });
// Cross-column search (request section 2: "Search... on any column") - the free-text columns.
// Deliberately EXCLUDES mobileE164/email/city (gap-fill, 23 Dec 2026): MongoDB's text index
// tokenizes on word boundaries for natural-language matching, which is the wrong fit for "contains
// this digit sequence" (a phone number, where `+`/spacing differences constantly reshuffle what a
// tokenizer sees) or "contains this substring" (an email/city fragment). Those three instead get
// their OWN explicit, CONTAINS-semantics filter params (`mobile`/`email`/`city`) on
// controller/crm/contactController.js#getContacts and #exportContacts - see that file's own comment
// for the full reasoning.
contactSchema.index({ nameEn: 'text', nameAr: 'text', companyName: 'text', jobTitle: 'text', tags: 'text', notes: 'text' });

contactSchema.pre(/^find/, function (next) {
  this.populate({ path: 'owner', select: 'name email' })
    .populate({ path: 'company', select: 'name website' })
    .populate({ path: 'createdBy', select: 'name' })
    .populate({ path: 'updatedBy', select: 'name' })
    .populate({ path: 'archivedBy', select: 'name' });
  next();
});

module.exports = model('CrmContact', contactSchema);
