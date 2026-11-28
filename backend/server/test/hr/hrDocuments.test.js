const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');
const mongoose = require('mongoose');
const JSZip = require('jszip');

// HR document management (29 Nov 2026) - real files wherever the HR dashboard asks for a document.
// Over the REAL HTTP routes on a REAL MongoDB (private GridFS storage):
//   - staged (chunked) uploads up to the 10 MB limit, byte-for-byte downloads, Arabic file names;
//   - employee documents (checklist, personnel file, exit) are CONFIDENTIAL: the employee and MD/HR
//     only - not their line manager, not Finance, not another employee; uploading one marks the
//     checklist entry received;
//   - replace and remove: MD/HR, or the person who uploaded the file; storage is cleaned up;
//   - visits (report/photo categories), request forms, training certificates, candidates;
//   - content validation (executables, mismatched types, macros), size limit, unknown categories;
//   - existing records without files keep working; their legacy "where it is kept" text is kept.
// Self-skips without TEST_DB_URI (a LOCAL replica set - never the cluster in backend/.env).

const DB_URI = process.env.TEST_DB_URI;
const RUN = !!DB_URI;
const maybeTest = RUN ? test : test.skip;
process.env.HR_PAY_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');

const ApiError = require('../../utils/apiError');
const authPath = require.resolve('../../controller/user/authController');
require.cache[authPath] = {
  id: authPath, filename: authPath, loaded: true,
  exports: {
    protect: async (req, res, next) => {
      const id = req.header('x-test-user');
      if (!id) return next(new ApiError('You are not logged in.', 401));
      req.user = await mongoose.model('User').findById(id);
      return req.user ? next() : next(new ApiError('Unknown user.', 401));
    },
  },
};

let User, M, C, Attachment;
let server, baseUrl;
let seq = 0;

before(async () => {
  if (!RUN) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  M = require('../../models/hr/hrModels');
  C = require('../../services/hr/hrCore');
  Attachment = require('../../models/system/attachmentModel');
  await Promise.all([User.init(), Attachment.init(), ...Object.values(M).map(m => m.init())]);
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/v1/hr', require('../../routes/hr/hrRoute'));
  app.use(require('../../middleware/errorMiddleware'));
  server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (!RUN) return;
  await new Promise(r => server.close(r));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  if (!RUN) return;
  const names = (await mongoose.connection.db.listCollections().toArray()).map(c => c.name);
  await Promise.all(names.map(n => mongoose.connection.collection(n).deleteMany({})));
});

function mkUser(name, role) {
  seq++;
  return User.create({ name, email: `${name.toLowerCase().replace(/\s+/g, '.')}.${seq}@reservia.test`, password: 'x', role: 'operator', type: 'online', systemMemberships: role ? [{ system: 'HR', role, isActive: true }] : [] });
}
async function mkStaffer(name, role, extra = {}) {
  const user = await mkUser(name, role);
  seq++;
  const emp = await M.HrEmployee.create({ code: `EMP-D-${seq}`, name, hire: '2026-01-01', status: 'Active', dept: 'Admin', user: user._id, ...extra });
  return { user, emp };
}
async function api(method, url, { user, body, raw } = {}) {
  const headers = { ...(user ? { 'x-test-user': String(user._id) } : {}) };
  let payload;
  if (raw) {
    headers['Content-Type'] = 'application/octet-stream';
    payload = raw;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${baseUrl}/api/v1/hr${url}`, { method, headers, body: payload });
  const buf = Buffer.from(await res.arrayBuffer());
  let json = null;
  try {
    json = JSON.parse(buf.toString('utf8'));
  } catch {
    /* binary */
  }
  return { status: res.status, body: json, buf, headers: res.headers };
}
async function multipart(url, user, files, fields = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  for (const f of files) form.append('files', new Blob([f.buffer], { type: f.type }), f.name);
  const res = await fetch(`${baseUrl}/api/v1/hr${url}`, { method: 'POST', headers: { 'x-test-user': String(user._id) }, body: form });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const pdf = (n = 200, tag = 'x') => Buffer.concat([Buffer.from(`%PDF-1.4\n% ${tag}\n`), crypto.randomBytes(n)]);
const png = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(300)]);
async function docx({ macro = false } = {}) {
  const z = new JSZip();
  z.file('[Content_Types].xml', '<?xml version="1.0"?><Types/>');
  z.file('word/document.xml', '<w:document/>');
  if (macro) z.file('word/vbaProject.bin', 'macro');
  return z.generateAsync({ type: 'nodebuffer' });
}
/** The browser's path: start -> chunks (raw bytes, each under the hosting limit) -> upload id. */
async function stage(user, name, buffer, type = 'application/pdf') {
  const s = await api('POST', '/uploads', { user, body: { name, size: buffer.length, type } });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  const { uploadId, chunkBytes, chunks } = s.body.data;
  for (let i = 0; i < chunks; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const c = await api('PUT', `/uploads/${uploadId}/chunks/${i}`, { user, raw: buffer.subarray(i * chunkBytes, (i + 1) * chunkBytes) });
    assert.equal(c.status, 200, JSON.stringify(c.body));
  }
  return { uploadId, chunks };
}
const attach = (url, user, uploadIds, category) => api('POST', url, { user, body: { uploadIds, ...(category !== undefined ? { category } : {}) } });
const stored = async () => mongoose.connection.db.collection('attachmentfiles.files').countDocuments();
const month = () => C.todayCairo().slice(0, 7);

async function team() {
  const hr = await mkUser('Hala HR', 'hr');
  const finance = await mkUser('Fady Finance', 'finance');
  const mgr = await mkStaffer('Karim Manager', 'line_manager');
  const a = await mkStaffer('Alice Employee', 'employee', { mgrId: mgr.emp._id, file: 'HR cabinet 1, folder EMP-01', docs: { idc: { st: 'ok', date: '2026-01-02', loc: 'Cabinet 2 / ID folder' } } });
  const b = await mkStaffer('Bob Employee', 'employee');
  return { hr, finance, mgr, a, b };
}

maybeTest('staged upload: an 8 MB scan in 3 chunks (under the hosting request limit), stored privately, downloaded byte-for-byte; Arabic file name kept', async () => {
  const t = await team();
  const visit = (await api('POST', '/visits', { user: t.hr, body: { empId: String(t.a.emp._id), date: `${month()}-01`, city: 'Cairo', site: 'Site A', status: 'Planned' } })).body.data.visit;
  const big = pdf(8 * 1024 * 1024);
  const name = 'تقرير زيارة الموقع.pdf';
  const s = await stage(t.a.user, name, big);
  assert.equal(s.chunks, 3);
  // Another user cannot use, or add chunks to, Alice's staged upload.
  assert.equal((await attach(`/files/visit/${visit._id}`, t.hr, [s.uploadId], 'report')).status, 404);
  assert.equal((await api('PUT', `/uploads/${s.uploadId}/chunks/0`, { user: t.b.user, raw: big.subarray(0, 10) })).status, 404);
  const res = await attach(`/files/visit/${visit._id}`, t.a.user, [s.uploadId], 'report');
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const row = res.body.data.attachments[0];
  assert.equal(row.originalName, name);
  assert.equal(row.category, 'report');
  assert.equal(row.size, big.length);
  assert.equal(row.canManage, true, 'the uploader may manage their own file');
  const dl = await api('GET', `/files/download/${row._id}`, { user: t.mgr.user });
  assert.equal(dl.status, 200);
  assert.equal(crypto.createHash('sha256').update(dl.buf).digest('hex'), crypto.createHash('sha256').update(big).digest('hex'));
  assert.match(dl.headers.get('content-disposition'), new RegExp(encodeURIComponent('تقرير')));
  assert.equal(dl.headers.get('cache-control'), 'private, no-store');
  // The staged data is gone once attached; no Base64 anywhere - files live in GridFS chunks.
  assert.equal(await mongoose.connection.db.collection('attachmentuploadchunks').countDocuments(), 0);
  const meta = await Attachment.findById(row._id).lean();
  assert.ok(meta.file && !('data' in meta) && meta.sha256);
  // Reusing the same staged upload id fails (it no longer exists).
  assert.equal((await attach(`/files/visit/${visit._id}`, t.a.user, [s.uploadId], 'report')).status, 404);
  // Photos in another category; the list filters by category.
  const p = await stage(t.a.user, 'site.png', png(), 'image/png');
  assert.equal((await attach(`/files/visit/${visit._id}`, t.a.user, [p.uploadId], 'photo')).status, 201);
  assert.equal((await api('GET', `/files/visit/${visit._id}?category=photo`, { user: t.a.user })).body.data.length, 1);
  // The same content again (another name): not stored twice, and reported as such - never "uploaded".
  const again = await stage(t.a.user, 'copy-of-site.png', (await api('GET', `/files/download/${(await api('GET', `/files/visit/${visit._id}?category=photo`, { user: t.a.user })).body.data[0]._id}`, { user: t.a.user })).buf, 'image/png');
  const dup = await attach(`/files/visit/${visit._id}`, t.a.user, [again.uploadId], 'photo');
  assert.equal(dup.status, 201);
  assert.deepEqual(dup.body.data.duplicates, [{ name: 'copy-of-site.png', existingName: 'site.png' }]);
  assert.equal(dup.body.data.added, 0);
  assert.equal((await api('GET', `/files/visit/${visit._id}`, { user: t.a.user })).body.data.length, 2);
  // Deleting the visit removes its files from storage.
  const before = await stored();
  assert.equal((await api('DELETE', `/visits/${visit._id}`, { user: t.hr })).status, 200);
  assert.equal(await stored(), before - 2);
  assert.equal(await Attachment.countDocuments({ owner: visit._id }), 0);
});

maybeTest('validation: size limit, chunk limit, incomplete upload, executables, mismatched types, macros, unknown categories; Word/Excel accepted', async () => {
  const t = await team();
  const url = `/files/employee/${t.a.emp._id}`;
  assert.equal((await api('POST', '/uploads', { user: t.hr, body: { name: 'big.pdf', size: 11 * 1024 * 1024, type: 'application/pdf' } })).status, 413);
  const s = await api('POST', '/uploads', { user: t.hr, body: { name: 'x.pdf', size: 5 * 1024 * 1024, type: 'application/pdf' } });
  const big = Buffer.alloc(3.6 * 1024 * 1024, 1);
  assert.ok([400, 413].includes((await api('PUT', `/uploads/${s.body.data.uploadId}/chunks/0`, { user: t.hr, raw: big })).status), 'a chunk over the limit is refused');
  await api('PUT', `/uploads/${s.body.data.uploadId}/chunks/0`, { user: t.hr, raw: Buffer.alloc(1024, 1) });
  assert.equal((await attach(url, t.hr, [s.body.data.uploadId], 'doc:cv')).status, 400, 'an incomplete upload is refused');

  const cases = [
    ['setup.pdf', Buffer.concat([Buffer.from('MZ'), Buffer.from('%PDF-1.4'), crypto.randomBytes(100)]), 'application/pdf', /different format|not a valid PDF/],
    ['photo.pdf', png(), 'application/pdf', /not a valid PDF/],
    ['run.exe', crypto.randomBytes(100), 'application/octet-stream', /not a supported file type/],
    ['page.html', Buffer.from('<html></html>'), 'text/html', /not a supported file type/],
    ['macro.docx', await docx({ macro: true }), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', /contains macros/],
    ['fake.docx', pdf(), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', /not a valid Word file/],
  ];
  for (const [name, buffer, type, re] of cases) {
    // eslint-disable-next-line no-await-in-loop
    const r = await multipart(url, t.hr, [{ name, buffer, type }], { category: 'doc:cv' });
    assert.equal(r.status, 400, `${name}: ${JSON.stringify(r.body)}`);
    assert.match(r.body.message, re, name);
  }
  const word = await multipart(url, t.hr, [{ name: 'cv.docx', buffer: await docx(), type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }], { category: 'doc:cv' });
  assert.equal(word.status, 201, JSON.stringify(word.body));
  assert.equal((await multipart(url, t.hr, [{ name: 'a.pdf', buffer: pdf(), type: 'application/pdf' }], { category: 'doc:unknown' })).status, 400);
  // Word/Excel stay HR-only: other modules keep their earlier types (no change for POs/leads).
  assert.equal(require('../../services/files/attachmentService').OWNERS['purchase-orders'].allowOffice, undefined);
  // The same file filed as two different documents of the same employee is refused, with the reason.
  const same = pdf(300, 'same');
  assert.equal((await multipart(url, t.hr, [{ name: 'id.pdf', buffer: same, type: 'application/pdf' }], { category: 'doc:idc' })).status, 201);
  const twice = await multipart(url, t.hr, [{ name: 'id-again.pdf', buffer: same, type: 'application/pdf' }], { category: 'doc:edu' });
  assert.equal(twice.status, 409);
  assert.match(twice.body.message, /already attached to this record as another document \(National ID copy\)/);
});

maybeTest('employee documents are confidential: the employee and MD/HR only (not the line manager, Finance or another employee); upload marks the checklist entry received; legacy location kept', async () => {
  const t = await team();
  const url = `/files/employee/${t.a.emp._id}`;
  const up = await multipart(url, t.hr, [{ name: 'شهادة طبية.pdf', buffer: pdf(), type: 'application/pdf' }], { category: 'doc:med' });
  assert.equal(up.status, 201, JSON.stringify(up.body));
  const fileId = up.body.data.attachments[0]._id;
  const emp = await M.HrEmployee.findById(t.a.emp._id).lean();
  assert.equal(emp.docs.med.st, 'ok', 'uploading the document marks it received');
  assert.equal(emp.docs.idc.loc, 'Cabinet 2 / ID folder', 'the legacy location text is preserved');
  assert.equal(emp.file, 'HR cabinet 1, folder EMP-01');

  // Alice: sees and downloads her own documents, and may submit one herself.
  assert.equal((await api('GET', url, { user: t.a.user })).body.data.length, 1);
  assert.equal((await api('GET', `/files/download/${fileId}`, { user: t.a.user })).status, 200);
  const own = await multipart(url, t.a.user, [{ name: 'my-cv.pdf', buffer: pdf(), type: 'application/pdf' }], { category: 'doc:cv' });
  assert.equal(own.status, 201);
  // ...but cannot remove the one HR uploaded; she can remove her own.
  assert.equal(up.body.data.attachments[0].canManage, true, 'HR manages');
  const listA = (await api('GET', url, { user: t.a.user })).body.data;
  assert.equal(listA.find(f => f._id === fileId).canManage, false);
  assert.equal((await api('DELETE', `/files/${fileId}`, { user: t.a.user })).status, 403);

  // Line manager, Finance and another employee: the documents do not exist for them.
  for (const who of [t.mgr.user, t.finance, t.b.user]) {
    assert.equal((await api('GET', url, { user: who })).status, 404);
    assert.equal((await api('GET', `/files/download/${fileId}`, { user: who })).status, 404);
    assert.equal((await multipart(url, who, [{ name: 'x.pdf', buffer: pdf(), type: 'application/pdf' }], { category: 'doc:cv' })).status, 404);
    assert.equal((await api('DELETE', `/files/${fileId}`, { user: who })).status, 404);
  }
  // The state's file summary follows the same scope.
  const sHr = (await api('GET', `/state?month=${month()}`, { user: t.hr })).body.data;
  assert.equal(sHr.docFiles[String(t.a.emp._id)]['doc:med'], 1);
  const sMgr = (await api('GET', `/state?month=${month()}`, { user: t.mgr.user })).body.data;
  assert.equal(sMgr.docFiles[String(t.a.emp._id)], undefined, 'the line manager gets no file summary of a report');
  const sB = (await api('GET', `/state?month=${month()}`, { user: t.b.user })).body.data;
  assert.deepEqual(Object.keys(sB.docFiles), []);
  // An employee with no files at all still loads (legacy record, no attachments).
  assert.deepEqual((await api('GET', `/files/employee/${t.b.emp._id}`, { user: t.b.user })).body.data, []);
});

maybeTest('replace and remove: new file stored before the old one is removed; uploader or MD/HR only; a decided claim is fixed; storage cleaned up', async () => {
  const t = await team();
  const url = `/files/employee/${t.a.emp._id}`;
  const first = (await multipart(url, t.a.user, [{ name: 'contract-v1.pdf', buffer: pdf(), type: 'application/pdf' }], { category: 'doc:contract' })).body.data.attachments[0];
  const nStored = await stored();
  const s = await stage(t.a.user, 'contract-v2.pdf', pdf());
  const rep = await api('POST', `/files/${first._id}/replace`, { user: t.a.user, body: { uploadIds: [s.uploadId] } });
  assert.equal(rep.status, 200, JSON.stringify(rep.body));
  assert.equal(rep.body.data.attachment.originalName, 'contract-v2.pdf');
  assert.equal(rep.body.data.attachment.category, 'doc:contract');
  assert.equal(await stored(), nStored, 'old file removed, new one stored');
  assert.equal((await api('GET', `/files/download/${first._id}`, { user: t.a.user })).status, 404);
  // Bob cannot replace or remove Alice's file; HR can.
  const s2 = await stage(t.b.user, 'evil.pdf', pdf());
  assert.equal((await api('POST', `/files/${rep.body.data.attachment._id}/replace`, { user: t.b.user, body: { uploadIds: [s2.uploadId] } })).status, 404);
  assert.equal((await api('DELETE', `/files/${rep.body.data.attachment._id}`, { user: t.hr })).status, 200);
  assert.equal(await stored(), nStored - 1);

  // Expense receipts: removable while Pending; fixed once decided.
  const claim = (await api('POST', '/expenses', { user: t.a.user, body: { empId: String(t.a.emp._id), date: `${month()}-01`, type: 'Meals', amount: 80 } })).body.data;
  const r = (await multipart(`/files/expense/${claim._id}`, t.a.user, [{ name: 'receipt.jpg', buffer: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), crypto.randomBytes(200)]), type: 'image/jpeg' }])).body.data.attachments[0];
  assert.equal((await M.HrExpense.findById(claim._id).lean()).receipt, true);
  assert.equal((await api('DELETE', `/files/${r._id}`, { user: t.a.user })).status, 200);
  assert.equal((await M.HrExpense.findById(claim._id).lean()).receipt, false, 'no receipt left');
  const r2 = (await multipart(`/files/expense/${claim._id}`, t.a.user, [{ name: 'receipt2.pdf', buffer: pdf(), type: 'application/pdf' }])).body.data.attachments[0];
  assert.equal((await api('POST', `/expenses/${claim._id}/decide`, { user: t.hr, body: { status: 'Approved' } })).status, 200);
  assert.equal((await api('DELETE', `/files/${r2._id}`, { user: t.hr })).status, 403, 'a decided claim\'s receipts are fixed');
});

maybeTest('request forms, training certificates, exit documents and candidates', async () => {
  const t = await team();
  // A leave request: Alice attaches the medical certificate; her line manager sees it; Bob does not.
  const form = await api('POST', '/forms', { user: t.a.user, body: { ft: 'ot', empId: String(t.a.emp._id), odate: C.todayCairo(), kind: 'Weekday overtime', from: '18:00', to: '20:00', hours: 2, site: 'HQ' } });
  assert.equal(form.status, 200, JSON.stringify(form.body));
  const fid = form.body.data._id || form.body.data.form?._id;
  assert.equal((await multipart(`/files/form/${fid}`, t.a.user, [{ name: 'support.pdf', buffer: pdf(), type: 'application/pdf' }])).status, 201);
  assert.equal((await api('GET', `/files/form/${fid}`, { user: t.mgr.user })).body.data.length, 1);
  assert.equal((await api('GET', `/files/form/${fid}`, { user: t.b.user })).status, 404);
  // Training: uploading the certificate marks it on file.
  const trn = (await api('POST', '/records/training', { user: t.hr, body: { empId: String(t.a.emp._id), course: 'HSE induction', date: '2026-02-01', cert: false } })).body.data;
  assert.equal((await multipart(`/files/training/${trn._id}`, t.hr, [{ name: 'hse.pdf', buffer: pdf(), type: 'application/pdf' }], { category: 'certificate' })).status, 201);
  assert.equal((await M.HrTraining.findById(trn._id).lean()).cert, true);
  // Exit documents live with the employee's confidential documents.
  assert.equal((await multipart(`/files/employee/${t.a.emp._id}`, t.hr, [{ name: 'resignation.pdf', buffer: pdf(), type: 'application/pdf' }], { category: 'exit' })).status, 201);
  assert.equal((await api('GET', `/files/employee/${t.a.emp._id}?category=exit`, { user: t.mgr.user })).status, 404);
  // Candidates: MD/HR only.
  const cand = (await api('POST', '/records/candidates', { user: t.hr, body: { name: 'Nour Candidate', role: 'Engineer' } })).body.data;
  assert.equal((await multipart(`/files/candidate/${cand._id}`, t.hr, [{ name: 'cv.pdf', buffer: pdf(), type: 'application/pdf' }], { category: 'cv' })).status, 201);
  assert.equal((await api('GET', `/files/candidate/${cand._id}`, { user: t.a.user })).status, 404);
  assert.equal((await api('GET', `/files/candidate/${cand._id}`, { user: t.finance })).status, 404);
  // Deleting the candidate removes the CV from storage.
  const n = await stored();
  assert.equal((await api('DELETE', `/records/candidates/${cand._id}`, { user: t.hr })).status, 200);
  assert.equal(await stored(), n - 1);
});
