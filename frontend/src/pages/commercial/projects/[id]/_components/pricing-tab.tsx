import { useEffect, useState } from "react";
import { Alert, Badge, Loader, Table, Tooltip } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import useDataHandler from "@/hooks/useDataHandler";
import { formatAmount } from "@/utils/helpers/format-amount";
import errorMessage from "@/utils/helpers/error-message";
import { DataTable, DataTableContainer, dataTableHeadClassName } from "@/components/ui/data-table";
import { CommercialProject, CommercialRevision } from "@/types/commercial";

// BOQ "Pricing" tab (2 Dec 2026) - the MD only. The page shows it to the MD; the API
// (GET commercial/revisions/:id/pricing-breakdown) refuses every other role, so the figures never reach
// another browser. Everything is computed on the server from the stored BOQ with the same rules as the
// BOQ tab, the price summary, the exports and the proposal (category addition and discount on the line
// cost, Final Line Total = line cost + addition - discount, selling = Final Line Total + markup).

type Offer = { supplierCode: string; supplierName: string | null; unitPrice: number; valid: boolean };
type Line = {
  lineNo: string | number | null; component: string; description: string; unit: string; qty: number | null;
  supplierOffers: Offer[]; bestSupplier: { supplierCode: string; supplierName: string | null; unitPrice: number } | null;
  selectedSupplier: { supplierCode: string; supplierName: string | null; status: string | null } | null;
  unitCost: number | null; lineCost: number | null; markupAmt: number | null;
  categoryAdditionPct: number; categoryAdditionAmt: number | null; discountPct: number; discountAmt: number | null;
  finalLineTotal: number | null; sellingTotal: number | null; grossProfit: number | null; grossProfitPct: number | null; belowCost: boolean;
};
type Breakdown = {
  lines: Line[];
  totals: { lineCost: number; markupAmt: number; categoryAdditionAmt: number; discountAmt: number; finalLineTotal: number; sellingTotal: number; grossProfit: number; unpricedLines: string[] };
  project: Record<string, number | null>;
};

const pct = (v: number | null | undefined) => (typeof v === "number" ? `${Math.round(v * 1000) / 10}%` : "-");

export default function PricingTab({ project, revision }: { project: CommercialProject; revision: CommercialRevision }) {
  const { translate, language } = useLanguage();
  const { privateRequest } = useDataHandler({ initialData: null });
  const [data, setData] = useState<Breakdown | null>(null);
  const [error, setError] = useState("");
  const money = (v: number | null | undefined) => formatAmount(typeof v === "number" ? Math.round(v * 100) / 100 : v, project.currency);

  useEffect(() => {
    setData(null);
    setError("");
    privateRequest({ url: `commercial/revisions/${revision._id}/pricing-breakdown`, language })
      .then((res) => setData(res.data as Breakdown))
      .catch((e) => setError(errorMessage(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision._id, revision.updatedAt]);

  if (error) return <Alert color="red">{error}</Alert>;
  if (!data) return <Loader size="sm" />;
  const p = data.project;
  const Row = ({ label, value, strong }: { label: string; value: string; strong?: boolean }) => (
    <div className="flex justify-between gap-3 border-b border-gray-50 py-1 text-sm">
      <span className="text-gray-500">{label}</span>
      <span className={`tabular-nums ${strong ? "font-bold text-gray-900" : "font-semibold text-gray-800"}`}>{value}</span>
    </div>
  );

  return (
    <div className="flex flex-col gap-4" data-testid="pricing-tab">
      <Alert color="gray" variant="light">
        {translate(
          "MD only. Category addition and discount are calculated on the line cost (before markup); Final Line Total = line cost + category addition - discount; selling = Final Line Total + markup (Pricing Configuration). Gross profit = selling price - COGS (line: selling - line cost); gross margin = gross profit / selling price. The sales bonus and engineering incentive are not deducted - they reduce operating profit only.",
          "للعضو المنتدب فقط. تُحسب إضافة الفئة والخصم على تكلفة البند (قبل الهامش)؛ الإجمالي النهائي للبند = التكلفة + إضافة الفئة - الخصم؛ سعر البيع = الإجمالي النهائي + الهامش (إعدادات التسعير). إجمالي الربح = سعر البيع - التكلفة (للبند: سعر البيع - تكلفة البند)؛ هامش الربح الإجمالي = إجمالي الربح / سعر البيع. لا تُخصم عمولة المبيعات وحافز الهندسة - تؤثر على الربح التشغيلي فقط."
        )}
      </Alert>
      {data.totals.unpricedLines.length > 0 && (
        <Alert color="orange" variant="light" data-testid="pricing-tab-unpriced">
          {translate("Not priced yet", "غير مسعّر بعد")}: {data.totals.unpricedLines.join(", ")}
        </Alert>
      )}
      <DataTableContainer>
        <DataTable className="min-w-[1500px]">
          <Table.Thead className={dataTableHeadClassName}>
            <Table.Tr>
              <Table.Th>{translate("Item", "البند")}</Table.Th>
              <Table.Th className="text-right">{translate("Qty", "الكمية")}</Table.Th>
              <Table.Th>{translate("Supplier prices", "أسعار الموردين")}</Table.Th>
              <Table.Th>{translate("Selected supplier", "المورد المختار")}</Table.Th>
              <Table.Th className="text-right">{translate("Unit cost", "تكلفة الوحدة")}</Table.Th>
              <Table.Th className="text-right">{translate("Line cost", "تكلفة البند")}</Table.Th>
              <Table.Th className="text-right">{translate("Markup", "الهامش")}</Table.Th>
              <Table.Th className="text-right">{translate("Category addition", "إضافة الفئة")}</Table.Th>
              <Table.Th className="text-right">{translate("Discount", "الخصم")}</Table.Th>
              <Table.Th className="text-right">{translate("Final Line Total", "الإجمالي النهائي للبند")}</Table.Th>
              <Table.Th className="text-right">{translate("Selling (excl. VAT)", "سعر البيع (بدون ضريبة)")}</Table.Th>
              <Table.Th className="text-right">{translate("Gross profit", "إجمالي الربح")}</Table.Th>
              <Table.Th className="text-right">{translate("GP margin", "هامش الربح")}</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {data.lines.map((l, i) => (
              <Table.Tr key={`${l.component}-${i}`} data-testid={`pricing-line-${l.component}`}>
                <Table.Td className="max-w-[260px]">
                  <div className="font-medium">{l.component}</div>
                  <div className="truncate text-xs text-gray-500" title={l.description}>{l.description}</div>
                </Table.Td>
                <Table.Td className="text-right tabular-nums">
                  {l.qty ?? "-"} {l.unit}
                </Table.Td>
                <Table.Td className="text-xs">
                  {l.supplierOffers.length
                    ? l.supplierOffers.map((o) => (
                        <div key={o.supplierCode} className={o.valid ? "" : "text-gray-400 line-through"}>
                          {o.supplierName || o.supplierCode}: {money(o.unitPrice)}
                          {l.bestSupplier?.supplierCode === o.supplierCode && (
                            <Badge size="xs" color="teal" variant="light" ml={4}>
                              {translate("best", "الأفضل")}
                            </Badge>
                          )}
                        </div>
                      ))
                    : "-"}
                </Table.Td>
                <Table.Td className="text-xs">{l.selectedSupplier ? `${l.selectedSupplier.supplierName || ""} (${l.selectedSupplier.supplierCode})` : "-"}</Table.Td>
                <Table.Td className="text-right tabular-nums">{money(l.unitCost)}</Table.Td>
                <Table.Td className="text-right tabular-nums">{l.lineCost == null ? <span className="text-xs text-red-600">{translate("No price", "بدون سعر")}</span> : money(l.lineCost)}</Table.Td>
                <Table.Td className="text-right tabular-nums">{money(l.markupAmt)}</Table.Td>
                <Table.Td className="text-right tabular-nums">
                  {money(l.categoryAdditionAmt)}
                  <div className="text-[11px] text-gray-500">{pct(l.categoryAdditionPct)}</div>
                </Table.Td>
                <Table.Td className="text-right tabular-nums">
                  {money(l.discountAmt)}
                  <div className="text-[11px] text-gray-500">{pct(l.discountPct)}</div>
                </Table.Td>
                <Table.Td className="text-right font-medium tabular-nums">{money(l.finalLineTotal)}</Table.Td>
                <Table.Td className="text-right font-medium tabular-nums">
                  {money(l.sellingTotal)}
                  {l.belowCost && (
                    <Tooltip label={translate("Below cost - needs the MD's sign-off", "أقل من التكلفة - يحتاج موافقة العضو المنتدب")}>
                      <Badge size="xs" color="red" variant="light" ml={4}>
                        {translate("below cost", "أقل من التكلفة")}
                      </Badge>
                    </Tooltip>
                  )}
                </Table.Td>
                <Table.Td className="text-right tabular-nums">{money(l.grossProfit)}</Table.Td>
                <Table.Td className="text-right tabular-nums">{pct(l.grossProfitPct)}</Table.Td>
              </Table.Tr>
            ))}
            <Table.Tr className="font-semibold" data-testid="pricing-totals">
              <Table.Td colSpan={5} className="text-right">
                {translate("Total", "الإجمالي")}
              </Table.Td>
              <Table.Td className="text-right tabular-nums">{money(data.totals.lineCost)}</Table.Td>
              <Table.Td className="text-right tabular-nums">{money(data.totals.markupAmt)}</Table.Td>
              <Table.Td className="text-right tabular-nums">{money(data.totals.categoryAdditionAmt)}</Table.Td>
              <Table.Td className="text-right tabular-nums">{money(data.totals.discountAmt)}</Table.Td>
              <Table.Td className="text-right tabular-nums">{money(data.totals.finalLineTotal)}</Table.Td>
              <Table.Td className="text-right tabular-nums">{money(data.totals.sellingTotal)}</Table.Td>
              <Table.Td className="text-right tabular-nums">{money(data.totals.grossProfit)}</Table.Td>
              <Table.Td className="text-right tabular-nums">{pct(p.grossProfitPct)}</Table.Td>
            </Table.Tr>
          </Table.Tbody>
        </DataTable>
      </DataTableContainer>

      <div className="grid grid-cols-1 gap-x-8 rounded-md border border-gray-100 p-3 md:grid-cols-2" data-testid="pricing-project-stack">
        <div>
          <Row label={translate("Line cost (COGS)", "تكلفة البنود")} value={money(p.cogs)} />
          <Row label={`${translate("Overhead", "المصاريف العامة")} (${pct(p.overheadPct)})`} value={money(p.overheadAmt)} />
          <Row label={`${translate("Contingency", "الطوارئ")} (${pct(p.contingencyPct)})`} value={money(p.contingencyAmt)} />
          <Row label={`${translate("Profit", "الربح")} (${pct(p.profitPct)})`} value={money(p.profitAmt)} />
          <Row label={`${translate("Sales bonus", "عمولة المبيعات")} (${pct(p.salesBonusPct)})`} value={money(p.salesBonusAmt)} />
          <Row label={`${translate("Engineering incentive", "حافز الهندسة")} (${pct(p.engineeringIncentivePct)})`} value={money(p.engineeringIncentiveAmt)} />
          <Row label={translate("Base price (cost + markup)", "السعر الأساسي (التكلفة + الهامش)")} value={money(p.basePrice)} />
          <Row label={`${translate("Category addition (% of cost)", "إضافة الفئة (% من التكلفة)")} (${pct(p.categoryAdditionPct)})`} value={money(p.categoryAdditionAmt)} />
          <Row label={`${translate("Discount (% of cost)", "الخصم (% من التكلفة)")} (${pct(p.discountPct)})`} value={money(p.discountAmt)} />
        </div>
        <div>
          <Row label={translate("Final Line Totals (cost + addition - discount)", "مجموع الإجماليات النهائية للبنود")} value={money(p.finalLinesTotal)} />
          <Row label={translate("Net price excl. VAT", "السعر الصافي بدون ضريبة")} value={money(p.netExclVat)} strong />
          <Row label={`${translate("VAT", "ضريبة القيمة المضافة")} (${pct(p.vatPct)})`} value={money(p.vatAmt)} />
          <Row label={translate("Final price incl. VAT", "السعر النهائي شامل الضريبة")} value={money(p.grossInclVat)} strong />
          <Row label={translate("Price per kWp excl. VAT", "السعر لكل كيلووات بدون ضريبة")} value={money(p.perKwpExclVat)} />
          <Row label={`${translate("Gross profit (net - COGS)", "إجمالي الربح (الصافي - التكلفة)")} (${pct(p.grossProfitPct)})`} value={money(p.grossProfit)} strong />
          <Row label={`${translate("Operating profit", "الربح التشغيلي")} (${pct(p.operatingProfitPct)})`} value={money(p.operatingProfit)} />
        </div>
      </div>
    </div>
  );
}
