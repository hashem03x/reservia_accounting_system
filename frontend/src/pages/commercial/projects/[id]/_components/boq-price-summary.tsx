import { Alert } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { formatAmount } from "@/utils/helpers/format-amount";
import { CommercialPricing, BoqLine } from "@/types/commercial";

const money = (v: number | null | undefined, currency: string) => formatAmount(typeof v === "number" ? Math.round(v * 100) / 100 : v, currency);
const pct = (v: number | null | undefined) => (typeof v === "number" ? `${Math.round(v * 1000) / 10}%` : "-");

/**
 * Part A3: the price summary at the bottom of the BOQ tab (it replaces the project Pricing tab) -
 * read-only, from the stored revision: net, VAT, final price, price per kWp, gross and operating
 * profit. Selling information: the caller renders it for the boqSelling roles only (never for the
 * Technical Engineer - the API does not send these figures to that role either).
 */
export default function BoqPriceSummary({ pricing, lines, currency }: { pricing: CommercialPricing; lines: BoqLine[]; currency: string }) {
  const { translate } = useLanguage();
  const below = lines.filter((l) => l.belowCost);
  const Row = ({ label, value, strong }: { label: string; value: string; strong?: boolean }) => (
    <div className="flex justify-between gap-3 border-b border-gray-50 py-1 text-sm">
      <span className="text-gray-500">{label}</span>
      <span className={`tabular-nums ${strong ? "font-bold text-gray-900" : "font-semibold text-gray-800"}`}>{value}</span>
    </div>
  );
  return (
    <div className="flex flex-col gap-2" data-testid="boq-price-summary">
      {below.length > 0 && (
        <Alert color="red" variant="light" title={translate("Discount below cost - needs the MD's sign-off", "خصم أقل من التكلفة - يحتاج موافقة العضو المنتدب")} data-testid="boq-below-cost">
          {below.map((l) => l.component).join(", ")}
        </Alert>
      )}
      <div className="grid grid-cols-1 gap-x-8 rounded-md border border-gray-100 p-3 md:grid-cols-2">
        <div>
          <Row label={translate("BOQ cost (COGS)", "تكلفة جدول الكميات")} value={money(pricing.cogs, currency)} />
          <Row label={translate("Base price (cost + markup)", "السعر الأساسي (التكلفة + الهامش)")} value={money(pricing.basePrice, currency)} />
          <Row label={translate("Category addition (% of line cost)", "إضافة الفئة (% من تكلفة البند)")} value={`${money(pricing.categoryAdditionAmt, currency)} (${pct(pricing.categoryAdditionPct)})`} />
          <Row label={translate("Discount (% of line cost)", "الخصم (% من تكلفة البند)")} value={`${money(pricing.discountAmt, currency)} (${pct(pricing.discountPct)})`} />
          <Row label={translate("Net price excl. VAT (= total of the Price after discount column)", "السعر الصافي بدون ضريبة (= مجموع عمود السعر بعد الخصم)")} value={money(pricing.netExclVat, currency)} strong />
          <Row label={`${translate("VAT", "ضريبة القيمة المضافة")} (${pct(pricing.vatPct)})`} value={money(pricing.vatAmt, currency)} />
          <Row label={translate("Final price incl. VAT", "السعر النهائي شامل الضريبة")} value={money(pricing.grossInclVat, currency)} strong />
        </div>
        <div>
          <Row label={translate("Price per kWp excl. VAT", "السعر لكل كيلووات بدون ضريبة")} value={money(pricing.perKwpExclVat, currency)} />
          <Row label={translate("Price per kWp incl. VAT", "السعر لكل كيلووات شامل الضريبة")} value={money(pricing.perKwpInclVat, currency)} />
          <Row label={translate("Gross profit (net - COGS)", "إجمالي الربح (الصافي - التكلفة)")} value={`${money(pricing.grossProfit, currency)} (${pct(pricing.grossProfitPct)})`} />
          <Row label={translate("Operating profit", "الربح التشغيلي")} value={`${money(pricing.operatingProfit, currency)} (${pct(pricing.operatingProfitPct)})`} />
          <p className="mt-2 text-[11px] text-gray-500">
            {translate(
              "Overhead, contingency, profit, sales bonus and engineering incentive come from Pricing Configuration only. Category addition and discount are set on each BOQ line above and are calculated on the line cost, before markup (Final Line Total = line total + addition - discount).",
              "المصاريف العامة والطوارئ والربح وعمولة المبيعات وحافز الهندسة من إعدادات التسعير فقط. إضافة الفئة والخصم تُحدد لكل بند أعلاه."
            )}
          </p>
        </div>
      </div>
    </div>
  );
}
