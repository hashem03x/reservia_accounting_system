const mongoose = require('mongoose');
const asyncHandler = require('express-async-handler');

// const fs = require('fs').promises;
// const path = require('path');
// const JsBarcode = require('jsbarcode');
// const { createCanvas } = require('canvas');
// const BASE_URL = process.env.NODE_ENV == 'production' ? process.env.PROD_URL : process.env.DEV_URL;

const PO = require('../../models/vendor/purchaseOrder');
const Product = require('../../models/inventory/productModel');
const factory = require('../handlersFactory');
const ApiError = require('../../utils/apiError'); // DEV_URL
const { stepTimer } = require('../../utils/stepTimer');
const { postPurchaseOrderJournalEntries } = require('../../services/accounting/accountingEventService');
const { allocatePurchaseOrderToProject, allocationState } = require('../../services/inventory/poProjectAllocationService');
const { purchaseOrderPayments } = require('../../services/purchases/purchaseOrderPaymentService');
const { splitPurchaseVatByGroup, allocateVatToItems } = require('../../utils/vatTreatment');
const taxService = require('../../services/accounting/taxService');
const auditService = require('../../services/system/auditService');
const Vendor = require('../../models/vendor/vendor');

// Applies a PO's items to the products they reference: recomputes each product's moving-average
// cost (using stock levels BEFORE this purchase, same formula as before) and increments its stock
// in the PO's warehouse - in ONE pass per distinct product (grouped up front, since a single PO can
// have more than one line item for the same product), fetching and saving each product exactly
// once. Previously this was two separate passes (calculateMovingAverage, then updateStock) that
// each independently resolved variant -> product and re-fetched/re-saved per item; with items
// identifying their product directly, there is no variant indirection left to resolve, and no
// reason to touch the same product document twice.
const applyPurchaseToProducts = async (purchaseOrder, warehouseId, session) => {
  const itemsByProduct = new Map();

  for (const item of purchaseOrder.items) {
    const productId = item.productId.toString();
    if (!itemsByProduct.has(productId)) itemsByProduct.set(productId, []);
    itemsByProduct.get(productId).push(item);
  }

  // Non-recoverable VAT (utils/vatTreatment.js): each physical item's moving-average input must
  // include its own share of the invoice's VAT, using the EXACT SAME per-item split
  // postPurchaseOrderJournalEntries uses for the matching inventory debit line (splitPurchaseVatByGroup
  // + allocateVatToItems - never a second, independently-computed ratio), so Product.cost and the
  // ledger always agree in aggregate. Skipped entirely for a recoverable invoice (today's only
  // existing behavior) - no extra query, no change to its output.
  let vatShareByItem = null;
  if (purchaseOrder.vatTreatment === 'non_recoverable') {
    const productTypes = await Product.find({ _id: { $in: [...itemsByProduct.keys()] } })
      .select('type')
      .session(session)
      .lean();
    const typeById = new Map(productTypes.map(p => [p._id.toString(), p.type]));
    const isServiceItem = item => typeById.get(item.productId.toString()) === 'service';
    const { physicalSubtotal, physicalVat } = splitPurchaseVatByGroup({
      items: purchaseOrder.items,
      vatAmount: purchaseOrder.vatAmount,
      withholdingTaxAmount: purchaseOrder.withholdingTaxAmount,
      isServiceItem,
    });
    const physicalItems = purchaseOrder.items.filter(i => !isServiceItem(i));
    const shares = allocateVatToItems(physicalItems, physicalSubtotal, physicalVat);
    vatShareByItem = new Map();
    physicalItems.forEach((item, idx) => vatShareByItem.set(item, shares[idx]));
  }

  for (const [productId, items] of itemsByProduct) {
    const product = await Product.findById(productId).session(session);
    if (!product) throw new ApiError(`Product with ID ${productId} not found.`);

    // A service has no inventory/variant data at all (see docs/entities/products.md) - it cannot
    // be "purchased into stock", so none of the moving-average-cost/warehouse-stock logic below
    // applies. The model itself rejects a service document carrying any stock, so skipping this
    // entirely (rather than letting the push below trip that guard) is both correct and required.
    if (product.type === 'service') continue;

    // calc new cost = (t_available + t_purchased) / (q_available + q_purchased), moving average cost
    const q_available = (product.stock || []).reduce((sum, stock) => sum + stock.quantity, 0);
    const q_purchased = items.reduce((total, item) => total + item.starterQuantity, 0);
    // VAT-inclusive cost (utils/vatTreatment.js) when this invoice's VAT is non-recoverable - the
    // per-item VAT share folds into the moving-average input exactly as it folds into the inventory
    // debit line. Zero for a recoverable invoice (today's only existing behavior, unchanged).
    const t_purchased = items.reduce((total, item) => total + item.starterQuantity * item.unitPriceAfterDiscount + (vatShareByItem?.get(item) || 0), 0);
    // A product defined without a cost (cost is optional - productModel.js#cost) takes this
    // purchase's own unit cost: its existing stock has no known value to average with, and
    // treating it as cost 0 would understate every later issue.
    const hasCost = typeof product.cost === 'number' && Number.isFinite(product.cost);
    const t_available = hasCost ? q_available * product.cost : 0;
    const q_basis = hasCost ? q_available + q_purchased : q_purchased;

    product.cost = q_basis > 0 ? (t_available + t_purchased) / q_basis : product.cost;

    const stockEntry = product.stock.find(s => s.warehouse.toString() === warehouseId);
    if (stockEntry) {
      stockEntry.quantity += q_purchased;
    } else {
      product.stock.push({ warehouse: warehouseId, quantity: q_purchased });
    }

    await product.save({ session });
  }
};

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

    // `vatAmount`/`withholdingTaxAmount`/`grandTotal`/`totalAmount` are deliberately never
    // destructured here - only the percentages are ever accepted from a client; the model's own
    // pre('save') hook computes every derived amount from the real item totals (docs section "Do
    // not allow clients to manipulate the final total").
    const { vendorId, warehouseId, items, project, requisition, vatPercentage, vatTreatment, withholdingTaxPercentage, withholdingTaxCode, importReference, vatExemptReason } = req.body;

    // Withholding Tax (30 Nov 2026): a configured WHT rate (by code or percentage), else the vendor's
    // default - never applied to a vendor that is not subject to it unless chosen explicitly. A choice
    // that differs from the vendor's default is a tax override and is audited.
    const vendorDoc = vendorId ? await Vendor.findById(vendorId).select('whtApplicable whtTaxCode name vendorNumber').lean() : null;
    const wht = await taxService.resolveWht({ code: withholdingTaxCode || null, percentage: withholdingTaxPercentage, vendor: vendorDoc, appliesTo: 'purchase' });
    const vendorDefault = vendorDoc && vendorDoc.whtApplicable ? vendorDoc.whtTaxCode || null : null;
    const whtOverride = wht.source !== 'vendor' && (wht.code || null) !== vendorDefault && (withholdingTaxCode !== undefined || withholdingTaxPercentage !== undefined);

    if (!items || !Array.isArray(items) || items.length === 0) {
      throw new ApiError('Items must be a non-empty array');
    }

    // Create the purchase order first (before updating stock)
    // Payment Method/Account are never set at creation time (Change Request: "Remove Payment
    // Method from Purchase Invoice... Do not confuse the PI with the actual payment transaction") -
    // a new invoice is always created unpaid; paying it (by cash/bank account OR by consuming a
    // vendor Advanced Payment) happens exclusively afterward through the standalone payment-
    // recording workflow (PaymentController.js#createPurchasePayment), which already supports both
    // independently of this invoice's own paymentMethod field.
    const purchaseOrder = new PO({
      vendorId,
      warehouseId,
      items,
      project: project || null,
      requisition: requisition || null,
      vatPercentage,
      vatExemptReason: Number(vatPercentage) === 0 && vatExemptReason ? String(vatExemptReason).trim() : null,
      // VAT Accounting Treatment (utils/vatTreatment.js) - omitted keeps the schema's own
      // 'recoverable' default, so every existing caller/import that never sends this is unchanged.
      vatTreatment: vatTreatment || undefined,
      withholdingTaxPercentage: wht.ratePct,
      withholdingTaxCode: wht.code,
      importReference: importReference || undefined,
      createdBy: req.user._id,
    });

    await purchaseOrder.save({ session });
    if (whtOverride) {
      await auditService.record({
        user: req.user, module: 'ERP', entity: 'PurchaseOrder', entityId: purchaseOrder._id, entityLabel: purchaseOrder.code || null, action: 'tax.wht.override',
        before: { vendorDefaultWhtTaxCode: vendorDefault }, after: { whtTaxCode: wht.code, ratePct: wht.ratePct },
      }, { session });
    }
    code = purchaseOrder.code || null;
    timer.mark('validateAndSave');

    // Recompute moving-average cost and increment stock for every product this PO touches.
    await applyPurchaseToProducts(purchaseOrder, warehouseId, session);
    timer.mark('stock');

    // Automatic accounting engine - one business event (this PO) can produce more than one
    // JournalEntry (inventory receipt + WIP transfer, or service-to-WIP) - see
    // services/accounting/accountingEventService.js.
    await postPurchaseOrderJournalEntries(purchaseOrder, session);
    timer.mark('journals');

    // The received stock lines go on to the order's project (quantity side of PO_INVENTORY_TO_WIP),
    // in this same transaction - a failure leaves neither stock nor allocation behind.
    // `requireAvailableStock: false` - this is the quantity applyPurchaseToProducts just added a
    // moment ago, in this same transaction; a Purchase Order (a planned procurement) must never
    // fail to be CREATED over a stock-availability mismatch its own receipt just created (see
    // poProjectAllocationService.js's header comment on this flag).
    await allocatePurchaseOrderToProject(purchaseOrder._id, { userId: req.user._id, session, requireAvailableStock: false });
    timer.mark('projectAllocation');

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
