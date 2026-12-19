const http = require('http');
const mongoose = require('mongoose');
const express = require('express');

// Shared set-up for the workflow tests: the REAL routes (workflow, expenses, purchase orders, purchase
// and sales invoices, journal entries, notifications) behind a stubbed sign-in (header x-test-user),
// on a LOCAL MongoDB replica set (TEST_DB_URI) - never the configured database.

const ApiError = require('../../utils/apiError');
const authPath = require.resolve('../../controller/user/authController');
require.cache[authPath] = {
  id: authPath,
  filename: authPath,
  loaded: true,
  exports: {
    protect: async (req, res, next) => {
      const id = req.header('x-test-user');
      if (!id) return next(new ApiError('You are not logged in.', 401));
      req.user = await mongoose.model('User').findById(id);
      return req.user ? next() : next(new ApiError('Unknown user.', 401));
    },
    allowedTo: () => (req, res, next) => next(),
  },
};

const { AutomaticJournalAccountCodes: C } = require('../../utils/accountingConstants');

const M = {};
const A = {};
const U = {};
const D = {};
let server;

const models = {
  Warehouse: 'inventory/warehouseModel', // before Payment - see orderTaxAndPayment.test.js
  Payment: 'vendor/paymentModel',
  JournalEntry: 'accounting/journalEntryModel',
  ChartOfAccount: 'accounting/chartOfAccountModel',
  Vendor: 'vendor/vendor',
  User: 'userModel',
  Project: 'project/projectModel',
  Product: 'inventory/productModel',
  PurchaseOrder: 'vendor/purchaseOrder',
  SalesOrder: 'sales/salesOrderModel',
  Requisition: 'vendor/requisitionModel',
  Expense: 'expense/expenseModel',
  ExpenseCategory: 'expense/expenseCategoryModel',
  WorkflowDefinition: 'workflow/workflowDefinitionModel',
  WorkflowInstance: 'workflow/workflowInstanceModel',
  WorkflowHistory: 'workflow/workflowHistoryModel',
  Notification: 'system/notificationModel',
  AuditLog: 'system/auditLogModel',
  Attachment: 'system/attachmentModel',
};

const all = ['create', 'read', 'update'];
const perms = (...resources) => resources.map(([resource, actions = all]) => ({ resource, actions }));

async function setup(uri) {
  if (!/127\.0\.0\.1|localhost/.test(uri)) throw new Error('These tests run only against a local database.');
  await mongoose.connect(uri);
  await mongoose.connection.dropDatabase();
  for (const [name, file] of Object.entries(models)) M[name] = require(`../../models/${file}`); // eslint-disable-line
  require('../../models/payments/advancedPaymentModel');
  require('../../models/equity/shareholderModel');
  await Promise.all(Object.values(M).map(m => m.init()));

  const account = (k, code, name, type, parentGroupNameEn = null) => M.ChartOfAccount.create({ code, name, type, parentGroupNameEn }).then(a => (A[k] = a));
  await account('bank', '11000001', 'Bank Misr', 'asset', 'Cash & Cash Equivalents');
  await account('ar', C.accountsReceivableProjects, 'Accounts Receivable (Projects)', 'asset');
  await account('custAdv', C.customerAdvancesPayable, 'Customer Advances', 'liability');
  await account('suppliers', C.suppliers, 'Suppliers', 'liability');
  await account('inventory', C.materialsInventory, 'Materials Inventory', 'asset');
  await account('wipRaw', C.wipRawMaterials, 'PUC - Raw Materials', 'asset');
  await account('wipDesign', C.wipEngineeringDesign, 'PUC - Engineering & Design', 'asset');
  await account('inputVat', C.inputVat, 'Input VAT', 'asset');
  await account('vat', C.vatPayable, 'VAT Payable', 'liability');
  await account('whtPayable', C.withholdingTaxPayable, 'Withholding Taxes Payable', 'liability');
  await account('whtRec', C.withholdingTaxReceivable, 'Withholding Receivable', 'asset');
  await account('revenue', C.revenue, 'Revenue', 'revenue');
  await account('cogsRaw', C.costRawMaterials, 'Raw Materials', 'cogs');
  await account('rent', '61000001', 'Office Rent', 'expense');

  const user = (key, name, role, permissions = [], extra = {}) =>
    M.User.create({ name, email: `${key}@example.com`, role, type: 'online', permissions, systemMemberships: [{ system: 'ERP', role: role === 'bdm' ? 'bdm' : role, isActive: true }], ...extra }).then(u => (U[key] = u));
  const everything = perms(['expenses'], ['salesOrders'], ['purchaseOrders'], ['purchaseRequisitions'], ['journalEntries', [...all, 'createGeneral']]);
  const readAll = perms(['expenses', ['read']], ['salesOrders', ['read']], ['purchaseOrders', ['read']], ['purchaseRequisitions', ['read']], ['journalEntries', ['read']]);
  await user('admin', 'Adam Admin', 'admin');
  await user('clerk', 'Clara Clerk', 'moderator', everything);
  await user('clerk2', 'Cleo Clerk', 'moderator', everything);
  await user('reviewer', 'Rami Reviewer', 'operator', readAll);
  await user('approver', 'Aya Approver', 'bdm', readAll);
  await user('poster', 'Petra Poster', 'operator', everything);
  await user('md', 'Maged Director', 'admin');
  await user('outsider', 'Omar Outsider', 'viewer', readAll);
  await user('nomodule', 'Nora Nomodule', 'moderator', perms(['vendors', ['read']]));

  D.customer = await M.User.create({ name: 'Delta Builders', email: 'cust@example.com', role: 'user', type: 'online' });
  D.vendor = await M.Vendor.create({ name: 'Steel Co', contact: { phone: '01012345678' } });
  D.warehouse = await M.Warehouse.create({ name: 'Head Office', location: 'Cairo', balance: 1000000 });
  D.project = await M.Project.create({ projectNumber: 'PRJ001', name: 'Villa', customer: D.customer._id, contractValue: 100000, startDate: new Date('2026-01-01'), deliveryDate: new Date('2026-12-31'), averageCostLines: [{ account: A.cogsRaw._id, amount: 40000 }] });
  D.category = await M.ExpenseCategory.create({ name: 'Rent', nameAr: 'إيجار' });
  const any = () => new mongoose.Types.ObjectId();
  D.panel = await M.Product.create({ type: 'product', title: { en: 'Solar Panel', ar: 'لوح' }, description: { en: 'd', ar: 'د' }, price: 2000, cost: 100, category: any(), subcategory: any(), stock: [{ warehouse: D.warehouse._id, quantity: 100 }] });
  D.steel = await M.Product.create({ type: 'product', title: { en: 'Steel Bar', ar: 'حديد' }, description: { en: 'd', ar: 'د' }, price: 100, cost: 100, category: any(), subcategory: any(), stock: [{ warehouse: D.warehouse._id, quantity: 0 }] });

  const app = express();
  app.use(express.json());
  app.use('/workflow', require('../../routes/workflow/workflowRoute'));
  app.use('/notifications', require('../../routes/notificationRoute'));
  app.use('/expenses', require('../../routes/expenseRoutes'));
  app.use('/requisitions', require('../../routes/vendor/requisitionRoute'));
  app.use('/purchaseOrder', require('../../routes/po/poRoute'));
  app.use('/sale-orders', require('../../routes/sales/salesOrderRoute'));
  app.use('/journal-entries', require('../../routes/accounting/journalEntryRoute'));
  app.use('/import', require('../../routes/import'));
  app.use(require('../../middleware/errorMiddleware'));
  server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
}

async function teardown() {
  if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}

/** An HTTP call as a user: { status, body, data }. */
async function call(user, method, path, body, { raw = false } = {}) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method,
    headers: { ...(user ? { 'x-test-user': String(user._id) } : {}), ...(body && !(body instanceof FormData) ? { 'content-type': 'application/json' } : {}) },
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
  });
  if (raw) return res;
  const json = await res.json().catch(() => ({}));
  return { status: res.status, body: json, data: json.data };
}

let seq = 0;
const key = () => `req-${Date.now()}-${(seq += 1)}`;

const role = (r, ...actions) => ({ kind: 'role', role: r, actions });
const person = (u, ...actions) => ({ kind: 'user', user: String(u._id), actions });
/** entry (moderator) > review (operator) > approval (one person) > posting (one person) */
const standardStages = (poster = U.poster) => [
  { code: 'entry', name: 'Data Entry', allowEditing: true, allowParking: true, access: [role('moderator', 'view', 'edit', 'park', 'complete')] },
  { code: 'review', name: 'Finance Review', allowEditing: false, allowParking: true, allowReturning: true, access: [role('operator', 'view', 'park', 'complete', 'return', 'reassign')] },
  { code: 'approval', name: 'Management Approval', approvalRequired: true, allowRejecting: true, allowReturning: true, blockCreator: true, access: [person(U.approver, 'view', 'approve', 'reject', 'return')] },
  { code: 'posting', name: 'Posting', isPosting: true, allowReturning: true, access: [person(poster, 'view', 'post', 'return')] },
];

async function must(promise, status) {
  const res = await promise;
  if (res.status !== status && !(status === undefined && res.status < 300)) throw new Error(`expected ${status || '2xx'}, got ${res.status}: ${JSON.stringify(res.body).slice(0, 500)}`);
  return res.data;
}

/** Creates, configures and activates a version through the API; returns it. */
async function activate(moduleKey, stages) {
  const created = await must(call(U.admin, 'POST', '/workflow/definitions', { module: moduleKey }));
  await must(call(U.admin, 'PATCH', `/workflow/definitions/${created._id}`, { stages }));
  return (await must(call(U.admin, 'POST', `/workflow/definitions/${created._id}/activate`))).definition;
}

const start = (user, moduleKey, data, action = 'save', extra = {}) => call(user, 'POST', '/workflow/instances', { module: moduleKey, data, action, requestId: key(), ...extra });
const act = (user, doc, action, extra = {}) => call(user, 'POST', `/workflow/instances/${doc._id}/actions/${action}`, { revision: doc.revision, requestId: key(), ...extra });

async function reset() {
  await Promise.all([M.WorkflowDefinition, M.WorkflowInstance, M.WorkflowHistory, M.Notification, M.Expense, M.JournalEntry, M.Requisition, M.PurchaseOrder, M.SalesOrder, M.Payment, M.Attachment, M.AuditLog].map(m => m.collection.deleteMany({})));
}

const expenseData = (extra = {}) => ({ vendor: String(D.vendor._id), expenseAccount: String(A.rent._id), category: String(D.category._id), amount: 10000, vatPercentage: 14, date: '2026-09-01', reference: 'SEP-RENT', notes: 'September rent', ...extra });

/** An entry's lines as [account key, debit, credit], in a fixed order. */
const linesOf = entry => entry.lines.map(l => [Object.keys(A).find(k => String(A[k]._id) === String(l.account?._id || l.account)), l.debit, l.credit]).sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1]);

module.exports = { M, A, U, D, setup, teardown, reset, call, must, key, role, person, standardStages, activate, start, act, expenseData, linesOf };
