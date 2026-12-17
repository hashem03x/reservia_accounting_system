import { CommercialRole } from "@/types/commercial";

// Deal Engine Changes Required Rev 02 (19 Nov 2026), R2-R4/R13 - mirrors backend
// utils/commercial/dealEnginePermissions.js's PROJECT_TAB_MATRIX exactly (same rows, same access
// levels). The backend is the real security boundary (R12: hidden tabs return no data, refused
// writes return 403, checked again on every request from the DB-loaded role) - this module only
// decides what the UI shows, so a role never even sees a control the API would refuse anyway.
// Keep the two matrices in sync by hand; there is no shared package between the Node backend and
// the Vite frontend to import a single source of truth from.

export type AccessLevel = "hidden" | "view" | "limited" | "edit";
const LEVEL_RANK: Record<AccessLevel, number> = { hidden: 0, view: 1, limited: 2, edit: 3 };

type MatrixRow = Record<CommercialRole, AccessLevel>;

// 30 Nov 2026 developer requirements, Part B3 - mirrors backend utils/commercial/dealEnginePermissions.js
// exactly. SELLING information (selling prices, margins, price summary, feasibility, proposal values):
// MD, S&C Director, BDM, Marketing, Sales. COST information (unit cost, supplier prices, COGS): those
// roles AND the Technical Engineer, who never sees a selling price. Unit cost is edited by the
// Technical Engineer and the MD only. Pricing Configuration: the MD only.
export const PROJECT_TAB_MATRIX: Record<string, MatrixRow> = {
  overview: { md: "edit", commercial_director: "edit", sales: "view", technical: "edit", procurement: "view", member: "view", bdm: "edit", marketing: "view" },
  overviewPricing: { md: "edit", commercial_director: "edit", sales: "view", technical: "hidden", procurement: "hidden", member: "hidden", bdm: "view", marketing: "view" },
  engineeringInputDesign: { md: "edit", commercial_director: "edit", sales: "view", technical: "edit", procurement: "hidden", member: "hidden", bdm: "edit", marketing: "view" },
  engineeringInputCustomer: { md: "edit", commercial_director: "edit", sales: "view", technical: "edit", procurement: "hidden", member: "hidden", bdm: "edit", marketing: "view" },
  designChecks: { md: "edit", commercial_director: "view", sales: "view", technical: "edit", procurement: "hidden", member: "hidden", bdm: "view", marketing: "view" },
  boqLines: { md: "edit", commercial_director: "edit", sales: "view", technical: "edit", procurement: "view", member: "hidden", bdm: "view", marketing: "view" },
  boqCosts: { md: "edit", commercial_director: "view", sales: "view", technical: "edit", procurement: "hidden", member: "hidden", bdm: "view", marketing: "view" },
  boqMarkup: { md: "edit", commercial_director: "edit", sales: "edit", technical: "edit", procurement: "hidden", member: "hidden", bdm: "edit", marketing: "view" },
  boqSelling: { md: "edit", commercial_director: "view", sales: "view", technical: "hidden", procurement: "hidden", member: "hidden", bdm: "view", marketing: "view" },
  // 17 Dec 2026: the supplier discount % applied to each BOQ line - edited per line by the MD and the Technical Engineer; other roles view/hidden (same as the backend row).
  boqSupplierDiscount: { md: "edit", commercial_director: "view", sales: "view", technical: "edit", procurement: "hidden", member: "hidden", bdm: "view", marketing: "view" },
  pricing: { md: "edit", commercial_director: "edit", sales: "limited", technical: "limited", procurement: "hidden", member: "hidden", bdm: "limited", marketing: "view" },
  feasibility: { md: "edit", commercial_director: "view", sales: "view", technical: "hidden", procurement: "hidden", member: "hidden", bdm: "view", marketing: "view" },
  approvalsStage1: { md: "view", commercial_director: "view", sales: "edit", technical: "edit", procurement: "hidden", member: "view", bdm: "view", marketing: "view" },
  approvalsStage2: { md: "view", commercial_director: "edit", sales: "view", technical: "view", procurement: "hidden", member: "view", bdm: "edit", marketing: "view" },
  proposal: { md: "edit", commercial_director: "edit", sales: "edit", technical: "hidden", procurement: "hidden", member: "hidden", bdm: "edit", marketing: "view" },
};

export const ENGINE_PAGE_MATRIX: Record<string, MatrixRow> = {
  dashboard: { md: "edit", commercial_director: "view", sales: "hidden", technical: "view", procurement: "hidden", member: "hidden", bdm: "view", marketing: "hidden" },
  materials: { md: "edit", commercial_director: "edit", sales: "view", technical: "edit", procurement: "edit", member: "view", bdm: "edit", marketing: "edit" },
  suppliers: { md: "edit", commercial_director: "edit", sales: "view", technical: "edit", procurement: "edit", member: "view", bdm: "edit", marketing: "edit" },
  pricingPolicy: { md: "edit", commercial_director: "hidden", sales: "hidden", technical: "hidden", procurement: "hidden", member: "hidden", bdm: "hidden", marketing: "hidden" },
  priceLists: { md: "edit", commercial_director: "edit", sales: "view", technical: "edit", procurement: "hidden", member: "hidden", bdm: "edit", marketing: "edit" },
  // MD Project Sandbox (8 Dec 2026): the MD only - same client-side convenience gate as Pricing
  // Config above. The server (requireCommercialRole('md') on every /commercial/sandbox route)
  // enforces this regardless; hiding the nav link is never a substitute for that.
  sandbox: { md: "edit", commercial_director: "hidden", sales: "hidden", technical: "hidden", procurement: "hidden", member: "hidden", bdm: "hidden", marketing: "hidden" },
};

/** SELLING roles (mirrors backend PRICING_ROLES): selling prices, margins, summary, feasibility, proposal values. */
export const PRICING_ROLES: CommercialRole[] = ["md", "commercial_director", "bdm", "marketing", "sales"];
export const COST_VIEW_ROLES: CommercialRole[] = [...PRICING_ROLES, "technical"];
export const COST_EDIT_ROLES: CommercialRole[] = ["md", "technical"];
export const canSeePricing = (roles: CommercialRole[] | null | undefined) => (roles || []).some((r) => PRICING_ROLES.includes(r));
export const canSeeCosts = (roles: CommercialRole[] | null | undefined) => (roles || []).some((r) => COST_VIEW_ROLES.includes(r));
export const canEditCosts = (roles: CommercialRole[] | null | undefined) => (roles || []).some((r) => COST_EDIT_ROLES.includes(r));

/** R13: widest access across every Commercial role the user holds (today almost always just one). */
export function widestLevel(row: MatrixRow, roles: CommercialRole[] | null | undefined): AccessLevel {
  let best: AccessLevel = "hidden";
  for (const role of roles || []) {
    const level = row[role];
    if (level && LEVEL_RANK[level] > LEVEL_RANK[best]) best = level;
  }
  return best;
}

export function projectTabAccess(roles: CommercialRole[] | null | undefined, tab: keyof typeof PROJECT_TAB_MATRIX): AccessLevel {
  return widestLevel(PROJECT_TAB_MATRIX[tab], roles);
}

export function enginePageAccess(roles: CommercialRole[] | null | undefined, page: keyof typeof ENGINE_PAGE_MATRIX): AccessLevel {
  return widestLevel(ENGINE_PAGE_MATRIX[page], roles);
}

export const canView = (level: AccessLevel) => level !== "hidden";
export const canEdit = (level: AccessLevel) => level === "edit" || level === "limited";
export const canEditFully = (level: AccessLevel) => level === "edit";

/** Engineering-input keys that are Reservia prices/cost rates - mirrors the backend PRICE_INPUT_KEYS. */
export const PRICE_INPUT_KEYS = [
  "acPricePerMOverride", "fareEgp", "hotelEgpPerRoomNight", "perDiemEgp", "allowanceEgpPerPersonDay", "manualAdders",
  "moduleUnitPrice", "batteryUnitPrice", "inverterUnitPrice", "installationRatePerKwp", "dcCablePricePerM", "acCablePricePerM",
  "mc4PricePerPair", "dcProtectionPrice", "mountingStructureRatePerKwp", "earthingRatePerKwp", "miscRatePerKwp",
  "transportationRatePerKwp", "contingencyRate", "profitMarginRate", "vatRate",
  "balanceOfSystem",
];
/** Of those, the SELLING terms (never shown to or set by the Technical Engineer); the rest are cost inputs. */
export const SELLING_INPUT_KEYS = ["contingencyRate", "profitMarginRate", "vatRate"];

/**
 * A form never sends a price input its role may not set (the server keeps the stored ones): cost inputs
 * only from a cost editor (Technical, MD), selling inputs only from a selling role. `allowAll` (a new
 * project's first revision) sends everything, as before.
 */
export function withoutPriceInputs<T extends Record<string, unknown>>(input: T, allowAll: boolean, { costs = false, selling = false }: { costs?: boolean; selling?: boolean } = {}): T {
  if (allowAll) return input;
  const out = { ...input };
  for (const k of PRICE_INPUT_KEYS) {
    const isSelling = SELLING_INPUT_KEYS.includes(k);
    if ((isSelling && !selling) || (!isSelling && !costs)) delete (out as Record<string, unknown>)[k];
  }
  return out;
}
