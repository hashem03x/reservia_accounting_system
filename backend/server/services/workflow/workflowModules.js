const mongoose = require('mongoose');
const { validationResult } = require('express-validator');
const { Resources, Actions } = require('../../utils/appConstant');
const { computeOrderTotals, round2 } = require('../../utils/orderTotals');
const taxService = require('../accounting/taxService');

// What the workflow engine needs to know about each kind of document. The engine itself is the same
// for all of them; everything module-specific is here:
//   keys/lineKeys  the input a draft may hold (anything else a client sends is dropped)
//   validators     the module's EXISTING request validators - a document that leaves its first stage
//                  satisfies exactly what the normal create endpoint requires
//   fields         what an administrator can mark as required at a stage
//   post           runs the EXISTING creation/posting service inside the workflow's transaction
//   linked         (Purchase Order only) the document has a real draft of its own
// Nothing here calculates or posts accounting by itself.

const id = v => (v && typeof v === 'object' && v._id ? String(v._id) : v ? String(v) : null);
const isId = v => mongoose.Types.ObjectId.isValid(id(v) || '');
const model = name => mongoose.model(name);
const num = v => Number(v) || 0;

/** A JSON copy without operator-like keys ('$set', 'a.b') at any depth. */
function clean(value) {
  if (Array.isArray(value)) return value.slice(0, 500).map(clean);
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === 'object') {
    if (value._bsontype) return String(value);
    const out = {};
    for (const [k, v] of Object.entries(value)) if (!k.startsWith('$') && !k.includes('.') && k !== '__proto__' && v !== undefined) out[k] = clean(v);
    return out;
  }
  return value;
}
const pick = (src, keys) => Object.fromEntries(keys.filter(k => src && src[k] !== undefined).map(k => [k, src[k]]));

async function lean(name, ref, select) {
  if (!isId(ref)) return null;
  return model(name).findById(id(ref)).select(select).lean();
}
async function productMap(ids) {
  const wanted = [...new Set(ids.filter(isId).map(id))];
  const rows = wanted.length ? await model('Product').find({ _id: { $in: wanted } }).select('-cost').lean() : [];
  return Object.fromEntries(rows.map(p => [String(p._id), p]));
}
const productName = p => (p?.title && typeof p.title === 'object' ? { en: p.title.en || p.title.ar || '', ar: p.title.ar || p.title.en || '' } : { en: String(p?.title || ''), ar: String(p?.title || '') });
const projectLabel = p => (p ? [p.projectNumber, p.name].filter(v => v !== undefined && v !== null && v !== '').join(' - ') : null);
const accountLabel = a => (a ? `${a.code} - ${a.name}` : null);

// The order models' own line formula: percentage or fixed discount per unit, times the quantity.
const lineNet = i => {
  const price = num(i.unitPrice);
  const discount = num(i.itemDiscount?.value);
  const unit = !i.itemDiscount?.type || i.itemDiscount.type === 'percentage' ? price - (price * discount) / 100 : price - discount;
  return unit * num(i.starterQuantity);
};

// The same Withholding Tax resolution the posting service runs, for the amount shown while the document
// is still a draft. A rate that cannot be resolved yet is shown as none; posting reports it properly.
async function whtPreview(data, vendor, appliesTo) {
  try {
    return (await taxService.resolveWht({ code: data.withholdingTaxCode || null, percentage: data.withholdingTaxPercentage, vendor, appliesTo })).ratePct || 0;
  } catch (err) {
    return 0;
  }
}

// One labelled value / one table column of the read-only document view.
const F = (key, en, ar, value, type = 'text') => ({ key, label: { en, ar }, value: value === undefined || value === '' ? null : value, type });
const C = (key, en, ar, type = 'text') => ({ key, label: { en, ar }, type });

const orderColumns = [C('item', 'Item', 'الصنف', 'i18n'), C('quantity', 'Quantity', 'الكمية', 'number'), C('unitPrice', 'Unit price', 'سعر الوحدة', 'money'), C('discount', 'Discount', 'الخصم'), C('total', 'Total', 'الإجمالي', 'money')];
const discountText = i => (num(i.itemDiscount?.value) ? `${num(i.itemDiscount.value)}${!i.itemDiscount.type || i.itemDiscount.type === 'percentage' ? '%' : ''}` : '');
const orderRows = (items, products, key) =>
  items.map(i => ({ item: productName(products[id(i[key])]), quantity: num(i.starterQuantity), unitPrice: num(i.unitPrice), discount: discountText(i), total: round2(lineNet(i)) }));
const taxFields = (data, totals, whtRate) => [
  F('subtotal', 'Subtotal', 'الإجمالي قبل الضريبة', totals.subtotal, 'money'),
  F('vat', `VAT (${num(data.vatPercentage)}%)`, `الضريبة (${num(data.vatPercentage)}%)`, totals.vatAmount, 'money'),
  ...(data.vatExemptReason && !num(data.vatPercentage) ? [F('vatExemptReason', 'Reason for 0% VAT', 'سبب ضريبة 0%', data.vatExemptReason)] : []),
  ...(totals.withholdingTaxAmount ? [F('wht', `Withholding tax (${whtRate}%)`, `ضريبة الخصم (${whtRate}%)`, -totals.withholdingTaxAmount, 'money')] : []),
  F('total', 'Total', 'الإجمالي', totals.total, 'money'),
];

async function journalEntriesOf(documentId, session) {
  const rows = await model('JournalEntry')
    .collection.find({ $or: [{ sourceId: documentId }, { triggeredBySalesOrder: documentId }] }, { session, projection: { _id: 1 } })
    .toArray();
  return rows.map(r => r._id);
}

const requirable = (...rows) => rows.map(([key, en, ar]) => ({ key, label: { en, ar } }));
const ATTACHMENTS = ['attachments', 'At least one attachment', 'مرفق واحد على الأقل'];

/* eslint-disable global-require -- each module's services are loaded on first use (they require this
   codebase's models in an order that matters, and most requests touch one module only) */
const MODULES = {
  expense: {
    key: 'expense',
    label: { en: 'Expenses', ar: 'النفقات' },
    singular: { en: 'Expense', ar: 'نفقة' },
    numberPrefix: 'WF-EXP',
    resource: Resources.expenses,
    postPermission: { resource: Resources.expenses, action: Actions.create },
    postsToLedger: true,
    documentType: 'Expense',
    attachmentsMoveTo: null,
    keys: ['expenseType', 'vendor', 'expenseAccount', 'liabilityAccount', 'cashAccount', 'category', 'amount', 'vatPercentage', 'vatTreatment', 'withholdingTaxCode', 'withholdingTaxPercentage', 'date', 'reference', 'notes', 'payment'],
    validators: () => require('../../utils/validators/expenseValidator').createExpenseValidator,
    fields: requirable(
      ['category', 'Expense category', 'تصنيف المصروف'],
      ['reference', 'Reference', 'المرجع'],
      ['notes', 'Notes', 'ملاحظات'],
      ['date', 'Date', 'التاريخ'],
      ['payment.paymentAccount', 'Payment method', 'طريقة الدفع'],
      ATTACHMENTS
    ),
    async describe(data) {
      const [vendor, account, liability, category, payAccount, cashAccount] = await Promise.all([
        lean('Vendor', data.vendor, 'name vendorNumber whtApplicable whtTaxCode contact'),
        lean('ChartOfAccount', data.expenseAccount, 'code name nameAr'),
        lean('ChartOfAccount', data.liabilityAccount, 'code name nameAr'),
        lean('ExpenseCategory', data.category, 'name nameAr'),
        lean('ChartOfAccount', data.payment?.paymentAccount, 'code name nameAr'),
        lean('ChartOfAccount', data.cashAccount, 'code name nameAr'),
      ]);
      const isCharges = data.expenseType === 'charges';
      const isVendor = !['salary', 'liability', 'charges'].includes(data.expenseType);
      const base = round2(num(data.amount));
      const { vatAmount, total } = computeOrderTotals({ subtotal: base, vatPercentage: data.vatPercentage });
      const whtRate = isVendor ? await whtPreview(data, vendor, ['expense', 'purchase']) : 0;
      const wht = round2((base * whtRate) / 100);
      const typeLabel = { vendor: { en: 'Vendor expense', ar: 'مصروف لمورد' }, salary: { en: 'Salary expense', ar: 'مصروف رواتب' }, liability: { en: 'Liability expense', ar: 'مصروف خصوم' }, charges: { en: 'Charges (paid from cash)', ar: 'رسوم (مدفوعة من النقدية)' } }[data.expenseType || 'vendor'];
      return {
        summary: { partyName: isVendor ? vendor?.name || null : data.expenseType === 'salary' ? 'Salaries' : isCharges ? accountLabel(cashAccount) : accountLabel(liability), projectLabel: null, amount: round2(total - wht), currency: 'EGP', date: data.date || null, reference: data.reference || null },
        refs: { vendor, category },
        fields: [
          F('expenseType', 'Type', 'النوع', typeLabel, 'i18n'),
          ...(isVendor ? [F('vendor', 'Vendor', 'البائع', vendor && `${vendor.name}${vendor.vendorNumber != null ? ` (${vendor.vendorNumber})` : ''}`)] : []),
          ...(data.expenseType === 'liability' ? [F('liabilityAccount', 'Liability account', 'حساب الالتزام', accountLabel(liability))] : []),
          ...(isCharges ? [F('cashAccount', 'Paid from', 'مدفوع من', accountLabel(cashAccount))] : []),
          F('expenseAccount', 'Expense account', 'حساب المصروف', accountLabel(account)),
          F('category', 'Category', 'التصنيف', category && { en: category.name, ar: category.nameAr || category.name }, 'i18n'),
          F('date', 'Date', 'التاريخ', data.date, 'date'),
          // A charges amount is the full sum paid (VAT not split out): only the total below applies.
          ...(isCharges ? [] : [
            F('amount', 'Amount before VAT', 'المبلغ قبل الضريبة', base, 'money'),
            F('vat', `VAT (${num(data.vatPercentage)}%)`, `الضريبة (${num(data.vatPercentage)}%)`, vatAmount, 'money'),
          ]),
          ...(wht > 0 ? [F('wht', `Withholding tax (${whtRate}%)`, `ضريبة الخصم (${whtRate}%)`, -wht, 'money')] : []),
          isCharges ? F('total', 'Total paid (VAT included)', 'إجمالي المدفوع (شامل الضريبة)', round2(total), 'money') : F('total', 'Payable', 'المستحق', round2(total - wht), 'money'),
          F('reference', 'Reference', 'المرجع', data.reference),
          ...(data.payment?.paymentAccount ? [F('payment', 'Paid at posting from', 'يُدفع عند الترحيل من', accountLabel(payAccount))] : []),
          F('notes', 'Notes', 'ملاحظات', data.notes),
        ],
        lines: null,
      };
    },
    async post(data, { creator, session }) {
      const expense = await require('../expenses/expenseService').createExpense(data, creator._id, session);
      return { documentId: expense._id, documentNumber: data.reference || null, journalEntries: await journalEntriesOf(expense._id, session) };
    },
  },

  salesOrder: {
    key: 'salesOrder',
    label: { en: 'Sales Invoices', ar: 'فواتير المبيعات' },
    singular: { en: 'Sales Invoice', ar: 'فاتورة مبيعات' },
    numberPrefix: 'WF-SO',
    resource: Resources.salesOrders,
    postPermission: { resource: Resources.salesOrders, action: Actions.create },
    postsToLedger: true,
    documentType: 'SalesOrder',
    attachmentsMoveTo: 'SalesOrder',
    keys: ['customer', 'warehouse', 'project', 'items', 'isPrepaid', 'isCodOrder', 'paidAmount', 'shippingCost', 'paymentMethod', 'paymentAccount', 'vatPercentage', 'vatExemptReason', 'withholdingTaxPercentage'],
    lineKeys: ['product', 'unitPrice', 'itemDiscount', 'starterQuantity'],
    validators: () => require('../../utils/validators/salesValidator').createCashierSalesOrderValidator,
    fields: requirable(['shippingCost', 'Shipping cost', 'تكلفة الشحن'], ATTACHMENTS),
    async describe(data) {
      const items = data.items || [];
      const [customer, project, warehouse, products] = await Promise.all([
        lean('User', data.customer, 'name phone email customerNumber balance addresses'),
        lean('Project', data.project, 'projectNumber name'),
        lean('Warehouse', data.warehouse, 'name'),
        productMap(items.map(i => i.product)),
      ]);
      const totals = computeOrderTotals({ subtotal: round2(items.reduce((s, i) => s + lineNet(i), 0)), vatPercentage: data.vatPercentage, withholdingTaxPercentage: data.withholdingTaxPercentage });
      return {
        summary: { partyName: customer?.name || null, projectLabel: projectLabel(project), amount: totals.total, currency: 'EGP', date: null, reference: null },
        refs: { customer, project, products },
        fields: [F('customer', 'Customer', 'العميل', customer?.name), F('project', 'Project', 'المشروع', projectLabel(project)), F('warehouse', 'Warehouse', 'المخزن', warehouse?.name), ...taxFields(data, totals, num(data.withholdingTaxPercentage))],
        lines: { columns: orderColumns, rows: orderRows(items, products, 'product') },
      };
    },
    async post(data, { creator, session }) {
      const order = await require('../sales/salesOrderCreation.service').createSalesOrder(
        {
          ...data,
          vatExemptReason: Number(data.vatPercentage) === 0 && data.vatExemptReason ? String(data.vatExemptReason).trim() : null,
          createdBy: creator._id,
          employee: creator._id,
        },
        { session }
      );
      return { documentId: order._id, documentNumber: order.code, journalEntries: await journalEntriesOf(order._id, session) };
    },
  },

  purchaseOrder: {
    key: 'purchaseOrder',
    label: { en: 'Purchase Orders', ar: 'أوامر الشراء' },
    singular: { en: 'Purchase Order', ar: 'أمر شراء' },
    numberPrefix: 'WF-PO',
    resource: Resources.purchaseRequisitions,
    // Opening a Purchase Order keeps its own existing permission (go-live D1/F8), and its final step
    // opens the order for invoicing: a Purchase Order never has a journal entry.
    postPermission: { resource: Resources.purchaseRequisitions, action: Actions.approve },
    postsToLedger: false,
    documentType: 'Requisition',
    attachmentsMoveTo: null,
    keys: ['vendorId', 'project', 'items', 'notes', 'issueDate', 'paymentTerms', 'vatPercentage', 'vatExemptReason'],
    lineKeys: ['product', 'description', 'quantity', 'unit', 'unitPrice'],
    validators: () => require('../../utils/validators/requisitionValidators').createRequisitionValidators,
    fields: requirable(['notes', 'Notes', 'ملاحظات'], ['paymentTerms', 'Vendor payment terms', 'شروط سداد المورد'], ATTACHMENTS),
    async describe(data) {
      const items = data.items || [];
      const [vendor, project, products] = await Promise.all([lean('Vendor', data.vendorId, 'name vendorNumber contact'), lean('Project', data.project, 'projectNumber name'), productMap(items.map(i => i.product))]);
      const amount = round2(items.reduce((s, i) => s + round2(num(i.quantity) * num(i.unitPrice)), 0));
      const totals = computeOrderTotals({ subtotal: amount, vatPercentage: data.vatPercentage });
      return {
        summary: { partyName: vendor?.name || null, projectLabel: projectLabel(project), amount, currency: 'EGP', date: data.issueDate || null, reference: null },
        refs: { vendor, project, products },
        fields: [
          F('vendor', 'Vendor', 'البائع', vendor?.name),
          F('project', 'Project', 'المشروع', projectLabel(project)),
          F('issueDate', 'Issue date', 'تاريخ الإصدار', data.issueDate, 'date'),
          F('amount', 'Amount', 'القيمة', amount, 'money'),
          F('vat', `VAT estimate (${num(data.vatPercentage)}%)`, `تقدير الضريبة (${num(data.vatPercentage)}%)`, totals.vatAmount, 'money'),
          F('notes', 'Notes', 'ملاحظات', data.notes),
        ],
        lines: {
          columns: [C('item', 'Product / service', 'المنتج / الخدمة', 'i18n'), C('notes', 'Notes', 'ملاحظات'), C('quantity', 'Quantity', 'الكمية', 'number'), C('unit', 'Unit', 'الوحدة'), C('unitPrice', 'Unit price', 'سعر الوحدة', 'money'), C('total', 'Total', 'الإجمالي', 'money')],
          rows: items.map(i => ({ item: productName(products[id(i.product)]), notes: i.description || '', quantity: num(i.quantity), unit: i.unit || '', unitPrice: num(i.unitPrice), total: round2(num(i.quantity) * num(i.unitPrice)) })),
        },
      };
    },
    linked: {
      async create(data, { creator, session }) {
        const doc = await require('../vendor/requisitionService').createRequisition(data, { userId: creator._id, session });
        return { documentId: doc._id, documentNumber: doc.code };
      },
      async read(documentId, session) {
        const doc = await model('Requisition').collection.findOne({ _id: new mongoose.Types.ObjectId(String(documentId)) }, { session });
        if (!doc) return null;
        const data = clean(pick(doc, MODULES.purchaseOrder.keys));
        if (data.paymentTerms === null) delete data.paymentTerms;
        data.items = (data.items || []).map(i => pick(i, MODULES.purchaseOrder.lineKeys));
        return data;
      },
      update: (documentId, data, { session }) => require('../vendor/requisitionService').updateRequisition(documentId, data, { session }),
      cancel: (documentId, { session }) => require('../vendor/requisitionService').cancelRequisition(documentId, { session, release: false }),
      afterCancel: doc => require('../vendor/requisitionService').releaseDealEngineQuantity(doc),
    },
    async post(data, { user, session, instance }) {
      const doc = await require('../vendor/requisitionService').openRequisition(instance.documentId, { userId: user._id, session });
      return { documentId: doc._id, documentNumber: doc.code, journalEntries: [] };
    },
  },

  purchaseInvoice: {
    key: 'purchaseInvoice',
    label: { en: 'Purchase Invoices', ar: 'فواتير المشتريات' },
    singular: { en: 'Purchase Invoice', ar: 'فاتورة مشتريات' },
    numberPrefix: 'WF-PI',
    resource: Resources.purchaseOrders,
    postPermission: { resource: Resources.purchaseOrders, action: Actions.create },
    postsToLedger: true,
    documentType: 'PurchaseOrder',
    attachmentsMoveTo: 'PurchaseOrder',
    keys: ['vendorId', 'warehouseId', 'project', 'requisition', 'items', 'vatPercentage', 'vatTreatment', 'vatExemptReason', 'withholdingTaxPercentage', 'withholdingTaxCode'],
    lineKeys: ['productId', 'unitPrice', 'itemDiscount', 'starterQuantity'],
    validators: () => require('../../utils/validators/poValidator').createPurchaseOrderValidate,
    fields: requirable(ATTACHMENTS),
    async describe(data) {
      const items = data.items || [];
      const [vendor, project, warehouse, requisition, products] = await Promise.all([
        lean('Vendor', data.vendorId, 'name vendorNumber whtApplicable whtTaxCode contact'),
        lean('Project', data.project, 'projectNumber name'),
        lean('Warehouse', data.warehouseId, 'name'),
        isId(data.requisition) ? model('Requisition').findById(id(data.requisition)) : null,
        productMap(items.map(i => i.productId)),
      ]);
      const whtRate = await whtPreview(data, vendor, 'purchase');
      const totals = computeOrderTotals({ subtotal: round2(items.reduce((s, i) => s + lineNet(i), 0)), vatPercentage: data.vatPercentage, withholdingTaxPercentage: whtRate });
      return {
        summary: { partyName: vendor?.name || null, projectLabel: projectLabel(project), amount: totals.total, currency: 'EGP', date: null, reference: requisition?.code || null },
        refs: { vendor, project, products, requisition: requisition ? requisition.toJSON() : null },
        fields: [
          F('vendor', 'Vendor', 'البائع', vendor?.name),
          F('requisition', 'Purchase Order', 'أمر الشراء', requisition?.code),
          F('project', 'Project', 'المشروع', projectLabel(project)),
          F('warehouse', 'Warehouse', 'المخزن', warehouse?.name),
          ...taxFields(data, totals, whtRate),
        ],
        lines: { columns: orderColumns, rows: orderRows(items, products, 'productId') },
      };
    },
    async post(data, { user, creator, session }) {
      const invoice = await require('../purchases/purchaseInvoiceCreation.service').createPurchaseInvoice(data, { user, createdBy: creator._id, session });
      return { documentId: invoice._id, documentNumber: invoice.code, journalEntries: await journalEntriesOf(invoice._id, session) };
    },
  },

  journalEntry: {
    key: 'journalEntry',
    label: { en: 'Journal Entries (GL posting)', ar: 'القيود اليومية (الترحيل)' },
    singular: { en: 'Journal Entry', ar: 'قيد يومية' },
    numberPrefix: 'WF-JE',
    resource: Resources.journalEntries,
    postPermission: { resource: Resources.journalEntries, action: Actions.update },
    postsToLedger: true,
    documentType: 'JournalEntry',
    attachmentsMoveTo: 'JournalEntry',
    keys: ['date', 'description', 'reference', 'project', 'classification', 'lines', 'currency', 'exchangeRate'],
    lineKeys: ['account', 'subAccount', 'description', 'partyType', 'partyNumber', 'debit', 'credit', 'transactionDebit', 'transactionCredit'],
    validators: () => require('../../utils/validators/journalEntryValidators').createJournalEntryValidators,
    fields: requirable(['reference', 'Reference', 'المرجع'], ['description', 'Description', 'الوصف'], ['date', 'Date', 'التاريخ'], ATTACHMENTS),
    async describe(data) {
      const lines = data.lines || [];
      const ids = [...new Set(lines.map(l => id(l.account)).filter(isId))];
      const [project, accounts] = await Promise.all([lean('Project', data.project, 'projectNumber name'), ids.length ? model('ChartOfAccount').find({ _id: { $in: ids } }).select('code name nameAr type').lean() : []]);
      const byId = Object.fromEntries(accounts.map(a => [String(a._id), a]));
      const foreign = lines.some(l => l.transactionDebit != null || l.transactionCredit != null);
      const debitOf = l => num(foreign ? l.transactionDebit : l.debit);
      const creditOf = l => num(foreign ? l.transactionCredit : l.credit);
      const currency = String(data.currency || 'EGP').toUpperCase();
      const debit = round2(lines.reduce((s, l) => s + debitOf(l), 0));
      const credit = round2(lines.reduce((s, l) => s + creditOf(l), 0));
      return {
        summary: { partyName: data.description || null, projectLabel: projectLabel(project), amount: debit, currency, date: data.date || null, reference: data.reference || null },
        refs: { project, accounts: byId },
        fields: [
          F('date', 'Date', 'التاريخ', data.date, 'date'),
          F('classification', 'Project / G&A', 'مشروع / عمومية', data.project ? projectLabel(project) : 'G&A'),
          F('reference', 'Reference', 'المرجع', data.reference),
          F('currency', 'Currency', 'العملة', currency),
          F('debit', 'Total debit', 'إجمالي المدين', debit, 'amount'),
          F('credit', 'Total credit', 'إجمالي الدائن', credit, 'amount'),
          F('description', 'Description', 'الوصف', data.description),
        ],
        lines: {
          columns: [C('account', 'Account', 'الحساب'), C('party', 'Sub account', 'الحساب الفرعي'), C('description', 'Description', 'الوصف'), C('debit', 'Debit', 'مدين', 'amount'), C('credit', 'Credit', 'دائن', 'amount')],
          rows: lines.map(l => ({ account: accountLabel(byId[id(l.account)]), party: l.partyNumber != null && l.partyNumber !== '' ? String(l.partyNumber) : '', description: l.description || '', debit: debitOf(l), credit: creditOf(l) })),
        },
      };
    },
    async post(data, { user, creator, session }) {
      const service = require('../accounting/manualJournalEntryService');
      const draft = await service.createManualJournalEntry(data, { userId: creator._id, session });
      const entry = await service.postManualJournalEntry(draft._id, { userId: user._id, session });
      return { documentId: entry._id, documentNumber: String(entry.entryNumber), journalEntries: [entry._id] };
    },
  },
};
/* eslint-enable global-require */

const moduleOf = key => (Object.prototype.hasOwnProperty.call(MODULES, key) ? MODULES[key] : null);

/** The allowed input of a draft, and nothing else. */
function sanitizeDraft(moduleKey, input) {
  const m = MODULES[moduleKey];
  const data = clean(pick(input || {}, m.keys));
  const listKey = moduleKey === 'journalEntry' ? 'lines' : 'items';
  if (m.lineKeys && data[listKey] !== undefined) data[listKey] = (Array.isArray(data[listKey]) ? data[listKey] : []).filter(l => l && typeof l === 'object').map(l => pick(l, m.lineKeys));
  return data;
}

/**
 * Runs the module's own request validators over a draft, as the user who created it (a G&A journal
 * entry, for one, depends on the creator's permission). Returns [{ field, message }].
 */
async function validateDraft(moduleKey, data, creator) {
  const req = { body: JSON.parse(JSON.stringify(data || {})), params: {}, query: {}, headers: {}, cookies: {}, user: creator };
  for (const chain of MODULES[moduleKey].validators()) {
    if (typeof chain?.run !== 'function') continue; // the trailing validatorMiddleware
    // eslint-disable-next-line no-await-in-loop
    await chain.run(req);
  }
  return validationResult(req)
    .array({ onlyFirstError: true })
    .map(e => ({ field: e.path || e.param || null, message: e.msg }));
}

const valueAt = (data, path) => path.split('.').reduce((v, k) => (v == null ? undefined : v[k]), data);

/** The stage's own required fields that are still empty. */
function missingRequired(moduleKey, stage, data, attachmentCount) {
  const labels = new Map(MODULES[moduleKey].fields.map(f => [f.key, f.label]));
  // A charges expense's payment method is its (mandatory) cash account; it has no `payment` object.
  const notApplicable = moduleKey === 'expense' && data?.expenseType === 'charges' ? 'payment.paymentAccount' : null;
  return (stage.requiredFields || [])
    .filter(key => key !== notApplicable)
    .filter(key => {
      if (key === 'attachments') return !attachmentCount;
      const v = valueAt(data || {}, key);
      return v === undefined || v === null || (Array.isArray(v) && !v.length) || (typeof v === 'string' && !v.trim());
    })
    .map(key => ({ field: key, message: `${labels.get(key)?.en || key} is required at this stage.` }));
}

module.exports = { MODULES, moduleOf, sanitizeDraft, validateDraft, missingRequired };
