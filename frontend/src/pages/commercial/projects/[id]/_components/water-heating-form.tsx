import { ComponentProps, ReactNode, useEffect, useRef, useState } from "react";
import { Alert, Button, MultiSelect, NumberInput, SegmentedControl, Select, Switch, TextInput } from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import { useLanguage } from "@/context/LanguageContext";
import useDataHandler from "@/hooks/useDataHandler";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import handleRequest from "@/utils/helpers/handle-request";
import SectionCard from "@/components/ui/section-card";
import ErrorWithItemLinks from "@/pages/commercial/_shared/ErrorWithItemLinks";
import { CommercialProject, CommercialRevision, MaterialItem } from "@/types/commercial";
import { notifyRecalculated, newRequestId } from "../../../_shared/recalcNotice";
import usePricingAccess from "../../../_shared/usePricingAccess";
import useMaterialOptions from "../../../_shared/useMaterialOptions";
import usePriceBookSelection from "../../../_shared/usePriceBookSelection";
import { materialSelectOptions, SAVED_PREFIX } from "../../../_shared/selectOptions";
import BoqClashDialog from "./boq-clash-dialog";
import { CLIENT_ITEMS, Preview, Values, toEngineeringInput } from "./water-heating-model";
import { Lines, ResultSummary, Warnings } from "./water-heating-preview";
import { errorText } from "./water-heating-messages";

const SCOPE = "water_heating";
const BUILDING_TYPES: [string, string, string][] = [
  ["Home", "Home", "منزل"],
  ["Hotel", "Hotel", "فندق"],
  ["Hospital", "Hospital", "مستشفى"],
  ["Factory", "Factory", "مصنع"],
  ["Office", "Office", "مكتب"],
  ["School", "School", "مدرسة"],
];

type Props = {
  project: CommercialProject;
  revision: CommercialRevision | null;
  scopeKey?: string;
  readOnly?: boolean;
  onSaved: () => void;
};
type StoredWarning = { code: string; scopeKey?: string | null; reason?: string | null };
type ScopedRevision = CommercialRevision & {
  engineeringMode?: string;
  extraScopes?: { key: string; engineeringInput?: Values; engineeringResult?: Preview["result"] }[];
  engineeringWarnings?: (StoredWarning & { message: string })[];
};
type ClashPairs = ComponentProps<typeof BoqClashDialog>["pairs"];
type Decisions = Parameters<ComponentProps<typeof BoqClashDialog>["onResolve"]>[0];

export default function WaterHeatingForm({ project, revision, scopeKey, readOnly = false, onSaved }: Props) {
  const { translate, language } = useLanguage();
  const { canSeeCosts } = usePricingAccess();
  const previewRequest = usePrivateRequest();
  const rev = revision as ScopedRevision | null;
  const scope = scopeKey ? rev?.extraScopes?.find((s) => s.key === scopeKey) : undefined;
  const saved: Values = (scopeKey ? scope?.engineeringInput : rev?.engineeringInput) || {};
  const storedWarnings = (rev?.engineeringWarnings || []).filter((w) => (scopeKey ? w.scopeKey === scopeKey : !w.scopeKey || w.scopeKey === "main" || w.scopeKey === SCOPE));
  const savedReasons = Object.fromEntries(storedWarnings.filter((w) => w.reason).map((w) => [w.code, w.reason as string]));

  const [values, setValues] = useState<Values>(saved);
  const [reasons, setReasons] = useState<Record<string, string>>(savedReasons);
  const [preview, setPreview] = useState<{ for: string; data: Preview } | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [pairs, setPairs] = useState<ClashPairs | null>(null);
  const requestId = useRef(newRequestId());
  const { privateRequest, loading, setLoading, error, setError } = useDataHandler<null>({ initialData: null });

  const input = toEngineeringInput(values);
  const inputJson = JSON.stringify(input);
  const [debouncedJson] = useDebouncedValue(inputJson, 400);

  useEffect(() => {
    if (readOnly) return;
    let canceled = false;
    previewRequest({
      url: `commercial/projects/${project._id}/engineering/preview`,
      method: "POST",
      data: { ...(scopeKey ? { scopeKey, category: "Solar Water Heating" } : {}), engineeringInput: JSON.parse(debouncedJson) },
      language,
    })
      .then((res) => {
        if (canceled) return;
        setPreview({ for: debouncedJson, data: res.data as Preview });
        setPreviewError("");
      })
      .catch((err: Error) => {
        if (canceled) return;
        setPreview(null);
        setPreviewError(err?.message || translate("The preview could not be calculated.", "تعذر حساب المعاينة."));
      });
    return () => {
      canceled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedJson, project._id, scopeKey, readOnly]);

  const data = preview?.data;
  const result = readOnly ? (scopeKey ? scope?.engineeringResult : (rev?.engineeringResult as Preview["result"] | undefined)) : data?.result;
  const applied = (result?.applied || {}) as Values;

  const set = (key: string, v: unknown) => setValues((old) => ({ ...old, [key]: v }));
  // An untouched field shows the value in force (the configured default); an emptied one stays empty.
  const current = (key: string) => (values[key] !== undefined ? values[key] : applied[key]);
  const str = (key: string) => (current(key) === undefined || current(key) === null ? "" : String(current(key)));
  const flag = (key: string) => current(key) === true;

  const fieldError = (key: string) => {
    const found = data?.errors.find((e) => e.field === key);
    return found && errorText(found, language);
  };
  const toConfirm = translate("Default, to be confirmed", "قيمة افتراضية، تحتاج تأكيد");

  const numberField = (key: string, label: string, extra: { hint?: string; min?: number; max?: number; required?: boolean } = {}) => (
    <NumberInput
      label={label}
      description={extra.hint}
      value={(current(key) as number | string | null | undefined) ?? ""}
      // Kept as typed: a half-typed "1." arrives as text.
      onChange={(v) => set(key, v)}
      min={extra.min}
      max={extra.max}
      required={extra.required}
      clampBehavior="none"
      disabled={readOnly}
      error={fieldError(key)}
    />
  );
  const selectField = (key: string, label: string, options: [string, string, string][], hint?: string) => (
    <Select
      label={label}
      description={hint}
      data={options.map(([value, en, ar]) => ({ value, label: translate(en, ar) }))}
      value={str(key) || null}
      onChange={(v) => set(key, v ?? "")}
      allowDeselect={false}
      disabled={readOnly}
      error={fieldError(key)}
    />
  );
  const textField = (key: string, label: string, type = "text") => (
    <TextInput label={label} type={type} value={str(key)} onChange={(e) => set(key, e.target.value)} maxLength={200} disabled={readOnly} error={fieldError(key)} />
  );
  const switchField = (key: string, label: string) => (
    <Switch label={label} checked={flag(key)} onChange={(e) => set(key, e.currentTarget.checked)} disabled={readOnly} className="self-center" />
  );

  const central = current("systemType") === "central";
  const building = str("buildingType") || "Home";
  const hotel = building === "Hotel";
  const measured = current("demandBasis") === "measured";
  const heaterType = str("existingHeaterType");
  const fuel = ["gas", "gas_boiler", "diesel_boiler"].includes(heaterType);
  const clientDoes = (values.clientDoes || {}) as Record<string, boolean>;

  // Packaged units and central collectors are two Price Book categories.
  const packagedItems = useMaterialOptions("Solar Water Heater");
  const collectorItems = useMaterialOptions("Solar Collector");
  const items = central ? collectorItems : packagedItems;
  const selection = usePriceBookSelection(items, { model: values.unitModel, key: values.unitKey });
  const itemLabel = (m: MaterialItem) => {
    const specs = [central ? null : m.attrs?.tankLitres && `${m.attrs.tankLitres} L`, m.attrs?.collectorM2 && `${m.attrs.collectorM2} m²`].filter(Boolean).join(", ");
    return `${m.brand} ${m.model}${specs ? ` (${specs})` : ""}`;
  };

  function pickUnit(key: string | null) {
    selection.setValue(key);
    const item = items.find((m) => m.key === key);
    setValues((old) => ({ ...old, unitKey: key ?? "", unitModel: item?.model ?? "" }));
  }
  // A home is packaged and other buildings central unless chosen, so the picked model may no longer fit.
  function setBuildingType(v: string | null) {
    if (values.systemType === undefined) selection.setValue(null);
    setValues((old) => ({ ...old, buildingType: v ?? "", ...(old.systemType === undefined ? { unitKey: "", unitModel: "" } : {}) }));
  }
  function setSystemType(v: string) {
    selection.setValue(null);
    setValues((old) => ({ ...old, systemType: v, unitKey: "", unitModel: "" }));
  }

  async function saveReasons(savedRevision: ScopedRevision | undefined) {
    const id = savedRevision?._id;
    if (!id) return;
    for (const w of data?.warnings || []) {
      const reason = (reasons[w.code] || "").trim();
      if (!reason || reason === savedReasons[w.code]) continue;
      const stored = savedRevision.engineeringWarnings?.find((s) => s.code === w.code && (!scopeKey || s.scopeKey === scopeKey));
      await privateRequest({ url: `commercial/revisions/${id}/warnings/${w.code}`, method: "PATCH", data: { reason, scopeKey: stored?.scopeKey ?? scopeKey }, language });
    }
  }

  async function save(lineDecisions?: Decisions) {
    const engineeringInput = input;
    let response;
    if (scopeKey) {
      response = await privateRequest({ url: `commercial/revisions/${rev!._id}/scopes/${scopeKey}`, method: "PUT", data: { engineeringInput }, language });
    } else if (rev && rev.engineeringMode !== "basic" && !lineDecisions) {
      response = await privateRequest({ url: `commercial/revisions/${rev._id}`, method: "PATCH", data: { engineeringInput }, language });
    } else {
      // A basic revision, or clash choices, always make a new revision (B-17, B-18).
      response = await privateRequest({
        url: `commercial/revisions/project/${project._id}`,
        method: "POST",
        data: { engineeringInput, requestId: requestId.current, ...(lineDecisions ? { lineDecisions } : {}) },
        language,
      });
      requestId.current = newRequestId();
    }
    notifyRecalculated({ language, translate, response, currency: project.currency });
    try {
      await saveReasons(response.data as ScopedRevision | undefined);
    } finally {
      onSaved();
    }
  }

  function handleSubmit() {
    handleRequest(language, setLoading, setError, async () => {
      const blocking = preview?.for === inputJson ? preview.data.errors.filter((e) => !e.completionOnly) : [];
      if (blocking.length) throw new Error(blocking.map((e) => errorText(e, language)).join(" "));
      if (scopeKey && !rev) throw new Error(translate("Save the main engineering first.", "احفظ التصميم الأساسي أولاً."));
      if (!scopeKey && rev?.manualLines?.length) {
        const res = await privateRequest({ url: `commercial/projects/${project._id}/engineering/clashes`, method: "POST", data: { engineeringInput: input }, language });
        const found = (res.data as { pairs?: ClashPairs } | undefined)?.pairs;
        if (found?.length) {
          setPairs(found);
          return;
        }
      }
      await save();
    });
  }

  function resolveClashes(decisions: Decisions) {
    setPairs(null);
    handleRequest(language, setLoading, setError, () => save(decisions));
  }

  const grid = (children: ReactNode) => <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">{children}</div>;
  const completion = data?.errors.filter((e) => e.completionOnly) || [];
  const blocking = data?.errors.filter((e) => !e.completionOnly) || [];
  const warnings = readOnly ? storedWarnings.map((w) => ({ code: w.code, message: w.message, needsReason: !!w.reason })) : data?.warnings || [];
  const months = Array.from({ length: 12 }, (_, i) => ({ value: String(i + 1), label: new Intl.DateTimeFormat(language, { month: "long" }).format(new Date(2026, i, 1)) }));

  return (
    <div className="flex flex-col gap-4">
      <SectionCard title={translate("Hot water demand", "الطلب على الماء الساخن")}>
        {grid(
          <>
            <Select
              label={translate("System type", "نوع النظام")}
              description={translate("Packaged for homes, central for others.", "متكامل للمنازل، مركزي لغيرها.")}
              data={[
                { value: "packaged", label: translate("Packaged", "متكامل") },
                { value: "central", label: translate("Central", "مركزي") },
              ]}
              value={str("systemType") || null}
              onChange={(v) => v && setSystemType(v)}
              allowDeselect={false}
              disabled={readOnly}
            />
            <Select
              label={translate("Building type", "نوع المبنى")}
              data={BUILDING_TYPES.map(([value, en, ar]) => ({ value, label: translate(en, ar) }))}
              value={building}
              onChange={setBuildingType}
              allowDeselect={false}
              disabled={readOnly}
            />
            {selectField("demandBasis", translate("Demand basis", "أساس الطلب"), [
              ["calculated", "Calculated", "محسوب"],
              ["measured", "Measured", "مقاس"],
            ])}
            {measured ? (
              numberField("measuredLitresPerDay", translate("Measured litres per day", "اللترات المقاسة يومياً"), { min: 1, required: true })
            ) : (
              <>
                {hotel ? (
                  <>
                    {numberField("rooms", translate("Rooms", "عدد الغرف"), { min: 1, required: true })}
                    {numberField("guestsPerRoom", translate("Guests per room", "النزلاء لكل غرفة"), { min: 1, hint: toConfirm })}
                  </>
                ) : (
                  numberField("people", building === "Hospital" ? translate("Beds", "عدد الأسرة") : translate("People", "عدد الأشخاص"), { min: 1, required: true })
                )}
                {numberField("occupancyPct", translate("Occupancy (%)", "نسبة الإشغال (%)"), { min: 1, max: 100, hint: toConfirm })}
                {numberField("litresPerPerson", translate("Litres per person per day", "لتر لكل فرد يومياً"), { min: 5, max: 300 })}
                {numberField("otherUseLPerDay", translate("Kitchen, laundry or process use (L/day)", "استخدام المطبخ أو المغسلة أو التصنيع (لتر/يوم)"), { min: 0 })}
              </>
            )}
          </>
        )}
        {hotel && <Alert color="blue">{translate("Ask for meter readings or fuel bills.", "اطلب قراءات العدادات أو فواتير الوقود.")}</Alert>}
      </SectionCard>

      <SectionCard title={translate("Temperatures and sun", "درجات الحرارة والشمس")}>
        {grid(
          <>
            {numberField("hotC", translate("Hot water storage temperature (°C)", "درجة حرارة تخزين الماء الساخن (°م)"))}
            {numberField("coldC", translate("Cold water temperature (°C)", "درجة حرارة الماء البارد (°م)"), { hint: toConfirm })}
            {numberField("sunKwhM2Day", translate("Average yearly sun (kWh/m²/day)", "متوسط الإشعاع السنوي (ك.و.س/م²/يوم)"))}
            {numberField("solarFractionPct", translate("Target solar fraction (%)", "نسبة الطاقة الشمسية المستهدفة (%)"), { hint: toConfirm })}
          </>
        )}
      </SectionCard>

      <SectionCard title={translate("Equipment", "المعدات")}>
        {grid(
          <>
            {selectField("collectorType", translate("Collector type", "نوع المجمع"), [
              ["flat_plate", "Flat plate", "لوح مسطح"],
              ["vacuum_tube", "Vacuum tube", "أنابيب مفرغة"],
            ])}
            <Select
              label={central ? translate("Collector model", "موديل المجمع") : translate("Packaged unit model", "موديل الوحدة المتكاملة")}
              placeholder={translate("Select from the Price Book", "اختر من قائمة الأسعار")}
              data={selection.data(materialSelectOptions(items, itemLabel), (m) => `${m} (${translate("saved selection", "الاختيار المحفوظ")})`)}
              value={selection.value?.startsWith(SAVED_PREFIX) || items.some((m) => m.key === selection.value) ? selection.value : null}
              onChange={pickUnit}
              searchable
              required
              disabled={readOnly}
              error={fieldError("unitKey")}
            />
            {numberField("collectorEfficiencyPct", translate("Collector efficiency (%)", "كفاءة المجمع (%)"), { min: 10, max: 60, hint: toConfirm })}
            {selectField(
              "backupHeater",
              translate("Backup heater", "السخان الاحتياطي"),
              [
                ["electric", "Electric element in tank", "عنصر كهربائي في الخزان"],
                ["existing", "Existing boiler", "الغلاية الحالية"],
                ["heat_pump", "Heat pump", "مضخة حرارية"],
                ["gas", "Gas", "غاز"],
                ["none", "None", "لا يوجد"],
              ]
            )}
            {current("backupHeater") === "none" && textField("backupReason", translate("Why there is no backup heater", "سبب عدم وجود سخان احتياطي"))}
            {central && numberField("tankCount", translate("Number of tanks", "عدد الخزانات"), { min: 1 })}
          </>
        )}
      </SectionCard>

      <SectionCard title={translate("Site", "الموقع")}>
        {grid(
          <>
            {numberField("freeRoofAreaM2", translate("Free roof area (m²)", "مساحة السطح المتاحة (م²)"), { min: 0, required: true })}
            {selectField("roofType", translate("Roof type", "نوع السطح"), [
              ["flat_concrete", "Flat concrete", "خرسانة مسطحة"],
              ["steel_sheet", "Steel sheet", "صاج"],
              ["tiled", "Tiled", "قرميد"],
              ["ground", "Ground", "أرضي"],
            ])}
            {switchField("roofLoadChecked", translate("Roof load checked by an engineer", "تم فحص حمل السطح بواسطة مهندس"))}
            {numberField("pipeToUseM", translate("Pipe run, tank to use point (m)", "طول الماسورة من الخزان لنقطة الاستخدام (م)"), { min: 1, max: 500, hint: toConfirm })}
            {selectField("waterHardness", translate("Water hardness", "عسر المياه"), [
              ["normal", "Normal", "عادي"],
              ["hard", "Hard or well water", "عسر أو مياه آبار"],
              ["unknown", "Unknown", "غير معروف"],
            ])}
            {selectField("waterPressure", translate("Water pressure", "ضغط المياه"), [
              ["roof_tank", "Roof tank", "خزان على السطح"],
              ["mains", "Mains", "الشبكة العمومية"],
              ["booster", "Booster pump", "مضخة رفع"],
            ])}
            {current("waterPressure") !== "roof_tank" && numberField("waterPressureBar", translate("Measured pressure (bar, optional)", "الضغط المقاس (بار، اختياري)"), { min: 0 })}
          </>
        )}
      </SectionCard>

      <SectionCard title={translate("Hot water use and existing heater", "نمط الاستخدام والسخان الحالي")}>
        {grid(
          <>
            {selectField("usePattern", translate("When hot water is used", "وقت استخدام الماء الساخن"), [
              ["morning_evening", "Morning and evening", "صباحاً ومساءً"],
              ["daytime", "Daytime", "نهاراً"],
              ["all_day", "All day", "طوال اليوم"],
            ])}
            <MultiSelect
              label={translate("Months closed or half empty", "شهور الإغلاق أو الإشغال النصفي")}
              data={months}
              value={((values.closedMonths as number[] | undefined) || []).map(String)}
              onChange={(v) => set("closedMonths", v.map(Number))}
              disabled={readOnly}
            />
            {selectField("existingHeaterType", translate("Existing heater", "السخان الحالي"), [
              ["none", "None", "لا يوجد"],
              ["electric", "Electric", "كهربائي"],
              ["gas", "Gas", "غاز"],
              ["diesel_boiler", "Diesel boiler", "غلاية سولار"],
              ["gas_boiler", "Gas boiler", "غلاية غاز"],
              ["heat_pump", "Heat pump", "مضخة حرارية"],
            ])}
            {heaterType && heaterType !== "none" && (
              <>
                {numberField("existingHeaterKw", translate("Existing heater power (kW)", "قدرة السخان الحالي (ك.و)"), { min: 0 })}
                {numberField("existingHeaterYear", translate("Existing heater year", "سنة السخان الحالي"))}
                {switchField("existingHeaterStays", translate("Existing heater stays as backup", "السخان الحالي يبقى كاحتياطي"))}
                {switchField("removeOldHeater", translate("Remove the old heater", "فك السخان القديم"))}
                {numberField("existingHeaterEfficiencyPct", translate("Existing heater efficiency (%)", "كفاءة السخان الحالي (%)"), { min: 1, hint: translate("Used for savings only.", "تستخدم لحساب الوفر فقط.") })}
                {numberField("tariffPrice", translate("Tariff or fuel price (EGP per unit)", "التعريفة أو سعر الوقود (جنيه للوحدة)"), { min: 0, hint: translate("No price, no savings page.", "بدون سعر لا توجد صفحة وفر.") })}
                {fuel && numberField("tariffKwhPerUnit", translate("kWh in one unit of fuel", "ك.و.س في وحدة الوقود"), { min: 0 })}
                {textField("tariffDate", translate("Price date", "تاريخ السعر"), "date")}
                {textField("tariffSource", translate("Price source", "مصدر السعر"))}
              </>
            )}
            {switchField("returnLoop", translate("Hot water return loop", "خط رجوع الماء الساخن"))}
            {flag("returnLoop") && numberField("returnLoopM", translate("Return loop length (m)", "طول خط الرجوع (م)"), { min: 0 })}
          </>
        )}
      </SectionCard>

      <SectionCard title={translate("Roof, layout and climate", "السطح والتوزيع والمناخ")}>
        {grid(
          <>
            {central && numberField("collectorsToTankM", translate("Collectors to tank, one way (m)", "من المجمعات للخزان، اتجاه واحد (م)"), { min: 1, max: 300, hint: toConfirm })}
            {numberField("offSouthDeg", translate("Direction, degrees off south", "الانحراف عن الجنوب (درجة)"), { min: 0, max: 180 })}
            {numberField("tiltDeg", translate("Tilt (degrees)", "زاوية الميل (درجة)"), { min: 0, max: 90, hint: translate("Usually latitude + 10°.", "عادة خط العرض + 10 درجات.") })}
            {switchField("shading", translate("Shading between 9:00 and 15:00", "تظليل بين 9:00 و15:00"))}
            {numberField("lowestNightC", translate("Lowest night temperature (°C)", "أدنى درجة حرارة ليلاً (°م)"), { hint: toConfirm })}
            {numberField("distanceToSeaKm", translate("Distance to the sea (km)", "المسافة إلى البحر (كم)"), { min: 0, required: true })}
            {numberField("floors", translate("Building height (floors)", "ارتفاع المبنى (أدوار)"), { min: 0 })}
            {switchField("liftAccess", translate("Lifting access available", "يوجد وسيلة للرفع"))}
            {central && numberField("tankRoomSpaceM", translate("Tank room free space (m)", "المساحة المتاحة بغرفة الخزان (م)"), { min: 0, required: true })}
            {central &&
              numberField("doorWidthM", translate("Door width (m)", "عرض الباب (م)"), {
                min: 0,
                required: true,
                hint: translate("Too narrow a door means several smaller tanks.", "الباب الضيق يعني عدة خزانات أصغر."),
              })}
            {selectField("powerSupply", translate("Power supply near the tank", "مصدر الكهرباء قرب الخزان"), [
              ["1-phase", "1-phase", "أحادي الطور"],
              ["3-phase", "3-phase", "ثلاثي الطور"],
              ["none", "None", "لا يوجد"],
            ])}
          </>
        )}
      </SectionCard>

      <SectionCard title={translate("Quality, distance, service and scope", "الجودة والمسافة والخدمة ونطاق العمل")}>
        {grid(
          <>
            {selectField("certificate", translate("Product certificate", "شهادة المنتج"), [
              ["shamci", "SHAMCI", "شمسي (SHAMCI)"],
              ["solar_keymark", "Solar Keymark", "Solar Keymark"],
              ["other", "Other", "أخرى"],
              ["none", "None", "لا يوجد"],
            ])}
            {switchField("heatMeter", translate("Heat meter", "عداد حرارة"))}
            {numberField("distanceKm", translate("Distance from our store (km)", "المسافة من مخزننا (كم)"), { min: 0 })}
            {selectField("workingLimits", translate("Working limits", "قيود العمل"), [
              ["day", "Day work", "عمل نهاري"],
              ["occupied_hotel", "Occupied hotel", "فندق مشغول"],
              ["night", "Night only", "ليلاً فقط"],
              ["permit_area", "Permit area", "منطقة بتصاريح"],
            ])}
            {switchField("offerOm", translate("Offer O&M", "عرض التشغيل والصيانة"))}
            {flag("offerOm") && (
              <>
                {numberField("omYears", translate("O&M years", "سنوات التشغيل والصيانة"), { min: 1, max: 5 })}
                {numberField("visitsPerYear", translate("Service visits a year", "زيارات الخدمة سنوياً"), { min: 1 })}
              </>
            )}
          </>
        )}
        <div>
          <p className="mb-2 text-sm font-medium">{translate("Who does what", "من ينفذ ماذا")}</p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {CLIENT_ITEMS.map((c) => (
              <div key={c.key} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span>{translate(...c.label)}</span>
                <SegmentedControl
                  size="xs"
                  aria-label={translate(...c.label)}
                  data={[
                    { value: "reservia", label: translate("Reservia", "ريزيرفيا") },
                    { value: "client", label: translate("Client", "العميل") },
                  ]}
                  value={clientDoes[c.key] ? "client" : "reservia"}
                  onChange={(v) => set("clientDoes", { ...clientDoes, [c.key]: v === "client" })}
                  disabled={readOnly}
                />
              </div>
            ))}
          </div>
        </div>
      </SectionCard>

      {previewError && <Alert color="red">{previewError}</Alert>}
      {blocking.length > 0 && (
        <Alert color="red" title={translate("To correct", "يجب التصحيح")}>
          {blocking.map((e) => (
            <p key={e.field + e.message}>{errorText(e, language)}</p>
          ))}
        </Alert>
      )}
      {completion.length > 0 && (
        <Alert color="orange" title={translate("Needed before the engineering can be marked complete", "مطلوب قبل اعتبار التصميم مكتملاً")}>
          {completion.map((e) => (
            <p key={e.field + e.message}>{errorText(e, language)}</p>
          ))}
        </Alert>
      )}
      <Warnings
        warnings={warnings}
        reasons={reasons}
        onReason={(code, reason) => setReasons((old) => ({ ...old, [code]: reason }))}
        readOnly={readOnly}
      />
      {result && <ResultSummary result={result} />}
      {!readOnly && data && (
        <>
          <Lines title={translate("BOQ preview", "معاينة جدول الكميات")} lines={data.lines} showPrices={canSeeCosts} currency={project.currency} />
          {data.om && <Lines title={translate("Yearly O&M", "التشغيل والصيانة السنوية")} lines={data.om.lines} showPrices={canSeeCosts} currency={project.currency} />}
        </>
      )}

      {!readOnly && (
        <>
          <ErrorWithItemLinks error={error} />
          <Button onClick={handleSubmit} loading={loading} color="teal" className="self-start">
            {revision ? translate("Recalculate", "إعادة الحساب") : translate("Calculate & Create Revision", "حساب وإنشاء النسخة")}
          </Button>
        </>
      )}
      {pairs && <BoqClashDialog pairs={pairs} onResolve={resolveClashes} onCancel={() => setPairs(null)} />}
    </div>
  );
}
