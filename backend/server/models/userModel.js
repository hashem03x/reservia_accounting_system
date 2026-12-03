const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { moderatorPermission, userPermission, operatorPermission, viewerPermission, bdmPermission } = require('../utils/appConstant');
const { taxInfoSchema, bankInfoSchema, businessDocumentSchema } = require('./shared/businessPartnerSchemas');
const { getNextCustomerNumber } = require('../services/customer/customerNumberService');
const { PaymentTerms } = require('../utils/paymentTerms');

const userSchema = mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },

    phone: {
      type: String,
      sparse: true,
      unique: true,
      // required: [true, 'Phone number is required'],
      // required: function () { return this.type === 'offline' },
    },

    additionalPhone: String,

    email: {
      type: String,
      sparse: true,
      lowercase: true,
      unique: true,
      // required: function () {
      //   return this.type === 'online';
      // },
    },

    password: {
      type: String,
      // required: function () {
      //   return this.type === 'online';
      // },
      sparse: true,
      default: undefined,
    },

    // 'viewer' and 'po_drafter' added for the go-live roles matrix (Developer Pack, section 5.2):
    // 'viewer' is read-only across ERP (the S&C Director); 'po_drafter' may create/edit a
    // purchase order draft but never approve/open one (BDM, Sales Engineers, Marketing - see
    // appConstant.js#Actions.approve and requisitionRoute.js's /:id/open route).
    // 1 Dec 2026: 'po_drafter' renamed 'bdm' (Projects, Sales & Purchasing, Inventory - appConstant.js#bdmPermission).
    // 'po_drafter' stays a valid stored value ONLY so an account not yet migrated keeps working (it gets the
    // BDM permissions); it can no longer be assigned (utils/systemsRegistry.js) - scripts/migrateErpPoDrafterToBdm.js.
    role: { type: String, default: 'user', enum: ['user', 'moderator', 'operator', 'admin', 'viewer', 'bdm', 'po_drafter'] },

    // We need to store the permissions for each 'moderator' and 'operator'.
    permissions: [
      {
        resource: { type: String, required: true }, // Resource (e.g., 'product', 'post')
        actions: [{ type: String, required: true }], // Actions (e.g., 'create', 'read', 'update', 'delete')
      },
    ],

    type: { type: String, enum: ['online', 'offline'], default: 'online', required: true },

    isGuest: { type: Boolean, default: false }, // true for guest users who checkout without registering

    balance: { type: Number, default: 0 },

    isDeleted: { type: Boolean, default: false },

    passwordChangedAt: Date,
    passwordResetCode: String,
    passwordResetCodeExpires: Date,
    passwordResetVerified: Boolean,

    wishlist: [{ type: mongoose.Schema.ObjectId, ref: 'Product' }],

    addresses: [
      {
        governorate: { type: mongoose.Schema.ObjectId, ref: 'Governorate' },
        city: String,

        street: String,
        details: String,
        landmark: String,
        phone: String,
        postalCode: String,
      },
    ],

    offlineAddress: {
      street: { type: String, trim: true },
      city: { type: String, trim: true },
      state: { type: String, trim: true },
      country: { type: String, trim: true },
      postalCode: { type: String, match: [/^\d{5}(-\d{4})?$/, 'Postal code must be valid (e.g., 12345 or 12345-6789)'] },
    },

    // Customer-only fields (role: 'user'). Follows the existing convention on this model of
    // embedding customer-specific data directly on User (see balance/offlineAddress above)
    // rather than forking a separate Customer collection - "Customer" in this codebase IS a User
    // with role 'user' (see docs/entities/customers.md). Never populated/meaningful for
    // staff roles (moderator/operator/admin).
    customerNumber: { type: Number, unique: true, sparse: true, immutable: true },
    // Payment Terms (docs section "Payment Terms for Customers and Vendors") - governs the
    // default due-date calculation for this customer's future Sales Invoices (see
    // utils/helpers/dueDate.js). Mirrors Vendor.paymentTerms/customPaymentDays exactly (same
    // values, same default) for consistency between the two entities.
    paymentTerms: {
      type: String,
      default: 'Net 30',
      enum: {
        values: PaymentTerms,
        message: '{VALUE} is not a valid payment term. Choose from "Immediate", "Net 15", "Net 30", "Net 45", "Net 60", "Net 90", "Custom"',
      },
    },
    customPaymentDays: { type: Number, min: 0, default: null },
    taxInfo: taxInfoSchema,
    // The admin dashboard's guided tour, per user: offered on the first visit until it is finished
    // or dismissed; "Make a tour" in the sidebar restarts it at any time (PUT /users/me/tour).
    tour: {
      completedAt: { type: Date, default: null },
      dismissedAt: { type: Date, default: null },
    },
    bankInfo: bankInfoSchema,
    documents: { type: [businessDocumentSchema], default: [] },

    isActive: { type: Boolean, default: true },
    isAdmin: { type: Boolean, default: false },
    isOffline: { type: Boolean, default: false },
    isMerged: { type: Boolean, default: false },
    mergedWith: { type: mongoose.Schema.ObjectId, ref: 'User' },

    emailVerified: { type: Boolean, default: false },

    // Central Business Portal (docs section "Central Business Portal"). Platform-wide
    // administrator - distinct from the ERP's own `role: 'admin'`/`isAdmin`, which only ever grant
    // power WITHIN the ERP system. Never set by any user-facing create/update path - only by the
    // dedicated platform-admin endpoints (middleware/requirePlatformAdmin.js) or the explicit
    // scripts/bootstrapPlatformAdmin.js CLI script.
    platformAdmin: { type: Boolean, default: false },
    // Test Super Administrator (distinct from platformAdmin above - deliberately NOT the same
    // flag, so granting/removing it can never silently change what the existing, real platform
    // admins (6 real accounts as of the pre-launch audit) are allowed to do). Bypasses system
    // membership requirements AND specific business-workflow restrictions (CRM stage transitions,
    // Deal Engine approval-role checks) for end-to-end testing - every such bypass is written to
    // SuperAdminOverrideLog (models/system/superAdminOverrideLogModel.js). Never set by any
    // user-facing path - only by scripts/bootstrapSuperAdmin.js, which refuses to run against a
    // production-shaped DB_URI.
    globalSuperAdmin: { type: Boolean, default: false },
    // Set by the Super Admin bootstrap script (and available for any other forced-reset flow) -
    // the login response still succeeds, but the frontend must route straight to a password-change
    // screen instead of the normal destination until this clears (cleared the moment the password
    // is actually changed, by the same code path that clears it below).
    mustChangePassword: { type: Boolean, default: false },
    // Which of the five ecosystem systems (ERP/HR/CRM/COMMERCIAL/WEBSITE - see
    // utils/systemsRegistry.js) this user may enter at all, and under what role. For ERP, `role`
    // here is a mirror of the user's own top-level `role` field (admin/moderator/operator) - this
    // array is purely a gate ("can this user enter ERP"), never a second permission vocabulary;
    // the existing `role`/`permissions` fields remain the single source of truth for what an ERP
    // user can actually do. Absent/empty by default - every existing user needs no entry, and
    // `utils/systemAccess.js#hasActiveErpMembership` treats "no entry" as "no access", never as
    // "grandfathered in" (see scripts/backfillErpSystemMemberships.js for how existing staff get
    // their initial ERP entry).
    systemMemberships: [
      {
        system: { type: String, required: true, enum: ['ERP', 'HR', 'CRM', 'COMMERCIAL', 'WEBSITE'] },
        role: { type: String, required: true },
        isActive: { type: Boolean, default: true },
      },
    ],
  },
  {
    timestamps: true,
    // Security (3 Dec 2026): a user document is never sent to a client with its credentials. GET
    // /users/getMe and POST /auth/login returned the whole document, bcrypt password hash and
    // password-reset code included. Only JSON output is affected - server code reading
    // `user.password` (login, password change) works on the document itself, unchanged.
    toJSON: {
      transform(doc, ret) {
        delete ret.password;
        delete ret.passwordResetCode;
        delete ret.passwordResetCodeExpires;
        return ret;
      },
    },
  }
);

userSchema.index(
  { email: 1, type: 1 }, // Compound index on email and type
  {
    unique: true,
    // MongoDB's partialFilterExpression only supports a limited operator set - $exists, $eq,
    // $gt(e), $lt(e), $type, and top-level $and - not $ne/$not (see MongoDB docs on partial
    // indexes). $exists: true already excludes documents where `email` is entirely absent
    // (the actual shape offline/legacy users are created with - see createOfflineCustomer),
    // which is what this index needs: unique email per 'online' user without erroring on users
    // that never had an email at all.
    partialFilterExpression: { email: { $exists: true }, type: 'online' },
  }
);

userSchema.methods.savePermissions = async function (next) {
  if (this.role === 'admin') this.permissions = [{ resource: 'all', actions: ['create', 'read', 'update', 'delete'] }];
  else if (this.role === 'moderator') this.permissions = moderatorPermission;
  else if (this.role === 'operator') this.permissions = operatorPermission;
  else if (this.role === 'viewer') this.permissions = viewerPermission;
  else if (this.role === 'bdm' || this.role === 'po_drafter') this.permissions = bdmPermission;
  else this.permissions = userPermission;
};

// Auto-assigns an atomically-generated, unique customer number to every newly created
// role:'user' document (offline customers today - see customerController.js#createCustomer -
// but also any future creation path, e.g. bulk import or a future self-signup, since this lives
// at the model level rather than in one controller). Never runs for staff roles
// (moderator/operator/admin) and never re-assigns one on update (`isNew` guard).
//
// Deliberately UNCONDITIONAL on `isNew` (no "only if not already set" check): a request body
// smuggling a `customerNumber` straight into User.create() must not survive - it gets clobbered
// here every time, exactly like the task's "not trusted from frontend input" requirement demands.
// `immutable: true` on the schema path then takes over to block it from ever being changed again
// after this initial save.
userSchema.pre('save', async function (next) {
  if (!this.isNew || this.role !== 'user') return next();
  this.customerNumber = await getNextCustomerNumber();
  next();
});

userSchema.pre('save', async function (next) {
  if (!this.isModified('password')) return next();

  // Remove email for offline users
  if (this.type === 'offline') {
    this.email = undefined;
  }

  // SECURITY: this was missing `await` - bcrypt.hash() returns a Promise when called without a
  // callback, so `this.password` was being set to the pending Promise object itself, never the
  // actual hash. In practice this was masked because every real caller (controller/user/
  // userController.js, authController.js, scripts/createAdminUser.js) already pre-hashes the
  // password itself before reaching here, and Mongoose's String cast silently discarded the
  // invalid Promise assignment, leaving that already-correct hash in place by accident - but any
  // code that (reasonably, given this hook's own existence) relied on the model to do the
  // hashing, as a direct `User.create({ password: 'plaintext' })` call does, stored the password
  // completely unhashed. Found during the CRM acceptance audit while seeding test users.
  this.password = await bcrypt.hash(this.password, 5);
  next();
});

module.exports = mongoose.model('User', userSchema);
