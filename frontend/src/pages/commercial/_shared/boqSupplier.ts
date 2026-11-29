import type { BoqLine, SupplierComparison, SupplierOffer } from "@/types/commercial";

// Display rules for the supplier-aware BOQ (pure - unit tested in boq-supplier.test.ts). The backend
// decides everything (supplierPricing.js / boqSupplierSelection.js); this only names what it decided.

export type LineSupplierState = "best" | "review" | "manual" | "selection-invalid" | "reference" | "rate" | "unpriced";

/** The supplier state of one BOQ line, including lines that are not Price Book items. */
export function lineSupplierState(line: Pick<BoqLine, "supplierComparison" | "unitPrice" | "total" | "materialItemKey">): LineSupplierState {
  const c = line.supplierComparison;
  if (c && c.status) return c.status;
  if (line.unitPrice == null || line.total == null) return "unpriced";
  return "rate";
}

export const STATE_COLOR: Record<LineSupplierState, string> = {
  best: "teal",
  review: "orange",
  manual: "violet",
  "selection-invalid": "red",
  reference: "gray",
  rate: "gray",
  unpriced: "red",
};

type Translate = (en: string, ar: string) => string;
export function stateLabel(state: LineSupplierState, translate: Translate): string {
  switch (state) {
    case "best":
      return translate("Best price", "أفضل سعر");
    case "review":
      return translate("Best price - review", "أفضل سعر - مراجعة");
    case "manual":
      return translate("Manual selection", "اختيار يدوي");
    case "selection-invalid":
      return translate("Selection invalid", "اختيار غير صالح");
    case "reference":
      return translate("No supplier price available", "لا يوجد سعر مورد");
    case "unpriced":
      return translate("No price", "بدون سعر");
    default:
      return translate("Rate / not supplier-priced", "معدل / غير مسعّر من مورد");
  }
}

export type OfferRowState = "best" | "selected" | "higher" | "lower" | "tie" | "not-valid" | "not-eligible";

/** How one offer compares, for the comparison table. */
export function offerRowState(offer: SupplierOffer, cmp: SupplierComparison): OfferRowState {
  if (!offer.eligible) return "not-eligible";
  if (!offer.valid) return "not-valid";
  const isBest = cmp.best && cmp.best.supplier === offer.supplier;
  const isSelected = cmp.selected && cmp.selected.supplier === offer.supplier;
  if (isSelected && !isBest) return "selected";
  if (isBest) return "best";
  if ((cmp.tie || []).includes(offer.supplierCode || "") && cmp.best && Math.abs(offer.unitPrice - cmp.best.unitPrice) < 0.005) return "tie";
  return cmp.best && offer.unitPrice < cmp.best.unitPrice ? "lower" : "higher";
}

/** Unit-price difference from the Best Price (positive = dearer), rounded to cents. */
export function differenceFromBest(offer: SupplierOffer, cmp: SupplierComparison): number | null {
  if (!cmp.best) return null;
  return Math.round((offer.unitPrice - cmp.best.unitPrice) * 100) / 100;
}

/** Whether the line's supplier can be changed by this user now. */
export function canChooseSupplier(line: Pick<BoqLine, "supplierComparison">, { canSelect, locked }: { canSelect: boolean; locked: boolean }): boolean {
  const c = line.supplierComparison;
  return !!c && canSelect && !locked && c.selectable && c.validCount > 0;
}
