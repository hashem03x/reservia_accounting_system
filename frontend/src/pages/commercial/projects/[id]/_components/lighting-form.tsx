import { ReactNode, useEffect, useRef, useState } from "react";
import { Alert, Button, Checkbox, FileInput, NumberInput, Select, TextInput } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import useDataHandler from "@/hooks/useDataHandler";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import handleRequest from "@/utils/helpers/handle-request";
import SectionCard from "@/components/ui/section-card";
import { CommercialProject, CommercialRevision, MaterialItem } from "@/types/commercial";
import ErrorWithItemLinks from "../../../_shared/ErrorWithItemLinks";
import { notifyRecalculated, newRequestId } from "../../../_shared/recalcNotice";
import useMaterialOptions from "../../../_shared/useMaterialOptions";
import { materialSelectOptions, SAVED_PREFIX, savedSelectionValue, withSavedOption } from "../../../_shared/selectOptions";
import BoqClashDialog from "./boq-clash-dialog";
import { CHOICES, DUTY_CHOICES, EXTRA_CHOICES, FALLBACK } from "./lighting-fields";
import { errorAr, warningAr } from "./lighting-messages";
import LightingResults, { LightingLine, LightingOm, LightingResult } from "./lighting-results";

type Values = Record<string, unknown>;
type Warning = { code: string; message: string; needsReason: boolean };
type FieldError = { field: string; message: string };
type StoredWarning = { code: string; scopeKey?: string | null; reason?: string | null; reasonByName?: string | null };
type Preview = { result: LightingResult; warnings: Warning[]; errors: FieldError[]; lines: LightingLine[]; om: LightingOm };
type ClashPairs = Parameters<typeof BoqClashDialog>[0]["pairs"];
type LineDecisions = Parameters<Parameters<typeof BoqClashDialog>[0]["onResolve"]>[0];
type StoredFile = { attachmentId: string; name: string };
// Fields of a revision that depend on the engineering scope.
type Scoped = { engineeringInput?: Values; engineeringResult?: Values };
type RevisionView = CommercialRevision & { extraScopes?: (Scoped & { key: string })[]; engineeringWarnings?: StoredWarning[] };

const PREVIEW_DELAY_MS = 500;

export default function LightingForm({
  project,
  revision,
  scopeKey,
  readOnly,
  onSaved,
}: {
  project: CommercialProject;
  revision: CommercialRevision | null;
  scopeKey?: "lighting";
  readOnly?: boolean;
  onSaved: () => void;
}) {
  const { translate, language } = useLanguage();
  const view = revision as RevisionView | null;
  const stored = (scopeKey ? view?.extraScopes?.find((s) => s.key === scopeKey) : view) as Scoped | null | undefined;
  const saved = (stored?.engineeringInput || {}) as Values;
  const lights = useMaterialOptions("Solar Light");
  const poles = useMaterialOptions("Pole and Bracket");
  const privateRequest = usePrivateRequest();
  const { loading, setLoading, error, setError } = useDataHandler<null>({ initialData: null });
  const [requestId, setRequestId] = useState(newRequestId);

  const [values, setValues] = useState<Values>(saved);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [pairs, setPairs] = useState<ClashPairs | null>(null);
  const [uploading, setUploading] = useState(false);
  const sequence = useRef(0);

  // A saved item is sent as it was until another is picked (same rule as the PV forms).
  const itemValue = (items: MaterialItem[], keyField: string, modelField: string) =>
    keyField in values && values[keyField] !== saved[keyField]
      ? ((values[keyField] as string) || null)
      : savedSelectionValue(items, { key: saved[keyField] as string, model: saved[modelField] as string });
  const lightValue = itemValue(lights, "lightKey", "lightModel");
  const poleValue = itemValue(poles, "poleKey", "poleModel");

  const input: Values = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== "" && v !== null && v !== undefined));
  for (const [items, value, keyField, modelField] of [[lights, lightValue, "lightKey", "lightModel"], [poles, poleValue, "poleKey", "poleModel"]] as const) {
    const item = items.find((m) => m.key === value);
    if (item) Object.assign(input, { [keyField]: item.key, [modelField]: item.model });
    else if (!value?.startsWith(SAVED_PREFIX)) {
      delete input[keyField];
      delete input[modelField];
    }
  }
  const inputJson = JSON.stringify(input);
  const scopeBody = scopeKey ? { scopeKey, category: "Solar Lighting" } : {};

  useEffect(() => {
    if (readOnly) return;
    const mine = ++sequence.current;
    const timer = setTimeout(() => {
      privateRequest({ url: `commercial/projects/${project._id}/engineering/preview`, method: "POST", data: { ...scopeBody, engineeringInput: JSON.parse(inputJson) }, language })
        .then((res) => {
          if (mine !== sequence.current) return;
          setPreview((res.data ?? res) as Preview);
          setPreviewError("");
        })
        .catch((e: Error) => {
          if (mine === sequence.current) setPreviewError(e.message);
        });
    }, PREVIEW_DELAY_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inputJson, project._id, scopeKey, readOnly, language]);

  const result = ((!readOnly && preview?.result) || stored?.engineeringResult || {}) as LightingResult;
  const storedWarnings = (view?.engineeringWarnings || []).filter((w) => (w.scopeKey || "main") === (scopeKey || "main"));
  const warnings: Warning[] = !readOnly && preview ? preview.warnings : (storedWarnings as unknown as Warning[]);
  const errorOf = (field: string) => {
    const found = preview?.errors.filter((e) => e.field === field) || [];
    const text = (messages: string[]) => [...new Set(messages)].join(" ");
    return found.length ? translate(text(found.map((e) => e.message)), text(found.map((e) => errorAr(field, e.message)))) : undefined;
  };

  const set = (field: string, value: unknown) => setValues((v) => ({ ...v, [field]: value }));
  const get = (field: string) => (field in values ? values[field] : (result.defaults?.[field] ?? FALLBACK[field] ?? ""));
  const toConfirm = translate("Proposed default, to be confirmed", "قيمة مقترحة بانتظار التأكيد");

  const number = (field: string, en: string, ar: string, extra: Partial<React.ComponentProps<typeof NumberInput>> = {}) => (
    <NumberInput label={translate(en, ar)} value={get(field) as number | string} onChange={(v) => set(field, v)} error={errorOf(field)} min={0} {...extra} />
  );
  const choice = (field: string, en: string, ar: string, description?: string) => (
    <Select
      label={translate(en, ar)}
      description={description}
      data={CHOICES[field].map(([value, oEn, oAr]) => ({ value, label: translate(oEn, oAr) }))}
      value={String(get(field))}
      onChange={(v) => v && set(field, field === "colourTempK" ? Number(v) : v)}
      allowDeselect={false}
      error={errorOf(field)}
    />
  );
  const tick = (field: string, en: string, ar: string) => <Checkbox label={translate(en, ar)} checked={get(field) === true} onChange={(e) => set(field, e.currentTarget.checked)} />;
  const itemSelect = (items: MaterialItem[], value: string | null, keyField: string, en: string, ar: string, label: (m: MaterialItem) => string, extra: { error?: string; description?: string; clearable?: boolean } = {}) => (
    <Select
      label={translate(en, ar)}
      placeholder={translate("Select from the Price Book", "اختر من قائمة الأسعار")}
      data={withSavedOption(materialSelectOptions(items, label), value, (m) => `${m} (${translate("saved selection", "الاختيار المحفوظ")})`)}
      value={value}
      onChange={(v) => set(keyField, v || "")}
      searchable
      {...extra}
    />
  );

  const areaType = get("areaType");
  const yard = areaType === "car_park";
  const publicRoad = areaType === "public_road";
  const clientQty = get("quantityBasis") === "client";
  const areaGrid = yard || get("arrangement") === "area_grid";
  const newPole = get("mounting") === "new_pole";
  const extras = (get("extras") || []) as string[];
  const duties = (get("responsibilities") || {}) as Record<string, string>;
  const optional = (en: string, ar: string) => (clientQty ? [`${en} (optional)`, `${ar} (اختياري)`] : [en, ar]) as [string, string];
  const studyFile = get("studyFile") as StoredFile | "" | null;
  const files = (get("files") || []) as StoredFile[];

  async function upload(picked: File[], store: (stored: StoredFile[]) => void) {
    if (!picked.length) return;
    const form = new FormData();
    picked.forEach((f) => form.append("files", f));
    setUploading(true);
    await handleRequest(language, () => {}, setError, async () => {
      const res = await privateRequest({ url: `commercial/projects/${project._id}/attachments`, method: "POST", data: form, language });
      store((res.data as { _id: string; originalName?: string }[]).map((a, i) => ({ attachmentId: a._id, name: a.originalName || picked[i]?.name })));
    });
    setUploading(false);
  }
  const fileInput = (label: string, onPick: (picked: File[]) => void, names: string, err?: string): ReactNode => (
    <FileInput label={label} description={names || undefined} accept=".pdf,.jpg,.jpeg,.png,.dwg" multiple onChange={onPick} error={err} disabled={uploading} />
  );

  async function saveReason(revisionId: string, code: string, reason: string) {
    await privateRequest({ url: `commercial/revisions/${revisionId}/warnings/${code}`, method: "PATCH", data: { reason, scopeKey: scopeKey || "main" }, language });
  }

  function save(lineDecisions?: LineDecisions) {
    handleRequest(language, setLoading, setError, async () => {
      const engineeringInput = JSON.parse(inputJson);
      if (!lineDecisions && revision?.manualLines?.length) {
        const res = await privateRequest({ url: `commercial/projects/${project._id}/engineering/clashes`, method: "POST", data: { ...scopeBody, engineeringInput }, language });
        const found = ((res.data ?? res) as { pairs?: ClashPairs }).pairs;
        if (found?.length) return setPairs(found);
      }
      setPairs(null);
      let res;
      if (scopeKey) {
        res = await privateRequest({ url: `commercial/revisions/${revision!._id}/scopes/${scopeKey}`, method: "PUT", data: { engineeringInput, lineDecisions }, language });
      } else if (revision && revision.engineeringMode !== "basic" && !lineDecisions) {
        res = await privateRequest({ url: `commercial/revisions/${revision._id}`, method: "PATCH", data: { engineeringInput }, language });
      } else {
        // B-18: adding engineering to a basic revision, or taking clash decisions, makes a new revision.
        res = await privateRequest({ url: `commercial/revisions/project/${project._id}`, method: "POST", data: { engineeringInput, requestId, lineDecisions }, language });
      }
      const savedId = (res.data as { _id?: string })?._id || revision?._id;
      for (const w of warnings) {
        const reason = reasons[w.code]?.trim();
        if (savedId && reason) await saveReason(savedId, w.code, reason);
      }
      setRequestId(newRequestId());
      notifyRecalculated({ language, translate, response: res, currency: project.currency });
      onSaved();
    });
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <fieldset disabled={readOnly} className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0">
        <SectionCard title={translate("Site and Layout", "الموقع والتخطيط")}>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {choice("areaType", "Area type", "نوع المنطقة")}
            {choice("quantityBasis", "Quantity basis", "أساس الكمية")}
            {clientQty && number("clientQty", "Client quantity", "كمية العميل", { min: 1, allowDecimal: false })}
            {areaGrid && number("areaM2", ...optional("Area (m²)", "المساحة (م²)"))}
            {!yard && number("lengthM", ...optional("Length (m)", "الطول (م)"))}
            {!yard && number("widthM", ...optional("Width to light (m)", "عرض المنطقة المضاءة (م)"), { max: 50 })}
            {!yard && choice("arrangement", "Arrangement", "ترتيب الأعمدة")}
            {!publicRoad && choice("lightingClass", "Lighting class", "فئة الإضاءة", toConfirm)}
            {publicRoad && !clientQty && number("studyQty", "Lights in the lighting study", "عدد الوحدات في دراسة الإضاءة", { min: 1, allowDecimal: false })}
            {publicRoad && !clientQty && fileInput(translate("Lighting study", "دراسة الإضاءة"), (p) => upload(p, (s) => set("studyFile", s[0])), studyFile ? studyFile.name : "", errorOf("studyFile"))}
            {number("quantityOverride", "Override quantity (optional)", "تعديل الكمية (اختياري)", { min: 1, allowDecimal: false })}
            {get("quantityOverride") !== "" && (
              <TextInput label={translate("Reason for the override", "سبب التعديل")} value={String(get("quantityOverrideReason"))} onChange={(e) => set("quantityOverrideReason", e.currentTarget.value)} error={errorOf("quantityOverrideReason")} maxLength={300} />
            )}
          </div>
        </SectionCard>

        <SectionCard title={translate("Light and Pole", "وحدة الإنارة والعمود")}>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {choice("systemType", "System type", "نوع النظام")}
            {itemSelect(lights, lightValue, "lightKey", "Light model", "موديل وحدة الإنارة", (m) => `${m.brand} ${m.model} (${m.attrs?.lumens ?? "?"} lm)`, { error: errorOf("lightKey") })}
            {choice("mounting", "Mounting", "التثبيت")}
            {number("mountingHeightM", "Mounting height (m)", "ارتفاع التركيب (م)", { placeholder: String(result.mountingHeightM ?? translate("From the light model", "من موديل الوحدة")) })}
            {!areaGrid && number("poleSpacingM", "Pole spacing (m)", "المسافة بين الأعمدة (م)", { placeholder: String(result.poleSpacingM ?? translate("Middle of the model's range", "منتصف نطاق الموديل")) })}
            {choice("colourTempK", "Light colour", "لون الإضاءة")}
            {newPole && itemSelect(poles, poleValue, "poleKey", "Pole", "العمود", (m) => `${m.brand} ${m.model}${m.attrs?.heightM ? ` (${m.attrs.heightM} m)` : ""}`, { clearable: true })}
            {newPole && choice("poleType", "Pole type and coating", "نوع العمود والطلاء")}
            {number("armLengthM", "Arm length (m, optional)", "طول الذراع (م، اختياري)")}
            {number("tiltDeg", "Tilt (degrees, optional)", "زاوية الميل (درجة، اختياري)", { max: 90, description: translate("The panel must face south. If the road does not allow it, choose split type.", "يجب أن يواجه اللوح الجنوب. إذا لم يسمح الطريق بذلك فاختر النوع المنفصل.") })}
            {newPole && tick("bracketIncluded", "Bracket included with the pole", "الذراع مشمول مع العمود")}
          </div>
        </SectionCard>

        <SectionCard title={translate("Operation and Energy", "التشغيل والطاقة")}>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {number("hoursFull", "Hours at full power", "ساعات القدرة الكاملة", { max: 14, description: toConfirm })}
            {number("hoursDimmed", "Hours dimmed", "ساعات الإضاءة الخافتة", { max: 14, description: toConfirm })}
            {number("dimmedPct", "Dimmed level (%)", "مستوى الخفت (%)", { min: 10, max: 100, description: toConfirm })}
            {number("autonomyNights", "Autonomy (nights)", "الاستقلالية (ليالٍ)", { min: 1, max: 7, allowDecimal: false })}
            {number("sunKwhM2", "Worst-month sun (kWh/m²/day)", "إشعاع أسوأ شهر (ك.و.س/م²/يوم)", {
              max: 8,
              placeholder: String(result.sunKwhM2 ?? translate("By region", "حسب المنطقة")),
              description: result.sunEntered === false ? translate("Regional value not entered", "القيمة الإقليمية غير مدخلة") : undefined,
            })}
          </div>
        </SectionCard>

        <SectionCard title={translate("Site Works", "أعمال الموقع")}>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {newPole && choice("foundationType", "Foundation type", "نوع القاعدة")}
            {newPole && choice("soil", "Soil", "التربة")}
            {choice("buried", "Buried cables or pipes", "كابلات أو مواسير مدفونة")}
            {choice("surfaceType", "Surface to repair", "السطح المطلوب إصلاحه")}
            {get("surfaceType") !== "none" && number("surfaceM2", "Surface area (m²)", "مساحة السطح (م²)")}
            {tick("liftingAccess", "Lifting access", "يوجد وصول لمعدة الرفع")}
            {tick("shading", "Shading on the poles", "يوجد ظل على الأعمدة")}
            {newPole && tick("highGroundwater", "High groundwater", "منسوب مياه جوفية مرتفع")}
          </div>
          <Checkbox.Group label={translate("Extras", "إضافات")} value={extras} onChange={(v) => set("extras", v)}>
            <div className="mt-1 flex flex-wrap gap-3">
              {EXTRA_CHOICES.map(([value, en, ar]) => (
                <Checkbox key={value} value={value} label={translate(en, ar)} />
              ))}
            </div>
          </Checkbox.Group>
          {fileInput(translate("Layout and photos", "المخطط والصور"), (p) => upload(p, (s) => set("files", [...files, ...s])), files.map((f) => f.name).join(", "))}
        </SectionCard>

        <SectionCard title={translate("Ground and Climate", "الأرض والمناخ")}>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {number("seaDistanceKm", "Distance to the sea (km)", "المسافة من البحر (كم)")}
            {number("windKmh", "Design wind speed (km/h)", "سرعة الرياح التصميمية (كم/س)")}
            {number("hottestAirC", "Hottest air temperature (°C)", "أعلى درجة حرارة للهواء (°م)", { description: toConfirm, min: -20 })}
            {choice("dust", "Dust", "الأتربة")}
          </div>
          {newPole && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {number("foundationLengthM", "Foundation length (m)", "طول القاعدة (م)", { placeholder: translate("From the height table", "من جدول الارتفاع") })}
              {number("foundationWidthM", "Foundation width (m)", "عرض القاعدة (م)", { placeholder: translate("From the height table", "من جدول الارتفاع") })}
              {number("foundationDepthM", "Foundation depth (m)", "عمق القاعدة (م)", { placeholder: translate("From the height table", "من جدول الارتفاع") })}
            </div>
          )}
        </SectionCard>

        <SectionCard title={translate("Access, Distance and Labour", "الوصول والمسافة والعمالة")}>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {number("distanceKm", "Distance from our store (km)", "المسافة من المخزن (كم)", { placeholder: translate("From region", "من المنطقة") })}
            {choice("workingLimits", "Working limits", "قيود العمل")}
            {tick("hasPower", "Power on site", "توجد كهرباء بالموقع")}
            {tick("hasWater", "Water on site", "توجد مياه بالموقع")}
            {tick("hasStore", "Store on site", "يوجد مخزن بالموقع")}
            {tick("priceDelivered", "Supplier price is delivered", "سعر المورد يشمل التوصيل")}
            {number("supplierCount", "Suppliers delivering", "عدد الموردين", { min: 1, allowDecimal: false, placeholder: "1" })}
            {number("sparePct", "Spare lights or batteries (%)", "وحدات أو بطاريات احتياطية (%)", { max: 100 })}
          </div>
        </SectionCard>

        <SectionCard title={translate("Service and Scope", "الخدمة ونطاق العمل")}>
          {tick("offerOm", "Offer O&M", "تقديم عقد تشغيل وصيانة")}
          {get("offerOm") === true && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {number("omYears", "O&M years", "سنوات التشغيل والصيانة", { min: 1, max: 5, allowDecimal: false })}
              {number("visitsPerYear", "Service visits a year", "زيارات الخدمة سنوياً", { min: 1, max: 12, allowDecimal: false })}
              {number("repairHours", "Repair time promised (hours)", "مدة الإصلاح الموعودة (ساعة)")}
              {number("batteryLifeYears", "Battery life for the reserve (years)", "عمر البطارية لحساب الاحتياطي (سنة)", { min: 5, max: 10 })}
              {tick("batteryReserve", "Include a battery reserve", "إضافة احتياطي البطاريات")}
            </div>
          )}
          <div>
            <div className="mb-1 text-sm font-medium">{translate("Who does what", "توزيع المسؤوليات")}</div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {DUTY_CHOICES.map(([duty, en, ar]) => (
                <Select
                  key={duty}
                  label={translate(en, ar)}
                  data={[{ value: "reservia", label: translate("Reservia", "ريزرفيا") }, { value: "client", label: translate("Client", "العميل") }]}
                  value={duties[duty] || "reservia"}
                  onChange={(v) => v && set("responsibilities", { ...duties, [duty]: v })}
                  allowDeselect={false}
                />
              ))}
            </div>
          </div>
        </SectionCard>

        {warnings.length > 0 && (
          <SectionCard title={translate("Warnings (they never block)", "تنبيهات (لا تمنع الحفظ)")}>
            {warnings.map((w) => {
              const before = storedWarnings.find((s) => s.code === w.code);
              return (
                <Alert key={w.code} color="orange" variant="light">
                  <div className="text-sm">{translate(w.message, warningAr(w.code, w.message, result))}</div>
                  {w.needsReason !== false && (
                    <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-end">
                      <TextInput
                        className="flex-1"
                        aria-label={translate("Reason for the approver", "السبب للمعتمد")}
                        placeholder={translate("Reason for the approver", "السبب للمعتمد")}
                        value={reasons[w.code] ?? before?.reason ?? ""}
                        onChange={(e) => {
                          const { value } = e.currentTarget;
                          setReasons((r) => ({ ...r, [w.code]: value }));
                        }}
                        maxLength={500}
                      />
                      {revision && before && reasons[w.code]?.trim() && (
                        <Button
                          variant="light"
                          onClick={() =>
                            handleRequest(language, setLoading, setError, async () => {
                              await saveReason(revision._id, w.code, reasons[w.code].trim());
                              onSaved();
                            })
                          }
                        >
                          {translate("Save reason", "حفظ السبب")}
                        </Button>
                      )}
                    </div>
                  )}
                </Alert>
              );
            })}
          </SectionCard>
        )}
      </fieldset>

      <LightingResults result={result} lines={(!readOnly && preview?.lines) || []} om={(!readOnly && preview?.om) || null} />

      <ErrorWithItemLinks error={previewError || error} />
      {!readOnly &&
        (scopeKey && !revision ? (
          <p className="text-sm text-gray-500">{translate("Calculate the main scope first, then add lighting.", "احسب النطاق الرئيسي أولاً ثم أضف الإنارة.")}</p>
        ) : (
          <Button onClick={() => save()} loading={loading} disabled={uploading} color="teal" className="self-start">
            {revision ? translate("Recalculate", "إعادة الحساب") : translate("Calculate & Create Revision", "حساب وإنشاء النسخة")}
          </Button>
        ))}
      {pairs && <BoqClashDialog pairs={pairs} onResolve={(decisions: LineDecisions) => save(decisions)} onCancel={() => setPairs(null)} />}
    </div>
  );
}
