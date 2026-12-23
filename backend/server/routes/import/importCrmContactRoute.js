const { Router } = require('express');
const { uploadTempFile } = require('../../middleware/uploadImageMiddleware');
const authController = require('../../controller/user/authController');
const { requireCrmAccess, requireCrmRole } = require('../../middleware/crmAccess');
const ctrl = require('../../controller/import/crmContactImportController');

// Reservia CRM Contacts tab (Developer Request, 22 Dec 2026, section 4: "Only admins can bulk
// import or delete contacts") - mirrors routes/import/importCrmLeadRoute.js's own admin-only gate
// exactly. uploadTempFile already accepts .csv/.xls/.xlsx (middleware/uploadImageMiddleware.js's
// own fileFilter) - no change needed there for the Contacts import to support both formats.
const router = Router();

router.use(authController.protect, requireCrmAccess, requireCrmRole('admin', 'md'));

router.get('/sample', ctrl.sampleCrmContacts);
// Gap-fill (23 Dec 2026): an additional .xlsx template (real dropdowns, live category/governorate/
// lead-source lists) alongside the .csv one above - see crmContactImportController.js's own comment.
router.get('/sample.xlsx', ctrl.sampleCrmContactsXlsx);
router.get('/format-guide', ctrl.formatGuide);
router.get('/history', ctrl.importHistory);
router.post('/parse', uploadTempFile('file'), ctrl.parseCrmContacts);
router.post('/preview', uploadTempFile('file'), ctrl.previewCrmContacts);
router.post('/commit', uploadTempFile('file'), ctrl.commitCrmContacts);

module.exports = router;
