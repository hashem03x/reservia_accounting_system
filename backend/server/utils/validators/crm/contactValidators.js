const { check } = require('express-validator');
const validatorMiddleware = require('../../../middleware/validatorMiddleware');
const { CONTACT_LEAD_SOURCES } = require('../../crm/contactConstants');
const { GOVERNORATE_NAMES_EN } = require('../../crm/constants');

// Reservia CRM Contacts tab - route-level checks (defense in depth, same two-layer convention as
// utils/validators/crm/leadValidators.js: a quick, HTTP-shaped check here, the real business rules
// - name required, phone/email format, company/category/region resolution - in
// services/crm/contactService.js#prepareFields, which both the route and the import pipeline share).

exports.createContactValidator = [
  check('nameEn').optional({ nullable: true }).isString().trim().isLength({ max: 150 }),
  check('nameAr').optional({ nullable: true }).isString().trim().isLength({ max: 150 }),
  check('jobTitle').optional({ nullable: true }).isString().trim().isLength({ max: 150 }),
  check('companyName').optional({ nullable: true }).isString().trim().isLength({ max: 200 }),
  check('category').optional({ nullable: true }).isString().trim(),
  check('mobile').optional({ nullable: true }).isString().trim(),
  check('officePhone').optional({ nullable: true }).isString().trim().isLength({ max: 40 }),
  check('email').optional({ nullable: true, checkFalsy: true }).isEmail().withMessage('Enter a valid email address.').isLength({ max: 200 }),
  check('website').optional({ nullable: true }).isString().trim().isLength({ max: 300 }),
  check('linkedin').optional({ nullable: true }).isString().trim().isLength({ max: 300 }),
  check('city').optional({ nullable: true }).isString().trim().isLength({ max: 100 }),
  check('governorate').optional({ nullable: true, checkFalsy: true }).isIn(GOVERNORATE_NAMES_EN).withMessage('Choose a governorate from the list.'),
  check('leadSource').optional({ nullable: true, checkFalsy: true }).isIn(CONTACT_LEAD_SOURCES).withMessage(`Lead source must be one of: ${CONTACT_LEAD_SOURCES.join(', ')}.`),
  check('owner').optional({ nullable: true }).isMongoId().withMessage('Invalid owner id'),
  check('notes').optional({ nullable: true }).isString().isLength({ max: 5000 }),
  validatorMiddleware,
];

exports.updateContactValidator = [check('id').isMongoId().withMessage('Invalid contact id'), ...exports.createContactValidator.slice(0, -1), validatorMiddleware];

exports.contactIdValidator = [check('id').isMongoId().withMessage('Invalid contact id'), validatorMiddleware];

exports.archiveContactValidator = [
  check('id').isMongoId().withMessage('Invalid contact id'),
  check('reason').trim().notEmpty().withMessage('A reason is required to delete/archive a contact.').isLength({ max: 300 }),
  validatorMiddleware,
];

exports.createCategoryValidator = [
  check('labelEn').trim().notEmpty().withMessage('A category name (English) is required.').isLength({ max: 100 }),
  check('labelAr').optional({ nullable: true }).isString().trim().isLength({ max: 100 }),
  validatorMiddleware,
];

exports.updateCategoryValidator = [
  check('id').isMongoId().withMessage('Invalid category id'),
  check('labelEn').optional({ nullable: true }).isString().trim().isLength({ max: 100 }),
  check('labelAr').optional({ nullable: true }).isString().trim().isLength({ max: 100 }),
  check('active').optional({ nullable: true }).isBoolean(),
  check('order').optional({ nullable: true }).isInt(),
  validatorMiddleware,
];

exports.createLeadFromContactValidator = [
  check('id').isMongoId().withMessage('Invalid contact id'),
  check('channel').optional({ nullable: true }).isString(),
  check('source').optional({ nullable: true }).isString(),
  validatorMiddleware,
];
