const asyncHandler = require('express-async-handler');
const ApiError = require('../../utils/apiError');
const apiResponse = require('../../utils/apiResponse');
const svc = require('../../services/hr/hrService');
const pay = require('../../services/hr/hrPayrollService');
const C = require('../../services/hr/hrCore');
const pdf = require('../../services/hr/hrPdf');
const P = require('../../services/hr/payrollEngine');
const M = require('../../models/hr/hrModels');
const budget = require('../../services/hr/hrBudgetService');

// Reservia HR Portal - thin HTTP layer. Role checks live in the services, from req.hrRole (the
// DB-loaded HR membership, middleware/hrAccess.js); nothing here trusts the client for permissions.

const ctx = req => ({ user: req.user, role: req.hrRole });
const ok = (res, msg, data, code = 200) => res.status(code).json(apiResponse(msg, true, data));
const month = req => C.assertMonth(req.params.month || req.query.month || C.todayCairo().slice(0, 7));

const csvq = v => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
function sendCsv(res, name, rows) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(`﻿${rows.map(r => r.map(csvq).join(',')).join('\n')}`);
}
function sendPdf(res, { buffer, name }) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${name}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(buffer);
}

exports.state = asyncHandler(async (req, res) => ok(res, 'HR month', await pay.state(month(req), ctx(req), { withHistory: req.query.history === '1' })));

exports.saveSettings = asyncHandler(async (req, res) => {
  const b = req.body || {};
  const doc = await C.saveSettings(b.values || {}, b.effectiveMonth || C.todayCairo().slice(0, 7), ctx(req), b.note);
  ok(res, 'Settings saved', doc.global ? { global: true } : { effectiveMonth: doc.effectiveMonth });
});
exports.settingsHistory = asyncHandler(async (req, res) => {
  C.assertRole(ctx(req), ['md', 'hr', 'finance'], 'see the settings history');
  ok(res, 'Settings history', await M.HrSettings.find({}, { values: 0 }).sort({ createdAt: -1 }).limit(100).lean());
});

/**
 * HR Income Tax Overhaul (8 Dec 2026): preview a CANDIDATE income tax configuration (not yet
 * saved) against one or more sample annual incomes. Read-only, no payroll side effects - runs the
 * exact same validation (C.validateSettings) and the exact same calculation (P.incomeTaxDetail)
 * the real save/payroll paths use, so a preview can never show a different number than payroll
 * would actually charge. Open to any authenticated HR portal role: `cfg` (including incomeTax)
 * is already returned to every role via GET /hr/state, so previewing it is no more exposure than
 * what viewers already see.
 */
exports.taxPreview = asyncHandler(async (req, res) => {
  const b = req.body || {};
  const clean = C.validateSettings({ incomeTax: b.incomeTax || P.DEFAULTS.incomeTax });
  const incomes = Array.isArray(b.incomes) ? b.incomes : [b.income];
  const results = incomes.map(x => P.incomeTaxDetail(C.num(x, 'Sample annual income', { min: 0, max: 1e9, optional: false }), clean.incomeTax));
  ok(res, 'Income tax preview', results);
});

/** Portal logins with an active HR membership (to link a line manager to their employee record). MD and HR only. */
exports.logins = asyncHandler(async (req, res) => {
  C.assertRole(ctx(req), ['md', 'hr'], 'list HR logins');
  const users = await require('mongoose').model('User').find({ systemMemberships: { $elemMatch: { system: 'HR', isActive: true } } }, { name: 1, email: 1, systemMemberships: 1 }).lean();
  ok(res, 'HR logins', users.map(u => ({ _id: String(u._id), name: u.name, email: u.email, role: (u.systemMemberships.find(m => m.system === 'HR') || {}).role })));
});

exports.createEmployee = asyncHandler(async (req, res) => ok(res, 'Employee added', await svc.createEmployee(req.body || {}, ctx(req)), 201));
exports.updateEmployee = asyncHandler(async (req, res) => ok(res, 'Employee saved', await svc.updateEmployee(req.params.id, req.body || {}, ctx(req))));
exports.deleteEmployee = asyncHandler(async (req, res) => ok(res, 'Employee deleted', await svc.deleteEmployee(req.params.id, ctx(req))));
exports.saveDocument = asyncHandler(async (req, res) => ok(res, 'Document saved', await svc.saveDocument(req.params.id, req.params.k, req.body || {}, ctx(req))));
exports.saveExit = asyncHandler(async (req, res) => ok(res, 'Exit checklist saved', await svc.saveExit(req.params.id, req.body || {}, ctx(req))));

exports.saveDay = asyncHandler(async (req, res) => ok(res, 'Day saved', await svc.saveDay(req.body?.date, req.body?.rows, ctx(req))));
exports.saveDays = asyncHandler(async (req, res) => ok(res, 'Timesheet saved', (await svc.saveTimesheetDays(req.params.empId, req.params.month, req.body?.days, ctx(req))) && true));
exports.fillBlanks = asyncHandler(async (req, res) => ok(res, 'Blank working days marked present', await svc.fillBlanks(req.params.empId, req.params.month, ctx(req))));
exports.bulkMarkPresent = asyncHandler(async (req, res) => ok(res, 'Blank working days marked present', await svc.bulkMarkPresent(req.body?.employeeIds, req.body?.from, req.body?.to, ctx(req))));
exports.approveTimesheet = asyncHandler(async (req, res) => ok(res, 'Timesheet approved', await svc.approveTimesheet(req.params.empId, req.params.month, ctx(req))));
exports.reopenTimesheet = asyncHandler(async (req, res) => ok(res, 'Timesheet reopened', await svc.reopenTimesheet(req.params.empId, req.params.month, req.body?.reason, ctx(req))));

exports.saveVisit = asyncHandler(async (req, res) => ok(res, 'Visit saved', await svc.saveVisit(req.params.id, req.body || {}, ctx(req))));
exports.deleteVisit = asyncHandler(async (req, res) => ok(res, 'Visit deleted', await svc.deleteVisit(req.params.id, ctx(req))));
exports.saveExpense = asyncHandler(async (req, res) => ok(res, 'Claim saved', await svc.saveExpense(req.params.id, req.body || {}, ctx(req))));
exports.decideExpense = asyncHandler(async (req, res) => ok(res, 'Claim decided', await svc.decideExpense(req.params.id, req.body || {}, ctx(req))));

// Go-live F10: a real receipt file (replaces the old tickbox) - reuses services/files/
// attachmentService.js wholesale, same as CRM lead attachments (controller/crm/
// leadAttachmentController.js), just with the HR self-service-or-md/hr gate instead of a CRM role.
const multer = require('multer');
const attachmentService = require('../../services/files/attachmentService');
const { setFileHeaders } = require('../../utils/contentDisposition');
const { decodeUploadName } = require('../../utils/uploadFileName');
const staged = require('../../services/files/stagedUploadService');

exports.receiveReceiptFiles = (req, res, next) => {
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: attachmentService.maxBytes(), files: attachmentService.maxFiles(), fields: 10 } }).array(
    'files',
    attachmentService.maxFiles()
  );
  upload(req, res, err => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') return next(new ApiError(`The file is larger than the ${Math.round((attachmentService.maxBytes() / 1048576) * 10) / 10} MB limit.`, 413));
      if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE')
        return next(new ApiError(`Attach at most ${attachmentService.maxFiles()} files at a time, in the "files" field.`, 400));
    }
    return next(new ApiError('The upload could not be read.', 400));
  });
};

exports.uploadExpenseReceipt = asyncHandler(async (req, res) => {
  const files = (req.files || []).map(f => ({ ...f, originalname: decodeUploadName(f.originalname) }));
  const result = await svc.uploadExpenseReceipt(req.params.id, files, ctx(req));
  res.status(201).json(apiResponse('Receipt uploaded', true, result));
});

// Every list / download checks that the caller may see the employee the record belongs to
// (services/hr/hrService.js) - these two used to answer ANY HR member for ANY claim's receipts.
exports.listExpenseReceipts = asyncHandler(async (req, res) => {
  res.status(200).json(apiResponse('Receipts retrieved', true, await svc.listRecordFiles('expense', req.params.id, ctx(req))));
});

const sendHrFile = async (req, res) => {
  const attachment = await svc.fileForDownload(req.params.attachmentId, ctx(req));
  const { stream, size } = await attachmentService.openFile(attachment);
  res.setHeader('Cache-Control', 'private, no-store');
  setFileHeaders(res, { fileName: attachment.originalName, contentType: attachment.contentType, size, inline: req.query.inline === '1' || req.query.inline === 'true' });
  stream.on('error', err => (res.headersSent ? res.destroy(err) : res.status(500).json({ success: false, message: 'Could not read the document.' })));
  stream.pipe(res);
};
exports.downloadExpenseReceipt = asyncHandler(sendHrFile);
exports.downloadFile = asyncHandler(sendHrFile);

// Documents on HR records (kind = expense | visit | attendance | form | training | employee | candidate).
// Files arrive as multipart "files" (small files) and/or as staged uploads named in `uploadIds`
// (services/files/stagedUploadService.js - chunks under the hosting request-size limit); the staged
// data is removed only once the files are stored.
const uploadedFiles = req => (req.files || []).map(f => ({ ...f, originalname: decodeUploadName(f.originalname) }));
const parseIds = v => {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string' && v.trim()) {
    try {
      const j = JSON.parse(v);
      return Array.isArray(j) ? j : [v];
    } catch {
      return v.split(',').map(x => x.trim()).filter(Boolean);
    }
  }
  return [];
};
async function withStaged(req, run) {
  const s = await staged.takeAll(parseIds(req.body?.uploadIds), req.user?._id);
  const files = [...uploadedFiles(req), ...s.files];
  if (!files.length) throw new ApiError('Choose at least one file to attach.', 400);
  const result = await run(files);
  await s.done().catch(() => {});
  return result;
}
const categoryOf = req => (req.body?.category !== undefined ? req.body.category : req.query.category);
exports.listFiles = asyncHandler(async (req, res) => ok(res, 'Documents', await svc.listRecordFiles(req.params.kind, req.params.id, ctx(req), req.query.category !== undefined ? { category: req.query.category } : {})));
exports.uploadFiles = asyncHandler(async (req, res) => ok(res, 'Document uploaded', await withStaged(req, files => svc.uploadRecordFiles(req.params.kind, req.params.id, files, ctx(req), { category: categoryOf(req) })), 201));
exports.listAttendanceFiles = asyncHandler(async (req, res) => ok(res, 'Documents', await svc.attendanceMonthFiles(req.params.empId, req.params.month, ctx(req))));
exports.uploadAttendanceFiles = asyncHandler(async (req, res) => ok(res, 'Document uploaded', await withStaged(req, files => svc.attendanceMonthFiles(req.params.empId, req.params.month, ctx(req), { files })), 201));
exports.deleteFile = asyncHandler(async (req, res) => ok(res, 'Document removed', await svc.deleteRecordFile(req.params.attachmentId, ctx(req))));
exports.replaceFile = asyncHandler(async (req, res) => ok(res, 'Document replaced', await withStaged(req, files => {
  if (files.length !== 1) throw new ApiError('Choose exactly one file to replace the document with.', 400);
  return svc.replaceRecordFile(req.params.attachmentId, files[0], ctx(req));
})));
// Staged uploads (the caller's own; they expire after a day if never attached).
exports.startUpload = asyncHandler(async (req, res) => ok(res, 'Upload started', await staged.start({ name: req.body?.name, size: req.body?.size, type: req.body?.type, userId: req.user?._id }), 201));
exports.putUploadChunk = asyncHandler(async (req, res) => ok(res, 'Chunk stored', await staged.putChunk(req.params.uploadId, req.params.index, req.body, req.user?._id)));
exports.cancelUpload = asyncHandler(async (req, res) => ok(res, 'Upload cancelled', await staged.cancel(req.params.uploadId, req.user?._id)));
exports.deleteExpense = asyncHandler(async (req, res) => ok(res, 'Claim deleted', await svc.deleteExpense(req.params.id, ctx(req))));
exports.saveForm = asyncHandler(async (req, res) => ok(res, 'Form saved', await svc.saveForm(req.params.id, req.body || {}, ctx(req))));
exports.decideForm = asyncHandler(async (req, res) => ok(res, 'Form decided', await svc.decideForm(req.params.id, req.body || {}, ctx(req))));
exports.deleteForm = asyncHandler(async (req, res) => ok(res, 'Form deleted', await svc.deleteForm(req.params.id, ctx(req))));
exports.setTarget = asyncHandler(async (req, res) => ok(res, 'Target saved', await svc.setTarget(req.params.empId, req.params.month, req.body?.pct, ctx(req))));
exports.addAdjustment = asyncHandler(async (req, res) => ok(res, 'Adjustment added', await svc.addAdjustment(req.body?.empId, req.body?.month, req.body || {}, ctx(req)), 201));
exports.updateAdjustment = asyncHandler(async (req, res) => ok(res, 'Adjustment saved', await svc.updateAdjustment(req.params.id, req.body || {}, ctx(req))));
exports.deleteAdjustment = asyncHandler(async (req, res) => ok(res, 'Adjustment removed', await svc.deleteAdjustment(req.params.id, ctx(req))));
exports.saveRecord = asyncHandler(async (req, res) => ok(res, 'Saved', await svc.saveSimple(req.params.kind, req.params.id, req.body || {}, ctx(req))));
exports.deleteRecord = asyncHandler(async (req, res) => ok(res, 'Deleted', await svc.deleteSimple(req.params.kind, req.params.id, ctx(req))));
exports.hireCandidate = asyncHandler(async (req, res) => ok(res, 'Employee record created. Complete the pay details.', await svc.hireCandidate(req.params.id, ctx(req)), 201));
exports.loadExample = asyncHandler(async (req, res) => ok(res, 'Example team loaded', await svc.loadExampleTeam(ctx(req)), 201));
exports.removeExample = asyncHandler(async (req, res) => ok(res, 'Example data removed', await svc.removeExampleTeam(ctx(req))));

const flow = fn => asyncHandler(async (req, res) => ok(res, 'Payroll updated', await fn(month(req), req.body || {}, ctx(req))));
exports.submit = flow(pay.submit);
exports.approve = flow(pay.approve);
exports.sendBack = flow(pay.sendBack);
exports.close = flow(pay.close);
exports.reopen = flow(pay.reopen);
// HR > ERP link dropdowns: the month's mapping as real records + the live Chart of Accounts and
// Expense Categories (HR roles reach this without ERP module permissions; PAY_ROLES only).
exports.erpMapping = asyncHandler(async (req, res) => ok(res, 'ERP account mapping', await pay.erpMapping(month(req), ctx(req))));
exports.postErp = asyncHandler(async (req, res) => ok(res, 'ERP post attempted', await pay.postToErp(month(req), req.body || {}, ctx(req))));
exports.saveErpMapping = asyncHandler(async (req, res) => ok(res, 'ERP account mapping saved', await pay.saveErpMapping(req.body || {}, ctx(req))));
exports.email = asyncHandler(async (req, res) => ok(res, 'Payslip emails sent', await pay.emailPayslips(month(req), (req.body?.empIds || []).map(svc.oid), ctx(req))));
exports.emailLog = asyncHandler(async (req, res) => ok(res, 'Email log', await pay.emailLog(month(req), ctx(req))));
exports.payslipPdf = asyncHandler(async (req, res) => sendPdf(res, await pay.payslipPdf(month(req), svc.oid(req.params.empId), ctx(req))));
exports.registerPdf = asyncHandler(async (req, res) => sendPdf(res, await pay.registerPdf(month(req), ctx(req))));
exports.registerCsv = asyncHandler(async (req, res) => sendCsv(res, `reservia_payroll_${month(req)}.csv`, await pay.registerCsv(month(req), ctx(req))));
exports.journalJson = asyncHandler(async (req, res) => {
  const j = await pay.journal(month(req), ctx(req));
  res.setHeader('Content-Disposition', `attachment; filename="reservia_payroll_journal_${month(req)}.json"`);
  res.setHeader('Cache-Control', 'no-store');
  res.json(j);
});
exports.journalCsv = asyncHandler(async (req, res) => sendCsv(res, `reservia_payroll_journal_${month(req)}.csv`, await pay.journalCsv(month(req), ctx(req))));
// Employee payroll report (1 Dec 2026): per-employee payroll history with filters, and its CSV.
exports.employeeReport = asyncHandler(async (req, res) => ok(res, 'Employee payroll report', await require('../../services/hr/hrEmployeeReportService').employeeReport(req.query || {}, ctx(req))));
exports.employeeReportCsv = asyncHandler(async (req, res) => {
  const { rows, name } = await require('../../services/hr/hrEmployeeReportService').employeeReportCsv(req.query || {}, ctx(req));
  sendCsv(res, name, rows);
});
exports.exportCsv = asyncHandler(async (req, res) => sendCsv(res, `reservia_${req.params.kind}_${C.todayCairo()}.csv`, await pay.exportCsv(req.params.kind, req.query.month, ctx(req))));
exports.audit = asyncHandler(async (req, res) => ok(res, 'Audit log', await pay.auditLog(req.query || {}, ctx(req))));

/** Forms HR-F01 to F06 and the belongings sheet as PDF: by form id, visit id (F04) or employee (F05, F06, belongings); `blank=1` for an empty copy. */
exports.formPdf = asyncHandler(async (req, res) => {
  const c = ctx(req);
  const ft = req.params.ft;
  if (!pdf.FORM_TITLES[ft]) throw new ApiError('Unknown form.', 404);
  const blank = req.query.blank === '1';
  const L = await C.loadMonth(C.todayCairo().slice(0, 7));
  const cfg = L.engine.cfg;
  let f = {};
  let empId = req.query.empId || null;
  if (!blank && ['leave', 'ot', 'visit'].includes(ft) && req.query.id) {
    f = await M.HrForm.findById(svc.oid(req.query.id)).lean();
    if (!f) throw new ApiError('Form not found.', 404);
    empId = String(f.employee);
  }
  if (!blank && ft === 'report' && req.query.id) {
    const v = await M.HrVisit.findById(svc.oid(req.query.id)).lean();
    if (!v) throw new ApiError('Visit not found.', 404);
    f = v;
    empId = String(v.employee);
  }
  if (!blank && empId) await C.assertCanDecideFor(c, empId);
  else C.assertRole(c, ['md', 'hr', 'manager'], 'print forms');
  const emp = !blank && empId ? L.engine.empById(String(empId)) : null;
  if (!blank && ['hire', 'exit', 'belongings'].includes(ft) && !emp) throw new ApiError('Choose an employee.', 400);
  const raw = emp ? await M.HrEmployee.findById(emp.id).lean() : null;
  if (ft === 'exit' && raw?.exit) f = { last: raw.exit.last, reason: raw.exit.reason, steps: C.docsObj(raw.exit.steps) };
  const SL = { ok: 'Received', soon: 'Expiring', exp: 'Expired', miss: 'Missing', na: 'n/a' };
  const files = emp ? (await svc.employeeDocumentFiles({ ...c, role: 'md' }))[emp.id] || {} : {};
  const fileCell = d => (files[`doc:${d.k}`] ? `Uploaded (${files[`doc:${d.k}`]} file${files[`doc:${d.k}`] > 1 ? 's' : ''})` : emp.docs?.[d.k]?.loc ? `Legacy note: ${emp.docs[d.k].loc}` : '');
  const docRows = P.DOCS.map(d => [d.n, emp ? SL[L.engine.docSt(emp, d)] : '', emp ? fileCell(d) : '']);
  const assets = ft === 'belongings' && emp ? await M.HrAsset.find({ employee: emp.id }).lean() : [];
  const leaveUsed = ft === 'leave' && emp && f.from ? L.engine.leaveUsed(emp.id, String(f.from).slice(0, 4)) : '';
  const buffer = await pdf.formSheet(ft, { f, emp, blank, cfg, docRows, assets, leaveUsed });
  sendPdf(res, { buffer, name: `${pdf.FORM_TITLES[ft][0]}_${emp ? emp.code : 'blank'}.pdf` });
});

/* ---------- salary budgets (HR Salary & Budget Overhaul, 6 Dec 2026, Part 2) ---------- */
exports.setBudget = asyncHandler(async (req, res) => {
  const b = req.body || {};
  ok(res, 'Budget saved', await budget.setBudget({ scope: b.scope, department: b.department, year: b.year, annualAmount: b.annualAmount, note: b.note }, ctx(req)));
});
exports.budgetHistory = asyncHandler(async (req, res) =>
  ok(res, 'Budget history', await budget.budgetHistory(req.query.scope, req.query.department || null, req.query.year, ctx(req)))
);
exports.companyBudget = asyncHandler(async (req, res) => ok(res, 'Company salary budget', await budget.companyBudgetSummary(req.query.year, ctx(req), { uptoMonth: req.query.uptoMonth })));
exports.departmentBudgets = asyncHandler(async (req, res) => ok(res, 'Department salary budgets', await budget.allDepartmentsSummary(req.query.year, ctx(req), { uptoMonth: req.query.uptoMonth })));
exports.departmentBudget = asyncHandler(async (req, res) =>
  ok(res, 'Department salary budget', await budget.departmentBudgetSummary(req.params.department, req.query.year, ctx(req), { uptoMonth: req.query.uptoMonth }))
);
exports.employeeBudgetImpact = asyncHandler(async (req, res) => ok(res, 'Employee employment cost', await budget.employeeBudgetImpact(req.params.id, month(req), ctx(req))));
