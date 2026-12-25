import { useLanguage } from "@/context/LanguageContext";
import { formatAmount } from "@/utils/helpers/format-amount";
import { UnitPriceRow } from "../../../_shared/unitPrices";

// Config v13 ("GP, Bonus and EBITDA Pricing", 2 Dec 2026) - the ONE project pricing summary, used by
// the BOQ tab's price summary and the MD's Pricing tab. Every figure is the backend's
// (commercialPricingService - the stored revision, GP and EBITDA under the current definitions); this
// component only lays them out, in the document's order:
//   COGS, GP (EGP, % of net), Sales bonus, Engineering incentive, Overhead, Contingency,
//   EBITDA (EGP, % of GP, % of net), Net price, VAT, Final price, Price per kWp.

export type SummaryPricing = {
  pricingMethod?: string | null;
  cogs?: number | null;
  listCogs?: number | null;
  supplierDiscountPct?: number | null;
  supplierDiscountAmt?: number | null;
  grossProfit?: number | null; grossProfitPct?: number | null;
  salesBonusPct?: number | null; salesBonusAmt?: number | null;
  engineeringIncentivePct?: number | null; engineeringIncentiveAmt?: number | null;
  overheadPct?: number | null; overheadAmt?: number | null;
  contingencyPct?: number | null; contingencyAmt?: number | null;
  ebitda?: number | null; ebitdaPctOfGp?: number | null; ebitdaPctOfNet?: number | null;
  netExclVat?: number | null; vatPct?: number | null; vatAmt?: number | null; grossInclVat?: number | null;
  perKwpExclVat?: number | null; designKwp?: number | null;
};

const pct = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? `${Math.round(v * 1000) / 10}%` : "-");

export default function PricingSummary({ pricing, currency, testId = "pricing-summary", unitRows = null }: { pricing: SummaryPricing; currency: string; testId?: string; /** PR-05: replaces the per-kWp row for lighting and water heating. */ unitRows?: UnitPriceRow[] | null }) {
  const { translate } = useLanguage();
  const money = (v: number | null | undefined) => formatAmount(typeof v === "number" ? Math.round(v * 100) / 100 : v, currency);
  const ofGp = pricing.pricingMethod === "gp";
  const basis = ofGp ? translate("of GP", "من إجمالي الربح") : translate("of the markup pool (v12)", "من مجمع الهامش (v12)");
  // 4 Dec 2026 ("Supplier Discount & Net COGS Pricing"): only break the list cost / supplier discount
  // out of COGS when there's an actual supplier discount on this revision - a pre-feature revision
  // (listCogs == null) renders exactly as before.
  const hasSupplierDiscount = typeof pricing.listCogs === "number" && typeof pricing.supplierDiscountAmt === "number" && pricing.supplierDiscountAmt > 1e-9;
  const rows: { key: string; label: string; value: string; strong?: boolean; sub?: boolean }[] = [
    ...(hasSupplierDiscount
      ? [
          { key: "listCogs", label: translate("Gross list cost", "التكلفة الإجمالية (القائمة)"), value: money(pricing.listCogs) },
          {
            key: "supplierDiscount",
            label: `${translate("Less supplier discount", "خصم المورد")} (${pct(pricing.supplierDiscountPct)})`,
            value: `-${money(pricing.supplierDiscountAmt)}`,
          },
        ]
      : []),
    { key: "cogs", label: translate("COGS", "تكلفة البضاعة المباعة"), value: money(pricing.cogs) },
    { key: "gp", label: `${translate("GP (net - COGS)", "إجمالي الربح (الصافي - التكلفة)")} - ${pct(pricing.grossProfitPct)} ${translate("of net", "من الصافي")}`, value: money(pricing.grossProfit), strong: true },
    { key: "sb", label: `${translate("Sales bonus", "عمولة المبيعات")} (${pct(pricing.salesBonusPct)} ${basis})`, value: money(pricing.salesBonusAmt) },
    { key: "ei", label: `${translate("Engineering incentive", "حافز الهندسة")} (${pct(pricing.engineeringIncentivePct)} ${basis})`, value: money(pricing.engineeringIncentiveAmt) },
    { key: "oh", label: `${translate("Overhead", "المصاريف العامة")} (${pct(pricing.overheadPct)} ${translate("of COGS", "من التكلفة")})`, value: money(pricing.overheadAmt) },
    { key: "c", label: `${translate("Contingency", "الطوارئ")} (${pct(pricing.contingencyPct)} ${translate("of COGS", "من التكلفة")})`, value: money(pricing.contingencyAmt) },
    { key: "ebitda", label: translate("EBITDA", "الأرباح قبل الفوائد والضرائب والإهلاك"), value: money(pricing.ebitda), strong: true },
    { key: "ebitdaGp", label: translate("EBITDA % of GP", "نسبة الأرباح من إجمالي الربح"), value: pct(pricing.ebitdaPctOfGp), sub: true },
    { key: "ebitdaNet", label: translate("EBITDA % of net", "نسبة الأرباح من الصافي"), value: pct(pricing.ebitdaPctOfNet), sub: true },
    { key: "net", label: translate("Net price excl. VAT", "السعر الصافي بدون ضريبة"), value: money(pricing.netExclVat), strong: true },
    { key: "vat", label: `${translate("VAT", "ضريبة القيمة المضافة")} (${pct(pricing.vatPct)})`, value: money(pricing.vatAmt) },
    { key: "final", label: translate("Final price incl. VAT", "السعر النهائي شامل الضريبة"), value: money(pricing.grossInclVat), strong: true },
    ...(unitRows
      ? unitRows.map((u) => ({ key: u.key, label: translate(u.en, u.ar), value: money(u.value) }))
      : [{ key: "kwp", label: `${translate("Price per kWp excl. VAT", "السعر لكل كيلووات بدون ضريبة")}${pricing.designKwp ? ` (${pricing.designKwp} kWp)` : ""}`, value: money(pricing.perKwpExclVat) }]),
  ];
  return (
    <div className="rounded-md border border-gray-100 p-3" data-testid={testId}>
      {rows.map((r) => (
        <div key={r.key} className={`flex justify-between gap-3 border-b border-gray-50 py-1 text-sm ${r.sub ? "ps-4" : ""}`} data-testid={`${testId}-${r.key}`}>
          <span className="text-gray-500">{r.label}</span>
          <span className={`tabular-nums ${r.strong ? "font-bold text-ink" : "font-semibold text-gray-800"}`}>{r.value}</span>
        </div>
      ))}
      <p className="mt-2 text-[11px] text-gray-500">
        {ofGp
          ? translate(
              "Config v13: GP = net - COGS; sales bonus and engineering incentive are a % of GP; overhead, contingency and profit a % of COGS; EBITDA = GP - overhead - contingency - bonus - incentive.",
              "الإعداد 13: إجمالي الربح = الصافي - التكلفة؛ العمولة والحافز نسبة من إجمالي الربح؛ المصاريف والطوارئ والربح نسبة من التكلفة؛ الأرباح = إجمالي الربح - المصاريف - الطوارئ - العمولة - الحافز."
            )
          : translate(
              "Priced before Config v13 (markup-pool method): the sales bonus and engineering incentive are a % of the markup pool; the revision keeps its own figures until a new revision is started.",
              "سُعّرت قبل الإعداد 13 (طريقة مجمع الهامش): العمولة والحافز نسبة من مجمع الهامش؛ تحتفظ النسخة بأرقامها حتى بدء نسخة جديدة."
            )}
      </p>
    </div>
  );
}
