const mongoose = require('mongoose');
const asyncHandler = require('express-async-handler');
const Contact = require('../../models/crm/contactModel');
const factory = require('../handlersFactory');
const ApiError = require('../../utils/apiError');
const apiResponse = require('../../utils/apiResponse');
const contactService = require('../../services/crm/contactService');
const categoryService = require('../../services/crm/contactCategoryService');
const companyService = require('../../services/crm/companyService');
const exportToCsv = require('../../utils/exportToCsv');
const { sanitizeCell } = require('../../services/crm/leadExportService');

// Reservia CRM Contacts tab (Developer Request, 22 Dec 2026). Mirrors controller/crm/leadController.js's
// own shape (factory.getAll + a hand-built filter object, the same apiResponse envelope) so the
// Contacts API reads like a natural extension of the existing CRM, not a new pattern.

// Opus review (22 Dec 2026, finding 8): matches leadController.js's own ARCHIVE_VISIBILITY_ROLES -
// archive on a Contact IS delete ("only admins can bulk import or delete contacts", the route's own
// CRM_CONTACT_ADMIN_ROLES), so a role that cannot archive/restore a contact must not be able to
// list or export one either by asking for includeArchived.
const CONTACT_ARCHIVE_VISIBILITY_ROLES = ['md', 'admin'];

const escapeRegExp = value => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Gap-fill (23 Dec 2026) - search/filter breadth: Mobile/WhatsApp, Email, City. Deliberately NOT
// added to contactModel.js's own $text index alongside nameEn/nameAr/companyName/jobTitle/tags/
// notes: a MongoDB text index tokenizes on word boundaries and is built for natural-language
// matching, not for "contains this digit sequence" or "contains this email fragment" lookups - a
// phone number's meaningful unit IS its digit sequence (which `+`/spacing differences constantly
// reshuffle), and an email's useful search unit is often a SUBSTRING (a domain, a local part) that
// text-index tokenization would split unpredictably. Separate explicit filter params, each with the
// matching semantics for its field, are the sensible fit instead - mirrors the existing
// governorate/region/leadSource filter pattern, just with CONTAINS semantics where an exact-match
// controlled vocabulary doesn't apply (mobile/email/city are all free text, unlike those three).
//
// `mobile`: tolerant of the common input variations (with/without +20, 0020, or a local leading 0) -
// strips exactly those prefixes (never the leading "20" of a genuine local fragment, which would be
// ambiguous for a partial search) before a CONTAINS match against the stored digits.
function mobileSearchRegex(raw) {
  let digits = String(raw || '').replace(/\D+/g, '');
  if (!digits) return null;
  if (digits.startsWith('00')) digits = digits.slice(2);
  else if (digits.startsWith('0')) digits = digits.slice(1);
  return new RegExp(escapeRegExp(digits), 'i');
}

// request section 2 "spreadsheet view... search, sort and filter on any column" - cross-column
// search via the model's own text index (contactModel.js), same approach as CrmLead's own `q`.
const listContacts = factory.getAll(Contact, 'CrmContact');
exports.getContacts = (req, res, next) => {
  const filter = {};
  const { q, category, owner, company, governorate, region, leadSource, mobile, email, city, includeArchived } = req.query;
  if (q) filter.$text = { $search: q };
  if (category) filter.category = String(category).toLowerCase();
  if (owner) {
    if (!mongoose.Types.ObjectId.isValid(String(owner))) return next(new ApiError('Invalid owner id.', 400));
    filter.owner = owner;
  }
  if (company) {
    if (!mongoose.Types.ObjectId.isValid(String(company))) return next(new ApiError('Invalid company id.', 400));
    filter.company = company;
  }
  if (governorate) filter.governorate = governorate;
  if (region) filter.region = region;
  if (leadSource) filter.leadSource = leadSource;
  // Independent review (23 Dec 2026): trim BEFORE the truthiness check, not after - `?email=%20`
  // used to pass `if (email)` (a space is truthy), then trim to '', then `$regex: ''` matches every
  // document with an email at all rather than none - inconsistent with `mobile`'s own "no usable
  // value - match nothing" guard two lines below. email/city now follow the same rule.
  if (mobile) filter.mobileE164 = mobileSearchRegex(mobile) || /$^/; // no digits given - match nothing rather than everything
  const emailTrimmed = email ? String(email).trim() : '';
  if (emailTrimmed) filter.email = { $regex: escapeRegExp(emailTrimmed), $options: 'i' };
  const cityTrimmed = city ? String(city).trim() : '';
  if (cityTrimmed) filter.city = { $regex: escapeRegExp(cityTrimmed), $options: 'i' };
  if (!((includeArchived === '1' || includeArchived === 'true') && CONTACT_ARCHIVE_VISIBILITY_ROLES.includes(req.crmRole))) filter.archived = { $ne: true };
  ['q', 'category', 'owner', 'company', 'governorate', 'region', 'leadSource', 'mobile', 'email', 'city', 'includeArchived'].forEach(k => delete req.query[k]);
  req.filterObject = filter;
  return listContacts(req, res, next);
};

exports.getContactById = asyncHandler(async (req, res) => {
  // Opus review (22 Dec 2026, finding 2): the viewer's role/id must reach linkedLeadsAndDeals so it
  // can apply the same archived/technical-assignee visibility rules leadController.js enforces on
  // the Lead directly - see contactService.js's own header comment on linkedLeadsAndDeals.
  const { contact, leads, deals } = await contactService.getContactDetail(req.params.id, { crmRole: req.crmRole, userId: req.user._id });
  res.status(200).json(apiResponse('Contact retrieved successfully', true, { contact, linkedLeads: leads, linkedDeals: deals }));
});

exports.createContact = asyncHandler(async (req, res) => {
  const contact = await contactService.createContact(req.body, { userId: req.user._id });
  res.status(201).json(apiResponse('Contact created successfully', true, contact));
});

exports.updateContact = asyncHandler(async (req, res) => {
  const contact = await contactService.updateContact(req.params.id, req.body, { userId: req.user._id });
  res.status(200).json(apiResponse('Contact updated successfully', true, contact));
});

// request section 4: "Only admins can bulk import or delete contacts" - route-gated
// (requireCrmRole('md', 'admin') on routes/crm/contactRoute.js); soft delete only, mirrors
// leadService.js#setLeadArchived exactly.
exports.archiveContact = asyncHandler(async (req, res) => {
  const contact = await contactService.setContactArchived(req.params.id, true, { userId: req.user._id, reason: req.body.reason });
  res.status(200).json(apiResponse('Contact deleted (archived) successfully', true, contact));
});

exports.restoreContact = asyncHandler(async (req, res) => {
  const contact = await contactService.setContactArchived(req.params.id, false, { userId: req.user._id });
  res.status(200).json(apiResponse('Contact restored successfully', true, contact));
});

// request section 4: "A new lead or deal can be created straight from a contact" - see
// contactService.js#createLeadFromContact's header comment for why both actions are the same
// operation in this codebase (a Contact has no category/customer/system-size inputs a Deal Engine
// project needs directly; a Lead is the one real entry point into Deal Engine project creation).
exports.createLeadFromContact = asyncHandler(async (req, res) => {
  const { lead, created, alreadyExisted } = await contactService.createLeadFromContact(req.params.id, req.body, { userId: req.user._id });
  const message = alreadyExisted ? 'A lead for this contact already exists - linked.' : created ? 'Lead created and linked to this contact.' : 'Lead created and linked to this contact.';
  res.status(created ? 201 : 200).json(apiResponse(message, true, lead));
});
exports.createDealFromContact = exports.createLeadFromContact;

// ---------------------------------------------------------------- Companies (typeahead)

exports.searchCompanies = asyncHandler(async (req, res) => {
  const companies = await companyService.searchCompanies(req.query.q, 15);
  res.status(200).json(apiResponse('Companies', true, companies));
});

// ---------------------------------------------------------------- Categories (request section 1: "editable list")

exports.listCategories = asyncHandler(async (req, res) => {
  const categories = await categoryService.listCategories({ includeInactive: req.crmRole === 'md' || req.crmRole === 'admin' });
  res.status(200).json(apiResponse('Contact categories', true, categories));
});

exports.createCategory = asyncHandler(async (req, res) => {
  const category = await categoryService.createCategory(req.body, { userId: req.user._id });
  res.status(201).json(apiResponse('Category created successfully', true, category));
});

exports.updateCategory = asyncHandler(async (req, res) => {
  const category = await categoryService.updateCategory(req.params.id, req.body);
  res.status(200).json(apiResponse('Category updated successfully', true, category));
});

// ---------------------------------------------------------------- Export (request section 2: "Export the current view to Excel")

// Default column order mirrors the request's own field table (section 1). `columns` (optional,
// comma-separated) lets the frontend export exactly the columns currently visible/filtered in the
// grid - "the CURRENT VIEW", not necessarily every column that exists.
const EXPORT_COLUMNS = [
  { key: 'NameEN', get: c => c.nameEn },
  { key: 'NameAR', get: c => c.nameAr },
  { key: 'JobTitle', get: c => c.jobTitle },
  { key: 'Company', get: c => c.companyName || c.company?.name },
  { key: 'Category', get: c => c.category },
  // Not sanitized (see sanitizeCell call below) - a normalized +20... number always starts with
  // '+', which sanitizeCell would otherwise treat as a formula-injection risk and corrupt (same
  // reasoning services/crm/leadExportService.js documents for CrmLead.phoneE164).
  { key: 'Mobile', get: c => c.mobileE164, raw: true },
  { key: 'OfficePhone', get: c => c.officePhone },
  { key: 'Email', get: c => c.email },
  { key: 'Website', get: c => c.website },
  { key: 'LinkedIn', get: c => c.linkedin },
  { key: 'City', get: c => c.city },
  { key: 'Governorate', get: c => c.governorate },
  { key: 'Region', get: c => c.region },
  { key: 'LeadSource', get: c => c.leadSource },
  { key: 'Owner', get: c => c.owner?.name },
  { key: 'Tags', get: c => (c.tags || []).join('; ') },
  { key: 'Notes', get: c => c.notes },
  { key: 'CreatedAt', get: c => (c.createdAt ? new Date(c.createdAt).toISOString() : '') },
  { key: 'CreatedBy', get: c => c.createdBy?.name },
  { key: 'UpdatedAt', get: c => (c.updatedAt ? new Date(c.updatedAt).toISOString() : '') },
  { key: 'UpdatedBy', get: c => c.updatedBy?.name },
];

exports.exportContacts = asyncHandler(async (req, res, next) => {
  const filter = {};
  const { q, category, owner, company, governorate, region, leadSource, mobile, email, city, includeArchived, columns } = req.query;
  if (q) filter.$text = { $search: q };
  if (category) filter.category = String(category).toLowerCase();
  if (owner && mongoose.Types.ObjectId.isValid(String(owner))) filter.owner = owner;
  if (company && mongoose.Types.ObjectId.isValid(String(company))) filter.company = company;
  if (governorate) filter.governorate = governorate;
  if (region) filter.region = region;
  if (leadSource) filter.leadSource = leadSource;
  if (mobile) filter.mobileE164 = mobileSearchRegex(mobile) || /$^/;
  const exportEmailTrimmed = email ? String(email).trim() : '';
  if (exportEmailTrimmed) filter.email = { $regex: escapeRegExp(exportEmailTrimmed), $options: 'i' };
  const exportCityTrimmed = city ? String(city).trim() : '';
  if (exportCityTrimmed) filter.city = { $regex: escapeRegExp(exportCityTrimmed), $options: 'i' };
  if (!((includeArchived === '1' || includeArchived === 'true') && CONTACT_ARCHIVE_VISIBILITY_ROLES.includes(req.crmRole))) filter.archived = { $ne: true };

  const wanted = columns ? String(columns).split(',').map(c => c.trim()).filter(Boolean) : null;
  const selected = wanted ? EXPORT_COLUMNS.filter(c => wanted.includes(c.key)) : EXPORT_COLUMNS;
  if (!selected.length) return next(new ApiError('No valid columns selected for export.', 400));

  const contacts = await Contact.find(filter).sort({ createdAt: -1 }).lean();
  if (!contacts.length) return next(new ApiError('No contacts match the current view.', 404));
  const headers = selected.map(c => c.key);
  const rows = contacts.map(c => selected.map(col => (col.raw ? col.get(c) || '' : sanitizeCell(col.get(c)))));
  await exportToCsv(res, `reservia-crm-contacts-${new Date().toISOString().slice(0, 10)}.csv`, headers, rows);
});
