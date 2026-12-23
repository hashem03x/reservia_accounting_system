'use strict';

const Contact = require('../../models/crm/contactModel');
const { contactSourceForLead } = require('../../utils/crm/contactConstants');

// Reservia CRM Contacts tab (Developer Request section 4: "Contacts from the website form and
// other lead sources appear here automatically"). A best-effort, try/caught hook - called from
// THREE places: services/crm/leadIntakeService.js#processIntake (website/Meta/TikTok/Google Ads/
// CSV intake - every automated/CSV door that goes through the unified intake),
// controller/crm/leadController.js#createLead (the manual "New Lead" form), and
// services/crm/whatsappService.js#handleInboundMessage (WhatsApp inbound messages call
// services/crm/leadService.js#intakeLead DIRECTLY, not processIntake, so it needs its own call -
// a wiring gap found and fixed 23 Dec 2026: every WhatsApp-originated lead previously never got a
// Contacts companion record despite this file's own, then-incorrect claim that processIntake
// covered it). Deliberately NEVER from inside services/crm/leadService.js#intakeLead itself, so
// the heavily-tested Lead intake/merge/dedupe logic gains not one single new line, and a future
// bug in Contacts can never break lead intake.
//
// Idempotent and duplicate-safe: matches an existing contact by mobile (then email) FIRST - a lead
// that merges into an existing lead (a repeat enquiry) calls this again on every repeat, and it must
// never create a second contact for the same person. Swallows every error itself (logged, never
// thrown) - a Contacts bug must never fail or roll back a lead intake, which is the one thing this
// whole file exists to guarantee.
async function autoCreateContactFromLead(lead, { userId = null } = {}) {
  try {
    if (!lead?.phoneE164) return null;
    const or = [{ mobileE164: lead.phoneE164 }];
    if (lead.email) or.push({ email: String(lead.email).toLowerCase() });
    const existing = await Contact.findOne({ $or: or });
    if (existing) return existing;

    const contact = await Contact.create({
      nameEn: lead.name || null,
      mobileE164: lead.phoneE164,
      email: lead.email || null,
      governorate: lead.governorate || null,
      leadSource: contactSourceForLead(lead),
      owner: lead.owner?._id || lead.owner || null,
      sourceLead: lead._id,
      autoCreated: true,
      createdBy: userId,
      updatedBy: userId,
    });
    return contact;
  } catch (err) {
    // Best-effort: a lead must always be created/merged successfully whether or not its Contact
    // companion could be. Logged for operational visibility only.
    console.error(`[CRM contacts] auto-create-from-lead failed for lead ${lead?.refCode || lead?._id}: ${err.message}`);
    return null;
  }
}

module.exports = { autoCreateContactFromLead };
