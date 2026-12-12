const { check } = require('express-validator');
const validatorMiddleware = require('../../../middleware/validatorMiddleware');
const { PUBLIC_CATEGORIES } = require('../../commercial/publicEstimatorInput');

// POST /api/v1/commercial/public/estimate - shape/bounds/enum checks only (an unauthenticated,
// rate-limited public endpoint - see publicEstimatorRateLimit.js/publicEstimatorCors.js). Per-
// category REQUIREDNESS (e.g. "structureType is required for On-Grid") is enforced by
// utils/commercial/publicEstimatorInput.js, which already throws a clear ApiError(400) for a
// missing/invalid field - duplicating that here per category would be a second place for the same
// rule to drift. This validator exists to bound array/string sizes and reject garbage TYPES before
// any Price Book query runs, exactly the role publicLeadValidators.js plays for the lead endpoint.

const MAX_ROWS = 20;

exports.publicEstimatorValidators = [
  check('category').trim().notEmpty().withMessage('Category is required.').isIn(PUBLIC_CATEGORIES),
  check('governorate').optional({ nullable: true }).isString().trim().isLength({ max: 100 }),
  check('customerInput').exists().withMessage('customerInput is required.').isObject(),

  // On-Grid
  check('customerInput.targetKwp').optional({ nullable: true }).isFloat({ min: 0.1, max: 50000 }),
  check('customerInput.annualConsumptionKwh').optional({ nullable: true }).isFloat({ min: 0, max: 100_000_000 }),
  check('customerInput.structureType').optional({ nullable: true }).isString().trim().isLength({ max: 40 }),

  // Off-Grid
  check('customerInput.autonomyNights').optional({ nullable: true }).isFloat({ min: 1, max: 30 }),
  check('customerInput.appliances').optional({ nullable: true }).isArray({ max: MAX_ROWS }),
  check('customerInput.appliances.*.qty').optional({ nullable: true }).isFloat({ min: 0, max: 10_000 }),
  check('customerInput.appliances.*.watts').optional({ nullable: true }).isFloat({ min: 0, max: 1_000_000 }),
  check('customerInput.appliances.*.hoursPerDay').optional({ nullable: true }).isFloat({ min: 0, max: 24 }),
  check('customerInput.appliances.*.daytimeHours').optional({ nullable: true }).isFloat({ min: 0, max: 24 }),

  // Hybrid
  check('customerInput.dailyEnergyKwh').optional({ nullable: true }).isFloat({ min: 0, max: 1_000_000 }),
  check('customerInput.peakLoadKw').optional({ nullable: true }).isFloat({ min: 0, max: 100_000 }),
  check('customerInput.dataSource').optional({ nullable: true }).isString().trim().isLength({ max: 40 }),
  check('customerInput.criticalLoadKw').optional({ nullable: true }).isFloat({ min: 0, max: 100_000 }),
  check('customerInput.nightSharePct').optional({ nullable: true }).isFloat({ min: 0, max: 100 }),
  check('customerInput.siteType').optional({ nullable: true }).isString().trim().isLength({ max: 40 }),
  check('customerInput.dieselPriceEgpPerLitre').optional({ nullable: true }).isFloat({ min: 0, max: 10_000 }),
  check('customerInput.generatorLitresPerKwh').optional({ nullable: true }).isFloat({ min: 0, max: 100 }),
  check('customerInput.generatorSizeKva').optional({ nullable: true }).isFloat({ min: 0, max: 100_000 }),
  check('customerInput.availableAreaM2').optional({ nullable: true }).isFloat({ min: 0, max: 10_000_000 }),

  // Agriculture Pumping
  check('customerInput.waterLevelM').optional({ nullable: true }).isFloat({ min: 0, max: 2_000 }),
  check('customerInput.wellDepthM').optional({ nullable: true }).isFloat({ min: 0, max: 2_000 }),
  check('customerInput.fieldCropRows').optional({ nullable: true }).isArray({ max: MAX_ROWS }),
  check('customerInput.fieldCropRows.*.areaFeddan').optional({ nullable: true }).isFloat({ min: 0, max: 1_000_000 }),
  check('customerInput.fieldCropRows.*.irrigationCode').optional({ nullable: true }).isInt({ min: 1, max: 10 }),
  check('customerInput.fieldCropRows.*.intervalDays').optional({ nullable: true }).isFloat({ min: 0.1, max: 365 }),
  check('customerInput.fieldCropRows.*.sunHours').optional({ nullable: true }).isFloat({ min: 0.1, max: 24 }),
  check('customerInput.treeRows').optional({ nullable: true }).isArray({ max: MAX_ROWS }),
  check('customerInput.treeRows.*.areaFeddan').optional({ nullable: true }).isFloat({ min: 0, max: 1_000_000 }),
  check('customerInput.treeRows.*.treeCode').optional({ nullable: true }).isInt({ min: 1, max: 20 }),
  check('customerInput.treeRows.*.intervalDays').optional({ nullable: true }).isFloat({ min: 0.1, max: 365 }),
  validatorMiddleware,
];
