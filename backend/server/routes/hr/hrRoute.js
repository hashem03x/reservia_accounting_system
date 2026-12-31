const express = require('express');
const authController = require('../../controller/user/authController');
const { requireHrAccess } = require('../../middleware/hrAccess');
const c = require('../../controller/hr/hrController');
const { CHUNK_MAX_BYTES } = require('../../services/files/stagedUploadService');

// Reservia HR Portal API (HR Portal Developer Spec). Every route needs a portal login and an active HR
// membership with one of the spec's roles; each action's role is checked in the services.
const router = express.Router();
router.use(authController.protect, requireHrAccess);

router.get('/state', c.state);
router.post('/settings', c.saveSettings);
router.get('/settings/history', c.settingsHistory);
router.post('/settings/tax-preview', c.taxPreview);
router.get('/audit', c.audit);
router.get('/logins', c.logins);

router.post('/employees', c.createEmployee);
router.route('/employees/:id').patch(c.updateEmployee).delete(c.deleteEmployee);
router.put('/employees/:id/documents/:k', c.saveDocument);
router.put('/employees/:id/exit', c.saveExit);

router.post('/attendance/day', c.saveDay);
router.put('/attendance/:empId/:month', c.saveDays);
router.post('/attendance/:empId/:month/fill', c.fillBlanks);
router.post('/attendance/bulk-fill', c.bulkMarkPresent);
router.post('/timesheets/:empId/:month/approve', c.approveTimesheet);
router.post('/timesheets/:empId/:month/reopen', c.reopenTimesheet);

router.post('/visits', c.saveVisit);
router.route('/visits/:id').patch(c.saveVisit).delete(c.deleteVisit);
router.post('/expenses', c.saveExpense);
router.route('/expenses/:id').patch(c.saveExpense).delete(c.deleteExpense);
router.post('/expenses/:id/decide', c.decideExpense);
// Go-live F10: real receipt files (replaces the old tickbox) - self-service-or-md/hr gate lives
// in services/hr/hrService.js#uploadExpenseReceipt (C.assertCanActOnEmployee), not here.
router.get('/expenses/:id/receipts', c.listExpenseReceipts);
router.post('/expenses/:id/receipts', c.receiveReceiptFiles, c.uploadExpenseReceipt);
router.get('/expenses/receipts/:attachmentId/download', c.downloadExpenseReceipt);
// Documents on HR records - every list/download is ownership-checked in services/hr/hrService.js.
router.get('/files/download/:attachmentId', c.downloadFile);
// Replace / remove one document (before the generic POST below, which would otherwise match it).
router.post('/files/:attachmentId/replace', c.receiveReceiptFiles, c.replaceFile);
router.delete('/files/:attachmentId', c.deleteFile);
router.get('/files/:kind/:id', c.listFiles);
router.post('/files/:kind/:id', c.receiveReceiptFiles, c.uploadFiles);
// Staged (chunked) uploads - each chunk under the hosting request-size limit (Vercel ~4.5 MB).
router.post('/uploads', c.startUpload);
router.put('/uploads/:uploadId/chunks/:index', express.raw({ type: 'application/octet-stream', limit: Math.ceil(CHUNK_MAX_BYTES) + 1024 }), c.putUploadChunk);
router.delete('/uploads/:uploadId', c.cancelUpload);
router.get('/attendance/:empId/:month/files', c.listAttendanceFiles);
router.post('/attendance/:empId/:month/files', c.receiveReceiptFiles, c.uploadAttendanceFiles);
router.post('/forms', c.saveForm);
router.route('/forms/:id').patch(c.saveForm).delete(c.deleteForm);
router.post('/forms/:id/decide', c.decideForm);
router.get('/sheets/:ft', c.formPdf);

router.put('/targets/:empId/:month', c.setTarget);
router.post('/adjustments', c.addAdjustment);
router.route('/adjustments/:id').patch(c.updateAdjustment).delete(c.deleteAdjustment);

router.post('/records/:kind', c.saveRecord);
router.route('/records/:kind/:id').patch(c.saveRecord).delete(c.deleteRecord);
router.post('/candidates/:id/hire', c.hireCandidate);
router.route('/example').post(c.loadExample).delete(c.removeExample);

router.post('/payroll/:month/submit', c.submit);
router.post('/payroll/:month/approve', c.approve);
router.post('/payroll/:month/send-back', c.sendBack);
router.post('/payroll/:month/close', c.close);
router.post('/payroll/:month/reopen', c.reopen);
router.post('/payroll/:month/erp', c.postErp);
router.route('/erp/mapping').get(c.erpMapping).put(c.saveErpMapping);
router.post('/payroll/:month/email', c.email);
router.get('/payroll/:month/email-log', c.emailLog);
router.get('/payroll/:month/payslips/:empId.pdf', c.payslipPdf);
router.get('/payroll/:month/register.pdf', c.registerPdf);
router.get('/payroll/:month/register.csv', c.registerCsv);
router.get('/payroll/:month/journal.json', c.journalJson);
router.get('/payroll/:month/journal.csv', c.journalCsv);
router.post('/budgets', c.setBudget);
router.get('/budgets/history', c.budgetHistory);
router.get('/budgets/company', c.companyBudget);
router.get('/budgets/departments', c.departmentBudgets);
router.get('/budgets/departments/:department', c.departmentBudget);
router.get('/budgets/employees/:id', c.employeeBudgetImpact);
router.get('/reports/employees', c.employeeReport);
router.get('/reports/employees.csv', c.employeeReportCsv);
router.get('/exports/:kind.csv', c.exportCsv);

module.exports = router;
