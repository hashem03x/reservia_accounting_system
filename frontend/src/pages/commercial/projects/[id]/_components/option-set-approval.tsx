import { Alert, Badge, Table, Text } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { formatAmount } from "@/utils/helpers/format-amount";
import SectionCard from "@/components/ui/section-card";
import type { ReactNode } from "react";
import { ExecutiveReview, ExecutiveReviewRow, OptionTierSummary } from "@/types/commercial";

// Developer Note Rev 01 (17 Dec 2026). P6: an option set is approved ONCE; its tier comes from the
// option with the lowest gross profit ("Tier set by option C, GP 36.0%"), and any edit to any option
// resets the whole set. P1: the Opportunity Executive Review - the options side by side - for deals
// above the MD threshold (EGP 1.5M). Both come from the server (approvalService.optionTierSummary /
// executiveReview), already reduced to what the role may see: GP figures and the review are for the
// selling roles only, so nothing is computed or hidden here.

const pct = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? `${(Math.round(v * 1000) / 10).toFixed(1)}%` : "-");
const qty = (v: number | null | undefined, unit: string) => (typeof v === "number" && v > 0 ? `${(Math.round(v * 100) / 100).toLocaleString("en-US")} ${unit}` : "-");

export function OptionTierPanel({ tier }: { tier: OptionTierSummary | null | undefined }) {
  const { translate } = useLanguage();
  if (!tier || tier.optionCount <= 1) return null;
  return (
    <Alert color="blue" variant="light" title={translate("One approval for the whole option set", "موافقة واحدة لمجموعة الخيارات كاملة")} data-testid="option-tier">
      <div className="flex flex-col gap-1 text-sm">
        <span>
          <strong data-testid="option-tier-text">{tier.text}</strong>
          {tier.tier ? <> - <Badge variant="light" size="sm">{tier.tier}</Badge></> : null}
        </span>
        {tier.note && <span className="text-xs text-gray-600">{tier.note}</span>}
        <span className="text-xs text-gray-600">
          {translate(
            "Any change to any option (engineering input, BOQ, pricing, adding or removing an option) resets the approval of the whole set.",
            "أي تعديل على أي خيار (المدخلات الفنية، جدول الكميات، التسعير، إضافة أو إزالة خيار) يعيد موافقة المجموعة كاملة."
          )}
        </span>
      </div>
    </Alert>
  );
}

export function ExecutiveReviewPanel({ review, currency = "EGP" }: { review: ExecutiveReview | undefined; currency?: string }) {
  const { translate } = useLanguage();
  if (!review || !review.options?.length) return null;
  const money = (v: number | null | undefined) => formatAmount(typeof v === "number" ? v : null, currency);
  const rows: { label: string; cell: (o: ExecutiveReviewRow) => ReactNode }[] = [
    { label: translate("System size", "حجم النظام"), cell: (o) => qty(o.designKwp, "kWp") },
    { label: translate("Battery", "البطاريات"), cell: (o) => qty(o.batteryKwh, "kWh") },
    { label: translate("Yearly generation", "الإنتاج السنوي"), cell: (o) => qty(o.yearlyGenerationKwh, "kWh") },
    { label: translate("Price excl. VAT", "السعر بدون ضريبة"), cell: (o) => money(o.netExclVat) },
    { label: translate("Price incl. VAT", "السعر شامل الضريبة"), cell: (o) => money(o.grossInclVat) },
    { label: translate("Price per kWp", "السعر لكل كيلوواط"), cell: (o) => money(o.perKwpExclVat) },
    { label: translate("Payback", "فترة الاسترداد"), cell: (o) => o.paybackLabel || "-" },
    { label: translate("COGS", "تكلفة البضاعة"), cell: (o) => money(o.cogs) },
    { label: translate("GP %", "نسبة إجمالي الربح"), cell: (o) => pct(o.grossProfitPct) },
    { label: translate("EBITDA %", "نسبة EBITDA"), cell: (o) => pct(o.ebitdaPctOfNet) },
    { label: translate("Approval tier", "مستوى الموافقة"), cell: (o) => o.tier || "-" },
    // Client retest 18 Dec 2026: O&M per option - a separate annual fee, not in the EPC price, COGS or GP.
    { label: translate("O&M included", "التشغيل والصيانة مشمولة"), cell: (o) => (o.omIncluded ? translate("Yes", "نعم") : translate("No", "لا")) },
    { label: translate("O&M tier", "باقة التشغيل والصيانة"), cell: (o) => (o.omIncluded && o.omTier) || "-" },
    { label: translate("O&M duration", "مدة التشغيل والصيانة"), cell: (o) => (o.omIncluded && o.omTermYears ? `${o.omTermYears} ${translate(o.omTermYears > 1 ? "years" : "year", "سنة")}` : "-") },
    { label: translate("O&M yearly fee", "رسوم التشغيل والصيانة السنوية"), cell: (o) => (o.omIncluded ? money(o.omYearlyFee) : "-") },
    { label: translate("O&M contract value", "قيمة عقد التشغيل والصيانة"), cell: (o) => (o.omIncluded ? money(o.omContractValue) : "-") },
  ];
  return (
    <SectionCard title={translate("Opportunity Executive Review - options side by side", "المراجعة التنفيذية للفرصة - الخيارات جنباً إلى جنب")}>
      <Text size="xs" c="dimmed" mb="xs">
        {translate(
          `Shown for deals above ${formatAmount(review.thresholdEgp, "EGP")} with more than one option.`,
          `تظهر للصفقات التي تتجاوز ${formatAmount(review.thresholdEgp, "EGP")} وبها أكثر من خيار.`
        )}
        {review.tierText ? ` ${review.tierText}.` : ""}
      </Text>
      <Table.ScrollContainer minWidth={560}>
        <Table fz="sm" verticalSpacing={4} data-testid="executive-review">
          <Table.Thead>
            <Table.Tr>
              <Table.Th />
              {review.options.map((o) => (
                <Table.Th key={o.key} className="text-right" data-testid={`executive-review-head-${o.key}`}>
                  {o.key}: {o.name}
                  {o.isRecommended && <Badge ml={4} size="xs" color="teal" variant="light">{translate("Recommended", "موصى به")}</Badge>}
                  {o.includeInProposal === false && <Badge ml={4} size="xs" color="gray" variant="light">{translate("Not in proposal", "غير مضمّن")}</Badge>}
                </Table.Th>
              ))}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.map((r) => (
              <Table.Tr key={r.label}>
                <Table.Td fw={500}>{r.label}</Table.Td>
                {review.options.map((o) => (
                  <Table.Td key={o.key} className="text-right">{r.cell(o)}</Table.Td>
                ))}
              </Table.Tr>
            ))}
            <Table.Tr>
              <Table.Td fw={500}>{translate("Why the MD signs", "سبب توقيع المدير العام")}</Table.Td>
              {review.options.map((o) => (
                <Table.Td key={o.key} className="text-right text-xs">{(o.mdReasons || []).join("; ") || "-"}</Table.Td>
              ))}
            </Table.Tr>
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
    </SectionCard>
  );
}
