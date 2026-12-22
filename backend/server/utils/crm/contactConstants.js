'use strict';

// Reservia CRM - Contacts tab (Developer Request, 22 Dec 2026: "Please add a new Contacts tab to
// the CRM toolbar, holding all Reservia contacts in one spreadsheet-style list, with upload from
// Excel."). Shared vocabulary for the Contact/Company/Category models, services and validators -
// same "one source of truth" convention as utils/crm/constants.js (CrmLead's own vocabulary file).

// Developer request section 1: "Category... (editable list)". Deliberately a small, admin-editable
// DATABASE collection (CrmContactCategory model) rather than a hard Mongoose `enum:` - a new
// category (the request already anticipates this: "editable list") must never need a code deploy.
// This is the SEED the collection is populated with the first time it's read empty
// (services/crm/contactCategoryService.js#ensureSeeded) - exactly the categories the request lists,
// in the same order. `key` is the stable machine identifier stored on Contact.category; `system:
// true` marks a seeded default (it can be deactivated by an admin, like any other, but is always
// re-seeded if the collection is ever found completely empty - it is never hard-deleted by the seed
// itself).
const DEFAULT_CONTACT_CATEGORIES = [
  { key: 'client', labelEn: 'Client', labelAr: 'عميل', order: 1 },
  { key: 'prospect', labelEn: 'Prospect', labelAr: 'عميل محتمل', order: 2 },
  { key: 'supplier', labelEn: 'Supplier', labelAr: 'مورد', order: 3 },
  { key: 'dealer_well_driller', labelEn: 'Dealer / Well Driller', labelAr: 'موزع / حفار آبار', order: 4 },
  { key: 'partner', labelEn: 'Partner', labelAr: 'شريك', order: 5 },
  { key: 'consultant', labelEn: 'Consultant', labelAr: 'استشاري', order: 6 },
  { key: 'government_authority', labelEn: 'Government / Authority', labelAr: 'جهة حكومية', order: 7 },
  { key: 'media', labelEn: 'Media', labelAr: 'إعلام', order: 8 },
  { key: 'other', labelEn: 'Other', labelAr: 'أخرى', order: 9 },
];

// Developer request section 1: "Lead source: Website, WhatsApp, Meta, TikTok, LinkedIn, Referral,
// Event, Other". Deliberately its OWN list, not a re-export of CrmLead's SOURCES
// (utils/crm/constants.js) - the request names a DIFFERENT set (adds LinkedIn and Event; omits
// Google Ads/Organic/Direct), because a Contact's "Lead source" answers "how did we first meet this
// person", a simpler question than a Lead's ad-attribution SOURCES list (which exists to drive
// cost-per-lead reporting by ad platform). Keeping them separate means a future change to either
// vocabulary (e.g. Lead gains a new ad platform) never silently changes the other's meaning.
const CONTACT_LEAD_SOURCES = ['Website', 'WhatsApp', 'Meta', 'TikTok', 'LinkedIn', 'Referral', 'Event', 'Other'];

// Maps a Lead's (channel, source) onto the Contact's OWN leadSource vocabulary above, for the
// auto-create-from-lead hook (services/crm/contactAutoCreateService.js). Lead channels/sources this
// codebase already tracks (utils/crm/constants.js CHANNELS/SOURCES) that have no direct Contact
// equivalent (e.g. Google Ads, Organic, Direct, phone/walk_in/dealer/outreach/email) fall back to
// 'Other' - a Contact's Lead source is a coarser, human-facing field, not a full re-statement of the
// Lead's own ad-attribution data (which stays on the linked Lead itself, shown via "Linked leads").
function contactSourceForLead(lead) {
  if (!lead) return 'Other';
  if (lead.channel === 'whatsapp') return 'WhatsApp';
  if (lead.channel === 'web_form' || lead.channel === 'landing_page') return 'Website';
  if (lead.channel === 'referral') return 'Referral';
  if (lead.channel === 'event') return 'Event';
  if (lead.channel === 'ad_lead_form') {
    if (lead.source === 'Meta Ads') return 'Meta';
    if (lead.source === 'TikTok') return 'TikTok';
    return 'Other'; // Google Ads and anything else - no Contact equivalent.
  }
  return 'Other';
}

// Simple, pragmatic format checks (not full RFC validation) - matches this codebase's existing
// EMAIL_PATTERN convention (see utils/validators/import/crmLeadImportSchema.js).
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Accepts with or without a scheme (a user typing "linkedin.com/in/x" should not be rejected).
const URL_PATTERN = /^(https?:\/\/)?[^\s]+\.[^\s]{2,}$/i;

/** Normalizes a free-text company name into its de-duplication key (CrmCompany.nameKey). Trims,
 * collapses internal whitespace, and lowercases - "Delta  Solar" and "delta solar" are the SAME
 * company record (developer request: "Company: free text, linked to company record where it
 * exists" - the whole point is to avoid creating a second company for a typing/casing variant). */
function companyNameKey(name) {
  return String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Splits a free-text Tags cell/field into a clean array - comma OR semicolon separated, trimmed,
 * empties dropped, de-duplicated (case-insensitive) while keeping the first-seen casing. */
function parseTags(value) {
  if (Array.isArray(value)) value = value.join(',');
  const parts = String(value || '').split(/[,;]+/).map(t => t.trim()).filter(Boolean);
  const seen = new Set();
  const out = [];
  for (const p of parts) {
    const key = p.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p.slice(0, 50));
  }
  return out.slice(0, 30);
}

module.exports = {
  DEFAULT_CONTACT_CATEGORIES,
  CONTACT_LEAD_SOURCES,
  contactSourceForLead,
  EMAIL_PATTERN,
  URL_PATTERN,
  companyNameKey,
  parseTags,
};
