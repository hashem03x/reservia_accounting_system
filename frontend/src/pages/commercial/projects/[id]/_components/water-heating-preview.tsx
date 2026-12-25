import { Alert, Table, Textarea } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import SectionCard from "@/components/ui/section-card";
import { formatAmount } from "@/utils/helpers/format-amount";
import { Preview, PreviewLine, PreviewWarning, WARNING_TITLES } from "./water-heating-model";
import { warningText } from "./water-heating-messages";

type Translate = (en: string, ar: string) => string;

const show = (v: unknown, digits = 1) => (typeof v === "number" ? v.toLocaleString("en-US", { maximumFractionDigits: digits }) : "-");

export function ResultSummary({ result }: { result: Preview["result"] }) {
  const { translate } = useLanguage();
  const central = result.systemType === "central";
  const savings = result.savings as { yearlyEgp: number; date: string; source: string } | null | undefined;
  const rows: [string, string][] = [
    [translate("Daily hot water (L)", "الماء الساخن يومياً (لتر)"), show(result.dailyLitres, 0)],
    [translate("Daily heat (kWh)", "الحرارة اليومية (ك.و.س)"), show(result.dailyHeatKwh, 2)],
    central
      ? [translate("Collectors", "عدد المجمعات"), show(result.collectors, 0)]
      : [translate("Packaged units", "عدد الوحدات المتكاملة"), show(result.units, 0)],
    [translate("Collector area needed (m²)", "مساحة المجمعات المطلوبة (م²)"), show(result.collectorAreaNeededM2, 2)],
    [translate("Collector area fitted (m²)", "مساحة المجمعات المركبة (م²)"), show(result.collectorAreaM2, 2)],
    [translate("Solar fraction reached (%)", "نسبة الطاقة الشمسية المحققة (%)"), show(result.solarFractionPct, 1)],
    [translate("Tank storage (L)", "سعة التخزين (لتر)"), show(result.tankLitres, 0)],
    [translate("Roof area needed (m²)", "مساحة السطح المطلوبة (م²)"), show(result.roofAreaM2, 1)],
    central
      ? [translate("Water weight on the roof check (kg)", "وزن المياه لفحص السطح (كجم)"), show(result.waterKg, 0)]
      : [translate("Filled weight (kg)", "الوزن وهو ممتلئ (كجم)"), show(result.filledWeightKg, 0)],
    [translate("Backup power (kW)", "قدرة السخان الاحتياطي (ك.و)"), show(result.backupKw, 1)],
    [translate("Heat saved per year (kWh)", "الحرارة الموفرة سنوياً (ك.و.س)"), show(result.heatSavedKwhPerYear, 0)],
    ...(central ? ([[translate("Solar pump flow (L/min)", "تصرف المضخة الشمسية (لتر/دقيقة)"), show(result.pumpFlowLPerMin, 1)]] as [string, string][]) : []),
    [translate("Labour on site (person-days)", "العمالة بالموقع (يوم-فرد)"), show(result.personDays, 2)],
    ...(savings ? ([[translate("Yearly savings", "الوفر السنوي"), `${formatAmount(savings.yearlyEgp, "EGP")} (${savings.source}, ${savings.date})`]] as [string, string][]) : []),
  ];
  return (
    <SectionCard title={translate("Results", "النتائج")}>
      <dl className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
        {rows.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-3 border-b border-gray-100 pb-1 text-sm dark:border-line">
            <dt className="text-gray-500">{label}</dt>
            <dd className="font-medium">{value}</dd>
          </div>
        ))}
      </dl>
    </SectionCard>
  );
}

export function Warnings({ warnings, reasons, onReason, readOnly }: { warnings: PreviewWarning[]; reasons: Record<string, string>; onReason: (code: string, reason: string) => void; readOnly: boolean }) {
  const { translate, language } = useLanguage();
  if (!warnings.length) return null;
  const titleOf = (code: string) => (WARNING_TITLES[code] ? translate(...WARNING_TITLES[code]) : translate("Warning", "تنبيه"));
  return (
    <SectionCard title={translate("Warnings", "تنبيهات")}>
      {warnings.map((w) => (
        <Alert key={w.code} color="yellow" title={titleOf(w.code)}>
          <p>{warningText(w, language)}</p>
          {w.needsReason && (
            <Textarea
              mt="xs"
              autosize
              maxLength={500}
              label={`${translate("Reason for proceeding", "سبب المتابعة")}: ${titleOf(w.code)}`}
              value={reasons[w.code] ?? ""}
              onChange={(e) => onReason(w.code, e.target.value)}
              readOnly={readOnly}
            />
          )}
        </Alert>
      ))}
    </SectionCard>
  );
}

function priceText(line: PreviewLine, translate: Translate, currency: string) {
  if (line.byClient) return translate("By client", "على العميل");
  if (line.zeroCostReason) return line.zeroCostReason;
  if (typeof line.unitPrice !== "number") return translate("Price needed", "السعر مطلوب");
  return formatAmount(line.unitPrice, currency);
}

export function Lines({ title, lines, showPrices, currency }: { title: string; lines: PreviewLine[]; showPrices: boolean; currency: string }) {
  const { translate } = useLanguage();
  // A blank quantity is still to be worked out and stays listed; a 0 is not supplied.
  const supplied = lines.filter((l) => l.byClient || l.qty === null || l.qty > 0);
  if (!supplied.length) return null;
  return (
    <SectionCard title={title}>
      <Table.ScrollContainer minWidth={320}>
        <Table verticalSpacing="xs">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>{translate("Line", "البند")}</Table.Th>
              <Table.Th>{translate("Quantity", "الكمية")}</Table.Th>
              {showPrices && <Table.Th>{translate("Unit price", "سعر الوحدة")}</Table.Th>}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {supplied.map((l) => (
              <Table.Tr key={l.component}>
                <Table.Td>
                  {l.component}
                  {l.internalNote && <div className="text-xs text-gray-500">{l.internalNote}</div>}
                </Table.Td>
                <Table.Td className="whitespace-nowrap">
                  {show(l.qty, 2)} <span dir="ltr">{l.unit}</span>
                </Table.Td>
                {showPrices && <Table.Td>{priceText(l, translate, currency)}</Table.Td>}
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
    </SectionCard>
  );
}
