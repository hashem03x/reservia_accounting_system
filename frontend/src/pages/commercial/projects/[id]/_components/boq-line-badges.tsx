import { Badge } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { BoqLine } from "@/types/commercial";
import { lineStatus } from "../../../_shared/boqLineStatus";

/** The status of one BOQ line (F-03 to F-07). Price statuses only for roles that receive the costs. */
export default function BoqLineBadges({ line, showPrices }: { line: BoqLine; showPrices: boolean }) {
  const { translate } = useLanguage();
  const status = lineStatus(line);
  const reason = line.zeroCostReason?.trim();
  const badge =
    status === "by_client"
      ? { color: "blue", text: translate("By client", "على العميل") }
      : status === "not_supplied"
        ? { color: "gray", text: translate("Not supplied", "غير مورد") }
        : !showPrices
          ? null
          : status === "price_needed"
            ? { color: "red", text: translate("Price needed", "السعر مطلوب") }
            : status === "zero_needs_reason"
              ? { color: "red", text: translate("Price needed - 0 has no reason", "السعر مطلوب - الصفر بدون سبب") }
              : status === "zero_with_reason"
                ? { color: "gray", text: `${translate("Included / zero", "مشمول / صفر")}: ${reason}` }
                : status === "outdated"
                  ? { color: "orange", text: translate("Price outdated", "السعر قديم") }
                  : null;
  if (!badge) return null;
  return (
    <Badge size="xs" variant="light" color={badge.color} styles={{ label: { whiteSpace: "normal", textTransform: "none" }, root: { height: "auto" } }} data-testid="boq-line-status">
      {badge.text}
    </Badge>
  );
}
