import { BoqLine, CategoryDetail, CommercialProject, CommercialRevision } from "@/types/commercial";
import { findCategory } from "./categories";

export type UnitPriceRow = { key: string; en: string; ar: string; value: number };

const qtyOf = (lines: BoqLine[], test: (l: BoqLine) => boolean) => lines.filter(test).reduce((t, l) => t + (l.qty || 0), 0);

/**
 * PR-05: the unit price of a category without a kWp - EGP per light, per packaged heater, or per m² of
 * collector. The count comes from the template lines (LB-06 lights, WB-03 heaters, WB-04 collectors); a
 * basic lighting project with hand-typed lines falls back to its stated number of lights. Returns null
 * for PV (priced per kWp) and [] when there is no count to divide by.
 */
export function unitPriceRows(project: CommercialProject, revision: CommercialRevision, categories?: CategoryDetail[]): UnitPriceRow[] | null {
  const category = findCategory(categories, project.category);
  if (!category || category.isPv) return null;
  const net = revision.pricing?.netExclVat;
  if (!(typeof net === "number" && net > 0)) return [];
  const lines = revision.boqLines.filter((l) => !l.byClient);
  const row = (key: string, en: string, ar: string, count: number) => (count > 0 ? [{ key, en, ar, value: net / count }] : []);
  if (category.sizeKind === "lights") {
    const lights = qtyOf(lines, (l) => l.templateCode === "LB-06") || project.estimatedSize?.value || 0;
    return row("perLight", "Price per light excl. VAT", "السعر لكل وحدة إنارة بدون ضريبة", lights);
  }
  if (category.sizeKind === "litres_per_day") {
    const heaters = qtyOf(lines, (l) => l.templateCode === "WB-03");
    if (heaters > 0) return row("perHeater", "Price per packaged heater excl. VAT", "السعر لكل سخان متكامل بدون ضريبة", heaters);
    return row("perCollectorM2", "Price per m² of collector excl. VAT", "السعر لكل م² من المجمعات بدون ضريبة", qtyOf(lines, (l) => l.templateCode === "WB-04" && l.unit === "m²"));
  }
  return [];
}
