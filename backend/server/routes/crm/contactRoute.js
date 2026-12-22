const express = require('express');
const authController = require('../../controller/user/authController');
const { requireCrmAccess, requireCrmRole } = require('../../middleware/crmAccess');
const contactController = require('../../controller/crm/contactController');
const {
  createContactValidator,
  updateContactValidator,
  contactIdValidator,
  archiveContactValidator,
  createCategoryValidator,
  updateCategoryValidator,
  createLeadFromContactValidator,
} = require('../../utils/validators/crm/contactValidators');

const router = express.Router();

router.use(authController.protect, requireCrmAccess);

// Developer Request (22 Dec 2026), section 4 - "Only admins can bulk import or delete contacts":
// its own narrow gate, separate from normal create/edit. CRM_CONTACT_WRITE_ROLES mirrors
// routes/crm/leadRoute.js's own CRM_LEAD_WRITE_ROLES exactly - Contacts are reached by the same
// CRM roles Leads already are, so this reads as a natural extension of the existing CRM, not a new
// permission model.
const CRM_CONTACT_WRITE_ROLES = ['md', 'admin', 'sales', 'bdm', 'commercial_director', 'marketing'];
const CRM_CONTACT_ADMIN_ROLES = ['md', 'admin'];

// Registered before '/:id' so neither is ever matched as a contact id.
router.get('/categories', contactController.listCategories);
router.post('/categories', requireCrmRole(...CRM_CONTACT_ADMIN_ROLES), createCategoryValidator, contactController.createCategory);
router.patch('/categories/:id', requireCrmRole(...CRM_CONTACT_ADMIN_ROLES), updateCategoryValidator, contactController.updateCategory);

router.get('/companies/search', contactController.searchCompanies);

// request section 2: "Export the current view to Excel" - any role that can view contacts and
// already exports leads (mirrors leadRoute.js's own export gate) may export contacts too.
router.get('/export', requireCrmRole('md', 'admin', 'bdm', 'marketing'), contactController.exportContacts);

router
  .route('/')
  .get(contactController.getContacts)
  .post(requireCrmRole(...CRM_CONTACT_WRITE_ROLES), createContactValidator, contactController.createContact);

router.get('/:id', contactIdValidator, contactController.getContactById);
router.patch('/:id', requireCrmRole(...CRM_CONTACT_WRITE_ROLES), updateContactValidator, contactController.updateContact);
router.patch('/:id/archive', requireCrmRole(...CRM_CONTACT_ADMIN_ROLES), archiveContactValidator, contactController.archiveContact);
router.patch('/:id/restore', requireCrmRole(...CRM_CONTACT_ADMIN_ROLES), contactIdValidator, contactController.restoreContact);
// request section 4: "A new lead or deal can be created straight from a contact."
router.post('/:id/create-lead', requireCrmRole(...CRM_CONTACT_WRITE_ROLES), createLeadFromContactValidator, contactController.createLeadFromContact);
router.post('/:id/create-deal', requireCrmRole(...CRM_CONTACT_WRITE_ROLES), createLeadFromContactValidator, contactController.createDealFromContact);

module.exports = router;
