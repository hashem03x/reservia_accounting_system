// 'paymob-online'/'paymob-offline' and 'shopify-payments' are legacy values from the old
// storefront/Shopify-integration checkout paths (both removed) - kept in the enum only so
// historical payments remain valid/readable. paymentModel.js's pre('save') hook still applies a
// Paymob-specific processing fee to the paymob-* values, which matters for legacy payment records.
exports.PaymentMethods = ['cash', 'wallet', 'instapay', 'band_transfer', 'fawry', 'paymob-online', 'paymob-offline', 'main-bank', 'Banque Misr Deposit', 'shopify-payments'];

// Sales Order's own "how will this order be paid" selection at creation time - a distinct concept
// from the `Payment` model's `paymentMethod` above (a record of an actual payment transaction).
// A discriminator, not a list of concrete methods (see docs section "Payment Methods Must Come
// From Chart of Accounts"): 'account' means "paid via a Cash/Cash-Equivalent ChartOfAccount",
// which account is recorded separately in `SalesOrder.paymentAccount`. 'advanced_payment' means
// "paid via the customer's AdvancedPayment balance" (unrelated to Chart of Accounts entirely -
// see services/payments/advancedPaymentService.js). The old hardcoded cash/wallet/fawry/etc. list
// is deliberately not reused here - it never actually drove any Sales-Order-level behavior (only
// `=== 'advanced_payment'` ever did), and a real Chart of Accounts account now plays that role.
exports.SalesOrderPaymentMethods = ['account', 'advanced_payment'];

exports.expensesCategories = [
  'office-supplies',
  'operating-expenses',
  'management-expenses',
  'travel',
  'salaries',
  'marketing',
  'utilities',
  'rent',
  'dividend',
  'cleaning-and-hosting',
  'others',
  'finance-charges',
];

exports.Resources = {
  categories: 'categories',
  subcategories: 'subcategories',
  products: 'products',
  reports: 'reports',
  cash: 'cash',
  inventories: 'inventories',
  vendors: 'vendors',
  customers: 'customers',
  purchaseOrders: 'purchaseOrders',
  salesOrders: 'salesOrders',
  // The new pre-invoice "Purchase Order" document (internally named Requisition to avoid
  // colliding with the existing `purchaseOrders` resource above, which the UI now labels
  // "Purchase Invoices" - see models/vendor/requisitionModel.js's header comment).
  purchaseRequisitions: 'purchaseRequisitions',
  // Projected Cash Flow Forecasting (Phase 1 - read-only; Phase 2 adds payment-schedule
  // management under this same resource, mirroring purchaseRequisitions' single-resource pattern).
  cashFlowForecast: 'cashFlowForecast',
  inventoryTransfers: 'inventoryTransfers',
  expenses: 'expenses',
  users: 'users',
  permissions: 'permissions',
  customization: 'customization',
  coupons: 'coupons',
  transactions: 'transactions',
  governorates: 'governorates',
  warehouses: 'warehouses',
  transfers: 'transfers',
  stock: 'stock',
  variants: 'variants',
  roles: 'roles',
  databaseExport: 'databaseExport',
  projects: 'projects',
  accounts: 'accounts',
  journalEntries: 'journalEntries',
  advancedPayments: 'advancedPayments',
  shareholders: 'shareholders',
  // Currency Manager (Accounting -> Currencies). Reading the list is also allowed with
  // journalEntries:read (the Journal Entry form needs it) - see routes/accounting/currencyRoute.js.
  currencies: 'currencies',
};

exports.Actions = {
  read: 'read',
  create: 'create',
  update: 'update',
  delete: 'delete',
  // Journal Entry Project / General selection (docs section "Journal Entry Project Selection -
  // Project or General"): creating a manual Journal Entry with NO project ("General") is a
  // separate, more sensitive action than ordinary journalEntries:create, gated to only the role(s)
  // explicitly granted it below (adminPermission only) - see journalEntryValidators.js#projectRequired.
  createGeneral: 'createGeneral',
  // Purchase order Draft -> Open (go-live F8): deliberately separate from purchaseRequisitions:
  // update, which only ever meant "can edit a draft". Before this, the same update permission let
  // whoever drafted a PO also open/approve it. Only a role that should actually approve money
  // leaving the company gets this - see adminPermission below; po_drafter/viewer never do.
  approve: 'approve',
};

exports.adminPermission = [
  { resource: 'categories', actions: ['create', 'delete', 'read', 'update'] },
  { resource: 'subcategories', actions: ['create', 'delete', 'read', 'update'] },
  { resource: 'products', actions: ['create', 'delete', 'read', 'update'] },
  { resource: 'reports', actions: [] },
  { resource: 'cash', actions: [] },
  { resource: 'inventories', actions: ['read'] },
  { resource: 'vendors', actions: ['create', 'delete', 'read', 'update'] },
  { resource: 'customers', actions: ['create', 'delete', 'read', 'update'] },
  { resource: 'purchaseOrders', actions: ['create', 'read', 'update'] },
  { resource: 'salesOrders', actions: ['create', 'read', 'update'] },
  { resource: 'purchaseRequisitions', actions: ['create', 'read', 'update'] },
  { resource: 'cashFlowForecast', actions: ['read'] },
  { resource: 'inventoryTransfers', actions: ['create', 'delete', 'read', 'update'] },
  { resource: 'expenses', actions: [] },
  { resource: 'users', actions: ['create', 'delete', 'read', 'update'] },
  { resource: 'permissions', actions: ['create', 'delete', 'read', 'update'] },
  { resource: 'customization', actions: ['create', 'delete', 'read', 'update'] },
  { resource: 'coupons', actions: ['create', 'delete', 'read', 'update'] },
  { resource: 'transactions', actions: ['read'] },
  { resource: 'governorates', actions: ['create', 'delete', 'read', 'update'] },
  { resource: 'projects', actions: ['create', 'delete', 'read', 'update'] },
  { resource: 'accounts', actions: ['create', 'delete', 'read', 'update'] },
  { resource: 'journalEntries', actions: ['create', 'read', 'update', 'createGeneral'] },
  { resource: 'advancedPayments', actions: ['create', 'delete', 'read', 'update'] },
  { resource: 'currencies', actions: ['create', 'delete', 'read', 'update'] },
];

exports.moderatorPermission = [
  { resource: 'vendors', actions: ['create', 'read', 'update'] },
  { resource: 'purchaseOrders', actions: ['create', 'read', 'update'] },
  { resource: 'purchaseRequisitions', actions: ['create', 'read', 'update'] },
  { resource: 'cashFlowForecast', actions: ['read'] },
  { resource: 'products', actions: ['create', 'read', 'update'] },
  { resource: 'salesOrders', actions: ['create', 'read', 'update'] },
  { resource: 'customers', actions: ['create', 'read', 'update'] },
  { resource: 'expenses', actions: [] },
  { resource: 'inventories', actions: ['read'] },
  { resource: 'inventoryTransfers', actions: ['create', 'read'] },
  { resource: 'reports', actions: [] },
  { resource: 'cash', actions: [] },
  { resource: 'categories', actions: ['read'] },
  { resource: 'subcategories', actions: ['create', 'read', 'update'] },
  { resource: 'coupons', actions: ['read'] },
  { resource: 'customization', actions: ['read'] },
  { resource: 'governorates', actions: ['read'] },
  { resource: 'transactions', actions: ['read'] },
  { resource: 'users', actions: ['read'] },
  { resource: 'permissions', actions: ['read'] },
  { resource: 'databaseExport', actions: [] },
  { resource: 'projects', actions: ['create', 'read', 'update'] },
  { resource: 'accounts', actions: ['read'] },
  { resource: 'journalEntries', actions: ['create', 'read'] },
  { resource: 'advancedPayments', actions: ['create', 'read', 'update'] },
  { resource: 'currencies', actions: ['read'] },
];

exports.operatorPermission = [
  { resource: 'products', actions: ['read'] },
  { resource: 'transactions', actions: ['read'] },
  { resource: 'purchaseOrders', actions: ['create', 'read', 'update'] },
  { resource: 'salesOrders', actions: ['create', 'read', 'update'] },
  { resource: 'purchaseRequisitions', actions: ['create', 'read', 'update'] },
  { resource: 'cashFlowForecast', actions: ['read'] },
  { resource: 'databaseExport', actions: [] },
  { resource: 'projects', actions: ['read'] },
  { resource: 'accounts', actions: ['read'] },
  { resource: 'journalEntries', actions: ['read'] },
  { resource: 'advancedPayments', actions: ['read'] },
  { resource: 'currencies', actions: ['read'] },
];

// Go-live roles matrix, section 5.6: read-only across ERP except Users, Settings and Backup
// (the S&C Director's role). Never gets create/update/delete/approve on anything.
exports.viewerPermission = [
  { resource: 'categories', actions: ['read'] },
  { resource: 'subcategories', actions: ['read'] },
  { resource: 'products', actions: ['read'] },
  { resource: 'reports', actions: ['read'] },
  { resource: 'cash', actions: ['read'] },
  { resource: 'inventories', actions: ['read'] },
  { resource: 'vendors', actions: ['read'] },
  { resource: 'customers', actions: ['read'] },
  { resource: 'purchaseOrders', actions: ['read'] },
  { resource: 'salesOrders', actions: ['read'] },
  { resource: 'purchaseRequisitions', actions: ['read'] },
  { resource: 'cashFlowForecast', actions: ['read'] },
  { resource: 'inventoryTransfers', actions: ['read'] },
  { resource: 'expenses', actions: ['read'] },
  { resource: 'transactions', actions: ['read'] },
  { resource: 'governorates', actions: ['read'] },
  { resource: 'warehouses', actions: ['read'] },
  { resource: 'transfers', actions: ['read'] },
  { resource: 'stock', actions: ['read'] },
  { resource: 'variants', actions: ['read'] },
  { resource: 'projects', actions: ['read'] },
  { resource: 'accounts', actions: ['read'] },
  { resource: 'journalEntries', actions: ['read'] },
  { resource: 'advancedPayments', actions: ['read'] },
  { resource: 'shareholders', actions: ['read'] },
  { resource: 'currencies', actions: ['read'] },
];

// ERP 'bdm' (1 Dec 2026 - replaces 'po_drafter', which was: projects read + purchase order drafts).
// The normal operations of the three sidebar groups Projects, Sales & Purchasing and Inventory, at the
// level the existing non-admin roles (moderator / operator) already have - create, read, update; no
// delete anywhere (admin-only, existing rule). NEVER purchaseRequisitions:approve (opening / approving a
// purchase order stays the MD's - role 'admin' - and the drafter can never approve their own), and no
// accounts (chart of accounts, trial balance), cash, journal entries, expenses, reports, users,
// permissions, HR or settings. Read-only lookups the documents' forms load: advance payments, currencies.
exports.bdmPermission = [
  { resource: 'projects', actions: ['create', 'read', 'update'] },
  { resource: 'salesOrders', actions: ['create', 'read', 'update'] },
  { resource: 'customers', actions: ['create', 'read', 'update'] },
  { resource: 'purchaseRequisitions', actions: ['create', 'read', 'update'] },
  { resource: 'purchaseOrders', actions: ['create', 'read', 'update'] },
  { resource: 'vendors', actions: ['create', 'read', 'update'] },
  { resource: 'products', actions: ['create', 'read', 'update'] },
  { resource: 'categories', actions: ['read'] },
  { resource: 'subcategories', actions: ['read'] },
  { resource: 'inventories', actions: ['read'] },
  { resource: 'inventoryTransfers', actions: ['create', 'read'] },
  { resource: 'warehouses', actions: ['create', 'read', 'update'] },
  { resource: 'transfers', actions: ['create', 'read'] },
  { resource: 'movements', actions: ['create', 'read', 'update'] },
  { resource: 'stock', actions: ['read'] },
  { resource: 'variants', actions: ['read'] },
  { resource: 'advancedPayments', actions: ['read'] },
  { resource: 'currencies', actions: ['read'] },
];
// Legacy name kept only so older imports keep working: 'po_drafter' now means 'bdm' (same permissions).
exports.poDrafterPermission = exports.bdmPermission;

exports.userPermission = [
  { resource: 'products', actions: ['read'] },
  { resource: 'categories', actions: ['read'] },
  { resource: 'subcategories', actions: ['read'] },
  { resource: 'customization', actions: ['read'] },
  { resource: 'governorates', actions: ['read'] },
  // { resource: "vendors", actions: ["read"] },
  // { resource: "customers", actions: ["read"] },
  // { resource: "purchaseOrders", actions: ["read"] },
  // { resource: "salesOrders", actions: ["read"] },
  // { resource: "expenses", actions: [] },
  // { resource: "inventories", actions: ["read"] },
  // { resource: "inventoryTransfers", actions: ["read"] },
  // { resource: "reports", actions: [] },
  // { resource: "cash", actions: [] },
  // { resource: "coupons", actions: ["read"] },
  // { resource: "transactions", actions: [] },
  // { resource: "users", actions: ["read"] },
  // { resource: "permissions", actions: ["read"] },
];

exports.defaultPermissions = [
  { resource: 'products', actions: ['read'] },
  { resource: 'categories', actions: ['read'] },
  { resource: 'subcategories', actions: ['read'] },
  { resource: 'vendors', actions: ['read'] },
  { resource: 'customers', actions: ['read'] },
  { resource: 'purchaseOrders', actions: ['read'] },
  { resource: 'salesOrders', actions: ['read'] },
  { resource: 'purchaseRequisitions', actions: ['read'] },
  { resource: 'cashFlowForecast', actions: ['read'] },
  { resource: 'expenses', actions: [] },
  { resource: 'inventories', actions: ['read'] },
  { resource: 'inventoryTransfers', actions: ['read'] },
  { resource: 'reports', actions: [] },
  { resource: 'cash', actions: [] },
  { resource: 'coupons', actions: ['read'] },
  { resource: 'customization', actions: ['read'] },
  { resource: 'governorates', actions: ['read'] },
  { resource: 'transactions', actions: [] },
  { resource: 'users', actions: ['read'] },
  { resource: 'permissions', actions: ['read'] },
];
