import { BoqLine, LineClassification } from "@/types/commercial";

// Screen copy of backend utils/commercial/boqLineRules.js#lineStatus (F-03 to F-07) - that file decides
// what blocks approval and release; this only labels the rows. Keep the two in step.
export type LineStatus = "not_supplied" | "by_client" | "price_needed" | "zero_needs_reason" | "zero_with_reason" | "outdated" | "priced" | "excluded";

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export const classificationOf = (line: BoqLine): LineClassification => line.classification || "included";
/** Only included lines count in the base totals. */
export const isIncluded = (line: BoqLine) => classificationOf(line) === "included";

export function lineStatus(line: BoqLine, now = new Date()): LineStatus {
  if (classificationOf(line) === "excluded") return "excluded";
  if (line.byClient === true) return "by_client";
  if (line.qty === 0) return "not_supplied";
  if (!isNumber(line.qty) || !isNumber(line.unitPrice) || !isNumber(line.total)) return "price_needed";
  if (line.unitPrice === 0 || line.total === 0) return line.zeroCostReason?.trim() ? "zero_with_reason" : "zero_needs_reason";
  if ((line.quoteValidUntil && new Date(line.quoteValidUntil).getTime() < now.getTime()) || (line.priceFlags || []).includes("RECHECK PRICE")) return "outdated";
  return "priced";
}

/** True once at least one line carries a cost: before that a total is "Price needed", never 0. */
export const hasPricedLine = (lines: BoqLine[] | undefined) => (lines || []).some((l) => isNumber(l.total) && l.total > 0);
