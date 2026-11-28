'use strict';

const mongoose = require('mongoose');
const ApiError = require('../../utils/apiError');
const { maxBytes } = require('./attachmentService');

// Staged (chunked) uploads for attachments. The backend runs as a Vercel serverless function, whose
// request body limit (about 4.5 MB) is below the 10 MB attachment limit - a phone photo or a scanned
// PDF of a few MB would otherwise fail at the platform with no useful message. The browser sends the
// file in chunks under that limit (the same pattern the backup restore upload already uses -
// backup/backup.service.js#startUpload/putChunk), then names the upload when attaching it to a record;
// only then is it validated (attachmentService.validateFile) and written to the private attachment
// storage. Staged data is binary (BSON Binary), never Base64, belongs to the user who started it, and
// expires on its own after a day if never used (TTL indexes).

const CHUNK_MAX_BYTES = 3.5 * 1024 * 1024;
const TTL_SECONDS = 24 * 3600;
const sessions = () => mongoose.connection.collection('attachmentuploads');
const chunks = () => mongoose.connection.collection('attachmentuploadchunks');

let indexed = false;
async function ensureIndexes() {
  if (indexed) return;
  await sessions().createIndex({ createdAt: 1 }, { expireAfterSeconds: TTL_SECONDS });
  await chunks().createIndex({ createdAt: 1 }, { expireAfterSeconds: TTL_SECONDS });
  await chunks().createIndex({ upload: 1, index: 1 }, { unique: true });
  indexed = true;
}

const oid = (id, what = 'upload') => {
  if (!mongoose.Types.ObjectId.isValid(String(id))) throw new ApiError(`Invalid ${what} id.`, 400);
  return new mongoose.Types.ObjectId(String(id));
};

/** Starts a staged upload: { name, size, type } -> { uploadId, chunkBytes, chunks }. */
async function start({ name, size, type, userId }) {
  await ensureIndexes();
  const bytes = Number(size);
  const fileName = String(name || '').trim();
  if (!fileName) throw new ApiError('The file has no name.', 400);
  if (!Number.isFinite(bytes) || bytes <= 0) throw new ApiError(`"${fileName.slice(0, 120)}" is empty.`, 400);
  if (bytes > maxBytes()) throw new ApiError(`"${fileName.slice(0, 120)}" is larger than the ${Math.round((maxBytes() / 1048576) * 10) / 10} MB limit.`, 413);
  const { insertedId } = await sessions().insertOne({
    name: fileName.slice(0, 200), size: bytes, type: String(type || '').slice(0, 120), received: 0, createdBy: userId ? oid(userId, 'user') : null, createdAt: new Date(),
  });
  return { uploadId: String(insertedId), chunkBytes: CHUNK_MAX_BYTES, chunks: Math.ceil(bytes / CHUNK_MAX_BYTES) };
}

async function ownSession(uploadId, userId) {
  const session = await sessions().findOne({ _id: oid(uploadId) });
  // Another user's staged upload does not exist for this caller.
  if (!session || String(session.createdBy) !== String(userId)) throw new ApiError('Upload not found or expired - choose the file again.', 404);
  return session;
}

/** Stores one chunk (raw bytes). Re-sending a chunk replaces it, so a retry is harmless. */
async function putChunk(uploadId, index, data, userId) {
  const session = await ownSession(uploadId, userId);
  const n = Number(index);
  const expected = Math.ceil(session.size / CHUNK_MAX_BYTES);
  if (!Number.isInteger(n) || n < 0 || n >= expected) throw new ApiError('Invalid chunk index.', 400);
  if (!Buffer.isBuffer(data) || !data.length || data.length > CHUNK_MAX_BYTES) throw new ApiError('Invalid chunk.', 400);
  await chunks().updateOne({ upload: session._id, index: n }, { $set: { upload: session._id, index: n, data, createdAt: new Date() } }, { upsert: true });
  const received =
    (await chunks().aggregate([{ $match: { upload: session._id } }, { $group: { _id: null, bytes: { $sum: { $binarySize: '$data' } } } }]).toArray())[0]?.bytes || 0;
  if (received > session.size) throw new ApiError('More data was sent than the file size.', 400);
  await sessions().updateOne({ _id: session._id }, { $set: { received } });
  return { received, size: session.size };
}

/**
 * The complete staged file as a multer-like { originalname, mimetype, buffer }. Refused unless every
 * byte arrived. Validation of the content is the caller's (attachmentService), exactly as for a
 * direct upload; the staged data stays until the caller confirms it was stored (takeAll().done).
 */
async function take(uploadId, userId) {
  const session = await ownSession(uploadId, userId);
  const parts = await chunks().find({ upload: session._id }).sort({ index: 1 }).toArray();
  const buffer = Buffer.concat(parts.map(p => Buffer.from(p.data.buffer || p.data)));
  if (buffer.length !== session.size) throw new ApiError(`"${session.name}" did not finish uploading (${buffer.length} of ${session.size} bytes) - try again.`, 400);
  return { file: { originalname: session.name, mimetype: session.type, buffer }, id: session._id };
}

async function discard(id) {
  await chunks().deleteMany({ upload: id });
  await sessions().deleteOne({ _id: id });
}

/** Cancels a staged upload (the user removed the file before attaching it). */
async function cancel(uploadId, userId) {
  const session = await ownSession(uploadId, userId);
  await discard(session._id);
}

/**
 * Every staged file named in `uploadIds` (all must be complete and the caller's): { files, done } -
 * call done() once they are stored, which removes the staged data (a failed attach keeps it for a
 * retry; anything left over expires after a day).
 */
async function takeAll(uploadIds, userId) {
  if (!Array.isArray(uploadIds) || !uploadIds.length) return { files: [], done: async () => {} };
  if (uploadIds.length > 20) throw new ApiError('Attach at most 20 files at a time.', 400);
  const taken = [];
  for (const id of uploadIds) {
    // eslint-disable-next-line no-await-in-loop
    taken.push(await take(id, userId));
  }
  return { files: taken.map(t => t.file), done: () => Promise.all(taken.map(t => discard(t.id))) };
}

module.exports = { start, putChunk, take, takeAll, cancel, CHUNK_MAX_BYTES, COLLECTIONS: ['attachmentuploads', 'attachmentuploadchunks'] };
