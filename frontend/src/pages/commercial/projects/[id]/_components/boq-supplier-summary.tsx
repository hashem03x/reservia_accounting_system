import { Badge } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { formatAmount } from "@/utils/helpers/format-amount";
import { SupplierSummary } from "@/types/commercial";

const r2 = (v: number) => Math.round(v * 100) / 100;

function Figure({ label, value, hint, tone, testId }: { label: string; value: string; hint?: string; tone?: "warn" | "bad" | "good"; testId?: string }) {
  const toneClass = tone === "bad" ? "text-red-700 dark:text-red-400" : tone === "warn" ? "text-amber-700 dark:text-amber-400" : tone === "good" ? "text-teal-700 dark:text-teal-400" : "text-ink";
  return (
    <div className="min-w-0 px-3 py-2">
      <div className="truncate text-[11px] uppercase tracking-wide text-gray-500">{label}</div>
      <div className={`text-base font-semibold tabular-nums ${toneClass}`} data-testid={testId}>
        {value}
      </div>
      {hint && <div className="truncate text-[11px] text-gray-500">{hint}</div>}
    </div>
  );
}

/**
 * BOQ costing summary (pricing roles): the theoretical Best-Price procurement cost next to the cost of
 * the suppliers actually selected, over the lines that have supplier offers. Figures come from the
 * server (revision.supplierSummary, recalculated and saved with every change) - never summed here.
 */
export default function BoqSupplierSummary({ summary, boqTotal, currency }: { summary: SupplierSummary; boqTotal: number | null; currency: string }) {
  const { translate } = useLanguage();
  const missing = summary.missingSupplierPriceCount + summary.unpricedCount;
  return (
    <div className="rounded border border-gray-200 bg-white" data-testid="boq-supplier-summary">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 px-3 py-1.5">
        <span className="text-sm font-semibold">{translate("Procurement costing", "تكلفة التوريد")}</span>
        <Badge size="sm" variant="light" color={summary.fullyPriced && !summary.invalidSelectionCount ? "teal" : "orange"} data-testid="boq-pricing-status">
          {summary.invalidSelectionCount
            ? translate("Supplier selection to fix", "اختيار مورد يحتاج تصحيح")
            : summary.fullyPriced
              ? translate("Fully priced", "مسعّر بالكامل")
              : translate("Not fully priced", "غير مسعّر بالكامل")}
        </Badge>
      </div>
      <div className="grid grid-cols-2 divide-gray-100 sm:grid-cols-4 lg:grid-cols-8 lg:divide-x">
        <Figure label={translate("BOQ items", "بنود الجدول")} value={String(summary.items)} hint={translate(`${summary.materialLines} Price Book items`, `${summary.materialLines} من دليل الأسعار`)} />
        <Figure
          label={translate("Material quantity", "كمية المواد")}
          value={summary.materialQty.toLocaleString("en-US")}
          hint={translate("all Price Book lines, mixed units", "كل البنود، وحدات مختلفة")}
        />
        <Figure label={translate("Best-price cost", "تكلفة أفضل سعر")} value={formatAmount(r2(summary.bestPriceTotal), currency)} hint={translate(`${summary.comparedCount} supplier-priced lines`, `${summary.comparedCount} بند بسعر مورد`)} testId="summary-best-total" />
        <Figure label={translate("Selected-supplier cost", "تكلفة الموردين المختارين")} value={formatAmount(r2(summary.selectedTotal), currency)} hint={translate(`BOQ total ${formatAmount(boqTotal, currency)}`, `الإجمالي ${formatAmount(boqTotal, currency)}`)} testId="summary-selected-total" />
        <Figure label={translate("Best-price savings", "وفر أفضل سعر")} value={formatAmount(r2(summary.bestPriceSavings), currency)} hint={translate("vs the highest valid quotes", "مقارنة بأعلى العروض الصالحة")} tone={summary.bestPriceSavings > 0 ? "good" : undefined} testId="summary-savings" />
        <Figure
          label={translate("Manual override cost", "تكلفة الاختيار اليدوي")}
          value={`${summary.manualOverrideCost > 0 ? "+" : ""}${formatAmount(r2(summary.manualOverrideCost), currency)}`}
          hint={translate(`${summary.manualCount} manual selection(s)`, `${summary.manualCount} اختيار يدوي`)}
          tone={summary.manualOverrideCost > 0 ? "warn" : undefined}
          testId="summary-override-cost"
        />
        <Figure label={translate("Missing supplier price", "بدون سعر مورد")} value={String(missing)} hint={translate(`${summary.unpricedCount} with no price at all`, `${summary.unpricedCount} بدون أي سعر`)} tone={missing ? "warn" : undefined} testId="summary-missing" />
        <Figure label={translate("Needs supplier review", "تحتاج مراجعة")} value={String(summary.reviewCount)} hint={summary.tieCount ? translate(`${summary.tieCount} price tie(s)`, `${summary.tieCount} تعادل`) : undefined} tone={summary.invalidSelectionCount ? "bad" : summary.reviewCount ? "warn" : undefined} testId="summary-review" />
      </div>
    </div>
  );
}
