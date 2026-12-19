const mongoose = require('mongoose');
const asyncHandler = require('express-async-handler');

// const fs = require('fs').promises;
// const path = require('path');
// const JsBarcode = require('jsbarcode');
// const { createCanvas } = require('canvas');
// const BASE_URL = process.env.NODE_ENV == 'production' ? process.env.PROD_URL : process.env.DEV_URL;

const PO = require('../../models/vendor/purchaseOrder');
const factory = require('../handlersFactory');
const ApiError = require('../../utils/apiError'); // DEV_URL
const { stepTimer } = require('../../utils/stepTimer');
const { createPurchaseInvoice, applyPurchaseToProducts } = require('../../services/purchases/purchaseInvoiceCreation.service');
const { allocatePurchaseOrderToProject, allocationState } = require('../../services/inventory/poProjectAllocationService');
const { purchaseOrderPayments } = require('../../services/purchases/purchaseOrderPaymentService');

// Exported so other PO-creation entry points (e.g. the CSV import pipeline) share this exact
// cost/stock logic instead of maintaining a second copy.
exports.applyPurchaseToProducts = applyPurchaseToProducts;

exports.createPO = asyncHandler(async (req, res, next) => {
  // ERP CHG-05: one timing log line per save, step by step.
  const timer = stepTimer('purchase_invoice');
  const session = await mongoose.startSession();
  timer.mark('session');
  let code = null;

  try {
    session.startTransaction();

    const purchaseOrder = await createPurchaseInvoice(req.body, { user: req.user, session, mark: step => timer.mark(step) });
    code = purchaseOrder.code || null;

    await session.commitTransaction();
    timer.mark('commit');
    timer.done({ code });

    res.status(201).json({
      status: 'success',
      message: 'Purchase Order created successfully',
      data: purchaseOrder,
    });
  } catch (error) {
    await session.abortTransaction();
    timer.done({ ok: false, code });
    console.error('Transaction rolled back due to an error:', error);
    // Keep the status of a refusal (400/404); anything unexpected stays a 500.
    next(new ApiError(error.message || 'Failed to create Purchase Invoice', error.statusCode || (error.name === 'ValidationError' ? 400 : 500)));
  } finally {
    session.endSession();
  }
});

exports.getAllPO = factory.getAll(PO);

async function inTransaction(work) {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } finally {
    session.endSession();
  }
}

// GET /purchaseOrder/:id/project-allocation - per line: ordered, received, returned, allocated to
// the project and still unallocated, with the allocation records and the order's WIP entry.
exports.getProjectAllocation = asyncHandler(async (req, res, next) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) return next(new ApiError('Invalid purchase invoice id', 400));
  res.status(200).json({ status: 'success', data: await allocationState(req.params.id) });
});

// POST /purchaseOrder/:id/project-allocation - allocates whatever received quantity is still
// unallocated (an order created before automatic allocation, or a retry). Idempotent.
exports.allocateToProject = asyncHandler(async (req, res, next) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) return next(new ApiError('Invalid purchase invoice id', 400));
  const state = await inTransaction(session => allocatePurchaseOrderToProject(req.params.id, { userId: req.user._id, session }));
  res.status(200).json({ status: 'success', data: state });
});

// GET /purchaseOrder/:id/payments - the order's payment summary and history (purchaseOrderPaymentService).
exports.getPurchaseOrderPayments = asyncHandler(async (req, res, next) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) return next(new ApiError('Invalid purchase invoice id', 400));
  res.status(200).json({ status: 'success', data: await purchaseOrderPayments(req.params.id) });
});

exports.getPO = factory.getOne(PO);

// Get purchase order by code
exports.getPOByCode = asyncHandler(async (req, res, next) => {
  const { code } = req.params;

  const doc = await PO.findOne({ code });

  if (!doc) {
    return next(new ApiError('No purchase invoice found with that code', 404));
  }

  res.status(200).json({
    status: 'success',
    data: doc,
  });
});

// exports.updatePO = factory.updateOne(PO);

// exports.deletePO = asyncHandler(async (req, res) => {
//   const { id } = req.params;
//   const po = await PO.findByIdAndUpdate(id, { $set: { isDeleted: true } });
//   if (!po) return next(new ApiError('No document found with that ID', 404));
//   res.status(204).json({
//     status: 'success',
//     message: 'Purchase Order deleted successfully',
//     data: null,
//   });
// });

// exports.deletePO = factory.deleteOne(PO);

// =============================================================

// Generate barcode for each item
// const generateBarcode = async (item) => {
//   const { variant: variantId } = item;
//   const variant = await Variant.findById(variantId);

//   const barcodeData = `sku:${variant.sku}, price:${variant.price}`;
//   const canvas = createCanvas(400, 100);

//   JsBarcode(canvas, barcodeData, { format: 'CODE128', width: 2, height: 100, displayValue: true });

//   const buffer = canvas.toBuffer('image/jpeg');
//   const directory = path.join(__dirname, `../../../uploads/barcodes/`);
//   await fs.mkdir(directory, { recursive: true });

//   const filePath = path.join(directory, `${variant.sku}.avif`);
//   await fs.writeFile(filePath, buffer);

//   return `${BASE_URL}/barcodes/${variant.sku}.avif`;
// };
