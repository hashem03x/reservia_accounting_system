'use strict';

// Reservia HR Portal - the month view, the payroll workflow and its outputs (HR Portal Developer
// Spec sections 6 to 9).
//
// Workflow (section 7): draft (HR enters; the register recalculates live) -> review (submitted;
// read-only; needs 0 unrecorded working days or an explicit override with a note) -> approved (MD) ->
// closed (HR: payroll_lines frozen, attendance and visits of the month locked, payslip PDFs generated
// and stored, emails can be sent). Reopen is MD only, writes an audit entry and returns to draft;
// closed PDFs are kept as versions. Every stage change is stamped in the run log and the audit log.

const crypto = require('crypto');
const nodemailer = require('nodemailer');
const ApiError = require('../../utils/apiError');
const M = require('../../models/hr/hrModels');
const P = require('./payrollEngine');
const C = require('./hrCore');
const GL = require('./hrGlMapping');
const box = require('./hrCrypto');
const pdf = require('./hrPdf');
const { insWord } = require('./socialInsurance');

const { assertRole, assertMonth, audit } = C;

/* ---------- rows ---------- */
async function runDoc(month) {
  return (await M.HrPayrollRun.findOne({ month })) || new M.HrPayrollRun({ month, status: 'draft', log: [] });
}

/** Payroll rows of a month: the frozen lines once closed, the live calculation before. */
async function payRows(month, loaded) {
  const run = await M.HrPayrollRun.findOne({ month }).lean();
  if (run?.status === 'closed' && run.rowsBox) return { rows: box.open(run.rowsBox, []), frozen: true, run };
  const L = loaded || (await C.loadMonth(month));
  return { rows: L.engine.empsIn(month).map(e => L.engine.calcPay(e, month)), frozen: false, run, engine: L.engine };
}

/** "Before you close" checks (prototype vPay): unrecorded days, open timesheets, OT without HR-F02, insurance registration. */
function issues(engine, month, rawAttendance) {
  const out = [];
  const E = engine.empsIn(month);
  let unrec = 0;
  let unap = 0;
  let otNo = 0;
  E.forEach(e => {
    unrec += engine.calcPay(e, month).t.unrec;
    const a = rawAttendance.find(x => String(x.employee) === e.id && x.month === month);
    if (!a?.approval?.at) unap++;
    for (let i = 1; i <= P.daysIn(month); i++) {
      const dt = `${month}-${P.pad(i)}`;
      const inf = engine.dayInfo(e, dt);
      if ((inf.ot > 0 || inf.sp > 0) && !engine.otApproved(e.id, dt)) otNo++;
    }
  });
  if (unrec) out.push({ level: 'warn', view: 'att', text: `${unrec} working day${unrec > 1 ? 's have' : ' has'} no attendance entry. Blank days are paid in full, so fill them first.` });
  if (unap) out.push({ level: 'info', view: 'ts', text: `${unap} timesheet${unap > 1 ? 's are' : ' is'} not approved yet.` });
  if (otNo) out.push({ level: 'info', view: 'forms', text: `${otNo} day${otNo > 1 ? 's' : ''} of overtime or rest-day work have no approved HR-F02 form. Policy requires approval before the work.` });
  // Never a silent zero: name whoever's insurance cannot be calculated or has no recorded reason.
  const rows = E.map(e => engine.calcPay(e, month));
  const named = status => rows.filter(r => r.insStatus === status).map(r => r.name).join(', ');
  const review = named('review');
  if (review) out.push({ level: 'warn', view: 'people', text: `No social insurance and no reason recorded: ${review}. Set the insurance category, or record why they are not insured.` });
  const broken = named('misconfigured');
  if (broken) out.push({ level: 'warn', view: 'set', text: `Social insurance cannot be calculated (a rate or the wage ceiling is 0 in Settings): ${broken}.` });
  const nIns = E.filter(e => e.insured !== false && !(e.docs?.si && e.docs.si.st === 'ok')).length;
  if (nIns) out.push({ level: 'info', view: 'docs', text: `${nIns} insured employee${nIns > 1 ? 's have' : ' has'} no social insurance registration recorded in Documents.` });
  return { list: out, unrec };
}

/* ---------- the month view (one call per screen refresh) ---------- */
async function state(month, ctx, { withHistory = false } = {}) {
  assertMonth(month);
  // Performance: the caller's scope, the month data and the caller's own employee record are
  // independent reads - fetched together (one database round trip instead of three in a row).
  const [visible, L, me] = await Promise.all([C.visibleEmployeeIds(ctx), C.loadMonth(month), C.myEmployee(ctx)]);
  const { engine, raw } = L;
  const seePay = C.canSeePay(ctx.role);
  const isVisible = id => !visible || visible.includes(String(id));
  const employees = raw.employees.filter(e => isVisible(e._id)).map(e => C.shapeEmployee(e, ctx.role));
  const year = month.slice(0, 4);
  const inMonth = engine.empsIn(month).filter(e => isVisible(e.id));
  const H = engine.hols();

  // Time per employee for the month (no pay): day details and counts.
  const time = {};
  inMonth.forEach(e => {
    const r = engine.calcPay(e, month);
    const days = [];
    for (let i = 1; i <= P.daysIn(month); i++) {
      const d = engine.dayInfo(e, `${month}-${P.pad(i)}`, H);
      days.push({ date: d.date, dow: d.dow, emp: d.emp, rest: d.rest, hol: d.hol, s: d.s, in: d.in, out: d.out, n: d.n, worked: P.r2(d.worked), ot: P.r2(d.ot), otN: P.r2(d.otN), sp: P.r2(d.sp), spT: d.spT, late: d.late, inGrace: !!d.inGrace, unrec: d.unrec, present: d.present });
    }
    const a = raw.attendance.find(x => String(x.employee) === e.id && x.month === month);
    // HR Portal D11: who reopened this timesheet, when and why - shown inline, not only in the audit log.
    time[e.id] = { t: r.t, otHours: r.otHours, otD: r.otD, otN: r.otN, otR: r.otR, otH: r.otH, days, approval: a?.approval?.at ? a.approval : null, lastReopen: a?.lastReopen?.at ? a.lastReopen : null };
  });

  const full = C.EDIT_ROLES.includes(ctx.role);
  // Performance: the remaining reads do not depend on each other - fetched together (same role
  // gates as before: pay rows only for pay roles, assets/performance/candidates only for MD/HR).
  const [{ rows, frozen, run }, docFiles, assets, performance, candidates] = await Promise.all([
    seePay ? payRows(month, L) : M.HrPayrollRun.findOne({ month }).lean().then(r => ({ rows: [], frozen: false, run: r })),
    // HR documents: which employee documents have uploaded files ({ empId: { category: count } }) -
    // all employees for MD/HR, only their own record for anyone else (services/hr/hrService.js).
    require('./hrService').employeeDocumentFiles(ctx), // eslint-disable-line global-require
    full ? M.HrAsset.find({}).lean() : [],
    full ? M.HrPerformance.find({}).lean() : [],
    full ? M.HrCandidate.find({}).lean() : [],
  ]);
  const status = run?.status || 'draft';
  const vis = raw.visits.filter(v => isVisible(v.employee));
  const visitsShaped = vis.map(v => {
    const vp = engine.visitParts(Object.assign({}, v, { empId: String(v.employee) }));
    return Object.assign({}, v, seePay ? { pay: { allow: vp.allow, pd: vp.pd, reimb: vp.reimb, total: vp.total } } : {}, { zone: engine.cityRate(v.city).z, gc: vp.gc });
  });
  const leave = engine
    .emps()
    .filter(e => e.status !== 'Left' && isVisible(e.id))
    .map(e => {
      let sick = 0;
      let unp = 0;
      raw.attendance
        .filter(a => String(a.employee) === e.id && a.month.slice(0, 4) === year)
        .forEach(a =>
          Object.values(a.days || {}).forEach(d => {
            if (d?.s === 'S') sick++;
            if (d?.s === 'U' || d?.s === 'A') unp++;
          })
        );
      const ent = engine.leaveEnt(e, year);
      const used = engine.leaveUsed(e.id, year);
      const pend = raw.forms.filter(f => f.ft === 'leave' && String(f.employee) === e.id && f.status === 'Pending').reduce((a, f) => a + (+f.days || 0), 0);
      return { empId: e.id, ent, used, cas: engine.casualUsed(e.id, year), sick, unp, pend, left: ent - used };
    });
  const docStatus = {};
  const trnStatus = {};
  if (C.EDIT_ROLES.includes(ctx.role) || ctx.role === 'finance') {
    engine.emps().forEach(e => {
      docStatus[e.id] = { score: engine.docScore(e), docs: Object.fromEntries(P.DOCS.map(d => [d.k, engine.docSt(e, d)])) };
      trnStatus[e.id] = Object.fromEntries(engine.cfg.req.map((rq, i) => [i, (({ s, exp }) => ({ s, exp: exp || '' }))(engine.trnStatus(e, rq))]));
    });
  }
  const out = {
    docFiles,
    month, today: L.today, role: ctx.role, me: me ? String(me._id) : null, cfg: engine.cfg, cfgVersion: L.cfgVersion,
    lists: { DEPTS: P.DEPTS, EMP_STATUS: P.EMP_STATUS, EMP_TYPE: P.EMP_TYPE, PAY_METHODS: P.PAY_METHODS, DOCS: P.DOCS, STAGES: P.STAGES, PURPOSES: P.PURPOSES, VISIT_STATUS: P.VISIT_STATUS, ASSET_TYPES: P.ASSET_TYPES, EXPENSE_TYPES: P.EXPENSE_TYPES, CERT_KINDS: P.CERT_KINDS, LEAVE_TYPES: P.LEAVE_TYPES, OT_KINDS: P.OT_KINDS },
    employees,
    inMonth: inMonth.map(e => e.id),
    time,
    visits: visitsShaped,
    expenses: raw.expenses.filter(x => isVisible(x.employee)),
    forms: raw.forms.filter(f => isVisible(f.employee)),
    targets: seePay ? raw.targets.map(t => ({ empId: String(t.employee), pct: t.pct })) : [],
    adjustments: seePay ? raw.adjustments.map(a => ({ _id: String(a._id), empId: String(a.employee), label: a.label, type: a.type, amount: a.amount, taxable: a.taxable, account: a.account ? String(a.account) : null, accountKey: a.accountKey || null })) : [],
    trainings: full || ctx.role === 'finance' ? raw.trainings : [],
    assets,
    performance,
    candidates,
    leave,
    docStatus,
    trnStatus,
    payroll: { status, log: run?.log || [], erp: run?.erp || null, version: run?.version || 0, frozen, rows: seePay ? rows : [], issues: seePay && !frozen && status !== 'closed' ? issues(engine, month, raw.attendance).list : [] },
    history: seePay && withHistory ? await history(month, engine) : [],
    canSeePay: seePay,
  };
  return out;
}

/** Employer cost, net, overtime and site for the 12 months to `month` (prototype Reports). */
async function history(month, engine) {
  const months = [];
  for (let i = 11; i >= 0; i--) months.push(P.mAdd(month, -i));
  const runs = await M.HrPayrollRun.find({ month: { $in: months } }).lean();
  const out = [];
  for (const m of months) {
    const run = runs.find(r => r.month === m);
    let rows;
    if (run?.status === 'closed' && run.rowsBox) rows = box.open(run.rowsBox, []);
    else if (m === month) rows = engine.empsIn(m).map(e => engine.calcPay(e, m));
    else {
      const L = await C.loadMonth(m);
      rows = L.engine.empsIn(m).map(e => L.engine.calcPay(e, m));
    }
    out.push({ month: m, net: engine.sum(rows, 'net'), cost: engine.sum(rows, 'cost'), ot: engine.sum(rows, 'otPay'), site: engine.sum(rows, 'site') + engine.sum(rows, 'reimb'), n: rows.length, closed: run?.status === 'closed' });
  }
  return out;
}

/* ---------- workflow ---------- */
function stamp(run, s, ctx, note) {
  run.log.push({ s, by: ctx.user?._id, byName: C.userName(ctx.user), at: new Date(), note: note || '' });
}

async function submit(month, body, ctx) {
  assertRole(ctx, ['md', 'hr'], 'submit payroll');
  assertMonth(month);
  const run = await runDoc(month);
  if (run.status !== 'draft') throw new ApiError(`${P.mLabel(month)} payroll is already ${run.status}.`, 409);
  const L = await C.loadMonth(month);
  const unrec = L.engine.empsIn(month).reduce((a, e) => a + L.engine.calcPay(e, month).t.unrec, 0);
  const note = C.str(body?.note, 500) || '';
  // Submit requires 0 unrecorded working days or an explicit override with a note.
  if (unrec && !(body?.override && note.length >= 3)) throw new ApiError(`${unrec} working day${unrec > 1 ? 's are' : ' is'} not recorded. Fill them, or submit with an override and a note.`, 409);
  const before = run.status;
  run.status = 'review';
  stamp(run, 'review', ctx, unrec ? `Override: ${unrec} blank days. ${note}` : note);
  await run.save();
  await audit(ctx, 'payroll_runs', month, 'submit', { status: before }, { status: 'review', unrec, note });
  return run.toObject();
}

async function approve(month, body, ctx) {
  assertRole(ctx, ['md'], 'approve payroll');
  const run = await runDoc(month);
  if (run.status !== 'review') throw new ApiError('Only a payroll under review can be approved.', 409);
  // Go-live F9/F10/D7: "Payroll is prepared by HR (MD until an HR/Finance officer exists) and
  // approved by MD. When the same person prepares and approves, the system requires a reason and
  // shows it on the payroll register." The MOST RECENT 'review' log entry is who actually
  // submitted this run - never trusted from the request, always the run's own stamped history.
  const submittedBy = [...(run.log || [])].reverse().find(l => l.s === 'review');
  const sameSubmitterAndApprover = submittedBy && String(submittedBy.by || '') === String(ctx.user?._id || '');
  const note = C.str(body?.note, 500) || '';
  if (sameSubmitterAndApprover && !note) {
    throw new ApiError('You also submitted this payroll - give a reason to approve it yourself too.', 400);
  }
  run.status = 'approved';
  run.selfApproved = !!sameSubmitterAndApprover;
  stamp(run, 'approved', ctx, sameSubmitterAndApprover ? `Prepared and approved by the same person: ${note}` : note);
  await run.save();
  await audit(ctx, 'payroll_runs', month, 'approve', { status: 'review' }, { status: 'approved', selfApproved: run.selfApproved, note });
  return run.toObject();
}

async function sendBack(month, body, ctx) {
  assertRole(ctx, ['md', 'finance'], 'send payroll back to HR');
  const run = await runDoc(month);
  if (!['review', 'approved'].includes(run.status)) throw new ApiError('Only a payroll under review or approved can be sent back.', 409);
  const note = C.str(body?.note, 500) || '';
  if (note.length < 3) throw new ApiError('Say why it goes back to HR.', 400);
  const before = run.status;
  run.status = 'draft';
  stamp(run, 'draft', ctx, note);
  await run.save();
  await audit(ctx, 'payroll_runs', month, 'send-back', { status: before }, { status: 'draft' }, note);
  return run.toObject();
}

async function close(month, body, ctx) {
  assertRole(ctx, ['md', 'hr'], 'close payroll');
  const run = await runDoc(month);
  // A month cannot close from Draft (spec section 11, workflow tests).
  if (run.status !== 'approved') throw new ApiError('Payroll closes only after the MD has approved it.', 409);
  const L = await C.loadMonth(month);
  const rows = L.engine.freezeRows(L.engine.empsIn(month).map(e => L.engine.calcPay(e, month)));
  run.rowsBox = box.seal(rows);
  run.status = 'closed';
  run.closedAt = new Date();
  run.version = (run.version || 0) + 1;
  // Requirement 6: permanently record which rule version computed these frozen figures - always an
  // explicit, inspectable record, even when no HrSettings document has ever been saved (the built-in
  // DEFAULTS were used), rather than a bare null that looks like a missing field.
  run.rulesVersion = L.cfgVersion
    ? { id: L.cfgVersion.id, effectiveMonth: L.cfgVersion.effectiveMonth, at: L.cfgVersion.at, byName: L.cfgVersion.byName }
    : { id: null, effectiveMonth: null, at: new Date(), byName: 'Built-in defaults (no HrSettings saved yet)' };
  stamp(run, 'closed', ctx, C.str(body?.note, 500));
  await run.save();
  // Payslips generated as PDF and stored; earlier versions stay.
  const cfg = L.engine.cfg;
  for (const r of rows) {
    const buf = await pdf.payslip(r, month, { cfg, status: 'closed', emp: L.engine.empById(r.id) || {}, extras: slipExtras(L, r.id, month) });
    await M.HrPayslipFile.create({ month, employee: r.id, code: r.code, version: run.version, pdf: buf, sha256: crypto.createHash('sha256').update(buf).digest('hex'), createdBy: ctx.user?._id });
  }
  await audit(ctx, 'payroll_runs', month, 'close', { status: 'approved' }, { status: 'closed', version: run.version, employees: rows.length });
  let erp = null;
  // "Post automatically when a month is closed" posts with the post date chosen next to Close - never
  // today's date; without one the month is closed and posted later on ERP link.
  if (cfg.erpAuto && body?.postDate) erp = await postToErp(month, { postDate: body.postDate }, ctx).catch(e => ({ ok: false, error: e.message }));
  else if (cfg.erpAuto) erp = { ok: false, skipped: true, error: 'Not posted: no post date was chosen. Post the month on HR > ERP link.' };
  return { run: run.toObject(), erp };
}

async function reopen(month, body, ctx) {
  assertRole(ctx, ['md'], 'reopen a closed month');
  const run = await runDoc(month);
  if (run.status !== 'closed') throw new ApiError('Only a closed month can be reopened.', 409);
  const note = C.str(body?.note, 500) || '';
  if (note.length < 3) throw new ApiError('Give the reason for reopening.', 400);
  run.status = 'draft';
  run.rowsBox = null;
  stamp(run, 'reopen', ctx, note);
  await run.save();
  await audit(ctx, 'payroll_runs', month, 'reopen', { status: 'closed' }, { status: 'draft' }, note);
  return run.toObject();
}

/** Visits, claims and adjustments listed on a payslip. */
function slipExtras(L, empId, month) {
  const e = L.engine;
  return {
    visits: e.visitsOf(empId, month).map(v => Object.assign({ v }, e.visitParts(v))),
    expenses: e.expOf(empId, month),
    adjustments: L.raw.adjustments.filter(a => String(a.employee) === String(empId) && a.month === month),
  };
}

/* ---------- payslips, register, journal ---------- */
async function payslipPdf(month, empId, ctx) {
  assertRole(ctx, C.PAY_ROLES, 'open payslips');
  assertMonth(month);
  const run = await M.HrPayrollRun.findOne({ month }).lean();
  if (run?.status === 'closed') {
    const f = await M.HrPayslipFile.findOne({ month, employee: empId, version: run.version }).lean();
    if (f) return { buffer: f.pdf.buffer ? Buffer.from(f.pdf.buffer) : f.pdf, name: `Payslip_${f.code}_${month}.pdf` };
  }
  const L = await C.loadMonth(month);
  const e = L.engine.empById(String(empId));
  if (!e) throw new ApiError('Employee not found.', 404);
  const r = L.engine.calcPay(e, month);
  return { buffer: await pdf.payslip(r, month, { cfg: L.engine.cfg, status: run?.status || 'draft', emp: e, extras: slipExtras(L, e.id, month) }), name: `Payslip_${e.code}_${month}_${run?.status || 'draft'}.pdf` };
}

async function registerPdf(month, ctx) {
  assertRole(ctx, C.PAY_ROLES, 'open the register');
  const { rows, run } = await payRows(month);
  const { values } = await C.settingsFor(month);
  return { buffer: await pdf.register(rows, month, { cfg: P.config(values, month), status: run?.status || 'draft' }), name: `Payroll_register_${month}.pdf` };
}

/** Register CSV: every section 6 figure per employee (prototype payexport). Export: MD or HR only. */
async function registerCsv(month, ctx) {
  assertRole(ctx, ['md', 'hr'], 'export the register');
  const { rows } = await payRows(month);
  const head = ['Code', 'Name', 'Department', 'Role', 'Days present', 'Unpaid days', 'Fixed pay', 'Absence deduction', 'Late deduction', 'Overtime hours', 'Overtime pay', 'Site allowances', 'Reimbursements', 'Commission', 'Additions', 'Deductions', 'Insurance category', 'Employee insurance', 'Owner insurance', 'Income tax', 'Net payout', 'Employer insurance', 'Employer cost', 'Insurance status'];
  return [head].concat(rows.map(r => [r.code, r.name, r.dept, r.role, r.t.present, r.unpaidDays, P.r2(r.fixed), P.r2(r.absDed), P.r2(r.lateDed), P.r1(r.otHours), P.r2(r.otPay), P.r2(r.site), P.r2(r.reimb), P.r2(r.comm), P.r2(r.addTx + r.addNo), P.r2(r.ded), r.insCategory === 'owner' ? 'Owner' : r.insCategory === 'none' ? 'None' : 'Employee', P.r2(r.insEmp), P.r2(r.insOwner || 0), P.r2(r.tax), P.r2(r.net), P.r2(r.insEr), P.r2(r.cost), insWord(r) || (r.insCategory === 'owner' ? 'Owner' : 'Due')]));
}

async function journal(month, ctx) {
  assertRole(ctx, C.PAY_ROLES, 'download the journal');
  const { rows, run } = await payRows(month);
  const { values } = await C.settingsFor(month);
  const eng = P.createEngine({ cfg: values, month, today: C.todayCairo() });
  const j = eng.erpJournal(month, rows, run?.status || 'draft', new Date().toISOString());
  // Each line's mapping (database references) shown as the real records: "code name" and the
  // Expense Category name - or what is wrong with it, never a raw id.
  const byKey = new Map((await GL.describeGl(eng.cfg.gl)).map(d => [d.key, d]));
  const chosen = await GL.describeAdjustmentAccounts(j.lines.filter(l => l.accountId).map(l => l.accountId), { gl: eng.cfg.gl });
  j.lines = j.lines.map(l => {
    const d = byKey.get(l.key);
    const own = l.accountId && chosen.get(l.accountId).account;
    const account = l.accountId ? (own ? `${own.code} ${own.name}` : '(the chosen account no longer exists)') : d?.account && !d.account.missing ? `${d.account.code} ${d.account.name}` : `(unmapped${d?.legacy ? `: "${d.legacy}"` : ''})`;
    const analysed = !l.accountId || GL.carriesCategory(own);
    // A chosen account's line is analysed under the category of the key it was chosen under, when it has one.
    const category = analysed ? (byKey.get(l.accountKey) || d)?.category : null;
    return { ...l, account, category: category && !category.missing ? category.name : '' };
  });
  return j;
}

async function journalCsv(month, ctx) {
  const j = await journal(month, ctx);
  return [['Company', 'Period', 'Account', 'Expense category', 'Debit', 'Credit', 'Memo']].concat(j.lines.map(l => [l.co, l.period, l.account, l.category, l.debit, l.credit, l.memo]));
}

/**
 * HR > ERP link: the month's account mapping as the real records, plus every dropdown option (the
 * live Chart of Accounts and Expense Categories). A mapping still in the old text format is
 * returned CONVERTED (resolved to ids where the records exist) with a per-key report, so the page
 * opens pre-filled; nothing is stored until it is saved.
 */
async function erpMapping(month, ctx) {
  assertRole(ctx, C.PAY_ROLES, 'see the ERP account mapping');
  // ONE mapping for every payroll month (hrGlMapping.js#getGlobalGl) - the month is not consulted.
  const global = await GL.getGlobalGl();
  const stored = global.gl;
  // Keys still holding old text (kept as `legacy` by normalizeGl) open pre-converted, nothing stored.
  const legacy = Object.values(stored).some(v => v && v.legacy && !v.account);
  const { gl, report } = legacy ? await GL.convertLegacyGl(stored) : { gl: GL.normalizeGl(stored), report: [] };
  const [mapping, options] = await Promise.all([GL.describeGl(gl), GL.mappingOptions()]);
  return { month, global: true, savedAt: global.at || null, savedBy: global.byName || null, source: global.source, groups: GL.GL_GROUPS, mapping, options, legacy, conversion: report, canEdit: ['md', 'hr', 'finance'].includes(ctx.role) };
}

/** Saves the GLOBAL account mapping (every payroll month). MD, HR and Finance. */
async function saveErpMapping(body, ctx) {
  assertRole(ctx, ['md', 'hr', 'finance'], 'change the ERP account mapping');
  const r = await C.saveSettings({ gl: body?.gl }, C.todayCairo().slice(0, 7), ctx, body?.note);
  return { global: true, gl: r.gl };
}

/**
 * ERP post (spec section 9 / go-live F14): only from an approved or closed run; one post per run
 * version unless reopened. Posts a REAL JournalEntry inside this same platform's own Chart of
 * Accounts (services/accounting/hrPayrollAccountingService.js) - F14's fix is explicitly "post the
 * closed HR month INSIDE THE PLATFORM to mapped ERP accounts", replacing the old external-HTTP
 * call to a configurable `cfg.erpUrl` that had no real receiver and always failed. The HR Settings
 * "ERP link" page's endpoint/token fields are no longer read by this function; the only input that
 * matters now is the ERP account mapping (ERP_KEYS.gl): database references to real Chart of
 * Accounts accounts (and Expense Categories), services/hr/hrGlMapping.js.
 */
async function postToErp(month, body, ctx) {
  assertRole(ctx, C.PAY_ROLES, 'post to the ERP');
  const ACC = require('../accounting/hrPayrollAccountingService'); // eslint-disable-line global-require
  const run = await runDoc(month);
  if (!['approved', 'closed'].includes(run.status)) throw new ApiError('Post to the ERP once the MD has approved the month.', 409);
  // ONE posting per payroll month, whatever happens to the run afterwards (a reopen does not allow a
  // second one): the run's own flag, then the Journal Entry itself (the source of truth).
  await assertNotPosted(month, run);
  const postDate = ACC.parsePostDate(body?.postDate);
  const payload = await journal(month, { ...ctx, role: 'md' });
  // The same mapping journal() just used (the GLOBAL mapping): each line's `key` resolves through it.
  const { gl } = P.config((await C.settingsFor(month)).values, month);
  const base = { at: new Date(), by: ctx.user?._id, byName: C.userName(ctx.user), attempts: (run.erp?.attempts || 0) + 1, version: run.version, postDate: ACC.dateText(postDate) };
  let erp;
  const session = await M.HrPayrollRun.startSession();
  try {
    await session.withTransaction(async () => {
      // Atomic claim on the run inside the transaction: a concurrent request for the same month
      // write-conflicts here and, retried, finds the month posted (409) - never a second entry
      // (the Journal Entry's unique (sourceType, sourceId, accountingAction) index is the backstop).
      const claim = await M.HrPayrollRun.updateOne({ month, 'erp.ok': { $ne: true } }, { $set: { 'erp.at': base.at } }, { session, upsert: false });
      if (claim.matchedCount !== 1) throw new ApiError('Month already posted to ERP.', 409);
      if (await ACC.findPayrollEntry(month, { session })) throw new ApiError('Month already posted to ERP.', 409);
      const { entry, expenses } = await ACC.postHrPayrollJournal(month, payload, { session, gl, postDate, userId: ctx.user?._id });
      erp = { ...base, ok: true, reference: String(entry.entryNumber), error: '', journalEntry: entry._id, expenses: expenses.map(x => x._id) };
      await M.HrPayrollRun.updateOne({ month }, { $set: { erp } }, { session });
    });
  } catch (e) {
    if (e instanceof ApiError && e.statusCode === 409) {
      await assertNotPosted(month, await runDoc(month));
      throw e;
    }
    // A failed post (e.g. a missing mapped account) is recorded and returned as {ok:false, error} -
    // the frontend's success/failure branch reads this shape (views-pay.tsx#Erp). Never overwrites a
    // successful posting.
    erp = { ...base, ok: false, error: (e.message || 'The journal entry could not be posted.').slice(0, 1000) };
    await M.HrPayrollRun.updateOne({ month, 'erp.ok': { $ne: true } }, { $set: { erp } });
  } finally {
    await session.endSession();
  }
  await audit(ctx, 'payroll_runs', month, 'erp-post', null, { ok: erp.ok, reference: erp.reference, postDate: erp.postDate, journalEntry: erp.journalEntry ? String(erp.journalEntry) : undefined, expenses: (erp.expenses || []).map(String), error: erp.error });
  return erp;
}

/**
 * 409 "Month already posted to ERP." when the month has a payroll Journal Entry (or the run says so).
 * A run that lost its flag (an entry exists but the run was not updated) is re-linked to that entry.
 */
async function assertNotPosted(month, run) {
  const ACC = require('../accounting/hrPayrollAccountingService'); // eslint-disable-line global-require
  const entry = await ACC.findPayrollEntry(month);
  if (entry && !(run.erp?.ok && run.erp.reference === String(entry.entryNumber))) {
    await M.HrPayrollRun.updateOne({ month }, { $set: { 'erp.ok': true, 'erp.reference': String(entry.entryNumber), 'erp.journalEntry': entry._id, 'erp.error': '' } });
  }
  if (entry || run.erp?.ok) {
    const ref = entry ? entry.entryNumber : run.erp.reference;
    const when = entry ? ACC.dateText(entry.date) : run.erp.postDate;
    throw new ApiError(`Month already posted to ERP (journal entry #${ref}${when ? `, dated ${when}` : ''}).`, 409);
  }
}

/* ---------- email ---------- */
function mailer() {
  if (!process.env.SMTP_HOST) return null;
  return nodemailer.createTransport({ host: process.env.SMTP_HOST, port: process.env.SMTP_PORT, auth: { user: process.env.SMTP_USERNAME, pass: process.env.SMTP_PASSWORD } });
}

/**
 * One message per employee with the payslip PDF attached, subject "Reservia payslip, <month>",
 * logged with its delivery status. Only a closed month (its stored PDFs) is emailed.
 */
async function emailPayslips(month, empIds, ctx) {
  assertRole(ctx, ['md', 'hr'], 'email payslips');
  const run = await M.HrPayrollRun.findOne({ month }).lean();
  if (run?.status !== 'closed') throw new ApiError('Close the month first: payslips are emailed from the stored, closed versions.', 409);
  const transport = mailer();
  if (!transport) throw new ApiError('Email is not configured on the server (SMTP_HOST, SMTP_USERNAME, SMTP_PASSWORD).', 503);
  const from = process.env.HR_MAIL_FROM || `${process.env.SMTP_NAME || 'Reservia HR'} <${process.env.SMTP_USERNAME}>`;
  const files = await M.HrPayslipFile.find({ month, version: run.version, ...(empIds?.length ? { employee: { $in: empIds } } : {}) }).lean();
  const emps = await M.HrEmployee.find({ _id: { $in: files.map(f => f.employee) } }, { email: 1, name: 1 }).lean();
  const results = [];
  for (const f of files) {
    const e = emps.find(x => String(x._id) === String(f.employee));
    if (!e?.email) {
      results.push({ empId: String(f.employee), name: e?.name, status: 'failed', error: 'No email on file' });
      continue;
    }
    let status = 'sent';
    let error = '';
    try {
      await transport.sendMail({
        from,
        to: e.email,
        subject: `Reservia payslip, ${P.mLabel(month)}`,
        text: `Dear ${e.name},\n\nYour payslip for ${P.mLabel(month)} is attached.\n\nThis payslip is confidential. Questions to the HR officer.\n\nReservia HR`,
        attachments: [{ filename: `Payslip_${f.code}_${month}.pdf`, content: f.pdf.buffer ? Buffer.from(f.pdf.buffer) : f.pdf }],
      });
    } catch (err) {
      status = 'failed';
      error = String(err.message || err).slice(0, 300);
    }
    await M.HrEmailLog.create({ month, employee: f.employee, to: e.email, status, error, by: ctx.user?._id, byName: C.userName(ctx.user) });
    results.push({ empId: String(f.employee), name: e.name, to: e.email, status, error });
  }
  await audit(ctx, 'payroll_runs', month, 'email', null, { sent: results.filter(r => r.status === 'sent').length, failed: results.filter(r => r.status === 'failed').length });
  return results;
}

async function emailLog(month, ctx) {
  assertRole(ctx, ['md', 'hr'], 'see the email log');
  return M.HrEmailLog.find({ month }).sort({ createdAt: -1 }).limit(500).lean();
}

/* ---------- CSV exports (MD or HR only, PDPL) ---------- */
async function exportCsv(kind, month, ctx) {
  assertRole(ctx, ['md', 'hr'], 'export HR data');
  const L = await C.loadMonth(month || C.todayCairo().slice(0, 7));
  const e = L.engine;
  const current = e.emps().filter(x => x.status !== 'Left');
  const SL = { ok: 'Valid', soon: 'Due soon', exp: 'Expired', miss: 'Missing', na: 'n/a' };
  if (kind === 'personnel') return [['Employee', 'Code'].concat(P.DOCS.map(d => d.n))].concat(current.map(x => [x.name, x.code].concat(P.DOCS.map(d => SL[e.docSt(x, d)]))));
  if (kind === 'org') return [['Code', 'Name', 'Role', 'Department', 'Reports to', 'Status', 'Joined']].concat(current.map(x => [x.code, x.name, x.role, x.dept, x.mgr, x.status, x.hire]));
  if (kind === 'training')
    return [['Date', 'Employee', 'Code', 'Kind', 'Course', 'Provider', 'Hours', 'Valid until', 'Certificate on file', 'Cost']].concat(
      L.raw.trainings.map(t => {
        const emp = e.empById(String(t.employee)) || {};
        const rq = e.cfg.req.find(r => r.n === t.course);
        return [t.date, emp.name || '(removed)', emp.code || '', t.kind || 'Training course', t.course, t.provider, t.hours || '', t.exp || (rq && rq.m ? P.addMonthsTo(t.date, +rq.m) : ''), t.cert ? 'Yes' : 'No', t.cost || ''];
      })
    );
  if (kind === 'leave') {
    const year = (month || C.todayCairo()).slice(0, 4);
    return [['Employee', 'Code', 'Entitlement', 'Taken', 'Casual', 'Remaining']].concat(current.map(x => [x.name, x.code, e.leaveEnt(x, year), e.leaveUsed(x.id, year), e.casualUsed(x.id, year), e.leaveEnt(x, year) - e.leaveUsed(x.id, year)]));
  }
  throw new ApiError('Unknown export.', 404);
}

async function auditLog(query, ctx) {
  assertRole(ctx, ['md', 'hr'], 'read the audit log');
  const q = {};
  if (query.table) q.table = String(query.table);
  if (query.rowId) q.rowId = String(query.rowId);
  const rows = await M.HrAudit.find(q).sort({ at: -1 }).limit(Math.min(500, +query.limit || 200)).lean();
  // Pay inside audit entries stays sealed: the log says that pay changed, never the figures.
  return rows.map(r => ({ ...r, before: hidePay(r.before), after: hidePay(r.after) }));
}
function hidePay(x) {
  if (!x || typeof x !== 'object') return x;
  const o = Object.assign({}, x);
  if (o.pay) o.pay = 'changed (sealed)';
  if (o.values?.incomeTax) o.values = { ...o.values };
  return o;
}

module.exports = { state, payRows, submit, approve, sendBack, close, reopen, payslipPdf, registerPdf, registerCsv, journal, journalCsv, erpMapping, saveErpMapping, postToErp, emailPayslips, emailLog, exportCsv, auditLog };
