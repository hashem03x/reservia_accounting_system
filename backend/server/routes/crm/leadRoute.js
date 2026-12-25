const express = require('express');
const authController = require('../../controller/user/authController');
const { requireCrmAccess, requireCrmRole } = require('../../middleware/crmAccess');
const leadController = require('../../controller/crm/leadController');
const {
  createLeadValidator,
  leadIdValidator,
  archiveLeadValidator,
  changeStageValidator,
  reassignLeadValidator,
  updateLeadDetailsValidator,
  recordActivityValidator,
  addCommentValidator,
  sizeSuggestionValidator,
} = require('../../utils/validators/crm/leadValidators');
const leadAttachmentRoute = require('./leadAttachmentRoute');
const categoryRegistry = require('../../utils/commercial/categoryRegistry');

const router = express.Router();

// GET /crm/leads/export-cron - the weekly Marketing Dashboard export (Developer Brief), for an
// external scheduler (Vercel Cron) rather than a logged-in user - same CRON_SECRET bearer-token
// pattern as backup.controller.js#cronBackup. Registered BEFORE the protect/requireCrmAccess gate
// below so it is never subject to it; it has its own, equally strict check.
router.get('/export-cron', leadController.exportLeadsCron);

// Central Business Portal SSO (docs section "Central Business Portal"): the SAME JWT session as
// the rest of the app - authController.protect loads the real user and its systemMemberships from
// the database on every request; requireCrmAccess then checks THAT, never anything the client
// sent. "Hiding a menu item is not authorization" - this is the actual server-side gate the
// frontend's SystemGuard/RoleGuard merely reflects in the UI.
router.use(authController.protect, requireCrmAccess);
// The validators and filters below read the category settings (DE-CR-CAT-01 C-02).
router.use((req, res, next) => categoryRegistry.load().then(() => next(), next));

// Registered before '/:id' so it is never matched as an id.
router.get('/pipeline', leadController.getPipelineSummary);
router.get('/categories', leadController.getCategories);
// Go-live section 5.5: CSV export = Admin for md/admin/bdm only - everyone else = None.
// 30 Nov 2026 (B2): the Marketing Coordinator has the BDM's CRM rights.
router.get('/export', requireCrmRole('md', 'admin', 'bdm', 'marketing'), leadController.exportLeads);

// Go-live Developer Pack section 5.5: Leads create/edit/import = md, admin (MD), bdm,
// commercial_director (S&C Director), marketing. Sales/Technical Engineers (sales_viewer) and
// technical can view but never create or import a lead.
const CRM_LEAD_WRITE_ROLES = ['md', 'admin', 'sales', 'bdm', 'commercial_director', 'marketing'];

// Developer Note Rev 01, L3: the New Lead form's size helper - a suggestion only, nothing is saved.
router.post('/size-suggestion', sizeSuggestionValidator, leadController.suggestLeadSize);
// Developer Note Rev 01, M3: an O&M lead links to an EXISTING customer (name, phone or customer number) and its projects.
router.get('/customer-search', leadController.searchCustomersWithProjects);

router.route('/').get(leadController.getLeads).post(requireCrmRole(...CRM_LEAD_WRITE_ROLES), createLeadValidator, leadController.createLead);

router.get('/:id', leadIdValidator, leadController.getLeadById);
// 30 Nov 2026 (B2): lead-scoped routes check the caller may see (Technical: assigned task only) or edit
// (Sales: leads they handle only) THIS lead - leadController.leadAccess.
router.patch('/:id', requireCrmRole(...CRM_LEAD_WRITE_ROLES), updateLeadDetailsValidator, leadController.leadAccess('edit'), leadController.updateLeadDetails);
router.patch('/:id/stage', changeStageValidator, leadController.changeStage);
// Go-live section 5.5: Assign/change owner = md/admin/bdm (Admin), commercial_director/marketing
// (Edit) - sales_viewer and technical never reassign ownership.
router.patch('/:id/owner', requireCrmRole('admin', 'md', 'bdm', 'commercial_director', 'marketing'), reassignLeadValidator, leadController.reassignLead);
router.patch('/:id/technical-assignee', requireCrmRole('admin', 'md', 'bdm', 'commercial_director', 'marketing'), leadIdValidator, leadController.assignTechnical);
router.post('/:id/activities', recordActivityValidator, leadController.leadAccess('edit'), leadController.recordActivity);
// Developer Note Rev 01, L1: a comment (internal, up to 1,000 characters) on the lead's timeline.
router.post('/:id/comments', addCommentValidator, leadController.leadAccess('edit'), leadController.addComment);
// QA finding B5 - CRM -> Commercial handoff: retry a failed sync (or re-send the identifiers), and
// the per-lead sync history. Any CRM role that can move the lead's stage may retry its sync.
router.post('/:id/commercial-sync', leadIdValidator, leadController.leadAccess('edit'), leadController.retryCommercialSync);
router.get('/:id/commercial-sync', leadIdValidator, leadController.leadAccess('view'), leadController.getCommercialSyncLog);
// File upload (acceptance report section 7) - a lead's attached documents (e.g. an electricity
// bill), stored the same private-GridFS way every other attachment in this ERP already is.
router.use('/:leadId/attachments', leadController.leadAccess('view'), leadAttachmentRoute);
// Acceptance report finding 7 + Change Request 1, Feature 6: "Add a delete or archive action for
// the MD only" / "require a reason". Go-live section 5.5 extends Archive/delete = Admin to BDM
// too - S&C Director/Marketing/Sales/Technical stay at None.
router.patch('/:id/archive', requireCrmRole('md', 'bdm', 'marketing'), archiveLeadValidator, leadController.archiveLead);
router.patch('/:id/restore', requireCrmRole('md', 'bdm', 'marketing'), leadIdValidator, leadController.restoreLead);

module.exports = router;
