'use strict';

// Reservia HR Portal - records and workflows (HR Portal Developer Spec sections 4 and 7). Every
// rule below is the reference prototype's or the spec's; where the two differ the spec wins (it
// says so itself): e.g. inputs of a month under review are read-only, and a month closes only from
// Approved. Every write is audited (hrCore.audit).

const mongoose = require('mongoose');
const ApiError = require('../../utils/apiError');
const M = require('../../models/hr/hrModels');
const P = require('./payrollEngine');
const C = require('./hrCore');
const crypto = require('./hrCrypto');
const { buildExampleTeam } = require('./exampleTeam');

const { assertRole, EDIT_ROLES, audit, str, num, assertDate, assertMonth, TIME_RE } = C;
const oid = id => {
  if (!mongoose.Types.ObjectId.isValid(String(id || ''))) throw new ApiError('Record not found.', 404);
  return new mongoose.Types.ObjectId(String(id));
};
async function found(Model, id, label) {
  const doc = await Model.findById(oid(id));
  if (!doc) throw new ApiError(`${label} not found.`, 404);
  return doc;
}
const plain = d => (d && d.toObject ? d.toObject() : d);

/* ===================== employees ===================== */
const EMP_FIELDS = ['code', 'name', 'role', 'dept', 'status', 'type', 'hire', 'end', 'city', 'mgr', 'phone', 'email', 'emg', 'emgp', 'file', 'nat', 'sin', 'sinRegDate', 'edu', 'cno', 'offerDate', 'cstart', 'cend', 'probEnd', 'paym', 'signedFile', 'insStart', 'insNote'];

async function nextCode() {
  const all = await M.HrEmployee.find({}, { code: 1 }).lean();
  let n = all.length + 1;
  const used = new Set(all.map(e => e.code));
  while (used.has(`EMP-${P.pad(n)}`)) n++;
  return `EMP-${P.pad(n)}`;
}

async function cleanEmployee(body, existing) {
  const o = {};
  EMP_FIELDS.forEach(k => {
    if (body[k] !== undefined) o[k] = str(body[k], 300) || '';
  });
  if (existing === null || o.name !== undefined) if (!(o.name ?? existing?.name)) throw new ApiError('Enter the employee name.', 400);
  if (existing === null || o.hire !== undefined) assertDate(o.hire ?? existing?.hire, 'Joining date');
  ['end', 'offerDate', 'cstart', 'cend', 'probEnd', 'sinRegDate', 'insStart'].forEach(k => {
    if (o[k]) assertDate(o[k], k);
  });
  if (o.end && (o.hire || existing?.hire) && o.end < (o.hire || existing.hire)) throw new ApiError('The leaving date is before the joining date.', 400);
  if (o.status && !P.EMP_STATUS.includes(o.status)) throw new ApiError('Status is Active, Probation or Left.', 400);
  if (o.dept && !P.DEPTS.includes(o.dept)) throw new ApiError('Unknown department.', 400);
  if (o.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(o.email)) throw new ApiError('The email address is not valid.', 400);
  // Insurance category (HR.pdf): Employee / Owner / None replaces the "Registered for social insurance"
  // tickbox; `insured` is kept in step for older readers. A legacy `insured` alone still works.
  if (body.insCategory !== undefined) {
    if (!P.INS_CATEGORIES.includes(body.insCategory)) throw new ApiError('Insurance category is Employee, Owner or None.', 400);
    o.insCategory = body.insCategory;
    o.insured = body.insCategory !== 'none';
  } else if (body.insured !== undefined) {
    o.insured = !!body.insured;
    o.insCategory = o.insured ? 'employee' : 'none';
  }
  // Per-employee owner-insurance rate override - a plain field (not inside payBox, not pay). Blank
  // clears it back to null ("use the global HrSettings.ownerInsRate"), same convention as insBase.
  if (body.ownerInsRateOverride !== undefined) {
    const n = num(body.ownerInsRateOverride, 'Owner insurance rate override', { min: 0, max: 100 });
    o.ownerInsRateOverride = n === undefined ? null : n;
  }
  if (body.taxExemption !== undefined) {
    const exemption = body.taxExemption || 'standard';
    if (!['standard', 'disability', 'none'].includes(exemption)) throw new ApiError('Tax exemption is Standard, Disability or None.', 400);
    o.taxExemption = exemption;
  }
  if (body.mgrId !== undefined) o.mgrId = body.mgrId ? oid(body.mgrId) : null;
  if (body.user !== undefined) o.user = body.user ? oid(body.user) : null;
  // "Reports to" by name (as in the prototype) links the manager record when the name matches one.
  if (o.mgr !== undefined && body.mgrId === undefined) {
    const m = o.mgr ? await M.HrEmployee.findOne({ name: new RegExp(`^${o.mgr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }, { _id: 1 }).lean() : null;
    o.mgrId = m && (!existing || String(m._id) !== String(existing._id)) ? m._id : null;
  }
  const pay = {};
  let payTouched = false;
  C.PAY_FIELDS.forEach(k => {
    if (body[k] !== undefined) {
      payTouched = true;
      // HR Portal D5: clearing insBase back to blank means "use the rule" (null), not 0 - same
      // fix as createEmployee's default above, applied when editing an existing override too.
      const n = num(body[k], k, { min: 0, max: 10000000 });
      pay[k] = n === undefined ? (k === 'insBase' ? null : 0) : n;
    }
  });
  // Dated insured wages are pay data: kept inside the encrypted pay box.
  if (body.insWages !== undefined) {
    payTouched = true;
    pay.insWages = cleanInsWages(body.insWages);
  }
  return { o, pay, payTouched };
}

/** [{ from: 'YYYY-MM', base }] - the insured wage from a payroll month on. One entry a month. */
function cleanInsWages(list) {
  if (!Array.isArray(list) || list.length > 100) throw new ApiError('Insured wages are a list of month and amount.', 400);
  const out = list.map(w => ({
    from: C.assertMonth(w?.from, 'Insured wage month'),
    base: num(w?.base, 'Insured wage', { min: 1, max: 10000000, optional: false }),
  }));
  if (new Set(out.map(w => w.from)).size !== out.length) throw new ApiError('Only one insured wage can start in the same month.', 400);
  return out.sort((a, b) => a.from.localeCompare(b.from));
}

async function createEmployee(body, ctx) {
  assertRole(ctx, EDIT_ROLES, 'add employees');
  const { o, pay } = await cleanEmployee(body, null);
  if (!o.code) o.code = await nextCode();
  if (await M.HrEmployee.exists({ code: o.code })) throw new ApiError(`Employee code ${o.code} is already used.`, 409);
  if (!o.cend && (o.cstart || o.hire)) o.cend = P.addMonthsTo(o.cstart || o.hire, 12);
  if (!o.probEnd && o.hire) o.probEnd = P.addMonthsTo(o.hire, 3);
  // HR Portal D5: insBase defaults to null ("use the rule" - payrollEngine.js#calcPay already
  // treats any non-positive value this way), not 0 - a stored 0 round-tripped through decryption
  // and displayed as the literal digit "0" in the override field, instead of the intended blank.
  const full = Object.assign({ basic: 0, transport: 0, incentive: 0, commission: 0, other: 0, insBase: null }, pay);
  let doc;
  try {
    doc = await M.HrEmployee.create(Object.assign(o, { payBox: crypto.seal(full), createdBy: ctx.user?._id, updatedBy: ctx.user?._id }));
  } catch (err) {
    // The exists() pre-check above has a race window between two concurrent creates with the same
    // code (both can pass it before either writes) - the unique index (hrModels.js) is the real
    // backstop, so a lost race surfaces the same friendly message instead of a raw E11000/500.
    if (err?.code === 11000) throw new ApiError(`Employee code ${o.code} is already used.`, 409);
    throw err;
  }
  await audit(ctx, 'employees', doc._id, 'create', null, { ...o, pay: full });
  return C.shapeEmployee(doc.toObject(), ctx.role);
}

async function updateEmployee(id, body, ctx) {
  assertRole(ctx, EDIT_ROLES, 'edit employees');
  const doc = await found(M.HrEmployee, id, 'Employee');
  const before = plain(doc);
  const { o, pay, payTouched } = await cleanEmployee(body, before);
  if (o.code && o.code !== doc.code && (await M.HrEmployee.exists({ code: o.code }))) throw new ApiError(`Employee code ${o.code} is already used.`, 409);
  const oldPay = C.payOf(before);
  const newPay = payTouched ? Object.assign({}, oldPay, pay) : oldPay;
  const contractChanged = payTouched && (C.PAY_FIELDS.some(k => (+oldPay[k] || 0) !== (+newPay[k] || 0)) || JSON.stringify(oldPay.insWages || []) !== JSON.stringify(newPay.insWages || []));
  if (contractChanged || (o.cno && o.cno !== doc.cno)) {
    // One current contract; the previous terms are kept (spec section 4: "history kept").
    doc.contractHistory.push({ at: new Date(), by: ctx.user?._id, cno: doc.cno, cstart: doc.cstart, cend: doc.cend, payBox: doc.payBox });
  }
  Object.assign(doc, o);
  if (payTouched || !crypto.isEncrypted(doc.payBox)) doc.payBox = crypto.seal(newPay);
  doc.updatedBy = ctx.user?._id;
  try {
    await doc.save();
  } catch (err) {
    if (err?.code === 11000) throw new ApiError(`Employee code ${o.code} is already used.`, 409);
    throw err;
  }
  await audit(ctx, 'employees', doc._id, 'update', { ...pick(before, Object.keys(o)), pay: payTouched ? oldPay : undefined }, { ...o, pay: payTouched ? newPay : undefined });
  return C.shapeEmployee(doc.toObject(), ctx.role);
}
const pick = (obj, keys) => Object.fromEntries(keys.map(k => [k, obj?.[k]]));

async function deleteEmployee(id, ctx) {
  assertRole(ctx, EDIT_ROLES, 'delete employees');
  const doc = await found(M.HrEmployee, id, 'Employee');
  if (!doc.example) {
    // Personnel and payroll records are kept 5 years after exit (spec section 10): a person with any
    // time or pay history is marked Left, never deleted.
    const used = await Promise.all([M.HrAttendance.exists({ employee: doc._id }), M.HrVisit.exists({ employee: doc._id }), M.HrExpense.exists({ employee: doc._id }), M.HrPayslipFile.exists({ employee: doc._id })]);
    if (used.some(Boolean)) throw new ApiError('This employee has attendance, visit, claim or payroll records, which are kept 5 years. Set the status to Left instead.', 409);
  }
  await doc.deleteOne();
  await removeRecordFiles('employee', doc._id);
  await audit(ctx, 'employees', doc._id, 'delete', { code: doc.code, name: doc.name }, null);
}

async function saveDocument(id, k, body, ctx) {
  assertRole(ctx, EDIT_ROLES, 'record documents');
  const def = P.DOCS.find(d => d.k === k);
  if (!def) throw new ApiError('Unknown document.', 400);
  const doc = await found(M.HrEmployee, id, 'Employee');
  const st = body.st;
  if (!['pending', 'ok', 'na'].includes(st)) throw new ApiError('Status is pending, ok or na.', 400);
  const rec = { st, date: assertDate(body.date, 'Date received', true), loc: str(body.loc, 300) || '' };
  if (def.exp) rec.exp = assertDate(body.exp, 'Expiry date', true);
  const before = doc.docs.get(k);
  doc.docs.set(k, rec);
  doc.updatedBy = ctx.user?._id;
  await doc.save();
  await audit(ctx, 'documents', `${doc._id}:${k}`, 'update', before ? plain(before) : null, rec);
  return rec;
}

async function saveExit(id, body, ctx) {
  assertRole(ctx, EDIT_ROLES, 'update the exit clearance');
  const doc = await found(M.HrEmployee, id, 'Employee');
  const steps = {};
  Object.keys(body.steps || {}).forEach(i => {
    if (/^\d+$/.test(i) && +i < 12) steps[i] = !!body.steps[i];
  });
  const exit = { last: assertDate(body.last, 'Last working day', true), reason: ['Resignation', 'Termination', 'End of contract'].includes(body.reason) ? body.reason : 'Resignation', steps };
  const before = doc.exit ? plain(doc.exit) : null;
  doc.exit = exit;
  await doc.save();
  await audit(ctx, 'employees', doc._id, 'exit', before, exit);
  return exit;
}

/* ===================== attendance & timesheets ===================== */
function cleanDay(rec) {
  if (!rec) return null;
  const s = String(rec.s || '');
  if (s && !P.ATT_CODES.includes(s)) throw new ApiError(`Unknown attendance code ${s}.`, 400);
  const tin = String(rec.in || '');
  const tout = String(rec.out || '');
  if (tin && !TIME_RE.test(tin)) throw new ApiError('Time in must be HH:MM.', 400);
  if (tout && !TIME_RE.test(tout)) throw new ApiError('Time out must be HH:MM.', 400);
  if (!s && !tin && !tout && !rec.n) return null;
  return { s, in: tin, out: tout, n: str(rec.n, 200) || '', src: ['manual', 'form', 'device'].includes(rec.src) ? rec.src : 'manual' };
}

/** Writes day records { 'YYYY-MM-DD': rec|null } for one employee, all in one month. */
async function writeDays(employeeId, month, updates, ctx, { skipLocks = false, action = 'update' } = {}) {
  if (!skipLocks) {
    await C.assertMonthOpen(month);
    await C.assertTimesheetOpen(employeeId, month);
  }
  const emp = await M.HrEmployee.findById(employeeId, { hire: 1, end: 1 }).lean();
  if (!emp) throw new ApiError('Employee not found.', 404);
  let doc = await M.HrAttendance.findOne({ employee: employeeId, month });
  if (!doc) doc = new M.HrAttendance({ employee: employeeId, month, days: {}, createdBy: ctx.user?._id });
  const days = Object.assign({}, doc.days || {});
  const before = {};
  const after = {};
  Object.keys(updates).forEach(date => {
    if (date.slice(0, 7) !== month) throw new ApiError('All days must be in the same month.', 400);
    assertDate(date);
    if ((emp.hire && date < emp.hire) || (emp.end && date > emp.end)) throw new ApiError(`${date} is outside the employment dates.`, 400);
    const dd = date.slice(8);
    before[dd] = days[dd] || null;
    const rec = cleanDay(updates[date]);
    if (rec) days[dd] = rec;
    else delete days[dd];
    after[dd] = rec;
  });
  doc.days = days;
  doc.markModified('days');
  doc.updatedBy = ctx.user?._id;
  await doc.save();
  await audit(ctx, 'attendance', `${employeeId}:${month}`, action, before, after);
  return doc;
}

async function saveDay(date, rows, ctx) {
  assertRole(ctx, EDIT_ROLES, 'record attendance');
  assertDate(date);
  const month = date.slice(0, 7);
  await C.assertMonthOpen(month);
  let n = 0;
  for (const r of rows || []) {
    await C.assertTimesheetOpen(r.empId, month);
    await writeDays(oid(r.empId), month, { [date]: { s: r.s, in: r.in, out: r.out, n: r.n } }, ctx);
    n++;
  }
  return { saved: n };
}

async function saveTimesheetDays(employeeId, month, updates, ctx) {
  // Go-live D6: every employee may submit their OWN attendance; md/hr for anyone.
  await C.assertCanActOnEmployee(ctx, oid(employeeId), 'edit timesheets');
  assertMonth(month);
  // F25: a self-service submission (not md/hr) can never record a date in the future - approved
  // leave is posted separately by postLeave/postVisitDays (system-triggered, not this direct
  // self-service path), so this never blocks a legitimate advance leave entry.
  if (!EDIT_ROLES.includes(ctx.role)) {
    const today = C.todayCairo();
    const future = Object.keys(updates || {}).find(date => date > today);
    if (future) throw new ApiError(`${future} is in the future - attendance can only be recorded for today or earlier, unless it is approved leave.`, 400);
  }
  return writeDays(oid(employeeId), month, updates || {}, ctx);
}

/** "Mark blank working days present" - the prototype's tsfill (shift start to start + hours + break). */
async function fillBlanks(employeeId, month, ctx) {
  assertRole(ctx, EDIT_ROLES, 'edit timesheets');
  assertMonth(month);
  const { engine } = await C.loadMonth(month);
  const e = engine.empById(String(employeeId));
  if (!e) throw new ApiError('Employee not found.', 404);
  const s = P.mins(engine.cfg.shiftStart) || 540;
  const t = [s, s + (engine.cfg.stdHours + engine.cfg.breakH) * 60].map(x => `${P.pad(Math.floor(x / 60) % 24)}:${P.pad(x % 60)}`);
  const upd = {};
  for (let i = 1; i <= P.daysIn(month); i++) {
    const date = `${month}-${P.pad(i)}`;
    const inf = engine.dayInfo(e, date);
    if (!inf.emp || inf.s || inf.rest || inf.hol) continue;
    upd[date] = { s: 'P', in: t[0], out: t[1] };
  }
  if (Object.keys(upd).length) await writeDays(oid(employeeId), month, upd, ctx, { action: 'fill' });
  return { filled: Object.keys(upd).length };
}

/**
 * HR Portal D12: "mark present" for a date range and several employees at once - one action
 * instead of one per day per person. Reuses fillBlanks' own skip rule (only a genuinely blank
 * working day is touched: not already recorded, not a rest day, not a holiday) and writeDays'
 * own lock checks (a month under review/closed, or an approved timesheet, is never silently
 * skipped - reported instead) - no new business rule, pure composition of what already exists.
 */
async function bulkMarkPresent(employeeIds, from, to, ctx) {
  assertRole(ctx, EDIT_ROLES, 'edit timesheets');
  assertDate(from, 'From date');
  assertDate(to, 'To date');
  if (to < from) throw new ApiError('Check the date range.', 400);
  if (P.diffDays(to, from) > 366) throw new ApiError('The date range cannot exceed a year.', 400);
  const ids = (employeeIds || []).map(id => oid(id));
  if (!ids.length) throw new ApiError('Choose at least one employee.', 400);

  const months = [];
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = P.mAdd(m, 1)) months.push(m);

  let filled = 0;
  const skipped = [];
  for (const month of months) {
    // eslint-disable-next-line no-await-in-loop
    const { engine } = await C.loadMonth(month);
    const s = P.mins(engine.cfg.shiftStart) || 540;
    const t = [s, s + (engine.cfg.stdHours + engine.cfg.breakH) * 60].map(x => `${P.pad(Math.floor(x / 60) % 24)}:${P.pad(x % 60)}`);
    for (const id of ids) {
      const e = engine.empById(String(id));
      if (!e) {
        skipped.push({ employeeId: String(id), month, reason: 'Employee not found' });
        continue;
      }
      const upd = {};
      for (let i = 1; i <= P.daysIn(month); i++) {
        const date = `${month}-${P.pad(i)}`;
        if (date < from || date > to) continue;
        const inf = engine.dayInfo(e, date);
        if (!inf.emp) continue; // outside employment dates - nothing to skip-report, just not applicable
        if (inf.rest) continue;
        if (inf.hol) continue;
        if (inf.s) continue; // already recorded - never overwritten
        upd[date] = { s: 'P', in: t[0], out: t[1] };
      }
      if (!Object.keys(upd).length) continue;
      try {
        // eslint-disable-next-line no-await-in-loop
        await writeDays(id, month, upd, ctx, { action: 'bulk-fill' });
        filled += Object.keys(upd).length;
      } catch (err) {
        skipped.push({ employeeId: String(id), month, reason: err.message });
      }
    }
  }
  return { filled, skipped };
}

async function approveTimesheet(employeeId, month, ctx) {
  assertMonth(month);
  await C.assertCanDecideFor(ctx, employeeId);
  await C.assertMonthOpen(month);
  const { engine } = await C.loadMonth(month);
  const e = engine.empById(String(employeeId));
  if (!e) throw new ApiError('Employee not found.', 404);
  const unrec = engine.calcPay(e, month).t.unrec;
  if (unrec) throw new ApiError(`Fill the ${unrec} blank working day${unrec > 1 ? 's' : ''} first.`, 409);
  const approval = { at: new Date(), by: ctx.user?._id, byName: C.userName(ctx.user) };
  await M.HrAttendance.updateOne({ employee: oid(employeeId), month }, { $set: { approval }, $setOnInsert: { days: {} } }, { upsert: true });
  await audit(ctx, 'timesheets', `${employeeId}:${month}`, 'approve', null, approval);
  return approval;
}

async function reopenTimesheet(employeeId, month, reason, ctx) {
  assertMonth(month);
  await C.assertCanDecideFor(ctx, employeeId);
  // HR Portal D11: mandatory reason, same rule as the existing payroll-run reopen.
  const cleanReason = str(reason, 500);
  if (!cleanReason) throw new ApiError('Give the reason for reopening.', 400);
  // Reopen is allowed until the payroll month is closed (spec section 7).
  const run = await C.runOf(month);
  if (run?.status === 'closed') throw new ApiError(`${P.mLabel(month)} payroll is closed.`, 409);
  const lastReopen = { at: new Date(), by: ctx.user?._id, byName: C.userName(ctx.user), reason: cleanReason };
  await M.HrAttendance.updateOne({ employee: oid(employeeId), month }, { $unset: { approval: 1 }, $set: { lastReopen } });
  await audit(ctx, 'timesheets', `${employeeId}:${month}`, 'reopen', null, null, cleanReason);
}

/* ===================== site visits ===================== */
function cleanVisit(b, cfg) {
  const v = {
    employee: oid(b.empId), date: assertDate(b.date, 'First day'), city: str(b.city, 80) || '', site: str(b.site, 200) || '', purpose: P.PURPOSES.includes(b.purpose) ? b.purpose : P.PURPOSES[0],
    status: P.VISIT_STATUS.includes(b.status) ? b.status : 'Planned', days: Math.max(1, Math.round(num(b.days, 'Days', { min: 1, max: 60 }) || 1)), nights: Math.max(0, Math.round(num(b.nights, 'Nights', { min: 0, max: 60 }) || 0)),
    transport: num(b.transport, 'Transport') || 0, accom: num(b.accom, 'Accommodation') || 0, meals: num(b.meals, 'Meals') || 0, mealsProvided: !!b.mealsProvided,
    ref: str(b.ref, 120) || '', notes: str(b.notes, 2000) || '', report: str(b.report, 4000) || '',
  };
  if (cfg && v.city && !cfg.cities.some(c => c.n === v.city)) throw new ApiError(`City ${v.city} is not in the city table (Settings).`, 400);
  return v;
}

/** Marking a visit Done records its working days as V in Attendance (prototype savevis). */
async function postVisitDays(v, ctx) {
  if (v.status !== 'Done') return 0;
  const months = {};
  for (let i = 0; i < v.days; i++) {
    const dt = P.dAdd(v.date, i);
    (months[dt.slice(0, 7)] = months[dt.slice(0, 7)] || []).push(dt);
  }
  let n = 0;
  for (const month of Object.keys(months)) {
    const run = await C.runOf(month);
    if (run && run.status !== 'draft') continue;
    const a = await M.HrAttendance.findOne({ employee: v.employee, month }).lean();
    if (a?.approval?.at) continue;
    const { engine } = await C.loadMonth(month);
    const e = engine.empById(String(v.employee));
    if (!e) continue;
    const upd = {};
    months[month].forEach(dt => {
      if (!engine.inEmp(e, dt)) return;
      const inf = engine.dayInfo(e, dt);
      if (!inf.s && !inf.rest && !inf.hol) upd[dt] = { s: 'V', in: '08:30', out: '17:30', n: '', src: 'form' };
    });
    if (Object.keys(upd).length) {
      await writeDays(v.employee, month, upd, ctx, { skipLocks: true, action: 'visit' });
      n += Object.keys(upd).length;
    }
  }
  return n;
}

async function saveVisit(id, body, ctx) {
  // Go-live D6: every employee may log their OWN site visits; md/hr for anyone. On an edit, the
  // record's OWN employee (never a value the request body could swap in) decides ownership.
  let doc;
  let before = null;
  if (id) doc = await found(M.HrVisit, id, 'Visit');
  await C.assertCanActOnEmployee(ctx, doc ? doc.employee : oid(body.empId), 'log site visits');
  const cfgMonth = String(body.date || '').slice(0, 7) || '2026-01';
  const { values } = await C.settingsFor(cfgMonth);
  const v = cleanVisit(body, P.config(values, cfgMonth));
  // A self-service caller can never reassign the visit to someone else, even by sending a
  // different empId - the target employee was already fixed above.
  if (doc) v.employee = doc.employee;
  await C.assertMonthOpen(v.date.slice(0, 7));
  if (doc) {
    before = plain(doc);
    if (before.status === 'Done') await C.assertMonthOpen(before.date.slice(0, 7));
    Object.assign(doc, v, { updatedBy: ctx.user?._id });
    await doc.save();
  } else doc = await M.HrVisit.create(Object.assign(v, { createdBy: ctx.user?._id }));
  const posted = await postVisitDays(doc.toObject(), ctx);
  await audit(ctx, 'visits', doc._id, id ? 'update' : 'create', before, v);
  return { visit: doc.toObject(), attendanceDays: posted };
}

async function deleteVisit(id, ctx) {
  assertRole(ctx, EDIT_ROLES, 'delete site visits');
  const doc = await found(M.HrVisit, id, 'Visit');
  if (doc.status === 'Done') await C.assertMonthOpen(doc.date.slice(0, 7));
  await doc.deleteOne();
  await removeRecordFiles('visit', doc._id);
  await audit(ctx, 'visits', doc._id, 'delete', plain(doc), null);
}

/* ===================== expense claims ===================== */
async function saveExpense(id, body, ctx) {
  // Go-live D6: every employee may submit their OWN expense claims; md/hr for anyone.
  let doc;
  let before = null;
  if (id) doc = await found(M.HrExpense, id, 'Claim');
  await C.assertCanActOnEmployee(ctx, doc ? doc.employee : oid(body.empId), 'record expense claims');
  const x = {
    employee: doc ? doc.employee : oid(body.empId), date: assertDate(body.date, 'Date paid'), type: P.EXPENSE_TYPES.includes(body.type) ? body.type : 'Other',
    amount: num(body.amount, 'Amount', { min: 0.01, max: 10000000, optional: false }), payMonth: assertMonth(body.payMonth || String(body.date).slice(0, 7), 'Reimburse with payroll of'),
    ref: str(body.ref, 120) || '', desc: str(body.desc, 300) || '',
    // Go-live F10: "Expense claims require an uploaded receipt file" - `receipt` is no longer a
    // user-settable tickbox; it is set ONLY by uploadExpenseReceipt below, once a real file is
    // actually attached (services/files/attachmentService.js). Never trusted from this body.
  };
  if (doc) {
    before = plain(doc);
    if (doc.status === 'Approved') await C.assertMonthOpen(doc.payMonth);
    if (doc.status !== 'Pending' && ctx.role !== 'md') throw new ApiError('A decided claim can be changed by the MD only.', 403);
    Object.assign(doc, x, { updatedBy: ctx.user?._id });
    await doc.save();
  } else doc = await M.HrExpense.create(Object.assign(x, { receipt: false, status: 'Pending', created: C.todayCairo(), createdBy: ctx.user?._id }));
  await audit(ctx, 'expenses', doc._id, id ? 'update' : 'create', before, x);
  return doc.toObject();
}

/**
 * Go-live F10: attaches a real receipt file to an expense claim (replaces the old tickbox) and
 * flips `receipt` true ONLY once a file has actually been stored - reusing services/files/
 * attachmentService.js wholesale (same private GridFS bucket, same PDF/image checks), exactly
 * like CRM lead attachments do. Self-service aware: the claim's own employee, or md/hr.
 */
async function uploadExpenseReceipt(id, files, ctx) {
  const doc = await found(M.HrExpense, id, 'Claim');
  await C.assertCanActOnEmployee(ctx, doc.employee, 'attach a receipt to');
  if (doc.status !== 'Pending') throw new ApiError('A decided claim cannot have its receipt changed. Reopen it first.', 409);
  // eslint-disable-next-line global-require
  const attachmentService = require('../files/attachmentService');
  const uploaded = await attachmentService.uploadAttachments({ ownerKey: 'hr-expenses', ownerId: doc._id, files, userId: ctx.user?._id });
  if (!doc.receipt) {
    doc.receipt = true;
    doc.updatedBy = ctx.user?._id;
    await doc.save();
  }
  return { expense: doc.toObject(), attachments: uploaded };
}

async function decideExpense(id, body, ctx) {
  const doc = await found(M.HrExpense, id, 'Claim');
  await C.assertCanDecideFor(ctx, doc.employee);
  const status = body.status;
  if (!P.FORM_STATUS.includes(status)) throw new ApiError('Status is Pending, Approved or Rejected.', 400);
  const before = plain(doc);
  if (status === 'Approved') {
    // Receipt file required unless the MD overrides (spec section 7). `doc.receipt` is now only
    // ever set true by uploadExpenseReceipt actually storing a file - never user-settable here.
    const override = !!body.receiptOverride;
    if (override && ctx.role !== 'md') throw new ApiError('Only the MD can approve a claim without a receipt.', 403);
    if (!doc.receipt && !override) throw new ApiError('A receipt is required. The MD can approve without one.', 409);
    doc.receiptOverride = override && !doc.receipt;
    if (body.payMonth) doc.payMonth = assertMonth(body.payMonth, 'Reimburse with payroll of');
    await C.assertMonthOpen(doc.payMonth);
  }
  if (before.status === 'Approved') await C.assertMonthOpen(before.payMonth);
  doc.status = status;
  // F10: "Decided by" is the AUTHENTICATED approver, never free text from the request body - a
  // client could previously send any name here, which would display as the decision-maker while
  // the trusted `decidedBy` field (unused by the UI) held the real one.
  doc.by = C.userName(ctx.user);
  doc.decidedBy = ctx.user?._id;
  doc.decided = status === 'Pending' ? undefined : C.todayCairo();
  doc.note = str(body.note, 500) || '';
  await doc.save();
  await audit(ctx, 'expenses', doc._id, 'decide', { status: before.status }, { status, payMonth: doc.payMonth, receiptOverride: doc.receiptOverride, note: doc.note });
  return doc.toObject();
}

async function deleteExpense(id, ctx) {
  assertRole(ctx, EDIT_ROLES, 'delete claims');
  const doc = await found(M.HrExpense, id, 'Claim');
  if (doc.status === 'Approved') await C.assertMonthOpen(doc.payMonth);
  await doc.deleteOne();
  await removeRecordFiles('expense', doc._id);
  await audit(ctx, 'expenses', doc._id, 'delete', plain(doc), null);
}

/* ===================== forms HR-F01 / F02 / F03 ===================== */
async function cleanForm(ft, b, engine) {
  if (!['leave', 'ot', 'visit'].includes(ft)) throw new ApiError('Unknown form.', 400);
  const f = { ft, employee: oid(b.empId), reason: str(b.reason, 2000) || '' };
  const e = engine.empById(String(f.employee));
  if (!e) throw new ApiError('Employee not found.', 404);
  const warnings = [];
  let leaveBalanceExceeded = false;
  if (ft === 'leave') {
    Object.assign(f, { ltype: P.LEAVE_TYPES.includes(b.ltype) ? b.ltype : 'Annual leave', from: assertDate(b.from, 'First day of leave'), to: assertDate(b.to, 'Last day of leave'), cover: str(b.cover, 120) || '', phone: str(b.phone, 40) || '' });
    if (f.to < f.from) throw new ApiError('Check the leave dates.', 400);
    f.days = engine.wdList(e, f.from, f.to).length;
    if (!f.days) throw new ApiError('No working days in that range.', 400);
    const yr = f.from.slice(0, 4);
    const used = engine.leaveUsed(String(f.employee), yr);
    const ent = engine.leaveEnt(e, yr);
    // HR Portal D1: an Annual/Casual request over the remaining balance blocks sending - the MD
    // may still send it, with a mandatory reason (see saveForm). Casual-leave's own separate caps
    // (below) still only warn - D1 only asked for the balance rule to block.
    if ((f.ltype === 'Annual leave' || f.ltype === 'Casual leave') && used + f.days > ent) {
      leaveBalanceExceeded = true;
      warnings.push(`This takes the annual balance to ${used + f.days} of ${ent} days.`);
    }
    if (f.ltype === 'Casual leave') {
      if (f.days > 2) warnings.push('More than 2 days of casual leave at once.');
      if (engine.casualUsed(String(f.employee), yr) + f.days > 7) warnings.push('Casual leave above 7 days this year.');
    }
    if (f.ltype === 'Annual leave' && P.diffDays(f.from, engine.today) < 14) warnings.push('Policy asks for 14 working days notice before the first day of annual leave.');
    if (f.ltype === 'Unpaid leave') warnings.push('Unpaid leave needs the written approval of the MD.');
  }
  if (ft === 'ot') {
    Object.assign(f, { odate: assertDate(b.odate, 'Date of the work'), kind: P.OT_KINDS.includes(b.kind) ? b.kind : P.OT_KINDS[0], from: TIME_RE.test(b.from || '') ? b.from : '', to: TIME_RE.test(b.to || '') ? b.to : '', hours: num(b.hours, 'Hours', { min: 0.25, max: 24, optional: false }), site: str(b.site, 200) || '' });
    // Approval comes before the work; a past date is allowed as an exception with a reason.
    f.exception = f.odate < engine.today;
    if (f.exception && f.reason.length < 3) throw new ApiError('This date has passed: record it as an exception and give the reason.', 400);
    if (f.hours > 3 && f.kind === P.OT_KINDS[0]) warnings.push('Time at work, overtime included, is capped at 12 hours a day.');
  }
  if (ft === 'visit') {
    Object.assign(f, { from: assertDate(b.from, 'First day'), city: str(b.city, 80) || '', site: str(b.site, 200) || '', purpose: P.PURPOSES.includes(b.purpose) ? b.purpose : P.PURPOSES[0], days: Math.max(1, Math.round(+b.days || 1)), nights: Math.max(0, Math.round(+b.nights || 0)), back: assertDate(b.back || b.from, 'Expected return'), transport: str(b.transport, 80) || '', stay: str(b.stay, 80) || '', meals: str(b.meals, 80) || '', ref: str(b.ref, 120) || '' });
    if (!f.site) throw new ApiError('Enter the client or site.', 400);
  }
  return { f, warnings, leaveBalanceExceeded };
}

async function unpostLeave(formId, employeeId, ctx) {
  const tag = `HR-F01:${formId}`;
  // Scoped to the one employee this form belongs to - a leave form can only ever have tagged this
  // employee's own attendance, so scanning every employee's attendance history was pure waste.
  const docs = await M.HrAttendance.find({ employee: employeeId }).lean();
  for (const a of docs) {
    const hit = Object.keys(a.days || {}).filter(dd => a.days[dd]?.n === tag);
    if (!hit.length) continue;
    const run = await C.runOf(a.month);
    if (run && run.status !== 'draft') continue;
    // Mirrors postVisitDays' own guard - an approved timesheet is never silently mutated, even
    // under skipLocks:true (which only bypasses the "is the MONTH's payroll run open" check below).
    if (a.approval?.at) continue;
    await writeDays(a.employee, a.month, Object.fromEntries(hit.map(dd => [`${a.month}-${dd}`, null])), ctx, { skipLocks: true, action: 'leave-unpost' });
  }
}

/** Approved leave writes attendance rows with the form reference (prototype postLeave). */
async function postLeave(form, ctx) {
  const code = P.LEAVE_CODE[form.ltype] || 'L';
  const months = {};
  let n = 0;
  const { engine } = await C.loadMonth(form.from.slice(0, 7));
  const e = engine.empById(String(form.employee));
  engine.wdList(e, form.from, form.to).forEach(dt => {
    (months[dt.slice(0, 7)] = months[dt.slice(0, 7)] || []).push(dt);
  });
  for (const month of Object.keys(months)) {
    const run = await C.runOf(month);
    if (run && run.status !== 'draft') continue;
    // Mirrors postVisitDays' own guard - an approved timesheet must stay exactly as approved, even
    // though a later leave decision is still allowed to go through for months that aren't locked.
    const a = await M.HrAttendance.findOne({ employee: form.employee, month }).lean();
    if (a?.approval?.at) continue;
    const { engine: em } = await C.loadMonth(month);
    const upd = {};
    months[month].forEach(dt => {
      if (!em.dayInfo(em.empById(String(form.employee)), dt).s) upd[dt] = { s: code, in: '', out: '', n: `HR-F01:${form._id}`, src: 'form' };
    });
    if (Object.keys(upd).length) {
      await writeDays(form.employee, month, upd, ctx, { skipLocks: true, action: 'leave-post' });
      n += Object.keys(upd).length;
    }
  }
  return n;
}

async function saveForm(id, body, ctx) {
  // Go-live D6: every employee may submit their OWN leave/overtime/visit forms; md/hr for anyone.
  const { engine } = await C.loadMonth(C.todayCairo().slice(0, 7));
  let doc;
  let before = null;
  let ft = body.ft;
  if (id) {
    doc = await found(M.HrForm, id, 'Form');
    ft = doc.ft;
    before = plain(doc);
    if (doc.status !== 'Pending') throw new ApiError('A decided form cannot be edited. Change the decision first.', 409);
  }
  await C.assertCanActOnEmployee(ctx, doc ? doc.employee : oid(body.empId), 'submit forms');
  const { f, warnings, leaveBalanceExceeded } = await cleanForm(ft, body, engine);
  // A self-service caller can never reassign the form to someone else, even by sending a
  // different empId - the target employee was already fixed above.
  if (doc) f.employee = doc.employee;
  // HR Portal D1: block sending a leave request that exceeds the remaining balance. The MD may
  // still send it, but only with a reason - stamped on the record (balanceOverride*), not just a
  // warning that is easy to miss.
  if (leaveBalanceExceeded) {
    const overrideReason = str(body.balanceOverrideReason, 500);
    if (ctx.role !== 'md') {
      throw new ApiError('This request exceeds the remaining leave balance. Only the MD can send it anyway, with a reason.', 403);
    }
    if (!overrideReason) {
      throw new ApiError('This request exceeds the remaining leave balance. Give a reason to send it anyway.', 400);
    }
    Object.assign(f, { balanceOverride: true, balanceOverrideReason: overrideReason, balanceOverrideBy: ctx.user?._id, balanceOverrideByName: C.userName(ctx.user), balanceOverrideAt: C.todayCairo() });
  }
  if (doc) {
    Object.assign(doc, f, { updatedBy: ctx.user?._id });
    await doc.save();
  } else doc = await M.HrForm.create(Object.assign(f, { status: 'Pending', created: C.todayCairo(), createdBy: ctx.user?._id }));
  await audit(ctx, 'forms', doc._id, id ? 'update' : 'create', before, f);
  return { form: doc.toObject(), warnings };
}

/**
 * Re-checks the Annual/Casual leave balance cap AT APPROVAL TIME, not only when the request was
 * created (cleanForm/saveForm's own check). Several Pending requests for the same employee can
 * each individually pass that creation-time check (none of their siblings are Approved yet), then
 * all be approved later with nobody re-validating the cumulative total - this is the re-check that
 * closes that gap. Excludes this form's OWN days from the "already used" count when it is already
 * Approved (re-deciding an unchanged, already-Approved form must never look like new consumption).
 */
async function assertLeaveBalanceForApproval(doc, before, ctx, dnote) {
  if (doc.ft !== 'leave' || !['Annual leave', 'Casual leave'].includes(doc.ltype)) return;
  const year = String(doc.from).slice(0, 4);
  const { engine } = await C.loadMonth(String(doc.from).slice(0, 7));
  const e = engine.empById(String(doc.employee));
  if (!e) return;
  const alreadyCountedOwnDays = before.status === 'Approved' ? +doc.days || 0 : 0;
  const used = engine.leaveUsed(String(doc.employee), year) - alreadyCountedOwnDays;
  const ent = engine.leaveEnt(e, year);
  if (used + (+doc.days || 0) <= ent) return;
  if (ctx.role !== 'md') throw new ApiError('This request exceeds the remaining leave balance. Only the MD can approve it anyway, with a reason.', 403);
  if (!dnote) throw new ApiError('This request exceeds the remaining leave balance. Give a reason (decision note) to approve it anyway.', 400);
}

async function decideForm(id, body, ctx) {
  const doc = await found(M.HrForm, id, 'Form');
  await C.assertCanDecideFor(ctx, doc.employee);
  const status = body.status;
  if (!P.FORM_STATUS.includes(status)) throw new ApiError('Status is Pending, Approved or Rejected.', 400);
  const before = plain(doc);
  const dnote = str(body.dnote, 500) || '';
  if (status === 'Approved') await assertLeaveBalanceForApproval(doc, before, ctx, dnote);
  doc.status = status;
  // F10: "Decided by" is the AUTHENTICATED approver, never free text from the request body.
  doc.by = C.userName(ctx.user);
  doc.decidedBy = ctx.user?._id;
  doc.decided = status === 'Pending' ? undefined : before.status === status && before.decided ? before.decided : C.todayCairo();
  doc.dnote = dnote;
  await doc.save();
  const effects = {};
  if (doc.ft === 'leave') {
    await unpostLeave(String(doc._id), doc.employee, ctx);
    if (status === 'Approved') effects.attendanceDays = await postLeave(doc.toObject(), ctx);
  }
  if (doc.ft === 'visit' && status === 'Approved' && !doc.visit) {
    const v = await M.HrVisit.create({ employee: doc.employee, date: doc.from, city: doc.city, site: doc.site, purpose: doc.purpose, status: 'Planned', days: doc.days || 1, nights: doc.nights || 0, ref: doc.ref || '', notes: doc.reason || '', mealsProvided: doc.meals !== 'Not provided', form: doc._id, createdBy: ctx.user?._id });
    doc.visit = v._id;
    await doc.save();
    effects.visit = String(v._id);
  }
  await audit(ctx, 'forms', doc._id, 'decide', { status: before.status }, { status, by: doc.by, dnote: doc.dnote, ...effects });
  return { form: doc.toObject(), effects };
}

async function deleteForm(id, ctx) {
  assertRole(ctx, EDIT_ROLES, 'delete forms');
  const doc = await found(M.HrForm, id, 'Form');
  if (doc.ft === 'leave') await unpostLeave(String(doc._id), doc.employee, ctx);
  await doc.deleteOne();
  await removeRecordFiles('form', doc._id);
  await audit(ctx, 'forms', doc._id, 'delete', plain(doc), null);
}

/* ===================== targets & adjustments ===================== */
async function setTarget(employeeId, month, pct, ctx) {
  assertRole(ctx, EDIT_ROLES, 'enter targets');
  assertMonth(month);
  await C.assertMonthOpen(month);
  const employee = oid(employeeId);
  const before = await M.HrTarget.findOne({ employee, month }).lean();
  if (pct === '' || pct === null || pct === undefined) await M.HrTarget.deleteOne({ employee, month });
  else await M.HrTarget.updateOne({ employee, month }, { $set: { pct: num(pct, 'Target achieved', { min: 0, max: 1000, optional: false }), setBy: ctx.user?._id, setByName: C.userName(ctx.user) } }, { upsert: true });
  await audit(ctx, 'targets', `${employeeId}:${month}`, 'set', before ? { pct: before.pct } : null, { pct });
}

/** Checked fields of an adjustment. On an edit, whatever the request leaves out stays as `before` has it. */
async function adjustmentFields(body, before = null) {
  const src = before ? { label: before.label, type: before.type, amount: before.amount, taxable: before.taxable, ...body } : body;
  const out = { label: str(src.label, 120), type: src.type === 'ded' ? 'ded' : 'add', amount: num(src.amount, 'Amount', { min: 0.01, max: 10000000, optional: false }), taxable: src.taxable !== false };
  if (!out.label) throw new ApiError('Add a description.', 400);
  // Empty = the mapped account (HR > ERP link). An unchanged account is kept even if it was disabled since: posting reports that.
  const kept = before?.account ? String(before.account) : null;
  const asked = src.account === undefined ? kept : src.account || null;
  const account = asked && asked !== kept ? await require('./hrGlMapping').assertAdjustmentAccount(asked) : asked; // eslint-disable-line global-require
  // The mapping key the account was chosen under. Left out, it stays only with an unchanged account.
  const keptKey = before?.accountKey || null;
  const accountKey = body.accountKey === undefined ? (asked === kept ? keptKey : null) : body.accountKey || null;
  if (accountKey && !(asked === kept && accountKey === keptKey)) await require('./hrGlMapping').assertAdjustmentAccountKey(accountKey, account); // eslint-disable-line global-require
  if (account) {
    if (Math.abs(out.amount * 100 - Math.round(out.amount * 100)) > 1e-6) throw new ApiError('The amount can have two decimals at most.', 400);
    out.account = account;
    if (accountKey) out.accountKey = accountKey;
  }
  return out;
}

async function addAdjustment(employeeId, month, body, ctx) {
  assertRole(ctx, EDIT_ROLES, 'add adjustments');
  assertMonth(month);
  await C.assertMonthOpen(month);
  const a = { employee: oid(employeeId), month, ...(await adjustmentFields(body)), createdBy: ctx.user?._id };
  const doc = await M.HrAdjustment.create(a);
  await audit(ctx, 'adjustments', doc._id, 'create', null, a);
  return doc.toObject();
}

async function updateAdjustment(id, body, ctx) {
  assertRole(ctx, EDIT_ROLES, 'change adjustments');
  const doc = await found(M.HrAdjustment, id, 'Adjustment');
  await C.assertMonthOpen(doc.month);
  const before = plain(doc);
  doc.set({ account: undefined, accountKey: undefined, ...(await adjustmentFields(body, before)), updatedBy: ctx.user?._id });
  await doc.save();
  await audit(ctx, 'adjustments', doc._id, 'update', before, plain(doc));
  return doc.toObject();
}

async function deleteAdjustment(id, ctx) {
  assertRole(ctx, EDIT_ROLES, 'remove adjustments');
  const doc = await found(M.HrAdjustment, id, 'Adjustment');
  await C.assertMonthOpen(doc.month);
  await doc.deleteOne();
  await audit(ctx, 'adjustments', doc._id, 'delete', plain(doc), null);
}

/* ===================== training, assets, performance, candidates ===================== */
const SIMPLE = {
  training: {
    Model: M.HrTraining, label: 'Training record',
    clean: b => ({ employee: oid(b.empId), kind: P.CERT_KINDS.includes(b.kind) ? b.kind : P.CERT_KINDS[0], course: str(b.course, 160), provider: str(b.provider, 160) || '', date: assertDate(b.date, 'Date completed'), hours: num(b.hours, 'Hours', { max: 1000 }), exp: assertDate(b.exp, 'Valid until', true), cost: num(b.cost, 'Cost'), cert: !!b.cert }),
    check: x => {
      if (!x.course) throw new ApiError('Choose an employee, a course and a date.', 400);
    },
  },
  assets: {
    Model: M.HrAsset, label: 'Asset',
    clean: b => ({ employee: oid(b.empId), type: P.ASSET_TYPES.includes(b.type) ? b.type : 'Other', desc: str(b.desc, 200) || '', serial: str(b.serial, 120) || '', issued: assertDate(b.issued, 'Issued on'), returned: assertDate(b.returned, 'Returned on', true), cond: str(b.cond, 120) || '', value: num(b.value, 'Value'), note: str(b.note, 1000) || '' }),
  },
  performance: {
    Model: M.HrPerformance, label: 'Review',
    clean: b => {
      const goals = (Array.isArray(b.goals) ? b.goals : []).map(g => ({ t: str(g.t, 200), w: num(g.w, 'Weight', { max: 100 }) || 0, s: Math.min(5, Math.max(1, Math.round(+g.s || 3))) })).filter(g => g.t);
      const tw = goals.reduce((a, g) => a + g.w, 0);
      // Weighted score = sum(w*s)/sum(w) (spec section 4).
      const rating = tw ? Math.round((goals.reduce((a, g) => a + g.w * g.s, 0) / tw) * 10) / 10 : 0;
      return { employee: oid(b.empId), cycle: str(b.cycle, 40) || '', date: assertDate(b.date, 'Review date'), by: str(b.by, 120) || '', goals, rating, note: str(b.note, 4000) || '' };
    },
    check: x => {
      if (!x.goals.length) throw new ApiError('Enter at least one goal.', 400);
    },
  },
  candidates: {
    Model: M.HrCandidate, label: 'Candidate',
    clean: b => ({ name: str(b.name, 120), role: str(b.role, 120) || '', dept: P.DEPTS.includes(b.dept) ? b.dept : 'Sales', stage: P.STAGES.includes(b.stage) ? b.stage : 'Applied', src: str(b.src, 80) || '', phone: str(b.phone, 40) || '', email: str(b.email, 120) || '', offer: num(b.offer, 'Offer'), start: assertDate(b.start, 'Planned start', true), notes: str(b.notes, 4000) || '' }),
    check: x => {
      if (!x.name) throw new ApiError('Enter the candidate name.', 400);
    },
  },
};

async function saveSimple(kind, id, body, ctx) {
  assertRole(ctx, EDIT_ROLES, `edit ${kind}`);
  const S = SIMPLE[kind];
  if (!S) throw new ApiError('Unknown record type.', 404);
  const x = S.clean(body || {});
  if (S.check) S.check(x);
  let doc;
  let before = null;
  if (id) {
    doc = await found(S.Model, id, S.label);
    before = plain(doc);
    Object.assign(doc, x, { updatedBy: ctx.user?._id });
    await doc.save();
  } else doc = await S.Model.create(Object.assign(x, { createdBy: ctx.user?._id }));
  await audit(ctx, kind, doc._id, id ? 'update' : 'create', before, x);
  return doc.toObject();
}

async function deleteSimple(kind, id, ctx) {
  assertRole(ctx, EDIT_ROLES, `delete ${kind}`);
  const S = SIMPLE[kind];
  if (!S) throw new ApiError('Unknown record type.', 404);
  const doc = await found(S.Model, id, S.label);
  await doc.deleteOne();
  if (kind === 'training') await removeRecordFiles('training', doc._id);
  if (kind === 'candidates') await removeRecordFiles('candidate', doc._id);
  await audit(ctx, kind, doc._id, 'delete', plain(doc), null);
}

/** Convert a candidate: creates the employee and a draft contract (spec section 4). */
async function hireCandidate(id, ctx) {
  assertRole(ctx, EDIT_ROLES, 'convert candidates');
  const cand = await found(M.HrCandidate, id, 'Candidate');
  if (cand.employee) throw new ApiError('This candidate is already an employee.', 409);
  const start = cand.start || C.todayCairo();
  const emp = await createEmployee({ name: cand.name, role: cand.role, dept: cand.dept || 'Admin', status: 'Probation', type: 'Contract', hire: start, cstart: start, cend: P.addMonthsTo(start, 12), probEnd: P.addMonthsTo(start, 3), city: 'Cairo', basic: cand.offer || 0, paym: 'Bank transfer', insured: true, phone: cand.phone, email: cand.email, mgr: '' }, ctx);
  cand.stage = 'Hired';
  cand.employee = emp._id;
  await cand.save();
  await audit(ctx, 'candidates', cand._id, 'hire', null, { employee: emp._id });
  return emp;
}

/* ===================== example team ===================== */
async function loadExampleTeam(ctx) {
  assertRole(ctx, ['md', 'hr'], 'load the example team');
  if (await M.HrEmployee.exists({ example: true })) throw new ApiError('The example team is already loaded.', 409);
  const today = C.todayCairo();
  const { values } = await C.settingsFor(today.slice(0, 7));
  const t = buildExampleTeam(today, values);
  const codes = t.emp.map(e => e.code);
  if (await M.HrEmployee.exists({ code: { $in: codes } })) throw new ApiError('Employee codes EMP-01 to EMP-06 are already used, so the example team cannot be loaded.', 409);
  const ids = {};
  for (const e of t.emp) {
    const pay = { basic: e.basic, transport: e.transport, incentive: e.incentive, commission: e.commission, other: e.other, insBase: 0 };
    const rec = Object.assign({}, e);
    C.PAY_FIELDS.forEach(k => delete rec[k]);
    delete rec.mgrKey;
    const doc = await M.HrEmployee.create(Object.assign(rec, { payBox: crypto.seal(pay), createdBy: ctx.user?._id }));
    ids[e.key] = doc._id;
  }
  for (const e of t.emp) if (e.mgrKey) await M.HrEmployee.updateOne({ _id: ids[e.key] }, { $set: { mgrId: ids[e.mgrKey] } });
  const emp = r => ({ employee: ids[r.empKey], example: true, key: r.key });
  const strip = r => {
    const o = Object.assign({}, r);
    delete o.empKey;
    return o;
  };
  await M.HrTarget.insertMany(t.tgt.map(r => Object.assign(strip(r), emp(r))));
  await M.HrAsset.insertMany(t.ast.map(r => Object.assign(strip(r), emp(r))));
  await M.HrExpense.insertMany(t.exp.map(r => Object.assign(strip(r), emp(r), { created: today })));
  await M.HrPerformance.insertMany(t.perf.map(r => Object.assign(strip(r), emp(r))));
  await M.HrTraining.insertMany(t.trn.map(r => Object.assign(strip(r), emp(r))));
  await M.HrCandidate.insertMany(t.cand.map(r => Object.assign({}, r, { offer: r.offer || undefined })));
  await M.HrVisit.insertMany(t.vis.map(r => Object.assign(strip(r), emp(r))));
  await M.HrAttendance.insertMany(t.att.map(r => Object.assign(strip(r), emp(r))));
  await M.HrForm.insertMany(t.frm.map(r => Object.assign(strip(r), emp(r))));
  await audit(ctx, 'example', 'team', 'load', null, { employees: t.emp.length, today });
  return { employees: t.emp.length };
}

async function removeExampleTeam(ctx) {
  assertRole(ctx, ['md', 'hr'], 'remove the example data');
  const ex = await M.HrEmployee.find({ example: true }, { _id: 1 }).lean();
  const ids = ex.map(e => e._id);
  let n = 0;
  for (const Model of [M.HrTarget, M.HrAsset, M.HrExpense, M.HrPerformance, M.HrTraining, M.HrVisit, M.HrAttendance, M.HrForm, M.HrAdjustment]) {
    n += (await Model.deleteMany({ $or: [{ example: true }, { employee: { $in: ids } }] })).deletedCount;
  }
  n += (await M.HrCandidate.deleteMany({ example: true })).deletedCount;
  n += (await M.HrEmployee.deleteMany({ example: true })).deletedCount;
  await audit(ctx, 'example', 'team', 'remove', null, { removed: n });
  return { removed: n };
}

/* ===================== documents on HR records ===================== */
// The HR document management (29 Nov 2026): real files on every HR record that asks for a document -
// expense receipts, attendance supporting documents, site-visit reports and photos, request
// supporting documents (e.g. a sick-leave medical certificate), training certificates, candidates'
// CVs, and the employee's own documents (the document checklist - ID copy, contract, medical
// certificate... -, the personnel file and the exit documents). All in the private attachment storage
// (services/files/attachmentService.js: a private GridFS bucket, never a public URL, never the
// serverless function's temporary disk), validated by content.
//
// Who may do what, per record kind (checked here on every request, from the authenticated user):
//   scope 'record'       (expense, visit, attendance, form, training) - see: the record's employee,
//                        their line manager, MD/HR/Finance (hrCore.canViewEmployee, the same scope as
//                        the records themselves); add: the employee for their own record, or MD/HR.
//   scope 'confidential' (the employee's own documents) - see AND add: the employee themself, or
//                        MD/HR only. Line managers and Finance do NOT see personal documents (the same
//                        rule that already hides the document checklist from line managers).
//   scope 'admin'        (candidates) - MD/HR only.
//   remove / replace     - MD/HR, or the person who uploaded that file while they may still add to
//                        the record. An expense claim's receipts are fixed once it is decided.
const DOC_CATEGORIES = () => [...P.DOCS.map(d => `doc:${d.k}`), 'personnel-file', 'exit'];
const FILE_KINDS = {
  expense: { ownerKey: 'hr-expenses', Model: M.HrExpense, label: 'Claim', scope: 'record', categories: () => [null] },
  visit: { ownerKey: 'hr-visits', Model: M.HrVisit, label: 'Visit', scope: 'record', categories: () => [null, 'report', 'photo', 'other'] },
  attendance: { ownerKey: 'hr-attendance', Model: M.HrAttendance, label: 'Attendance month', scope: 'record', categories: () => [null] },
  form: { ownerKey: 'hr-forms', Model: M.HrForm, label: 'Request', scope: 'record', categories: () => [null] },
  training: { ownerKey: 'hr-training', Model: M.HrTraining, label: 'Training record', scope: 'record', categories: () => [null, 'certificate'] },
  employee: { ownerKey: 'hr-employees', Model: M.HrEmployee, label: 'Employee', scope: 'confidential', categories: DOC_CATEGORIES },
  candidate: { ownerKey: 'hr-candidates', Model: M.HrCandidate, label: 'Candidate', scope: 'admin', categories: () => [null, 'cv', 'offer', 'other'] },
};
const KIND_BY_OWNER = Object.fromEntries(Object.entries(FILE_KINDS).map(([kind, k]) => [attachmentOwnerType(k.ownerKey), kind]));
function attachmentOwnerType(ownerKey) {
  return { 'hr-expenses': 'HrExpense', 'hr-visits': 'HrVisit', 'hr-attendance': 'HrAttendance', 'hr-forms': 'HrForm', 'hr-training': 'HrTraining', 'hr-employees': 'HrEmployee', 'hr-candidates': 'HrCandidate' }[ownerKey];
}
const attachments = () => require('../files/attachmentService'); // eslint-disable-line global-require
const isAdmin = ctx => EDIT_ROLES.includes(ctx.role);

function fileKind(kind) {
  const k = FILE_KINDS[kind];
  if (!k) throw new ApiError('Unknown HR record type.', 404);
  return k;
}
const employeeOf = (k, rec) => (k.scope === 'confidential' ? rec._id : rec.employee);

async function loadRecord(k, id) {
  const rec = await M[k.Model.modelName].findById(oid(id), { employee: 1, status: 1, docs: 1 }).lean();
  if (!rec) throw new ApiError(`${k.label} not found.`, 404);
  return rec;
}

/** May the caller see this record's documents? (Outside the scope the record "does not exist": 404.) */
async function canSeeFiles(k, rec, ctx) {
  if (k.scope === 'admin') return isAdmin(ctx);
  if (k.scope === 'confidential') {
    if (isAdmin(ctx)) return true;
    const me = await C.myEmployee(ctx);
    return !!me && String(me._id) === String(rec._id);
  }
  return C.canViewEmployee(ctx, rec.employee);
}
async function assertCanSeeFiles(k, rec, ctx) {
  if (!(await canSeeFiles(k, rec, ctx))) throw new ApiError(`${k.label} not found.`, 404);
}

/** May the caller add documents to this record? Throws the reason when not. */
async function assertCanAddFiles(kind, k, rec, ctx) {
  if (k.scope === 'admin') return assertRole(ctx, EDIT_ROLES, 'manage candidate documents');
  await C.assertCanActOnEmployee(ctx, employeeOf(k, rec), 'attach documents');
  if (kind === 'expense' && rec.status !== 'Pending') throw new ApiError('A decided claim cannot have its receipts changed. Reopen it first.', 409);
  return undefined;
}

/** May the caller remove / replace this one file? */
async function canManageFile(kind, k, rec, attachment, ctx) {
  if (kind === 'expense' && rec.status !== 'Pending') return false;
  if (isAdmin(ctx)) return true;
  if (!attachment.uploadedBy || String(attachment.uploadedBy._id || attachment.uploadedBy) !== String(ctx.user?._id)) return false;
  try {
    await assertCanAddFiles(kind, k, rec, ctx);
    return true;
  } catch {
    return false;
  }
}

function assertCategory(k, category) {
  const c = category === undefined || category === '' ? null : String(category);
  if (!k.categories().includes(c)) throw new ApiError(`Unknown document type "${category}" for this record.`, 400);
  return c;
}

const withFlags = async (kind, k, rec, rows, ctx) => Promise.all(rows.map(async a => ({ ...a, canManage: await canManageFile(kind, k, rec, a, ctx) })));

/** The documents on one record (optionally one category), for a caller allowed to see them. */
async function listRecordFiles(kind, id, ctx, { category } = {}) {
  const k = fileKind(kind);
  const rec = await loadRecord(k, id);
  await assertCanSeeFiles(k, rec, ctx);
  const rows = await attachments().listAttachments(k.ownerKey, rec._id, category !== undefined ? { category: assertCategory(k, category) } : {});
  return withFlags(kind, k, rec, rows, ctx);
}

/**
 * Adds documents to a record (multipart files and/or staged uploads - the controller merges them).
 * The same file content may be on a record once: a retried upload is harmless, but the same file
 * filed as a DIFFERENT document of the same record is refused with the reason.
 */
async function uploadRecordFiles(kind, id, files, ctx, { category } = {}) {
  const k = fileKind(kind);
  const rec = await loadRecord(k, id);
  // Outside the caller's scope the record does not exist for them (404), the same as list/download.
  await assertCanSeeFiles(k, rec, ctx);
  await assertCanAddFiles(kind, k, rec, ctx);
  const cat = assertCategory(k, category);
  const crypto = require('crypto'); // eslint-disable-line global-require
  const Attachment = require('../../models/system/attachmentModel'); // eslint-disable-line global-require
  const hashes = (files || []).filter(x => Buffer.isBuffer(x?.buffer)).map(x => crypto.createHash('sha256').update(x.buffer).digest('hex'));
  const clash = hashes.length ? await Attachment.findOne({ ownerType: attachmentOwnerType(k.ownerKey), owner: rec._id, sha256: { $in: hashes }, category: { $ne: cat } }).select('originalName category').lean() : null;
  if (clash) throw new ApiError(`"${clash.originalName}" is already attached to this record as another document (${categoryLabel(clash.category)}).`, 409);
  // A file whose exact content is already attached here is not stored twice (a retried upload is
  // harmless) - and the caller is TOLD so, never shown a success for a file that was not added.
  const sameHere = hashes.length ? await Attachment.find({ ownerType: attachmentOwnerType(k.ownerKey), owner: rec._id, sha256: { $in: hashes } }).select('originalName sha256').lean() : [];
  const existingBySha = new Map(sameHere.map(a => [a.sha256, a.originalName]));
  const duplicates = (files || []).map((x, i) => (existingBySha.has(hashes[i]) ? { name: x.originalname, existingName: existingBySha.get(hashes[i]) } : null)).filter(Boolean);

  let uploaded;
  if (kind === 'expense') uploaded = (await uploadExpenseReceipt(id, files, ctx)).attachments;
  else uploaded = await attachments().uploadAttachments({ ownerKey: k.ownerKey, ownerId: rec._id, files, userId: ctx.user?._id, category: cat });
  if (kind === 'expense') uploaded = uploaded.filter(a => (a.category ?? null) === cat);

  // Uploading the actual document means it has been received.
  if (kind === 'employee' && cat && cat.startsWith('doc:')) await markDocumentReceived(rec._id, cat.slice(4), ctx);
  if (kind === 'training') await M.HrTraining.updateOne({ _id: rec._id }, { $set: { cert: true, updatedBy: ctx.user?._id } });
  if (kind !== 'expense') await audit(ctx, `${kind}-documents`, rec._id, 'upload', null, { category: cat, files: (files || []).map(x => x.originalname), duplicates: duplicates.map(d => d.name) });
  return { attachments: await withFlags(kind, k, rec, uploaded, ctx), duplicates, added: (files || []).length - duplicates.length };
}

function categoryLabel(category) {
  if (!category) return 'general';
  if (category.startsWith('doc:')) return P.DOCS.find(d => d.k === category.slice(4))?.n || category;
  return { 'personnel-file': 'Personnel file', exit: 'Exit documents', report: 'Visit report', photo: 'Photos', certificate: 'Certificate', cv: 'CV', offer: 'Offer letter', other: 'Other' }[category] || category;
}

/** The checklist entry of a document whose file was uploaded becomes "Received and filed". */
async function markDocumentReceived(employeeId, k, ctx) {
  const def = P.DOCS.find(d => d.k === k);
  if (!def) return;
  const emp = await M.HrEmployee.findById(employeeId);
  if (!emp) return;
  const before = emp.docs.get(k);
  if (before?.st === 'ok') return;
  const rec = { ...(before ? plain(before) : {}), st: 'ok', date: before?.date || C.todayCairo() };
  emp.docs.set(k, rec);
  emp.updatedBy = ctx.user?._id;
  await emp.save();
  await audit(ctx, 'documents', `${emp._id}:${k}`, 'update', before ? plain(before) : null, rec);
}

/**
 * The attendance month record of an employee (one per employee and month). Listing never creates
 * one; an upload creates the empty month record if it does not exist yet, so a sick note can be
 * filed before any day is recorded.
 */
async function attendanceMonthFiles(employeeId, month, ctx, { files = null } = {}) {
  assertMonth(month);
  const employee = oid(employeeId);
  await C.assertCanViewEmployee(ctx, employee, 'Attendance month');
  let doc = await M.HrAttendance.findOne({ employee, month }, { _id: 1 }).lean();
  if (!files) return doc ? listRecordFiles('attendance', doc._id, ctx) : [];
  await C.assertCanActOnEmployee(ctx, employee, 'attach documents');
  if (!(await M.HrEmployee.exists({ _id: employee }))) throw new ApiError('Employee not found.', 404);
  if (!doc) {
    await M.HrAttendance.updateOne({ employee, month }, { $setOnInsert: { employee, month, days: {}, createdBy: ctx.user?._id } }, { upsert: true });
    doc = await M.HrAttendance.findOne({ employee, month }, { _id: 1 }).lean();
  }
  return uploadRecordFiles('attendance', doc._id, files, ctx);
}

/** A document, its record and kind - after checking the caller may see that record's documents. */
async function fileContext(attachmentId, ctx) {
  const { attachment } = await attachments().getAttachment(attachmentId);
  const kind = KIND_BY_OWNER[attachment.ownerType];
  if (!kind) throw new ApiError('Document not found.', 404);
  const k = FILE_KINDS[kind];
  const rec = await M[k.Model.modelName].findById(attachment.owner, { employee: 1, status: 1 }).lean();
  if (!rec || !(await canSeeFiles(k, rec, ctx))) throw new ApiError('Document not found.', 404);
  return { attachment, kind, k, rec };
}

/** A document's stored record, after checking the caller may see the HR record it belongs to. */
async function fileForDownload(attachmentId, ctx) {
  return (await fileContext(attachmentId, ctx)).attachment;
}

/** Removes one document (its record and its stored file). */
async function deleteRecordFile(attachmentId, ctx) {
  const { attachment, kind, k, rec } = await fileContext(attachmentId, ctx);
  if (!(await canManageFile(kind, k, rec, attachment, ctx))) {
    throw new ApiError(kind === 'expense' && rec.status !== 'Pending' ? 'A decided claim cannot have its receipts changed. Reopen it first.' : 'Only HR, the MD or the person who uploaded this document can remove it.', 403);
  }
  await attachments().deleteAttachment(attachment);
  if (kind === 'expense') {
    const left = await attachments().listAttachments(k.ownerKey, rec._id);
    if (!left.length) await M.HrExpense.updateOne({ _id: rec._id }, { $set: { receipt: false, updatedBy: ctx.user?._id } });
  }
  await audit(ctx, `${kind}-documents`, rec._id, 'delete', { file: attachment.originalName, category: attachment.category ?? null }, null);
  return { removed: String(attachment._id) };
}

/** Replaces one document with a new file (the new one is stored before the old one is removed). */
async function replaceRecordFile(attachmentId, file, ctx) {
  const { attachment, kind, k, rec } = await fileContext(attachmentId, ctx);
  if (!file) throw new ApiError('Choose the new file.', 400);
  if (!(await canManageFile(kind, k, rec, attachment, ctx))) {
    throw new ApiError(kind === 'expense' && rec.status !== 'Pending' ? 'A decided claim cannot have its receipts changed. Reopen it first.' : 'Only HR, the MD or the person who uploaded this document can replace it.', 403);
  }
  const next = await attachments().replaceAttachment(attachment, file, { userId: ctx.user?._id });
  await audit(ctx, `${kind}-documents`, rec._id, 'replace', { file: attachment.originalName }, { file: next.originalName, category: next.category ?? null });
  return { attachment: { ...next, canManage: await canManageFile(kind, k, rec, next, ctx) } };
}

/** Removes every document of a record that is being deleted (no orphaned files in storage). */
async function removeRecordFiles(kind, id) {
  return attachments().removeOwnerFiles(FILE_KINDS[kind].ownerKey, id);
}

/**
 * For the document register: which employee documents have files, per employee and category
 * ({ empId: { category: count } }) - for MD/HR all employees, for anyone else only their own record.
 */
async function employeeDocumentFiles(ctx) {
  const Attachment = require('../../models/system/attachmentModel'); // eslint-disable-line global-require
  const match = { ownerType: 'HrEmployee' };
  if (!isAdmin(ctx)) {
    const me = await C.myEmployee(ctx);
    if (!me) return {};
    match.owner = me._id;
  }
  const rows = await Attachment.aggregate([{ $match: match }, { $group: { _id: { owner: '$owner', category: '$category' }, n: { $sum: 1 } } }]);
  const out = {};
  rows.forEach(r => {
    const e = String(r._id.owner);
    out[e] = out[e] || {};
    out[e][r._id.category || 'general'] = r.n;
  });
  return out;
}

module.exports = {
  listRecordFiles, uploadRecordFiles, attendanceMonthFiles, fileForDownload, deleteRecordFile, replaceRecordFile, removeRecordFiles, employeeDocumentFiles, FILE_KINDS,
  createEmployee, updateEmployee, deleteEmployee, saveDocument, saveExit, saveDay, saveTimesheetDays, fillBlanks, bulkMarkPresent, approveTimesheet, reopenTimesheet,
  saveVisit, deleteVisit, saveExpense, uploadExpenseReceipt, decideExpense, deleteExpense, saveForm, decideForm, deleteForm, setTarget, addAdjustment, updateAdjustment, deleteAdjustment,
  saveSimple, deleteSimple, hireCandidate, loadExampleTeam, removeExampleTeam, oid,
};
