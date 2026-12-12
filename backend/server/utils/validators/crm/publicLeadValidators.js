const { check } = require('express-validator');
const validatorMiddleware = require('../../../middleware/validatorMiddleware');
const { normalizeEgyptianPhone } = require('../../crm/phone');

// Reservia CRM - validation for the PUBLIC website lead-intake endpoint
// (routes/crm/publicLeadRoute.js). Deliberately its OWN validator, not createLeadValidator
// (utils/validators/crm/leadValidators.js) - that one validates the CRM's own enums
// (segment/channel); this one validates what the WEBSITE actually sends (its own Segment type,
// 'contact_form'|'landing_form'), which services/crm/publicLeadIntakeService.js then maps.
//
// The honeypot field (`website`) is intentionally NOT validated/rejected here - a non-empty value
// is a signal the intake SERVICE acts on (silently skip), not a validation error (which would
// reveal the detection to whatever is submitting it).

const WEBSITE_SEGMENTS = ['villas', 'compounds', 'agriculture', 'industrial', 'service', 'general', 'calc'];
// 'estimator_form': the Deal-Engine-backed public estimator's "Request a Detailed Quotation" step
// (Reservia_Website /estimate-your-project) - maps to the existing 'web_form' channel below
// (services/crm/publicLeadIntakeService.js), never a new CRM channel.
const WEBSITE_SOURCES = ['contact_form', 'landing_form', 'estimator_form'];
const { PARAM_KEYS: ATTRIBUTION_PARAM_KEYS } = require('../../crm/attribution');

exports.publicLeadValidators = [
  check('name').trim().notEmpty().withMessage('Name is required.').isLength({ max: 150 }),
  check('phone')
    .trim()
    .notEmpty()
    .withMessage('Phone is required.')
    .custom(value => {
      if (!normalizeEgyptianPhone(value)) throw new Error('Enter a valid Egyptian phone number.');
      return true;
    }),
  check('segment').trim().notEmpty().withMessage('Segment is required.').isIn(WEBSITE_SEGMENTS),
  check('source').trim().notEmpty().withMessage('Source is required.').isIn(WEBSITE_SOURCES),
  check('governorate').optional({ nullable: true }).isString().trim().isLength({ max: 100 }),
  // Lead model already has an `email` field (models/crm/leadModel.js) - never wired from the
  // website until the estimator's quotation-request step needed it (spec 3.6: "Email address").
  check('email').optional({ nullable: true }).isEmail().withMessage('Enter a valid email address.').isLength({ max: 200 }),
  check('message').optional({ nullable: true }).isString().trim().isLength({ max: 2000 }),
  check('siteInput').optional({ nullable: true }).isFloat({ min: 0, max: 1_000_000 }),
  check('pageUrl').optional({ nullable: true }).isString().trim().isLength({ max: 300 }),
  // Change Request 1, Feature 1: document.referrer at first touch - only used to tell Organic
  // (arrived via a search engine) from Direct (no referrer) when there is no UTM at all.
  check('referrer').optional({ nullable: true }).isString().trim().isLength({ max: 300 }),
  check('lang').optional({ nullable: true }).isString().trim().isLength({ max: 10 }),
  check('eventId').optional({ nullable: true }).isString().trim().isLength({ max: 100 }),
  check('ampDeviceId').optional({ nullable: true }).isString().trim().isLength({ max: 100 }),
  check('utm').optional({ nullable: true }).isObject(),
  check('utm.utm_source').optional({ nullable: true }).isString().trim().isLength({ max: 150 }),
  check('utm.utm_medium').optional({ nullable: true }).isString().trim().isLength({ max: 150 }),
  check('utm.utm_campaign').optional({ nullable: true }).isString().trim().isLength({ max: 150 }),
  check('utm.utm_content').optional({ nullable: true }).isString().trim().isLength({ max: 150 }),
  check('utm.utm_term').optional({ nullable: true }).isString().trim().isLength({ max: 150 }),
  check('utm.gclid').optional({ nullable: true }).isString().trim().isLength({ max: 150 }),
  check('utm.gbraid').optional({ nullable: true }).isString().trim().isLength({ max: 150 }),
  check('utm.wbraid').optional({ nullable: true }).isString().trim().isLength({ max: 150 }),
  check('utm.fbclid').optional({ nullable: true }).isString().trim().isLength({ max: 150 }),
  check('utm.ttclid').optional({ nullable: true }).isString().trim().isLength({ max: 150 }),
  // CRM launch blocker C1 - first/last-touch attribution from src/analytics/attribution.ts. Client
  // supplied, so every field is shape/length-checked here and only ever ADDED to a lead
  // (utils/crm/attribution.js), never allowed to overwrite an existing lead's first touch.
  check('submittedFrom').optional({ nullable: true }).isString().trim().isLength({ max: 300 }),
  check('attribution').optional({ nullable: true }).isObject(),
  ...['first', 'last'].flatMap(t => [
    check(`attribution.${t}`).optional({ nullable: true }).isObject(),
    check(`attribution.${t}.params`).optional({ nullable: true }).isObject(),
    ...ATTRIBUTION_PARAM_KEYS.map(k => check(`attribution.${t}.params.${k}`).optional({ nullable: true }).isString().trim().isLength({ max: 150 })),
    check(`attribution.${t}.landingPage`).optional({ nullable: true }).isString().trim().isLength({ max: 300 }),
    check(`attribution.${t}.landingUrl`).optional({ nullable: true }).isString().trim().isLength({ max: 600 }),
    check(`attribution.${t}.referrer`).optional({ nullable: true }).isString().trim().isLength({ max: 300 }),
    check(`attribution.${t}.at`).optional({ nullable: true }).isISO8601().withMessage('attribution timestamps must be ISO 8601.'),
  ]),
  check('calculator').optional({ nullable: true }).isObject(),
  check('calculator.systemSizeKwp').optional({ nullable: true }).isFloat({ min: 0, max: 100_000 }),
  check('calculator.indicativePriceEgp').optional({ nullable: true }).isFloat({ min: 0, max: 1_000_000_000 }),
  check('calculator.yearlySavingEgp').optional({ nullable: true }).isFloat({ min: -1_000_000_000, max: 1_000_000_000 }),
  check('calculator.paybackYears').optional({ nullable: true }).isFloat({ min: 0, max: 1000 }),
  // Honeypot: accepted as plain text, never required, never surfaced in an error message.
  check('website').optional({ nullable: true }).isString().isLength({ max: 500 }),
  validatorMiddleware,
];

// POST /crm/public/wa-ref (Change Request 1, Feature 1 - WhatsApp Ref code attribution).
exports.waRefValidators = [
  check('code').trim().notEmpty().withMessage('A ref code is required.').isLength({ max: 40 }),
  check('utmSource').optional({ nullable: true }).isString().trim().isLength({ max: 150 }),
  check('utmMedium').optional({ nullable: true }).isString().trim().isLength({ max: 150 }),
  check('utmCampaign').optional({ nullable: true }).isString().trim().isLength({ max: 150 }),
  check('utmContent').optional({ nullable: true }).isString().trim().isLength({ max: 150 }),
  check('referrer').optional({ nullable: true }).isString().trim().isLength({ max: 300 }),
  validatorMiddleware,
];
