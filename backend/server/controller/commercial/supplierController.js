const asyncHandler = require('express-async-handler');
const apiResponse = require('../../utils/apiResponse');
const supplierService = require('../../services/commercial/supplierService');
const uploads = require('../../services/commercial/priceListUploadService');
const { canSeeCosts, assertCanAccessEnginePage } = require('../../utils/commercial/dealEnginePermissions');

// Deal Engine C18-C24 - approved supplier list and supplier price list uploads. Role checks are in
// the services, from req.commercialRole (the DB-loaded Deal Engine membership).
const ctx = req => ({ user: req.user, role: req.commercialRole, roles: req.commercialRoles });

/**
 * Pricing confidentiality: a supplier record is shared with every Deal Engine role (the BOQ names the
 * vendor), but its price-list history notes ("Percentage discount of 5% applied...") are not - removed
 * for roles that may not see prices.
 */
const forRole = (req, supplier) => {
  if (!supplier || canSeeCosts(req.commercialRoles)) return supplier;
  const out = typeof supplier.toObject === 'function' ? supplier.toObject() : { ...supplier };
  if (Array.isArray(out.notes)) out.notes = out.notes.filter(n => n.kind !== 'upload');
  delete out.columnMapping;
  return out;
};

exports.listSuppliers = asyncHandler(async (req, res) => {
  res.status(200).json(apiResponse('Suppliers', true, await supplierService.listSuppliers({ status: req.query.status, q: req.query.q })));
});
exports.getSupplier = asyncHandler(async (req, res) => {
  res.status(200).json(apiResponse('Supplier', true, forRole(req, supplierService.shape(await supplierService.getSupplier(req.params.id)))));
});
exports.createSupplier = asyncHandler(async (req, res) => {
  res.status(201).json(apiResponse('Supplier added as a Candidate', true, forRole(req, await supplierService.createSupplier(req.body || {}, ctx(req)))));
});
exports.updateSupplier = asyncHandler(async (req, res) => {
  res.status(200).json(apiResponse('Supplier updated', true, forRole(req, await supplierService.updateSupplier(req.params.id, req.body || {}, ctx(req)))));
});
exports.setStatus = asyncHandler(async (req, res) => {
  res.status(200).json(apiResponse('Supplier status changed', true, forRole(req, await supplierService.setStatus(req.params.id, req.body || {}, ctx(req)))));
});
exports.addNote = asyncHandler(async (req, res) => {
  res.status(200).json(apiResponse('Note added', true, forRole(req, await supplierService.addNote(req.params.id, req.body || {}, ctx(req)))));
});
exports.setScorecard = asyncHandler(async (req, res) => {
  res.status(200).json(apiResponse('Scorecard updated', true, forRole(req, await supplierService.setScorecard(req.params.id, req.body || {}, ctx(req)))));
});
exports.upsertDocument = asyncHandler(async (req, res) => {
  res.status(200).json(apiResponse('Document recorded', true, forRole(req, await supplierService.upsertDocument(req.params.id, req.body || {}, ctx(req)))));
});

// Feature 1.3 - ERP Vendor sync.
exports.getVendorCandidates = asyncHandler(async (req, res) => {
  res.status(200).json(apiResponse('Candidate ERP vendors', true, await supplierService.findVendorCandidates(req.params.id)));
});
exports.linkVendor = asyncHandler(async (req, res) => {
  res.status(200).json(apiResponse('Linked to the ERP vendor', true, forRole(req, await supplierService.linkVendor(req.params.id, req.body?.vendorId, ctx(req)))));
});
exports.unlinkVendor = asyncHandler(async (req, res) => {
  res.status(200).json(apiResponse('Unlinked from the ERP vendor', true, forRole(req, await supplierService.unlinkVendor(req.params.id, ctx(req)))));
});
exports.createVendor = asyncHandler(async (req, res) => {
  res.status(201).json(apiResponse('ERP vendor created and linked', true, await supplierService.createVendorFromSupplier(req.params.id, req.body || {}, ctx(req))));
});

// Only Approved (or Conditional) suppliers price a BOQ (supplierPricing.effectivePrice). A Candidate's
// upload is still stored - but saying so up front is the difference between "recalculate changed
// nothing" and a clear next step.
const notPricingNote = upload => (uploads.pricesBoq(upload.supplierStatus)
  ? ''
  : ` Note: ${upload.supplierCode}${upload.supplierName ? ` (${upload.supplierName})` : ''} is ${upload.supplierStatus || 'not approved'} - its prices are stored but the Deal Engine prices only from Approved or Conditional suppliers. Approve the supplier for these prices to be used in calculations.`);

exports.previewPriceList = asyncHandler(async (req, res) => {
  const upload = await uploads.previewUpload(req.params.id, { file: req.file, mapping: req.body?.mapping, validityDate: req.body?.validityDate }, ctx(req));
  res.status(201).json(apiResponse(`Price list read - review the preview, then confirm.${notPricingNote(upload)}`, true, upload));
});
exports.listPriceLists = asyncHandler(async (req, res) => {
  assertCanAccessEnginePage(req.commercialRoles, 'priceLists', 'view');
  res.status(200).json(apiResponse('Price list uploads', true, await uploads.listUploads(req.params.id)));
});
exports.getPriceList = asyncHandler(async (req, res) => {
  assertCanAccessEnginePage(req.commercialRoles, 'priceLists', 'view');
  res.status(200).json(apiResponse('Price list upload', true, await uploads.getUpload(req.params.uploadId)));
});
exports.confirmPriceList = asyncHandler(async (req, res) => {
  const upload = await uploads.confirmUpload(req.params.uploadId, { createNew: req.body?.createNew || [] }, ctx(req));
  const created = upload.changes.filter(c => c.created).length;
  const parts = [`Confirmed: ${upload.changes.length} price(s) imported for ${upload.supplierName || upload.supplierCode}`, created ? `(${created} new Price Book item(s))` : '', `- ${upload.flaggedRevisions} open revision(s) flagged to recalculate.`];
  res.status(200).json(apiResponse(`${parts.filter(Boolean).join(' ')}${notPricingNote(upload)}`, true, upload));
});
// A5: the rollback starts in the background (202) and the page polls its progress (status below);
// the upload is locked while it runs, so it can never be rolled back twice.
exports.rollbackPriceList = asyncHandler(async (req, res) => {
  const upload = await uploads.rollbackUpload(req.params.uploadId, ctx(req), { wait: false });
  res.status(202).json(apiResponse(`Rolling back "${upload.fileName}": restoring ${upload.changes.length} earlier price(s)...`, true, { _id: upload._id, fileName: upload.fileName, status: upload.status, rollback: upload.rollback }));
});
exports.priceListStatus = asyncHandler(async (req, res) => {
  res.status(200).json(apiResponse('Upload status', true, await uploads.uploadStatus(req.params.uploadId)));
});
exports.approvePriceListForPricing = asyncHandler(async (req, res) => {
  const upload = await require('../../services/commercial/priceBookAdminService').approveUploadForPricing(req.params.uploadId, ctx(req)); // eslint-disable-line global-require
  res.status(200).json(apiResponse(`Approved for pricing: ${upload.approvedForPricing.items} item(s) from "${upload.fileName}".`, true, { _id: upload._id, approvedForPricing: upload.approvedForPricing }));
});
exports.deleteSupplier = asyncHandler(async (req, res) => {
  const result = await supplierService.deleteSupplier(req.params.id, req.body || {}, ctx(req));
  res.status(200).json(apiResponse(`Supplier ${result.code} deleted (${result.uploadsDeleted} upload record(s), ${result.priceEntriesRemoved} leftover price entr${result.priceEntriesRemoved === 1 ? 'y' : 'ies'}).${result.erpVendor ? ' Its ERP vendor was kept - unlink or keep it as you decide.' : ''}`, true, result));
});
exports.cleanupPlan = asyncHandler(async (req, res) => {
  res.status(200).json(apiResponse('Supplier cleanup - dry run (nothing changed)', true, await supplierService.cleanupPlan({ codes: req.query.codes ? String(req.query.codes).split(',') : undefined }, ctx(req))));
});
exports.applyDiscount = asyncHandler(async (req, res) => {
  const upload = await uploads.applyPercentageDiscount(req.params.id, { pct: req.body?.pct, note: req.body?.note }, ctx(req));
  res.status(201).json(apiResponse(`Applied: ${upload.changes.length} price(s) discounted by ${upload.discountPct}%`, true, upload));
});
