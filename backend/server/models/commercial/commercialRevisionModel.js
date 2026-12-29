const { Schema, model } = require('mongoose');
const { BOQ_LINE_SOURCES, APPROVAL_STATUSES } = require('../../utils/commercial/constants');
// Explicit require (not just the string `ref:` name) - so any caller that populates
// boqLines.vendor never hits Mongoose's MissingSchemaError, regardless of what else it loaded
// first. This model does NOT auto-populate it (unlike materialItemModel.js's erpProduct) - it is
// read in far more places, several of them performance-sensitive, so each caller that actually
// needs the supplier's details populates it explicitly.
require('./supplierModel');
// Option view hooks (P2) - revisionOptions.js only requires utils/apiError, so no require cycle.
const revisionOptions = require('../../services/commercial/revisionOptions');

// Reservia Commercial - the versioned "deal" (mirrors models/crm/quotationModel.js's versioning:
// `revisionNumber` increments on every re-quote, never overwrites a previous one). Only the
// CURRENT revision (`isCurrent: true`) is live-recomputed as engineering inputs change; creating a
// new revision flips the previous one's `isCurrent` to false and it is never written to again -
// its stored boqLines/pricing/feasibility stay exactly as they were, a frozen historical snapshot,
// same guarantee CRM's quotation versions give.
//
// `engineeringInput`/`engineeringResult` are intentionally Mixed: the actual shape differs
// completely per project category (On-Grid's area/bills/module/inverter/structure inputs vs.
// Off-Grid's appliance list vs. Agriculture Pumping's irrigation/tree rows) - each
// services/commercial/*Engine.js function defines and validates its own input/output shape; this
// schema does not re-describe it.

// DE-CR-CAT-01 Rev 03 (5.2, F-02 to F-07, LB-38, WB-40): what a BOQ line carries beyond quantity and
// price. Shared by calculated lines and by the manual lines they are rebuilt from. Every field is
// optional and absent on earlier revisions; utils/commercial/boqLineRules.js is the one place that
// reads them to decide "priced", "blocks release" and "printed for the customer".
const LINE_DETAIL_FIELDS = {
  section: { type: String, default: undefined }, // a section key of the category (categoryRegistry.sectionsFor)
  customerDescription: { type: String, trim: true, maxlength: 300, default: undefined }, // the only text that prints
  internalNote: { type: String, trim: true, maxlength: 1000, default: undefined }, // never on a customer copy
  brandModel: { type: String, trim: true, maxlength: 160, default: undefined },
  zeroCostReason: { type: String, trim: true, maxlength: 300, default: undefined },
  showToCustomer: { type: Boolean, default: undefined }, // absent = shown
  byClient: { type: Boolean, default: undefined }, // LI-42 / WI-42: zero cost, printed as an exclusion
  // 29 Dec 2026: absent = included, so no earlier revision needs a migration (boqLineRules.js#classificationOf).
  classification: { type: String, enum: ['included', 'optional', 'excluded'], default: undefined },
  // 'main' (absent) or the extra scope the line belongs to in a combined project (C-04).
  scopeKey: { type: String, enum: ['main', 'lighting', 'water_heating'], default: undefined },
  templateCode: { type: String, default: undefined }, // 'LB-13', 'WB-08'
  locked: { type: Boolean, default: undefined }, // WB-40: zero only with an engineer's reason
  rateKey: { type: String, default: undefined }, // priced from the service rates (6.1)
  vatBasis: { type: String, enum: ['excl', 'incl', 'not_stated'], default: undefined },
  typedUnitCost: { type: Number, min: 0, default: undefined }, // as typed; unitPrice is always ex-VAT
  supplierNameTyped: { type: String, trim: true, maxlength: 160, default: undefined },
  ownWork: { type: Boolean, default: undefined }, // "Reservia own work" instead of a supplier
  quoteDate: { type: Date, default: undefined },
  quoteValidUntil: { type: Date, default: undefined },
  quoteFile: { type: Schema.Types.Mixed, default: undefined }, // { attachmentId, name }
  sortOrder: { type: Number, default: undefined },
};

const boqLineSchema = new Schema(
  {
    ...LINE_DETAIL_FIELDS,
    lineNo: { type: Schema.Types.Mixed, required: true }, // number, or "15.1" style for Utility-Scale adders
    component: { type: String, required: true },
    description: { type: String, default: '' },
    materialItemKey: { type: String, default: null },
    // Feature 2 (BOQ vendor display/selection) - the approved supplier (CommercialSupplier, Deal
    // Engine's own vendor master - never the ERP Vendor directly) selected for THIS line. Carried
    // forward across recalculation and new revisions by component (services/commercial/
    // revisionService.js#carryForwardVendors) - never lost just because boqLines itself is a full
    // rebuild every time pricing recalculates. Set via PATCH .../boq-lines/:lineId/vendor, a
    // narrow mutation that never touches pricing/engineering, so selecting a vendor can never
    // itself trigger a recalculation or reset a signed approval stage.
    vendor: { type: Schema.Types.ObjectId, ref: 'CommercialSupplier' },
    // Feature 3/B4 - cumulative quantity already placed on a (non-cancelled) real ERP Purchase
    // Order via "Create PR" (createPrService.js). The SOURCE OF TRUTH for the "never exceed the
    // BOQ quantity" guard, updated by exactly ONE atomic findOneAndUpdate per create/cancel (the
    // SAME "guarded atomic increment" pattern requisitionModel.js#invoicedAmount already uses one
    // level down the chain) - never derived by re-summing linked Purchase Orders at guard time,
    // which cannot be made race-safe against two concurrent requests without a real multi-
    // document transaction (and even then, two concurrent inserts of two DIFFERENT new documents
    // do not conflict under MongoDB's transaction isolation - only a single counter field on one
    // document, incremented atomically, actually prevents the race).
    orderedQty: { type: Number, default: 0, min: 0 },
    unit: { type: String, required: true },
    qty: { type: Number, default: null },
    unitPrice: { type: Number, default: null },
    total: { type: Number, default: null },
    costGroup: { type: String, default: 'Equipment' },
    // 1 Dec 2026 (boqManualLines.js): the manual line this BOQ line was built from (source 'manual'), and
    // whether an engine placeholder line (the DC Circuit Breaker) is priced from a Price Book item picked on the BOQ tab.
    manualLineId: { type: String, default: null },
    itemPicked: { type: Boolean, default: false },
    source: { type: String, enum: BOQ_LINE_SOURCES, default: 'auto' },
    // When a manual override replaces an auto-calculated value, the ORIGINAL calculated value is
    // kept here rather than discarded - required by the project brief's "clearly identify
    // overridden values" rule.
    // Part A3 (30 Nov 2026): per-line category addition % and discount % (fractions) - set by the
    // MD, BDM, Sales or Technical Engineer; and the selling figures they produce (calculated, never
    // typed; hidden from the Technical Engineer). null on lines priced before per-line pricing.
    categoryAdditionPct: { type: Number, default: null },
    // Customer discount from here on - the only discount a Sales/BDM role ever sets, taken on the
    // NET cost (after supplierDiscountPct below). Field name/meaning unchanged for every existing
    // reader (exports, proposals, reports).
    discountPct: { type: Number, default: null },
    // 4 Dec 2026 (MD instruction, "Supplier Discount & Net COGS Pricing") - negotiated with the
    // supplier/vendor, SEPARATE from the customer discount: null = no line-level value (the
    // Pricing Configuration's inherited default applies - resolved at calculation time, never
    // stored as a 0 that would look like a deliberate "no discount" choice). `unitPrice`/`total`
    // KEEP their existing meaning (the list/resolved Price Book cost, L) for every existing reader
    // (ERP handover, Purchase Orders, exports, orderedQty) - they are never silently repurposed to
    // mean the net cost; `listUnitPrice`/`listTotal` below are the same figures under new, explicit
    // names for the BOQ tab's own "List Cost" column, and `netUnitPrice`/`netTotal` are the new N -
    // wonToErpService.js/createPrService.js were updated to read `netTotal`/`netUnitPrice` instead.
    supplierDiscountPct: { type: Number, min: 0, max: 1, default: null },
    // Where the line's supplierDiscountPct came from - 'override' (a user set it explicitly on this
    // line) or null (inherited from the project/global configuration default, resolved at
    // calculation time - not a stored per-line fact). Supplier-quotation-driven population
    // ('quote') is not implemented in this pass - see the delivery report.
    supplierDiscountSource: { type: String, enum: ['override', 'quote', null], default: null },
    supplierDiscountAmt: { type: Number, default: null },
    listUnitPrice: { type: Number, default: null },
    listTotal: { type: Number, default: null },
    // N - "Final Line Item Cost": COGS, category addition, customer discount and markup all use
    // this, never the list cost above.
    netUnitPrice: { type: Number, default: null },
    netTotal: { type: Number, default: null },
    // A4/A5 (30 Nov 2026): set by Refresh prices - the line's Price Book item no longer exists (its
    // stored price is kept and the line is named, never zeroed), or a cheaper valid quote exists for
    // an OVERRIDE line ({ unitPrice, supplierCode, supplierName, materialItemKey, validUntil }).
    missingItem: { type: Boolean, default: false },
    cheaperQuote: { type: Schema.Types.Mixed, default: null },
    // 1 Dec 2026: price after the category addition (before the discount) - the BOQ's first selling column.
    // 2 Dec 2026: line cost + category addition - discount (both % of the line cost, no markup).
    finalLineTotal: { type: Number, default: null },
    unitAfterCategoryAddition: { type: Number, default: null },
    lineAfterCategoryAddition: { type: Number, default: null },
    unitSellingPrice: { type: Number, default: null },
    lineSellingTotal: { type: Number, default: null },
    lineMargin: { type: Number, default: null },
    lineMarginPct: { type: Number, default: null },
    belowCost: { type: Boolean, default: false },
    autoQty: { type: Number, default: null },
    autoUnitPrice: { type: Number, default: null },
    flag: { type: String, default: null }, // e.g. "REFERENCE TABLE SELECTION - VERIFY ENGINEERING"
    // The text an ERP product is matched on when the line has no Price Book link
    // (boqProductMatchingService.js) - e.g. the bare cable designation "3x185" while `description`
    // reads "3 x 3x185 mm2, 100 m each". Absent: the description is used, as before.
    matchText: { type: String, default: null },
    // Deal Engine C19/C23: where a Price Book line's price came from (supplierPricing.linePriceFields).
    priceSource: { type: String, enum: ['supplier', 'reference', null], default: null },
    supplierCode: { type: String, default: null },
    // The supplier's legal name at calculation time (a code alone means nothing on a BOQ export).
    supplierName: { type: String, default: null },
    supplierStatus: { type: String, default: null },
    priceFlags: { type: [String], default: undefined },
    foreignPrice: { type: Number, default: null },
    priceCurrency: { type: String, default: null },
    fxRate: { type: Number, default: null },
    priceCheckedAt: { type: Date, default: null },
    priceValidUntil: { type: Date, default: null },
    priceStaleReason: { type: String, default: null },
    // Why the price is what it is when that is not obvious: a supplier price not used (Candidate or
    // Suspended supplier), a foreign quote converted at the upload-day rate. Shown on the BOQ line.
    priceNote: { type: String, default: null },
    // Supplier price comparison (services/commercial/supplierPricing.js#lineComparison +
    // boqSupplierSelection.js): every supplier offer for this line's Price Book item, the Best Price,
    // the selected offer, the manual selection (who, when, and why it is invalid when it is) and the
    // line's comparison status. Null on lines without a Price Book item and on lines calculated before
    // the comparison existed. Pricing roles only (dealEnginePermissions.js#BOQ_LINE_PRICE_FIELDS).
    supplierComparison: { type: Schema.Types.Mixed, default: null },
    notes: { type: String, default: '' },
  },
  { _id: false }
);

// 1 Dec 2026 (boqManualLines.js) - hoisted to a named schema (was inline) so it can be reused inside
// optionSchema below without redeclaring the same fields; no change to its shape or behavior.
const manualLineSchema = new Schema(
  {
    ...LINE_DETAIL_FIELDS,
    component: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, trim: true, maxlength: 300, default: '' },
    costGroup: { type: String, trim: true, maxlength: 60, default: null },
    unit: { type: String, required: true, trim: true, maxlength: 20 },
    qty: { type: Number, required: true, min: 0 },
    materialItemKey: { type: String, default: null },
    unitPrice: { type: Number, min: 0, default: null },
    addedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    addedByName: { type: String, default: null },
    addedAt: { type: Date, default: null },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    updatedAt: { type: Date, default: null },
  },
  { _id: true }
);

// 1 Dec 2026 - hoisted to a named schema (was inline), same reuse reason as manualLineSchema above.
const itemPickSchema = new Schema(
  {
    component: { type: String, required: true },
    materialItemKey: { type: String, required: true },
    qty: { type: Number, required: true, min: 0 },
    by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    byName: { type: String, default: null },
    at: { type: Date, default: null },
  },
  { _id: false }
);

// Deal Engine Change Request DE-CR-OPT-01 (14 Dec 2026): the per-line pricing stack, identical in
// shape to the legacy top-level `pricing` field below - named here so an Option (optionSchema) can
// have its own fully independent copy without hand-duplicating ~35 fields. The legacy top-level
// `pricing`/`pricingConfigApplied` fields are left exactly as they were (inline literals, untouched)
// so no existing revision's stored shape or Mongoose subdocument `_id` behavior changes.
// DE-CR-CAT-01 Rev 03: what a revision (and each of its options) holds beyond the PV calculation.
const SCOPE_FIELDS = {
  // 'basic' = priced without an engineering calculation (section 5). Absent = engineered, as before.
  engineeringMode: { type: String, enum: ['engineered', 'basic', null], default: undefined },
  // F-02: generated lines the user removed ({ component, templateCode, scopeKey, by, byName, at, reason }).
  // Recalculating leaves them out; bringing one back is an explicit action.
  removedLines: { type: [Schema.Types.Mixed], default: undefined },
  // Scale-down of a generated line to "by client" / a reasoned zero, kept through recalculation:
  // { component, byClient, zeroCostReason, showToCustomer, customerDescription, internalNote, by, byName, at }.
  lineEdits: { type: [Schema.Types.Mixed], default: undefined },
  // C-04: scopes added to a PV project: { key, category, engineeringInput, engineeringResult }.
  extraScopes: { type: [Schema.Types.Mixed], default: undefined },
  // One subtotal per scope: { key, category, cogs, netExclVat, vatAmt, grossInclVat, grossProfit, grossProfitPct }.
  scopeTotals: { type: [Schema.Types.Mixed], default: undefined },
  // { code, message, scopeKey, reason, reasonBy, reasonByName, reasonAt } - B-14.
  engineeringWarnings: { type: [Schema.Types.Mixed], default: undefined },
  // 3.7 / 4.8: the yearly O&M built from visits, labour, transport and reserves (never from kWp).
  omBuild: { type: Schema.Types.Mixed, default: undefined },
};

const optionPricingSchema = new Schema(
  {
    pricingMethod: { type: String, enum: ['pool', 'gp', null], default: null },
    markupMultiplier: { type: Number, default: null },
    cogs: { type: Number, default: null },
    listCogs: { type: Number, default: null },
    supplierDiscountPct: { type: Number, default: 0 },
    supplierDiscountAmt: { type: Number, default: 0 },
    overheadPct: { type: Number, default: 0 },
    overheadAmt: { type: Number, default: 0 },
    contingencyPct: { type: Number, default: 0 },
    contingencyAmt: { type: Number, default: 0 },
    profitPct: { type: Number, default: 0 },
    profitAmt: { type: Number, default: 0 },
    poolAmt: { type: Number, default: null },
    basePrice: { type: Number, default: null },
    salesBonusPct: { type: Number, default: 0 },
    salesBonusAmt: { type: Number, default: 0 },
    engineeringIncentivePct: { type: Number, default: 0 },
    engineeringIncentiveAmt: { type: Number, default: 0 },
    categoryAdditionPct: { type: Number, default: 0 },
    categoryAdditionAmt: { type: Number, default: 0 },
    discountPct: { type: Number, default: 0 },
    discountAmt: { type: Number, default: 0 },
    netExclVat: { type: Number, default: null },
    vatPct: { type: Number, default: 14 },
    vatAmt: { type: Number, default: null },
    grossInclVat: { type: Number, default: null },
    perKwpExclVat: { type: Number, default: null },
    perKwpInclVat: { type: Number, default: null },
    designKwp: { type: Number, default: null },
    grossProfit: { type: Number, default: null },
    grossProfitPct: { type: Number, default: null },
    operatingProfit: { type: Number, default: null },
    operatingProfitPct: { type: Number, default: null },
    ebitda: { type: Number, default: null },
    ebitdaPctOfNet: { type: Number, default: null },
    ebitdaPctOfGp: { type: Number, default: null },
    discountAboveAuthority: { type: Boolean, default: false },
  },
  { _id: false }
);

const optionPricingConfigAppliedSchema = new Schema(
  {
    configVersion: { type: Number, default: null },
    projectConfigVersion: { type: Number, default: null },
    pricingMethod: { type: String, default: null },
    appliedAt: { type: Date, default: null },
    source: { type: String, enum: ['config', 'revision', 'legacy', null], default: null },
    levers: { type: Schema.Types.Mixed, default: null },
    vatPct: { type: Number, default: null },
    discountAuthorityPct: { type: Number, default: null },
  },
  { _id: false }
);

// Deal Engine Change Request DE-CR-OPT-01 (14 Dec 2026): one priced alternative (A/B/C) inside a
// single revision - everything a revision used to hold at its top level, duplicated per option so
// each is fully independent (own BOQ, engineering, pricing, feasibility). See
// services/commercial/revisionOptions.js for the accessor every consumer uses instead of reading
// these fields, or the legacy top-level fields, directly - that is what keeps a revision with no
// `options` behaving exactly as it did before this change existed.
const optionSchema = new Schema(
  {
    key: { type: String, enum: ['A', 'B', 'C'], required: true },
    name: { type: String, trim: true, maxlength: 80, required: true },
    isRecommended: { type: Boolean, default: false },
    // Developer Note Rev 01, P1 (17 Dec 2026): "Include in proposal" - the options printed on the
    // proposal (customer and internal copy). Absent on older options = included.
    includeInProposal: { type: Boolean, default: true },
    // Defaults to the project's category; overridable per option (e.g. Option C offered as Hybrid
    // while A/B stay On-Grid) - see commercialProjectModel.js's own `category` field for the default.
    category: { type: String, default: null },
    engineeringInput: { type: Schema.Types.Mixed, default: {} },
    engineeringResult: { type: Schema.Types.Mixed, default: {} },
    ruleVersion: { type: String, default: null },
    engineSettingsApplied: { type: Schema.Types.Mixed, default: null },
    // Region Management (18 Dec 2026): region, area, distance, band and where the installation and
    // transport rates came from (services/commercial/siteRates.js#siteSummary).
    regionPricing: { type: Schema.Types.Mixed, default: null },
    priceChangedSinceCalculation: { type: Boolean, default: false },
    priceChangedItems: { type: [String], default: [] },
    boqLines: { type: [boqLineSchema], default: [] },
    manualLines: { type: [manualLineSchema], default: [] },
    itemPicks: { type: [itemPickSchema], default: [] },
    boqTotal: { type: Number, default: null },
    supplierSummary: { type: Schema.Types.Mixed, default: null },
    pricing: { type: optionPricingSchema, default: () => ({}) },
    pricingConfigApplied: { type: optionPricingConfigAppliedSchema, default: () => ({}) },
    feasibility: { type: Schema.Types.Mixed, default: null },
    dieselComparison: { type: Schema.Types.Mixed, default: null },
    mdRequired: { type: Boolean, default: false },
    // Part 1 section 6: default = the shared proposal default (dealEngineSettings.js); set here only
    // when an authorized user configures different terms for this one option.
    paymentTermsOverride: { type: Schema.Types.Mixed, default: null },
    // Developer Note Rev 01, M4: the option's "O&M (annual service)" section choice (services/commercial/omSection.js).
    omSection: { type: Schema.Types.Mixed, default: null },
    ...SCOPE_FIELDS,
  },
  { _id: false }
);

const approvalStageSchema = new Schema(
  {
    status: { type: String, enum: APPROVAL_STATUSES, default: 'Pending' },
    approver: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    // Denormalized name of the user who signed (QA U4) - the log (CommercialApproval) keeps the id.
    approverName: { type: String, default: null },
    approverRole: { type: String, default: null },
    decidedAt: { type: Date, default: null },
    note: { type: String, default: '' },
    // 3-stage approval (26 Nov 2026): a stage that WAS approved and was reset by a change shows
    // "Requires Reapproval" until it is decided again; what the decision signed (revision number,
    // calculation time, fingerprints - utils/commercial/approvalFingerprint.js).
    requiresReapproval: { type: Boolean, default: false },
    revisionNumber: { type: Number, default: null },
    calculatedAt: { type: Date, default: null },
    basis: { type: Schema.Types.Mixed, default: null },
    // D10: set when the signer's own net approval limit (Pricing Configuration) was below the deal's
    // net at signing - the deal then needs the MD's sign-off (approvalService.js#mdSignoffReasons).
    aboveOwnLimitEgp: { type: Number, default: null },
    // Approval workflow 3 (30 Nov 2026, Part C): Stage 2 needs TWO signatures - the BDM and the S&C
    // Director. Each signature is kept here; the stage becomes Approved when both have approved
    // (either one returning it makes it Rejected). Empty on every other stage and on older workflows.
    signatures: {
      type: [
        new Schema(
          {
            role: { type: String, required: true },
            status: { type: String, enum: ['Approved', 'Rejected'], required: true },
            approver: { type: Schema.Types.ObjectId, ref: 'User', required: true },
            approverName: { type: String, default: null },
            decidedAt: { type: Date, required: true },
            note: { type: String, default: '' },
            aboveOwnLimitEgp: { type: Number, default: null },
          },
          { _id: false }
        ),
      ],
      default: [],
    },
  },
  { _id: false }
);

const commercialRevisionSchema = new Schema(
  {
    project: { type: Schema.Types.ObjectId, ref: 'CommercialProject', required: true },
    revisionNumber: { type: Number, required: true },
    isCurrent: { type: Boolean, default: true },

    engineeringInput: { type: Schema.Types.Mixed, default: {} },
    // Deal Engine C11: the rule set this revision was calculated with (dealEngineSettings.RULE_VERSION)
    // and the settings it used. Revisions calculated before 12 Nov 2026 have none - their per-kWp
    // figure is on INSTALLED kWp and is labelled so.
    ruleVersion: { type: String, default: null },
    engineSettingsApplied: { type: Schema.Types.Mixed, default: null },
    // Region Management (18 Dec 2026): region, area, distance, band and where the installation and
    // transport rates came from (services/commercial/siteRates.js#siteSummary).
    regionPricing: { type: Schema.Types.Mixed, default: null },
    // Deal Engine C24: set when a confirmed supplier price upload changed an item this revision uses.
    priceChangedSinceCalculation: { type: Boolean, default: false },
    priceChangedItems: { type: [String], default: [] },
    engineeringResult: { type: Schema.Types.Mixed, default: {} },

    boqLines: { type: [boqLineSchema], default: [] },
    // 1 Dec 2026 - BOQ lines added on the BOQ tab (services/commercial/boqManualLines.js). Stored apart from
    // the engineering input and rebuilt into boqLines on EVERY calculation (after the engine's own lines),
    // so a recalculation never drops, duplicates or overwrites them; priced from a Price Book item (supplier
    // comparison / switching like any other line) or a typed unit cost (Technical Engineer / MD).
    manualLines: { type: [manualLineSchema], default: [] },
    // 1 Dec 2026 - a Price Book item picked for an engine placeholder line (the DC Circuit Breaker): the line
    // is then priced from that item (supplier comparison / switching) with the quantity entered here.
    itemPicks: { type: [itemPickSchema], default: [] },
    boqTotal: { type: Number, default: null },
    // BOQ costing summary over the supplier-compared lines (boqSupplierSelection.js#supplierSummary):
    // Best-Price total vs selected-supplier total, savings, manual-override cost, review counts.
    // Pricing roles only. Null on revisions calculated before the comparison existed.
    supplierSummary: { type: Schema.Types.Mixed, default: null },

    // Generic commercial markup layer (services/commercial/commercialPricingService.js) - no
    // field here is an Excel-sourced constant; defaults are applied per category by that service.
    pricing: {
      // Config v13 ("GP, Bonus and EBITDA Pricing"): the method this revision is priced with - 'gp'
      // (bonus and incentive a % of GP, price solved) or 'pool' (v12). Absent on every revision priced
      // before v13 = 'pool': such a revision keeps recalculating with its own method.
      pricingMethod: { type: String, enum: ['pool', 'gp', null], default: null },
      markupMultiplier: { type: Number, default: null },
      // 4 Dec 2026: `cogs` is the NET figure (after every line's supplier discount) - unchanged
      // field name/meaning for every existing reader (GP, EBITDA, ERP handover all already read
      // this field and now correctly get the net figure with zero code changes of their own).
      // `listCogs` is the gross/list total before any supplier discount, new, reporting-only.
      cogs: { type: Number, default: null },
      listCogs: { type: Number, default: null },
      supplierDiscountPct: { type: Number, default: 0 },
      supplierDiscountAmt: { type: Number, default: 0 },
      overheadPct: { type: Number, default: 0 },
      overheadAmt: { type: Number, default: 0 },
      contingencyPct: { type: Number, default: 0 },
      contingencyAmt: { type: Number, default: 0 },
      profitPct: { type: Number, default: 0 },
      profitAmt: { type: Number, default: 0 },
      poolAmt: { type: Number, default: null },
      basePrice: { type: Number, default: null },
      salesBonusPct: { type: Number, default: 0 },
      salesBonusAmt: { type: Number, default: 0 },
      engineeringIncentivePct: { type: Number, default: 0 },
      engineeringIncentiveAmt: { type: Number, default: 0 },
      categoryAdditionPct: { type: Number, default: 0 },
      categoryAdditionAmt: { type: Number, default: 0 },
      discountPct: { type: Number, default: 0 },
      discountAmt: { type: Number, default: 0 },
      netExclVat: { type: Number, default: null },
      vatPct: { type: Number, default: 14 },
      vatAmt: { type: Number, default: null },
      grossInclVat: { type: Number, default: null },
      perKwpExclVat: { type: Number, default: null },
      perKwpInclVat: { type: Number, default: null },
      // The kWp the per-kWp figures divide by - the DESIGN capacity (QA finding section 4).
      designKwp: { type: Number, default: null },
      grossProfit: { type: Number, default: null },
      grossProfitPct: { type: Number, default: null },
      operatingProfit: { type: Number, default: null },
      operatingProfitPct: { type: Number, default: null },
      // EBITDA = GP - overhead - contingency - sales bonus - engineering incentive (Config v13).
      ebitda: { type: Number, default: null },
      ebitdaPctOfNet: { type: Number, default: null },
      ebitdaPctOfGp: { type: Number, default: null },
      discountAboveAuthority: { type: Boolean, default: false },
    },

    // The pricing configuration this revision was priced with (QA finding B3: "show the rate used
    // on each revision"). Snapshotted when the revision is created; a later Finance change to the
    // configuration never rewrites it. `source`: 'config' (configuration defaults at creation),
    // 'revision' (levers edited on this revision since), 'legacy' (priced before configuration
    // existed - levers as stored).
    pricingConfigApplied: {
      configVersion: { type: Number, default: null },
      // The project-level Pricing Config version the revision was priced with (null = global only).
      projectConfigVersion: { type: Number, default: null },
      // The pricing method the configuration applied ('gp' from Config v13, else 'pool').
      pricingMethod: { type: String, default: null },
      appliedAt: { type: Date, default: null },
      source: { type: String, enum: ['config', 'revision', 'legacy', null], default: null },
      levers: { type: Schema.Types.Mixed, default: null },
      vatPct: { type: Number, default: null },
      discountAuthorityPct: { type: Number, default: null },
    },

    // 'Calculated' - figures are current. 'Draft' - an input the figures depend on changed outside
    // the engineering form (e.g. the project's region - QA finding B1) and the revision must be
    // recalculated before it can be approved or issued. Stored figures stay visible, flagged stale.
    status: { type: String, enum: ['Calculated', 'Draft'], default: 'Calculated' },
    // 3-stage approval workflow (26 Nov 2026): 2 = Technical -> Sales/BDM -> S&C Director/MD, with
    // targeted invalidation. Unset = a revision priced before it, still under the earlier 2-stage +
    // MD rules until its next recalculation (which moves it to 2 and resets its sign-offs).
    approvalWorkflow: { type: Number, default: null },
    // Fingerprints of the latest calculation (what an approval signs; see approvalFingerprint.js).
    approvalBasis: { type: Schema.Types.Mixed, default: null },
    // Set on the final (Stage 3) approval: who, when, and exactly which calculation was approved.
    finalApproval: {
      approvedAt: { type: Date, default: null },
      by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
      byName: { type: String, default: null },
      byRole: { type: String, default: null },
      revisionNumber: { type: Number, default: null },
      calculatedAt: { type: Date, default: null },
      basis: { type: Schema.Types.Mixed, default: null },
    },
    // When (and by whom) the engineering/BOQ/pricing were last actually calculated - distinct from
    // updatedAt, which also moves on a vendor pick or an approval.
    lastCalculatedAt: { type: Date, default: null },
    lastCalculatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    // The engineering form's request id that created this revision - a resubmission of the same
    // request returns this revision instead of adding a duplicate (revisionService.js#createRevision).
    createRequestId: { type: String, default: null },
    invalidatedAt: { type: Date, default: null },
    invalidationReason: { type: String, default: null },

    feasibility: { type: Schema.Types.Mixed, default: null },
    // Off-Grid only - services/commercial/offGridFeasibility.js. Absent for every other category.
    dieselComparison: { type: Schema.Types.Mixed, default: null },
    // Developer Note Rev 01, M4: the BOQ's O&M section choice (a legacy / single-option revision, and the mirror of the viewed option).
    omSection: { type: Schema.Types.Mixed, default: null },
    ...SCOPE_FIELDS,

    stage1: { type: approvalStageSchema, default: () => ({}) },
    stage2: { type: approvalStageSchema, default: () => ({}) },
    md: { type: approvalStageSchema, default: () => ({}) },
    mdRequired: { type: Boolean, default: false },
    releaseStatus: { type: String, enum: ['NOT RELEASED', 'APPROVED FOR ISSUE'], default: 'NOT RELEASED' },
    // R11: a deal-specific override of a policy lever by the S&C Director or MD (section 5.2's
    // "Override of policy vN" tab state) - logged with the reason and visible on Approvals so the
    // MD notices it. Set by revisionController.js whenever one of the five policy levers is sent
    // on THIS deal's Pricing tab (controller/commercial/revisionController.js#recomputeRevision);
    // never set from the Pricing Policy page itself (that is a configuration change, not a deal
    // override - see pricingConfigModel.js's own versioning instead).
    policyOverride: {
      active: { type: Boolean, default: false },
      reason: { type: String, trim: true, maxlength: 500, default: null },
      by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
      byName: { type: String, default: null },
      at: { type: Date, default: null },
      policyVersion: { type: Number, default: null },
    },

    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },

    // Deal Engine Change Request DE-CR-OPT-01 (14 Dec 2026). Absent/length <= 1 = this revision
    // behaves exactly as before (every legacy top-level field above is still the one source of
    // truth) - see services/commercial/revisionOptions.js. `optionSetActive` is set once, the first
    // time a second option is added, and never unset (removing back down to one option still keeps
    // the option-set representation, it just has one entry).
    options: { type: [optionSchema], default: [] },
    optionSetActive: { type: Boolean, default: false },
    // Which option the customer accepted - set once, at or before Won (services/crm/
    // commercialHandoffService.js). Mirrors CommercialProject.selectedOptionKey for the historical
    // record on this specific revision; null for every revision with 0-1 options.
    selectedOptionKey: { type: String, enum: ['A', 'B', 'C', null], default: null },
  },
  { timestamps: true }
);

// Developer Note Rev 01, P2 (17 Dec 2026): option-scoped editing - see services/commercial/
// revisionOptions.js (module header). A revision loaded inside an option scope (`?option=B` on the
// revision routes) holds that option's data on its top level in memory; saving files it back into
// the option and keeps the stored top level on the mirror option. Outside a scope, saving keeps the
// mirror option equal to the top level. A revision with no option set is untouched.
commercialRevisionSchema.post('init', function applyRequestedOptionView() {
  const key = revisionOptions.currentOptionKey();
  if (key) revisionOptions.applyOptionView(this, key);
});
commercialRevisionSchema.pre('save', function syncOptionBeforeSave(next) {
  revisionOptions.syncBeforeSave(this);
  next();
});
commercialRevisionSchema.post('save', function restoreOptionViewAfterSave() {
  revisionOptions.restoreAfterSave(this);
});

commercialRevisionSchema.index({ project: 1, revisionNumber: -1 });
commercialRevisionSchema.index({ project: 1, isCurrent: 1 });
commercialRevisionSchema.index({ project: 1, createRequestId: 1 }, { partialFilterExpression: { createRequestId: { $type: 'string' } } });

module.exports = model('CommercialRevision', commercialRevisionSchema);
