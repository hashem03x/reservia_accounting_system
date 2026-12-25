import { Table } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import SectionCard from "@/components/ui/section-card";
import { O_AND_M } from "./lighting-fields";

export type LightingLine = { templateCode: string; component: string; unit: string; qty: number | null; byClient?: boolean; unitPrice?: number | null; zeroCostReason?: string };
export type FoundationOption = { type: "precast" | "cast"; civilPersonDays: number | null; supervisorPersonDays: number | null; labourPersonDays: number | null; crewTrips: number | null; accommodationNights: number | null };
export type LightingResult = Record<string, unknown> & {
  defaults?: Record<string, unknown>;
  quantity?: number | null;
  foundationOptions?: FoundationOption[];
  spareCapacity?: { truckLights: number; craneLights: number } | null;
};
export type LightingOm = { lines: LightingLine[]; visitsPerYear: number | null; repairHours: number | null } | null;

const show = (v: unknown) => (typeof v === "number" ? v.toLocaleString("en-US") : "-");

/** The figures of rules LC-01 to LC-08, the quantities and the BOQ lines the current inputs give. */
export default function LightingResults({ result, lines, om }: { result: LightingResult; lines: LightingLine[]; om: LightingOm }) {
  const { translate } = useLanguage();
  const figures: [string, unknown, string?][] = [
    [translate("Lights", "عدد وحدات الإنارة"), result.quantity],
    [translate("By light output", "حسب شدة الإضاءة"), result.qtyByLight],
    [translate("By spacing", "حسب المسافة"), result.qtyBySpacing],
    [translate("Average lux", "متوسط الإضاءة (لكس)"), result.avgLux],
    [translate("Energy per night (Wh)", "الطاقة لكل ليلة (وات ساعة)"), result.energyWh, result.powerAssumed ? translate("power assumed", "القدرة مفترضة") : undefined],
    [translate("Battery needed (Wh)", "البطارية المطلوبة (وات ساعة)"), result.batteryNeededWh],
    [translate("Nights covered", "عدد الليالي المغطاة"), result.nightsCovered],
    [translate("Panel needed (Wp)", "اللوح المطلوب (وات ذروة)"), result.panelNeededWp],
    [translate("Labour on site (person-days)", "العمالة في الموقع (يوم فرد)"), result.labourPersonDays],
    [translate("Crane days", "أيام الرافعة"), result.craneDays],
    [translate("Truck trips", "رحلات الشاحنة"), result.truckTrips],
    [translate("Crew trips", "رحلات الطاقم"), result.crewTrips],
  ];
  const spare = result.spareCapacity;
  const options = result.foundationOptions || [];
  const compare: [string, keyof FoundationOption][] = [
    [translate("Civil crew (person-days)", "طاقم الأعمال المدنية (يوم فرد)"), "civilPersonDays"],
    [translate("Supervision (person-days)", "الإشراف (يوم فرد)"), "supervisorPersonDays"],
    [translate("Labour on site (person-days)", "العمالة في الموقع (يوم فرد)"), "labourPersonDays"],
    [translate("Crew trips", "رحلات الطاقم"), "crewTrips"],
    [translate("Person-nights", "ليالي المبيت"), "accommodationNights"],
  ];

  return (
    <SectionCard title={translate("Live Results", "النتائج المباشرة")}>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {figures.map(([label, value, note]) => (
          <div key={label} className="min-w-0">
            <div className="text-xs text-gray-500">{label}</div>
            <div className="text-base font-semibold" dir="ltr">{show(value)}</div>
            {note && <div className="text-xs text-orange-600">{note}</div>}
          </div>
        ))}
      </div>

      {spare && spare.craneLights > 0 && (
        <p className="text-sm text-gray-600">{translate(`${spare.craneLights} more light(s) fit the crane days.`, `يمكن إضافة ${spare.craneLights} وحدة ضمن أيام الرافعة.`)}</p>
      )}
      {spare && spare.truckLights > 0 && (
        <p className="text-sm text-gray-600">{translate(`${spare.truckLights} more light(s) fit the truck trips.`, `يمكن إضافة ${spare.truckLights} وحدة ضمن رحلات الشاحنة.`)}</p>
      )}
      <p className="text-xs text-gray-500">{translate(`Work speed: ${show(result.lightsPerDay)} lights a day (to be confirmed).`, `معدل العمل: ${show(result.lightsPerDay)} وحدة يومياً (بانتظار التأكيد).`)}</p>

      {options.length === 2 && (
        <Table.ScrollContainer minWidth={300}>
          <Table data-testid="lighting-foundation-options">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{translate("Foundations", "القواعد")}</Table.Th>
                <Table.Th>{translate("Precast", "سابقة الصب")}</Table.Th>
                <Table.Th>{translate("Cast on site", "صب في الموقع")}</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {compare.map(([label, key]) => (
                <Table.Tr key={key}>
                  <Table.Td>{label}</Table.Td>
                  {options.map((o) => (
                    <Table.Td key={o.type}>{show(o[key])}</Table.Td>
                  ))}
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}

      {om && (
        <div>
          <h4 className="mb-1 text-sm font-semibold">{translate("O&M, per year", "التشغيل والصيانة، سنوياً")}</h4>
          <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
            {om.lines.map((l) => (
              <div key={l.templateCode}>
                <span className="text-gray-500">{translate(...(O_AND_M[l.templateCode] || [l.component, l.component]))}: </span>
                <span dir="ltr">{show(l.qty)}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {lines.length > 0 && (
        <details>
          <summary className="cursor-pointer text-sm font-medium">{translate("BOQ quantities", "كميات جدول البنود")}</summary>
          <Table.ScrollContainer minWidth={300}>
            <Table>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>{translate("Line", "البند")}</Table.Th>
                  <Table.Th>{translate("Quantity", "الكمية")}</Table.Th>
                  <Table.Th>{translate("Unit", "الوحدة")}</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {lines.map((l) => (
                  <Table.Tr key={`${l.templateCode}-${l.component}`}>
                    <Table.Td>
                      <bdi>{l.component}</bdi>
                      {l.byClient && <span className="ms-2 text-xs text-gray-500">{translate("by client", "على العميل")}</span>}
                      {l.zeroCostReason && <span className="ms-2 text-xs text-gray-500">{translate("shared with PV", "مشترك مع النظام الشمسي")}</span>}
                      {!l.byClient && !l.zeroCostReason && l.unitPrice === null && l.qty !== 0 && <span className="ms-2 text-xs text-orange-600">{translate("Price needed", "السعر مطلوب")}</span>}
                    </Table.Td>
                    <Table.Td>{show(l.qty)}</Table.Td>
                    <Table.Td>{l.unit}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        </details>
      )}
    </SectionCard>
  );
}
