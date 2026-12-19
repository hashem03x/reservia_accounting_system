const express = require('express');
const authController = require('../../controller/user/authController');
const { receiveFiles } = require('../../controller/attachmentController');
const c = require('../../controller/workflow/workflowController');

// /api/v1/workflow - configurable multi-stage workflows (services/workflow/*). These routes check that
// the caller is signed in to the ERP (and an administrator for the settings); who may do what to a
// document is decided per document, per stage and per action in services/workflow/workflowAccess.js.
const router = express.Router();
router.use(authController.protect, c.requireErp);

// Settings
router.get('/modules', c.requireAdmin, c.listModules);
router.get('/users', c.requireAdmin, c.assignableUsers);
router.post('/definitions', c.requireAdmin, c.createDefinition);
router.route('/definitions/:id').get(c.requireAdmin, c.getDefinition).patch(c.requireAdmin, c.updateDefinition).delete(c.requireAdmin, c.deleteDefinition);
router.post('/definitions/:id/activate', c.requireAdmin, c.activateDefinition);
router.post('/definitions/:id/deactivate', c.requireAdmin, c.deactivateDefinition);
router.post('/definitions/:id/migrate', c.requireAdmin, c.migrate);

// Documents
router.get('/entry', c.entryPoints);
router.get('/summary', c.summary);
router.get('/by-document/:module/:documentId', c.byDocument);
router.post('/adopt', c.adopt);
router.route('/instances').get(c.list).post(c.start);
router.get('/instances/:id', c.detail);
router.get('/instances/:id/history', c.history);
router.post('/instances/:id/actions/:action', c.act);
router.route('/instances/:id/attachments').get(c.listAttachments).post(c.guardEditable, receiveFiles, c.uploadAttachments);
router.get('/instances/:id/attachments/:attachmentId/download', c.downloadAttachment);
router.delete('/instances/:id/attachments/:attachmentId', c.deleteAttachment);

module.exports = router;
