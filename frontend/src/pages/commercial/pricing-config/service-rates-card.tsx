import { useEffect, useState } from "react";
import dayjs from "dayjs";
import { Alert, Button, NumberInput, Select, Table, TextInput } from "@mantine/core";
import errorMessage from "@/utils/helpers/error-message";
import { useLanguage } from "@/context/LanguageContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import SectionCard from "@/components/ui/section-card";
import { DataTableContainer, dataTableHeadClassName } from "@/components/ui/data-table";

// DE-CR-CAT-01 6.1: every rate starts blank. A save sends the whole list and makes a new version.

type RateKey = { key: string; group: string; unit: string; en: string; byBand?: boolean };
type RateRow = { key: string; region: string | null; band: string | null; value: number; validUntil: string | null };
export type ServiceRatesView = {
  keys: RateKey[];
  bands: string[];
  regions: string[];
  current: { rates: RateRow[] } | null;
  history: { _id: string; effectiveDate: string; note: string; createdByName: string | null }[];
  jobAverages: unknown;
};
type Draft = Record<string, { value: number | ""; validUntil: string }>;

const GROUPS: Record<string, [string, string]> = {
  people: ["People", "العمالة"],
  lifting: ["Lifting and tools", "الرفع والمعدات"],
  civil: ["Civil works", "الأعمال المدنية"],
  transport: ["Transport and stay", "النقل والإقامة"],
  handover: ["Testing and handover", "الاختبار والتسليم"],
  service: ["Service", "الصيانة"],
};
const NAMES_AR: Record<string, string> = {
  engineer: "مهندس", supervisor: "مشرف موقع", mason: "بنّاء", helper: "عامل مساعد", fitter: "فني تركيب", electrician: "كهربائي", plumber: "سباك",
  commissioning_technician: "فني تشغيل", service_technician: "فني صيانة", crane: "ونش أو سيارة رفع بالسائق", digger: "حفار أو بريمة", rock_breaker: "دقاق صخور",
  generator: "مولد", scaffold: "سقالات ومعدات سلامة السطح", small_tools: "عدد صغيرة", excavation: "حفر", concrete: "خرسانة", reinforcing_steel: "حديد تسليح",
  formwork_backfill: "شدة وردم", surface_asphalt: "إعادة سطح، أسفلت", surface_tiles: "إعادة سطح، بلاط", surface_concrete: "إعادة سطح، خرسانة",
  roof_base: "قاعدة سطح وعزل", truck: "نقلة شاحنة", loading: "تحميل أو تفريغ", vehicle: "سيارة بالموقع", crew_travel: "انتقال الطاقم",
  accommodation: "إقامة ووجبات", guarded_store: "مخزن محروس", survey_visit: "زيارة معاينة", water_test: "اختبار المياه", night_test: "اختبار ليلي",
  pressure_test: "اختبار الضغط والملء", handover: "ملف التسليم والتدريب", cleaning_materials: "مواد تنظيف", scale_removal: "إزالة الترسبات، لكل خزان",
  repair_callout: "زيارة إصلاح",
};
const id = (key: string, region: string | null, band: string | null) => `${key}|${region || ""}|${band || ""}`;
const toDraft = (rows: RateRow[]): Draft =>
  Object.fromEntries(rows.map((r) => [id(r.key, r.region, r.band), { value: r.value, validUntil: r.validUntil ? r.validUntil.slice(0, 10) : "" }]));

export default function ServiceRatesCard({ canManage }: { canManage: boolean }) {
  const { translate, language } = useLanguage();
  const privateRequest = usePrivateRequest();
  const [view, setView] = useState<ServiceRatesView | null>(null);
  const [draft, setDraft] = useState<Draft>({});
  const [region, setRegion] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  function load() {
    privateRequest({ url: "commercial/service-rates", language })
      .then((res) => {
        const v = res.data as ServiceRatesView;
        setView(v);
        setDraft(toDraft(v.current?.rates || []));
      })
      .catch((e) => setError(errorMessage(e)));
  }
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function save() {
    setError(null);
    setMessage(null);
    const rates = Object.entries(draft)
      .filter(([, d]) => d.value !== "")
      .map(([k, d]) => {
        const [key, reg, band] = k.split("|");
        return { key, region: reg || null, band: band || null, value: d.value, validUntil: d.validUntil || null };
      });
    setSaving(true);
    try {
      await privateRequest({ url: "commercial/service-rates", method: "POST", language, data: { rates, note } });
      setNote("");
      setMessage(translate("Saved as a new version. Existing revisions keep their unit prices.", "تم الحفظ كنسخة جديدة. تحتفظ النسخ الحالية بأسعارها."));
      load();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  const set = (cell: string, patch: Partial<Draft[string]>) => setDraft((d) => ({ ...d, [cell]: { ...(d[cell] || { value: "", validUntil: "" }), ...patch } }));
  const cells = (rate: RateKey) =>
    (rate.byBand ? view!.bands : [null]).map((band) => {
      const cell = id(rate.key, region || null, band);
      const value = draft[cell]?.value ?? "";
      const general = region ? draft[id(rate.key, null, band)]?.value : "";
      return (
        <div key={band || "one"} className="flex flex-wrap items-center gap-2">
          {band && <span className="w-14 text-xs text-ink-muted">{band}</span>}
          <NumberInput
            size="xs"
            w={150}
            min={0}
            decimalScale={2}
            hideControls
            disabled={!canManage}
            aria-label={`${rate.en}${band ? ` ${band}` : ""}`}
            placeholder={general ? translate(`All regions: ${general}`, `كل المناطق: ${general}`) : translate("Rate not entered", "السعر غير مدخل")}
            value={value}
            onChange={(v) => set(cell, { value: v === "" ? "" : Number(v) })}
            data-testid={`rate-${rate.key}${band ? `-${band}` : ""}`}
          />
          <TextInput size="xs" w={140} type="date" disabled={!canManage || value === ""} aria-label={translate("Valid until", "صالح حتى")} value={draft[cell]?.validUntil || ""} onChange={(e) => set(cell, { validUntil: e.currentTarget.value })} />
        </div>
      );
    });

  return (
    <SectionCard title={translate("Labour, plant, civil, transport and service rates", "أسعار العمالة والمعدات والأعمال المدنية والنقل والصيانة")}>
      <div className="flex flex-col gap-3" data-testid="service-rates">
        <p className="text-xs text-ink-muted">
          {translate(
            "EGP excluding VAT. A blank rate shows \"Rate not entered\" and the line needs a price. A region's own rate replaces the all-regions rate.",
            "بالجنيه المصري بدون ضريبة. السعر الفارغ يظهر \"السعر غير مدخل\" ويحتاج البند إلى سعر. سعر المنطقة الخاص يحل محل سعر كل المناطق.",
          )}
        </p>
        {message && (
          <Alert color="green" variant="light" p="xs" withCloseButton onClose={() => setMessage(null)}>
            {message}
          </Alert>
        )}
        {error && (
          <Alert color="red" variant="light" p="xs">
            {error}
          </Alert>
        )}
        {view && (
          <>
            <Select size="xs" w={320} label={translate("Region", "المنطقة")} allowDeselect={false} value={region} onChange={(v) => setRegion(v || "")} data={[{ value: "", label: translate("All regions", "كل المناطق") }, ...view.regions.map((r) => ({ value: r, label: r }))]} />
            <DataTableContainer>
              <Table className="min-w-[720px] text-sm" verticalSpacing={4}>
                <Table.Thead className={dataTableHeadClassName}>
                  <Table.Tr>
                    <Table.Th>{translate("Rate", "البند")}</Table.Th>
                    <Table.Th>{translate("Unit", "الوحدة")}</Table.Th>
                    <Table.Th>{translate("EGP, valid until", "السعر بالجنيه، صالح حتى")}</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {Object.entries(GROUPS).flatMap(([group, [en, ar]]) => [
                    <Table.Tr key={group}>
                      <Table.Td colSpan={3} className="font-semibold">
                        {translate(en, ar)}
                      </Table.Td>
                    </Table.Tr>,
                    ...view.keys
                      .filter((k) => k.group === group)
                      .map((k) => (
                        <Table.Tr key={k.key}>
                          <Table.Td>{translate(k.en, NAMES_AR[k.key] || k.en)}</Table.Td>
                          <Table.Td className="whitespace-nowrap text-xs text-ink-muted">{k.unit}</Table.Td>
                          <Table.Td>
                            <div className="flex flex-col gap-1">{cells(k)}</div>
                          </Table.Td>
                        </Table.Tr>
                      )),
                  ])}
                </Table.Tbody>
              </Table>
            </DataTableContainer>
            <div className="flex flex-wrap items-end gap-3">
              <TextInput size="xs" className="min-w-[220px] flex-1" label={translate("Reason for the change", "سبب التغيير")} value={note} onChange={(e) => setNote(e.currentTarget.value)} disabled={!canManage} data-testid="rates-note" />
              <Button size="xs" onClick={save} loading={saving} disabled={!canManage || !note.trim()} data-testid="rates-save">
                {translate("Save as a new version", "حفظ كنسخة جديدة")}
              </Button>
            </div>
            {view.history.length > 0 && (
              <Table striped className="text-xs">
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>{translate("When", "التاريخ")}</Table.Th>
                    <Table.Th>{translate("By", "بواسطة")}</Table.Th>
                    <Table.Th>{translate("Reason", "السبب")}</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {view.history.map((h) => (
                    <Table.Tr key={h._id}>
                      <Table.Td>{dayjs(h.effectiveDate).format("DD MMM YYYY HH:mm")}</Table.Td>
                      <Table.Td>{h.createdByName || "—"}</Table.Td>
                      <Table.Td>{h.note}</Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            )}
          </>
        )}
      </div>
    </SectionCard>
  );
}
