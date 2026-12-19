const asyncHandler = require('express-async-handler');
const Requisition = require('../../models/vendor/requisitionModel');
const factory = require('../handlersFactory');
const ApiError = require('../../utils/apiError');
const apiResponse = require('../../utils/apiResponse');
const service = require('../../services/vendor/requisitionService');

// Purely operational CRUD for the new "Purchase Order" document (see requisitionModel.js's header
// comment for why it's internally named Requisition). Deliberately imports NOTHING from
// services/accounting/accountingEventService.js or journalEntryModel.js - this file must never be
// able to post a journal entry or touch any accounting balance, by construction, not just by
// convention.

const createRequisition = asyncHandler(async (req, res) => {
  const requisition = await service.createRequisition(req.body, { userId: req.user._id });
  res.status(201).json(apiResponse('Purchase Order created successfully', true, requisition));
});

const getAllRequisitions = factory.getAll(Requisition, 'Requisition');

const getRequisition = factory.getOne(Requisition);

// Draft only - once 'open', a Purchase Order's own content is frozen (it may already be visible
// to invoice-creation flows); mirrors the existing Invoice model's "no updation once it matters"
// convention (purchaseOrderController.js's commented-out updatePO) but, unlike that model, this
// one DOES support editing while still in draft.
const updateRequisition = asyncHandler(async (req, res) => {
  const requisition = await service.updateRequisition(req.params.id, req.body);
  res.status(200).json(apiResponse('Purchase Order updated successfully', true, requisition));
});

// Finalizes a draft Purchase Order, making it eligible for Purchase Invoices to reference.
// Go-live D1/F8: this is the MD-only approval step (route requires Actions.approve, held only by
// role==='admin') - and the creator can never approve their own Purchase Order, even an admin.
const openRequisition = asyncHandler(async (req, res) => {
  const requisition = await service.openRequisition(req.params.id, { userId: req.user._id });
  res.status(200).json(apiResponse('Purchase Order opened successfully', true, requisition));
});

// A Purchase Order can be cancelled only while nothing has been invoiced against it yet (docs
// section "Purchase Order Status and Progress Tracking") - once invoicedAmount > 0, its invoices
// are separate, already-posted accounting documents, and "cancelling" the PO underneath them
// would be ambiguous. This never touches any Invoice or accounting record either way.
const cancelRequisition = asyncHandler(async (req, res) => {
  const requisition = await service.cancelRequisition(req.params.id);
  res.status(200).json(apiResponse('Purchase Order cancelled successfully', true, requisition));
});

// GET /requisitions/:id/invoices - every Purchase Invoice linked to this Purchase Order, for the
// PO details page. Read-only; never touches accounting.
const getRequisitionInvoices = asyncHandler(async (req, res) => {
  const PurchaseOrder = require('../../models/vendor/purchaseOrder'); // eslint-disable-line global-require
  const invoices = await PurchaseOrder.find({ requisition: req.params.id }).sort({ createdAt: 1 });
  res.status(200).json(apiResponse('Linked purchase invoices retrieved successfully', true, invoices));
});

// GET /requisitions/:id/remaining-quantities - per product on this Purchase Order: ordered,
// already invoiced (net of returns), remaining and the agreed unit price - what a new Purchase
// Invoice may still take (requisitionQuantityService.js; enforced again when the invoice is saved).
const getRequisitionRemainingQuantities = asyncHandler(async (req, res, next) => {
  const requisition = await Requisition.findById(req.params.id);
  if (!requisition) return next(new ApiError('Purchase Order not found', 404));
  const { getRemainingQuantities } = require('../../services/vendor/requisitionQuantityService'); // eslint-disable-line global-require
  const remaining = await getRemainingQuantities(requisition);
  const data = [...remaining].map(([product, line]) => ({ product, ordered: line.ordered, invoiced: line.invoiced, remaining: line.remaining, unitPrice: line.unitPrice }));
  res.status(200).json(apiResponse('Remaining quantities retrieved successfully', true, data));
});

module.exports = {
  createRequisition,
  getAllRequisitions,
  getRequisition,
  updateRequisition,
  openRequisition,
  cancelRequisition,
  getRequisitionInvoices,
  getRequisitionRemainingQuantities,
};
