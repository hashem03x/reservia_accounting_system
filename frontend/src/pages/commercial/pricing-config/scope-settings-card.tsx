import { useState } from "react";
import { Accordion, Alert, Button, NumberInput, Select, Switch, Table, TextInput } from "@mantine/core";
import errorMessage from "@/utils/helpers/error-message";
import { useLanguage } from "@/context/LanguageContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import SectionCard from "@/components/ui/section-card";
import { ServiceRatesView } from "./service-rates-card";

// DE-CR-CAT-01: the `scopes` defaults, saved through the Pricing Config PUT (reason + audit). Only the
// changed settings are sent. The region sun tables are edited on the Regions table.

export type ScopeSettings = {
  shared: { sun: { worstMonthByRegion: Record<string, number>; yearlyByRegion: Record<string, number> } } & Record<string, unknown>;
  lighting: Record<string, unknown>;
  waterHeating: Record<string, unknown>;
};

// Section 10: who still confirms a value.
const WHO = {
  md: ["to be confirmed by the Managing Director", "يؤكدها العضو المنتدب"],
  eng: ["to be confirmed by Engineering", "تؤكدها الإدارة الهندسية"],
  engs: ["to be confirmed by Engineering, with the supplier", "تؤكدها الهندسة مع المورد"],
  ops: ["to be confirmed by Operations", "تؤكدها إدارة التشغيل"],
  job: ["to be confirmed by Operations, after the first job", "يؤكدها التشغيل بعد أول مشروع"],
  str: ["to be confirmed by the structural engineer, to Egyptian code", "يؤكدها المهندس الإنشائي وفق الكود المصري"],
  mdops: ["to be confirmed by the Managing Director and Operations", "يؤكدها العضو المنتدب والتشغيل"],
} as const;

/** [path, English, Arabic, who?, "fraction" = stored 0-1 and shown as %] */
type Field = [string, string, string, (keyof typeof WHO)?, "fraction"?];
type Group = { id: string; en: string; ar: string; fields: Field[] };

const L = "lighting.";
const W = "waterHeating.";
const GROUPS: Group[] = [
  {
    id: "shared", en: "Shared", ar: "إعدادات مشتركة", fields: [
      ["shared.quoteFileAboveEgp", "Quote file needed above, EGP per line", "يلزم ملف العرض فوق (جنيه للبند)", "md"],
      ["shared.accommodationAboveKm", "Accommodation starts above, km", "تبدأ الإقامة فوق (كم)", "ops"],
      ["shared.contingencyPct", "Contingency, %", "الاحتياطي، %", "md", "fraction"],
      ["shared.coastalKm", "Coastal distance, km", "مسافة الساحل، كم"],
      ["shared.sun.worstMonthDefault", "Worst-month sun when the region has none, kWh/m²/day", "إشعاع أسوأ شهر عند غياب قيمة المنطقة"],
      ["shared.sun.yearlyDefault", "Yearly sun when the region has none, kWh/m²/day", "المتوسط السنوي عند غياب قيمة المنطقة"],
    ],
  },
  {
    id: "speeds", en: "Work speeds", ar: "معدلات العمل", fields: [
      [L + "foundationsPerDayCast", "Foundations a day, cast on site", "قواعد في اليوم، صب بالموقع", "job"],
      [L + "foundationsPerDayPrecast", "Foundations a day, precast", "قواعد في اليوم، سابقة الصب", "job"],
      [L + "lightsPerDay", "Lights installed a day", "وحدات إنارة تركب في اليوم", "job"],
      [L + "civilCrew", "Civil crew, people", "طاقم الأعمال المدنية", "job"],
      [L + "erectionCrew", "Erection crew, people", "طاقم التركيب", "job"],
      [L + "om.lightsServicedPerDay", "Lights serviced a day", "وحدات تُصان في اليوم"],
      [W + "centralPersonDaysPerM2", "Central heating, person-days per m²", "أيام عمل لكل م² (مركزي)", "ops"],
      [W + "om.m2WashedPerDay", "Collectors washed a day, m²", "م² مجمعات تغسل في اليوم"],
      ["shared.siteDaysPerWeek", "Site working days a week (guarded-store weeks)", "أيام العمل بالموقع في الأسبوع (أسابيع المخزن المحروس)"],
      ["shared.slowerWorkFactor", "Slower-work factor (night, permit, occupied site)", "معامل العمل الأبطأ (ليلي، تصريح، موقع مشغول)"],
    ],
  },
  {
    id: "lighting", en: "Solar lighting", ar: "الإنارة الشمسية", fields: [
      [L + "utilisationFactor", "Utilisation factor", "معامل الاستفادة", "eng"],
      [L + "maintenanceFactor", "Maintenance factor", "معامل الصيانة", "eng"],
      [L + "lumensPerWatt", "Lumens per watt when power is unknown", "لومن لكل وات عند غياب القدرة", "eng"],
      [L + "hoursFull", "Hours at full power", "ساعات بكامل القدرة", "engs"],
      [L + "hoursDimmed", "Hours dimmed", "ساعات مخفضة", "engs"],
      [L + "dimmedPct", "Dimmed level, %", "مستوى التخفيض، %", "engs"],
      [L + "autonomyNights", "Autonomy, nights", "ليالٍ دون شمس"],
      [L + "dodLithium", "Depth of discharge, lithium", "عمق التفريغ، ليثيوم"],
      [L + "dodLeadAcid", "Depth of discharge, lead-acid", "عمق التفريغ، رصاص"],
      [L + "panelMargin", "Panel margin", "هامش اللوح"],
      [L + "systemEfficiency", "System efficiency", "كفاءة النظام"],
      [L + "designWindKmh", "Design wind speed, km/h", "سرعة الرياح التصميمية", "str"],
      [L + "hottestAirC", "Hottest air, °C", "أعلى حرارة للهواء"],
      [L + "steelKgPerM3", "Steel per m³ of concrete, kg", "حديد لكل م³ خرسانة، كجم", "str"],
      [L + "concreteAllowance", "Concrete allowance", "معامل زيادة الخرسانة"],
      [L + "soilCheckFromHeightM", "Soil check from pole height, m", "فحص التربة من ارتفاع، م"],
      [L + "sampleFromLights", "Sample test from number of lights", "عينة اختبار من عدد وحدات"],
      [L + "splitCableExtraM", "Extra cable for split units, m", "كابل إضافي للوحدات المنفصلة، م"],
      [L + "surveyLightsPerDay", "Lights surveyed a day", "وحدات تُعاين في اليوم"],
      [L + "designBaseDays", "Design, base days", "أيام التصميم الأساسية"],
      [L + "designLightsPerExtraDay", "Lights per extra design day", "وحدات لكل يوم تصميم إضافي"],
      [L + "lightsTestedPerNight", "Lights tested a night", "وحدات تُختبر في الليلة"],
      [L + "testCrew", "Test crew, people", "طاقم الاختبار"],
      [L + "diggerFromPoles", "Digger from number of poles", "حفار من عدد أعمدة"],
      [L + "polesPerTruck", "Poles per truck", "أعمدة لكل شاحنة"],
      [L + "sparePct", "Spare lights, %", "وحدات احتياطية، %"],
      [L + "warrantyVisits", "Warranty visits", "زيارات الضمان"],
    ],
  },
  {
    id: "water", en: "Solar water heating", ar: "تسخين المياه بالطاقة الشمسية", fields: [
      [W + "guestsPerRoom", "Guests per room", "النزلاء لكل غرفة", "eng"],
      [W + "occupancyHotelPct", "Hotel occupancy, %", "إشغال الفندق، %", "eng"],
      [W + "occupancyOtherPct", "Other occupancy, %", "إشغال المباني الأخرى، %", "eng"],
      [W + "coldC", "Cold water, °C", "حرارة الماء البارد", "eng"],
      [W + "hotC", "Hot water, °C", "حرارة الماء الساخن"],
      [W + "minCentralHotC", "Lowest central storage, °C", "أدنى حرارة تخزين مركزي"],
      [W + "maxHotC", "Highest hot water, °C", "أعلى حرارة"],
      [W + "solarFractionPackagedPct", "Solar fraction, packaged, %", "نسبة الطاقة الشمسية، المتكامل", "engs"],
      [W + "solarFractionCentralPct", "Solar fraction, central, %", "نسبة الطاقة الشمسية، المركزي", "engs"],
      [W + "collectorEfficiencyPct", "Collector efficiency, %", "كفاءة المجمع، %", "engs"],
      [W + "reheatHours", "Reheat time, hours", "زمن إعادة التسخين", "engs"],
      [W + "roofAreaFactor", "Roof area factor", "معامل مساحة السطح", "eng"],
      [W + "tankToUseM", "Pipe run, tank to use, m", "مسار المواسير من الخزان", "eng"],
      [W + "pipeAllowance", "Pipe allowance", "معامل زيادة المواسير", "eng"],
      [W + "collectorsToTankM", "Pipe run, collectors to tank, m", "مسار المواسير من المجمعات"],
      [W + "heatFactor", "Energy to warm 1 m³ of water by 1 °C, kWh", "طاقة تسخين 1 م³ درجة واحدة، ك.و.س"],
      [W + "tankLitresPerM2", "Tank litres per m² of collector", "لتر خزان لكل م²"],
      [W + "pumpFlowLPerMinPerM2", "Pump flow, L/min per m²", "تدفق المضخة"],
      [W + "lowestNightC", "Lowest night, °C", "أدنى حرارة ليلاً"],
      [W + "antifreezeBelowC", "Antifreeze below, °C", "مانع تجمد تحت"],
      [W + "maxTiltOffSouthDeg", "Largest turn off south, degrees", "أقصى انحراف عن الجنوب"],
      [W + "craneAboveFloors", "Crane above floors", "ونش فوق عدد طوابق"],
      [W + "electricHeaterEfficiencyPct", "Electric heater efficiency, %", "كفاءة السخان الكهربائي"],
      [W + "boilerEfficiencyPct", "Boiler efficiency, %", "كفاءة الغلاية"],
      [W + "designBaseDays", "Design, base days", "أيام التصميم الأساسية"],
      [W + "designM2PerExtraDay", "m² per extra design day", "م² لكل يوم تصميم إضافي"],
      [W + "collectorsPerValveSet", "Collectors per valve set", "مجمعات لكل مجموعة محابس"],
      [W + "m2PerRoofBase", "m² per roof base", "م² لكل قاعدة"],
      [W + "packagedPlumberDays", "Packaged unit, plumber days", "المتكامل: أيام السباك", "ops"],
      [W + "packagedMasonDays", "Packaged unit, mason days", "المتكامل: أيام البنّاء", "ops"],
      [W + "packagedElectricianDays", "Packaged unit, electrician days", "المتكامل: أيام الكهربائي", "ops"],
      [W + "packagedCrew", "Packaged unit crew, people (at least 2)", "طاقم الوحدة المتكاملة (شخصان على الأقل)", "ops"],
      [W + "centralCrew", "Central crew, people", "طاقم المركزي"],
      [W + "commissioningDays", "Commissioning days", "أيام التشغيل"],
      [W + "commissioningCrew", "Commissioning crew, people", "طاقم التشغيل"],
      [W + "packagedUnitsPerTruck", "Packaged units per truck", "وحدات متكاملة لكل شاحنة"],
      [W + "centralM2PerTruck", "Collector m² per truck", "م² مجمعات لكل شاحنة"],
      [W + "warrantyVisitsPackaged", "Warranty visits, packaged", "زيارات الضمان، المتكامل"],
      [W + "warrantyVisitsCentral", "Warranty visits, central", "زيارات الضمان، المركزي"],
    ],
  },
  {
    id: "om", en: "Operation and maintenance", ar: "التشغيل والصيانة", fields: [
      [L + "om.visitsPerYear", "Lighting: visits a year", "الإنارة: زيارات في السنة", "mdops"],
      [L + "om.batteryLifeYears", "Lighting: battery life, years", "الإنارة: عمر البطارية", "mdops"],
      [L + "om.repairHours", "Lighting: repair time, hours", "الإنارة: زمن الإصلاح"],
      [L + "om.crew", "Lighting: service crew", "الإنارة: طاقم الصيانة"],
      [L + "om.liftAboveHeightM", "Lighting: lift above height, m", "الإنارة: رافعة فوق ارتفاع"],
      [L + "om.priceShareMin", "Lighting: yearly price, lowest % of installation", "الإنارة: أدنى نسبة سنوية", undefined, "fraction"],
      [L + "om.priceShareMax", "Lighting: yearly price, highest % of installation", "الإنارة: أعلى نسبة سنوية", undefined, "fraction"],
      [W + "om.visitsPackaged", "Water, packaged: visits a year", "المياه المتكامل: زيارات", "mdops"],
      [W + "om.visitsCentral", "Water, central: visits a year", "المياه المركزي: زيارات", "mdops"],
      [W + "om.callOutsPackaged", "Water, packaged: repair call-outs", "المتكامل: زيارات الإصلاح", "mdops"],
      [W + "om.callOutsCentral", "Water, central: repair call-outs", "المركزي: زيارات الإصلاح", "mdops"],
      [W + "om.crew", "Water: service crew", "المياه: طاقم الصيانة"],
      [W + "om.packagedUnitsPerVisitDay", "Water: packaged units a visit day", "المتكامل: وحدات في يوم الزيارة"],
      [W + "om.washesPerYear", "Water: collector washes a year", "غسلات المجمعات في السنة"],
      [W + "om.partsReservePct", "Water: parts reserve, %", "احتياطي قطع الغيار، %", undefined, "fraction"],
      [W + "om.priceShareMin", "Water: yearly price, lowest % of installation", "المياه: أدنى نسبة سنوية", undefined, "fraction"],
      [W + "om.priceShareMax", "Water: yearly price, highest % of installation", "المياه: أعلى نسبة سنوية", undefined, "fraction"],
    ],
  },
];

const get = (obj: unknown, path: string) => path.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], obj);
function setPath(target: Record<string, unknown>, path: string, value: unknown) {
  const keys = path.split(".");
  let node = target;
  for (const k of keys.slice(0, -1)) node = (node[k] ||= {}) as Record<string, unknown>;
  node[keys[keys.length - 1]] = value;
}
const round = (n: number) => Math.round(n * 10000) / 10000;

type Foundation = { maxHeightM: number; lengthM: number; widthM: number; depthM: number; bolts: string };
type Value = number | string | boolean | Foundation[];

export default function ScopeSettingsCard({ scopes, canManage, onSaved, endpoint }: { scopes: ScopeSettings; canManage: boolean; onSaved: () => void; endpoint: string }) {
  const { translate, language } = useLanguage();
  const privateRequest = usePrivateRequest();
  const [draft, setDraft] = useState<Record<string, Value>>({});
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [averages, setAverages] = useState<unknown>(undefined);

  const value = <T extends Value>(path: string) => (draft[path] ?? get(scopes, path)) as T;
  const change = (path: string, v: Value) => setDraft((d) => ({ ...d, [path]: v }));
  const dis = !canManage;
  const who = (k?: keyof typeof WHO) => (k ? translate(WHO[k][0], WHO[k][1]) : undefined);

  // PB-09: the rates page's job averages, read only when the work speeds are opened.
  function openSection(id: string | null) {
    if (id !== "speeds" || averages !== undefined || !canManage) return;
    privateRequest({ url: "commercial/service-rates", language })
      .then((res) => setAverages((res.data as ServiceRatesView).jobAverages ?? null))
      .catch(() => setAverages(null));
  }

  const num = (path: string, label: string, hint?: string, fraction?: boolean) => {
    const raw = value<number | string>(path);
    return (
      <NumberInput
        key={path}
        size="xs"
        label={label}
        description={hint}
        min={0}
        decimalScale={4}
        hideControls
        disabled={dis}
        value={fraction && typeof raw === "number" ? round(raw * 100) : raw}
        onChange={(v) => change(path, v === "" ? "" : fraction ? round(Number(v) / 100) : Number(v))}
        data-testid={`scope-${path}`}
      />
    );
  };

  async function save() {
    setError(null);
    if (Object.values(draft).some((v) => v === "")) {
      setError(translate("Fill in every changed value.", "أدخل كل قيمة تم تغييرها."));
      return;
    }
    const patch: Record<string, unknown> = {};
    for (const [path, v] of Object.entries(draft)) setPath(patch, path, v);
    setSaving(true);
    try {
      await privateRequest({ url: endpoint, method: "PUT", language, data: { note, scopes: patch } });
      setDraft({});
      setNote("");
      onSaved();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  const foundations = value<Foundation[]>("lighting.foundations") || [];
  const setFoundation = (i: number, patch: Partial<Foundation>) => change("lighting.foundations", foundations.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  const classes = Object.keys((get(scopes, "lighting.classes") as Record<string, unknown>) || {});
  const buildings = Object.keys((get(scopes, "waterHeating.litresPerPerson") as Record<string, unknown>) || {});

  return (
    <SectionCard title={translate("Solar lighting and water heating settings", "إعدادات الإنارة الشمسية وتسخين المياه")}>
      <div className="flex flex-col gap-3" data-testid="scope-settings">
        <p className="text-xs text-ink-muted">{translate("Starting values from the change request. New calculations use them.", "القيم المبدئية من طلب التغيير. تستخدمها الحسابات الجديدة.")}</p>
        <Accordion variant="contained" onChange={openSection}>
          {GROUPS.map((g) => (
            <Accordion.Item key={g.id} value={g.id}>
              <Accordion.Control data-testid={`scope-group-${g.id}`}>{translate(g.en, g.ar)}</Accordion.Control>
              <Accordion.Panel>
                <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {g.fields.map(([path, en, ar, confirm, fraction]) => num(path, translate(en, ar), who(confirm), !!fraction))}
                  {g.id === "om" && (
                    <Switch label={translate("Lighting: keep a battery reserve", "الإنارة: احتياطي للبطاريات")} checked={value<boolean>("lighting.om.batteryReserve")} disabled={dis} onChange={(e) => change("lighting.om.batteryReserve", e.currentTarget.checked)} />
                  )}
                  {g.id === "lighting" && (
                    <Select size="xs" label={translate("Default lighting class", "فئة الإنارة الافتراضية")} description={who("eng")} data={classes} allowDeselect={false} disabled={dis} value={value<string>("lighting.defaultClass")} onChange={(v) => v && change("lighting.defaultClass", v)} />
                  )}
                </div>

                {g.id === "speeds" && averages !== undefined && <JobAverages data={averages} />}

                {g.id === "lighting" && (
                  <div className="mt-4 flex flex-col gap-4">
                    <Table className="text-sm">
                      <Table.Thead>
                        <Table.Tr>
                          <Table.Th>{translate("Lighting class", "فئة الإنارة")}</Table.Th>
                          <Table.Th>{translate("Average lux", "متوسط اللوكس")}</Table.Th>
                          <Table.Th>{translate("Minimum lux", "أدنى لوكس")}</Table.Th>
                        </Table.Tr>
                      </Table.Thead>
                      <Table.Tbody>
                        {classes.map((c) => (
                          <Table.Tr key={c}>
                            <Table.Td>{c}</Table.Td>
                            <Table.Td>{num(`lighting.classes.${c}.averageLux`, "")}</Table.Td>
                            <Table.Td>{num(`lighting.classes.${c}.minimumLux`, "")}</Table.Td>
                          </Table.Tr>
                        ))}
                      </Table.Tbody>
                    </Table>
                    <div>
                      <p className="text-sm font-medium">{translate("Foundation sizes by pole height", "أبعاد القواعد حسب ارتفاع العمود")}</p>
                      <p className="mb-2 text-xs text-ink-muted">{who("str")}</p>
                      {foundations.map((f, i) => (
                        <div key={i} className="mb-2 flex flex-wrap items-end gap-2">
                          {(
                            [
                              ["maxHeightM", translate("Pole up to, m", "عمود حتى، م")],
                              ["lengthM", translate("Length, m", "الطول، م")],
                              ["widthM", translate("Width, m", "العرض، م")],
                              ["depthM", translate("Depth, m", "العمق، م")],
                            ] as const
                          ).map(([k, label]) => (
                            <NumberInput key={k} size="xs" w={110} label={label} min={0} decimalScale={2} hideControls disabled={dis} value={f[k]} onChange={(v) => setFoundation(i, { [k]: v === "" ? 0 : Number(v) })} />
                          ))}
                          <TextInput size="xs" className="min-w-[160px] flex-1" label={translate("Bolts", "الجوايط")} disabled={dis} value={f.bolts} onChange={(e) => setFoundation(i, { bolts: e.currentTarget.value })} />
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {g.id === "water" && (
                  <div className="mt-4">
                    <p className="mb-2 text-sm font-medium">{translate("Hot water per person, litres a day", "الماء الساخن للفرد، لتر في اليوم")}</p>
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">{buildings.map((b) => num(`waterHeating.litresPerPerson.${b}`, b))}</div>
                  </div>
                )}
              </Accordion.Panel>
            </Accordion.Item>
          ))}
        </Accordion>
        {error && (
          <Alert color="red" variant="light" p="xs">
            {error}
          </Alert>
        )}
        <div className="flex flex-wrap items-end gap-3">
          <TextInput size="xs" className="min-w-[220px] flex-1" label={translate("Reason for the change", "سبب التغيير")} value={note} onChange={(e) => setNote(e.currentTarget.value)} disabled={dis} data-testid="scope-note" />
          <Button size="xs" onClick={save} loading={saving} disabled={dis || !note.trim() || !Object.keys(draft).length} data-testid="scope-save">
            {translate("Save settings", "حفظ الإعدادات")}
          </Button>
        </div>
      </div>
    </SectionCard>
  );
}

type Averages = { jobs: number; items: { key: string; label: string; value: number | null; unit?: string }[] };

/** PB-09: shown beside the speeds; nothing is changed by it. */
function JobAverages({ data }: { data: unknown }) {
  const { translate } = useLanguage();
  const a = data as Averages | null;
  return (
    <div className="mt-3 text-xs text-ink-muted" data-testid="job-averages">
      {a?.items?.length ? (
        <>
          <p className="font-medium">{translate(`Average of the last ${a.jobs} closed jobs (for information, Operations decides)`, `متوسط آخر ${a.jobs} مشروعات مغلقة (للعلم، القرار للتشغيل)`)}</p>
          <ul>
            {a.items.map((i) => (
              <li key={i.key}>
                {i.label}: {i.value ?? "—"} {i.unit || ""}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p>{translate("No closed job has its real person-days, crane days and trips yet.", "لا توجد بعد مشروعات مغلقة مسجل لها أيام العمل والونش والنقلات الفعلية.")}</p>
      )}
    </div>
  );
}
