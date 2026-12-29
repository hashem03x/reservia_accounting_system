import { Alert } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { formatAmount } from "@/utils/helpers/format-amount";
import { CategoryDetail, CommercialPricing, CommercialProject, CommercialRevision, BoqLine } from "@/types/commercial";
import { unitPriceRows } from "../../../_shared/unitPrices";
import { OfferTotalsSummary } from "./boq-classification";

const pct = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? `${Math.round(v * 1000) / 10}%` : "-");

/**
 * The price summary at the bottom of the BOQ tab (MD, 3 Dec 2026): ONLY the deal's totals - COGS,
 * gross profit, net price excl. VAT, VAT, final price incl. VAT, price per kWp excl. and incl. VAT.
 * Nothing that belongs to the Pricing Configuration (overhead, contingency, profit, sales bonus,
 * engineering incentive, EBITDA, markup) - those are on the MD's Pricing tab only. Read-only, from the
 * stored revision (the backend's figures). Selling information: the caller renders it for the
 * boqSelling roles only (never for the Technical Engineer - the API does not send these figures to
 * that role either).
 */
export default function BoqPriceSummary({ pricing, lines, currency, project, revision, categories }: { pricing: CommercialPricing; lines: BoqLine[]; currency: string; project?: CommercialProject; revision?: CommercialRevision; categories?: CategoryDetail[] }) {
  const { translate } = useLanguage();
  const below = lines.filter((l) => l.belowCost);
  const money = (v: number | null | undefined) => formatAmount(typeof v === "number" ? Math.round(v * 100) / 100 : v, currency);
  const kwp = pricing.designKwp ? ` (${pricing.designKwp} kWp)` : "";
  // 4 Dec 2026 ("Supplier Discount & Net COGS Pricing"): Gross List Cost / Less Supplier Discount only
  // show once there's a real supplier discount on this revision - a pre-feature revision has
  // listCogs == null (same figure as cogs, nothing to break out) and is shown exactly as before.
  const hasSupplierDiscount = typeof pricing.listCogs === "number" && typeof pricing.supplierDiscountAmt === "number" && pricing.supplierDiscountAmt > 1e-9;
  const rows: { key: string; label: string; value: string; strong?: boolean }[] = [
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
    { key: "cogs", label: translate("Cost of goods sold (COGS)", "تكلفة البضاعة المباعة"), value: money(pricing.cogs) },
    { key: "gp", label: `${translate("Gross profit", "إجمالي الربح")} (${pct(pricing.grossProfitPct)} ${translate("of net", "من الصافي")})`, value: money(pricing.grossProfit) },
    { key: "net", label: translate("Net price excl. VAT", "السعر الصافي بدون ضريبة"), value: money(pricing.netExclVat), strong: true },
    { key: "vat", label: `${translate("VAT", "ضريبة القيمة المضافة")} (${pct(pricing.vatPct)})`, value: money(pricing.vatAmt) },
    { key: "final", label: translate("Final price incl. VAT", "السعر النهائي شامل الضريبة"), value: money(pricing.grossInclVat), strong: true },
  ];
  // PR-05: price per kWp for PV only; lighting and water heating are priced per light, heater or m² of collector.
  const units = project && revision ? unitPriceRows(project, revision, categories) : null;
  if (units) rows.push(...units.map((u) => ({ key: u.key, label: translate(u.en, u.ar), value: money(u.value) })));
  else
    rows.push(
      { key: "kwp", label: `${translate("Price per kWp excl. VAT", "السعر لكل كيلووات بدون ضريبة")}${kwp}`, value: money(pricing.perKwpExclVat) },
      { key: "kwpVat", label: `${translate("Price per kWp incl. VAT", "السعر لكل كيلووات شامل الضريبة")}${kwp}`, value: money(pricing.perKwpInclVat) }
    );
  return (
    <div className="flex flex-col gap-2" data-testid="boq-price-summary">
      {below.length > 0 && (
        <Alert color="red" variant="light" title={translate("Discount below cost - needs the MD's sign-off", "خصم أقل من التكلفة - يحتاج موافقة العضو المنتدب")} data-testid="boq-below-cost">
          {below.map((l) => l.component).join(", ")}
        </Alert>
      )}
      <div className="rounded-md border border-gray-100 p-3" data-testid="boq-summary">
        {rows.map((r) => (
          <div key={r.key} className="flex justify-between gap-3 border-b border-gray-50 py-1 text-sm" data-testid={`boq-summary-${r.key}`}>
            <span className="text-gray-500">{r.label}</span>
            <span className={`tabular-nums ${r.strong ? "font-bold text-ink" : "font-semibold text-gray-800"}`}>{r.value}</span>
          </div>
        ))}
      </div>
      {revision?.offerTotals && <OfferTotalsSummary totals={revision.offerTotals} currency={currency} />}
    </div>
  );
}
