'use strict';

const ApiError = require('../../utils/apiError');
const categoryRegistry = require('../../utils/commercial/categoryRegistry');
const Contact = require('../../models/crm/contactModel');
const Lead = require('../../models/crm/leadModel');
const { normalizeEgyptianPhone } = require('../../utils/crm/phone');
const { GOVERNORATE_NAMES_EN } = require('../../utils/crm/constants');
const { regionForGovernorate } = require('../../utils/commercial/regions');
const { CONTACT_LEAD_SOURCES, EMAIL_PATTERN, URL_PATTERN, parseTags } = require('../../utils/crm/contactConstants');
const { findOrCreateCompany } = require('./companyService');
const { resolveCategoryKey } = require('./contactCategoryService');

// Reservia CRM Contacts tab (Developer Request, 22 Dec 2026). The service every Contact write path
// (manual create/edit form, the import pipeline, the auto-create-from-lead hook) ultimately goes
// through for validation, company/category/region resolution and the audit trail - so the rules
// below can never be bypassed by one caller forgetting to re-implement them, the same reasoning
// leadService.js's own header comment gives for centralizing Lead writes.

/** Governorate -> Deal Engine region (request: "City and region - same regions as the Deal Engine") -
 * reuses utils/commercial/regions.js directly, never a second copy of the mapping. */
function resolveRegion(governorate, explicitRegion) {
  if (governorate) {
    const hit = regionForGovernorate(governorate);
    if (hit) return hit.region;
  }
  return explicitRegion ? String(explicitRegion).trim().slice(0, 150) || null : null;
}

/** An existing, non-archived contact matching this mobile or email (first match wins), or null. */
async function findDuplicateContact({ mobileE164, email }, { excludeId = null } = {}) {
  const or = [];
  if (mobileE164) or.push({ mobileE164 });
  if (email) or.push({ email: String(email).toLowerCase() });
  if (!or.length) return null;
  const filter = { archived: { $ne: true }, $or: or };
  if (excludeId) filter._id = { $ne: excludeId };
  return Contact.findOne(filter);
}

/**
 * Validates and normalizes the fields a Contact create/edit may set. Throws ApiError(400) on any
 * format problem (request section 1: "Mobile/WhatsApp - +20 format, validated"; "Email - validated
 * format"). Resolves `company` (find-or-create, request: "linked to company record where it
 * exists"), `category` (against the live, admin-editable list) and `region` (from governorate).
 * `partial`: true for an edit (PATCH) - only the keys actually present in `input` are touched/
 * validated; false for a create, where name/mobile format (when given) are always checked.
 */
async function prepareFields(input, { userId = null, partial = false } = {}) {
  const out = {};

  if (!partial || input.nameEn !== undefined) out.nameEn = input.nameEn ? String(input.nameEn).trim().slice(0, 150) : null;
  if (!partial || input.nameAr !== undefined) out.nameAr = input.nameAr ? String(input.nameAr).trim().slice(0, 150) : null;
  if (!partial || input.jobTitle !== undefined) out.jobTitle = input.jobTitle ? String(input.jobTitle).trim().slice(0, 150) : null;
  if (!partial || input.officePhone !== undefined) out.officePhone = input.officePhone ? String(input.officePhone).trim().slice(0, 40) : null;
  if (!partial || input.city !== undefined) out.city = input.city ? String(input.city).trim().slice(0, 100) : null;
  if (!partial || input.notes !== undefined) out.notes = input.notes ? String(input.notes).trim().slice(0, 5000) : null;
  if (!partial || input.tags !== undefined) out.tags = parseTags(input.tags);

  if (!partial || input.mobile !== undefined || input.mobileE164 !== undefined) {
    const raw = input.mobile ?? input.mobileE164;
    if (raw) {
      const normalized = normalizeEgyptianPhone(raw);
      if (!normalized) throw new ApiError('Enter a valid Egyptian mobile/WhatsApp number (e.g. 01012345678 or +201012345678).', 400);
      out.mobileE164 = normalized;
    } else {
      out.mobileE164 = null;
    }
  }

  if (!partial || input.email !== undefined) {
    const email = input.email ? String(input.email).trim().toLowerCase() : null;
    if (email && (!EMAIL_PATTERN.test(email) || email.length > 200)) throw new ApiError('Enter a valid email address.', 400);
    out.email = email;
  }

  for (const [field, label] of [['website', 'Website'], ['linkedin', 'LinkedIn profile']]) {
    if (!partial || input[field] !== undefined) {
      const value = input[field] ? String(input[field]).trim().slice(0, 300) : null;
      if (value && !URL_PATTERN.test(value)) throw new ApiError(`Enter a valid ${label} URL.`, 400);
      out[field] = value;
    }
  }

  if (!partial || input.governorate !== undefined) {
    const governorate = input.governorate ? String(input.governorate).trim() : null;
    if (governorate) {
      const canonical = GOVERNORATE_NAMES_EN.find(g => g.toLowerCase() === governorate.toLowerCase());
      if (!canonical) throw new ApiError('Choose a governorate from the list.', 400);
      out.governorate = canonical;
    } else {
      out.governorate = null;
    }
  }
  if (!partial || input.governorate !== undefined || input.region !== undefined) {
    out.region = resolveRegion(out.governorate !== undefined ? out.governorate : input.governorate, input.region);
  }

  if (!partial || input.leadSource !== undefined) {
    const leadSource = input.leadSource ? String(input.leadSource).trim() : null;
    if (leadSource && !CONTACT_LEAD_SOURCES.includes(leadSource)) throw new ApiError(`Lead source must be one of: ${CONTACT_LEAD_SOURCES.join(', ')}.`, 400);
    out.leadSource = leadSource;
  }

  if (!partial || input.category !== undefined) {
    const category = input.category ? await resolveCategoryKey(input.category) : null;
    if (input.category && !category) throw new ApiError('Choose a category from the list (or ask an admin to add it).', 400);
    out.category = category;
  }

  if (!partial || input.owner !== undefined) out.owner = input.owner || null;

  if (!partial || input.company !== undefined || input.companyName !== undefined) {
    const companyName = input.companyName !== undefined ? input.companyName : input.company;
    if (companyName && typeof companyName === 'string' && companyName.trim()) {
      const company = await findOrCreateCompany(companyName, { userId });
      out.company = company._id;
      out.companyName = company.name;
    } else if (companyName === null || companyName === '') {
      out.company = null;
      out.companyName = null;
    }
  }

  return out;
}

function assertHasAName(fields, existing) {
  const nameEn = fields.nameEn !== undefined ? fields.nameEn : existing?.nameEn;
  const nameAr = fields.nameAr !== undefined ? fields.nameAr : existing?.nameAr;
  if (!nameEn && !nameAr) throw new ApiError('Enter the contact\'s name (English or Arabic).', 400);
}

async function createContact(input, { userId = null } = {}) {
  const fields = await prepareFields(input, { userId, partial: false });
  assertHasAName(fields);
  if (fields.mobileE164 || fields.email) {
    const dup = await findDuplicateContact({ mobileE164: fields.mobileE164, email: fields.email });
    if (dup) {
      throw new ApiError(
        `A contact with this ${dup.mobileE164 === fields.mobileE164 && fields.mobileE164 ? 'mobile number' : 'email'} already exists (${dup.nameEn || dup.nameAr || dup.mobileE164}). Edit that contact instead, or use Import if this is a bulk update.`,
        409
      );
    }
  }
  const contact = await Contact.create({ ...fields, createdBy: userId, updatedBy: userId });
  return Contact.findById(contact._id);
}

async function getContactById(id) {
  const contact = await Contact.findById(id);
  if (!contact) throw new ApiError('Contact not found.', 404);
  return contact;
}

async function updateContact(id, input, { userId = null } = {}) {
  const contact = await Contact.findById(id);
  if (!contact) throw new ApiError('Contact not found.', 404);
  const fields = await prepareFields(input, { userId, partial: true });
  assertHasAName(fields, contact);
  if (fields.mobileE164 || fields.email) {
    const dup = await findDuplicateContact({ mobileE164: fields.mobileE164 || undefined, email: fields.email || undefined }, { excludeId: contact._id });
    if (dup) throw new ApiError(`Another contact already uses this mobile number or email (${dup.nameEn || dup.nameAr || dup.mobileE164}).`, 409);
  }
  Object.assign(contact, fields, { updatedBy: userId });
  await contact.save();
  return Contact.findById(contact._id);
}

async function setContactArchived(id, archived, { userId = null, reason = null } = {}) {
  const contact = await Contact.findById(id);
  if (!contact) throw new ApiError('Contact not found.', 404);
  if (archived && !String(reason || '').trim()) throw new ApiError('A reason is required to delete/archive a contact.', 400);
  contact.archived = !!archived;
  contact.archivedAt = archived ? new Date() : null;
  contact.archivedBy = archived ? userId : null;
  contact.archiveReason = archived ? String(reason).trim().slice(0, 300) : null;
  contact.updatedBy = userId;
  await contact.save();
  return Contact.findById(contact._id);
}

/**
 * "Linked leads and deals - shown on the contact card" (request section 1). Derived at READ time by
 * matching CrmLead.phoneE164 against this contact's mobileE164 - deliberately never stored on the
 * Contact (no schema change to leadModel.js), so it can never go stale and the Lead's own
 * intake/merge logic never has to know Contacts exist. A lead's `commercial.project` (set once the
 * deal reaches Proposal sent - services/crm/commercialHandoffService.js) is surfaced as the matching
 * "deal".
 *
 * Opus review (22 Dec 2026, finding 2): this list must apply the SAME visibility rules
 * controller/crm/leadController.js already enforces on the Lead itself, or the contact card becomes
 * a side door around them - an archived lead is only hidden from `getLeadById` for everyone but the
 * MD (leadController.js's own "Direct-URL protection" comment), and a `technical` role may only see
 * leads with a technical task assigned to them (`assertCanViewLead`). `viewer` is required (not
 * optional-with-a-permissive-default) so a call site can never forget to pass it and silently leak.
 */
async function linkedLeadsAndDeals(contact, viewer) {
  if (!contact.mobileE164) return { leads: [], deals: [] };
  const leads = await Lead.find({ phoneE164: contact.mobileE164 })
    .select('refCode name phoneE164 stage valueEgp channel source archived technicalAssignee createdAt commercial.project commercial.projectCode commercial.dealNumber')
    .sort({ createdAt: -1 })
    .lean();
  // Lead's own pre(/^find/) hook (leadModel.js) auto-populates technicalAssignee into {_id, name}
  // on every query against this model, including this one - `sameId` (the exact helper
  // leadController.js's own assertCanViewLead uses) handles both that populated shape and a raw id.
  const sameId = (a, b) => !!a && !!b && String(a._id || a) === String(b._id || b);
  const visible = leads.filter(l => {
    if (l.archived && viewer.crmRole !== 'md') return false; // matches getLeadById's archived gate
    if (viewer.crmRole === 'technical' && !sameId(l.technicalAssignee, viewer.userId)) return false; // matches assertCanViewLead
    return true;
  });
  const projectIds = visible.map(l => l.commercial?.project).filter(Boolean);
  let deals = [];
  if (projectIds.length) {
    // eslint-disable-next-line global-require -- avoids a require cycle at module load (commercial/CRM boundary)
    const CommercialProject = require('../../models/commercial/commercialProjectModel');
    deals = await CommercialProject.find({ _id: { $in: projectIds } })
      .select('projectCode name dealNumber category outcome estimatedKwp')
      .lean();
  }
  await categoryRegistry.load();
  deals = deals.map(d => ({ ...d, category: categoryRegistry.canonical(d.category) }));
  return {
    leads: visible.map(l => ({ _id: l._id, refCode: l.refCode, name: l.name, phoneE164: l.phoneE164, stage: l.stage, valueEgp: l.valueEgp, archived: !!l.archived, createdAt: l.createdAt })),
    deals,
  };
}

async function getContactDetail(id, viewer) {
  const contact = await getContactById(id);
  const links = await linkedLeadsAndDeals(contact, viewer);
  return { contact, ...links };
}

/**
 * "A new lead or deal can be created straight from a contact" (request section 4). Deal Engine
 * project creation in this codebase always starts from a CrmLead (services/crm/commercialHandoffService.js
 * creates the CommercialProject automatically once that lead reaches Proposal sent) - a Contact has
 * no category/customer/system-size inputs a CommercialProject needs directly, so "create a deal"
 * and "create a lead" are the SAME entry point here: ensure a Lead exists for this contact's mobile
 * number, then the user continues the normal Pipeline flow (Qualified -> ... -> Proposal sent) to
 * actually produce a Deal Engine deal. `linkOnly`: when a lead for this phone already exists, it is
 * simply returned (never duplicated - leadService.intakeLead's own dedupe already guarantees this,
 * this flag only controls the response message).
 */
async function createLeadFromContact(id, input, { userId = null } = {}) {
  const contact = await getContactById(id);
  if (!contact.mobileE164) throw new ApiError('This contact has no mobile/WhatsApp number - add one before creating a lead.', 400);
  // eslint-disable-next-line global-require -- avoids a require cycle at module load (leadService requires nothing from here, but keeps the dependency lazy and explicit at the call site)
  const leadService = require('./leadService');
  const existing = await Lead.findOne({ phoneE164: contact.mobileE164 }).lean();
  const result = await leadService.intakeLead(
    {
      name: input?.name || contact.nameEn || contact.nameAr || undefined,
      phone: contact.mobileE164,
      email: contact.email || undefined,
      channel: input?.channel || 'referral',
      source: input?.source || 'Referral',
      segment: input?.segment,
      governorate: contact.governorate || undefined,
    },
    { userId }
  );
  return { lead: result.lead, created: result.created, alreadyExisted: !!existing };
}

/** "Create deal from contact" - see createLeadFromContact's header comment for why this is the same operation. */
const createDealFromContact = createLeadFromContact;

module.exports = {
  createContact,
  updateContact,
  getContactById,
  getContactDetail,
  setContactArchived,
  linkedLeadsAndDeals,
  findDuplicateContact,
  resolveRegion,
  prepareFields,
  createLeadFromContact,
  createDealFromContact,
};
