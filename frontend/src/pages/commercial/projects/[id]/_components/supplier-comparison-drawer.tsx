import { useState } from "react";
import dayjs from "dayjs";
import { Alert, Badge, Button, Drawer, Table, Tooltip } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import { formatAmount } from "@/utils/helpers/format-amount";
import { notifyError } from "@/utils/helpers/notifiers";
import errorMessage from "@/utils/helpers/error-message";
import { BoqLine, SupplierOffer } from "@/types/commercial";
import { notifyRecalculated } from "../../../_shared/recalcNotice";
import { canChooseSupplier, differenceFromBest, lineSupplierState, offerRowState, stateLabel, STATE_COLOR } from "../../../_shared/boqSupplier";

const money = (v: number | null | undefined, currency: string) => formatAmount(typeof v === "number" ? Math.round(v * 100) / 100 : v, currency);

/**
 * Supplier comparison for one BOQ line: every offer for the line's Price Book item (from the backend -
 * never computed here), the Best Price, the selected supplier, and Select / Reset to Best Price.
 * Selecting re-prices the line on the server (the revision is recalculated and saved), then reloads.
 */
export default function SupplierComparisonDrawer({
  line,
  revisionId,
  currency,
  canSelect,
  locked,
  onClose,
  onChanged,
}: {
  line: BoqLine | null;
  revisionId: string;
  currency: string;
  canSelect: boolean;
  locked: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { translate, language } = useLanguage();
  const privateRequest = usePrivateRequest();
  const [busy, setBusy] = useState<string | null>(null);
  const cmp = line?.supplierComparison || null;

  async function choose(offer: SupplierOffer | null) {
    if (!line) return;
    const key = offer ? offer.supplier : "reset";
    setBusy(key);
    try {
      const res = await privateRequest({
        url: `commercial/revisions/${revisionId}/boq-lines/${encodeURIComponent(line.component)}/supplier`,
        method: "PATCH",
        // The price this screen shows: the server refuses (409) if the offer moved since it loaded.
        data: offer ? { supplierId: offer.supplier, expectedUnitPrice: offer.unitPrice } : { supplierId: null },
        language,
      });
      notifyRecalculated({ language, translate, response: res, currency });
      onChanged();
      onClose();
    } catch (e) {
      notifyError({ language, message: errorMessage(e) });
      // A 409 means the offer changed - reload so the table shows the current prices.
      onChanged();
    } finally {
      setBusy(null);
    }
  }

  const state = line ? lineSupplierState(line) : "rate";
  const choosable = !!line && canChooseSupplier(line, { canSelect, locked });

  return (
    <Drawer
      opened={!!line}
      onClose={onClose}
      position={translate("right", "left") as "right" | "left"}
      size="xl"
      title={line ? `${line.component} - ${translate("supplier comparison", "مقارنة الموردين")}` : ""}
      data-testid="supplier-comparison"
    >
      {line && cmp && (
        <div className="flex flex-col gap-4 text-sm">
          <div className="flex flex-col gap-1">
            <div className="text-gray-700">{line.description}</div>
            <div className="text-xs text-gray-500">
              {translate("Price Book item", "صنف دليل الأسعار")}: <span className="font-mono">{cmp.materialItemKey || line.materialItemKey}</span>
            </div>
            <div className="text-xs text-gray-500">
              {translate("Quantity", "الكمية")}: {line.qty ?? "-"} {line.unit}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3" data-testid="supplier-comparison-summary">
            <div className="rounded border border-gray-200 p-2">
              <div className="text-xs text-gray-500">{translate("Best price", "أفضل سعر")}</div>
              <div className="font-semibold" data-testid="comparison-best">
                {cmp.best ? money(cmp.best.unitPrice, currency) : "-"}
              </div>
              <div className="text-xs text-gray-600">{cmp.best ? `${cmp.best.supplierName || ""} (${cmp.best.supplierCode})` : translate("No eligible offer", "لا يوجد عرض مؤهل")}</div>
            </div>
            <div className="rounded border border-gray-200 p-2">
              <div className="text-xs text-gray-500">{translate("Selected supplier", "المورد المختار")}</div>
              <div className="font-semibold" data-testid="comparison-selected">
                {money(line.unitPrice, currency)}
              </div>
              <div className="text-xs text-gray-600">{line.priceSource === "supplier" ? `${line.supplierName || ""} (${line.supplierCode})` : translate("Price Book reference price", "سعر مرجعي من دليل الأسعار")}</div>
            </div>
            <div className="rounded border border-gray-200 p-2">
              <div className="text-xs text-gray-500">{translate("Line total", "إجمالي البند")}</div>
              <div className="font-semibold">{money(line.total, currency)}</div>
              <Badge size="xs" variant="light" color={STATE_COLOR[state]}>
                {stateLabel(state, translate)}
              </Badge>
              {state === "manual" && cmp.priceDifference !== 0 && (
                <span className={`ms-1 text-xs ${cmp.priceDifference > 0 ? "text-red-600" : "text-teal-700"}`} data-testid="comparison-difference">
                  {cmp.priceDifference > 0 ? "+" : ""}
                  {money(cmp.priceDifference, currency)} / {line.unit}
                </span>
              )}
            </div>
          </div>

          {state === "selection-invalid" && (
            <Alert color="red" variant="light" title={translate("The manually selected supplier is no longer valid", "المورد المختار يدوياً لم يعد صالحاً")}>
              {cmp.selection?.invalidReason} {translate("The line is priced at the Best Price until you choose a valid supplier or reset - Stage 2 approval and proposal release are blocked meanwhile.", "البند مسعّر بأفضل سعر حتى تختار مورداً صالحاً أو تعيد الضبط - الموافقة الثانية وإصدار العرض موقوفان حتى ذلك.")}
            </Alert>
          )}
          {cmp.notice && <Alert color="yellow" variant="light">{cmp.notice}</Alert>}
          {cmp.tie.length > 0 && (
            <Alert color="blue" variant="light" data-testid="comparison-tie">
              {translate(
                `Tie at the best price with ${cmp.tie.join(", ")} - the lower supplier code is selected.`,
                `تعادل في أفضل سعر مع ${cmp.tie.join("، ")} - يُختار المورد ذو الرمز الأصغر.`
              )}
            </Alert>
          )}
          {!cmp.selectable && cmp.notSelectableReason && <Alert color="gray" variant="light">{cmp.notSelectableReason}</Alert>}
          {line.source === "override" && line.autoUnitPrice !== line.unitPrice && (
            <Alert color="orange" variant="light">
              {translate("A typed unit-price override applies to this line - the supplier choice is recorded, but the override price is used until it is reset.", "يوجد سعر وحدة معدّل يدوياً لهذا البند - يُسجّل اختيار المورد لكن يُستخدم السعر المعدّل حتى إعادة ضبطه.")}
            </Alert>
          )}

          <div className="overflow-x-auto">
            <Table striped highlightOnHover className="min-w-[640px] text-xs" data-testid="comparison-table">
              <Table.Thead className="bg-gray-50">
                <Table.Tr>
                  <Table.Th>{translate("Supplier", "المورد")}</Table.Th>
                  <Table.Th className="text-right">{translate("Unit price (EGP)", "سعر الوحدة (جنيه)")}</Table.Th>
                  <Table.Th>{translate("Quote", "العرض")}</Table.Th>
                  <Table.Th>{translate("Availability", "التوفر")}</Table.Th>
                  <Table.Th>{translate("Validity", "الصلاحية")}</Table.Th>
                  <Table.Th>{translate("Status", "الحالة")}</Table.Th>
                  <Table.Th />
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {cmp.offers.map((o) => {
                  const rs = offerRowState(o, cmp);
                  const diff = differenceFromBest(o, cmp);
                  const isSelected = line.priceSource === "supplier" && cmp.selected?.supplier === o.supplier;
                  return (
                    <Table.Tr key={o.supplier} data-testid={`offer-${o.supplierCode}`} className={isSelected ? "bg-violet-50" : undefined}>
                      <Table.Td>
                        <div className="font-medium">{o.supplierName || o.supplierCode}</div>
                        <div className="text-[10px] text-gray-500">
                          {o.supplierCode} - {o.supplierStatus || translate("not on the list", "غير مدرج")}
                        </div>
                      </Table.Td>
                      <Table.Td className="text-right font-medium">
                        {money(o.unitPrice, currency)}
                        {diff != null && diff !== 0 && o.valid && <div className={`text-[10px] ${diff > 0 ? "text-red-600" : "text-teal-700"}`}>{`${diff > 0 ? "+" : ""}${diff.toLocaleString("en-US")}`}</div>}
                      </Table.Td>
                      <Table.Td>
                        {o.foreignPrice != null ? `${o.foreignPrice.toLocaleString("en-US")} ${o.currency}${o.fxRate ? ` x ${o.fxRate}` : ""}` : o.currency}
                        {o.unit && <div className="text-[10px] text-gray-500">{translate("per", "لكل")} {o.unit}</div>}
                      </Table.Td>
                      <Table.Td>
                        {o.availability || "-"}
                        {o.leadTimeDays != null && <div className="text-[10px] text-gray-500">{translate(`${o.leadTimeDays} days`, `${o.leadTimeDays} يوم`)}</div>}
                        {o.minQuantity != null && <div className="text-[10px] text-gray-500">{translate(`min ${o.minQuantity}`, `حد أدنى ${o.minQuantity}`)}</div>}
                      </Table.Td>
                      <Table.Td>
                        {o.validUntil ? dayjs(o.validUntil).format("DD MMM YYYY") : translate("no date", "بدون تاريخ")}
                        {o.checkedAt && <div className="text-[10px] text-gray-500">{translate("checked", "تم التحقق")} {dayjs(o.checkedAt).format("DD MMM YYYY")}</div>}
                        {o.stale && o.valid && (
                          <Tooltip label={o.staleReason || ""}>
                            <Badge size="xs" color="red" variant="light">
                              RECHECK PRICE
                            </Badge>
                          </Tooltip>
                        )}
                      </Table.Td>
                      <Table.Td>
                        <OfferStateBadge state={rs} isSelected={isSelected} translate={translate} />
                        {!o.valid && o.issues.length > 0 && <div className="mt-0.5 max-w-[220px] whitespace-normal text-[10px] text-amber-700">{o.issues.join("; ")}</div>}
                      </Table.Td>
                      <Table.Td className="text-right">
                        {isSelected && state === "manual" ? (
                          <span className="text-[11px] text-violet-700">{translate("Selected", "مختار")}</span>
                        ) : (
                          choosable &&
                          o.valid &&
                          !(isSelected && state !== "selection-invalid") && (
                            <Button size="compact-xs" variant="light" loading={busy === o.supplier} disabled={!!busy} onClick={() => choose(o)} data-testid={`select-offer-${o.supplierCode}`}>
                              {translate("Select", "اختيار")}
                            </Button>
                          )
                        )}
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
                {!cmp.offers.length && (
                  <Table.Tr>
                    <Table.Td colSpan={7} className="text-center text-gray-500">
                      {translate("No supplier price available for this item - it is priced at its Price Book reference price. Add a supplier price list for it (Suppliers -> upload) to compare offers.", "لا يوجد سعر مورد لهذا الصنف - مسعّر بالسعر المرجعي. ارفع قائمة أسعار مورد له للمقارنة.")}
                    </Table.Td>
                  </Table.Tr>
                )}
              </Table.Tbody>
            </Table>
          </div>

          {cmp.selection && canSelect && !locked && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-3">
              <span className="text-xs text-gray-500">
                {translate("Manual selection", "اختيار يدوي")}: {cmp.selection.supplierCode}
                {cmp.selection.selectedByName ? ` - ${cmp.selection.selectedByName}` : ""}
                {cmp.selection.selectedAt ? `, ${dayjs(cmp.selection.selectedAt).format("DD MMM YYYY HH:mm")}` : ""}
              </span>
              <Button size="xs" variant="default" loading={busy === "reset"} disabled={!!busy} onClick={() => choose(null)} data-testid="reset-best-price">
                {translate("Reset to Best Price", "إعادة إلى أفضل سعر")}
              </Button>
            </div>
          )}
          {!canSelect && <p className="text-xs text-gray-500">{translate("Only the Technical Engineer or the MD can change the supplier (it sets the unit cost).", "تغيير المورد للمهندس الفني أو المدير العام فقط (يحدد تكلفة الوحدة).")}</p>}
        </div>
      )}
    </Drawer>
  );
}

function OfferStateBadge({ state, isSelected, translate }: { state: ReturnType<typeof offerRowState>; isSelected: boolean; translate: (en: string, ar: string) => string }) {
  const map: Record<string, [string, string]> = {
    best: ["teal", translate("Best price", "أفضل سعر")],
    selected: ["violet", translate("Selected", "مختار")],
    higher: ["gray", translate("Higher price", "سعر أعلى")],
    lower: ["teal", translate("Lower price", "سعر أقل")],
    tie: ["blue", translate("Tie", "تعادل")],
    "not-valid": ["orange", translate("Not valid", "غير صالح")],
    "not-eligible": ["red", translate("Supplier not eligible", "مورد غير مؤهل")],
  };
  const [color, label] = map[state];
  return (
    <div className="flex flex-wrap gap-1">
      <Badge size="xs" variant="light" color={color}>
        {label}
      </Badge>
      {isSelected && state === "best" && (
        <Badge size="xs" variant="light" color="violet">
          {translate("Selected", "مختار")}
        </Badge>
      )}
    </div>
  );
}
