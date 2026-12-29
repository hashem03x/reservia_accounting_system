import { useEffect, useState } from "react";
import { Alert, Badge, Loader, Table, Tooltip } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import useDataHandler from "@/hooks/useDataHandler";
import { formatAmount } from "@/utils/helpers/format-amount";
import errorMessage from "@/utils/helpers/error-message";
import { DataTable, DataTableContainer, dataTableHeadClassName } from "@/components/ui/data-table";
import { CommercialProject, CommercialRevision, LineClassification } from "@/types/commercial";
import { ClassificationBadge } from "./boq-classification";
import PricingSummary, { SummaryPricing } from "./pricing-summary";
import { ScopeSubtotals, SectionShares, TargetPriceControl } from "./pricing-extras";
import useFormOptions from "../../../_shared/useFormOptions";
import { targetPriceAvailable } from "../../../_shared/categories";
import { unitPriceRows } from "../../../_shared/unitPrices";
import { hasPricedLine } from "../../../_shared/boqLineStatus";

// BOQ "Pricing" tab (2 Dec 2026) - the MD only. The page shows it to the MD; the API
// (GET commercial/revisions/:id/pricing-breakdown) refuses every other role, so the figures never reach
// another browser. Everything is computed on the server (commercialPricingService) from the stored BOQ
// with the revision's own method - Config v13: line selling = line cost x (1 + m) + CA - D,
// line GP = selling - line cost; the summary in the document's order (pricing-summary.tsx).

type Offer = { supplierCode: string; supplierName: string | null; unitPrice: number; valid: boolean };
type Line = {
  lineNo: string | number | null; component: string; description: string; unit: string; qty: number | null;
  supplierOffers: Offer[]; bestSupplier: { supplierCode: string; supplierName: string | null; unitPrice: number } | null;
  selectedSupplier: { supplierCode: string; supplierName: string | null; status: string | null } | null;
  unitCost: number | null; lineCost: number | null; listCost: number | null;
  supplierDiscountPct: number | null; supplierDiscountAmt: number | null;
  markupAmt: number | null;
  categoryAdditionPct: number; categoryAdditionAmt: number | null; discountPct: number; discountAmt: number | null;
  finalLineTotal: number | null; sellingTotal: number | null; grossProfit: number | null; grossProfitPct: number | null; belowCost: boolean;
  classification?: LineClassification;
};
type Breakdown = {
  lines: Line[];
  totals: { lineCost: number; listCost: number; supplierDiscountAmt: number; markupAmt: number; categoryAdditionAmt: number; discountAmt: number; finalLineTotal: number; sellingTotal: number; grossProfit: number; unpricedLines: string[]; optional?: { lines: number; lineCost: number; sellingTotal: number; grossProfit: number }; excluded?: { lines: number; lineCost: number } };
  project: SummaryPricing & { markupMultiplier?: number | null };
};

const pct = (v: number | null | undefined) => (typeof v === "number" ? `${Math.round(v * 1000) / 10}%` : "-");

export default function PricingTab({ project, revision, onChanged }: { project: CommercialProject; revision: CommercialRevision; onChanged?: () => void }) {
  const { translate, language } = useLanguage();
  const { categories } = useFormOptions();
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
  const priced = hasPricedLine(revision.boqLines);
  const canTarget = !!onChanged && targetPriceAvailable(project, revision, categories);

  return (
    <div className="flex flex-col gap-4" data-testid="pricing-tab">
      <Alert color="gray" variant="light">
        {translate(
          "MD only. Markup = m x line cost (m from Pricing Configuration); category addition and discount are a % of the line cost; selling = line cost + markup + category addition - discount; line GP = selling - line cost; GP % = line GP / selling. Sales bonus and engineering incentive are a % of the deal GP (Config v13) and are not deducted from GP.",
          "للعضو المنتدب فقط. تُحسب إضافة الفئة والخصم على تكلفة البند (قبل الهامش)؛ الإجمالي النهائي للبند = التكلفة + إضافة الفئة - الخصم؛ سعر البيع = الإجمالي النهائي + الهامش (إعدادات التسعير). إجمالي الربح = سعر البيع - التكلفة (للبند: سعر البيع - تكلفة البند)؛ هامش الربح الإجمالي = إجمالي الربح / سعر البيع. لا تُخصم عمولة المبيعات وحافز الهندسة - تؤثر على الربح التشغيلي فقط."
        )}
      </Alert>
      {canTarget && <TargetPriceControl revision={revision} currency={project.currency} onChanged={onChanged!} />}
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
              <Table.Th className="text-right">{translate("Unit cost (list)", "تكلفة الوحدة (القائمة)")}</Table.Th>
              <Table.Th className="text-right">{translate("List cost", "تكلفة القائمة")}</Table.Th>
              <Table.Th className="text-right">{translate("Supplier discount", "خصم المورد")}</Table.Th>
              <Table.Th className="text-right">{translate("Line cost (net)", "تكلفة البند (الصافية)")}</Table.Th>
              <Table.Th className="text-right">{translate(`Markup (m x net cost${typeof p.markupMultiplier === "number" ? `, m = ${p.markupMultiplier.toFixed(4)}` : ""})`, "الهامش (m × التكلفة الصافية)")}</Table.Th>
              <Table.Th className="text-right">{translate("CA", "إضافة الفئة")}</Table.Th>
              <Table.Th className="text-right">{translate("D", "الخصم")}</Table.Th>
              <Table.Th className="text-right">{translate("Selling", "سعر البيع")}</Table.Th>
              <Table.Th className="text-right">{translate("Line GP", "إجمالي ربح البند")}</Table.Th>
              <Table.Th className="text-right">{translate("GP %", "نسبة إجمالي الربح")}</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {data.lines.map((l, i) => {
              // A typed supplier has no vendor record: the breakdown leaves it out, the revision's line (same order) names it.
              const own = revision.boqLines[i]?.component === l.component ? revision.boqLines[i] : null;
              const typed = own?.ownWork ? translate("Reservia own work", "أعمال ريزرفيا الذاتية") : own?.supplierNameTyped;
              return (
              <Table.Tr key={`${l.component}-${i}`} data-testid={`pricing-line-${l.component}`} className={(l.classification || "included") === "included" ? undefined : "bg-gray-50 text-gray-500 dark:bg-white/5"}>
                <Table.Td className="max-w-[260px]">
                  <div className="font-medium">{l.component}</div>
                  <div className="truncate text-xs text-gray-500" title={l.description}>{l.description}</div>
                  <ClassificationBadge kind={l.classification || "included"} />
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
                <Table.Td className="text-xs" data-testid="pricing-line-supplier">{l.selectedSupplier ? `${l.selectedSupplier.supplierName || ""} (${l.selectedSupplier.supplierCode})` : typed || "-"}</Table.Td>
                <Table.Td className="text-right tabular-nums">{money(l.unitCost)}</Table.Td>
                <Table.Td className="text-right tabular-nums">{l.listCost == null ? <span className="text-xs text-red-600">{translate("No price", "بدون سعر")}</span> : money(l.listCost)}</Table.Td>
                <Table.Td className="text-right tabular-nums">
                  {money(l.supplierDiscountAmt)}
                  <div className="text-[11px] text-gray-500">{pct(l.supplierDiscountPct)}</div>
                </Table.Td>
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
              );
            })}
            <Table.Tr className="font-semibold" data-testid="pricing-totals">
              <Table.Td colSpan={5} className="text-right">
                {translate("Total", "الإجمالي")}
              </Table.Td>
              <Table.Td className="text-right tabular-nums">{money(priced ? data.totals.listCost : null)}</Table.Td>
              <Table.Td className="text-right tabular-nums">{money(priced ? data.totals.supplierDiscountAmt : null)}</Table.Td>
              <Table.Td className="text-right tabular-nums">{money(priced ? data.totals.lineCost : null)}</Table.Td>
              <Table.Td className="text-right tabular-nums">{money(priced ? data.totals.markupAmt : null)}</Table.Td>
              <Table.Td className="text-right tabular-nums">{money(priced ? data.totals.categoryAdditionAmt : null)}</Table.Td>
              <Table.Td className="text-right tabular-nums">{money(priced ? data.totals.discountAmt : null)}</Table.Td>
              <Table.Td className="text-right tabular-nums">{money(priced ? data.totals.sellingTotal : null)}</Table.Td>
              <Table.Td className="text-right tabular-nums">{money(priced ? data.totals.grossProfit : null)}</Table.Td>
              <Table.Td className="text-right tabular-nums">{pct(priced ? p.grossProfitPct : null)}</Table.Td>
            </Table.Tr>
          </Table.Tbody>
        </DataTable>
      </DataTableContainer>
      {(data.totals.optional || data.totals.excluded) && (
        <div className="text-sm text-gray-600" data-testid="pricing-tab-not-included">
          <p>{translate("The total row counts included lines only.", "صف الإجمالي يشمل البنود المشمولة فقط.")}</p>
          {data.totals.optional && (
            <p>
              {translate("Optional lines", "البنود الاختيارية")} ({data.totals.optional.lines}): {translate("cost", "التكلفة")} {money(data.totals.optional.lineCost)}, {translate("selling", "سعر البيع")} {money(data.totals.optional.sellingTotal)}, {translate("gross profit", "إجمالي الربح")} {money(data.totals.optional.grossProfit)}
            </p>
          )}
          {data.totals.excluded && (
            <p>
              {translate("Excluded lines", "البنود المستبعدة")} ({data.totals.excluded.lines}): {translate("cost", "التكلفة")} {money(data.totals.excluded.lineCost)}
            </p>
          )}
        </div>
      )}

      <ScopeSubtotals revision={revision} currency={project.currency} categories={categories} />
      <SectionShares project={project} revision={revision} categories={categories} />

      <div data-testid="pricing-project-stack">
        {priced ? (
          <PricingSummary pricing={p} currency={project.currency} testId="pricing-summary" unitRows={unitPriceRows(project, revision, categories)} />
        ) : (
          <Alert color="gray" variant="light">{translate("Price needed - no line has a cost yet.", "السعر مطلوب - لا توجد تكلفة لأي بند بعد.")}</Alert>
        )}
      </div>
    </div>
  );
}
