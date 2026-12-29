'use strict';

const ApiError = require('../apiError');
const { classificationOf } = require('./boqLineRules');
const { offerTotals } = require('./offerTotals');
const { priceCommercialRevision, isBelowGpFloor } = require('../../services/commercial/commercialPricingService');

// Reservia Deal Engine - Changes Required Rev 02 (19 Nov 2026), R1-R4 + R12-R13: the ONE place the
// tab/field visibility matrix (section 4) and the pricing-authority split (section 5) are defined.
// Every controller that reads or writes a Commercial project/revision must go through this module,
// never re-decide a role's access inline - that is exactly how the tab matrix and the API would
// drift apart again (T1/T2/T7 in the same document: today nothing ties a tab to a role at all, and
// the few places that DO check a role use three different spellings of it).
//
// R13: "a user with no Deal Engine role sees no Deal Engine data; a user with two roles gets the
// wider right for each field." Every function below takes an ARRAY of roles (req.commercialRoles,
// middleware/commercialAccess.js) and resolves the WIDEST access across all of them - correct for
// today's near-universal single-role case (the array just has one element) and for the day a user
// is ever granted a second Commercial membership, with no second migration needed.

// R1: one label everywhere. The CODE (systemsRegistry.js, User Management, approval checks) never
// changes; this is the single place a human-readable label is attached to it.
const ROLE_LABELS = {
  md: 'Managing Director',
  commercial_director: 'Sales and Commercial Director',
  sales: 'Sales Engineer',
  technical: 'Technical Engineer',
  procurement: 'Procurement',
  member: 'Member',
  // Go-live Developer Pack section 5.2/5.4 - the two Deal Engine roles that did not exist before.
  bdm: 'Business Development Manager',
  marketing: 'Marketing Coordinator',
};
function roleLabel(role) {
  return ROLE_LABELS[role] || role;
}

// Access levels, ordered low to high - "widest" picks the highest-ranked level across a user's roles.
const LEVEL_RANK = { hidden: 0, view: 1, limited: 2, edit: 3 };
const ALL_ROLES = ['md', 'commercial_director', 'sales', 'technical', 'procurement', 'member', 'bdm', 'marketing'];

/**
 * One matrix row: { md, commercial_director, sales, technical, procurement, member } -> access level.
 * Source: Deal Engine Changes Required Rev 02, section 4.1 (project tabs) and 4.2 (engine pages),
 * cross-checked against the acceptance tests A1-A14 in section 7 wherever the PDF's own table
 * layout was ambiguous (its multi-line cells did not survive text extraction cleanly) - A1-A14 are
 * unambiguous "as X, action Y, expected Z" statements and are treated as the ground truth whenever
 * they conflict with a garbled table cell. Every such judgment call is called out below so the MD
 * can correct it directly against the PDF rather than it staying a silent guess.
 */
// Go-live Developer Pack, section 5.4 (23 Nov 2026, MD-approved - supersedes the Rev 02 judgment
// calls below wherever the two actually conflict): adds `bdm` and `marketing`, and reconciles
// `sales`/`commercial_director` against the new, authoritative access matrix. Reconciliation
// notes (every deviation from the OLD Rev02 values is deliberate, not an oversight):
//   - `sales` (the real Sales Engineer's Deal Engine role) moves from edit/limited down to VIEW
//     on Overview, Engineering Input, BOQ items and Pricing - section 5.4's table gives Sales
//     Engineer "View" across all of these; only Stage 1 approval (on deals they own - see
//     services/commercial/approvalService.js) and Proposal issuance stay theirs to act on.
//   - `commercial_director` (S&C Director) GAINS BOQ items/costs access (edit) - this is the
//     explicit F6 fix ("today the commercial_director role has no BOQ tab and cannot raise POs"),
//     and gains Materials edit access.
//   - The table has ONE "Engineering Input" row where Rev 02 had two (design vs. customer-facing
//     sub-sections) - both engineeringInputDesign/Customer below take the SAME value per role for
//     md/commercial_director/sales/technical/bdm/marketing, since the new table does not draw that
//     finer distinction; procurement/member (not part of the new matrix) keep their Rev 02 values.
//   - `marketing` gets Feasibility + Proposal preview as VIEW ONLY (explicit in the matrix) - never
//     edit, never issue, never Pricing.
//   - `bdm` never gets Pricing Config (pricingPolicy) - explicit "BDM: full Deal Engine admin
//     EXCEPT Pricing Config" in the task brief.
// 30 Nov 2026 developer requirements, Part B3 (Deal Engine access by role) - replaces the go-live and
// 26 Nov matrices for md, bdm, marketing, sales and technical. commercial_director (S&C Director)
// keeps its 23 Nov rights except Pricing Configuration (MD only) and signs Stage 2 with the BDM.
// procurement and member are not in the 30 Nov matrix and keep their earlier rights ("no prices").
// "hidden" = removed from the page AND refused by the API, including exports and BOQ downloads.
// The Technical Engineer owns costs and engineering but never sees selling prices or margins.
const PROJECT_TAB_MATRIX = {
  overview: { md: 'edit', commercial_director: 'edit', sales: 'view', technical: 'edit', procurement: 'view', member: 'view', bdm: 'edit', marketing: 'view' },
  // Deal value / price / GP on the Overview = selling information.
  overviewPricing: { md: 'edit', commercial_director: 'edit', sales: 'view', technical: 'hidden', procurement: 'hidden', member: 'hidden', bdm: 'view', marketing: 'view' },
  // B3 "Project: Overview, Engineering Input": MD full, BDM view/edit, Marketing view, Sales view, Technical view/edit.
  engineeringInputDesign: { md: 'edit', commercial_director: 'edit', sales: 'view', technical: 'edit', procurement: 'hidden', member: 'hidden', bdm: 'edit', marketing: 'view' },
  engineeringInputCustomer: { md: 'edit', commercial_director: 'edit', sales: 'view', technical: 'edit', procurement: 'hidden', member: 'hidden', bdm: 'edit', marketing: 'view' },
  designChecks: { md: 'edit', commercial_director: 'view', sales: 'view', technical: 'edit', procurement: 'hidden', member: 'hidden', bdm: 'view', marketing: 'view' },
  // B3 "BOQ: quantity and unit cost": MD full, BDM/Marketing/Sales view only, Technical view/edit.
  boqLines: { md: 'edit', commercial_director: 'edit', sales: 'view', technical: 'edit', procurement: 'view', member: 'hidden', bdm: 'view', marketing: 'view' },
  boqCosts: { md: 'edit', commercial_director: 'view', sales: 'view', technical: 'edit', procurement: 'hidden', member: 'hidden', bdm: 'view', marketing: 'view' },
  // B3 "BOQ: category addition % and discount %": MD full, BDM edit, Marketing view, Sales edit, Technical edit (sees % only).
  boqMarkup: { md: 'edit', commercial_director: 'edit', sales: 'edit', technical: 'edit', procurement: 'hidden', member: 'hidden', bdm: 'edit', marketing: 'view' },
  // B3 "BOQ: selling prices, margins, price summary": MD full, BDM/Marketing/Sales view, Technical hidden.
  boqSelling: { md: 'edit', commercial_director: 'view', sales: 'view', technical: 'hidden', procurement: 'hidden', member: 'hidden', bdm: 'view', marketing: 'view' },
  // 17 Dec 2026 (MD): the supplier discount % APPLIED to each BOQ line - visible to the Technical
  // Engineer as well (next to the category addition % and discount % it already sees). EDITED per
  // line by the MD and the Technical Engineer (revisionService.js#setLinePricing checks this row's
  // edit level for the write). Every other role keeps exactly the boqSelling visibility it had
  // (view or hidden - never edit).
  boqSupplierDiscount: { md: 'edit', commercial_director: 'view', sales: 'view', technical: 'edit', procurement: 'hidden', member: 'hidden', bdm: 'view', marketing: 'view' },
  // The project-level pricing stack (to be replaced by per-line pricing, Part A3): selling information,
  // read-only for everyone but the MD (overhead/contingency/profit/bonus/incentive come only from
  // Pricing Configuration). 'limited' = may set the category addition % and discount %.
  // Until per-line pricing (Part A3) replaces it: BDM, Sales and Technical may set the category addition %
  // and discount % ('limited'; Technical sees only those two percentages), S&C Director keeps its 23 Nov
  // 'edit', Marketing views.
  pricing: { md: 'edit', commercial_director: 'edit', sales: 'limited', technical: 'limited', procurement: 'hidden', member: 'hidden', bdm: 'limited', marketing: 'view' },
  feasibility: { md: 'edit', commercial_director: 'view', sales: 'view', technical: 'hidden', procurement: 'hidden', member: 'hidden', bdm: 'view', marketing: 'view' },
  approvalsStage1: { md: 'view', commercial_director: 'view', sales: 'edit', technical: 'edit', procurement: 'hidden', member: 'view', bdm: 'view', marketing: 'view' },
  approvalsStage2: { md: 'view', commercial_director: 'edit', sales: 'view', technical: 'view', procurement: 'hidden', member: 'view', bdm: 'edit', marketing: 'view' },
  // B3 "Proposal": MD full, BDM view + print Draft, Marketing view, Sales view (+ final issue once all
  // stages are signed - Part C), Technical: the final ISSUED proposal only (handled by the issued-
  // proposal endpoints, not this row). 'edit' here = may issue.
  proposal: { md: 'edit', commercial_director: 'edit', sales: 'edit', technical: 'hidden', procurement: 'hidden', member: 'hidden', bdm: 'edit', marketing: 'view' },
};

const ENGINE_PAGE_MATRIX = {
  // B3 "Dashboard": MD full, BDM view, Marketing hidden, Sales hidden, Technical view.
  dashboard: { md: 'edit', commercial_director: 'view', sales: 'hidden', technical: 'view', procurement: 'hidden', member: 'hidden', bdm: 'view', marketing: 'hidden' },
  // B3 "Materials (Price Book)" and "Suppliers": MD full, BDM view/edit, Marketing admin (add, edit),
  // Sales view only, Technical view/edit. S&C Director approves suppliers (Part C).
  materials: { md: 'edit', commercial_director: 'edit', sales: 'view', technical: 'edit', procurement: 'edit', member: 'view', bdm: 'edit', marketing: 'edit' },
  suppliers: { md: 'edit', commercial_director: 'edit', sales: 'view', technical: 'edit', procurement: 'edit', member: 'view', bdm: 'edit', marketing: 'edit' },
  // B3 "Pricing Configuration": the MD only (page and API).
  pricingPolicy: { md: 'edit', commercial_director: 'hidden', sales: 'hidden', technical: 'hidden', procurement: 'hidden', member: 'hidden', bdm: 'hidden', marketing: 'hidden' },
  // Supplier price lists carry COST prices: the roles that administer suppliers/materials and may see
  // costs upload them; Sales views; procurement/member keep "no prices".
  priceLists: { md: 'edit', commercial_director: 'edit', sales: 'view', technical: 'edit', procurement: 'hidden', member: 'hidden', bdm: 'edit', marketing: 'edit' },
};

/**
 * PRICING AND COMMISSION CONFIDENTIALITY (26 Nov 2026, MD instruction). The ONLY Deal Engine roles
 * that may see any price, cost, margin, deal value or sales commission (the pricing stack's overhead,
 * "Sales Bonus" and "Engineering Incentive"): MD, Sales and Commercial Director and Sales Engineer.
 * BDM may CHANGE the category addition % and discount % (PROJECT_TAB_MATRIX.pricing 'limited') but
 * sees no price. Everyone else - BDM, Technical, Procurement, Member, Marketing, and any user without a
 * Commercial membership (Finance, HR, ERP admins) - gets quantities and specifications only,
 * enforced HERE on every API response (never only in the browser). The matrix rows that carry money
 * must never be wider than this list - checked at load below (pricing: 'limited' is the BDM write).
 */
//
// 30 Nov 2026 (Part B3) splits this in two (decision D-8 in RESERVIA_IMPLEMENTATION_HANDOFF.md):
//   SELLING information (selling prices, margins, price summary, the pricing stack, feasibility,
//   proposal values, deal value): MD, S&C Director, BDM, Marketing Coordinator, Sales Engineer.
//   COST information (BOQ unit costs, supplier prices, Price Book prices, COGS): the selling roles
//   AND the Technical Engineer, who owns costs but never sees a selling price or a margin.
//   Unit cost is EDITED by the Technical Engineer and the MD only (Part A3).
// `PRICING_ROLES` / `canSeePricing` keep their names and mean SELLING.
const PRICING_ROLES = ['md', 'commercial_director', 'bdm', 'marketing', 'sales'];
const COST_VIEW_ROLES = [...PRICING_ROLES, 'technical'];
const COST_EDIT_ROLES = ['md', 'technical'];
for (const row of ['pricing', 'overviewPricing', 'feasibility', 'proposal', 'boqSelling']) {
  // 'limited' on pricing for Technical = the two percentages only (shapeRevisionForRole keeps nothing else).
  const wider = Object.entries(PROJECT_TAB_MATRIX[row]).filter(([r, lvl]) => lvl !== 'hidden' && !PRICING_ROLES.includes(r) && !(row === 'pricing' && r === 'technical' && lvl === 'limited'));
  if (wider.length) throw new Error(`dealEnginePermissions: ${row} is visible to non-selling role(s) ${wider.map(w => w[0]).join(', ')}`);
}
for (const row of ['boqCosts', 'boqSupplierDiscount']) {
  const wider = Object.entries(PROJECT_TAB_MATRIX[row]).filter(([r, lvl]) => lvl !== 'hidden' && !COST_VIEW_ROLES.includes(r));
  if (wider.length) throw new Error(`dealEnginePermissions: ${row} is visible to role(s) without cost access ${wider.map(w => w[0]).join(', ')}`);
}

/** True only for a role that may see SELLING information (R13: any of the user's Commercial roles). */
function canSeePricing(roles) {
  return (roles || []).some(r => PRICING_ROLES.includes(r));
}

/** True for a role that may see COST information (unit costs, supplier and Price Book prices). */
function canSeeCosts(roles) {
  return (roles || []).some(r => COST_VIEW_ROLES.includes(r));
}

/** True for a role that may change a unit cost (Technical Engineer, MD - Part A3). */
function canEditCosts(roles) {
  return (roles || []).some(r => COST_EDIT_ROLES.includes(r));
}

/** The user's active Commercial roles straight from the authenticated user (for routes outside requireCommercialAccess). */
function commercialRolesOf(user) {
  return (Array.isArray(user?.systemMemberships) ? user.systemMemberships : []).filter(m => m.system === 'COMMERCIAL' && m.isActive).map(m => m.role);
}

function assertCanSeePricing(roles, what = 'pricing information') {
  if (!canSeePricing(roles)) throw new ApiError(`You do not have access to ${what} - selling prices are for the MD, the S&C Director, the BDM, the Marketing Coordinator and Sales.`, 403);
}

function assertCanSeeCosts(roles, what = 'cost prices') {
  if (!canSeeCosts(roles)) throw new ApiError(`You do not have access to ${what}.`, 403);
}

/**
 * Keys that carry money anywhere in a Deal Engine document (engineering results, settings, line
 * objects): prices, costs, EGP amounts, margins, profit, commission (sales bonus / engineering
 * incentive), discounts, rates. Matched on the key NAME so a new money field is covered by default.
 * Technical keys keep their names (ratingA, ratedKw, totalFlowM3h, totalRolls...) and survive.
 */
const MONEY_KEY = /price|cost|egp|amt$|amount|margin|profit|bonus|incentive|discount|pric(e|ing)|capex|lcoe|payback|npv|tariff|budget|levers|linetotal|fxrate|supplierprices|pricehistory|valuesnapshot|vat|total$/i;
const MONEY_KEY_EXACT = new Set(['total', 'rate', 'rates', 'ratePerKwp', 'fares', 'hotels', 'perDiem', 'travel', 'personnel', 'priceInfo', 'rev05InternalPricing']);
const isMoneyKey = k => MONEY_KEY_EXACT.has(k) || MONEY_KEY.test(k);

/** Deep copy without any money key (arrays and nested objects too; Dates/ObjectIds kept as they are). */
function redactMoney(value) {
  if (Array.isArray(value)) return value.map(redactMoney);
  if (!value || typeof value !== 'object' || value instanceof Date || value._bsontype || Buffer.isBuffer(value)) return value;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) if (!isMoneyKey(k)) out[k] = redactMoney(v);
  return out;
}

/** Money mentioned in free text ("Earthing works - 100 EGP per design kWp", "x 1500 EGP"). */
const MONEY_TEXT = /(?:\s*[-–x×@:=]\s*)?(?:(?:EGP|USD|EUR|CNY|LE)\s*\d[\d,]*(?:\.\d+)?|\d[\d,]*(?:\.\d+)?\s*(?:EGP|USD|EUR|CNY|LE)\b)/gi;
function scrubMoneyText(text) {
  return typeof text === 'string' ? text.replace(MONEY_TEXT, '').replace(/\s{2,}/g, ' ').trim() : text;
}

/** The engineering-input keys that ARE Reservia prices/cost rates (typed by a pricing role only). */
// (The customer's own figures - bills, tariff, diesel and generator prices for the feasibility - are
// not Reservia pricing and stay with the engineering/customer input rules.)
const PRICE_INPUT_KEYS = [
  // On-Grid / Utility
  'acPricePerMOverride', 'fareEgp', 'hotelEgpPerRoomNight', 'perDiemEgp', 'allowanceEgpPerPersonDay', 'manualAdders',
  // Off-Grid (Rev05 typed rates and legacy typed prices)
  'moduleUnitPrice', 'batteryUnitPrice', 'inverterUnitPrice', 'installationRatePerKwp', 'dcCablePricePerM', 'acCablePricePerM',
  'mc4PricePerPair', 'dcProtectionPrice', 'mountingStructureRatePerKwp', 'earthingRatePerKwp', 'miscRatePerKwp',
  'transportationRatePerKwp', 'contingencyRate', 'profitMarginRate', 'vatRate',
  // Hybrid (30 Nov 2026): the engineer-typed balance-of-system lines carry unit costs.
  'balanceOfSystem',
];
// Of those, the ones that are SELLING terms (margin, contingency on the price, VAT), not costs: never
// shown to or set by a cost-only role (Technical). Every other price input is a COST input.
const SELLING_INPUT_KEYS = ['contingencyRate', 'profitMarginRate', 'vatRate'];
const COST_INPUT_KEYS = PRICE_INPUT_KEYS.filter(k => !SELLING_INPUT_KEYS.includes(k));

// DE-CR-CAT-01 5.2: what a line added by hand holds about its cost, supplier, quote and internal note.
const BOQ_LINE_QUOTE_FIELDS = ['typedUnitCost', 'vatBasis', 'supplierNameTyped', 'ownWork', 'quoteDate', 'quoteValidUntil', 'quoteFile', 'internalNote'];

/** BOQ line fields that carry a COST or its supplier source. */
// finalLineTotal (2 Dec 2026) = line cost + category addition - discount: cost-derived, no markup.
const BOQ_LINE_PRICE_FIELDS = ['unitPrice', 'total', 'finalLineTotal', 'autoUnitPrice', 'foreignPrice', 'priceSource', 'supplierCode', 'supplierName', 'supplierStatus', 'priceFlags', 'priceCurrency', 'fxRate', 'priceCheckedAt', 'priceValidUntil', 'priceStaleReason', 'priceNote', 'supplierComparison', 'cheaperQuote', 'netUnitPrice', 'netTotal', ...BOQ_LINE_QUOTE_FIELDS];
/** BOQ line fields that carry SELLING information (per-line pricing, Part A3). */
const BOQ_LINE_SELLING_FIELDS = ['unitAfterCategoryAddition', 'lineAfterCategoryAddition', 'unitSellingPrice', 'lineSellingTotal', 'lineMarginPct', 'lineMargin', 'belowCost', 'markupBuild'];
// 4 Dec 2026 ("Supplier Discount & Net COGS Pricing"): negotiated supplier terms - MORE sensitive
// than a plain unit cost (a list-vs-net gap reveals exactly what was negotiated with THIS
// supplier), so it is held to the SAME boundary as selling/margin information, not the wider
// "cost role" one `unitPrice`/`total`/`netTotal` already get. `listUnitPrice`/`listTotal` are
// included too - showing list alongside net would reveal the discount amount by subtraction even
// with the % itself hidden.
const BOQ_LINE_SUPPLIER_DISCOUNT_FIELDS = ['supplierDiscountPct', 'supplierDiscountAmt', 'supplierDiscountSource', 'listUnitPrice', 'listTotal'];

// The part of the supplier-discount fields a cost role with boqSupplierDiscount access (the Technical
// Engineer, 17 Dec 2026 - views and edits the % per line) is shown: the % actually applied to the
// line and where it came from (override / inherited). The discount amount and the list figures stay
// hidden as before.
const BOQ_LINE_SUPPLIER_DISCOUNT_VIEW_FIELDS = ['supplierDiscountPct', 'supplierDiscountSource'];

/** True for a role that may SEE the supplier discount % on BOQ lines (boqSupplierDiscount row). */
function canViewSupplierDiscount(roles) {
  return canView(widestLevel(PROJECT_TAB_MATRIX.boqSupplierDiscount, roles));
}

/**
 * A BOQ line with costs but no selling information (the Technical Engineer's BOQ). The supplier
 * discount % stays on the line for a role allowed to see it (boqSupplierDiscount); its amount and
 * the list figures are always removed here.
 */
function costBoqLine(line, roles = []) {
  const out = { ...line };
  const keep = canViewSupplierDiscount(roles) ? BOQ_LINE_SUPPLIER_DISCOUNT_VIEW_FIELDS : [];
  for (const k of [...BOQ_LINE_SELLING_FIELDS, ...BOQ_LINE_SUPPLIER_DISCOUNT_FIELDS]) if (!keep.includes(k)) delete out[k];
  return out;
}

/** A BOQ line with quantities and specifications only (the technical BOQ). */
function technicalBoqLine(line) {
  const out = { ...line };
  for (const k of [...BOQ_LINE_PRICE_FIELDS, ...BOQ_LINE_SELLING_FIELDS, ...BOQ_LINE_SUPPLIER_DISCOUNT_FIELDS]) delete out[k];
  for (const k of ['description', 'notes', 'flag', 'zeroCostReason', 'customerDescription']) if (out[k]) out[k] = scrubMoneyText(out[k]);
  return out;
}

/**
 * Write-side guard for a non-pricing role: a price may not be typed in (engineering price inputs,
 * BOQ unit-price overrides, re-applying pricing levers), and the stored price inputs it cannot see
 * are KEPT (merged back) instead of being wiped by a form that never showed them.
 */
function guardPriceWrites(roles, { engineeringInput, storedInput, manualOverrides, storedLines, applyCurrentConfig } = {}) {
  if (roles && roles.includes('md')) return engineeringInput;
  // Re-applying the pricing configuration changes the SELLING terms - a selling role's action.
  if (applyCurrentConfig && !canSeePricing(roles)) throw new ApiError('Re-applying the pricing configuration is a pricing action - your role cannot do it.', 403);
  // Unit costs (BOQ unit-price overrides) belong to the Technical Engineer and the MD (Part A3).
  if (!canEditCosts(roles)) {
    for (const [component, o] of Object.entries(manualOverrides || {})) {
      if (o && typeof o === 'object' && o.unitPrice !== undefined) throw new ApiError(`"${component}": the unit cost is set by the Technical Engineer or the MD - your role can change quantities only where it may edit the BOQ.`, 403);
      if (o === null && (storedLines || []).some(l => l.component === component && l.source === 'override' && l.unitPrice != null && l.unitPrice !== l.autoUnitPrice)) {
        throw new ApiError(`"${component}" has a unit cost override - only the Technical Engineer or the MD can reset it.`, 403);
      }
    }
  }
  if (!engineeringInput || typeof engineeringInput !== 'object') return engineeringInput;
  // A project's FIRST revision has no stored rates to keep: the form's default rates are accepted.
  if (!storedInput) return engineeringInput;
  // Cost inputs: cost editors only. Selling inputs (margin, contingency, VAT rate): selling roles only.
  const guarded = [...(canEditCosts(roles) ? [] : COST_INPUT_KEYS), ...(canSeePricing(roles) ? [] : SELLING_INPUT_KEYS)];
  const sent = guarded.filter(k => engineeringInput[k] !== undefined && JSON.stringify(engineeringInput[k]) !== JSON.stringify(storedInput?.[k]));
  if (sent.length) {
    throw new ApiError(SELLING_INPUT_KEYS.includes(sent[0]) ? `"${sent[0]}" is a selling term - your role cannot set it.` : `"${sent[0]}" is a cost input - only the Technical Engineer or the MD can set it.`, 403);
  }
  const merged = { ...engineeringInput };
  for (const k of guarded) if (storedInput && storedInput[k] !== undefined) merged[k] = storedInput[k];
  return merged;
}

/** Highest access level across all the user's Commercial roles for one matrix row. R13. */
function widestLevel(matrixRow, roles) {
  let best = 'hidden';
  for (const role of roles || []) {
    const level = matrixRow[role];
    if (level && LEVEL_RANK[level] > LEVEL_RANK[best]) best = level;
  }
  return best;
}

function projectTabAccess(roles, tab) {
  const row = PROJECT_TAB_MATRIX[tab];
  if (!row) throw new Error(`Unknown Deal Engine tab "${tab}".`);
  return widestLevel(row, roles);
}

function enginePageAccess(roles, page) {
  const row = ENGINE_PAGE_MATRIX[page];
  if (!row) throw new Error(`Unknown Deal Engine page "${page}".`);
  return widestLevel(row, roles);
}

const canView = level => level !== 'hidden';
const canEdit = level => level === 'edit' || level === 'limited';
const canEditFully = level => level === 'edit';

// R3 - which engineeringInput keys are the CUSTOMER-FACING feasibility inputs Sales may edit
// (section 1/R3 wording: "bills, consumption, tariff, escalation scenarios, discount rate"). Real
// key names confirmed against services/commercial/boqService.js#computeFeasibility, the one place
// that actually reads them. Every other engineeringInput key (module/kWp/inverter/area/structure/
// yield/irradiation/replacement-year and every category-specific design field) is Technical's.
const CUSTOMER_INPUT_KEYS = [
  'annualBillEgp', 'annualConsumptionKwh', 'tariffEgpPerKwh', 'tariffNote',
  'headlineEscalation', 'sensitivityEscalations', 'escalationScenario2', 'escalationScenario3',
  'discountRate', 'maintenancePctOfCapex', 'degradationPct',
];

// Section 5.2 - the five policy levers (read-only to Sales; a deal override, reason required, for
// S&C/MD) vs. the two fields Sales may move within limits (category addition, discount - Phase 2
// allows Sales to send these two with NO range check yet; the Sales-limits range/ceiling/floor
// validation is R9, which needs R6-R8's new Pricing Policy fields - Phase 3, tracked separately,
// not invented here).
const POLICY_LEVER_KEYS = ['overheadPct', 'contingencyPct', 'profitPct', 'salesBonusPct', 'engineeringIncentivePct'];
const SALES_LIMITED_PRICING_KEYS = ['categoryAdditionPct', 'discountPct'];

/**
 * R12/R9(partial): checks a revision recompute/create request against the Pricing-tab field split.
 * Throws a 403 naming the exact field and limit, matching the PDF's own example message style
 * ("Discount 7% is above the 5% allowed for Sales. Ask the Sales and Commercial Director." - the
 * RANGE check itself is R9/Phase 3; this enforces WHO may touch the field at all).
 */
function assertPricingWriteAllowed(roles, pricingOverrides) {
  if (!pricingOverrides || typeof pricingOverrides !== 'object') return;
  const level = widestLevel(PROJECT_TAB_MATRIX.pricing, roles);
  if (!canView(level)) {
    throw new ApiError('You do not have access to Pricing on this deal.', 403);
  }
  // Part A3 (30 Nov 2026): "Overhead, contingency, profit, sales bonus and engineering incentive come
  // only from Pricing Configuration; no per-project editing" - refused for every role, the MD included
  // (the MD changes them on Pricing Configuration, which every new calculation then uses).
  const policyField = Object.keys(pricingOverrides).find(k => POLICY_LEVER_KEYS.includes(k) && pricingOverrides[k] !== undefined && pricingOverrides[k] !== null);
  if (policyField) {
    throw new ApiError(`${policyField} comes only from Pricing Configuration - it can not be changed on a project.`, 403);
  }
  if (level === 'edit') return; // S&C / MD: category addition, discount and VAT without further restriction.
  // Go-live section 5.4: plain VIEW (the real Sales Engineer's role today) means read-only - not
  // even the two Sales-owned fields below, which is 'limited' specifically (BDM: category
  // addition + discount within Sales limits).
  if (level === 'view') {
    throw new ApiError('Pricing is read-only for this role - ask the Sales and Commercial Director or BDM to change it.', 403);
  }
  // level === 'limited' (BDM, Sales, Technical) - only the category addition % and discount %, which
  // are now set per BOQ line (a revision-level value from an older client applies to every line).
  const keys = Object.keys(pricingOverrides);
  const disallowed = keys.filter(k => !SALES_LIMITED_PRICING_KEYS.includes(k));
  if (disallowed.length) {
    throw new ApiError(`${disallowed[0]} is read-only for this role. Ask the Sales and Commercial Director to change it.`, 403);
  }
}

/** R12/R3: checks a revision recompute/create request against the design/customer input-key split. */
function assertEngineeringInputWriteAllowed(roles, engineeringInput) {
  if (!engineeringInput || typeof engineeringInput !== 'object') return;
  const designLevel = widestLevel(PROJECT_TAB_MATRIX.engineeringInputDesign, roles);
  const customerLevel = widestLevel(PROJECT_TAB_MATRIX.engineeringInputCustomer, roles);
  for (const key of Object.keys(engineeringInput)) {
    const isCustomerKey = CUSTOMER_INPUT_KEYS.includes(key);
    const level = isCustomerKey ? customerLevel : designLevel;
    if (!canEdit(level)) {
      throw new ApiError(
        isCustomerKey
          ? `"${key}" is a customer feasibility input - Technical cannot edit it. Ask Sales.`
          : `"${key}" is a design engineering input - only Technical (or the MD) can edit it.`,
        403
      );
    }
  }
}

/** R12: a blanket gate for the whole Pricing tab (used by read-side endpoints, not the recompute write path above). */
function assertCanViewPricing(roles) {
  if (!canView(widestLevel(PROJECT_TAB_MATRIX.pricing, roles))) {
    throw new ApiError('You do not have access to Pricing on this deal.', 403);
  }
}

/** R12: the whole Proposal tab is Hidden to Technical/Procurement/Member (A1/A12/A13). */
function assertCanAccessProposal(roles) {
  if (!canView(widestLevel(PROJECT_TAB_MATRIX.proposal, roles))) {
    throw new ApiError('You do not have access to the Proposal for this deal.', 403);
  }
}

/**
 * Go-live Developer Pack section 5.4: issuing a proposal needs EDIT-level Proposal access, not
 * just view - Marketing Coordinator (and anyone else at 'view' on this row) can preview/download
 * but never issue. Stricter than assertCanAccessProposal on purpose; always check this before
 * actually issuing, never the view-level check alone.
 */
function assertCanIssueProposal(roles) {
  if (!canEditFully(widestLevel(PROJECT_TAB_MATRIX.proposal, roles))) {
    throw new ApiError('You do not have access to issue a proposal for this deal.', 403);
  }
}

/** R12: Approvals are Hidden to Procurement (A12 does not list Approvals among what procurement may open). */
function assertCanAccessApprovals(roles) {
  const level = widestLevel(PROJECT_TAB_MATRIX.approvalsStage1, roles) === 'hidden' && widestLevel(PROJECT_TAB_MATRIX.approvalsStage2, roles) === 'hidden' ? 'hidden' : 'view';
  if (level === 'hidden') {
    throw new ApiError('You do not have access to Approvals for this deal.', 403);
  }
}

function assertCanAccessEnginePage(roles, page, action = 'view') {
  const level = enginePageAccess(roles, page);
  if (action === 'view' && !canView(level)) {
    throw new ApiError(`You do not have access to ${{ materials: 'Materials', suppliers: 'Suppliers', priceLists: 'supplier price lists', pricingPolicy: 'Pricing Configuration', dashboard: 'the Deal Engine dashboard' }[page] || page} in the Deal Engine.`, 403);
  }
  if (action === 'edit' && !canEditFully(level)) {
    throw new ApiError(`You are not allowed to change ${{ materials: 'Materials', suppliers: 'Suppliers', priceLists: 'supplier price lists', pricingPolicy: 'Pricing Config' }[page] || page} in the Deal Engine.`, 403);
  }
}

// History entries of BOQ lines are written as `BOQ line "name" - label` (revisionService.js).
const COST_HISTORY_LABELS = ['unit cost', 'typed cost', 'VAT basis', 'supplier', 'quote date', 'quote valid until', 'quote file', 'internal note'];
const isLineHistory = field => String(field || '').startsWith('BOQ line "');
const isCostHistory = field => isLineHistory(field) && COST_HISTORY_LABELS.some(label => String(field).endsWith(`" - ${label}`));

/**
 * R12: redacts a plain CommercialProject object for the given roles - price/GP/release-status
 * fields disappear entirely (not just zeroed) for roles the Overview-pricing row hides them from
 * (A1/A12/A13). `currentRevision`, if populated, is redacted too via shapeRevisionForRole.
 */
function shapeProjectForRole(projectObj, roles) {
  if (!projectObj) return projectObj;
  const out = { ...(typeof projectObj.toObject === 'function' ? projectObj.toObject() : projectObj) };
  if (!canView(widestLevel(PROJECT_TAB_MATRIX.overviewPricing, roles)) || !canSeePricing(roles)) {
    delete out.estimatedValueEgp;
    delete out.wonValueEgp;
    delete out.erpBudget;
    // The edit history records the deal value's old -> new value too.
    if (Array.isArray(out.editHistory)) {
      // A BOQ line's entry is named after the line, so it is judged by isCostHistory below instead.
      out.editHistory = out.editHistory.map(h => ({ ...h, changes: (h.changes || []).filter(c => isLineHistory(c.field) || !isMoneyKey(c.field || '')) })).filter(h => h.changes.length);
    }
  }
  // Region Management (18 Dec 2026): a region change's repricing figures follow the same rules as the
  // revision - selling figures for the pricing roles, costs for the cost roles.
  if (Array.isArray(out.editHistory)) {
    const pricing = canSeePricing(roles);
    const costs = canSeeCosts(roles);
    out.editHistory = out.editHistory.map(h => {
      if (!h || !h.repricing || !Array.isArray(h.repricing.options)) return h;
      const strip = o => {
        if (!o) return o;
        const x = { ...o };
        if (!pricing) { delete x.netExclVat; delete x.grossProfitPct; }
        if (!costs) { delete x.cogs; delete x.transport; delete x.installation; delete x.travel; }
        return x;
      };
      return { ...h, repricing: { ...h.repricing, options: h.repricing.options.map(o => ({ ...o, before: strip(o.before), after: strip(o.after) })) } };
    });
  }
  // T-06 history: a change of a line's cost, supplier, quote or internal note follows the line's rules.
  if (Array.isArray(out.editHistory) && !canSeeCosts(roles)) {
    out.editHistory = out.editHistory
      .map(h => ({ ...plainObject(h), changes: (h.changes || []).filter(c => !isCostHistory(c.field)).map(plainObject) }))
      .filter(h => h.changes.length);
  }
  if (out.currentRevision && typeof out.currentRevision === 'object') {
    out.currentRevision = shapeRevisionForRole(out.currentRevision, roles);
  }
  return out;
}

/** A recalculation summary without selling figures (net/gross/price per kWp/GP), costs kept. */
function costRecalcSummary(summary) {
  if (!summary || typeof summary !== 'object') return summary;
  const SELLING = /net|gross|perkwp|profit|margin|vat|feasib|capex|payback|npv|lcoe|price(?!d)/i;
  const strip = v => {
    if (Array.isArray(v)) return v.map(strip);
    if (!v || typeof v !== 'object' || v instanceof Date) return v;
    const o = {};
    for (const [k, x] of Object.entries(v)) if (!SELLING.test(k) || /unitprice|boqtotal|cost/i.test(k)) o[k] = strip(x);
    return o;
  };
  return strip(summary);
}

const plainObject = v => (v && typeof v.toObject === 'function' ? v.toObject() : v);

/** A manual line or a remembered line edit for a role without cost access. */
function withoutCostFields(line) {
  const out = { ...plainObject(line) };
  for (const k of ['unitPrice', ...BOQ_LINE_QUOTE_FIELDS]) delete out[k];
  for (const k of ['description', 'zeroCostReason', 'customerDescription']) if (out[k]) out[k] = scrubMoneyText(out[k]);
  return out;
}

/**
 * DE-CR-CAT-01: the revision fields added for extra scopes, subtotals and O&M, by the same rules as
 * the rest - 'cost' (Technical Engineer: costs, never selling) or 'none' (quantities only).
 */
function redactScopeFields(out, level) {
  if (Array.isArray(out.extraScopes)) {
    out.extraScopes = out.extraScopes.map(s => {
      if (level === 'none') return { ...s, engineeringInput: redactMoney(s.engineeringInput), engineeringResult: redactMoney(s.engineeringResult) };
      const input = { ...s.engineeringInput };
      for (const k of SELLING_INPUT_KEYS) delete input[k];
      return { ...s, engineeringInput: input };
    });
  }
  if (Array.isArray(out.scopeTotals)) out.scopeTotals = out.scopeTotals.map(t => ({ key: t.key, category: t.category, ...(level === 'cost' ? { cogs: t.cogs } : {}) }));
  if (Array.isArray(out.engineeringWarnings) && level === 'none') out.engineeringWarnings = out.engineeringWarnings.map(w => ({ ...w, message: scrubMoneyText(w.message), reason: w.reason ? scrubMoneyText(w.reason) : w.reason }));
  if (Array.isArray(out.lineEdits) && level === 'none') out.lineEdits = out.lineEdits.map(withoutCostFields);
  if (out.omBuild) {
    const { yearlyPrice, shareOfInstallation, ...om } = out.omBuild;
    om.warnings = (om.warnings || []).filter(w => !w.selling);
    if (level === 'none') {
      delete om.yearlyCost;
      om.lines = (om.lines || []).map(technicalBoqLine);
    }
    out.omBuild = om;
  }
}

/**
 * The actual redaction logic of shapeRevisionForRole, factored out so it can run on the revision's
 * own top-level fields AND, identically, on each entry of `out.options` (Deal Engine Change Request
 * DE-CR-OPT-01, 14 Dec 2026) - an option has the exact same field names (pricing/boqLines/
 * feasibility/engineeringInput/...) as a revision's top level, so the SAME redaction rules apply
 * per option: a Technical Engineer must never see selling price/GP/EBITDA on ANY option, not just
 * the one a client happens to request first. Mutates and returns `out`.
 */
function redactRevisionFields(out, roles) {
  // Gross profit / margin = net price - COGS on every revision served (a revision priced before 2 Dec
  // 2026 stored it net of the sales bonus and incentive) - commercialPricingService.js#withGrossProfit.
  // eslint-disable-next-line global-require
  if (out.pricing) out.pricing = require('../../services/commercial/commercialPricingService').withGrossProfit(out.pricing);
  // Base, optional and combined totals: selling figures, for the roles that see the BOQ selling prices.
  if (canSeePricing(roles) && canView(widestLevel(PROJECT_TAB_MATRIX.pricing, roles)) && canView(widestLevel(PROJECT_TAB_MATRIX.boqSelling, roles)) && (out.boqLines || []).some(l => classificationOf(l) !== 'included')) {
    out.offerTotals = offerTotals(out);
  }
  // Pricing confidentiality: a non-pricing role gets the revision with NO money anywhere - the
  // pricing stack (incl. sales bonus = commission), levers, policy override, deal value checks,
  // the engineering result's prices/costs, the price inputs, the BOQ's prices and supplier sources.
  if (!canSeePricing(roles) && canSeeCosts(roles)) {
    // Technical Engineer (Part B3): costs yes - unit costs, supplier offers, COGS - but NO selling
    // price, margin, price summary, pricing stack or feasibility, and only the category addition %
    // and discount % it may set ("Edit (sees % only)").
    const pct = out.pricing ? { categoryAdditionPct: out.pricing.categoryAdditionPct, discountPct: out.pricing.discountPct } : null;
    // 17 Dec 2026: + the revision-level supplier discount % (the default a line without its own uses).
    if (pct && canViewSupplierDiscount(roles) && out.pricing.supplierDiscountPct !== undefined) pct.supplierDiscountPct = out.pricing.supplierDiscountPct;
    for (const k of ['pricing', 'pricingConfigApplied', 'policyOverride', 'feasibility', 'dieselComparison', 'mdRequired', 'mdThresholdOverride', 'finalApproval']) delete out[k];
    if (out.engineeringInput) {
      out.engineeringInput = { ...out.engineeringInput };
      for (const k of SELLING_INPUT_KEYS) delete out.engineeringInput[k];
    }
    if (out.engineSettingsApplied) out.engineSettingsApplied = redactMoney(out.engineSettingsApplied);
    if (Array.isArray(out.boqLines)) out.boqLines = out.boqLines.map(l => costBoqLine(l, roles));
    redactScopeFields(out, 'cost');
    if (out.recalcSummary) out.recalcSummary = costRecalcSummary(out.recalcSummary);
    if (pct) out.pricing = pct;
  } else if (!canSeePricing(roles)) {
    // No cost access either (procurement, member, anyone else): quantities and specifications only.
    const limited = widestLevel(PROJECT_TAB_MATRIX.pricing, roles) === 'limited' && out.pricing
      ? { categoryAdditionPct: out.pricing.categoryAdditionPct, discountPct: out.pricing.discountPct, discountAboveAuthority: out.pricing.discountAboveAuthority }
      : null;
    for (const k of ['pricing', 'pricingConfigApplied', 'policyOverride', 'feasibility', 'dieselComparison', 'mdRequired', 'mdThresholdOverride', 'priceChangedSinceCalculation', 'priceChangedItems', 'finalApproval']) delete out[k];
    if (out.engineeringResult) out.engineeringResult = redactMoney(out.engineeringResult);
    if (out.engineSettingsApplied) out.engineSettingsApplied = redactMoney(out.engineSettingsApplied);
    if (out.engineeringInput) {
      out.engineeringInput = { ...out.engineeringInput };
      for (const k of PRICE_INPUT_KEYS) delete out.engineeringInput[k];
    }
    if (Array.isArray(out.boqLines)) out.boqLines = out.boqLines.map(technicalBoqLine);
    // 1 Dec 2026: a BOQ-tab line's typed unit cost is a cost too.
    if (Array.isArray(out.manualLines)) out.manualLines = out.manualLines.map(withoutCostFields);
    redactScopeFields(out, 'none');
    delete out.boqTotal;
    delete out.supplierSummary;
    if (out.recalcSummary) out.recalcSummary = redactMoney(out.recalcSummary);
    if (limited) out.pricing = limited;
  }
  // Go-live audit: designChecks is 'hidden' for sales/commercial_director/procurement/member/bdm/
  // marketing in the matrix above, but engineeringResult (inverter pick, DC/AC ratio) was never
  // actually stripped for them - the Design Checks card relies entirely on the matrix's
  // tab-visibility gate, which it does not share a row with. Caught by re-reading this function
  // against every PROJECT_TAB_MATRIX row, not by a failing test.
  if (!canView(widestLevel(PROJECT_TAB_MATRIX.designChecks, roles))) {
    delete out.engineeringResult;
    if (Array.isArray(out.extraScopes)) out.extraScopes = out.extraScopes.map(({ engineeringResult, ...scope }) => scope);
  }
  if (!canView(widestLevel(PROJECT_TAB_MATRIX.pricing, roles)) && canSeePricing(roles)) delete out.pricing;
  if (!canView(widestLevel(PROJECT_TAB_MATRIX.feasibility, roles))) {
    delete out.feasibility;
    delete out.dieselComparison;
  }
  const boqCostLevel = widestLevel(PROJECT_TAB_MATRIX.boqCosts, roles);
  if (!canView(widestLevel(PROJECT_TAB_MATRIX.boqLines, roles))) {
    delete out.boqLines;
    delete out.boqTotal;
    delete out.supplierSummary;
  } else if (!canView(boqCostLevel) && Array.isArray(out.boqLines)) {
    out.boqLines = out.boqLines.map(technicalBoqLine);
    delete out.boqTotal;
    delete out.supplierSummary;
  }
  return out;
}

/** R12: redacts a plain CommercialRevision object - pricing/feasibility/BOQ-cost fields per the matrix. */
function shapeRevisionForRole(revisionObj, roles) {
  if (!revisionObj) return revisionObj;
  const out = { ...(typeof revisionObj.toObject === 'function' ? revisionObj.toObject() : revisionObj) };
  redactRevisionFields(out, roles);
  // DE-CR-OPT-01: every option gets the identical redaction a plain single-option revision would -
  // same function, same rules, just run once per option instead of once on the top level.
  if (Array.isArray(out.options)) {
    out.options = out.options.map(opt => redactRevisionFields({ ...(typeof opt.toObject === 'function' ? opt.toObject() : opt) }, roles));
  }
  return out;
}

/**
 * R9: server-side validation of a COMPUTED revision's pricing against the policy version's Sales
 * limits - run only when the acting roles are Sales-limited on Pricing (S&C/MD are "editable
 * without limit", section 5.2). `pricing` is the real priceCommercialRevision() result the
 * revision was just computed with (not a guess); `salesLimits` is pricingConfigService's resolved
 * per-category row (section 5.1/R7). Every check is skipped (not approximated) when its limit is
 * still unset (null) - "do not invent missing approved business limits".
 *
 * Concession % = (policy net price - this net price) / policy net price, where the policy net
 * price is the SAME cogs/levers/VAT priced at the policy's own default category addition and zero
 * discount - verified byte-for-byte against the PDF's worked example (294.8 kWp factory, COGS EGP
 * 4,467,599): category 15%/discount 3% -> 6.26% (A6), category 10%/discount 5% -> 12.18% (A7).
 */
function assertSalesPricingWithinLimits(roles, pricing, salesLimits) {
  const level = widestLevel(PROJECT_TAB_MATRIX.pricing, roles);
  if (level !== 'limited') return; // S&C/MD: "editable without limit" - nothing to check.
  if (!salesLimits) return;

  const { categoryAdditionMinPct, categoryAdditionMaxPct, discountMaxPct, concessionCeilingPct, gpFloorPct, categoryAdditionDefaultPct } = salesLimits;

  if (categoryAdditionMinPct != null && pricing.categoryAdditionPct < categoryAdditionMinPct) {
    throw new ApiError(`Category addition ${pct(pricing.categoryAdditionPct)} is below the ${pct(categoryAdditionMinPct)} minimum allowed for Sales. Ask the Sales and Commercial Director.`, 400);
  }
  if (categoryAdditionMaxPct != null && pricing.categoryAdditionPct > categoryAdditionMaxPct) {
    throw new ApiError(`Category addition ${pct(pricing.categoryAdditionPct)} is above the ${pct(categoryAdditionMaxPct)} maximum allowed for Sales. Ask the Sales and Commercial Director.`, 400);
  }
  if (discountMaxPct != null && pricing.discountPct > discountMaxPct) {
    throw new ApiError(`Discount ${pct(pricing.discountPct)} is above the ${pct(discountMaxPct)} allowed for Sales. Ask the Sales and Commercial Director.`, 400);
  }
  if (gpFloorPct != null && pricing.grossProfitPct != null && isBelowGpFloor(pricing.grossProfitPct, gpFloorPct)) {
    // A BDM sets category addition/discount but may not see margins - the reason without the figures.
    if (!canSeePricing(roles)) throw new ApiError('This category addition and discount would take the deal below the gross profit floor. Ask the Sales and Commercial Director.', 400);
    throw new ApiError(`Gross profit ${pct(pricing.grossProfitPct)} is below the ${pct(gpFloorPct)} floor. Ask the Sales and Commercial Director.`, 400);
  }
  if (concessionCeilingPct != null && categoryAdditionDefaultPct != null) {
    const policy = priceCommercialRevision({
      cogs: pricing.cogs, kWp: pricing.designKwp, vatPct: pricing.vatPct,
      overheadPct: pricing.overheadPct, contingencyPct: pricing.contingencyPct, profitPct: pricing.profitPct,
      salesBonusPct: pricing.salesBonusPct, engineeringIncentivePct: pricing.engineeringIncentivePct,
      categoryAdditionPct: categoryAdditionDefaultPct, discountPct: 0, pricingMethod: pricing.pricingMethod,
    });
    const concessionPct = policy.netExclVat ? (policy.netExclVat - pricing.netExclVat) / policy.netExclVat : 0;
    if (concessionPct > concessionCeilingPct) {
      throw new ApiError(
        `Concession ${pct(concessionPct)} (category addition and discount together) is above the ${pct(concessionCeilingPct)} ceiling, even though each value is inside its own range. Ask the Sales and Commercial Director.`,
        400
      );
    }
  }
}
function pct(fraction) {
  return `${Math.round(fraction * 1000) / 10}%`;
}

/**
 * Part A3 + D10: limits on a per-line category addition / discount change.
 *  - The sector's Sales limits (R7) apply to the 'limited' Pricing roles (BDM, Sales, Technical) on
 *    every CHANGED line (min/max category addition, max discount), then to the whole deal (GP floor,
 *    concession ceiling) through assertSalesPricingWithinLimits on the effective percentages.
 *  - D10 "Sales approval limits per person": the person's own maximum discount (set by the MD on
 *    Pricing Configuration; blank = no personal limit) applies to every role except the MD.
 */
function assertLinePricingWithinLimits(roles, changedLines, pricing, salesLimits, personalLimits) {
  const isMd = (roles || []).includes('md');
  if (!isMd && personalLimits && personalLimits.discountMaxPct != null) {
    const over = (changedLines || []).find(l => l.discountPct > personalLimits.discountMaxPct + 1e-12);
    if (over) throw new ApiError(`"${over.component}": discount ${pct(over.discountPct)} is above your personal limit of ${pct(personalLimits.discountMaxPct)}. Ask the MD.`, 403);
  }
  if (widestLevel(PROJECT_TAB_MATRIX.pricing, roles) !== 'limited' || !salesLimits) return;
  const { categoryAdditionMinPct, categoryAdditionMaxPct, discountMaxPct } = salesLimits;
  for (const l of changedLines || []) {
    if (categoryAdditionMinPct != null && l.categoryAdditionPct < categoryAdditionMinPct - 1e-12) {
      throw new ApiError(`"${l.component}": category addition ${pct(l.categoryAdditionPct)} is below the ${pct(categoryAdditionMinPct)} minimum allowed for Sales. Ask the Sales and Commercial Director.`, 400);
    }
    if (categoryAdditionMaxPct != null && l.categoryAdditionPct > categoryAdditionMaxPct + 1e-12) {
      throw new ApiError(`"${l.component}": category addition ${pct(l.categoryAdditionPct)} is above the ${pct(categoryAdditionMaxPct)} maximum allowed for Sales. Ask the Sales and Commercial Director.`, 400);
    }
    if (discountMaxPct != null && l.discountPct > discountMaxPct + 1e-12) {
      throw new ApiError(`"${l.component}": discount ${pct(l.discountPct)} is above the ${pct(discountMaxPct)} allowed for Sales. Ask the Sales and Commercial Director.`, 400);
    }
  }
  // Deal-level checks (GP floor, concession ceiling) on the whole BOQ; the per-line ranges are done above.
  assertSalesPricingWithinLimits(roles, pricing, { ...salesLimits, categoryAdditionMinPct: null, categoryAdditionMaxPct: null, discountMaxPct: null });
}

/**
 * R11: touching any of the five policy levers on a SPECIFIC deal's Pricing tab (as opposed to the
 * Pricing Policy page itself) is a deal override by definition - the normal, no-override state is
 * simply never sending these keys here at all (computeAndSave inherits them silently from the
 * active policy). Only meaningful for roles whose Pricing access is 'edit' (S&C/MD) - Sales is
 * already blocked from these keys entirely by assertPricingWriteAllowed.
 */
function isPolicyLeverOverride(roles, pricingOverrides) {
  if (!pricingOverrides || typeof pricingOverrides !== 'object') return false;
  if (widestLevel(PROJECT_TAB_MATRIX.pricing, roles) !== 'edit') return false;
  return Object.keys(pricingOverrides).some(k => POLICY_LEVER_KEYS.includes(k));
}

/** R11: a deal override must carry a reason - checked server-side, never just required by the form. */
function assertOverrideReasonGiven(overrideReason) {
  if (!String(overrideReason || '').trim()) {
    throw new ApiError('A reason is required to override a pricing policy lever on this deal.', 400);
  }
}

module.exports = {
  PRICING_ROLES,
  COST_VIEW_ROLES,
  COST_EDIT_ROLES,
  canSeePricing,
  canSeeCosts,
  canEditCosts,
  assertCanSeeCosts,
  costBoqLine,
  canViewSupplierDiscount,
  BOQ_LINE_SUPPLIER_DISCOUNT_VIEW_FIELDS,
  BOQ_LINE_SELLING_FIELDS,
  BOQ_LINE_SUPPLIER_DISCOUNT_FIELDS,
  SELLING_INPUT_KEYS,
  COST_INPUT_KEYS,
  commercialRolesOf,
  assertCanSeePricing,
  redactMoney,
  scrubMoneyText,
  technicalBoqLine,
  guardPriceWrites,
  PRICE_INPUT_KEYS,
  BOQ_LINE_PRICE_FIELDS,
  ALL_ROLES,
  ROLE_LABELS,
  roleLabel,
  PROJECT_TAB_MATRIX,
  ENGINE_PAGE_MATRIX,
  CUSTOMER_INPUT_KEYS,
  POLICY_LEVER_KEYS,
  SALES_LIMITED_PRICING_KEYS,
  widestLevel,
  projectTabAccess,
  enginePageAccess,
  canView,
  canEdit,
  canEditFully,
  assertPricingWriteAllowed,
  assertEngineeringInputWriteAllowed,
  assertSalesPricingWithinLimits,
  assertLinePricingWithinLimits,
  isPolicyLeverOverride,
  assertOverrideReasonGiven,
  assertCanViewPricing,
  assertCanAccessEnginePage,
  assertCanAccessProposal,
  assertCanIssueProposal,
  assertCanAccessApprovals,
  shapeProjectForRole,
  shapeRevisionForRole,
};
