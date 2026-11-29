import { Badge } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";

// AC parallel-run sizing result (backend services/commercial/onGridEngine.js#sizeAcCable), as stored on
// the revision's engineeringResult.acCable - always the latest SUCCESSFUL calculation (a failed one is
// never saved). Revisions calculated before parallel-run sizing have no `sizingVersion`.
export type AcCableSizing = {
  sizingVersion?: string;
  sizingMode?: "auto" | "manual";
  parallelRuns?: number | null;
  cableSize?: string | null;
  sizeMm2?: number | null;
  cableSource?: "priceBook" | "reference" | null;
  ampacityA?: number | null;
  deratingFactor?: number;
  groupingFactor?: number | null;
  effectiveCapacityA?: number | null;
  breakerRatingA?: number | null;
  protectionOk?: boolean | null;
  routeLengthM?: number | null;
  lengthM?: number | null;
  circuits?: number;
  explanation?: string;
  flag?: string | null;
};

type TrayCheck = { acCables: number; sideBySideWidthMm: number | null; flag: string } | null | undefined;
type Lugs = { qty: number; sizeMm2: number; unitPrice: number | null; flag: string | null } | null | undefined;

function Row({ label, value, testId }: { label: string; value: React.ReactNode; testId?: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-gray-500">{label}</span>
      <span className="font-medium" data-testid={testId}>
        {value}
      </span>
    </div>
  );
}

export default function AcCableSizingRows({ ac, lugs, tray }: { ac?: AcCableSizing | null; lugs?: Lugs; tray?: TrayCheck }) {
  const { translate } = useLanguage();
  if (!ac || !ac.cableSize) return null;
  if (!ac.sizingVersion) {
    return (
      <Row
        label={translate("AC cable", "كابل التيار المتردد")}
        value={`${ac.cableSize} - ${translate("calculated before parallel-run sizing; recalculate", "حُسب قبل تحديد المسارات المتوازية؛ أعد الحساب")}`}
      />
    );
  }
  const runs = ac.parallelRuns ?? 1;
  const manual = ac.sizingMode === "manual";
  return (
    <div className="flex flex-col gap-2 border-t border-gray-100 pt-2" data-testid="ac-cable-sizing">
      <Row
        label={translate("AC cable sizing mode", "وضع تحديد كابل التيار المتردد")}
        value={
          <Badge color={manual ? "grape" : "blue"} variant="light" data-testid="ac-sizing-mode">
            {manual ? translate("Manual (engineer)", "يدوي (المهندس)") : translate("Automatic", "تلقائي")}
          </Badge>
        }
      />
      <Row label={translate("AC parallel runs", "عدد المسارات المتوازية")} value={runs} testId="ac-parallel-runs-result" />
      <Row label={translate("Cable cross-section", "مقطع الكابل")} value={`${ac.cableSize} mm²${ac.cableSource === "reference" ? ` (${translate("reference table - verify", "جدول مرجعي - يلزم التحقق")})` : ""}`} />
      <Row label={translate("Cable rated current", "التيار المقنن للكابل")} value={ac.ampacityA != null ? `${ac.ampacityA} A` : "-"} />
      <Row label={translate("Breaker rating", "تيار القاطع")} value={ac.breakerRatingA != null ? `${ac.breakerRatingA} A` : "-"} />
      <Row label={translate("Derating applied", "معامل التخفيض")} value={ac.deratingFactor != null ? `${Math.round(ac.deratingFactor * 100)}%` : "-"} />
      <Row label={translate("Grouping factor applied", "معامل التجميع")} value={ac.groupingFactor ?? "-"} />
      <Row
        label={translate("Effective current capacity", "السعة الفعلية للتيار")}
        value={
          <span className="flex items-center gap-2">
            {ac.effectiveCapacityA != null ? `${ac.effectiveCapacityA} A` : "-"}
            {ac.protectionOk != null && (
              <Badge color={ac.protectionOk ? "teal" : "red"} variant="light">
                {ac.protectionOk ? translate("≥ breaker", "≥ القاطع") : translate("BELOW breaker", "أقل من القاطع")}
              </Badge>
            )}
          </span>
        }
        testId="ac-effective-capacity"
      />
      <Row
        label={translate("Cable quantity", "كمية الكابل")}
        value={`${ac.routeLengthM ?? "-"} m ${translate("route", "مسار")} x ${runs}${(ac.circuits ?? 1) > 1 ? ` x ${ac.circuits}` : ""} = ${ac.lengthM ?? "-"} m`}
      />
      {lugs && (
        <Row
          label={translate("Cable lug sets", "أطقم نهايات الكابل")}
          value={`${lugs.qty}${lugs.flag ? ` - ${translate("no Price Book lug for this size", "لا توجد نهاية كابل بهذا المقاس في قائمة الأسعار")}` : ""}`}
        />
      )}
      {tray && (
        <div className="rounded bg-yellow-50 p-2 text-xs text-yellow-800" data-testid="tray-width-check">
          {tray.flag}
        </div>
      )}
      {ac.explanation && (
        <p className="rounded bg-gray-50 p-2 text-xs text-gray-700" data-testid="ac-sizing-explanation">
          {ac.explanation}
        </p>
      )}
    </div>
  );
}
