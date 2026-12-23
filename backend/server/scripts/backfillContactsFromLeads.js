/**
 * Reservia CRM Contacts tab - backfill (Developer Request, 22 Dec 2026, section 4: "Contacts from
 * the website form and other lead sources appear here automatically"). services/crm/
 * contactAutoCreateService.js#autoCreateContactFromLead only ever fires from its two live call
 * sites (services/crm/leadIntakeService.js#processIntake and controller/crm/leadController.js
 * #createLead) - i.e. only on a BRAND-NEW lead-intake/merge event or a manually created lead. Any
 * CrmLead that already existed in the database before that hook shipped never triggered it and so
 * has no Contact companion. This script closes that gap, once, for every pre-existing lead.
 *
 * Deliberately calls the REAL hook (autoCreateContactFromLead) rather than re-implementing its
 * match-by-mobile-then-email / create logic a second time here - a future change to that matching
 * rule (contactAutoCreateService.js) can then never drift out of sync between the live hook and
 * this backfill.
 *
 * Idempotent and safely re-runnable: autoCreateContactFromLead() itself guarantees a lead whose
 * Contact already exists (created by this very backfill on an earlier run, by the live hook,
 * manually, or by import) is left completely untouched - it returns the EXISTING match, never
 * writes over it. Running this script every day forever creates nothing new once every
 * pre-existing lead has been swept at least once.
 *
 * Within-this-run collisions (two pre-existing leads that would resolve to the SAME contact - e.g.
 * sharing an email across two different phone numbers) are tracked with a `virtual` map, the same
 * pattern services/crm/contactImportService.js's own `writtenThisRun` uses for the identical
 * problem - this keeps a --dry-run report and a real --yes run in agreement with each other.
 *
 * Report-only by default. Writes only with --yes (matches db:backfill-journal-line-projects's own
 * convention - a backfill that creates real documents should never run silently).
 *
 * Usage:
 *   npm run db:backfill-contacts-from-leads            # report only
 *   npm run db:backfill-contacts-from-leads -- --yes   # apply
 */
'use strict';

const mongoose = require('mongoose');
const { loadEnv, SafetyError, assertDbUriConfigured, assertSafeDatabaseName, assertNotLeopardDatabase } = require('./lib/dbSafety');

async function backfillContactsFromLeads({ apply = process.argv.includes('--yes'), connect = true } = {}) {
  if (connect) {
    loadEnv();
    assertDbUriConfigured();
    console.log('Connecting to database...');
    await mongoose.connect(process.env.DB_URI);
    const { connection } = mongoose;
    const dbName = assertSafeDatabaseName(connection);
    console.log(`Connected (host: ${connection.host}, db: ${dbName}).`);
    await assertNotLeopardDatabase(connection);
  }

  // eslint-disable-next-line global-require
  const Lead = require('../models/crm/leadModel');
  // eslint-disable-next-line global-require
  const Contact = require('../models/crm/contactModel');
  // eslint-disable-next-line global-require
  const { autoCreateContactFromLead } = require('../services/crm/contactAutoCreateService');

  // Archived leads are excluded - an archived lead is the MD's own "this was a mistake/spam" call
  // (leadModel.js's own archive convention); backfilling a Contact for one would just resurface it.
  const leads = await Lead.find({ archived: { $ne: true } })
    .select('_id refCode name phoneE164 email governorate owner channel source')
    .sort({ createdAt: 1 })
    .lean();

  const counts = { created: 0, linkedExisting: 0, alreadyLinked: 0, skipped: 0 };
  const log = { created: [], linkedExisting: [], skipped: [] };

  // Same-run collision tracking (contactImportService.js's own `writtenThisRun` pattern) - a second
  // pre-existing lead in THIS run that shares a mobile/email with one processed earlier is reported
  // (and, in --yes mode, actually resolved) against that same contact, never counted as a second create.
  const virtual = { byMobile: new Map(), byEmail: new Map() };

  for (const lead of leads) {
    if (!lead.phoneE164) {
      counts.skipped += 1;
      log.skipped.push({ refCode: lead.refCode, leadId: String(lead._id), reason: 'no phone number on the lead' });
      continue; // eslint-disable-line no-continue
    }

    const emailKey = lead.email ? String(lead.email).toLowerCase() : null;
    const virtualHit = virtual.byMobile.get(lead.phoneE164) || (emailKey && virtual.byEmail.get(emailKey));

    // existingBefore: the real database snapshot BEFORE this lead is processed - used to decide
    // which of the three "found something" buckets this lead falls into. A virtual hit (a contact
    // this same run already created/confirmed, not yet reflected in a fresh DB read in --dry-run
    // mode) is treated identically to a real pre-existing contact.
    const existingBefore = virtualHit
      ? { _id: virtualHit.contactId, sourceLead: virtualHit.sourceLeadId }
      : await Contact.findOne({ $or: [{ mobileE164: lead.phoneE164 }, ...(emailKey ? [{ email: emailKey }] : [])] })
          .select('_id sourceLead')
          .lean();

    let contact = null;
    if (apply) {
      // The REAL write, through the exact same hook every live lead-intake call site uses - see
      // header comment. Best-effort by design (it swallows its own errors) - null means it failed.
      contact = await autoCreateContactFromLead(lead);
      if (!contact) {
        counts.skipped += 1;
        log.skipped.push({ refCode: lead.refCode, leadId: String(lead._id), reason: 'auto-create failed - see the [CRM contacts] error logged above' });
        continue; // eslint-disable-line no-continue
      }
    }

    if (existingBefore && String(existingBefore.sourceLead || '') === String(lead._id)) {
      counts.alreadyLinked += 1;
    } else if (existingBefore) {
      // Independent review (23 Dec 2026): NOTHING is written here - autoCreateContactFromLead
      // returns the existing match as-is (contactAutoCreateService.js), and Contact has a single
      // `sourceLead` set once at creation, so a second matching lead has no field to claim. This
      // bucket means "this lead's mobile/email already matches an existing contact created by a
      // DIFFERENT lead" - genuinely useful to know, but it is a report, not an action.
      counts.linkedExisting += 1;
      log.linkedExisting.push({ refCode: lead.refCode, leadId: String(lead._id), contactId: String(existingBefore._id) });
    } else {
      counts.created += 1;
      log.created.push({ refCode: lead.refCode, leadId: String(lead._id) });
    }

    // Register this lead's outcome for later leads in this same run to match against - in --yes
    // mode this is the Contact actually written; in --dry-run it is the best-known contact id (the
    // pre-existing match, or null for a hypothetical new one - still enough for the mobile/email
    // collision check above to work correctly).
    const token = { contactId: contact?._id || existingBefore?._id || null, sourceLeadId: contact ? lead._id : existingBefore?.sourceLead || null };
    virtual.byMobile.set(lead.phoneE164, token);
    if (emailKey) virtual.byEmail.set(emailKey, token);
  }

  console.log(`\nNon-archived leads scanned: ${leads.length}`);
  console.log(`  ${apply ? 'Created' : 'Would create'} a new Contact:                 ${counts.created}`);
  console.log(`  Matches an EXISTING Contact (no write - already has a source lead): ${counts.linkedExisting}`);
  console.log(`  Already linked to this exact lead (no-op):    ${counts.alreadyLinked}`);
  console.log(`  Skipped (no phone number on the lead):        ${counts.skipped}`);
  console.log(apply ? '\nApplied.' : '\nReport only: no changes made. Re-run with --yes to apply.');

  return { apply, totalLeads: leads.length, ...counts, log };
}

if (require.main === module) {
  backfillContactsFromLeads()
    .then(async () => {
      await mongoose.disconnect();
      process.exit(0);
    })
    .catch(async err => {
      console.error('\ndb:backfill-contacts-from-leads failed:');
      console.error(err instanceof SafetyError ? err.message : `${err.name}: ${err.message}`);
      await mongoose.disconnect().catch(() => {});
      process.exit(1);
    });
}

module.exports = { backfillContactsFromLeads };
