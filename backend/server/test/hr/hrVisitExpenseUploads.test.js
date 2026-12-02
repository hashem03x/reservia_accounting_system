const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');
const mongoose = require('mongoose');

// Site visit and expense claim documents (2 Dec 2026): PDF, JPG/JPEG, PNG, WEBP and CSV, up to 10 MB
// each, over the REAL HTTP routes on a REAL MongoDB (private GridFS storage): upload (staged chunks,
// as the browser does, and multipart), list, download byte-for-byte, remove, persistence, the
// per-record HR permissions, and the type/size validation. CSV is accepted for these two record
// types only. Local database only (backend/.env points at production).

const DB_URI = process.env.TEST_DB_URI || 'mongodb://127.0.0.1:27017/reversia_test_hr_visit_expense_uploads?replicaSet=testset';
if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(DB_URI)) throw new Error(`Refusing to run against a non-local database: ${DB_URI}`);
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

let User, M, C, Attachment, attachmentService;
let server, baseUrl;
let seq = 0;

before(async () => {
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  M = require('../../models/hr/hrModels');
  C = require('../../services/hr/hrCore');
  Attachment = require('../../models/system/attachmentModel');
  attachmentService = require('../../services/files/attachmentService');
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
  await new Promise(r => server.close(r));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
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
  const emp = await M.HrEmployee.create({ code: `EMP-U-${seq}`, name, hire: '2026-01-01', status: 'Active', dept: 'Admin', user: user._id, ...extra });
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
async function stage(user, name, buffer, type) {
  const s = await api('POST', '/uploads', { user, body: { name, size: buffer.length, type } });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  const { uploadId, chunkBytes, chunks } = s.body.data;
  for (let i = 0; i < chunks; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const c = await api('PUT', `/uploads/${uploadId}/chunks/${i}`, { user, raw: buffer.subarray(i * chunkBytes, (i + 1) * chunkBytes) });
    assert.equal(c.status, 200, JSON.stringify(c.body));
  }
  return uploadId;
}
const attach = (url, user, uploadIds, category) => api('POST', url, { user, body: { uploadIds, ...(category !== undefined ? { category } : {}) } });
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const month = () => C.todayCairo().slice(0, 7);

const FILES = {
  pdf: () => ({ name: 'report.pdf', type: 'application/pdf', buffer: Buffer.concat([Buffer.from('%PDF-1.4\n'), crypto.randomBytes(400)]) }),
  jpg: () => ({ name: 'site.jpg', type: 'image/jpeg', buffer: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(400)]) }),
  jpeg: () => ({ name: 'receipt.JPEG', type: 'image/jpeg', buffer: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1]), crypto.randomBytes(400)]) }),
  png: () => ({ name: 'panel.png', type: 'image/png', buffer: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(400)]) }),
  webp: () => ({ name: 'roof.webp', type: 'image/webp', buffer: Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBP'), crypto.randomBytes(400)]) }),
  csv: () => ({ name: 'mileage.csv', type: 'text/csv', buffer: Buffer.from(`date,km,amount\n${month()}-01,120,240\n${month()}-02,80,160 "Alexandria, العين السخنة"\n`) }),
};

async function team() {
  const hr = await mkUser('Hala HR', 'hr');
  const finance = await mkUser('Fady Finance', 'finance');
  const mgr = await mkStaffer('Karim Manager', 'line_manager');
  const a = await mkStaffer('Alice Employee', 'employee', { mgrId: mgr.emp._id });
  const b = await mkStaffer('Bob Employee', 'employee');
  return { hr, finance, mgr, a, b };
}
const newVisit = async (t, user = t.a.user) => (await api('POST', '/visits', { user, body: { empId: String(t.a.emp._id), date: `${month()}-01`, city: 'Cairo', site: 'Site A', status: 'Planned' } })).body.data.visit;
const newClaim = async (t, user = t.a.user) => (await api('POST', '/expenses', { user, body: { empId: String(t.a.emp._id), date: `${month()}-01`, type: 'Meals', amount: 80 } })).body.data;

test('site visit: PDF, JPG, JPEG, PNG, WEBP and CSV upload (staged, as the browser does), list with name and type, download byte-for-byte, persist', async () => {
  const t = await team();
  const visit = await newVisit(t);
  const url = `/files/visit/${visit._id}`;
  const sent = {};
  for (const [kind, cat] of [['pdf', 'report'], ['jpg', 'photo'], ['jpeg', 'photo'], ['png', 'photo'], ['webp', 'photo'], ['csv', 'other']]) {
    const f = FILES[kind]();
    sent[f.name] = f;
    // eslint-disable-next-line no-await-in-loop
    const id = await stage(t.a.user, f.name, f.buffer, f.type);
    // eslint-disable-next-line no-await-in-loop
    const r = await attach(url, t.a.user, [id], cat);
    assert.equal(r.status, 201, `${kind}: ${JSON.stringify(r.body)}`);
  }
  // A fresh request (as after a page refresh / reopening the visit) returns every file with its metadata.
  const list = await api('GET', url, { user: t.a.user });
  assert.equal(list.status, 200);
  assert.equal(list.body.data.length, 6);
  const byName = Object.fromEntries(list.body.data.map(r => [r.originalName, r]));
  assert.deepEqual(Object.keys(byName).sort(), Object.keys(sent).sort());
  assert.equal(byName['mileage.csv'].contentType, 'text/csv');
  assert.equal(byName['roof.webp'].contentType, 'image/webp');
  assert.equal(byName['receipt.JPEG'].contentType, 'image/jpeg');
  assert.equal(byName['report.pdf'].category, 'report');
  for (const r of list.body.data) {
    // eslint-disable-next-line no-await-in-loop
    const dl = await api('GET', `/files/download/${r._id}`, { user: t.hr });
    assert.equal(dl.status, 200);
    assert.equal(sha(dl.buf), sha(sent[r.originalName].buffer), `${r.originalName} byte-for-byte`);
    assert.match(dl.headers.get('content-disposition'), /^attachment/);
  }
  // Files are references on the record (attachment metadata + private GridFS), not text on the visit.
  const meta = await Attachment.find({ owner: visit._id }).lean();
  assert.equal(meta.length, 6);
  assert.ok(meta.every(m => m.file && m.sha256 && m.ownerType === 'HrVisit'));
  const visitDoc = await M.HrVisit.findById(visit._id).lean();
  assert.ok(!JSON.stringify(visitDoc).includes('mileage.csv'), 'no file content or names stored in the visit text fields');
  // Editing the visit keeps its attachments.
  assert.equal((await api('PATCH', `/visits/${visit._id}`, { user: t.a.user, body: { empId: String(t.a.emp._id), date: `${month()}-01`, city: 'Cairo', site: 'Site A (edited)', status: 'Planned' } })).status, 200);
  assert.equal((await api('GET', url, { user: t.a.user })).body.data.length, 6, 'attachments preserved after an edit');
});

test('expense claim: receipts as PDF, image or CSV (multipart and staged); the claim is marked as having a receipt; remove while pending', async () => {
  const t = await team();
  const claim = await newClaim(t);
  const url = `/files/expense/${claim._id}`;
  const csv = FILES.csv();
  const r1 = await multipart(url, t.a.user, [csv]);
  assert.equal(r1.status, 201, JSON.stringify(r1.body));
  assert.equal((await M.HrExpense.findById(claim._id).lean()).receipt, true, 'a CSV receipt counts as the receipt');
  const png = FILES.png();
  assert.equal((await attach(url, t.a.user, [await stage(t.a.user, png.name, png.buffer, png.type)])).status, 201);
  const list = (await api('GET', url, { user: t.a.user })).body.data;
  assert.deepEqual(list.map(r => r.contentType).sort(), ['image/png', 'text/csv']);
  const dl = await api('GET', `/files/download/${list.find(r => r.contentType === 'text/csv')._id}`, { user: t.finance });
  assert.equal(dl.status, 200, 'Finance can see claim receipts');
  assert.equal(sha(dl.buf), sha(csv.buffer));
  for (const r of list) {
    // eslint-disable-next-line no-await-in-loop
    assert.equal((await api('DELETE', `/files/${r._id}`, { user: t.a.user })).status, 200, 'the uploader may remove while the claim is pending');
  }
  assert.equal((await api('GET', url, { user: t.a.user })).body.data.length, 0);
  assert.equal((await M.HrExpense.findById(claim._id).lean()).receipt, false);
  assert.equal(await mongoose.connection.db.collection('attachmentfiles.files').countDocuments(), 0, 'storage cleaned up');
});

test('validation: over 10 MB, unsupported types, a binary renamed .csv and mismatched types are refused with the reason', async () => {
  const t = await team();
  const visit = await newVisit(t);
  const claim = await newClaim(t);
  // The size limit, before any byte is sent (staged start) and on the content itself.
  const start = await api('POST', '/uploads', { user: t.a.user, body: { name: 'huge.pdf', size: 10 * 1024 * 1024 + 1, type: 'application/pdf' } });
  assert.equal(start.status, 413, JSON.stringify(start.body));
  assert.throws(
    () => attachmentService.validateFile({ originalname: 'huge.csv', mimetype: 'text/csv', buffer: Buffer.alloc(10 * 1024 * 1024 + 1, 0x61) }, { allowImages: true, allowOffice: true, allowCsv: true }),
    e => e.statusCode === 413 && /larger than the 10 MB limit/.test(e.message)
  );
  // Exactly 10 MB is accepted.
  assert.doesNotThrow(() => attachmentService.validateFile({ originalname: 'max.csv', mimetype: 'text/csv', buffer: Buffer.alloc(10 * 1024 * 1024, 0x61) }, { allowCsv: true }));

  const cases = [
    ['notes.txt', Buffer.from('hello'), 'text/plain', /not a supported file/],
    ['anim.gif', Buffer.from('GIF89a........'), 'image/gif', /not a supported file/],
    ['run.exe', crypto.randomBytes(64), 'application/octet-stream', /not a supported file type/],
    ['page.html', Buffer.from('<html></html>'), 'text/html', /not a supported file type/],
    ['data.csv', Buffer.concat([Buffer.from('a,b\n1,'), Buffer.from([0x00, 0x01, 0x02]), Buffer.from('2\n')]), 'text/csv', /not a valid CSV file/],
    ['payload.csv', Buffer.concat([Buffer.from('MZ'), crypto.randomBytes(64)]), 'text/csv', /different format/],
    ['photo.csv', Buffer.from('a,b\n1,2\n'), 'image/png', /extension does not match its type/],
    ['fake.png', Buffer.from('a,b\n1,2\n'), 'image/png', /not a valid png image/],
  ];
  for (const url of [`/files/visit/${visit._id}`, `/files/expense/${claim._id}`]) {
    for (const [name, buffer, type, re] of cases) {
      // eslint-disable-next-line no-await-in-loop
      const r = await multipart(url, t.a.user, [{ name, buffer, type }], url.includes('visit') ? { category: 'other' } : {});
      assert.equal(r.status, 400, `${url} ${name}: ${JSON.stringify(r.body)}`);
      assert.match(r.body.message, re, `${url} ${name}`);
    }
  }
  assert.equal(await Attachment.countDocuments(), 0, 'nothing stored from a refused upload');
});

test('CSV is accepted for site visits and expense claims only - every other record keeps its earlier types', () => {
  const { OWNERS, validateFile } = attachmentService;
  const csv = { originalname: 'list.csv', mimetype: 'text/csv', buffer: Buffer.from('a,b\n1,2\n') };
  for (const key of ['hr-visits', 'hr-expenses']) assert.equal(OWNERS[key].allowCsv, true, key);
  for (const key of Object.keys(OWNERS).filter(k => !['hr-visits', 'hr-expenses'].includes(k))) {
    assert.equal(OWNERS[key].allowCsv, undefined, key);
    const o = OWNERS[key];
    assert.throws(() => validateFile(csv, { allowImages: o.allowImages, allowOffice: o.allowOffice, allowCsv: o.allowCsv }), /not a supported file|not a PDF file/, key);
  }
});

test('permissions: the employee, their line manager, HR and Finance see the files; another employee does not; only the uploader or MD/HR remove; decided claims are fixed', async () => {
  const t = await team();
  const visit = await newVisit(t);
  const url = `/files/visit/${visit._id}`;
  const csv = FILES.csv();
  const row = (await multipart(url, t.a.user, [csv], { category: 'other' })).body.data.attachments[0];
  for (const who of [t.a.user, t.mgr.user, t.hr, t.finance]) {
    // eslint-disable-next-line no-await-in-loop
    assert.equal((await api('GET', url, { user: who })).status, 200, who.name);
    // eslint-disable-next-line no-await-in-loop
    assert.equal((await api('GET', `/files/download/${row._id}`, { user: who })).status, 200, who.name);
  }
  assert.equal((await api('GET', url, { user: t.b.user })).status, 404, "another employee cannot see Alice's visit files");
  assert.equal((await api('GET', `/files/download/${row._id}`, { user: t.b.user })).status, 404);
  assert.equal((await multipart(url, t.b.user, [FILES.pdf()], { category: 'report' })).status, 404, 'nor add to it');
  assert.ok([403, 404].includes((await api('DELETE', `/files/${row._id}`, { user: t.b.user })).status), 'nor remove');
  assert.ok([403, 404].includes((await api('DELETE', `/files/${row._id}`, { user: t.mgr.user })).status), 'the line manager views but does not remove');
  assert.equal((await api('DELETE', `/files/${row._id}`, { user: t.hr })).status, 200, 'HR may remove');

  const claim = await newClaim(t);
  const r = (await multipart(`/files/expense/${claim._id}`, t.a.user, [csv])).body.data.attachments[0];
  assert.equal((await api('POST', `/expenses/${claim._id}/decide`, { user: t.hr, body: { status: 'Approved' } })).status, 200);
  assert.equal((await api('DELETE', `/files/${r._id}`, { user: t.hr })).status, 403, "a decided claim's receipts are fixed");
  assert.equal((await multipart(`/files/expense/${claim._id}`, t.a.user, [FILES.pdf()])).status, 409, 'and no more can be added');
});
