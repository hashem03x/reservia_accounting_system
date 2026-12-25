'use strict';

const crypto = require('crypto');
const mongoose = require('mongoose');
const ApiError = require('../../utils/apiError');
const Lead = require('../../models/crm/leadModel');
const Activity = require('../../models/crm/activityModel');
const StageHistory = require('../../models/crm/stageHistoryModel');
const User = require('../../models/userModel');
const { normalizeEgyptianPhone } = require('../../utils/crm/phone');
const { addWorkingHours } = require('../../utils/crm/workingHours');
const { generateRefCode } = require('../../utils/crm/refCode');
const { evaluateStageTransition, canOverride, canSuperAdminOverride, STAGES, STAGE_LABELS } = require('../../utils/crm/stageRules');
const { logOverride } = require('../system/superAdminAuditService');
const auditService = require('../system/auditService');
const { trackEvent } = require('./amplitudeService');
const { pickAutoAssignee, notifyAssignment, notifyReassignment, notifyUnassigned, notifyReopened, assignmentStrategy, AUTO_ASSIGN_CHANNELS } = require('./leadAssignmentService');
const { GOVERNORATE_NAMES_EN, COMMENT_MAX_LENGTH } = require('../../utils/crm/constants');
const { sizeError, OM_DEAL_TYPES, categoryOfLead, usesKwp } = require('../../utils/crm/leadSize');
const categoryRegistry = require('../../utils/commercial/categoryRegistry');
const { systemTypeOfCategory } = require('../../utils/commercial/constants');
const { offerFirstReply, replyViaForActivityType, SLA_WORKING_HOURS, leadOriginAt, hoursToFirstReply } = require('./firstReplyService');
const { touchFromIntakeInput, isAttributable, sameTouch, HISTORY_LIMIT } = require('../../utils/crm/attribution');

/**
 * The (first, last) touches an intake carries: explicit ones (the website sends both), else one
 * touch built from the intake's own attribution fields (ad lead forms, WhatsApp, CSV, manual).
 */
function intakeTouches(input, now) {
  const first = input.firstTouch || touchFromIntakeInput(input, now);
  const last = input.lastTouch || first;
  return { first, last };
}

/** Appends touches to a history array, skipping ones identical to an entry already present; keeps the newest HISTORY_LIMIT. */
function appendHistory(history, touches) {
  const out = [...(history || [])];
  for (const t of touches) {
    if (t && !out.some(h => sameTouch(h, t))) out.push(t);
  }
  return out.slice(-HISTORY_LIMIT);
}

// Reservia CRM - lead intake, dedup/merge, activity logging and stage transitions (Developer Brief
// section 4B/4D + section 7 "Rules that must not change"). This is the one place a Lead document
// is created or re-fetched from a phone number, so every intake path (manual "New lead" form, the
// website's lead-capture call, the WhatsApp webhook, CSV import, and the Change Request 2 unified
// integration intake - services/crm/leadIntakeService.js) goes through the SAME dedupe logic and
// can never diverge into two different "is this a duplicate" implementations.

const OVERRIDE_REASON_MAX = 500;

/** A random, non-personal id for Amplitude correlation - never derived from phone/name/email. */
const newAmpDeviceId = () => crypto.randomUUID();

// A website-supplied Amplitude device id is just a correlation token, never trusted as an
// identity/auth value - but it IS stored and later replayed back to Amplitude as `device_id`
// (amplitudeService.js), so it is shape-checked rather than accepted as arbitrary attacker input:
// plain alphanumeric/hyphen/underscore/dot, a sane length. Anything else (empty, too long, or
// containing characters that have no business in a device id) falls back to a fresh random one -
// the correlation is simply lost for that one lead, never an error the visitor sees.
const AMP_DEVICE_ID_PATTERN = /^[A-Za-z0-9._-]{8,100}$/;
function resolveAmpDeviceId(candidate) {
  return typeof candidate === 'string' && AMP_DEVICE_ID_PATTERN.test(candidate) ? candidate : newAmpDeviceId();
}

function shapeLead(lead) {
  if (!lead) return null;
  const obj = typeof lead.toObject === 'function' ? lead.toObject() : lead;
  return obj;
}

const cairoTimeLabel = date =>
  new Date(date).toLocaleString('en-GB', { timeZone: 'Africa/Cairo', dateStyle: 'medium', timeStyle: 'short' });

/**
 * The original-submission instant for a new lead. A supplied time (ad form / CSV / webhook) is
 * honoured when it is in the past; a future time (clock skew, a typo) is clamped to now rather
 * than letting the SLA deadline land in the future.
 */
function resolveSubmittedAt(value, now) {
  if (!value) return now;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return now;
  return date.getTime() > now.getTime() ? now : date;
}

/** One human-readable line describing where a (repeat) enquiry came from - for the timeline. */
function describeOrigin(input) {
  const parts = [`via ${input.channel}`];
  if (input.source) parts.push(`source ${input.source}`);
  const campaign = input.campaign || input.utmCampaign;
  if (campaign) parts.push(`campaign "${campaign}"`);
  if (input.adSetName) parts.push(`ad set "${input.adSetName}"`);
  if (input.adName) parts.push(`ad "${input.adName}"`);
  return parts.join(', ');
}

/**
 * The fields of a brand-new lead (one place for every creation path: intakeLead below and a lead
 * created together with a Deal Engine project - services/commercial/dealEngineLeadService.js).
 */
/** M2 / M3: the O&M lead's installed system and its links (only the keys present in the input). */
function omFieldsOf(input) {
  const out = {};
  const om = {};
  if (input.omInverterBrand !== undefined) om.inverterBrand = input.omInverterBrand ? String(input.omInverterBrand).trim().slice(0, 100) : null;
  if (input.omCommissioningYear !== undefined) om.commissioningYear = input.omCommissioningYear === null || input.omCommissioningYear === '' ? null : Number(input.omCommissioningYear);
  if (input.omBuiltByReservia !== undefined) om.builtByReservia = input.omBuiltByReservia === null ? null : input.omBuiltByReservia === true || input.omBuiltByReservia === 'true';
  if (input.omProject !== undefined) om.project = input.omProject || null;
  if (Object.keys(om).length) out.om = om;
  if (input.customer !== undefined) out.customer = input.customer || null;
  return out;
}

/** M3: a linked customer must be an existing customer (and a linked project theirs) - nothing is created here. */
async function assertOmLinks(input) {
  // eslint-disable-next-line global-require
  const User = require('../../models/userModel');
  if (input.customer) {
    const exists = await User.exists({ _id: input.customer, role: 'user', isDeleted: { $ne: true } });
    if (!exists) throw new ApiError('The linked customer was not found - search the customer list again.', 400);
  }
  if (input.omProject) {
    // eslint-disable-next-line global-require
    const CommercialProject = require('../../models/commercial/commercialProjectModel');
    const project = await CommercialProject.findById(input.omProject).select('customer').lean();
    if (!project) throw new ApiError('The linked project was not found.', 400);
    if (input.customer && String(project.customer) !== String(input.customer)) throw new ApiError('The linked project belongs to another customer.', 400);
  }
}

/** DE-CR-CAT-01: today's name of a submitted category, null when none; an unknown one is refused. */
function checkedCategory(name) {
  if (!name) return null;
  if (!categoryRegistry.isKnown(name)) throw new ApiError(`Category must be one of: ${categoryRegistry.names().join(', ')}.`, 400);
  return categoryRegistry.canonical(name);
}

function newLeadFields(input, { refCode, phoneE164, owner, submittedAt, firstTouch, lastTouch, userId }) {
  const category = checkedCategory(input.category);
  const dealType = input.dealType || 'new_system';
  const pv = usesKwp({ category, dealType });
  return {
    refCode,
    name: input.name || null,
    phoneE164,
    email: input.email || null,
    segment: input.segment || 'unknown',
    systemType: category ? systemTypeOfCategory(category) : input.systemType || null,
    category,
    sizeValue: !pv && Number(input.sizeValue) > 0 ? Number(input.sizeValue) : null,
    governorate: input.governorate || null,
    // Change Request 1: a WhatsApp lead with no explicit source (the normal case - the
    // validator never requires one for this channel, see leadValidators.js) falls back to
    // "WhatsApp Direct", never "Other" - every other channel's own validator already
    // requires an explicit source, so this 'Other' only protects an unexpected caller.
    source: input.source || (input.channel === 'whatsapp' ? 'WhatsApp Direct' : 'Other'),
    channel: input.channel,
    partnerName: input.partnerName || null,
    monthlyBillEgp: input.monthlyBillEgp ?? null,
    systemSizeKwp: pv && Number(input.systemSizeKwp) > 0 ? Number(input.systemSizeKwp) : null,
    dealType,
    ...omFieldsOf(input),
    valueEgp: input.valueEgp ?? null,
    owner,
    utmSource: input.utmSource || null,
    utmMedium: input.utmMedium || null,
    utmCampaign: input.utmCampaign || null,
    utmContent: input.utmContent || null,
    utmTerm: input.utmTerm || null,
    campaign: input.campaign || input.utmCampaign || null,
    adSetName: input.adSetName || null,
    adName: input.adName || null,
    adFormId: input.adFormId || null,
    adPlatform: input.adPlatform || null,
    externalLeadId: input.externalLeadId || null,
    landingPage: input.landingPage || firstTouch.landingPage || null,
    referrer: input.referrer || firstTouch.referrer || null,
    gclid: firstTouch.gclid || null,
    gbraid: firstTouch.gbraid || null,
    wbraid: firstTouch.wbraid || null,
    fbclid: firstTouch.fbclid || null,
    ttclid: firstTouch.ttclid || null,
    firstTouch,
    lastTouch,
    attributionHistory: appendHistory([], [firstTouch, lastTouch]),
    submittedAt,
    // Change Request 2, item 12: the 8-working-hour clock starts at the ORIGINAL
    // submission time - a lead submitted Monday 10:00 and imported Tuesday 09:00 is due
    // Monday 18:00, not Tuesday afternoon.
    replyDueAt: addWorkingHours(submittedAt, SLA_WORKING_HOURS),
    ampDeviceId: resolveAmpDeviceId(input.ampDeviceId),
    createdBy: userId,
  };
}

/**
 * Finds the lead for a phone number, or creates one - the single dedup/merge gate the brief
 * requires ("one lead per phone number... repeated enquiries merge, they never duplicate").
 *
 * Concurrency: two requests for the same brand-new number race to `Lead.create` - the unique index
 * on `phoneE164` lets only one of them actually insert; the loser catches the duplicate-key error
 * and re-fetches, which now sees the winner's document. Nobody ever observes two Lead rows for the
 * same number, and nobody has to hold a lock to get there.
 *
 * A repeat enquiry on an EXISTING lead never resets its stage, owner, first-touch attribution or
 * SLA clock - it appends a 'system' activity recording the repeat contact and its attribution
 * (so the rep sees it and the history stays complete), and only fills fields that are still EMPTY
 * on the existing lead (name, email) - never overwriting anything already there.
 *
 * Options:
 *   - userId: the acting staff user (null for automated channels)
 *   - autoAssign: use the CRM assignment rules even though a user is acting (CSV import of
 *     integration leads - the importer is not the lead's owner)
 *   - skipRepeatNote: the caller records its own timeline entry for a repeat contact (WhatsApp's
 *     inbound message IS that entry), so no extra "Repeat enquiry" note is added
 *
 * Input (beyond the original fields): submittedAt (original enquiry time), email, campaign,
 * utmTerm, adSetName, adName, adFormId, adPlatform, externalLeadId.
 */
async function intakeLead(input, { userId = null, autoAssign = false, skipRepeatNote = false } = {}) {
  const phoneE164 = normalizeEgyptianPhone(input.phone);
  if (!phoneE164) throw new ApiError('Enter a valid Egyptian phone number.', 400);
  if (!input.channel) throw new ApiError('Choose how this lead reached us (the channel).', 400);

  await categoryRegistry.load();
  checkedCategory(input.category);
  await assertOmLinks(input);
  const existing = await Lead.findOne({ phoneE164 });
  if (existing) {
    await mergeRepeatEnquiry(existing, input, { userId, skipRepeatNote });
    await addComment(existing._id, input.comments, { userId, optional: true });
    return { lead: shapeLead(existing), created: false };
  }

  const now = new Date();
  const submittedAt = resolveSubmittedAt(input.submittedAt, now);
  const { first: firstTouch, last: lastTouch } = intakeTouches(input, now);
  const session = await mongoose.startSession();
  try {
    let created;
    let autoAssignee = null;
    let unassignedAutomated = false;
    await session.withTransaction(async () => {
      const refCode = await generateRefCode(now, session);
      // Acceptance report finding 2 + Change Request 1, Feature 2: a lead with no human owner in
      // the loop at creation gets an owner automatically (round-robin across active CRM 'sales'
      // users) instead of sitting unowned - see leadAssignmentService.js's own header comment for
      // exactly why this is scoped to the automated intake channels only.
      let owner = input.owner || (autoAssign ? null : userId) || null;
      autoAssignee = null;
      if (!owner) {
        autoAssignee = await pickAutoAssignee(input.channel, session);
        if (autoAssignee) owner = autoAssignee._id;
      }
      const docs = await Lead.create([newLeadFields(input, { refCode, phoneE164, owner, submittedAt, firstTouch, lastTouch, userId })], { session });
      created = docs[0];
      const backdated = now.getTime() - submittedAt.getTime() > 60 * 1000;
      const createdNote = `Lead created ${describeOrigin(input)}.${backdated ? ` Originally submitted ${cairoTimeLabel(submittedAt)} (Cairo time).` : ''}`;
      await Activity.create([{ lead: created._id, type: 'system', body: createdNote, author: userId }], { session });
      if (autoAssignee) {
        const strategyLabel = assignmentStrategy() === 'single' ? 'default Sales Engineer' : 'round-robin';
        await Activity.create(
          [{ lead: created._id, type: 'system', body: `Automatically assigned to ${autoAssignee.name} (${strategyLabel}).` }],
          { session }
        );
      }
      unassignedAutomated = !owner && AUTO_ASSIGN_CHANNELS.includes(input.channel);
      if (unassignedAutomated) {
        await Activity.create(
          [{ lead: created._id, type: 'system', body: 'Not assigned automatically: no active user holds the CRM Sales role. CRM managers (MD/Admin) were notified by email.' }],
          { session }
        );
      }
      await StageHistory.create([{ lead: created._id, from: null, to: 'new', changedBy: userId }], { session });
    });
    trackEvent('crm_lead_created', { ampDeviceId: created.ampDeviceId, channel: created.channel, segment: created.segment });
    if (autoAssignee) notifyAssignment(autoAssignee, created); // fire-and-forget, after the commit
    if (unassignedAutomated) notifyUnassigned(created).catch(() => {}); // fire-and-forget
    // L1: the New Lead form's Comments box - its own timeline entry, with author and date.
    await addComment(created._id, input.comments, { userId, optional: true });
    return { lead: shapeLead(created), created: true };
  } catch (err) {
    if (err?.code === 11000 && (!err.keyPattern || err.keyPattern.phoneE164)) {
      // Lost the create race - the winner's document now exists; this is a merge, not an error.
      const winner = await Lead.findOne({ phoneE164 });
      if (winner) {
        await mergeRepeatEnquiry(winner, input, { userId, skipRepeatNote });
        return { lead: shapeLead(winner), created: false };
      }
    }
    throw err;
  } finally {
    await session.endSession();
  }
}

/**
 * Records a repeat enquiry on an existing lead and fills only its still-empty contact fields.
 *
 * Attribution on a merge (C1): the existing first touch, source, campaign and landing page are
 * NEVER changed. The incoming touches are appended to the lead's attribution history, and an
 * attributable incoming touch (campaign / click id / ad platform) newer than the stored last touch
 * becomes the new last touch - so a duplicate enquiry from a later campaign is credited as the
 * last touch without destroying how the customer was originally acquired.
 */
async function mergeRepeatEnquiry(lead, input, { userId, skipRepeatNote }) {
  const fill = {};
  if (!lead.name && input.name) fill.name = input.name;
  if (!lead.email && input.email) fill.email = String(input.email).toLowerCase();
  // L4: a repeat enquiry that brings a size fills a lead still flagged "Size missing" (never overwrites one).
  const sizeKey = usesKwp(lead) ? 'systemSizeKwp' : 'sizeValue';
  if (!(lead[sizeKey] > 0) && Number(input[sizeKey]) > 0) fill[sizeKey] = Number(input[sizeKey]);

  const now = new Date();
  const { first, last } = intakeTouches(input, now);
  const history = appendHistory(lead.attributionHistory, [first, last]);
  if (history.length !== (lead.attributionHistory || []).length) fill.attributionHistory = history;
  const candidate = isAttributable(last) ? last : isAttributable(first) ? first : null;
  const currentLastAt = lead.lastTouch?.at ? new Date(lead.lastTouch.at).getTime() : 0;
  if (candidate && new Date(candidate.at).getTime() >= currentLastAt && !sameTouch(candidate, lead.lastTouch)) fill.lastTouch = candidate;
  // A legacy lead (created before touches existed) gets no fabricated first touch here - its legacy
  // first-touch fields remain the record (see utils/crm/attribution.js#effectiveFirstTouch).

  if (Object.keys(fill).length) {
    await Lead.updateOne({ _id: lead._id }, { $set: fill });
    Object.assign(lead, fill);
  }
  // CRM Changes Required (12 Nov 2026), item 2: a repeat enquiry on a Lost lead reopens it to New
  // and notifies its owner (or the MD when unassigned) - for every channel, WhatsApp included.
  if (lead.stage === 'lost' && !lead.archived) await reopenLostOnRepeat(lead, input, { userId });
  if (skipRepeatNote) return;
  const submittedNote = input.submittedAt ? ` Submitted ${cairoTimeLabel(input.submittedAt)} (Cairo time).` : '';
  await Activity.create({
    lead: lead._id,
    type: 'system',
    body: `Repeat enquiry ${describeOrigin(input)}.${submittedNote}`,
    author: userId,
  });
}

/**
 * SLA reopen fix (Nov 2026 QA finding): a lead reopened after being Lost must start a FRESH reply
 * obligation, not keep carrying whatever deadline/overdue-flag the PREVIOUS cycle left behind -
 * the SLA clock did not restart on reopen before this fix (addWorkingHours was only ever called
 * from Lead.create). This archives the closing cycle (so a historical breach is never lost, just
 * no longer confused with the active obligation) and returns the `$set` patch for a fresh cycle
 * starting now: `slaCycleStartedAt`/`replyDueAt` reset, `firstReplyAt`/`firstReplyVia` cleared so
 * the next qualifying reply is measured from THIS reopen (firstReplyService.js#leadOriginAt reads
 * `slaCycleStartedAt` ahead of the original `submittedAt`).
 */
function reopenSla(lead, now) {
  const breached = lead.firstReplyAt ? hoursToFirstReply(lead) > SLA_WORKING_HOURS : new Date(lead.replyDueAt).getTime() < now.getTime();
  const closedCycle = {
    startedAt: lead.slaCycleStartedAt || leadOriginAt(lead),
    endedAt: now,
    replyDueAt: lead.replyDueAt,
    firstReplyAt: lead.firstReplyAt || null,
    firstReplyVia: lead.firstReplyVia || null,
    breached,
  };
  return {
    slaCycles: [...(lead.slaCycles || []), closedCycle],
    slaCycleStartedAt: now,
    replyDueAt: addWorkingHours(now, SLA_WORKING_HOURS),
    firstReplyAt: null,
    firstReplyVia: null,
  };
}

/**
 * Reopens a Lost lead to New because the customer came back (CRM Changes Required, item 2). The
 * move is recorded like any stage change (stage history, timeline) and the Deal Engine deal, if
 * any, goes back to Open. The lost reason stays in the timeline; the lead's own field is cleared
 * because the lead is no longer lost. Conditional update: two concurrent repeat enquiries reopen
 * it once.
 */
async function reopenLostOnRepeat(lead, input, { userId = null } = {}) {
  const now = new Date();
  const previousReason = lead.lostReason || null;
  const sla = reopenSla(lead, now);
  const res = await Lead.updateOne({ _id: lead._id, stage: 'lost' }, { $set: { stage: 'new', stageChangedAt: now, lostReason: null, ...sla } });
  if (res.modifiedCount !== 1) return;
  Object.assign(lead, { stage: 'new', stageChangedAt: now, lostReason: null, ...sla });
  await StageHistory.create({ lead: lead._id, from: 'lost', to: 'new', changedBy: userId || null, lostReason: null });
  const origin = describeOrigin(input);
  const notified = await notifyReopened(lead, { origin });
  const who = notified.length ? ` Notified: ${notified.map(n => n.name).filter(Boolean).join(', ')}.` : ' Nobody could be notified (no owner and no active MD).';
  await Activity.create({
    lead: lead._id,
    type: 'system',
    body: `Reopened automatically from Lost to New: repeat enquiry ${origin}.${previousReason ? ` Previous lost reason: ${previousReason}.` : ''}${who}`,
    author: userId || null,
  });
  // eslint-disable-next-line global-require
  const { onStageChanged } = require('./commercialHandoffService');
  await onStageChanged(lead._id, 'lost', 'new', { userId });
}

// Fields a CRM user may correct on an existing lead (CRM Changes Required, item 1: the governorate
// must be settable after intake so a failed Deal Engine sync can be fixed and retried).
const EDITABLE_FIELDS = ['name', 'email', 'governorate', 'segment', 'category', 'systemType', 'dealType', 'monthlyBillEgp', 'systemSizeKwp', 'sizeValue', 'partnerName'];
const FIELD_LABELS = { name: 'Name', email: 'Email', governorate: 'Governorate', segment: 'Segment', systemType: 'System type', dealType: 'Deal type', monthlyBillEgp: 'Monthly bill (EGP)', systemSizeKwp: 'System size (kWp)', category: 'Category', sizeValue: 'Size', partnerName: 'Partner' };

/**
 * Developer Note Rev 01, L1: one comment on the lead's timeline (type 'comment'), with its author and
 * date. Internal - nothing reads comments into a Deal Engine project or a proposal. `optional`: an
 * empty value is simply skipped (the New Lead / Edit Lead forms send the box even when it is empty).
 */
async function addComment(leadId, body, { userId = null, optional = false } = {}) {
  const text = typeof body === 'string' ? body.trim() : '';
  if (!text) {
    if (optional) return null;
    throw new ApiError('Write the comment.', 400);
  }
  if (text.length > COMMENT_MAX_LENGTH) throw new ApiError(`A comment can be at most ${COMMENT_MAX_LENGTH} characters.`, 400);
  const exists = await Lead.exists({ _id: leadId });
  if (!exists) throw new ApiError('Lead not found.', 404);
  const activity = await Activity.create({ lead: leadId, type: 'comment', body: text, author: userId });
  return Activity.findById(activity._id).populate({ path: 'author', select: 'name' });
}

/** Updates a lead's contact / qualification details and records every change on the timeline. */
async function updateLeadDetails(leadId, input, { userId = null } = {}) {
  const lead = await Lead.findById(leadId);
  if (!lead) throw new ApiError('Lead not found.', 404);
  if (input.governorate && !GOVERNORATE_NAMES_EN.includes(input.governorate)) throw new ApiError('Choose a governorate from the list.', 400);
  await categoryRegistry.load();
  // DE-CR-CAT-01: category and system type stay consistent; the size is kept in the category's own field.
  const before = categoryOfLead(lead);
  input = { ...input };
  if (input.category !== undefined) {
    input.category = checkedCategory(input.category);
    if (input.category) input.systemType = systemTypeOfCategory(input.category);
  } else if (input.systemType !== undefined && lead.category && systemTypeOfCategory(lead.category) !== (input.systemType || null)) {
    input.category = null; // derived from the new system type
  }
  const next = {
    category: input.category !== undefined ? input.category : lead.category,
    dealType: input.dealType || lead.dealType || 'new_system',
  };
  const pv = usesKwp(next);
  const [sizeKey, otherKey] = pv ? ['systemSizeKwp', 'sizeValue'] : ['sizeValue', 'systemSizeKwp'];
  delete input[otherKey];
  // L2/L6: a size, when sent, is valid (> 0, two decimals) and never cleared - named for the deal type.
  if (input[sizeKey] !== undefined) {
    const message = sizeError(input[sizeKey], { ...next, required: false });
    if (message) throw new ApiError(message, 400);
    input[sizeKey] = Number(input[sizeKey]);
  }
  if (lead[otherKey] != null) input[otherKey] = null;
  // A number of lights is not a number of litres: a size in the old unit is not kept.
  const unitOf = name => categoryRegistry.get(name)?.sizeUnit;
  if (!pv && input.sizeValue === undefined && lead.sizeValue != null && unitOf(next.category) !== unitOf(before)) input.sizeValue = null;
  if (input.category && input.category !== before) {
    // eslint-disable-next-line global-require
    await require('./commercialHandoffService').assertLeadCategoryChangeable(lead, input.category);
  }
  await assertOmLinks(input);
  const changes = [];
  let nameChanged = false;
  // M2 / M3: the O&M fields and the customer link.
  const om = omFieldsOf(input);
  if (om.customer !== undefined && String(lead.customer ?? '') !== String(om.customer ?? '')) {
    lead.customer = om.customer;
    changes.push(`Linked customer: ${om.customer ? 'set' : 'removed'}`);
  }
  for (const [key, label] of [['inverterBrand', 'Inverter brand'], ['commissioningYear', 'Commissioning year'], ['builtByReservia', 'Built by Reservia'], ['project', 'Linked project']]) {
    if (!om.om || om.om[key] === undefined) continue;
    const prev = lead.om?.[key] ?? null;
    if (String(prev ?? '') === String(om.om[key] ?? '')) continue;
    lead.set(`om.${key}`, om.om[key]);
    changes.push(`${label}: ${prev ?? '(empty)'} -> ${om.om[key] ?? '(empty)'}`);
  }
  for (const key of EDITABLE_FIELDS) {
    if (input[key] === undefined) continue;
    let next = input[key];
    if (typeof next === 'string') next = next.trim() || null;
    if (key === 'email' && next) next = next.toLowerCase();
    const prev = lead[key] ?? null;
    if (String(prev ?? '') === String(next ?? '')) continue;
    lead[key] = next;
    if (key === 'name') nameChanged = true;
    changes.push(`${FIELD_LABELS[key]}: ${prev ?? '(empty)'} -> ${next ?? '(empty)'}`);
  }
  // L1: the Edit Lead form's Comments box adds a NEW comment (earlier ones are kept as written).
  await addComment(lead._id, input.comments, { userId, optional: true });
  if (!changes.length) return shapeLead(lead);
  await lead.save();
  await Activity.create({ lead: lead._id, type: 'system', body: `Lead details updated. ${changes.join('; ')}.`, author: userId });
  // C-03: the category is carried to the Deal Engine project (A2: never silently once it has a revision).
  // Only a real change: the Edit form re-sends the current category, which must never move the project.
  if (categoryOfLead(lead) !== before && lead.commercial?.project) {
    // eslint-disable-next-line global-require
    await require('./commercialHandoffService').carryLeadCategory(lead, { userId });
  }
  // Pending Fixes item 5: a renamed lead's Deal Engine project name follows it. Never fails the
  // edit itself - same "sync failures are recorded, not thrown" convention as the rest of this handoff.
  if (nameChanged && lead.name) {
    // eslint-disable-next-line global-require
    const { syncProjectNameFromLead } = require('./commercialHandoffService');
    await syncProjectNameFromLead(lead).catch(err => console.error(`[CRM->Deal Engine] project name sync failed for lead ${lead.refCode}: ${err.message}`));
  }
  return shapeLead(lead);
}

/**
 * Appends one activity-timeline entry. A call, email or outbound WhatsApp message is offered as
 * the lead's first reply (services/crm/firstReplyService.js - only lands if it is the EARLIEST
 * qualifying event); `whatsapp_in` (the customer's own message), notes and `system` entries never
 * are, matching the brief's "an automated WhatsApp acknowledgement does not count as the first
 * human reply".
 */
async function recordActivity(leadId, input, { userId = null } = {}) {
  const lead = await Lead.findById(leadId);
  if (!lead) throw new ApiError('Lead not found.', 404);

  if (input.whatsappMessageId) {
    const seen = await Activity.findOne({ whatsappMessageId: input.whatsappMessageId }).lean();
    if (seen) return seen; // Meta redelivery - already processed, not an error.
  }

  let activity;
  try {
    activity = await Activity.create({
      lead: lead._id,
      type: input.type,
      body: input.body || '',
      whatsappMessageId: input.whatsappMessageId || undefined,
      author: userId,
    });
  } catch (err) {
    if (err?.code === 11000 && input.whatsappMessageId) {
      return Activity.findOne({ whatsappMessageId: input.whatsappMessageId }).lean();
    }
    throw err;
  }

  const via = replyViaForActivityType(input.type);
  if (via) await offerFirstReply(lead._id, activity.createdAt, via);

  return activity;
}

/**
 * Why a move to Won would leave the lead without a working Deal Engine deal, or null. Either the
 * last sync failed (the RSV-1011-0009 case: Proposal sent failed on a missing governorate, then the
 * lead was marked Won), or there is no deal yet and the lead lacks what one needs.
 */
function dealBlockerFor(lead, governorate) {
  if (lead.commercial?.syncStatus === 'failed') return `the last sync failed (${lead.commercial.lastError || 'no detail recorded'}).`;
  if (lead.commercial?.project || !String(governorate || '').trim()) return null; // a missing governorate has its own rule
  // eslint-disable-next-line global-require
  const { projectHeaderFromLead } = require('./commercialHandoffService');
  try {
    projectHeaderFromLead({ ...lead.toObject(), governorate });
    return null;
  } catch (err) {
    return err.message;
  }
}

/**
 * Applies a pipeline-stage change, after running it through
 * utils/crm/stageRules.js#evaluateStageTransition - the ONE place every stage-transition rule in
 * the brief (strict one-stage-at-a-time progression, Won-only-from-Proposal/Negotiation, MD
 * approval above EGP 1M, one-stage-back-at-a-time, lost-reopen restricted to Admin/MD, technical's
 * restricted destinations, follow-up date required from Qualified onward) is enforced, so a direct
 * API call can never bypass a rule the Kanban UI happens to also enforce client-side.
 *
 * MD override (Change Request 2, item 1): when every broken rule is a path/order rule, an actor
 * whose SERVER-SIDE CRM role is 'md' may push the move through by giving `overrideReason`. The
 * override is written to the immutable stage history (previous stage, new stage, who, why, when,
 * which rules) and to the activity timeline. Anyone else sending `overrideReason` gets a 403 -
 * the reason field is not a way around the rules.
 */
async function changeStage(leadId, input, { userId = null, role, actor = null } = {}) {
  const lead = await Lead.findById(leadId);
  if (!lead) throw new ApiError('Lead not found.', 404);

  const overrideReason = typeof input.overrideReason === 'string' ? input.overrideReason.trim().slice(0, OVERRIDE_REASON_MAX) : '';
  // Feature 5 - explicit, not inferred from role==='md' (middleware/commercialAccess.js-style
  // role-spoofing is an implementation detail elsewhere; this check stands on its own).
  const isSuperAdmin = !!actor?.globalSuperAdmin;
  if (overrideReason && role !== 'md' && !isSuperAdmin) {
    throw new ApiError('Only the MD can override pipeline stage rules.', 403);
  }

  // Won to ERP Handover W1-W3 / CRM Pending Fixes item 12: checked BEFORE evaluateStageTransition
  // below, since (unlike the sync status elsewhere in this file) this must actually BLOCK the
  // move to Won, not just get recorded as a background sync failure while the lead quietly
  // becomes Won anyway. Not overridable - see stageRules.js's WON_GATE_NOT_READY comment.
  let wonGateBlocker = null;
  if (input.to === 'won') {
    // eslint-disable-next-line global-require
    const { wonGateBlockerFor } = require('./commercialHandoffService');
    wonGateBlocker = await wonGateBlockerFor(lead);
  }

  const ctx = {
    from: lead.stage,
    to: input.to,
    role,
    lostReason: input.lostReason ?? lead.lostReason,
    valueEgp: input.valueEgp ?? lead.valueEgp,
    // SECURITY: never trust a client-supplied `mdApproved` - a request body is not proof the MD
    // actually approved anything. Approval can only come from the ACTING role genuinely being
    // 'md' (checked server-side via req.crmRole, loaded from the database - never the client) or
    // from the lead's own already-persisted flag (which itself could only have been set true by
    // this same, now-trustworthy path). `input.mdApproved` is deliberately never read here.
    mdApproved: lead.mdApproved || role === 'md',
    followUpAt: input.followUpAt ?? lead.followUpAt,
    // CRM Changes Required, item 1: governorate from Qualified on, and no Won without its deal.
    governorate: input.governorate ?? lead.governorate ?? null,
    // Developer Note Rev 01, L4: no move past Contacted while the size is missing.
    systemSizeKwp: lead.systemSizeKwp ?? null,
    sizeValue: lead.sizeValue ?? null,
    category: lead.category,
    dealType: lead.dealType || 'new_system',
    // M1: an O&M contract / service call lead has no solar deal - its Won gate is the O&M record (wonGateBlocker).
    dealBlocker: input.to === 'won' && !OM_DEAL_TYPES.includes(lead.dealType) ? dealBlockerFor(lead, input.governorate ?? lead.governorate ?? null) : null,
    wonGateBlocker,
    // 30 Nov 2026 (Part A1 / B2): "Handled by" (the owner) is required, Sales moves only leads they
    // handle, Technical only on its assigned technical task.
    actorId: userId,
    ownerId: lead.owner?._id || lead.owner || null,
    technicalAssigneeId: lead.technicalAssignee?._id || lead.technicalAssignee || null,
  };
  if (input.governorate && !GOVERNORATE_NAMES_EN.includes(input.governorate)) throw new ApiError('Choose a governorate from the list.', 400);
  await categoryRegistry.load();
  const violations = evaluateStageTransition(ctx);
  let overridden = [];
  // Feature 5 - a Global Super Admin can override every rule an MD can (canOverride), PLUS the
  // three testing-specific ones stageRules.js marks superAdminOverridable (reopening a Won deal,
  // reopening a Lost lead regardless of role, Technical's restricted destinations). Rules with
  // NEITHER flag (a real value, a real reason, the governorate, a deal actually ready to be Won)
  // stay hard blocks for this account too - "unrestricted business permissions" was explicitly
  // never meant to include bypassing the data the Won -> ERP financial handoff depends on.
  const overridableCheck = isSuperAdmin ? canSuperAdminOverride : canOverride;
  if (violations.length) {
    const overridable = overridableCheck(violations) && (role === 'md' || isSuperAdmin);
    if (!overridable || !overrideReason) {
      const message = violations.map(v => v.message).join(' ');
      // A permission refusal ("Assign Handled by...", not your lead, not your task) is a 403.
      const forbidden = violations.find(v => v.status === 403);
      if (forbidden && !overridable) throw new ApiError(forbidden.message, 403, { rules: violations.map(v => v.code) });
      if (overridable) {
        throw new ApiError(`${message} ${isSuperAdmin ? 'As Super Admin' : 'As MD'} you can override this - give a reason for the override.`, 400, {
          overridable: true,
          rules: violations.map(v => v.code),
        });
      }
      throw new ApiError(message, 400);
    }
    overridden = violations;
  }
  const isOverride = overridden.length > 0;
  // Feature 5 audit trail: a Super Admin override that an ordinary MD could NOT have made (i.e.
  // it used one of the superAdminOverridable-only rules) is logged separately, in addition to the
  // lead's own stageHistory record (which captures it for everyone, MD included) a few lines down.
  if (isOverride && isSuperAdmin && overridden.some(v => v.superAdminOverridable && !v.overridable)) {
    await logOverride({
      actor,
      action: 'crm.stage.super_admin_only_override',
      targetType: 'CrmLead',
      targetId: lead._id,
      details: { from: lead.stage, to: input.to, rules: overridden.map(v => v.code), reason: overrideReason },
    });
  }

  const from = lead.stage;
  const changedAt = new Date();
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      lead.stage = input.to;
      lead.stageChangedAt = changedAt;
      if (input.to === 'lost') lead.lostReason = ctx.lostReason;
      if (input.to === 'won') {
        lead.valueEgp = ctx.valueEgp;
        lead.mdApproved = ctx.mdApproved;
      }
      if (input.valueEgp !== undefined) lead.valueEgp = input.valueEgp;
      if (input.followUpAt !== undefined) lead.followUpAt = input.followUpAt;
      if (input.governorate) lead.governorate = input.governorate;
      // Pending Fixes item 3: a one-time region choice for THIS handoff, read by
      // commercialHandoffService.js#projectHeaderFromLead the moment the Commercial project is
      // first created (below, via onStageChanged -> ensureProjectForLead), then inert - the region
      // is never recomputed once a project exists.
      if (input.to === 'proposal_sent' && input.region) lead.regionOverride = input.region;
      // A manual reopen (Lost -> anything else) resets the SLA clock exactly like the automatic
      // repeat-enquiry reopen above - see reopenSla()'s header comment for why a plain field reset
      // is not enough (leadOriginAt must move too, or the next reply is measured from the
      // original, possibly months-old enquiry).
      if (from === 'lost' && input.to !== 'lost') Object.assign(lead, reopenSla(lead, changedAt));
      await lead.save({ session });

      await StageHistory.create(
        [
          {
            lead: lead._id,
            from,
            to: input.to,
            // Pending Fixes item 2: "Handled by" - who on the team actually worked this stage,
            // picked from the user list; defaults to whoever is logged in and applying the change.
            changedBy: input.handledBy || userId,
            appliedBy: userId,
            lostReason: input.to === 'lost' ? ctx.lostReason : null,
            valueEgpAtChange: input.to === 'won' ? ctx.valueEgp : null,
            mdApproved: input.to === 'won' ? ctx.mdApproved : false,
            override: isOverride,
            overrideReason: isOverride ? overrideReason : null,
            overriddenRules: isOverride ? overridden.map(v => v.code) : [],
          },
        ],
        { session }
      );
      const body = isOverride
        ? `Stage changed from ${from} to ${input.to} - MD OVERRIDE of: ${overridden.map(v => v.message).join(' ')} Reason: ${overrideReason}`
        : `Stage changed from ${from} to ${input.to}.`;
      await Activity.create([{ lead: lead._id, type: 'system', body, author: userId }], { session });

      // Change Request 2, item 3: the first move out of New is a qualifying first reply.
      if (from === 'new') await offerFirstReply(lead._id, changedAt, 'stage_change', { session });
    });
  } finally {
    await session.endSession();
  }

  trackEvent(input.to === 'won' ? 'crm_deal_won' : input.to === 'lost' ? 'crm_deal_lost' : 'crm_stage_changed', {
    ampDeviceId: lead.ampDeviceId,
    from: ctx.from,
    to: input.to,
  });
  if (isOverride) {
    // Operational log line (no PII) in addition to the immutable stage-history record.
    console.info(`[CRM] MD stage override on lead ${lead.refCode}: ${STAGE_LABELS[from]} -> ${STAGE_LABELS[input.to]} by user ${userId} (${overridden.map(v => v.code).join(',')})`);
  }

  // QA finding B5 / brief 6.1 - Proposal sent creates the Commercial deal; Won / Lost / reopen update
  // its outcome. Runs AFTER the stage change committed and never fails it: a sync failure is
  // recorded on the lead (commercial.syncStatus) and can be retried from the lead page.
  // eslint-disable-next-line global-require
  const { onStageChanged } = require('./commercialHandoffService');
  await onStageChanged(lead._id, from, input.to, { userId });
  await auditService.record({
    user: actor || (userId ? { _id: userId } : null), role, module: 'CRM', entity: 'CrmLead', entityId: lead._id, entityLabel: lead.refCode,
    action: 'lead.stage.change', before: { stage: from }, after: { stage: input.to }, reason: isOverride ? overrideReason : null,
  });

  return shapeLead(await Lead.findById(lead._id));
}

/**
 * Reassigns a lead's owner ("Handled by") - the brief's "admin officer reassigns leads" (role-gated by
 * the caller). 30 Nov 2026 (Part A1): "Handled by" can't be cleared - only moved to another person.
 */
async function reassignLead(leadId, ownerId, { userId = null, role = null, actor = null } = {}) {
  if (!ownerId) throw new ApiError('"Handled by" can\'t be cleared - choose the person who will handle this lead.', 400);
  const lead = await Lead.findById(leadId);
  if (!lead) throw new ApiError('Lead not found.', 404);
  const before = lead.owner?._id || lead.owner || null;
  // The lead's own pre-save populate hook resolves `owner` to {_id, name} - read the PREVIOUS
  // owner's name before overwriting it, so the audit trail (Change Request 1, Feature 2:
  // "Preserve the previous owner in the assignment history") actually names both sides of the
  // change, not just "reassigned" with no record of who it moved from/to.
  const previousOwnerName = lead.owner?.name || null;
  const newOwner = ownerId ? await User.findById(ownerId).select('_id name email').lean() : null;

  lead.owner = ownerId || null;
  await lead.save();
  const body = newOwner
    ? `Lead reassigned${previousOwnerName ? ` from ${previousOwnerName}` : ''} to ${newOwner.name}.`
    : `Lead unassigned${previousOwnerName ? ` (was ${previousOwnerName})` : ''}.`;
  await Activity.create({ lead: lead._id, type: 'system', body, author: userId });

  if (newOwner) notifyReassignment(newOwner, lead); // fire-and-forget, same as the auto-assignment notification
  await auditService.record({
    user: actor || (userId ? { _id: userId } : null), role, module: 'CRM', entity: 'CrmLead', entityId: lead._id, entityLabel: lead.refCode,
    action: 'lead.handledBy.change', before: { owner: before ? String(before) : null, ownerName: previousOwnerName }, after: { owner: newOwner ? String(newOwner._id) : null, ownerName: newOwner?.name || null },
  });
  return shapeLead(lead);
}

/**
 * 30 Nov 2026 (Part A1 / B2): assigns (or clears) the lead's technical task - the Technical Engineer
 * who may work Site Visit and Request Proposal on it, and the only lead(s) a Technical Engineer sees.
 */
async function assignTechnical(leadId, technicalId, { userId = null, role = null, actor = null } = {}) {
  const lead = await Lead.findById(leadId);
  if (!lead) throw new ApiError('Lead not found.', 404);
  let engineer = null;
  if (technicalId) {
    engineer = await User.findById(technicalId).select('_id name email systemMemberships').lean();
    const isTechnical = (engineer?.systemMemberships || []).some(m => m.system === 'CRM' && m.isActive && m.role === 'technical');
    if (!engineer || !isTechnical) throw new ApiError('Choose a Technical Engineer (an active CRM technical user).', 400);
  }
  const before = lead.technicalAssignee?._id || lead.technicalAssignee || null;
  lead.technicalAssignee = engineer ? engineer._id : null;
  lead.technicalAssignedAt = engineer ? new Date() : null;
  lead.technicalAssignedBy = engineer ? userId : null;
  await lead.save();
  await Activity.create({ lead: lead._id, type: 'system', body: engineer ? `Technical task assigned to ${engineer.name}.` : 'Technical task unassigned.', author: userId });
  await auditService.record({
    user: actor || (userId ? { _id: userId } : null), role, module: 'CRM', entity: 'CrmLead', entityId: lead._id, entityLabel: lead.refCode,
    action: 'lead.technicalAssignee.change', before: { technicalAssignee: before ? String(before) : null }, after: { technicalAssignee: engineer ? String(engineer._id) : null, name: engineer?.name || null },
  });
  return shapeLead(lead);
}

/**
 * Archive/restore (acceptance report finding 7 + Change Request 1, Feature 6) - a reason is
 * required to archive (never to restore) and is recorded both on the lead itself and in its
 * activity timeline, so the audit trail answers "who archived this, when, and why" without needing
 * a separate collection. The caller (controller/crm/leadController.js, behind
 * requireCrmRole('md')) is the only HTTP path to this; it does not re-check the role so a one-off
 * maintenance script with an explicit, already-authorized MD user id can use it too. The document,
 * its activities and its stage history are never deleted - fully reversible.
 */
async function setLeadArchived(leadId, archived, { userId = null, reason = null } = {}) {
  const lead = await Lead.findById(leadId);
  if (!lead) throw new ApiError('Lead not found.', 404);
  if (archived && !String(reason || '').trim()) throw new ApiError('A reason is required to archive a lead.', 400);
  lead.archived = !!archived;
  lead.archivedAt = archived ? new Date() : null;
  lead.archivedBy = archived ? userId : null;
  lead.archiveReason = archived ? String(reason).trim() : null;
  await lead.save();
  const body = archived ? `Lead archived. Reason: ${lead.archiveReason}` : 'Lead restored from archive.';
  await Activity.create({ lead: lead._id, type: 'system', body, author: userId });
  return shapeLead(lead);
}

/**
 * Creates a NEW lead inside the caller's transaction (no merge, no auto-assignment, no notification):
 * the Deal Engine creates a lead together with its project and both commit or neither does
 * (services/commercial/dealEngineLeadService.js). Same fields, reference code, reply deadline, timeline
 * entry and stage history as every other new lead; the stage is the pipeline's initial stage ('new').
 * The caller has already checked that no lead exists for the phone (the unique index still guards it).
 * @returns {Promise<object>} the created lead document
 */
async function createLeadInSession(input, { session, userId = null, note = null } = {}) {
  const phoneE164 = normalizeEgyptianPhone(input.phone);
  if (!phoneE164) throw new ApiError('Enter a valid Egyptian phone number.', 400);
  if (!input.channel) throw new ApiError('Choose how this lead reached us (the channel).', 400);
  await categoryRegistry.load();
  const now = new Date();
  const { first: firstTouch, last: lastTouch } = intakeTouches(input, now);
  const refCode = await generateRefCode(now, session);
  const [lead] = await Lead.create([{ ...newLeadFields(input, { refCode, phoneE164, owner: input.owner || null, submittedAt: now, firstTouch, lastTouch, userId }), regionOverride: input.regionOverride || null }], { session });
  await Activity.create([{ lead: lead._id, type: 'system', body: note || `Lead created ${describeOrigin(input)}.`, author: userId }], { session });
  await StageHistory.create([{ lead: lead._id, from: null, to: 'new', changedBy: userId }], { session });
  return lead;
}

module.exports = { addComment, createLeadInSession, describeOrigin, intakeLead, recordActivity, changeStage, reassignLead, assignTechnical, setLeadArchived, updateLeadDetails, STAGES, reopenSla };
