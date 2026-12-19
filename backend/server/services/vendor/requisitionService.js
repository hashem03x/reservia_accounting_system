const Requisition = require('../../models/vendor/requisitionModel');
const ApiError = require('../../utils/apiError');
const Product = require('../../models/inventory/productModel');
const Vendor = require('../../models/vendor/vendor');
const { normalizeDocumentPaymentTerms, validateDocumentPaymentTerms, termsFromVendorConfig } = require('../../utils/documentPaymentTerms');

// The Purchase Order (Requisition) operations, moved unchanged from requisitionController.js so the
// approval workflow (services/workflow/workflowModules.js) runs the same rules as the endpoints. Each
// takes an optional transaction `session`. Like the controller, this file never posts a journal entry
// or touches an accounting balance.

const round2 = n => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * Line items from a request. Every NEW line must name a catalog product (client requirement
 * "Purchase Orders - Product Search Instead of Free-Text Description"); its description becomes
 * optional line notes, defaulting to the product's name. A line without a product is accepted only
 * when it is one of this Purchase Order's existing legacy lines, unchanged - so an old Purchase
 * Order stays editable, but a free-text line can never be added as a substitute for a product.
 */
async function buildItems(items, existingItems = []) {
  const ids = [...new Set(items.filter(i => i.product).map(i => String(i.product)))];
  const products = new Map((await Product.find({ _id: { $in: ids } }).select('title').lean()).map(p => [String(p._id), p]));
  return items.map((item, index) => {
    const description = typeof item.description === 'string' ? item.description.trim() : '';
    if (!item.product) {
      const legacy = existingItems.some(existing => !existing.product && existing.description === description);
      if (!legacy) throw new ApiError(`Line ${index + 1}: select a product or service from the catalog.`, 400);
    }
    const product = item.product ? products.get(String(item.product)) : null;
    if (item.product && !product) throw new ApiError(`Line ${index + 1}: the selected product does not exist.`, 400);
    const title = product?.title;
    return {
      product: item.product || null,
      description: description || (typeof title === 'string' ? title : title?.en || title?.ar || ''),
      quantity: item.quantity,
      unit: item.unit || null,
      unitPrice: item.unitPrice,
    };
  });
}

/** Normalized + validated payment terms for a Purchase Order of value `total`, or a 400. */
function checkedTerms(input, { total, issueDate }) {
  const terms = normalizeDocumentPaymentTerms(input);
  const error = validateDocumentPaymentTerms(terms, { total, issueDate });
  if (error) throw new ApiError(error, 400);
  return terms;
}
const itemsTotal = items => round2(items.reduce((s, i) => s + round2((Number(i.quantity) || 0) * (Number(i.unitPrice) || 0)), 0));

async function createRequisition(input, { userId, session } = {}) {
  const { vendorId, project, items, notes, issueDate, paymentTerms, vatPercentage, vatExemptReason } = input;

  const lines = await buildItems(items || []);
  const issuedOn = issueDate ? new Date(issueDate) : new Date();
  // Terms given with the Purchase Order are validated against its value; none given = the vendor's
  // default terms, snapshotted now (a later change to the vendor's defaults never rewrites them).
  let terms;
  if (paymentTerms != null) {
    terms = checkedTerms(paymentTerms, { total: itemsTotal(lines), issueDate: issuedOn });
  } else {
    const vendor = await Vendor.findById(vendorId).select('paymentTermsConfig').lean();
    terms = termsFromVendorConfig(vendor?.paymentTermsConfig, issuedOn);
  }

  const [requisition] = await Requisition.create([{
    vendorId,
    project,
    items: lines,
    issueDate: issuedOn,
    paymentTerms: terms,
    notes,
    status: 'draft',
    createdBy: userId,
    // Estimate only - see requisitionModel.js#vatPercentage's own comment.
    vatPercentage: vatPercentage !== undefined ? Number(vatPercentage) || 0 : 0,
    vatExemptReason: Number(vatPercentage) === 0 && vatExemptReason ? String(vatExemptReason).trim() : null,
  }], { session });
  return requisition;
}

/** Draft only - an open or cancelled Purchase Order is frozen. */
async function updateRequisition(id, input, { session } = {}) {
  const requisition = await Requisition.findById(id).session(session || null);
  if (!requisition) throw new ApiError('No Purchase Order found with that id', 404);
  if (requisition.status !== 'draft') {
    throw new ApiError('Only a draft Purchase Order can be edited. Open or cancelled Purchase Orders are frozen.', 400);
  }

  const { vendorId, project, items, notes, issueDate, paymentTerms, vatPercentage, vatExemptReason } = input;
  if (vendorId !== undefined) requisition.vendorId = vendorId;
  if (project !== undefined) requisition.project = project;
  if (items !== undefined) {
    requisition.items = await buildItems(items, requisition.items.map(i => ({ product: i.product?._id || i.product, description: i.description })));
  }
  if (issueDate !== undefined && issueDate !== null) requisition.issueDate = new Date(issueDate);
  if (paymentTerms !== undefined) {
    requisition.paymentTerms = paymentTerms === null ? null : checkedTerms(paymentTerms, { total: itemsTotal(requisition.items), issueDate: requisition.issueDate || requisition.createdAt });
  }
  if (notes !== undefined) requisition.notes = notes;
  // Estimate only - see requisitionModel.js#vatPercentage's own comment.
  if (vatPercentage !== undefined) {
    requisition.vatPercentage = Number(vatPercentage) || 0;
    requisition.vatExemptReason = Number(vatPercentage) === 0 && vatExemptReason ? String(vatExemptReason).trim() : null;
  }

  await requisition.save({ session });
  return requisition;
}

/** Opens a draft for invoicing: a separate permission, and never by the person who drafted it. */
async function openRequisition(id, { userId, session } = {}) {
  const requisition = await Requisition.findById(id).session(session || null);
  if (!requisition) throw new ApiError('No Purchase Order found with that id', 404);
  if (requisition.status !== 'draft') {
    throw new ApiError('Only a draft Purchase Order can be opened.', 400);
  }
  if (requisition.createdBy && String(requisition.createdBy._id || requisition.createdBy) === String(userId)) {
    throw new ApiError('You drafted this Purchase Order - a different person must approve and open it.', 403);
  }

  requisition.status = 'open';
  requisition.approvedBy = userId;
  requisition.approvedAt = new Date();
  requisition.approvedAmount = requisition.amount;
  await requisition.save({ session });
  return requisition;
}

/**
 * Cancels a Purchase Order nothing was invoiced against, and gives back its Deal Engine quantity. Inside
 * a transaction (which may be retried) pass `release: false` and call releaseDealEngineQuantity after it commits.
 */
async function cancelRequisition(id, { session, release = true } = {}) {
  const requisition = await Requisition.findById(id).session(session || null);
  if (!requisition) throw new ApiError('No Purchase Order found with that id', 404);
  if (requisition.status === 'cancelled') {
    throw new ApiError('This Purchase Order is already cancelled.', 400);
  }
  if (requisition.invoicedAmount > 0) {
    throw new ApiError('This Purchase Order has already been partially or fully invoiced and cannot be cancelled.', 400);
  }

  requisition.status = 'cancelled';
  await requisition.save({ session });

  if (release) await releaseDealEngineQuantity(requisition);
  return requisition;
}

async function releaseDealEngineQuantity(requisition) {
  // Feature 3/B4 - a Purchase Order that "Create PR" raised against a Deal Engine BOQ line
  // reserved its quantity there (commercialRevisionModel.js#boqLines.orderedQty, the atomic guard
  // createPrService.js enforces). Cancelling it must release that reservation, or the line would
  // show less remaining than is actually true, blocking a legitimate re-procurement for no reason.
  if (requisition.dealEngineSource?.revision && requisition.dealEngineSource?.boqComponent) {
    const { releaseOrderedQty } = require('../commercial/createPrService'); // eslint-disable-line global-require
    const qty = requisition.items.reduce((s, i) => s + (i.quantity || 0), 0);
    // The cancellation itself already succeeded and must not be rolled back by this housekeeping step failing.
    await releaseOrderedQty(requisition.dealEngineSource.revision, requisition.dealEngineSource.boqComponent, qty).catch(() => {});
  }
}

module.exports = { createRequisition, updateRequisition, openRequisition, cancelRequisition, releaseDealEngineQuantity };
