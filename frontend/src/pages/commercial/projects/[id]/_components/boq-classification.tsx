import { Badge, Button, Menu } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { formatAmount } from "@/utils/helpers/format-amount";
import { BoqLine, LineClassification, OfferTotals } from "@/types/commercial";
import { classificationOf } from "../../../_shared/boqLineStatus";

export function useClassificationOptions() {
  const { translate } = useLanguage();
  return [
    { value: "included", label: translate("Included", "مشمول") },
    { value: "optional", label: translate("Optional", "اختياري") },
    { value: "excluded", label: translate("Excluded", "مستبعد") },
  ];
}

export function ClassificationBadge({ kind }: { kind: LineClassification }) {
  const { translate } = useLanguage();
  if (kind === "included") return null;
  return (
    <Badge size="xs" variant="outline" color={kind === "optional" ? "blue" : "gray"} styles={{ label: { whiteSpace: "normal", textTransform: "none" }, root: { height: "auto" } }} data-testid="boq-line-class">
      {kind === "optional" ? translate("Optional - priced separately", "اختياري - يُسعّر منفصلاً") : translate("Excluded - not offered", "مستبعد - غير معروض")}
    </Badge>
  );
}

/** Included / Optional / Excluded of one BOQ line: a badge for everyone, the choice for line editors. */
export default function BoqLineClassification({ line, editable, disabled, busy, onChange }: { line: BoqLine; editable: boolean; disabled: boolean; busy: boolean; onChange: (next: LineClassification) => void }) {
  const { translate } = useLanguage();
  const options = useClassificationOptions();
  const kind = classificationOf(line);
  // The server's own refusals; a line already out of the base offer may always be brought back.
  const reason =
    kind !== "included"
      ? null
      : line.locked
        ? translate("Safety item - always included", "بند سلامة - مشمول دائماً")
        : line.byClient
          ? translate("Done by the client", "ينفذه العميل")
          : (line.orderedQty || 0) > 0
            ? translate("Already in a purchase request", "مُدرج في طلب شراء")
            : null;

  function choose(next: string) {
    if (next === kind) return;
    if (next === "excluded" && !window.confirm(translate(`Exclude "${line.component}"? It will not be offered and counts in no total.`, `استبعاد "${line.component}"؟ لن يُعرض على العميل ولن يُحتسب في أي إجمالي.`))) return;
    onChange(next as LineClassification);
  }

  return (
    <div className="mt-1 flex flex-wrap items-center gap-1">
      <ClassificationBadge kind={kind} />
      {editable && (
        <>
          {/* A menu, not an input: the row's first input stays the quantity. */}
          <Menu position="bottom-start" withinPortal>
            <Menu.Target>
              <Button size="compact-xs" variant="default" loading={busy} disabled={disabled || !!reason} rightSection="▾" aria-label={translate(`Offer status of ${line.component}`, `حالة ${line.component} في العرض`)} data-testid="boq-line-classification">
                {options.find((o) => o.value === kind)!.label}
              </Button>
            </Menu.Target>
            <Menu.Dropdown>
              {options.map((o) => (
                <Menu.Item key={o.value} disabled={o.value === kind} onClick={() => choose(o.value)} data-testid={`boq-class-${o.value}`}>
                  {o.label}
                </Menu.Item>
              ))}
            </Menu.Dropdown>
          </Menu>
          {reason && <span className="text-[11px] text-gray-500">{reason}</span>}
        </>
      )}
    </div>
  );
}

/** Base, optional and all-options totals, as the server adds them up (selling roles only receive them). */
export function OfferTotalsSummary({ totals, currency }: { totals: OfferTotals; currency: string }) {
  const { translate } = useLanguage();
  const money = (v: number | null | undefined) => formatAmount(typeof v === "number" ? Math.round(v * 100) / 100 : v, currency);
  const { base, optional, withAllOptions, counts } = totals;
  const rows: { key: string; label: string; value: string; strong?: boolean }[] = [
    { key: "included", label: translate("Included subtotal, excl. VAT", "إجمالي البنود المشمولة بدون ضريبة"), value: money(base?.netExclVat) },
    { key: "optional", label: `${translate("Optional subtotal, excl. VAT", "إجمالي البنود الاختيارية بدون ضريبة")} (${counts.optional})`, value: money(optional.netExclVat) },
    { key: "excluded", label: translate("Excluded lines (in no total)", "البنود المستبعدة (لا تدخل في أي إجمالي)"), value: String(counts.excluded) },
    { key: "base", label: translate("Base proposal total, incl. VAT", "إجمالي العرض الأساسي شامل الضريبة"), value: money(base?.grossInclVat), strong: true },
    { key: "all", label: translate("Total including all optional items, excl. VAT", "الإجمالي مع كل البنود الاختيارية بدون ضريبة"), value: money(withAllOptions?.netExclVat) },
    { key: "allVat", label: translate("Total including all optional items, incl. VAT", "الإجمالي مع كل البنود الاختيارية شامل الضريبة"), value: money(withAllOptions?.grossInclVat), strong: true },
  ];
  return (
    <div className="rounded-md border border-gray-100 p-3" data-testid="offer-totals">
      {rows.map((r) => (
        <div key={r.key} className="flex justify-between gap-3 border-b border-gray-50 py-1 text-sm" data-testid={`offer-totals-${r.key}`}>
          <span className="text-gray-500">{r.label}</span>
          <span className={`tabular-nums ${r.strong ? "font-bold text-ink" : "font-semibold text-gray-800"}`}>{r.value}</span>
        </div>
      ))}
      <p className="mt-2 text-xs text-gray-500">{translate("Optional items are not included in the base proposal price unless explicitly selected and agreed.", "البنود الاختيارية غير مشمولة في سعر العرض الأساسي ما لم يتم اختيارها والاتفاق عليها صراحةً.")}</p>
    </div>
  );
}
