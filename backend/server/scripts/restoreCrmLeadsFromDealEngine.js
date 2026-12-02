/**
 * Restores CRM leads that were lost (the crmleads collection was cleared) for existing Deal Engine
 * projects - a controlled data recovery, not a redesign. The Deal Engine is never changed.
 *
 * What survived the clear and is used as evidence (all keyed by the lead's ORIGINAL _id):
 *   - CommercialProject.crmLead / crmLeadRef  -> the original lead id and Reservia ref code
 *   - crmstagehistories                       -> every stage move (the current stage = the last one)
 *   - crmactivities                           -> creation note (channel / source / campaign),
 *                                                reassignments, detail edits, technical assignment,
 *                                                archive / restore
 *   - commercialsyncevents                    -> the lead ref + Deal identifiers per sync
 *   - the project itself and its customer     -> name, phone, email, sector, region, value, kWp
 *
 * Each missing lead is re-created with its ORIGINAL _id and refCode, so the project's existing
 * crmLead/crmLeadRef, the stage history and the activity timeline all point at it again with no
 * write to any of them, and the lead's `commercial` link carries the project's existing Deal #.
 * No Deal Number, project, revision, approval, BOQ, customer or other CRM record is created or
 * changed. One "restored" note is added to each restored lead's own timeline (audit).
 *
 * Safety:
 *   - dry run by default: prints every project, its match, and the full proposed lead; writes nothing
 *   - duplicate prevention: a lead is "already there" when found by the project's crmLead id, by
 *     commercial.project, by the Deal Number, or by the ref code; the phone number must be free
 *     (one lead per phone - a clash is reported for manual review, never merged or overwritten)
 *   - a project that never had a CRM lead is reported, not given one
 *   - --apply writes inside one transaction (all restored or none) and is idempotent: a second run
 *     finds every restored lead by its id and restores nothing
 *   - the owner is the lead's own last assignee from its timeline, else the project's owner; never
 *     the person running this. Unrecoverable owners stay unassigned and are reported.
 *
 * Usage:
 *   node server/scripts/restoreCrmLeadsFromDealEngine.js                                   # dry run
 *   node server/scripts/restoreCrmLeadsFromDealEngine.js --out=report.json                 # dry run + full proposal file
 *   node server/scripts/restoreCrmLeadsFromDealEngine.js --apply --actor-email=<MD email>  # restore
 *   (--only=DEAL-2026-001,DEAL-2026-002 limits it to those deals)
 */
const crypto = require('crypto');
const fs = require('fs');
const mongoose = require('mongoose');
const { loadEnv, assertDbUriConfigured, assertSafeDatabaseName, assertNotLeopardDatabase, SafetyError } = require('./lib/dbSafety');

// Indexes already exist; a recovery must not build or create anything as a side effect of loading models.
mongoose.set('autoIndex', false);
mongoose.set('autoCreate', false);

const arg = name => {
  const hit = process.argv.find(a => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};

const idOf = v => (v && v._id ? v._id : v) || null;
const sameId = (a, b) => !!a && !!b && String(idOf(a)) === String(idOf(b));

/* ---------- evidence parsing ---------- */

/** "Lead created via referral, source Referral, campaign "Factory"." -> {channel, source, campaign} */
function parseCreation(body) {
  const m = String(body || '').match(/^Lead created via ([a-z_]+), source ([^,.]+?)(?:, campaign "([^"]*)")?[.,]/);
  return m ? { channel: m[1], source: m[2].trim(), campaign: m[3] || null } : null;
}

/** "Lead details updated. System size (kWp): (empty) -> 547.5; Name: a -> b." -> [{label, to}] */
function parseDetailEdits(body) {
  const m = String(body || '').match(/^Lead details updated\. (.*)\.$/s);
  if (!m) return [];
  return m[1].split('; ').map(part => {
    const x = part.match(/^([^:]+): (.*) -> (.*)$/s);
    return x ? { label: x[1].trim(), to: x[3].trim() === '(empty)' ? null : x[3].trim() } : null;
  }).filter(Boolean);
}

const DETAIL_FIELDS = { Name: 'name', Email: 'email', Governorate: 'governorate', Segment: 'segment', 'System type': 'systemType', 'Monthly bill (EGP)': 'monthlyBillEgp', 'System size (kWp)': 'systemSizeKwp', Partner: 'partnerName' };
const NUMERIC = ['monthlyBillEgp', 'systemSizeKwp'];

/** Deal Engine sub-type -> CRM segment (inverse of commercialHandoffService.js#SEGMENT_TO_SECTOR). */
function segmentOf(project, SEGMENT_TO_SECTOR) {
  const hit = Object.entries(SEGMENT_TO_SECTOR).find(([seg, s]) => s.subCategory && s.subCategory === project.subCategory && !['other', 'unknown'].includes(seg));
  if (hit) return { value: hit[0], inferred: false };
  return { value: 'unknown', inferred: true };
}

function governorateOf(project) {
  const note = String(project.regionNote || '');
  const override = note.match(/^Region chosen by the user at Proposal sent \((.+)\)\.$/);
  const mapped = note.match(/^Region mapped from governorate (.+?)(?: to the nearest Rates region| \(|\.$)/);
  return { governorate: mapped ? mapped[1].trim() : null, regionOverride: override ? override[1].trim() : null };
}

/* ---------- the plan ---------- */

async function buildPlan({ only = null, log = console.log } = {}) {
  // Required after connecting, so the models bind to this connection.
  /* eslint-disable global-require */
  const Lead = require('../models/crm/leadModel');
  const CommercialProject = require('../models/commercial/commercialProjectModel');
  const User = require('../models/userModel');
  const { normalizeEgyptianPhone } = require('../utils/crm/phone');
  const { systemTypeOfCategory } = require('../utils/commercial/constants');
  const { SEGMENT_TO_SECTOR } = require('../services/crm/commercialHandoffService');
  const { touchFromIntakeInput } = require('../utils/crm/attribution');
  const { addWorkingHours } = require('../utils/crm/workingHours');
  const { SLA_WORKING_HOURS, replyViaForActivityType } = require('../services/crm/firstReplyService');
  const { STAGES, CHANNELS, SEGMENTS, SYSTEM_TYPES } = require('../utils/crm/constants');
  /* eslint-enable global-require */
  const db = mongoose.connection.db;

  const users = await User.find({}, { name: 1, email: 1 }).lean();
  const userById = new Map(users.map(u => [String(u._id), u]));
  const userByName = name => {
    const hits = users.filter(u => String(u.name || '').trim().toLowerCase() === String(name || '').trim().toLowerCase());
    return hits.length === 1 ? hits[0] : null;
  };
  const nameOf = id => (id ? userById.get(String(idOf(id)))?.name || String(idOf(id)) : null);

  const filter = only ? { dealNumber: { $in: only } } : {};
  const projects = await db.collection('commercialprojects').find(filter).sort({ createdAt: 1 }).toArray();
  const rows = [];

  for (const p of projects) {
    const row = { project: { id: String(p._id), dealNumber: p.dealNumber || null, projectCode: p.projectCode, name: p.name, outcome: p.outcome, archived: !!p.archived }, action: null, reasons: [], notes: [] };
    rows.push(row);

    // 1. Duplicate prevention: is there already a lead for this project?
    const byId = p.crmLead ? await Lead.findById(p.crmLead).lean() : null;
    const byLink = await Lead.findOne({ 'commercial.project': p._id }).lean();
    const byDeal = p.dealNumber ? await Lead.findOne({ 'commercial.dealNumber': p.dealNumber }).lean() : null;
    const byRef = p.crmLeadRef ? await Lead.findOne({ refCode: p.crmLeadRef }).lean() : null;
    const existing = byId || byLink || byDeal || byRef;
    if (existing) {
      row.action = 'matched';
      row.lead = { id: String(existing._id), refCode: existing.refCode, stage: existing.stage, owner: nameOf(existing.owner), archived: !!existing.archived, dealNumberOnLead: existing.commercial?.dealNumber || null };
      if (!sameId(p.crmLead, existing._id)) row.notes.push(`project.crmLead (${p.crmLead || 'none'}) does not point at this lead - left unchanged, review`);
      if (!sameId(existing.commercial?.project, p._id)) row.notes.push('lead.commercial.project does not point at this project - left unchanged, review');
      if (existing.archived) row.notes.push(`the lead is archived${existing.archiveReason ? ` ("${existing.archiveReason}")` : ''} - matched as is, not changed`);
      continue;
    }
    if (!p.crmLead && !p.crmLeadRef) {
      row.action = 'review';
      row.reasons.push('this project never had a CRM lead (created in the Deal Engine without one) - nothing to restore');
      continue;
    }

    // 2. Evidence for the missing lead (its ORIGINAL id).
    const leadId = p.crmLead ? new mongoose.Types.ObjectId(String(p.crmLead)) : null;
    const history = leadId ? await db.collection('crmstagehistories').find({ lead: leadId }).sort({ createdAt: 1, _id: 1 }).toArray() : [];
    const acts = leadId ? await db.collection('crmactivities').find({ lead: leadId }).sort({ createdAt: 1, _id: 1 }).toArray() : [];
    const syncs = leadId ? await db.collection('commercialsyncevents').find({ lead: leadId }).sort({ createdAt: 1 }).toArray() : [];
    const customer = p.customer ? await db.collection('users').findOne({ _id: p.customer }, { projection: { name: 1, phone: 1, email: 1 } }) : null;
    const refCode = p.crmLeadRef || syncs.find(s => s.leadRef)?.leadRef || null;
    if (!leadId) row.reasons.push('the project has a lead ref code but no lead id');
    if (!refCode) row.reasons.push('the original Reservia ref code is unknown');

    // Identity
    const fromCrm = !(p.crmLeadLink && p.crmLeadLink.origin === 'deal_engine');
    const suffix = refCode ? ` - ${refCode}` : null;
    let name = fromCrm && suffix && String(p.name).endsWith(suffix) ? String(p.name).slice(0, -suffix.length).trim() : customer?.name || null;
    const phoneE164 = normalizeEgyptianPhone(customer?.phone);
    if (!phoneE164) row.reasons.push(`the customer has no Egyptian mobile number (${customer?.phone || 'none'})`);
    let email = customer?.email ? String(customer.email).toLowerCase() : null;

    // Origin (channel / source / campaign)
    const creationAct = acts.find(a => a.type === 'system' && parseCreation(a.body));
    const creation = creationAct ? parseCreation(creationAct.body) : null;
    if (!creation) row.reasons.push('the lead-creation note (channel/source) did not survive');
    const channel = creation?.channel || null;
    if (channel && !CHANNELS.includes(channel)) row.reasons.push(`unknown channel "${channel}"`);
    const source = creation?.source || p.leadSource || 'Other';
    const campaign = creation?.campaign || p.leadCampaign || null;

    // Qualification fields: project values at handoff, then later edits from the timeline.
    const seg = segmentOf(p, SEGMENT_TO_SECTOR);
    const fields = {
      name, email,
      segment: seg.value,
      systemType: systemTypeOfCategory(p.category),
      ...governorateOf(p),
      systemSizeKwp: p.estimatedKwp ?? null,
      monthlyBillEgp: null,
      partnerName: null,
    };
    const edited = new Set();
    for (const a of acts) {
      for (const e of parseDetailEdits(a.body)) {
        const key = DETAIL_FIELDS[e.label];
        if (!key) continue;
        fields[key] = NUMERIC.includes(key) && e.to != null ? Number(e.to) : e.to;
        edited.add(key);
      }
    }
    if (seg.inferred && !edited.has('segment')) row.notes.push('segment not recoverable (the project has no sub-type) - set to "unknown"');
    if (!fields.governorate) row.notes.push(fields.regionOverride ? `governorate not recoverable (the region "${fields.regionOverride}" was chosen by hand) - left empty` : 'governorate not recoverable - left empty');
    if (!SEGMENTS.includes(fields.segment)) fields.segment = 'unknown';
    if (fields.systemType && !SYSTEM_TYPES.includes(fields.systemType)) fields.systemType = null;
    const lastValue = [...history].reverse().find(h => h.valueEgpAtChange != null)?.valueEgpAtChange;
    const valueEgp = lastValue ?? p.estimatedValueEgp ?? null;

    // Stage: the last recorded move; cross-checked with the deal's outcome.
    const last = history[history.length - 1] || null;
    let stage = last ? last.to : null;
    const fromOutcome = p.outcome === 'Won' ? 'won' : p.outcome === 'Lost' ? 'lost' : null;
    if (!stage) {
      stage = fromOutcome || 'proposal_sent';
      row.notes.push(`no stage history survived - stage taken from the deal (${p.outcome} -> ${stage})`);
    } else if (fromOutcome && stage !== fromOutcome) row.reasons.push(`stage history ends at "${stage}" but the deal outcome is ${p.outcome}`);
    else if (!fromOutcome && ['won', 'lost'].includes(stage)) row.reasons.push(`stage history ends at "${stage}" but the deal is Open`);
    if (!STAGES.includes(stage)) row.reasons.push(`unknown stage "${stage}"`);
    const lostReason = stage === 'lost' ? last?.lostReason || p.lostReason || null : null;

    // Owner: the lead's own last assignment, then the project's owner (copied from the lead at handoff).
    let owner = null;
    let ownerFrom = null;
    for (const a of acts) {
      const re = String(a.body || '').match(/^Lead reassigned from .+ to (.+)\.$/) || String(a.body || '').match(/^Automatically assigned to (.+?) \(/);
      if (re) {
        const u = userByName(re[1]);
        if (u) [owner, ownerFrom] = [u._id, `timeline (${a.createdAt.toISOString().slice(0, 10)})`];
        else row.notes.push(`assignee "${re[1]}" on the timeline is not a unique user`);
      }
    }
    if (!owner && p.owner) [owner, ownerFrom] = [p.owner, 'the Deal Engine project owner'];
    if (!owner) row.notes.push('owner not recoverable - left unassigned (CRM managers assign it)');

    let technicalAssignee = null;
    let technicalAssignedAt = null;
    let technicalAssignedBy = null;
    for (const a of acts) {
      const t = String(a.body || '').match(/^Technical task assigned to (.+)\.$/);
      if (t) {
        const u = userByName(t[1]);
        [technicalAssignee, technicalAssignedAt, technicalAssignedBy] = u ? [u._id, a.createdAt, a.author || null] : [null, null, null];
      } else if (/^Technical task unassigned\.$/.test(String(a.body || ''))) [technicalAssignee, technicalAssignedAt, technicalAssignedBy] = [null, null, null];
    }

    let archived = false;
    let archivedAt = null;
    let archivedBy = null;
    let archiveReason = null;
    for (const a of acts) {
      const ar = String(a.body || '').match(/^Lead archived\. Reason: (.*)$/s);
      if (ar) [archived, archivedAt, archivedBy, archiveReason] = [true, a.createdAt, a.author || null, ar[1].trim().slice(0, 300)];
      else if (/^Lead restored from archive\.$/.test(String(a.body || ''))) [archived, archivedAt, archivedBy, archiveReason] = [false, null, null, null];
    }

    // Dates and SLA, from the original records.
    const createdAt = history[0]?.createdAt || creationAct?.createdAt || p.createdAt;
    const createdBy = history[0]?.changedBy || creationAct?.author || null;
    const firstMove = history.find(h => h.from === 'new');
    const firstHumanAct = acts.find(a => replyViaForActivityType(a.type));
    let firstReplyAt = null;
    let firstReplyVia = null;
    if (firstMove && (!firstHumanAct || firstMove.createdAt <= firstHumanAct.createdAt)) [firstReplyAt, firstReplyVia] = [firstMove.createdAt, 'stage_change'];
    else if (firstHumanAct) [firstReplyAt, firstReplyVia] = [firstHumanAct.createdAt, replyViaForActivityType(firstHumanAct.type)];
    const touch = touchFromIntakeInput({ channel, source, campaign }, createdAt);

    // Conflicts that make a faithful restore impossible without a decision.
    const phoneOwner = phoneE164 ? await Lead.findOne({ phoneE164 }).lean() : null;
    if (phoneOwner) {
      const pp = phoneOwner.commercial?.project ? await db.collection('commercialprojects').findOne({ _id: phoneOwner.commercial.project }, { projection: { dealNumber: 1 } }) : null;
      row.reasons.push(`the phone ${phoneE164} already belongs to lead ${phoneOwner.refCode}${pp ? ` (linked to ${pp.dealNumber})` : ''} - one lead per phone, so it cannot be restored as a separate lead`);
    }
    if (refCode && (await Lead.exists({ refCode }))) row.reasons.push(`ref code ${refCode} is in use by another lead`);

    const lead = {
      _id: leadId,
      refCode,
      name: fields.name,
      phoneE164,
      segment: fields.segment,
      systemType: fields.systemType,
      governorate: fields.governorate,
      regionOverride: fields.regionOverride,
      source,
      channel,
      partnerName: fields.partnerName,
      monthlyBillEgp: fields.monthlyBillEgp,
      systemSizeKwp: fields.systemSizeKwp,
      valueEgp,
      owner,
      technicalAssignee, technicalAssignedAt, technicalAssignedBy,
      email: fields.email,
      campaign,
      firstTouch: touch,
      lastTouch: touch,
      attributionHistory: [touch],
      commercial: {
        project: p._id,
        projectCode: p.projectCode,
        dealNumber: p.dealNumber || null,
        proposalNumber: p.proposalNumber || null,
        proposedErpProjectNumber: p.proposedErpProjectNumber || null,
        erpProjectNumber: p.erpProjectNumber || null,
        syncStatus: p.crmSync?.status || 'synced',
        lastEvent: p.crmSync?.lastEvent || syncs.filter(s => s.status === 'synced').pop()?.event || 'proposal',
        lastSyncAt: p.crmSync?.lastSyncAt || syncs[syncs.length - 1]?.createdAt || null,
        lastError: p.crmSync?.lastError || null,
        attempts: syncs.length || 1,
      },
      stage,
      stageChangedAt: last?.createdAt || createdAt,
      lostReason,
      mdApproved: history.some(h => h.mdApproved),
      submittedAt: createdAt,
      replyDueAt: addWorkingHours(createdAt, SLA_WORKING_HOURS),
      firstReplyAt,
      firstReplyVia,
      ampDeviceId: crypto.randomUUID(),
      createdBy,
      archived, archivedAt, archivedBy, archiveReason,
      createdAt,
      updatedAt: acts[acts.length - 1]?.createdAt || last?.createdAt || createdAt,
    };
    row.lead = lead;
    row.display = {
      refCode, name: lead.name, phone: phoneE164, email: lead.email, channel, source, campaign,
      segment: lead.segment, systemType: lead.systemType, governorate: lead.governorate, regionOverride: lead.regionOverride,
      valueEgp, systemSizeKwp: lead.systemSizeKwp, stage, lostReason, owner: nameOf(owner), ownerFrom, technicalAssignee: nameOf(technicalAssignee),
      createdAt: createdAt.toISOString(), createdBy: nameOf(createdBy), dealNumber: lead.commercial.dealNumber, archived,
      evidence: `${history.length} stage changes, ${acts.length} activities, ${syncs.length} sync events`,
    };
    row.ownerRecovered = !!owner;
    row.action = row.reasons.length ? 'review' : 'restore';
  }
  return rows;
}

function printPlan(rows, log) {
  for (const r of rows) {
    log(`\n${r.project.dealNumber || '(no deal #)'}  ${r.project.projectCode}  "${r.project.name}"  outcome ${r.project.outcome}${r.project.archived ? ' (archived)' : ''}`);
    if (r.action === 'matched') log(`  MATCHED  lead ${r.lead.refCode} (${r.lead.id}) stage ${r.lead.stage}, owner ${r.lead.owner || 'unassigned'}${r.lead.archived ? ', ARCHIVED' : ''}, Deal # on lead ${r.lead.dealNumberOnLead}`);
    else if (r.action === 'restore') log('  RESTORE');
    else log('  MANUAL REVIEW');
    for (const reason of r.reasons) log(`    ! ${reason}`);
    for (const n of r.notes) log(`    - ${n}`);
    if (r.display) for (const [k, v] of Object.entries(r.display)) log(`    ${k.padEnd(16)} ${v === null || v === undefined ? '-' : v}`);
  }
  const restore = rows.filter(r => r.action === 'restore');
  const summary = {
    inspected: rows.length,
    matched: rows.filter(r => r.action === 'matched').length,
    toRestore: restore.length,
    ownersRecovered: restore.filter(r => r.ownerRecovered).length,
    manualReview: rows.filter(r => r.action === 'review').length,
  };
  log(`\nProjects inspected ${summary.inspected}; existing leads matched ${summary.matched}; leads to restore ${summary.toRestore} (owners recovered ${summary.ownersRecovered}); manual review ${summary.manualReview}.`);
  return summary;
}

async function restoreCrmLeads({ apply = process.argv.includes('--apply'), actorEmail = arg('actor-email'), only = arg('only') ? arg('only').split(',').map(s => s.trim()) : null, out = arg('out'), connect = true, log = console.log } = {}) {
  if (connect) {
    loadEnv();
    assertDbUriConfigured();
    log('Connecting to database...');
    await mongoose.connect(process.env.DB_URI);
    const dbName = assertSafeDatabaseName(mongoose.connection);
    log(`Connected (db: ${dbName}). Mode: ${apply ? 'APPLY' : 'dry run (nothing is written)'}.`);
    await assertNotLeopardDatabase(mongoose.connection);
  }
  /* eslint-disable global-require */
  const Lead = require('../models/crm/leadModel');
  const Activity = require('../models/crm/activityModel');
  const User = require('../models/userModel');
  /* eslint-enable global-require */

  let actor = null;
  if (apply) {
    if (!actorEmail) throw new SafetyError('--apply needs --actor-email=<the MD running the recovery> (recorded on each restored lead\'s timeline).');
    actor = await User.findOne({ email: String(actorEmail).toLowerCase() }, { name: 1 }).lean();
    if (!actor) throw new SafetyError(`No user with email ${actorEmail}.`);
  }

  const rows = await buildPlan({ only, log });
  const summary = printPlan(rows, log);
  if (out) fs.writeFileSync(out, JSON.stringify({ summary, rows }, null, 2));
  if (!apply) {
    log('\nDry run: nothing was written.');
    return { summary, rows, restored: [] };
  }

  const toRestore = rows.filter(r => r.action === 'restore');
  const restored = [];
  if (toRestore.length) {
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        restored.length = 0;
        for (const r of toRestore) {
          const doc = new Lead(r.lead);
          await doc.validate();
          // Raw insert keeps the ORIGINAL createdAt/updatedAt (Mongoose timestamps would stamp now).
          // A concurrent insert of the same id / phone / ref code fails the whole transaction.
          await Lead.collection.insertOne(doc.toObject({ depopulate: true }), { session });
          await Activity.create([{
            lead: doc._id,
            type: 'system',
            body: `Lead restored from Deal Engine deal ${r.lead.commercial.dealNumber} (${r.lead.commercial.projectCode}) after the CRM leads were cleared. Restored with its original ref code, stage (${r.lead.stage}), owner and timeline; nothing in the Deal Engine was changed.`,
            author: actor._id,
          }], { session });
          restored.push({ dealNumber: r.lead.commercial.dealNumber, refCode: r.lead.refCode, id: String(doc._id), stage: r.lead.stage });
        }
      });
    } finally {
      await session.endSession();
    }
  }
  log(`\nRestored ${restored.length} lead(s): ${restored.map(x => `${x.refCode} -> ${x.dealNumber} (${x.stage})`).join(', ') || 'none'}.`);
  return { summary, rows, restored };
}

if (require.main === module) {
  restoreCrmLeads()
    .then(() => mongoose.disconnect())
    .catch(async err => {
      console.error(err instanceof SafetyError ? err.message : `Recovery failed: ${err.message}`);
      await mongoose.disconnect().catch(() => {});
      process.exit(1);
    });
}

module.exports = { restoreCrmLeads, buildPlan, parseCreation, parseDetailEdits };
