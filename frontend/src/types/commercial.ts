// Reservia Commercial - mirrors backend/server/utils/commercial/constants.js exactly, so the
// frontend's own copies of these vocabularies can never drift from what the API actually
// accepts/returns (same convention as types/crm.ts).

// R1/T4: the backend's real role set (utils/systemsRegistry.js COMMERCIAL.roles) has always
// included "procurement" (Deal Engine C18) - this type was missing it entirely, so nothing in the
// frontend could even express a procurement-specific check. bdm/marketing added for the go-live
// Developer Pack's roles matrix (section 5.2/5.4).
export type CommercialRole = "md" | "commercial_director" | "sales" | "technical" | "procurement" | "member" | "bdm" | "marketing";

// DE-CR-CAT-01 Rev 03, C-01: "Street Lighting" is the earlier name of Solar Lighting; stored projects keep it.
export type CommercialCategory = "On-Grid C&I" | "Off-Grid" | "Hybrid" | "Agriculture Pumping" | "Utility Scale" | "Solar Lighting" | "Street Lighting" | "Solar Water Heating";
export const COMMERCIAL_CATEGORIES: CommercialCategory[] = ["On-Grid C&I", "Off-Grid", "Hybrid", "Agriculture Pumping", "Utility Scale", "Solar Lighting", "Solar Water Heating"];

// The PV categories with their own engineering form and engine (Hybrid: a manual Price Book selection).
export const CATEGORIES_WITH_ENGINE: CommercialCategory[] = ["On-Grid C&I", "Off-Grid", "Hybrid", "Agriculture Pumping", "Utility Scale"];

export type CategorySection = { key: string; en: string; ar: string };
/** GET commercial/projects/form-options `categoryDetails[]` (backend utils/commercial/categoryRegistry.js). */
export type CategoryDetail = {
  name: string;
  nameAr?: string | null;
  aliases?: string[];
  sizeLabelEn: string;
  sizeLabelAr: string;
  sizeUnit: string;
  sizeKind: string;
  inputForm: string;
  boqTemplate: string;
  isPv: boolean;
  active?: boolean;
  sections: CategorySection[];
};

export type EngineeringStatus = "Not started" | "In progress" | "Complete" | "Not needed";
export type ProjectState = { basic: boolean; engineeringStatus: EngineeringStatus; stage: "Basic" | "BOQ in progress" | "Ready for pricing" | "Approval" | "Released"; sizeText: string | null; categoryLocked: boolean; quoteFileAboveEgp?: number };

export type ExtraScopeKey = "lighting" | "water_heating";
export type ScopeTotal = { key: string; category: string; cogs?: number | null; netExclVat?: number | null; vatAmt?: number | null; grossInclVat?: number | null; grossProfit?: number | null; grossProfitPct?: number | null };
export type EngineeringWarning = { code: string; message: string; scopeKey?: string | null; reason?: string | null; reasonByName?: string | null; reasonAt?: string | null };
export type RemovedLine = { component: string; templateCode?: string | null; scopeKey?: string | null; byName?: string | null; at?: string | null; reason?: string | null };

export type VatBasis = "excl" | "incl" | "not_stated";
/** DE-CR-CAT-01 5.2: what a BOQ line carries beyond quantity and price (all optional). */
/** Absent on a line = included. */
export type LineClassification = "included" | "optional" | "excluded";

type OfferAmounts = { netExclVat: number; vatAmt: number; grossInclVat: number };
/** Sent to the selling roles once a line is optional or excluded (backend utils/commercial/offerTotals.js). */
export type OfferTotals = {
  base: OfferAmounts | null;
  optional: OfferAmounts;
  withAllOptions: OfferAmounts | null;
  counts: Record<LineClassification, number>;
};

export type BoqLineDetails = {
  section?: string | null;
  customerDescription?: string | null;
  internalNote?: string | null;
  brandModel?: string | null;
  zeroCostReason?: string | null;
  showToCustomer?: boolean;
  byClient?: boolean;
  classification?: LineClassification;
  scopeKey?: "main" | ExtraScopeKey | null;
  templateCode?: string | null;
  locked?: boolean;
  rateKey?: string | null;
  vatBasis?: VatBasis | null;
  typedUnitCost?: number | null;
  supplierNameTyped?: string | null;
  ownWork?: boolean;
  quoteDate?: string | null;
  quoteValidUntil?: string | null;
  quoteFile?: { attachmentId: string; name: string } | null;
  sortOrder?: number | null;
};

export type CommercialScope = "Supply & Installation" | "Supply Only" | "Installation Only";
export const COMMERCIAL_SCOPES: CommercialScope[] = ["Supply & Installation", "Supply Only", "Installation Only"];

export type ApprovalStatus = "Pending" | "Approved" | "Rejected";
export type ApprovalStageKey = "stage1" | "stage2" | "md";

export type ApprovalStage = {
  status: ApprovalStatus;
  // populated by the API ({_id, name}); older payloads may carry only the id
  approver: { _id: string; name: string } | string | null;
  approverName?: string | null;
  approverRole?: string | null;
  decidedAt: string | null;
  note: string;
  // 3-stage workflow: reset by a change after it was approved -> shown as "Requires Reapproval".
  requiresReapproval?: boolean;
  revisionNumber?: number | null;
};

/** GET commercial/approvals/:revisionId/workflow - the 3-stage approval workflow of one revision. */
export type ApprovalWorkflowStage = {
  key: "STAGE1" | "STAGE2" | "MD";
  apiStage: string;
  number: number;
  label: string;
  approvers: string;
  status: ApprovalStatus;
  displayStatus: "Pending" | "Approved" | "Rejected" | "Requires Reapproval";
  approverName: string | null;
  approverRole: string | null;
  decidedAt: string | null;
  note: string;
  revisionNumber: number | null;
  canAct: boolean;
  cannotActReason: string | null;
  // Stage 1: why Approve is refused (server AC cable sizing check); returning the deal stays possible.
  approveBlockedReason?: string | null;
  // Workflow 3: Stage 2's two signatures (BDM and S&C Director) and who is still missing.
  signatures?: { role: string; roleLabel: string; status: "Approved" | "Rejected"; approverName: string | null; decidedAt: string; note: string }[];
  missingSigners?: string[];
  // Workflow 3: why the MD must sign.
  reasons?: string[];
};
export type ApprovalWorkflowView = {
  revisionId: string;
  revisionNumber: number;
  isCurrent: boolean;
  workflowVersion: 1 | 2 | 3;
  mdSignoffReasons?: string[];
  // Developer Note Rev 01: P6 - one approval for the option set, its tier set by the lowest-GP option;
  // P1 - the Executive Review (options side by side; selling roles, deals above EGP 1.5M; null otherwise).
  optionTier?: OptionTierSummary | null;
  executiveReview?: ExecutiveReview;
  workflowStatus: string;
  fullyApproved: boolean;
  finalApproval: { approvedAt: string; byName: string | null; byRole: string | null; revisionNumber: number | null; calculatedAt: string | null } | null;
  stages: ApprovalWorkflowStage[];
  timeline: { at: string; kind: "revision" | "approval"; revisionNumber: number | null; text?: string; stage?: string; stageLabel?: string; action?: string; byName?: string | null; byRole?: string | null; note?: string; workflowBefore?: string | null; workflowAfter?: string | null }[];
};

/**
 * The Egyptian Rates matrix regions - mirrors backend utils/commercial/regions.js EGYPT_REGIONS: the
 * original eight (QA B2) and the eight added alongside them on 18 Dec 2026 (Region Management). The
 * project form reads the areas and distance bands from GET /commercial/projects/form-options.
 */
export const EGYPT_REGIONS = [
  "Cairo - 10th of Ramadan",
  "Sharqia - Ismailia",
  "Banha - Tanta - Menoufia",
  "Damanhour - Kafr El Sheikh - Mansoura",
  "Fayoum - Beni Suef",
  "Minya - Sohag - Assiut",
  "Qena - Luxor - Aswan",
  "Kharga - Dakhla - Farafra Oases",
  "Giza",
  "Cairo-Alexandria Desert Road",
  "Alexandria",
  "North Coast",
  "Suez",
  "Port Said - Damietta",
  "Red Sea",
  "South Sinai",
] as const;

/** Region Management (18 Dec 2026): a region's areas with their road distance from Cairo and band. */
export type DistanceBand = "Near" | "Medium" | "Far";
export type RegionArea = { name: string; distanceKm: number | null; band?: DistanceBand | "Cairo" | null };
export type RegionDetail = { region: string; transportBasis: "cairo" | "distance"; bands: string[]; areas: RegionArea[] };
/** The Pricing Config "Regions & Yield" row (backend dealEngineSettings.regionTable). */
export type RegionTableRow = RegionDetail & {
  installFrom: string | null;
  yieldFrom: string | null;
  areasCustomised: boolean;
  yield: { own: number | null; effective: number; source: "region" | "default"; followsRegion: string | null; updatedAt: string | null };
};
/** The site pricing a revision / option was calculated with (backend siteRates.siteSummary). */
export type RegionPricing = {
  region: string;
  area: string | null;
  distanceKm: number | null;
  band: DistanceBand | null;
  transportBasis: "cairo" | "distance";
  transportSource: "cairo" | "band" | "region" | null;
  installSource: "region" | "row-used-today" | null;
  installFrom: string | null;
  travelFareEgp: number | null;
  note: string | null;
};
/** A region change's before/after figures for one option (selling figures / costs only for the roles that see them). */
export type RepricingFigures = { netExclVat?: number | null; cogs?: number | null; grossProfitPct?: number | null; installation?: number | null; transport?: number | null; travel?: number | null; band: DistanceBand | null; transportSource: string | null; yieldKwhPerKwp: number | null };
export type ProjectEditHistoryEntry = {
  at: string;
  byName: string | null;
  changes: { field: string; from: unknown; to: unknown }[];
  revisionReset: boolean;
  kind?: "edit" | "region" | null;
  reason?: string | null;
  approvalsReset?: string[];
  repricing?: { status: "pending" | "repriced" | "failed" | "skipped"; revisionNumber?: number | null; error?: string; reason?: string; options?: { key: string | null; name: string | null; before: RepricingFigures | null; after: RepricingFigures | null }[] } | null;
};
export const REGION_REQUIRED_COUNTRIES = ["Egypt"];
export const COMMERCIAL_COUNTRIES = ["Egypt", "Saudi Arabia", "United Arab Emirates", "South Africa", "Europe", "Other Country"];

export type PricingLevers = {
  overheadPct: number;
  contingencyPct: number;
  profitPct: number;
  salesBonusPct: number;
  engineeringIncentivePct: number;
  categoryAdditionPct: number;
  discountPct: number; // customer discount - the only one a Sales/BDM role ever sets
  supplierDiscountPct: number; // negotiated with the supplier, reduces COGS first - never shown to the customer
};

// Deal Engine Changes Required Rev 02, R6/R7 - a null limit means "not yet set" (the MD has not
// confirmed a value), never a guessed one; R9's server-side validation skips a null limit entirely.
export type SalesLimits = {
  categoryAdditionDefaultPct: number;
  categoryAdditionMinPct: number | null;
  categoryAdditionMaxPct: number | null;
  discountMaxPct: number;
  concessionCeilingPct: number | null;
  gpFloorPct: number;
};

export type PricingConfig = {
  _id: string;
  version: number;
  /** Config v13: 'gp' (GP, bonus and EBITDA pricing) or 'pool' (v12). */
  pricingMethod?: "gp" | "pool";
  markupMultiplier?: number | null;
  /** Resulting GP % of net with no category addition or discount (backend-computed). */
  resultingGpPct?: number | null;
  levers: PricingLevers;
  vatPctByCountry: Record<string, number>;
  categoryOverrides: Partial<Record<CommercialCategory, Partial<PricingLevers>>>;
  discountAuthorityPct: number;
  salesLimits: SalesLimits;
  salesLimitsBySector: Partial<Record<CommercialCategory, Partial<SalesLimits>>>;
  requireMdApprovalForPolicyChange: boolean;
  note: string;
  updatedByName: string | null;
  updatedAt: string;
  canManage?: boolean;
  engine?: DealEngineSettings;
  /** Region Management (18 Dec 2026): the Regions & Yield table (backend dealEngineSettings.regionTable). */
  regions?: RegionTableRow[] | null;
  proposal?: Record<string, unknown>;
  erpCostAccountCodes: ErpCostAccountCodes;
  // D10: per-person limits (blank = none).
  personalLimits?: { user: string; userName?: string | null; discountMaxPct: number | null; netApprovalLimitEgp: number | null }[];
};

// W11/W14 (Won to ERP Handover) - each lever's OWN ChartOfAccount `code`, or null when Finance has
// not yet confirmed one. wonToErpService.js skips that Average Cost line (with a clear warning)
// rather than guessing, for as long as a code here is null.
export type ErpCostAccountCodes = {
  overhead: string | null;
  contingency: string | null;
  salesBonus: string | null;
  engineeringIncentive: string | null;
};

export type CogsAccountOption = { _id: string; code: string; name: string; nameAr: string };

// Deal Engine settings (backend services/commercial/dealEngineSettings.js ENGINE_DEFAULTS).
export type DealEngineSettings = {
  mc4: { rule: "strings" | "modulePairs"; unitPriceEgp: number };
  accessoriesRateEgpPerKwp: number | null;
  dcAcRatio: { min: number; max: number; flagBelow: number; flagAbove: number };
  yield: { defaultKwhPerKwp: number; byRegion: Record<string, number>; byRegionUpdatedAt?: Record<string, string>; basis: string; quickEstimateKwhPerKwp?: number };
  // Region Management (18 Dec 2026): the MD's own area lists per region, and the band limits (km).
  regionAreas?: Record<string, { name: string; distanceKm: number }[]>;
  distanceBands?: { nearMaxKm: number; mediumMaxKm: number };
  discountRate: number;
  inverterReplacementYear: number;
  twoPhaseEscalation: { first: number; years: number; then: number };
  fxRatesEgp?: { USD: number | null; EUR: number | null; CNY: number | null };
  // AC parallel runs: grouping factor per number of runs (1-6).
  acCable?: { groupingFactors: Record<number, number> };
};

export type PricingConfigApplied = {
  configVersion: number | null;
  appliedAt: string | null;
  source: "config" | "revision" | "legacy" | null;
  levers: PricingLevers | null;
  vatPct: number | null;
  discountAuthorityPct: number | null;
};

export type BoqLine = BoqLineDetails & {
  lineNo: number | string;
  component: string;
  description: string;
  materialItemKey: string | null;
  unit: string;
  qty: number | null;
  unitPrice: number | null;
  total: number | null;
  costGroup: string;
  source: "auto" | "manual" | "override";
  autoQty: number | null;
  autoUnitPrice: number | null;
  // Part A3: per-line category addition / discount (fractions) and the selling figures (selling roles only).
  categoryAdditionPct?: number | null;
  discountPct?: number | null;
  // 4 Dec 2026 ("Supplier Discount & Net COGS Pricing") - negotiated with the supplier, taken
  // before category addition/discount/markup. Selling-tier visibility (same as margin - never the
  // Technical Engineer, never a customer document). `unitPrice`/`total` keep their existing meaning
  // (the list cost, L) for every reader that already used them (ERP, exports, orderedQty);
  // `listUnitPrice`/`listTotal` are the same figures under explicit names for this column, and
  // `netUnitPrice`/`netTotal` are the new N - the figure used throughout the rest of the stack.
  supplierDiscountPct?: number | null;
  supplierDiscountAmt?: number | null;
  supplierDiscountSource?: "override" | "quote" | null;
  listUnitPrice?: number | null;
  listTotal?: number | null;
  netUnitPrice?: number | null;
  netTotal?: number | null;
  // 1 Dec 2026: the BOQ-tab line this line was built from, and whether the placeholder line's item was picked.
  manualLineId?: string | null;
  itemPicked?: boolean;
  // 1 Dec 2026: price after the category addition (before the discount).
  unitAfterCategoryAddition?: number | null;
  lineAfterCategoryAddition?: number | null;
  /** 2 Dec 2026: line total + category addition - discount (both % of the line total, no markup). */
  finalLineTotal?: number | null;
  unitSellingPrice?: number | null;
  lineSellingTotal?: number | null;
  lineMargin?: number | null;
  lineMarginPct?: number | null;
  belowCost?: boolean;
  // A4/A5: set by Refresh prices.
  missingItem?: boolean;
  cheaperQuote?: { unitPrice: number; supplierCode: string | null; supplierName: string | null; materialItemKey: string; validUntil: string | null } | null;
  flag: string | null;
  notes: string;
  // Deal Engine C19/C23 - where a Price Book line's price came from.
  priceSource?: "supplier" | "reference" | null;
  supplierCode?: string | null;
  // The supplier's name at calculation time, and why the price is what it is when that is not
  // obvious (an unapproved supplier's quote not used, a foreign quote at the upload-day rate).
  supplierName?: string | null;
  priceNote?: string | null;
  supplierStatus?: string | null;
  priceFlags?: string[];
  foreignPrice?: number | null;
  priceCurrency?: string | null;
  fxRate?: number | null;
  priceCheckedAt?: string | null;
  priceValidUntil?: string | null;
  priceStaleReason?: string | null;
  // Feature 2 - the selected supplier for this line (populated by the backend), or null/undefined
  // if none chosen yet. Set via PATCH commercial/revisions/:id/boq-lines/:component/vendor.
  vendor?: { _id: string; code: string; legalName: string; status: string } | null;
  // Feature 3/B4 - cumulative quantity already placed on a (non-cancelled) real ERP Purchase Order
  // via "Create PR". Comes straight back with the revision (no extra round trip needed just to
  // show the "Not requested / Partially ordered / Fully ordered" summary on this row); the
  // individual linked Purchase Orders themselves are fetched on demand (see
  // BoqLineProcurementStatus) only when the Create PR modal is opened for a line.
  orderedQty?: number;
  // Supplier price comparison (pricing roles only) - backend supplierPricing.js + boqSupplierSelection.js.
  supplierComparison?: SupplierComparison | null;
};

/** One supplier's offer for a BOQ line's Price Book item, as the backend scored it. */
export type SupplierOffer = {
  supplier: string;
  supplierCode: string | null;
  supplierName: string | null;
  supplierStatus: string | null;
  /** EGP per the item's unit (foreign quotes converted at the current Pricing Configuration rate). */
  unitPrice: number;
  currency: string;
  foreignPrice: number | null;
  fxRate: number | null;
  unit: string | null;
  availability: string | null;
  leadTimeDays: number | null;
  minQuantity: number | null;
  checkedAt: string | null;
  validUntil: string | null;
  stale: boolean;
  staleReason: string | null;
  /** The supplier may price a BOQ (Approved or Conditional). */
  eligible: boolean;
  /** Eligible and usable as it stands (in date, convertible, same unit) - selectable. */
  valid: boolean;
  issues: string[];
};

export type SupplierSelectionStatus = "best" | "review" | "manual" | "selection-invalid" | "reference";

export type SupplierComparison = {
  version: string;
  materialItemKey: string | null;
  status: SupplierSelectionStatus;
  best: SupplierOffer | null;
  selected: SupplierOffer | null;
  offers: SupplierOffer[];
  tie: string[];
  validCount: number;
  selectable: boolean;
  notSelectableReason: string | null;
  /** Selected minus best unit price (EGP), for a manual selection. */
  priceDifference: number;
  notice: string | null;
  selection: {
    mode: "manual";
    supplier: string;
    supplierCode: string | null;
    supplierName: string | null;
    materialItemKey: string | null;
    unitPriceAtSelection: number | null;
    selectedByName: string | null;
    selectedAt: string | null;
    invalidReason: string | null;
  } | null;
};

/** Revision-level BOQ costing summary over the supplier-compared lines (pricing roles only). */
export type SupplierSummary = {
  items: number;
  materialLines: number;
  materialQty: number;
  bestPriceTotal: number;
  selectedTotal: number;
  bestPriceSavings: number;
  manualOverrideCost: number;
  manualCount: number;
  missingSupplierPriceCount: number;
  unpricedCount: number;
  reviewCount: number;
  invalidSelectionCount: number;
  tieCount: number;
  comparedCount: number;
  multiOfferCount: number;
  fullyPriced: boolean;
};

// GET commercial/revisions/:id/boq-lines/:component/procurement-status - fetched when the Create
// PR modal opens for a line, never for every row (would be N+1).
export type BoqLineProcurementStatus = {
  boqQty: number;
  orderedQty: number;
  remainingQty: number;
  requisitions: {
    _id: string;
    code: string;
    status: "draft" | "open" | "cancelled";
    effectiveStatus: "draft" | "open" | "partially_invoiced" | "fully_invoiced" | "cancelled";
    vendorId: string | null;
    quantity: number;
    amount: number;
    createdAt: string;
  }[];
};

export type CommercialPricing = {
  /** Config v13: 'gp' (bonus and incentive a % of GP) or 'pool' (v12, a % of the markup pool). */
  pricingMethod?: "gp" | "pool" | null;
  markupMultiplier?: number | null;
  ebitda?: number | null;
  ebitdaPctOfGp?: number | null;
  ebitdaPctOfNet?: number | null;
  cogs: number | null;
  /** Gross list cost before the supplier discount - reporting-only; null on a revision priced before this field existed. */
  listCogs?: number | null;
  /** Effective (uniform-or-weighted) supplier discount %, and the amount it removed from the gross list cost. COGS above is already net. */
  supplierDiscountPct?: number | null;
  supplierDiscountAmt?: number | null;
  overheadPct: number; overheadAmt: number;
  contingencyPct: number; contingencyAmt: number;
  profitPct: number; profitAmt: number;
  salesBonusPct: number; salesBonusAmt: number;
  engineeringIncentivePct: number; engineeringIncentiveAmt: number;
  categoryAdditionPct: number; categoryAdditionAmt: number;
  discountPct: number; discountAmt: number;
  poolAmt?: number | null;
  basePrice?: number | null;
  netExclVat: number | null;
  vatPct: number; vatAmt: number | null;
  grossInclVat: number | null;
  perKwpExclVat: number | null;
  perKwpInclVat?: number | null;
  designKwp?: number | null;
  grossProfit: number | null;
  grossProfitPct: number | null;
  operatingProfit?: number | null;
  operatingProfitPct?: number | null;
  discountAboveAuthority?: boolean;
};

/** 1 Dec 2026: a BOQ line added on the BOQ tab, as stored on the revision (unitPrice only for cost roles). */
export type ManualBoqLine = BoqLineDetails & {
  _id: string;
  component: string;
  description?: string;
  costGroup?: string | null;
  unit: string;
  qty: number;
  materialItemKey?: string | null;
  unitPrice?: number | null;
  addedByName?: string | null;
  addedAt?: string | null;
};

/**
 * Deal Engine Change Request DE-CR-OPT-01 (14 Dec 2026) - one priced alternative (A/B/C) inside a
 * revision. Same field names as the top-level CommercialRevision fields it parallels; see
 * backend services/commercial/revisionOptions.js for the accessor this mirrors.
 */
export type CommercialRevisionOption = {
  key: "A" | "B" | "C";
  name: string;
  isRecommended: boolean;
  category?: string | null;
  engineeringInput: Record<string, unknown>;
  engineeringResult: Record<string, unknown>;
  ruleVersion?: string | null;
  boqLines: BoqLine[];
  manualLines?: ManualBoqLine[];
  itemPicks?: { component: string; materialItemKey: string; qty: number; byName?: string | null; at?: string | null }[];
  boqTotal: number | null;
  supplierSummary?: SupplierSummary | null;
  pricing: CommercialPricing;
  feasibility: Record<string, unknown> | null;
  dieselComparison: Record<string, unknown> | null;
  mdRequired: boolean;
  paymentTermsOverride?: Record<string, unknown> | null;
  // Developer Note Rev 01 (17 Dec 2026): P1 - in the customer proposal (at least one; the Recommended one always);
  // P4 - the option's own design kWp and (hybrid) battery kWh, from its stored result (null = not in the result).
  includeInProposal?: boolean;
  capacity?: { designKwp: number | null; batteryKwh: number | null } | null;
};

/** Developer Note Rev 01, P6: the option set's approval tier comes from its lowest-GP option. */
export type OptionTierSummary = {
  optionCount: number;
  setBy: { key: "A" | "B" | "C"; name: string; gpPct?: number | null } | null;
  text: string;
  tier: string | null;
  note?: string | null;
  perOption: { key: "A" | "B" | "C"; name: string; isRecommended: boolean; gpPct?: number | null; mdRequired: boolean; reasons?: string[]; tier: string | null }[];
};

/** Developer Note Rev 01, P1: the Opportunity Executive Review - the options side by side (selling roles, deals above EGP 1.5M). */
export type ExecutiveReviewRow = {
  key: "A" | "B" | "C"; name: string; isRecommended: boolean; includeInProposal?: boolean;
  designKwp: number | null; batteryKwh: number | null; yearlyGenerationKwh: number | null;
  netExclVat: number | null; grossInclVat: number | null; perKwpExclVat: number | null; paybackLabel: string | null;
  cogs: number | null; grossProfitPct: number | null; ebitdaPctOfNet: number | null; tier: string | null; mdReasons?: string[];
  // Client retest 18 Dec 2026: the option's O&M section (separate from the EPC price).
  omIncluded?: boolean; omTier?: string | null; omTermYears?: number | null; omYearlyFee?: number | null; omContractValue?: number | null;
};
export type ExecutiveReview = { thresholdEgp: number; tierText: string | null; options: ExecutiveReviewRow[] } | null;

export type CommercialRevision = {
  manualLines?: ManualBoqLine[];
  // DE-CR-CAT-01: absent = engineered, as before.
  engineeringMode?: "engineered" | "basic" | null;
  removedLines?: RemovedLine[];
  extraScopes?: { key: ExtraScopeKey; category: string; engineeringInput?: Record<string, unknown>; engineeringResult?: Record<string, unknown> | null }[];
  scopeTotals?: ScopeTotal[];
  offerTotals?: OfferTotals;
  engineeringWarnings?: EngineeringWarning[];
  itemPicks?: { component: string; materialItemKey: string; qty: number; byName?: string | null; at?: string | null }[];
  // DE-CR-OPT-01: absent/length <= 1 = this revision behaves exactly as before Options existed -
  // every field below (boqLines/pricing/feasibility/...) is still the one source of truth.
  options?: CommercialRevisionOption[];
  optionSetActive?: boolean;
  selectedOptionKey?: "A" | "B" | "C" | null;
  // Developer Note Rev 01, P2: the option this response's top-level fields show (the one being edited).
  viewOptionKey?: "A" | "B" | "C" | null;
  optionTier?: OptionTierSummary | null;
  // L5: the design capacity of what this response shows (revisions API only).
  capacity?: { designKwp: number | null; batteryKwh: number | null } | null;
  _id: string;
  project: string;
  revisionNumber: number;
  isCurrent: boolean;
  engineeringInput: Record<string, unknown>;
  engineeringResult: Record<string, unknown>;
  // Deal Engine C11 / C24.
  ruleVersion?: string | null;
  engineSettingsApplied?: Record<string, unknown> | null;
  // Region Management (18 Dec 2026): the region, area, distance band and rate sources it was calculated with.
  regionPricing?: RegionPricing | null;
  priceChangedSinceCalculation?: boolean;
  priceChangedItems?: string[];
  boqLines: BoqLine[];
  boqTotal: number | null;
  supplierSummary?: SupplierSummary | null;
  pricing: CommercialPricing;
  feasibility: Record<string, unknown> | null;
  dieselComparison: Record<string, unknown> | null;
  stage1: ApprovalStage;
  stage2: ApprovalStage;
  md: ApprovalStage;
  mdRequired: boolean;
  releaseStatus: "NOT RELEASED" | "APPROVED FOR ISSUE";
  status?: "Calculated" | "Draft";
  invalidatedAt?: string | null;
  invalidationReason?: string | null;
  pricingConfigApplied?: PricingConfigApplied;
  // R11: a deal-specific override of a policy lever by the S&C Director or MD.
  policyOverride?: { active: boolean; reason: string | null; byName: string | null; at: string | null; policyVersion: number | null };
  waitingOn?: string | null;
  // When the engineering/BOQ/pricing were last actually calculated (not a vendor pick or approval).
  lastCalculatedAt?: string | null;
  // 2 = the 3-stage workflow (Technical -> Sales/BDM -> S&C Director/MD); unset = the earlier rules.
  approvalWorkflow?: number | null;
  createdAt: string;
  updatedAt: string;
  // PATCH commercial/revisions/:id only - what that recalculation changed (never stored).
  recalcSummary?: RecalcSummary | null;
};

type RecalcTotals = { boqTotal?: number | null; netExclVat?: number | null; grossInclVat?: number | null };
export type RecalcSummary = {
  revisionNumber: number;
  previous: RecalcTotals;
  current: RecalcTotals;
  changedLines: { component: string; change: "added" | "changed" | "removed"; qty?: { from: number | null; to: number | null } | number | null; unitPrice?: { from: number | null; to: number | null } | number | null }[];
  overridesKept: number;
  linesWithPriceNotes: string[];
};

export type CommercialProject = {
  _id: string;
  projectCode: string;
  name: string;
  customer: { _id: string; name: string; email?: string; phone?: string; customerNumber?: string };
  country: string;
  region: string | null;
  /** Region Management (18 Dec 2026): the area within the region (its distance decides the transport band). */
  area?: string | null;
  tariffBand?: string | null;
  voltageLevel?: "LV" | "MV" | "HV" | null;
  category: CommercialCategory;
  estimatedSize?: { value: number | null; unit: string | null } | null;
  startedBasic?: boolean;
  oneLineScope?: string | null;
  owner?: { _id: string; name: string } | string | null;
  nextStep?: string | null;
  nextStepDate?: string | null;
  engineeringStatus?: EngineeringStatus | null;
  engineeringStatusReason?: string | null;
  engineeringStatusByName?: string | null;
  /** GET commercial/projects/:id only. */
  state?: ProjectState | null;
  subCategory: string | null;
  currency: string;
  fxRate: number | null;
  scope: CommercialScope;
  // B5 - the same admin-managed Project Manager the ERP Project uses; carried over to the real ERP
  // project on Won and pushed through again on a later change (see commercialProjectModel.js).
  projectManager?: { _id: string; name: string; email?: string | null; isActive?: boolean } | null;
  currentRevision: CommercialRevision | string | null;
  engineeringApprovalRollup: "PENDING" | "APPROVED";
  commercialApprovalRollup: "PENDING" | "APPROVED";
  archived: boolean;
  // MD archive / restore (2 Dec 2026): when, by whom and why the project is archived, and the trail.
  archivedAt?: string | null;
  archivedBy?: string | null;
  archiveReason?: string | null;
  lifecycle?: { action: "archived" | "restored"; at: string; by?: string | null; byName?: string | null; reason?: string | null }[];
  createdBy: { _id: string; name: string } | null;
  createdAt: string;
  updatedAt: string;
  dealNumber?: string | null;
  proposalNumber?: string | null;
  proposedErpProjectNumber?: string | null;
  erpProject?: string | null;
  erpProjectNumber?: string | null;
  crmLead?: string | null;
  crmLeadRef?: string | null;
  // 1 Dec 2026: set when the project was created in the Deal Engine with its CRM lead (created or linked).
  crmLeadLink?: { origin: "deal_engine"; mode: "created" | "linked"; at: string; by?: string | null; byName?: string | null } | null;
  crmSync?: { status: "synced" | "failed" | null; lastEvent: string | null; lastSyncAt: string | null; lastError: string | null } | null;
  estimatedValueEgp?: number | null;
  estimatedKwp?: number | null;
  // Developer Note Rev 01, L5: the lead estimate next to the design kWp (flag above a 30% gap).
  capacityCheck?: {
    estimatedKwp: number | null; designKwp: number | null; gapPct: number | null; flag: boolean; thresholdPct: number;
    estimateSource?: "project" | "lead" | null; anyFlag?: boolean;
    options?: { key: string; name: string; estimatedKwp: number | null; designKwp: number | null; gapPct: number | null; flag: boolean }[];
  } | null;
  leadSource?: string | null;
  leadCampaign?: string | null;
  regionNote?: string | null;
  outcome?: "Open" | "Won" | "Lost";
  outcomeAt?: string | null;
  lostReason?: string | null;
  wonValueEgp?: number | null;
  erpBudget?: { lines: { costCode: string; line: string; budgetEgp: number }[]; totalBudgetEgp: number; check: number; capturedAt: string } | null;
  // DE-CR-OPT-01 (14 Dec 2026): the option the customer accepted - null until recorded, required
  // before Won whenever the current revision holds more than one option.
  selectedOptionKey?: "A" | "B" | "C" | null;
  editHistory?: ProjectEditHistoryEntry[];
};

export type CommercialSyncEvent = {
  _id: string;
  event: "proposal" | "won" | "lost" | "reopen";
  status: "synced" | "failed" | "skipped";
  replay: boolean;
  trigger: string;
  error: string | null;
  identifiers: { dealNumber: string | null; projectCode: string | null; proposalNumber: string | null; proposedErpProjectNumber: string | null };
  actor: { _id: string; name: string } | null;
  createdAt: string;
};

export type MaterialItem = {
  _id: string;
  category: string;
  brand: string;
  model: string;
  spec: string;
  unit: string;
  n1: number | null;
  n2: number | null;
  attrs: Record<string, unknown>;
  unitPrice: number;
  currency: string;
  countryStock: string;
  status: "Available" | "PLACEHOLDER" | "Discontinued";
  /** Labels of the technical data the design engines still need ([] = usable) - utils/commercial/engineSpecs.js. */
  missingSpecs?: string[];
  // A4: the MD set "Approved for pricing" (usable with the minimum data while PLACEHOLDER).
  approvedForPricing?: { at: string; byName?: string | null } | null;
  sourceWorkbook: string;
  // Deal Engine C19: supplier prices (the item's own unitPrice is the Reference price).
  supplierPrices?: {
    supplierCode: string;
    // Added by the API from the supplier record: its name, current status, and whether this price is
    // used by the Deal Engine at all (only Approved / Conditional suppliers price a BOQ).
    supplierName?: string | null;
    supplierStatus?: string | null;
    usedInPricing?: boolean;
    unitPrice: number;
    currency: string;
    foreignPrice: number | null;
    fxRate?: number | null;
    validUntil: string | null;
    checkedAt: string;
    availability: string;
  }[];
  sourceSheet: string;
  effectiveDate: string;
  key: string;
  archived: boolean;
  // ERP BOQ mapping fix - the real catalog Product this Price Book item corresponds to (set by
  // Purchasing), or null if not yet linked. See wonToErpService.js#buildErpBoqLines.
  erpProduct: { _id: string; title: { en: string; ar: string }; sku: string | null; model: string | null } | null;
};

export type CommercialDashboard = {
  totalProjects: number;
  draftProjects: number;
  pendingEngineeringApproval: number;
  pendingCommercialApproval: number;
  approvedProjects: number;
  totalEstimatedProjectValue: number;
  totalEstimatedMaterialCost: number;
  expectedGrossProfit: number;
  averageMarginPct: number | null;
  // Developer Note Rev 01, M12: recurring O&M revenue, reported separately from the EPC figures (money for selling roles only).
  omRevenue?: { wonContracts: number; activeContracts: number; openPipeline: number; annualRecurringRevenueEgp?: number; totalContractValueEgp?: number };
  projectsByCategory: { category: string; count: number }[];
  recentProjects: { _id: string; projectCode: string; name: string; category: string; createdAt: string; updatedAt: string }[];
  // DE-CR-OPT-01 (14 Dec 2026), Part 1 section 9 - all zero/null on a portfolio with no
  // multi-option deals yet.
  multiOptionDealsCount?: number;
  winShareByOption?: { A: number; B: number; C: number };
  recommendedVsNonRecommendedWinShare?: { recommended: number; nonRecommended: number };
  mostSelectedOption?: "A" | "B" | "C" | null;
};

/** GET commercial/projects/:id/delete-check (MD) - what is linked, and whether permanent deletion is allowed. */
export type ProjectDependencyReport = {
  project: { id: string; dealNumber: string | null; projectCode: string; name: string; outcome: string; archived: boolean };
  crm: { lead: string; refCode: string | null; name?: string | null; stage?: string; archived?: boolean; linkedBack?: boolean; missing?: boolean } | null;
  erp: { project: { id: string | null; projectNumber: string | null; exists: boolean } | null; requisitionsFromBoq: number; purchaseOrders?: number; salesOrders?: number; journalEntries?: number; advancePayments?: number; payments?: number; stockTransfers?: number; requisitions?: number };
  dealEngine: { revisions: number; approvals: number; proposals: number; proposalNumbers: string[]; documents: number; syncEvents: number };
  blockers: string[];
  canDelete: boolean;
};

// MD Project Sandbox (8 Dec 2026): a private BOQ/pricing simulation, entirely separate from
// CommercialProject/CommercialRevision above. `lastResult`/scenario `result` carry whatever
// backend `calculateDeal()` returned - the SAME shape a real revision's own fields would have
// (boqLines/pricing/feasibility), so the workspace page renders it with the same building blocks,
// never a second result schema.
export type SandboxCalculateResult = {
  engineeringInput: Record<string, unknown>;
  engineeringResult: Record<string, unknown> & { kWp?: number | null };
  boqLines: BoqLine[];
  boqTotal: number | null;
  pricing: CommercialPricing;
  feasibility: Record<string, unknown> | null;
};

export type SandboxScenario = {
  _id: string;
  name: string;
  engineeringInput: Record<string, unknown>;
  pricingOverrides: Record<string, unknown>;
  result: SandboxCalculateResult | null;
  createdAt: string;
};

export type SandboxSimulation = {
  _id: string;
  simCode: string;
  name: string;
  createdBy: string;
  category: CommercialCategory;
  country: string | null;
  region: string | null;
  engineeringInput: Record<string, unknown>;
  pricingOverrides: Record<string, unknown>;
  lastResult: SandboxCalculateResult | null;
  lastCalculatedAt: string | null;
  scenarios: SandboxScenario[];
  status: "draft" | "calculated";
  createdAt: string;
  updatedAt: string;
};

export type SandboxComparisonRow = {
  name: string;
  kWp: number | null;
  boqTotal: number | null;
  cogs: number | null;
  sellingPrice: number | null;
  grossProfit: number | null;
  grossProfitPct: number | null;
  lineCount: number | null;
};

// Developer Note Rev 01, Part A (DE-CR-OM-01): an O&M contract (backend models/commercial/commercialOmContractModel.js).
export type OmTier = "essential" | "standard" | "premium";
export type OmSegment = "home" | "commercial" | "farm";
export type OmSite = { _id?: string; project?: string | null; name: string; kwp: number; inverterBrand?: string | null; commissioningYear?: number | null; builtByReservia: boolean; region?: string | null };
export type OmCostLine = { type: string; description?: string; qty: number; unit?: string; rate: number; region?: string | null; reason?: string | null; total?: number };
export type OmTierPrice = { kwp: number; tier: OmTier; segment: OmSegment; termYears: number; ratePerKwpYear: number; rateFee: number; minimumFee: number; minimumFeeApplied: boolean; yearlyFee: number; pricePerKwpYear: number; contractValue: number };
export type OmContractPricing = {
  incomplete?: boolean; missing?: string[];
  yearlyCost?: number; markupMultiplier?: number; markupPrice?: number; leversSource?: "om" | "epc"; method?: string;
  yearlyFee?: number | null; pricePerKwpYear?: number | null; tierPrice?: OmTierPrice | null; minimumFee?: number | null; termYears?: number; contractValue?: number | null;
  gpPct?: number | null; flags?: { code: string; message: string }[]; redFlag?: boolean; mdRequired?: boolean; mdReasons?: string[];
};
export type OmScheduleItem = { _id?: string; kind: "invoice" | "visit" | "cleaning" | "renewal_reminder"; dueDate: string; amountEgp?: number | null; label: string; status: string };
export type CommercialOmContract = {
  _id: string; code: string; category: "O&M Services"; origin: "project" | "standalone" | "lead"; dealNumber: string;
  parentProject?: string | { _id: string; projectCode: string; name: string; dealNumber?: string } | null; parentDealNumber?: string | null; sequence?: number | null;
  customer: { _id: string; name: string; phone?: string; customerNumber?: number } | string; crmLead?: string | null; name: string; serviceCall?: boolean;
  sites: OmSite[]; segment: OmSegment; tier: OmTier | null; termYears: number | null; startDate?: string | null;
  conditionSurvey: { required: boolean; done: boolean; at?: string | null; note?: string | null };
  costLines?: OmCostLine[]; pricing?: OmContractPricing | null;
  status: "Draft" | "Approved" | "Issued" | "Won" | "Lost";
  approval?: { approvedByName?: string | null; approvedRole?: string | null; approvedAt?: string | null; reason?: string | null } | null;
  serviceContract?: { number?: string | null; startDate?: string | null; endDate?: string | null; yearlyFeeEgp?: number | null; schedule: OmScheduleItem[]; renewalReminderAt?: string | null } | null;
  history?: { at: string; byName?: string | null; action: string; note?: string | null }[];
  readiness?: string[]; totalKwp?: number; createdAt: string;
};
export type OmPolicyView = {
  tiers: { value: OmTier; label: string; scope: { text: string; visitsPerYear: number; cleaningsPerYear: number; responseHours: number | null } }[];
  segments: { value: OmSegment; label: string }[];
  terms: number[];
  costLineTypes: { value: string; label: string; basis: string; source: string }[];
  ratesEgpPerKwpYear?: Record<OmTier, Record<OmSegment, number>>; minimumFeeEgp?: Record<OmSegment, number>; leversSource?: "om" | "epc"; escalationPct?: number | null;
  paymentTerms: string; renewalReminderDays: number;
};

/** Overall GP adjustment (29 Dec 2026) - commercial/gp-adjustments. */
export type GpRequestStatus = "pending" | "approved" | "rejected" | "withdrawn" | "stale";
export type GpRequest = {
  _id: string;
  status: GpRequestStatus;
  optionKey: string;
  revisionNumber: number;
  submittedAt: string;
  requestedByName?: string;
  note?: string;
  requestedGpPct?: number;
  currentGpPct?: number;
  currentPrice?: number;
  requestedPrice?: number;
  priceDifference?: number;
  totalCost?: number;
  decidedByName?: string | null;
  decidedAt?: string | null;
  comment?: string | null;
  outdated?: string | null;
  canDecide?: boolean;
  canWithdraw?: boolean;
};
export type GpAdjustmentView = {
  optionKey: string;
  blockedReason: string | null;
  canAdjust: boolean;
  canDecide: boolean;
  figures: { totalCost: number; currentPrice: number; currentGpPct: number } | null;
  adjustment: { active: boolean; targetGpPct: number | null; approval: { gpPct: number; byName?: string; at: string } | null; problem: string | null } | null;
  openRequest: GpRequest | null;
  requests: GpRequest[];
};
export type GpPreview = {
  totalCost: number;
  currentPrice: number;
  currentGpPct: number;
  targetGpPct: number;
  adjustedPrice: number;
  adjustedGpPct: number;
  priceDifference: number;
  needsApproval: boolean;
  belowMinimum: boolean;
};
export type ApprovalWorkflowViewWithGp = ApprovalWorkflowView & { gpRequests?: GpRequest[] };
