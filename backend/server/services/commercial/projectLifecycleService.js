'use strict';

const mongoose = require('mongoose');
const ApiError = require('../../utils/apiError');
const CommercialProject = require('../../models/commercial/commercialProjectModel');
const CommercialRevision = require('../../models/commercial/commercialRevisionModel');
const LifecycleLog = require('../../models/commercial/commercialProjectLifecycleLogModel');
const Lead = require('../../models/crm/leadModel');
const Activity = require('../../models/crm/activityModel');

// Deal Engine project archive / restore / delete - the Managing Director only (2 Dec 2026).
//
// A Deal Engine project is linked to the CRM (its lead) and possibly the ERP (an ERP project, the
// purchase requisitions made from its BOQ, and through the ERP project its orders, invoices, journal
// entries, payments and stock). Data integrity across the three takes precedence over deleting:
//
//   ARCHIVE  - any project, any stage. Nothing is deleted: the project, its revisions, BOQ, pricing,
//              approvals, proposals and documents are kept; it leaves the active views and is frozen
//              (no recalculation, approval, proposal, PR, ERP link or CRM-driven outcome change -
//              middleware/commercialProjectActive.js and commercialHandoffService.js). The CRM lead
//              keeps its link and is marked "deal archived"; the ERP project is left untouched.
//   RESTORE  - undoes exactly that: the same project, the same Deal Number and the same CRM link come
//              back (nothing is re-created, so nothing can be duplicated).
//   DELETE   - permanent, and ONLY when nothing outside the Deal Engine depends on the project: no ERP
//              project, no purchase requisition from its BOQ, not Won. Otherwise it is refused with the
//              reasons and the MD is told to archive instead - no ERP or accounting record is ever
//              deleted or reversed because of a Deal Engine deletion. A permitted deletion removes the
//              project with its own revisions, approvals, proposals and documents in one transaction,
//              keeps a full snapshot in CommercialProjectLifecycleLog, and unlinks the CRM lead (kept,
//              with its stage, owner, activities and the deal's identifiers as history).
//
// Every action needs a reason, is recorded with who / when / project id / Deal Number / reason in
// CommercialProjectLifecycleLog and on the project's own trail, and in the CRM lead's timeline.
// Platform administration never grants this: only an explicit Deal Engine `md` membership.

const MD_ROLE = 'md';

function assertMd(roles) {
  if (!(roles || []).includes(MD_ROLE)) {
    throw new ApiError('Only the Managing Director (MD) can archive, restore or delete Deal Engine projects.', 403);
  }
}

function cleanReason(reason) {
  const r = String(reason ?? '').trim();
  if (r.length < 3) throw new ApiError('Give a reason (at least 3 characters).', 400);
  return r.slice(0, 500);
}

const oid = id => {
  if (!mongoose.Types.ObjectId.isValid(String(id))) throw new ApiError('Deal Engine project not found.', 404);
  return new mongoose.Types.ObjectId(String(id));
};
const dealLabel = p => p.dealNumber || p.projectCode;

/** The raw project (no populate hooks), or 404. */
async function loadProject(id, session) {
  const p = await CommercialProject.collection.findOne({ _id: oid(id) }, { session });
  if (!p) throw new ApiError('Deal Engine project not found.', 404);
  return p;
}

/**
 * Everything linked to a project, and whether it may be permanently deleted:
 * { project, crm, erp, dealEngine, blockers: [..], canDelete }.
 */
async function dependencyReport(projectOrId, { session } = {}) {
  const p = projectOrId && projectOrId._id && projectOrId.projectCode ? projectOrId : await loadProject(projectOrId, session);
  const db = mongoose.connection.db;
  const count = (c, q) => db.collection(c).countDocuments(q, { session });

  // Deal Engine (removed with the project on a permitted deletion)
  const revisionIds = (await db.collection('commercialrevisions').find({ project: p._id }, { projection: { _id: 1 }, session }).toArray()).map(r => r._id);
  const proposals = await db.collection('commercialproposals').find({ project: p._id }, { projection: { proposalNumber: 1, issuedAt: 1 }, session }).toArray();
  const dealEngine = {
    revisions: revisionIds.length,
    approvals: await count('commercialapprovals', { $or: [{ project: p._id }, { revision: { $in: revisionIds } }] }),
    proposals: proposals.length,
    proposalNumbers: proposals.map(x => x.proposalNumber).filter(Boolean),
    documents: await count('attachments', { ownerType: 'CommercialProject', owner: p._id }),
    syncEvents: await count('commercialsyncevents', { project: p._id }),
  };

  // CRM
  const lead = p.crmLead ? await Lead.collection.findOne({ _id: p.crmLead }, { projection: { refCode: 1, name: 1, stage: 1, owner: 1, commercial: 1, archived: 1 }, session }) : null;
  const crm = lead
    ? { lead: String(lead._id), refCode: lead.refCode, name: lead.name, stage: lead.stage, archived: !!lead.archived, linkedBack: String(lead.commercial?.project || '') === String(p._id) }
    : p.crmLead ? { lead: String(p.crmLead), refCode: p.crmLeadRef || null, missing: true } : null;

  // ERP
  const erpId = p.erpProject || null;
  const erpProject = erpId ? await db.collection('projects').findOne({ _id: erpId }, { projection: { projectNumber: 1, name: 1, status: 1 }, session }) : null;
  const requisitions = await db.collection('requisitions').find({ 'dealEngineSource.commercialProject': p._id }, { projection: { requisitionNumber: 1, number: 1 }, session }).toArray();
  const erp = {
    project: erpId ? { id: String(erpId), projectNumber: erpProject?.projectNumber || p.erpProjectNumber || null, exists: !!erpProject } : p.erpProjectNumber ? { id: null, projectNumber: p.erpProjectNumber, exists: false } : null,
    requisitionsFromBoq: requisitions.length,
  };
  if (erpId) {
    Object.assign(erp, {
      purchaseOrders: await count('purchaseorders', { project: erpId }),
      salesOrders: await count('salesorders', { project: erpId }),
      journalEntries: await count('journalentries', { $or: [{ project: erpId }, { 'lines.project': erpId }] }),
      advancePayments: await count('advancedpayments', { project: erpId }),
      payments: await count('payments', { projectId: erpId }),
      stockTransfers: await count('puctransfers', { $or: [{ project: erpId }, { sourceProject: erpId }] }),
      requisitions: await count('requisitions', { project: erpId }),
    });
  }

  const blockers = [];
  if (erp.project) {
    const n = ['purchaseOrders', 'salesOrders', 'journalEntries', 'advancePayments', 'payments', 'stockTransfers', 'requisitions'].filter(k => erp[k]).map(k => `${erp[k]} ${k.replace(/([A-Z])/g, ' $1').toLowerCase()}`);
    blockers.push(`it is linked to ERP project ${erp.project.projectNumber || erp.project.id}${n.length ? ` (${n.join(', ')})` : ''} - ERP and accounting records are never deleted with a deal`);
  }
  if (requisitions.length) blockers.push(`${requisitions.length} purchase requisition(s) were created from its BOQ`);
  if (p.outcome === 'Won') blockers.push('the deal is Won (a signed contract)');

  return {
    project: { id: String(p._id), dealNumber: p.dealNumber || null, projectCode: p.projectCode, name: p.name, outcome: p.outcome || 'Open', archived: !!p.archived },
    crm, erp, dealEngine, blockers, canDelete: blockers.length === 0,
  };
}

async function logAction({ action, project, user, reason, deps = null, snapshot = null, session }) {
  await LifecycleLog.create([{
    action, project: project._id, dealNumber: project.dealNumber || null, projectCode: project.projectCode || null, projectName: project.name || null,
    actor: user._id, actorName: user.name || null, reason,
    crmLead: project.crmLead || null, crmLeadRef: project.crmLeadRef || null, erpProject: project.erpProject || null, erpProjectNumber: project.erpProjectNumber || null,
    dependencies: deps, snapshot,
  }], { session });
}

/** The CRM side of an action: the lead's deal state + a timeline entry. Never touches stage, owner or details. */
async function noteOnLead(project, { set, unset = {}, body, user, session }) {
  if (!project.crmLead) return null;
  const lead = await Lead.collection.findOne({ _id: project.crmLead }, { projection: { _id: 1, commercial: 1 }, session });
  if (!lead) return null;
  // Only a lead that still points at THIS project is updated (never another deal's link).
  const linked = String(lead.commercial?.project || '') === String(project._id);
  if (linked) {
    await Lead.collection.updateOne({ _id: lead._id, 'commercial.project': project._id }, { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) }, { session });
  }
  await Activity.create([{ lead: lead._id, type: 'system', body, author: user._id }], { session });
  return { lead: String(lead._id), linked };
}

async function inTransaction(fn) {
  const session = await mongoose.startSession();
  try {
    let out;
    await session.withTransaction(async () => {
      out = await fn(session);
    });
    return out;
  } finally {
    await session.endSession();
  }
}

/** MD: archive a project (any stage). */
async function archiveProject(id, { user, roles, reason }) {
  assertMd(roles);
  const why = cleanReason(reason);
  return inTransaction(async session => {
    const p = await loadProject(id, session);
    if (p.archived) throw new ApiError(`Deal ${dealLabel(p)} is already archived.`, 409);
    const at = new Date();
    const deps = await dependencyReport(p, { session });
    const res = await CommercialProject.collection.updateOne(
      { _id: p._id, archived: { $ne: true } },
      { $set: { archived: true, archivedAt: at, archivedBy: user._id, archiveReason: why }, $push: { lifecycle: { action: 'archived', at, by: user._id, byName: user.name || null, reason: why } } },
      { session }
    );
    if (!res.modifiedCount) throw new ApiError(`Deal ${dealLabel(p)} was archived a moment ago.`, 409);
    const crm = await noteOnLead(p, {
      set: { 'commercial.dealState': 'archived', 'commercial.dealStateAt': at },
      body: `Deal Engine deal ${dealLabel(p)} (${p.projectCode}) archived by ${user.name || 'the MD'}. Reason: ${why}. The deal and this lead keep all their history; the MD can restore it.`,
      user, session,
    });
    await logAction({ action: 'archive', project: p, user, reason: why, deps, session });
    console.log(`[Deal Engine] ${dealLabel(p)} archived by ${user._id}: ${why}`);
    return { project: await CommercialProject.findById(p._id).session(session), crm, erp: deps.erp };
  });
}

/** MD: restore an archived project - the same project, Deal Number and CRM link come back. */
async function restoreProject(id, { user, roles, reason }) {
  assertMd(roles);
  const why = cleanReason(reason);
  return inTransaction(async session => {
    const p = await loadProject(id, session);
    if (!p.archived) throw new ApiError(`Deal ${dealLabel(p)} is not archived.`, 409);
    const at = new Date();
    const res = await CommercialProject.collection.updateOne(
      { _id: p._id, archived: true },
      { $set: { archived: false, archivedAt: null, archivedBy: null }, $unset: { archiveReason: '' }, $push: { lifecycle: { action: 'restored', at, by: user._id, byName: user.name || null, reason: why } } },
      { session }
    );
    if (!res.modifiedCount) throw new ApiError(`Deal ${dealLabel(p)} was restored a moment ago.`, 409);
    const crm = await noteOnLead(p, {
      set: { 'commercial.dealStateAt': at },
      unset: { 'commercial.dealState': '' },
      body: `Deal Engine deal ${dealLabel(p)} (${p.projectCode}) restored by ${user.name || 'the MD'}. Reason: ${why}.`,
      user, session,
    });
    const deps = await dependencyReport(p._id, { session });
    await logAction({ action: 'restore', project: p, user, reason: why, deps, session });
    console.log(`[Deal Engine] ${dealLabel(p)} restored by ${user._id}: ${why}`);
    return { project: await CommercialProject.findById(p._id).session(session), crm };
  });
}

/** MD: the deletion pre-check (what is linked, and whether it may be deleted). */
async function deleteCheck(id, { roles }) {
  assertMd(roles);
  return dependencyReport(id);
}

/**
 * MD: permanently delete a project - only when nothing outside the Deal Engine depends on it.
 * `confirm` must be the project's Deal Number (or project code when it has none).
 */
async function deleteProject(id, { user, roles, reason, confirm }) {
  assertMd(roles);
  const why = cleanReason(reason);
  const pre = await loadProject(id);
  if (String(confirm || '').trim() !== dealLabel(pre)) throw new ApiError(`To confirm, type the Deal Number exactly: ${dealLabel(pre)}.`, 400);

  const result = await inTransaction(async session => {
    const p = await loadProject(id, session);
    const deps = await dependencyReport(p, { session });
    if (!deps.canDelete) {
      throw new ApiError(`Deal ${dealLabel(p)} cannot be permanently deleted: ${deps.blockers.join('; ')}. Archive it instead - nothing is lost and the MD can restore it.`, 409, { blockers: deps.blockers, canArchive: !p.archived });
    }
    const db = mongoose.connection.db;
    const revisions = await db.collection('commercialrevisions').find({ project: p._id }, { session }).toArray();
    const revisionIds = revisions.map(r => r._id);
    const approvals = await db.collection('commercialapprovals').find({ $or: [{ project: p._id }, { revision: { $in: revisionIds } }] }, { session }).toArray();
    const proposals = await db.collection('commercialproposals').find({ project: p._id }, { session }).toArray();
    const documents = await db.collection('attachments').find({ ownerType: 'CommercialProject', owner: p._id }, { projection: { originalName: 1, contentType: 1, size: 1, sha256: 1, category: 1, createdAt: 1, uploadedBy: 1 }, session }).toArray();
    const gpRequests = await db.collection('commercialgprequests').find({ project: p._id }, { session }).toArray();
    let snapshot = { project: p, revisions, approvals, gpRequests, proposals, documents };
    if (Buffer.byteLength(JSON.stringify(snapshot)) > 12 * 1024 * 1024) {
      // Keep within a document's size limit: full project, approvals, proposals; revision headers only.
      snapshot = { project: p, revisions: revisions.map(r => ({ _id: r._id, revisionNumber: r.revisionNumber, status: r.status, releaseStatus: r.releaseStatus, pricing: r.pricing, createdAt: r.createdAt })), approvals, gpRequests, proposals, documents, truncated: true };
    }
    await logAction({ action: 'delete', project: p, user, reason: why, deps, snapshot, session });

    await db.collection('commercialapprovals').deleteMany({ $or: [{ project: p._id }, { revision: { $in: revisionIds } }] }, { session });
    await db.collection('commercialgprequests').deleteMany({ project: p._id }, { session });
    await db.collection('commercialproposals').deleteMany({ project: p._id }, { session });
    await db.collection('commercialrevisions').deleteMany({ project: p._id }, { session });
    await db.collection('commercialprojects').deleteOne({ _id: p._id }, { session });
    // CRM: the lead is kept (stage, owner, activities); its link is cleared and the deal's
    // identifiers stay on it as history, marked deleted.
    const crm = await noteOnLead(p, {
      set: { 'commercial.project': null, 'commercial.dealState': 'deleted', 'commercial.dealStateAt': new Date() },
      body: `Deal Engine deal ${dealLabel(p)} (${p.projectCode}) permanently deleted by ${user.name || 'the MD'}. Reason: ${why}. This lead, its stage, owner and history are unchanged; the deal's identifiers stay here for reference.`,
      user, session,
    });
    return { deleted: { id: String(p._id), dealNumber: p.dealNumber || null, projectCode: p.projectCode }, removed: deps.dealEngine, crm };
  }).catch(async err => {
    // A refused deletion is audited too (who tried, and why it was refused).
    if (err?.statusCode === 409 && err.details?.blockers) {
      await LifecycleLog.create({ action: 'delete_blocked', project: pre._id, dealNumber: pre.dealNumber || null, projectCode: pre.projectCode, projectName: pre.name, actor: user._id, actorName: user.name || null, reason: why, crmLead: pre.crmLead || null, crmLeadRef: pre.crmLeadRef || null, erpProject: pre.erpProject || null, erpProjectNumber: pre.erpProjectNumber || null, dependencies: { blockers: err.details.blockers } }).catch(() => {});
    }
    throw err;
  });

  // The project's own stored documents (supplier quotes, issued proposal PDFs) - outside the
  // transaction (file storage). Their metadata is in the deletion snapshot.
  try {
    // eslint-disable-next-line global-require
    await require('../files/attachmentService').removeOwnerFiles('commercial-projects', pre._id);
  } catch (err) {
    console.error(`[Deal Engine] ${dealLabel(pre)} deleted; its stored documents could not all be removed: ${err.message}`);
    result.documentsCleanupError = err.message;
  }
  console.log(`[Deal Engine] ${dealLabel(pre)} permanently deleted by ${user._id}: ${why}`);
  return result;
}

/** Throws when the project is archived (frozen). Accepts a project document or id. */
async function assertProjectActive(projectOrId, what = 'changed') {
  const p = projectOrId && projectOrId.projectCode !== undefined && projectOrId.archived !== undefined
    ? projectOrId
    : await CommercialProject.collection.findOne({ _id: oid(projectOrId) }, { projection: { archived: 1, dealNumber: 1, projectCode: 1 } });
  if (p && p.archived) {
    throw new ApiError(`Deal ${dealLabel(p)} is archived - it cannot be ${what}. The MD can restore it from the archived projects.`, 409);
  }
}

module.exports = { archiveProject, restoreProject, deleteCheck, deleteProject, dependencyReport, assertProjectActive, assertMd, MD_ROLE };
