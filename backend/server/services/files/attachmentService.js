'use strict';

const crypto = require('crypto');
const path = require('path');
const mongoose = require('mongoose');
const { Readable } = require('stream');
const { finished } = require('stream/promises');
const ApiError = require('../../utils/apiError');
const Attachment = require('../../models/system/attachmentModel');
const { Resources } = require('../../utils/appConstant');
const { safeFileName } = require('../../utils/contentDisposition');

// PDF attachments of purchase orders, sales orders and journal entries.
//
// Storage: the private `attachmentfiles` GridFS bucket in this database - the same storage the
// backups already use, private by construction (no public URL exists), available on every
// deployment including Vercel, and part of the database, so a backup and a restore carry the files
// and their records together (server/backup/backup.files.js).
//
// Every file is checked before anything is stored: a .pdf name, a PDF content type, the PDF
// signature in its first bytes (a renamed executable or image is refused whatever its name and
// type say), the size limit and the per-record count limit. The stored name is generated; the
// uploaded name is only kept (cleaned) for display and downloads.

const BUCKET = 'attachmentfiles';
const PDF_TYPES = ['application/pdf', 'application/x-pdf'];
// Images - CRM leads only (Change Request 1, Feature 7: "PDF AND images supported"); purchase
// orders/sales orders/journal entries stay PDF-only, unchanged, per their own OWNERS entry below.
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
// Unified 10 MB per file across every lead-creation channel (Change Request 1, Feature 7) - this
// used to default to 4 MB specifically on Vercel (its Node.js serverless functions have a request
// body limit well below 10 MB on most plans/runtimes), which was the actual root of the "website
// lead 4MB vs phone lead 10MB" inconsistency the client reported: both channels already shared
// this ONE function, but its own default silently varied by deployment environment. The flat 10MB
// below is overridable via ATTACHMENT_MAX_MB - if Vercel's platform-level body limit for this
// project's current plan/runtime is still below 10MB, raising this constant alone cannot bypass
// that (uploads between the platform limit and 10MB would fail with a platform-level error before
// ever reaching this code) - see this feature's note in the deployment report.
const maxBytes = () => Math.max(0.1, Number(process.env.ATTACHMENT_MAX_MB) || 10) * 1024 * 1024;
const maxFiles = () => Math.max(1, Math.floor(Number(process.env.ATTACHMENT_MAX_FILES) || 20));

// The records that take attachments, by the URL segment the API uses for them. `resource` is the
// ERP resource:action permission name (controller/attachmentController.js#guardOwner) - CrmLead
// has none, because the CRM route that serves it (routes/crm/leadAttachmentRoute.js) gates on the
// CRM's own role vocabulary instead and never calls guardOwner/assertCan. `allowImages` is CrmLead-
// only (Feature 7) - PO/SO/JE attachments remain PDF-only, matching every existing integration
// that already expects a PDF there.
const OWNERS = {
  'purchase-orders': { ownerType: 'PurchaseOrder', model: 'PurchaseOrder', resource: Resources.purchaseOrders, allowImages: false },
  'sales-orders': { ownerType: 'SalesOrder', model: 'SalesOrder', resource: Resources.salesOrders, allowImages: false },
  'journal-entries': { ownerType: 'JournalEntry', model: 'JournalEntry', resource: Resources.journalEntries, allowImages: false },
  'crm-leads': { ownerType: 'CrmLead', model: 'CrmLead', resource: null, allowImages: true },
  // Reservia Commercial - supplier quotes / supporting documents attached to a project
  // (resource: null since Commercial gates via middleware/commercialAccess.js, not the ERP's
  // resource:action list - same reasoning as crm-leads above).
  'commercial-projects': { ownerType: 'CommercialProject', model: 'CommercialProject', resource: null, allowImages: true },
  // Go-live Developer Pack F10: HR expense claim receipts - a photo of a paper receipt is the
  // normal case (allowImages: true), gated by middleware/hrAccess.js, not the ERP's resource:
  // action list (resource: null, same reasoning as crm-leads/commercial-projects above).
  // allowCsv (2 Dec 2026): expense claims and site visits also take CSV (e.g. a mileage or receipts
  // export) - those two owners only; every other owner keeps exactly its earlier types.
  'hr-expenses': { ownerType: 'HrExpense', model: 'HrExpense', resource: null, allowImages: true, allowOffice: true, allowCsv: true },
  // HR attendance supporting documents (sick notes, signed timesheets) and site-visit documents
  // (reports, photos) - same HR gate (services/hr/hrService.js#listRecordFiles / fileForDownload).
  'hr-attendance': { ownerType: 'HrAttendance', model: 'HrAttendance', resource: null, allowImages: true, allowOffice: true },
  'hr-visits': { ownerType: 'HrVisit', model: 'HrVisit', resource: null, allowImages: true, allowOffice: true, allowCsv: true },
  // HR document management (29 Nov 2026): the employee's own documents (the checklist - ID copy,
  // contract, medical certificate... - the personnel file and exit documents), request forms (e.g.
  // a sick-leave medical certificate), training certificates and candidates' CVs. Same HR gate
  // (services/hr/hrService.js), same private storage. HR owners also take Word/Excel (.docx/.xlsx -
  // verified, macro-free); every other owner keeps exactly its earlier types.
  'hr-employees': { ownerType: 'HrEmployee', model: 'HrEmployee', resource: null, allowImages: true, allowOffice: true },
  'hr-forms': { ownerType: 'HrForm', model: 'HrForm', resource: null, allowImages: true, allowOffice: true },
  'hr-training': { ownerType: 'HrTraining', model: 'HrTraining', resource: null, allowImages: true, allowOffice: true },
  // Files attached while a document is still in its workflow (routes/workflow/workflowRoute.js checks
  // the stage's own permissions). PDF only: they move to the posted record, whose owners take PDFs.
  'workflow-instances': { ownerType: 'WorkflowInstance', model: 'WorkflowInstance', resource: null, allowImages: false },
  'hr-candidates': { ownerType: 'HrCandidate', model: 'HrCandidate', resource: null, allowImages: true, allowOffice: true },
};
const OWNER_BY_TYPE = Object.fromEntries(Object.values(OWNERS).map(o => [o.ownerType, o]));

const bucket = () => new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: BUCKET });

function ownerOf(ownerKey) {
  const owner = OWNERS[ownerKey];
  if (!owner) throw new ApiError('Attachments are not supported for this kind of record.', 400);
  return owner;
}

// Executables, archives and scripts by their first bytes - refused even if a PDF signature follows.
const FORBIDDEN_MAGIC = [
  Buffer.from('MZ'),
  Buffer.from([0x7f, 0x45, 0x4c, 0x46]),
  Buffer.from('PK\u0003\u0004'),
  Buffer.from('#!'),
  Buffer.from([0xca, 0xfe, 0xba, 0xbe]),
  Buffer.from([0xcf, 0xfa, 0xed, 0xfe]),
];

// Image signature checks (Feature 7) - same "mimetype AND extension AND magic bytes" rigor as the
// PDF check below; a renamed non-image file is refused whatever its name/declared type claims.
const IMAGE_EXTENSIONS = { 'image/jpeg': /\.(jpe?g)$/i, 'image/png': /\.png$/i, 'image/webp': /\.webp$/i };
function isJpeg(head) {
  return head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
}
function isPng(head) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return head.subarray(0, sig.length).equals(sig);
}
function isWebp(head) {
  return head.length >= 12 && head.subarray(0, 4).toString('ascii') === 'RIFF' && head.subarray(8, 12).toString('ascii') === 'WEBP';
}
const IMAGE_MAGIC_CHECKS = { 'image/jpeg': isJpeg, 'image/png': isPng, 'image/webp': isWebp };

// Word / Excel (HR owners only): the Office Open XML formats, checked by content - a ZIP package with
// [Content_Types].xml and the format's own main part. Macro-enabled packages (a vbaProject.bin
// inside, or .docm/.xlsm) and the legacy binary .doc/.xls (which can carry macros) are refused.
const OFFICE = {
  '.docx': { contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', part: 'word/document.xml', label: 'Word' },
  '.xlsx': { contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', part: 'xl/workbook.xml', label: 'Excel' },
};
// Browsers (especially on phones) often send these generic types for Office files.
const GENERIC_TYPES = ['', 'application/octet-stream', 'application/zip', 'application/x-zip-compressed'];
function officeCheck(file, label) {
  const ext = path.extname(String(file.originalname || '')).toLowerCase();
  const kind = OFFICE[ext];
  if (!kind) return null;
  const mimetype = String(file.mimetype || '').toLowerCase();
  if (mimetype !== kind.contentType && !GENERIC_TYPES.includes(mimetype)) throw new ApiError(`${label}'s file extension does not match its type (${file.mimetype}).`, 400);
  const buf = file.buffer;
  const zip = buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
  if (!zip || !buf.includes('[Content_Types].xml') || !buf.includes(kind.part)) throw new ApiError(`${label} is not a valid ${kind.label} file (its content does not match).`, 400);
  if (buf.includes('vbaProject.bin')) throw new ApiError(`${label} contains macros - save it as a macro-free ${ext} (or PDF) and upload that.`, 400);
  return { name: safeFileName(file.originalname, kind.contentType, `document${ext}`), contentType: kind.contentType };
}

// CSV (owners with allowCsv only): a .csv name, a CSV/text (or generic) declared type, and content
// that is plain text - no NUL or other binary control bytes anywhere (a renamed binary is refused).
// Encoding is not forced (Excel writes UTF-8 or the Windows code page); the file is stored as is and
// always downloaded as an attachment (utils/contentDisposition.js, nosniff).
const CSV_TYPES = ['text/csv', 'application/csv', 'text/comma-separated-values', 'text/x-csv', 'application/vnd.ms-excel', 'text/plain', '', 'application/octet-stream'];
function csvCheck(file, label) {
  const name = String(file.originalname || '').trim();
  if (!/\.csv$/i.test(name)) return null;
  const mimetype = String(file.mimetype || '').toLowerCase().split(';')[0].trim();
  if (!CSV_TYPES.includes(mimetype)) throw new ApiError(`${label}'s file extension does not match its type (${file.mimetype}).`, 400);
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(file.buffer.toString('latin1'))) throw new ApiError(`${label} is not a valid CSV file (its content is not plain text).`, 400);
  return { name: safeFileName(file.originalname, 'text/csv', 'attachment.csv'), contentType: 'text/csv' };
}

/**
 * Checks one uploaded file ({ originalname, mimetype, buffer }); returns its cleaned display name
 * and resolved content type. PDF is always accepted; images (jpeg/png/webp) only when `allowImages`
 * is true for this owner (CRM leads - Feature 7: "PDF AND images supported"; purchase orders/sales
 * orders/journal entries stay PDF-only).
 */
function validateFile(file, { allowImages = false, allowOffice = false, allowCsv = false } = {}) {
  const label = `"${String(file?.originalname || 'file').slice(0, 120)}"`;
  if (!file || !Buffer.isBuffer(file.buffer) || !file.buffer.length) throw new ApiError(`${label} is empty.`, 400);
  if (file.buffer.length > maxBytes()) throw new ApiError(`${label} is larger than the ${Math.round((maxBytes() / 1048576) * 10) / 10} MB limit.`, 413);
  // HR owners (which accept more types): risky extensions are named as such up front. Other owners
  // keep their exact earlier behaviour (anything not PDF/image is refused below).
  if (allowOffice && /\.(docm|xlsm|dotm|xltm|doc|xls|exe|bat|cmd|com|msi|js|vbs|ps1|sh|jar|scr|html?|svg)$/i.test(String(file.originalname || ''))) {
    throw new ApiError(`${label} is not a supported file type.`, 400);
  }
  // Word / Excel are ZIP packages - checked here, before the generic "no archives" rule below.
  if (allowOffice) {
    const office = officeCheck(file, label);
    if (office) return office;
  }

  const head = file.buffer.subarray(0, 1024);
  if (FORBIDDEN_MAGIC.some(magic => head.subarray(0, magic.length).equals(magic))) {
    throw new ApiError(`${label} is not a supported file (its content is a different format).`, 400);
  }

  if (allowCsv) {
    const csv = csvCheck(file, label);
    if (csv) return csv;
  }

  const mimetype = String(file.mimetype || '').toLowerCase();
  const name = String(file.originalname || '').trim();
  const isPdfCandidate = PDF_TYPES.includes(mimetype) || /\.pdf$/i.test(name);
  if (isPdfCandidate) {
    if (!/\.pdf$/i.test(name)) throw new ApiError(`${label} is not a PDF file (only .pdf files can be attached).`, 400);
    if (!PDF_TYPES.includes(mimetype)) throw new ApiError(`${label} is not a PDF file (its type is ${file.mimetype || 'unknown'}).`, 400);
    if (head.indexOf('%PDF-') === -1) throw new ApiError(`${label} is not a valid PDF file (its content does not start like a PDF).`, 400);
    return { name: safeFileName(file.originalname, 'application/pdf', 'attachment.pdf'), contentType: 'application/pdf' };
  }

  if (allowImages && IMAGE_TYPES.includes(mimetype)) {
    const extensionOk = IMAGE_EXTENSIONS[mimetype]?.test(name);
    if (!extensionOk) throw new ApiError(`${label}'s file extension does not match its type (${file.mimetype}).`, 400);
    if (!IMAGE_MAGIC_CHECKS[mimetype](head)) throw new ApiError(`${label} is not a valid ${mimetype.replace('image/', '')} image (its content does not match).`, 400);
    const fallback = { 'image/jpeg': 'attachment.jpg', 'image/png': 'attachment.png', 'image/webp': 'attachment.webp' }[mimetype];
    return { name: safeFileName(file.originalname, mimetype, fallback), contentType: mimetype };
  }

  throw new ApiError(
    allowOffice
      ? `${label} is not a supported file (PDF, JPEG, PNG, WEBP, ${allowCsv ? 'CSV, ' : ''}Word .docx or Excel .xlsx can be attached).`
      : allowImages
        ? `${label} is not a supported file (only PDF, JPEG, PNG or WEBP can be attached).`
        : `${label} is not a PDF file (only .pdf files can be attached).`,
    400
  );
}

async function loadOwner(owner, ownerId) {
  if (!mongoose.Types.ObjectId.isValid(String(ownerId))) throw new ApiError('Invalid record id.', 400);
  // Straight from the collection: the order models populate their items on every find.
  const exists = await mongoose.model(owner.model).collection.findOne({ _id: new mongoose.Types.ObjectId(String(ownerId)) }, { projection: { _id: 1 } });
  if (!exists) throw new ApiError('The record was not found.', 404);
  return new mongoose.Types.ObjectId(String(ownerId));
}

const shape = a => ({
  _id: a._id,
  ownerType: a.ownerType,
  owner: a.owner,
  originalName: a.originalName,
  contentType: a.contentType,
  size: a.size,
  sha256: a.sha256,
  uploadedBy: a.uploadedBy,
  category: a.category ?? null,
  createdAt: a.createdAt,
});

/** The record's attachments (oldest first); only one category's when `category` is given. */
async function listAttachments(ownerKey, ownerId, { category } = {}) {
  const owner = ownerOf(ownerKey);
  const id = await loadOwner(owner, ownerId);
  const filter = { ownerType: owner.ownerType, owner: id };
  if (category !== undefined) filter.category = category;
  const rows = await Attachment.find(filter).sort({ createdAt: 1 }).populate({ path: 'uploadedBy', select: 'name' }).lean();
  return rows.map(shape);
}

async function writeFile(buffer, { ownerType, owner, name, contentType }) {
  const fileId = new mongoose.Types.ObjectId();
  const ext = path.extname(name) || '';
  const upload = bucket().openUploadStreamWithId(fileId, `${fileId}${ext}`, { contentType, metadata: { ownerType, owner, originalName: name } });
  try {
    Readable.from([buffer]).pipe(upload);
    await finished(upload);
  } catch (err) {
    await Promise.resolve(upload.abort()).catch(() => {});
    throw err;
  }
  return fileId;
}

const removeFile = fileId =>
  bucket()
    .delete(fileId)
    .catch(err => {
      if (!/not found|FileNotFound/i.test(String(err.code || err.message))) throw err;
    });

/**
 * Stores the uploaded files on a record (PDFs always; images too when the owner allows them -
 * Feature 7). All files are validated first; if storing any of them fails, the ones stored by
 * this request are removed again (no orphaned files, no half-done request). A file already
 * attached to the record (same content) is not stored twice - a retried upload is harmless.
 */
async function uploadAttachments({ ownerKey, ownerId, files, userId, category }) {
  const owner = ownerOf(ownerKey);
  if (!Array.isArray(files) || !files.length) throw new ApiError('Choose at least one file to attach.', 400);
  const ownerObjectId = await loadOwner(owner, ownerId);
  const checked = files.map(file => {
    const { name, contentType } = validateFile(file, { allowImages: owner.allowImages, allowOffice: owner.allowOffice, allowCsv: owner.allowCsv });
    return { name, contentType, buffer: file.buffer, sha256: crypto.createHash('sha256').update(file.buffer).digest('hex') };
  });

  const existing = await Attachment.find({ ownerType: owner.ownerType, owner: ownerObjectId }).select('sha256').lean();
  const known = new Set(existing.map(a => a.sha256));
  const fresh = [];
  for (const file of checked) {
    if (!known.has(file.sha256)) {
      known.add(file.sha256);
      fresh.push(file);
    }
  }
  if (existing.length + fresh.length > maxFiles()) throw new ApiError(`A record can have at most ${maxFiles()} attachments (this one has ${existing.length}).`, 400);

  const created = [];
  const written = [];
  try {
    for (const file of fresh) {
      // eslint-disable-next-line no-await-in-loop
      const fileId = await writeFile(file.buffer, { ownerType: owner.ownerType, owner: ownerObjectId, name: file.name, contentType: file.contentType });
      written.push(fileId);
      // eslint-disable-next-line no-await-in-loop
      const doc = await Attachment.create({
        ownerType: owner.ownerType,
        owner: ownerObjectId,
        file: fileId,
        originalName: file.name,
        contentType: file.contentType,
        size: file.buffer.length,
        sha256: file.sha256,
        uploadedBy: userId || null,
        category: category ?? null,
      });
      created.push(doc);
    }
  } catch (err) {
    await Attachment.deleteMany({ _id: { $in: created.map(d => d._id) } }).catch(() => {});
    await Promise.all(written.map(fileId => removeFile(fileId).catch(() => {})));
    // A concurrent retry of the same upload won the race: the file is attached - not an error.
    if (err?.code === 11000) return listAttachments(ownerKey, ownerId, category !== undefined ? { category } : {});
    throw err instanceof ApiError ? err : new ApiError(`The attachment could not be stored: ${err.message}`, 500);
  }
  return listAttachments(ownerKey, ownerId, category !== undefined ? { category } : {});
}

/**
 * Replaces one attachment with a new file: the new file is validated and stored FIRST (same record,
 * same category), and only then is the old record and its stored file removed - a failed upload
 * leaves the original untouched. Returns the new attachment.
 */
async function replaceAttachment(attachment, file, { userId } = {}) {
  const owner = OWNER_BY_TYPE[attachment.ownerType];
  if (!owner) throw new ApiError('Attachments are not supported for this kind of record.', 400);
  const { name, contentType } = validateFile(file, { allowImages: owner.allowImages, allowOffice: owner.allowOffice, allowCsv: owner.allowCsv });
  const sha256 = crypto.createHash('sha256').update(file.buffer).digest('hex');
  if (sha256 === attachment.sha256) throw new ApiError('That is the same file that is already attached - nothing to replace.', 400);
  const clash = await Attachment.findOne({ ownerType: attachment.ownerType, owner: attachment.owner, sha256 }).select('originalName').lean();
  if (clash) throw new ApiError(`That exact file is already attached to this record (as "${clash.originalName}").`, 409);
  const fileId = await writeFile(file.buffer, { ownerType: attachment.ownerType, owner: attachment.owner, name, contentType });
  let doc;
  try {
    doc = await Attachment.create({ ownerType: attachment.ownerType, owner: attachment.owner, file: fileId, originalName: name, contentType, size: file.buffer.length, sha256, uploadedBy: userId || null, category: attachment.category ?? null });
  } catch (err) {
    await removeFile(fileId).catch(() => {});
    throw err instanceof ApiError ? err : new ApiError(`The replacement could not be stored: ${err.message}`, 500);
  }
  await deleteAttachment(attachment);
  return shape(await Attachment.findById(doc._id).populate({ path: 'uploadedBy', select: 'name' }).lean());
}

/** Removes every attachment (records and stored files) of a record that is being deleted. */
async function removeOwnerFiles(ownerKey, ownerId) {
  const owner = ownerOf(ownerKey);
  const rows = await Attachment.find({ ownerType: owner.ownerType, owner: ownerId }).lean();
  for (const a of rows) {
    // eslint-disable-next-line no-await-in-loop
    await deleteAttachment(a);
  }
  return rows.length;
}

/**
 * Stores a document the SYSTEM generated (e.g. an issued proposal PDF, Deal Engine C15/C17) on a
 * record. Same validation, storage and hashing as an upload, but not counted against the per-record
 * upload limit (users never chose these files). Returns the attachment document.
 */
async function storeGeneratedFile({ ownerKey, ownerId, buffer, name, contentType, userId = null }) {
  const owner = ownerOf(ownerKey);
  const ownerObjectId = await loadOwner(owner, ownerId);
  const checked = validateFile({ buffer, originalname: name, mimetype: contentType }, { allowImages: owner.allowImages, allowOffice: owner.allowOffice, allowCsv: owner.allowCsv });
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  const fileId = await writeFile(buffer, { ownerType: owner.ownerType, owner: ownerObjectId, name: checked.name, contentType: checked.contentType });
  try {
    return await Attachment.create({ ownerType: owner.ownerType, owner: ownerObjectId, file: fileId, originalName: checked.name, contentType: checked.contentType, size: buffer.length, sha256, uploadedBy: userId || null });
  } catch (err) {
    await removeFile(fileId).catch(() => {});
    throw err;
  }
}

/** Reads a stored file fully into memory (generated documents are small). */
async function readFileBuffer(fileId) {
  const chunks = [];
  await new Promise((resolve, reject) => {
    bucket().openDownloadStream(fileId).on('data', c => chunks.push(c)).on('error', reject).on('end', resolve);
  });
  return Buffer.concat(chunks);
}

/** The attachment record (lean) and which owner it belongs to - for the permission check. */
async function getAttachment(id) {
  if (!mongoose.Types.ObjectId.isValid(String(id))) throw new ApiError('Invalid attachment id.', 400);
  const attachment = await Attachment.findById(id).lean();
  if (!attachment) throw new ApiError('Attachment not found.', 404);
  return { attachment, owner: OWNER_BY_TYPE[attachment.ownerType] };
}

/** A read stream of the stored file; rejects (404) if the stored file itself is missing. */
async function openFile(attachment) {
  const file = await mongoose.connection.db.collection(`${BUCKET}.files`).findOne({ _id: attachment.file }, { projection: { length: 1 } });
  if (!file) throw new ApiError('The attached file is missing from storage.', 404);
  return { stream: bucket().openDownloadStream(attachment.file), size: file.length };
}

async function deleteAttachment(attachment) {
  await Attachment.deleteOne({ _id: attachment._id });
  await removeFile(attachment.file);
}

module.exports = { replaceAttachment, removeOwnerFiles, shape, storeGeneratedFile, readFileBuffer, listAttachments, uploadAttachments, getAttachment, openFile, deleteAttachment, validateFile, ownerOf, OWNERS, BUCKET, maxBytes, maxFiles };
