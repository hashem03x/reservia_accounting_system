'use strict';

// An optional off-site copy of a completed backup, written to any S3-compatible bucket - AWS S3,
// Cloudflare R2 and Backblaze B2 all speak the same S3 API, so one client works against any of
// them (only the endpoint/region differ). A no-op everywhere in this module until
// BACKUP_OFFSITE_BUCKET, BACKUP_OFFSITE_ACCESS_KEY_ID and BACKUP_OFFSITE_SECRET_ACCESS_KEY are all
// set - see backend/.env.example. Never throws: every function resolves with either
// `{ skipped: true }` (not configured) or `{ ok, ... }` / `{ ok: false, error }` - a failed off-site
// copy must never fail or block the backup itself, which is already safely written and verified in
// its primary storage (backup.store.js - GridFS or the server filesystem) by the time this runs.
//
// BACKUP_OFFSITE_ENDPOINT: leave unset for real AWS S3 (the SDK talks to AWS directly); set to the
// provider's S3-compatible endpoint for anything else, e.g.:
//   Cloudflare R2   https://<account-id>.r2.cloudflarestorage.com
//   Backblaze B2    https://s3.<region>.backblazeb2.com
// BACKUP_OFFSITE_REGION: "auto" works for R2; B2/S3 need their real region (e.g. "us-west-004",
// "us-east-1"). BACKUP_OFFSITE_FORCE_PATH_STYLE=true if the provider needs path-style requests
// (some B2/R2 setups do - leave unset/false for real AWS S3). BACKUP_OFFSITE_PREFIX groups the
// objects under a folder-like key prefix inside the bucket (default "reservia-backups").
//
// The AWS SDK itself is required lazily (only once something is actually configured) so a
// deployment that never sets these variables does not need the package loaded at all.

const isConfigured = () =>
  !!(process.env.BACKUP_OFFSITE_BUCKET && process.env.BACKUP_OFFSITE_ACCESS_KEY_ID && process.env.BACKUP_OFFSITE_SECRET_ACCESS_KEY);

let _client = null;
function client() {
  if (_client) return _client;
  // eslint-disable-next-line global-require
  const { S3Client } = require('@aws-sdk/client-s3');
  _client = new S3Client({
    region: process.env.BACKUP_OFFSITE_REGION || 'auto',
    endpoint: process.env.BACKUP_OFFSITE_ENDPOINT || undefined,
    forcePathStyle: String(process.env.BACKUP_OFFSITE_FORCE_PATH_STYLE || '').toLowerCase() === 'true',
    credentials: {
      accessKeyId: process.env.BACKUP_OFFSITE_ACCESS_KEY_ID,
      secretAccessKey: process.env.BACKUP_OFFSITE_SECRET_ACCESS_KEY,
    },
  });
  return _client;
}

const bucket = () => process.env.BACKUP_OFFSITE_BUCKET;
const prefix = () => String(process.env.BACKUP_OFFSITE_PREFIX || 'reservia-backups').replace(/^\/+|\/+$/g, '');
const keyFor = fileName => `${prefix()}/${fileName}`;
const describe = () => (isConfigured() ? { configured: true, bucket: bucket(), endpoint: process.env.BACKUP_OFFSITE_ENDPOINT || 'aws-s3' } : { configured: false });

/**
 * Uploads a backup's bytes to the configured bucket. `stream` is the backup file's own read
 * stream (backup.store.js#openRead) - never buffered whole into memory. Resolves
 * `{ skipped: true }` when not configured; otherwise `{ ok: true, destination, key }` or
 * `{ ok: false, error }` - never rejects.
 */
async function upload({ fileName, stream, sizeBytes, sha256 }) {
  if (!isConfigured()) return { skipped: true };
  try {
    // eslint-disable-next-line global-require
    const { PutObjectCommand } = require('@aws-sdk/client-s3');
    const key = keyFor(fileName);
    await client().send(
      new PutObjectCommand({
        Bucket: bucket(),
        Key: key,
        Body: stream,
        ContentType: 'application/gzip',
        ContentLength: sizeBytes || undefined,
        Metadata: sha256 ? { 'reservia-sha256': sha256 } : undefined,
      })
    );
    return { ok: true, destination: `s3://${bucket()}/${key}`, key };
  } catch (err) {
    return { ok: false, error: String(err.message || err).slice(0, 500) };
  }
}

/** Confirms the object exists off-site and (when the provider reports a size) that it matches. */
async function verify({ fileName, sizeBytes }) {
  if (!isConfigured()) return { skipped: true };
  try {
    // eslint-disable-next-line global-require
    const { HeadObjectCommand } = require('@aws-sdk/client-s3');
    const head = await client().send(new HeadObjectCommand({ Bucket: bucket(), Key: keyFor(fileName) }));
    const ok = sizeBytes == null || head.ContentLength == null || Number(head.ContentLength) === Number(sizeBytes);
    return { ok, sizeBytes: head.ContentLength == null ? null : Number(head.ContentLength) };
  } catch (err) {
    return { ok: false, error: String(err.message || err).slice(0, 500) };
  }
}

/** Removes the off-site copy (kept in step with a local `deleteBackup` / retention prune). */
async function remove(fileName) {
  if (!isConfigured()) return { skipped: true };
  try {
    // eslint-disable-next-line global-require
    const { DeleteObjectCommand } = require('@aws-sdk/client-s3');
    await client().send(new DeleteObjectCommand({ Bucket: bucket(), Key: keyFor(fileName) }));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err.message || err).slice(0, 500) };
  }
}

module.exports = { isConfigured, describe, upload, verify, remove, keyFor };
