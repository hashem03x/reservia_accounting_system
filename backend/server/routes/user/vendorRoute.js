const { Router } = require('express');



// check permisson it should be in the middleware

const authController = require('../../controller/user/authController');

const {
  createVendorValidators,
  updateVendorValidators,
  deleteVendorValidators,
  readVendorValidators
} = require('../../utils/validators/vendorValidators')


const {
  getVendorExpenses,
  getVendorFixedAssetAcquisitions,
  createVendor,
  getAllVendors,
  getVendor,
  updateVendor,
  deleteVendor,
  uploadVendorDocument,
  deleteVendorDocument,
  downloadVendorDocument }
  = require('../../controller/user/vendorController');

const { uploadSingleDocument } = require('../../middleware/documentUploadMiddleware');

const { checkUserPermissions } = require('../../middleware/hasPermission');

const router = Router();

// check permisson it should be in the middleware
// router.use(checkUserPermissions({resource:'vendors', action:'create'}));

router.use(authController.protect)

router.route('/')
  .get(
    checkUserPermissions({ resource: 'vendors', action: 'read' }),
    getAllVendors)
  .post(
    checkUserPermissions({ resource: 'vendors', action: 'create' }),
    createVendorValidators,
    createVendor);


// Fixed assets acquired from this vendor, with paid / outstanding amounts from the ledger.
router.get(
  '/:id/fixed-asset-acquisitions',
  checkUserPermissions({ resource: 'vendors', action: 'read' }),
  readVendorValidators,
  getVendorFixedAssetAcquisitions
);

// The vendor's expenses (read with the expenses permission - they are expense records).
router.get(
  '/:id/expenses',
  checkUserPermissions({ resource: 'expenses', action: 'read' }),
  readVendorValidators,
  getVendorExpenses
);

router.route('/:id')
  .get(
    checkUserPermissions({ resource: 'vendors', action: 'read' }),
    readVendorValidators,
    getVendor)
  .put(
    checkUserPermissions({ resource: 'vendors', action: 'update' }),
    updateVendorValidators,
    // Withholding Tax defaults change only through the audited endpoint below.
    (req, res, next) => { if (req.body) { delete req.body.whtApplicable; delete req.body.whtTaxCode; } next(); },
    updateVendor)
  .delete(
    checkUserPermissions({ resource: 'vendors', action: 'delete' }),
    deleteVendorValidators,
    deleteVendor);

// Withholding Tax defaults (30 Nov 2026): { whtApplicable, whtTaxCode } - an active WHT rate from the tax
// settings; audited (user, time, old and new value). vendors:update permission.
router.patch(
  '/:id/withholding-tax',
  checkUserPermissions({ resource: 'vendors', action: 'update' }),
  require('express-async-handler')(async (req, res) => {
    const Vendor = require('../../models/vendor/vendor');
    const Tax = require('../../models/accounting/taxModel');
    const ApiError = require('../../utils/apiError');
    const auditService = require('../../services/system/auditService');
    const { ensureDefaults } = require('../../services/accounting/taxService');
    const vendor = await Vendor.findById(req.params.id);
    if (!vendor) throw new ApiError('Vendor not found', 404);
    const whtApplicable = !!(req.body && req.body.whtApplicable);
    let whtTaxCode = req.body && req.body.whtTaxCode ? String(req.body.whtTaxCode).trim().toUpperCase() : null;
    if (whtApplicable) {
      await ensureDefaults();
      if (!whtTaxCode) throw new ApiError('Choose the default withholding tax rate for this vendor.', 400);
      const t = await Tax.findOne({ code: whtTaxCode, type: 'WHT', active: true }).lean();
      if (!t) throw new ApiError(`${whtTaxCode} is not an active withholding tax rate.`, 400);
    } else whtTaxCode = null;
    const before = { whtApplicable: !!vendor.whtApplicable, whtTaxCode: vendor.whtTaxCode || null };
    vendor.whtApplicable = whtApplicable;
    vendor.whtTaxCode = whtTaxCode;
    await vendor.save();
    await auditService.record({ user: req.user, module: 'ERP', entity: 'Vendor', entityId: vendor._id, entityLabel: vendor.vendorNumber ? `#${vendor.vendorNumber}` : vendor.name, action: 'vendor.withholdingTax.update', before, after: { whtApplicable, whtTaxCode } });
    res.status(200).json(require('../../utils/apiResponse')('Vendor withholding tax updated', true, vendor));
  })
);

// Optional PDF business documents (commercial registration, tax card, etc.)
router.route('/:id/documents')
  .post(
    checkUserPermissions({ resource: 'vendors', action: 'update' }),
    uploadSingleDocument('vendors', 'document'),
    uploadVendorDocument);

router.route('/:id/documents/:documentType')
  .delete(
    checkUserPermissions({ resource: 'vendors', action: 'update' }),
    deleteVendorDocument);


// The document itself (real name, type and .pdf extension) - through the API, never a bare storage URL.
router.get('/:id/documents/:documentType/download', checkUserPermissions({ resource: 'vendors', action: 'read' }), downloadVendorDocument);
module.exports = router;
