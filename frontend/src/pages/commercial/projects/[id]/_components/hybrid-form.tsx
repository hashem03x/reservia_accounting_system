import { useEffect, useState } from "react";
import ErrorWithItemLinks from "@/pages/commercial/_shared/ErrorWithItemLinks";
import { ActionIcon, Alert, Badge, Button, NumberInput, Select, Table, TextInput } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { formatAmount } from "@/utils/helpers/format-amount";
import useDataHandler from "@/hooks/useDataHandler";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import handleRequest from "@/utils/helpers/handle-request";
import { useClashDecisions } from "../../../_shared/useClashDecisions";
import { notifyRecalculated, newRequestId } from "../../../_shared/recalcNotice";
import usePricingAccess from "../../../_shared/usePricingAccess";
import { withoutPriceInputs } from "../../../_shared/dealEnginePermissions";
import SectionCard from "@/components/ui/section-card";
import { outlineIcons, solidIcons } from "@/components/icons";
import { CommercialProject, CommercialRevision, MaterialItem } from "@/types/commercial";
import useMaterialOptions from "../../../_shared/useMaterialOptions";
import { materialSelectOptions, withSavedOption, SAVED_PREFIX } from "../../../_shared/selectOptions";

type BosLine = { component: string; unit: string; qty: number | ""; unitPrice: number | "" };

const STRUCTURE_TYPES = ["Rooftop", "Ground Mounted", "Hangar Roof"];
const SITE_TYPES = ["Commercial site", "Remote camp"];
const DATA_SOURCES = ["Bills", "Diesel records", "Load log"];
const BACKUP_DEFAULT: Record<string, number> = { "Commercial site": 4, "Remote camp": 12 };

type HybridSizing = {
  ruleSetVersion: number;
  backupHours: { used: number; default: number; overridden: boolean; overrideReason: string | null };
  dod: { pctUsed: number; fromBatteryData: boolean; default: number };
  battery: { usableKwh: number; nameplateKwh: number; powerCheckOk: boolean | null };
  inverter: { minKw: number };
  pv: { daytimeKwh: number; dailyTargetKwh: number; requiredKwpBeforeAreaCap: number; achievableKwp: number; fitsArea: boolean; areaShortfallKwp: number; requiredAreaM2: number | null; hybridPvKwp: number; onGridPvKwp: number; dcAcRatio: number | null };
  generatorRetained: boolean;
};
type SelectedComponent = {
  key: string; brand?: string; model?: string; qty: number; unitPrice?: number; totalCost?: number;
  selectionMethod?: "manual" | "auto"; supplierCode?: string | null; supplierName?: string | null;
  ratedKw?: number; totalKw?: number; minKwRequired?: number;
  voltageV?: number; capacityAh?: number; totalKwh?: number; nameplateKwhRequired?: number; dodPctUsed?: number; dodFromBatteryData?: boolean;
};
type HybridFeasibility = {
  type: "hybrid"; status: "PASS" | "PASS WITH FLAG" | "FAIL";
  reasons: { rule: string; level: "FAIL" | "FLAG"; text: string }[];
  payback: { years: number | null; annualSavings: number; reason: string | null; marketBenchmark: { meanYears: number; minYears: number; maxYears: number } | null };
  capexInclVat: number | null;
};

// Hybrid engineering input (30 Nov 2026, A2; sized since 6 Dec 2026 by the approved Hybrid Sizing and
// Feasibility Rules, rule-set version 1 - services/commercial/hybridSizingEngine.js). The engineer
// picks WHICH hybrid inverter, lithium battery and (optionally) PV module MODEL from the Price Book;
// the backend computes the QUANTITY of each from the engineering inputs below - never typed. The rest
// of the BOQ (PV cable, mounting, MC4, AC breaker / cable / tray / board, earthing, accessories,
// installation, transport, site personnel) is still derived with the existing On-Grid/Off-Grid rules.
// A missing price is never taken as 0. The generator is always kept in the design.
export default function HybridForm({ project, revision, onSaved }: { project: CommercialProject; revision: CommercialRevision | null; onSaved: () => void }) {
  const { translate, language } = useLanguage();
  // Balance-of-system unit costs: shown to cost roles, set only by cost editors (Technical, MD) - the same
  // confidentiality split as the Off-Grid rates (backend dealEnginePermissions.js COST_INPUT_KEYS).
  const { canSeeCosts: showMoney, canEditCosts, canSeePricing } = usePricingAccess();
  const input = (revision?.engineeringInput || {}) as Record<string, unknown>;
  const inverters = useMaterialOptions("Hybrid Inverter");
  const batteries = useMaterialOptions("Lithium Batteries");
  const pvModules = useMaterialOptions("PV Modules");

  const [hybridInverterKey, setHybridInverterKey] = useState<string>((input.hybridInverterKey as string) || "");
  const [batteryKey, setBatteryKey] = useState<string>((input.batteryKey as string) || "");
  const [pvModuleKey, setPvModuleKey] = useState<string>((input.pvModuleKey as string) || "");
  // Mandatory sizing inputs (Hybrid Sizing and Feasibility Rules, section 13) - missing any of these
  // blocks the calculation with a message naming the exact field.
  const [dailyEnergyKwh, setDailyEnergyKwh] = useState<number | "">((input.dailyEnergyKwh as number) || "");
  const [peakLoadKw, setPeakLoadKw] = useState<number | "">((input.peakLoadKw as number) || "");
  const [dataSource, setDataSource] = useState<string>((input.dataSource as string) || "");
  const [criticalLoadKw, setCriticalLoadKw] = useState<number | "">((input.criticalLoadKw as number) || "");
  const [nightSharePct, setNightSharePct] = useState<number | "">((input.nightSharePct as number) ?? "");
  const [siteType, setSiteType] = useState<string>((input.siteType as string) || "");
  const [dieselPriceEgpPerLitre, setDieselPriceEgpPerLitre] = useState<number | "">((input.dieselPriceEgpPerLitre as number) || "");
  const [generatorLitresPerKwh, setGeneratorLitresPerKwh] = useState<number | "">((input.generatorLitresPerKwh as number) || "");
  const [generatorSizeKva, setGeneratorSizeKva] = useState<number | "">((input.generatorSizeKva as number) || "");
  const [availableAreaM2, setAvailableAreaM2] = useState<number | "">((input.availableAreaM2 as number) || "");
  // Backup hours override (section 14.A): blank = use the site-type default; an override needs a reason.
  const [backupHours, setBackupHours] = useState<number | "">((input.backupHours as number) || "");
  const [backupHoursOverrideReason, setBackupHoursOverrideReason] = useState<string>((input.backupHoursOverrideReason as string) || "");
  const defaultBackup = siteType ? BACKUP_DEFAULT[siteType] : null;
  const backupOverridden = backupHours !== "" && defaultBackup != null && Number(backupHours) !== defaultBackup;
  // Balance-of-system inputs (each optional: without it the line it drives is listed on the BOQ tab instead).
  const [structureType, setStructureType] = useState<string>((input.structureType as string) || "");
  const [modulesPerString, setModulesPerString] = useState<number | "">((input.modulesPerString as number) || "");
  const [acPhases, setAcPhases] = useState<string>(input.acPhases ? String(input.acPhases) : "");
  const [acLengthM, setAcLengthM] = useState<number | "">((input.acLengthM as number) || "");
  const [siteCrew, setSiteCrew] = useState<number | "">((input.siteCrew as number) || "");
  const [siteDays, setSiteDays] = useState<number | "">((input.siteDays as number) || "");
  // Off-Grid BOQ item "DC Protection / Combiner" (one set at this price, as Off-Grid prices it). A new
  // revision starts at the Off-Grid default 2,500; a stored one keeps its value (blank = listed on the BOQ tab).
  const [dcProtectionPrice, setDcProtectionPrice] = useState<number | "">(revision ? ((input.dcProtectionPrice as number) || "") : ((input.dcProtectionPrice as number) || 2500));
  const [bos, setBos] = useState<BosLine[]>(((input.balanceOfSystem as BosLine[]) || []).map((l) => ({ component: l.component || "", unit: l.unit || "lot", qty: l.qty ?? "", unitPrice: l.unitPrice ?? "" })));

  const { privateRequest, loading, setLoading, error, setError } = useDataHandler<null>({ initialData: null });
  const [requestId] = useState(newRequestId);
  const decideClashes = useClashDecisions();

  const updateBos = (i: number, field: keyof BosLine, value: string | number | "") => setBos((prev) => prev.map((l, idx) => (idx === i ? { ...l, [field]: value } : l)));

  function handleSubmit() {
    handleRequest(language, setLoading, setError, async () => {
      // Hybrid Deal Engine completion (6 Dec 2026): the inverter/battery MODEL is now optional - a
      // blank selection lets the backend automatically pick the cheapest technically valid
      // configuration from the Price Book (services/commercial/boqService.js#resolveBatteryPick /
      // resolveInverterPick). Only the mandatory ENGINEERING inputs below are still required.
      // Mandatory sizing inputs (section 13) - checked here too so the engineer sees a clear message
      // before submitting; the backend enforces the same rule regardless.
      const required: [string, number | "" | string][] = [
        [translate("Daily energy use (kWh)", "استهلاك الطاقة اليومي (كيلوواط ساعة)"), dailyEnergyKwh],
        [translate("Peak load (kW)", "الحمل الأقصى (كيلوواط)"), peakLoadKw],
        [translate("Source of daily energy and load data", "مصدر بيانات الطاقة والحمل اليومي"), dataSource],
        [translate("Critical load (kW)", "الحمل الحرج (كيلوواط)"), criticalLoadKw],
        [translate("Night share of load (%)", "نسبة الحمل الليلي (%)"), nightSharePct],
        [translate("Site type", "نوع الموقع"), siteType],
        [translate("Diesel price per litre", "سعر لتر الديزل"), dieselPriceEgpPerLitre],
        [translate("Generator litres per kWh", "لترات المولد لكل كيلوواط ساعة"), generatorLitresPerKwh],
        [translate("Generator size (kVA)", "سعة المولد (كيلو فولت أمبير)"), generatorSizeKva],
        [translate("Available roof or ground area (m2)", "المساحة المتاحة للأسطح أو الأرض (م2)"), availableAreaM2],
      ];
      const missing = required.find(([, v]) => v === "" || v == null);
      if (missing) throw new Error(translate(`${missing[0]} is required.`, `${missing[0]} مطلوب.`));
      if (backupOverridden && !backupHoursOverrideReason.trim()) {
        throw new Error(translate("Backup hours were overridden from the site-type default - give a reason.", "تم تغيير ساعات النسخ الاحتياطي عن القيمة الافتراضية لنوع الموقع - اذكر السبب."));
      }
      if ((siteCrew === "") !== (siteDays === "")) throw new Error(translate("Enter both crew size and days on site, or neither.", "أدخل عدد الطاقم وعدد الأيام معاً أو اتركهما فارغين."));
      const engineeringInput: Record<string, unknown> = {
        hybridInverterKey: hybridInverterKey || null, batteryKey: batteryKey || null, pvModuleKey: pvModuleKey || null,
        dailyEnergyKwh: Number(dailyEnergyKwh), peakLoadKw: Number(peakLoadKw), dataSource, criticalLoadKw: Number(criticalLoadKw),
        nightSharePct: Number(nightSharePct), siteType, dieselPriceEgpPerLitre: Number(dieselPriceEgpPerLitre),
        generatorLitresPerKwh: Number(generatorLitresPerKwh), generatorSizeKva: Number(generatorSizeKva), availableAreaM2: Number(availableAreaM2),
        ...(backupHours !== "" ? { backupHours: Number(backupHours), backupHoursOverrideReason: backupOverridden ? backupHoursOverrideReason.trim() : undefined } : {}),
        // Only the balance-of-system inputs actually given (a stored revision without them is sent unchanged).
        ...(structureType ? { structureType } : {}),
        ...(Number(modulesPerString) > 0 ? { modulesPerString: Number(modulesPerString) } : {}),
        ...(acPhases ? { acPhases: Number(acPhases) } : {}),
        ...(Number(acLengthM) > 0 ? { acLengthM: Number(acLengthM) } : {}),
        ...(Number(siteCrew) > 0 && Number(siteDays) > 0 ? { siteCrew: Number(siteCrew), siteDays: Number(siteDays) } : {}),
        ...(Number(dcProtectionPrice) > 0 ? { dcProtectionPrice: Number(dcProtectionPrice) } : {}),
        balanceOfSystem: bos.filter((l) => l.component.trim()).map((l) => ({ component: l.component.trim(), unit: l.unit || "lot", qty: Number(l.qty), unitPrice: Number(l.unitPrice) })),
      };
      const url = revision ? `commercial/revisions/${revision._id}` : `commercial/revisions/project/${project._id}`;
      const sent = withoutPriceInputs(engineeringInput, !revision, { costs: canEditCosts, selling: canSeePricing });
      // B-17: typed lines of the same section are settled with the user before the engineering revision is created.
      const lineDecisions = revision ? [] : await decideClashes(sent);
      if (!lineDecisions) return;
      const res = await privateRequest({ url, method: revision ? "PATCH" : "POST", data: revision ? { engineeringInput: sent } : { engineeringInput: sent, requestId, ...(lineDecisions.length ? { lineDecisions } : {}) }, language });
      notifyRecalculated({ language, translate, response: res, currency: project.currency });
      onSaved();
    });
  }

  return (
    <div className="flex flex-col gap-4" data-testid="hybrid-form">
      <Alert color="blue" variant="light">
        {translate(
          "Sized by the approved Hybrid Sizing and Feasibility Rules (6 Dec 2026, rule-set version 1). Pick WHICH hybrid inverter, lithium battery and PV module model from the Price Book - their quantities are computed automatically from the engineering inputs below, never typed. The rest of the BOQ (PV cable, mounting, MC4, AC breaker/cable, cable tray, distribution board, earthing, accessories, installation, transport, site personnel) is still derived from your selections with the existing rules. The generator is always kept in the design. Add any other item with 'Add BOQ line' on the BOQ tab.",
          "يتم التصميم حسب قواعد التصميم والجدوى المعتمدة للأنظمة الهجينة (6 ديسمبر 2026، الإصدار 1). اختر طراز العاكس الهجين وبطارية الليثيوم ولوح الطاقة من قائمة الأسعار - تُحسب الكميات تلقائياً من مدخلات الهندسة أدناه، ولا تُدخل يدوياً. باقي بنود جدول الكميات (كابلات الألواح والهياكل وموصلات MC4 وقاطع وكابل التيار المتردد ومجرى الكابلات ولوحة التوزيع والتأريض والملحقات والتركيب والنقل وبدل الطاقم) تُستمد من اختياراتك بالقواعد الحالية. يبقى المولد دائماً في التصميم. أضف أي بند آخر من 'إضافة بند' في تبويب جدول الكميات."
        )}
      </Alert>

      <SectionCard title={translate("Mandatory Engineering Inputs", "مدخلات الهندسة الإلزامية")}>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3" data-testid="hybrid-sizing-inputs">
          <NumberInput label={translate("Daily energy use (kWh)", "استهلاك الطاقة اليومي (كيلوواط ساعة)")} value={dailyEnergyKwh} onChange={(v) => setDailyEnergyKwh(v === "" ? "" : Number(v))} min={0} required />
          <NumberInput label={translate("Peak load (kW)", "الحمل الأقصى (كيلوواط)")} value={peakLoadKw} onChange={(v) => setPeakLoadKw(v === "" ? "" : Number(v))} min={0} required />
          <Select label={translate("Data source", "مصدر البيانات")} data={DATA_SOURCES} value={dataSource || null} onChange={(v) => setDataSource(v || "")} placeholder={translate("Choose", "اختر")} required />
          <NumberInput label={translate("Critical load (kW)", "الحمل الحرج (كيلوواط)")} value={criticalLoadKw} onChange={(v) => setCriticalLoadKw(v === "" ? "" : Number(v))} min={0} required />
          <NumberInput label={translate("Night share of load (%)", "نسبة الحمل الليلي (%)")} value={nightSharePct} onChange={(v) => setNightSharePct(v === "" ? "" : Number(v))} min={0} max={100} required />
          <Select label={translate("Site type", "نوع الموقع")} data={SITE_TYPES} value={siteType || null} onChange={(v) => setSiteType(v || "")} placeholder={translate("Choose", "اختر")} required />
          <NumberInput label={translate("Diesel price per litre", "سعر لتر الديزل")} value={dieselPriceEgpPerLitre} onChange={(v) => setDieselPriceEgpPerLitre(v === "" ? "" : Number(v))} min={0} required />
          <NumberInput label={translate("Generator litres per kWh", "لترات المولد لكل كيلوواط ساعة")} value={generatorLitresPerKwh} onChange={(v) => setGeneratorLitresPerKwh(v === "" ? "" : Number(v))} min={0} required />
          <NumberInput label={translate("Generator size (kVA)", "سعة المولد (كيلو فولت أمبير)")} value={generatorSizeKva} onChange={(v) => setGeneratorSizeKva(v === "" ? "" : Number(v))} min={0} required />
          <NumberInput label={translate("Available roof/ground area (m2)", "المساحة المتاحة (م2)")} value={availableAreaM2} onChange={(v) => setAvailableAreaM2(v === "" ? "" : Number(v))} min={0} required />
          <NumberInput
            label={translate("Backup hours (optional override)", "ساعات النسخ الاحتياطي (تغيير اختياري)")}
            description={defaultBackup != null ? translate(`Default for ${siteType}: ${defaultBackup}h`, `الافتراضي لـ ${siteType}: ${defaultBackup} ساعة`) : undefined}
            value={backupHours}
            onChange={(v) => setBackupHours(v === "" ? "" : Number(v))}
            min={0}
          />
          {backupOverridden && (
            <TextInput
              label={translate("Reason for the backup-hours override", "سبب تغيير ساعات النسخ الاحتياطي")}
              value={backupHoursOverrideReason}
              onChange={(e) => setBackupHoursOverrideReason(e.currentTarget.value)}
              required
              data-testid="hybrid-backup-override-reason"
            />
          )}
        </div>
      </SectionCard>

      <SectionCard title={translate("Hybrid Inverter, Battery and PV model (Price Book)", "طراز العاكس الهجين والبطارية واللوح (قائمة الأسعار)")}>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <PriceBookSelect
            label={translate("Hybrid inverter (optional - pin a model, or leave blank to auto-select the cheapest valid one)", "العاكس الهجين (اختياري - حدد طرازاً أو اتركه فارغاً للاختيار التلقائي الأرخص والصالح)")}
            items={inverters} value={hybridInverterKey} onChange={setHybridInverterKey} spec={(i) => (i.attrs?.ratedKw ?? i.n1 ? `${i.attrs?.ratedKw ?? i.n1} kW` : i.spec || "")} clearable
          />
          <PriceBookSelect
            label={translate("Lithium battery (optional - pin a model, or leave blank to auto-select the cheapest valid one)", "بطارية الليثيوم (اختياري - حدد طرازاً أو اتركه فارغاً للاختيار التلقائي الأرخص والصالح)")}
            items={batteries} value={batteryKey} onChange={setBatteryKey} spec={(i) => `${i.attrs?.voltageV ?? i.n1 ?? ""} V / ${i.attrs?.capacityAh ?? i.n2 ?? ""} Ah`} clearable
          />
          <PriceBookSelect label={translate("PV module (optional)", "اللوح الشمسي (اختياري)")} items={pvModules} value={pvModuleKey} onChange={setPvModuleKey} spec={(i) => `${i.attrs?.pmaxW ?? i.n1 ?? ""} W`} clearable />
        </div>
        <p className="mt-2 text-xs text-gray-500">
          {translate(
            "Quantities are always computed automatically. Without a pinned inverter/battery model, the system selects the cheapest technically valid configuration from the Price Book on its own - see Automatic Selection and Sizing Results below once calculated.",
            "تُحسب الكميات دائماً تلقائياً. بدون تحديد طراز للعاكس أو البطارية، يختار النظام تلقائياً أرخص تركيبة صالحة تقنياً من قائمة الأسعار - انظر الاختيار التلقائي ونتائج التصميم أدناه بعد الحساب."
          )}
        </p>
      </SectionCard>

      {revision?.engineeringResult?.battery && revision?.engineeringResult?.inverter ? (
        <AutomaticSelectionCard battery={revision.engineeringResult.battery as SelectedComponent} inverter={revision.engineeringResult.inverter as SelectedComponent} currency={project.currency} />
      ) : null}
      {revision?.engineeringResult?.hybridSizing ? <HybridSizingResults sizing={revision.engineeringResult.hybridSizing as HybridSizing} /> : null}
      {revision?.feasibility && (revision.feasibility as HybridFeasibility).type === "hybrid" ? <HybridFeasibilityCard feasibility={revision.feasibility as HybridFeasibility} currency={project.currency} /> : null}
      <HybridProjectRulesPanel projectId={project._id} />

      <SectionCard title={translate("Balance of System Inputs", "مدخلات مكونات النظام")}>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3" data-testid="hybrid-bos-inputs">
          <Select label={translate("Mounting structure", "نظام التثبيت")} data={STRUCTURE_TYPES} value={structureType || null} onChange={(v) => setStructureType(v || "")} clearable disabled={!pvModuleKey} placeholder={translate("Choose", "اختر")} />
          <NumberInput label={translate("Modules per string", "عدد الألواح لكل سلسلة")} value={modulesPerString} onChange={(v) => setModulesPerString(v === "" ? "" : Number(v))} min={1} allowDecimal={false} disabled={!pvModuleKey} />
          <Select
            label={translate("Inverter AC output", "خرج العاكس")}
            data={[
              { value: "3", label: translate("Three-phase (400 V)", "ثلاثي الطور (400 فولت)") },
              { value: "1", label: translate("Single-phase (230 V)", "أحادي الطور (230 فولت)") },
            ]}
            value={acPhases || null}
            onChange={(v) => setAcPhases(v || "")}
            clearable
            placeholder={translate("Choose", "اختر")}
          />
          <NumberInput label={translate("AC cable route length (m)", "طول مسار كابل التيار المتردد (م)")} value={acLengthM} onChange={(v) => setAcLengthM(v === "" ? "" : Number(v))} min={1} />
          <NumberInput label={translate("Crew size", "عدد الطاقم")} value={siteCrew} onChange={(v) => setSiteCrew(v === "" ? "" : Number(v))} min={0} allowDecimal={false} />
          <NumberInput label={translate("Days on site", "أيام العمل بالموقع")} value={siteDays} onChange={(v) => setSiteDays(v === "" ? "" : Number(v))} min={0} allowDecimal={false} />
          {showMoney && (
            <NumberInput
              label={translate("DC protection / combiner price (one set)", "سعر الحماية / المجمّع للتيار المستمر (مجموعة واحدة)")}
              description={translate("Off-Grid BOQ item", "بند من جدول كميات الأنظمة المنفصلة")}
              value={dcProtectionPrice}
              onChange={(v) => setDcProtectionPrice(v === "" ? "" : Number(v))}
              min={0}
              disabled={!canEditCosts}
              data-testid="hybrid-dc-protection-price"
            />
          )}
        </div>
        <p className="mt-2 text-xs text-gray-500">
          {translate(
            "Each input drives its BOQ lines; a line whose input is missing is listed on the BOQ tab to complete instead. Single-phase inverters: the AC cable and breaker are entered on the BOQ tab (the tables cover three-phase circuits only).",
            "كل مدخل يحدد بنوده في جدول الكميات؛ والبند الذي ينقصه مدخله يُدرج في تبويب جدول الكميات لإكماله. العواكس أحادية الطور: يُدخل كابل وقاطع التيار المتردد في تبويب جدول الكميات (الجداول تغطي الدوائر ثلاثية الطور فقط)."
          )}
        </p>
      </SectionCard>

      <SectionCard
        title={translate("Additional Lines (entered by the engineer)", "بنود إضافية (يدخلها المهندس)")}
        action={
          canEditCosts ? (
            <Button size="xs" variant="light" leftSection={<solidIcons.Plus />} onClick={() => setBos((prev) => [...prev, { component: "", unit: "lot", qty: 1, unitPrice: "" }])}>
              {translate("Add line", "إضافة بند")}
            </Button>
          ) : null
        }
      >
        {bos.length === 0 ? (
          <p className="text-sm text-gray-500">{translate("No additional lines. A line named like an automatic one (e.g. Installation & Testing) replaces it.", "لا توجد بنود إضافية. البند المسمى مثل بند تلقائي (مثل Installation & Testing) يحل محله.")}</p>
        ) : (
          <Table>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{translate("Description", "الوصف")}</Table.Th>
                <Table.Th>{translate("Unit", "الوحدة")}</Table.Th>
                <Table.Th>{translate("Qty", "الكمية")}</Table.Th>
                {showMoney && <Table.Th>{translate("Unit cost", "تكلفة الوحدة")}</Table.Th>}
                <Table.Th />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {bos.map((l, i) => (
                <Table.Tr key={i}>
                  <Table.Td><TextInput size="xs" value={l.component} onChange={(e) => updateBos(i, "component", e.currentTarget.value)} disabled={!canEditCosts} /></Table.Td>
                  <Table.Td><TextInput size="xs" w={70} value={l.unit} onChange={(e) => updateBos(i, "unit", e.currentTarget.value)} disabled={!canEditCosts} /></Table.Td>
                  <Table.Td><NumberInput size="xs" w={90} value={l.qty} onChange={(v) => updateBos(i, "qty", v === "" ? "" : Number(v))} min={0} disabled={!canEditCosts} /></Table.Td>
                  {showMoney && <Table.Td><NumberInput size="xs" w={120} value={l.unitPrice} onChange={(v) => updateBos(i, "unitPrice", v === "" ? "" : Number(v))} min={0} disabled={!canEditCosts} /></Table.Td>}
                  <Table.Td>
                    {canEditCosts && (
                      <ActionIcon color="red" variant="subtle" onClick={() => setBos((prev) => prev.filter((_, idx) => idx !== i))}>
                        <outlineIcons.Trash />
                      </ActionIcon>
                    )}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )}
      </SectionCard>

      <ErrorWithItemLinks error={error} />
      <Button onClick={handleSubmit} loading={loading} color="teal" className="self-start">
        {revision ? translate("Recalculate", "إعادة الحساب") : translate("Calculate & Create Revision", "حساب وإنشاء النسخة")}
      </Button>
    </div>
  );
}

/**
 * Hybrid Deal Engine completion (6 Dec 2026) - what the backend actually selected for the battery
 * and the hybrid inverter: model, supplier, quantity, unit and total purchasing cost, the technical
 * spec that drove it, and WHY (manual pin vs. automatically the cheapest technically valid
 * configuration). Read-only - every figure comes straight from the saved revision.
 */
function AutomaticSelectionCard({ battery, inverter, currency }: { battery: SelectedComponent; inverter: SelectedComponent; currency: string }) {
  const { translate } = useLanguage();
  const why = (c: SelectedComponent) =>
    c.selectionMethod === "manual"
      ? translate("Pinned by the engineer on the engineering input form.", "حدده المهندس في نموذج مدخلات الهندسة.")
      : translate("Automatically selected - the cheapest technically valid configuration in the Price Book for this requirement.", "اختيار تلقائي - أرخص تركيبة صالحة تقنياً في قائمة الأسعار لهذا المطلب.");
  return (
    <SectionCard title={translate("Automatic Battery and Hybrid Inverter Selection", "الاختيار التلقائي للبطارية والعاكس الهجين")}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2" data-testid="hybrid-auto-selection">
        <div className="flex flex-col gap-1 rounded-md border border-gray-100 p-3" data-testid="hybrid-selected-battery">
          <div className="flex items-center justify-between">
            <span className="font-semibold">{translate("Lithium Battery", "بطارية الليثيوم")}</span>
            <Badge size="xs" color={battery.selectionMethod === "manual" ? "gray" : "teal"} variant="light">
              {battery.selectionMethod === "manual" ? translate("Pinned", "محدد يدوياً") : translate("Auto-selected", "اختيار تلقائي")}
            </Badge>
          </div>
          <div className="text-sm">{battery.brand} {battery.model}</div>
          {battery.supplierName && <div className="text-xs text-gray-500">{translate("Supplier", "المورد")}: {battery.supplierName}{battery.supplierCode ? ` (${battery.supplierCode})` : ""}</div>}
          <Stat label={translate("Quantity", "الكمية")} value={String(battery.qty)} />
          <div className="grid grid-cols-2 gap-2">
            <Stat label={translate("Unit price", "سعر الوحدة")} value={typeof battery.unitPrice === "number" ? formatAmount(battery.unitPrice, currency) : "-"} />
            <Stat label={translate("Total cost", "التكلفة الإجمالية")} value={typeof battery.totalCost === "number" ? formatAmount(battery.totalCost, currency) : "-"} />
          </div>
          <div className="text-xs text-gray-500">
            {battery.voltageV}V / {battery.capacityAh}Ah{typeof battery.totalKwh === "number" ? ` - ${translate("total", "الإجمالي")} ${battery.totalKwh} kWh` : ""}
            {typeof battery.nameplateKwhRequired === "number" ? ` (${translate("required", "المطلوب")} ${Math.round(battery.nameplateKwhRequired)} kWh, ${translate("DoD", "عمق التفريغ")} ${battery.dodPctUsed}%)` : ""}
          </div>
          <div className="text-[11px] text-gray-500">{why(battery)}</div>
        </div>
        <div className="flex flex-col gap-1 rounded-md border border-gray-100 p-3" data-testid="hybrid-selected-inverter">
          <div className="flex items-center justify-between">
            <span className="font-semibold">{translate("Hybrid Inverter", "العاكس الهجين")}</span>
            <Badge size="xs" color={inverter.selectionMethod === "manual" ? "gray" : "teal"} variant="light">
              {inverter.selectionMethod === "manual" ? translate("Pinned", "محدد يدوياً") : translate("Auto-selected", "اختيار تلقائي")}
            </Badge>
          </div>
          <div className="text-sm">{inverter.brand} {inverter.model}</div>
          {inverter.supplierName && <div className="text-xs text-gray-500">{translate("Supplier", "المورد")}: {inverter.supplierName}{inverter.supplierCode ? ` (${inverter.supplierCode})` : ""}</div>}
          <Stat label={translate("Quantity", "الكمية")} value={String(inverter.qty)} />
          <div className="grid grid-cols-2 gap-2">
            <Stat label={translate("Unit price", "سعر الوحدة")} value={typeof inverter.unitPrice === "number" ? formatAmount(inverter.unitPrice, currency) : "-"} />
            <Stat label={translate("Total cost", "التكلفة الإجمالية")} value={typeof inverter.totalCost === "number" ? formatAmount(inverter.totalCost, currency) : "-"} />
          </div>
          <div className="text-xs text-gray-500">
            {inverter.ratedKw} kW/{translate("unit", "وحدة")}{typeof inverter.totalKw === "number" ? ` - ${translate("combined", "الإجمالي")} ${inverter.totalKw} kW` : ""}
            {typeof inverter.minKwRequired === "number" ? ` (${translate("minimum required", "الحد الأدنى المطلوب")} ${inverter.minKwRequired.toFixed(1)} kW)` : ""}
          </div>
          <div className="text-[11px] text-gray-500">{why(inverter)}</div>
        </div>
      </div>
    </SectionCard>
  );
}

type HybridRules = {
  backupHoursCommercial: number; backupHoursRemoteCamp: number; defaultDodPct: number; inverterSizingFactor: number;
  maxDcAcRatio: number; dcAcRatioFlagCeiling: number; paybackPassYears: number; paybackFlagCeilingYears: number;
  marketBenchmarkMeanYears: number; marketBenchmarkMinYears: number; marketBenchmarkMaxYears: number;
};
const HYBRID_RULE_LABELS: Record<keyof HybridRules, [string, string]> = {
  backupHoursCommercial: ["Backup hours - commercial site", "ساعات النسخ الاحتياطي - موقع تجاري"],
  backupHoursRemoteCamp: ["Backup hours - remote camp", "ساعات النسخ الاحتياطي - مخيم بعيد"],
  defaultDodPct: ["Default battery DoD fallback (%)", "عمق التفريغ الافتراضي للبطارية (%)"],
  inverterSizingFactor: ["Hybrid inverter sizing multiplier", "معامل تحجيم العاكس الهجين"],
  maxDcAcRatio: ["Maximum hybrid inverter DC/AC ratio (PASS)", "أقصى نسبة DC/AC للعاكس الهجين (مقبول)"],
  dcAcRatioFlagCeiling: ["DC/AC ratio FAIL ceiling", "سقف نسبة DC/AC للرفض"],
  paybackPassYears: ["Simple payback PASS threshold (years)", "حد الاسترداد البسيط المقبول (سنوات)"],
  paybackFlagCeilingYears: ["Simple payback FAIL ceiling (years)", "سقف الاسترداد البسيط للرفض (سنوات)"],
  marketBenchmarkMeanYears: ["Market benchmark - mean (years)", "المعيار السوقي - المتوسط (سنوات)"],
  marketBenchmarkMinYears: ["Market benchmark - min (years)", "المعيار السوقي - الحد الأدنى (سنوات)"],
  marketBenchmarkMaxYears: ["Market benchmark - max (years)", "المعيار السوقي - الحد الأقصى (سنوات)"],
};
type ProjectHybridConfigView = {
  rules: HybridRules; global: HybridRules; globalVersion: number; canManage: boolean;
  scope: { projectVersion: number; overrides: string[]; updatedAt: string | null; updatedByName: string | null; note: string };
  overrides: { key: string; value: number; globalValue: number; at: string; byName: string | null }[];
};

/**
 * Hybrid Deal Engine completion (section 1) - project-specific Hybrid Sizing and Feasibility Rules:
 * global defaults, this project's own overrides (clearly distinguished), MD-only editing (the
 * backend re-enforces this regardless of what this UI allows), and the configuration version/audit
 * history. Fetches and saves through commercial/projects/:id/hybrid-config - never recomputes or
 * guesses a rule value itself.
 */
function HybridProjectRulesPanel({ projectId }: { projectId: string }) {
  const { translate } = useLanguage();
  const privateRequest = usePrivateRequest();
  const [view, setView] = useState<ProjectHybridConfigView | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<keyof HybridRules | null>(null);
  const [editValue, setEditValue] = useState<number | "">("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [history, setHistory] = useState<{ version: number; note: string; changedByName: string | null; createdAt: string }[] | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let canceled = false;
    privateRequest({ url: `commercial/projects/${projectId}/hybrid-config` })
      .then((res) => !canceled && setView(res.data as ProjectHybridConfigView))
      .catch((e: Error) => !canceled && setError(e.message || "Could not load the Hybrid rules."));
    return () => {
      canceled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, reload]);

  if (error) return <Alert color="red" variant="light">{error}</Alert>;
  if (!view) return null;

  const save = async (key: keyof HybridRules) => {
    if (editValue === "" || !Number.isFinite(Number(editValue))) return;
    if (!note.trim()) {
      setError(translate("Give a reason for this override.", "اذكر سبب هذا التغيير."));
      return;
    }
    setSaving(true);
    setError("");
    try {
      await privateRequest({ url: `commercial/projects/${projectId}/hybrid-config`, method: "PUT", data: { [key]: Number(editValue), note: note.trim() } });
      setEditing(null);
      setNote("");
      setReload((r) => r + 1);
    } catch (e) {
      setError((e as Error).message || "Could not save.");
    } finally {
      setSaving(false);
    }
  };
  const reset = async (key: keyof HybridRules) => {
    setSaving(true);
    try {
      await privateRequest({ url: `commercial/projects/${projectId}/hybrid-config/reset`, method: "POST", data: { ruleKeys: [key], note: "Reset to the global default" } });
      setReload((r) => r + 1);
    } catch (e) {
      setError((e as Error).message || "Could not reset.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <SectionCard
      title={translate("Project Hybrid Rules", "قواعد النظام الهجين للمشروع")}
      action={
        <Button
          size="xs"
          variant="subtle"
          onClick={() => {
            setShowHistory((s) => !s);
            if (!history) privateRequest({ url: `commercial/projects/${projectId}/hybrid-config/history` }).then((res) => setHistory(res.data as typeof history));
          }}
        >
          {translate(`Version ${view.scope.projectVersion || view.globalVersion} - History`, `الإصدار ${view.scope.projectVersion || view.globalVersion} - السجل`)}
        </Button>
      }
    >
      <div className="tablewrap" data-testid="hybrid-project-rules">
        <Table>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>{translate("Rule", "القاعدة")}</Table.Th>
              <Table.Th className="text-right">{translate("Global", "عام")}</Table.Th>
              <Table.Th className="text-right">{translate("Effective for this project", "الفعلي لهذا المشروع")}</Table.Th>
              <Table.Th />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {(Object.keys(HYBRID_RULE_LABELS) as (keyof HybridRules)[]).map((key) => {
              const overridden = view.scope.overrides.includes(key);
              const isEditing = editing === key;
              return (
                <Table.Tr key={key} data-testid={`hybrid-rule-${key}`}>
                  <Table.Td>{translate(...HYBRID_RULE_LABELS[key])}</Table.Td>
                  <Table.Td className="text-right tabular-nums">{view.global[key]}</Table.Td>
                  <Table.Td className="text-right tabular-nums">
                    {isEditing ? (
                      <NumberInput size="xs" w={100} value={editValue} onChange={(v) => setEditValue(v === "" ? "" : Number(v))} />
                    ) : (
                      <>
                        {view.rules[key]}
                        {overridden && (
                          <Badge size="xs" color="blue" variant="light" ml={6}>
                            {translate("Overridden", "مُعدَّل")}
                          </Badge>
                        )}
                      </>
                    )}
                  </Table.Td>
                  <Table.Td>
                    {view.canManage &&
                      (isEditing ? (
                        <div className="flex items-center gap-1">
                          <TextInput size="xs" placeholder={translate("Reason", "السبب")} value={note} onChange={(e) => setNote(e.currentTarget.value)} w={140} />
                          <Button size="xs" loading={saving} onClick={() => save(key)}>
                            {translate("Save", "حفظ")}
                          </Button>
                          <Button size="xs" variant="subtle" onClick={() => setEditing(null)} disabled={saving}>
                            {translate("Cancel", "إلغاء")}
                          </Button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1">
                          <Button
                            size="xs"
                            variant="light"
                            onClick={() => {
                              setEditing(key);
                              setEditValue(view.rules[key]);
                              setNote("");
                            }}
                          >
                            {translate("Edit", "تعديل")}
                          </Button>
                          {overridden && (
                            <Button size="xs" variant="subtle" color="gray" loading={saving} onClick={() => reset(key)}>
                              {translate("Reset", "إعادة")}
                            </Button>
                          )}
                        </div>
                      ))}
                  </Table.Td>
                </Table.Tr>
              );
            })}
          </Table.Tbody>
        </Table>
      </div>
      {showHistory && (
        <div className="mt-3 flex flex-col gap-1 text-xs text-gray-600" data-testid="hybrid-rules-history">
          {(history || []).length === 0 && <div>{translate("No changes yet.", "لا توجد تغييرات بعد.")}</div>}
          {(history || []).map((h) => (
            <div key={h.version}>
              v{h.version} - {h.changedByName || translate("Unknown", "غير معروف")} - {h.note} ({new Date(h.createdAt).toLocaleString()})
            </div>
          ))}
        </div>
      )}
    </SectionCard>
  );
}

/** A Price Book item picker (one option per key) showing brand, model, key spec and - for pricing roles - the unit price. */
function PriceBookSelect({ label, items, value, onChange, spec, required, clearable }: { label: string; items: MaterialItem[]; value: string; onChange: (v: string) => void; spec: (i: MaterialItem) => string; required?: boolean; clearable?: boolean }) {
  const { translate } = useLanguage();
  const options = materialSelectOptions(items, (i) => `${i.brand} ${i.model} - ${spec(i)}${typeof i.unitPrice === "number" ? ` - ${Math.round(i.unitPrice).toLocaleString("en-US")} ${i.currency}` : ""}`);
  const shown = value && items.length && !options.some((o) => o.value === value) ? SAVED_PREFIX + value : value || null;
  const data = withSavedOption(options, shown, (k) => `${k} (${translate("saved selection", "الاختيار المحفوظ")})`);
  return <Select label={label} searchable required={required} clearable={clearable} data={data} value={shown} onChange={(v) => onChange(v ? v.replace(SAVED_PREFIX, "") : "")} nothingFoundMessage="-" />;
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div>
      <div className="text-xs text-gray-500">{label}</div>
      <div className="text-lg font-semibold">{value}</div>
      {hint && <div className="text-[11px] text-gray-500">{hint}</div>}
    </div>
  );
}

/** Deal Engine Change: Hybrid Sizing and Feasibility Rules (6 Dec 2026) - the computed sizing numbers, read-only, straight from the backend (hybridSizingEngine.js). Nothing here is recomputed in React. */
function HybridSizingResults({ sizing }: { sizing: HybridSizing }) {
  const { translate } = useLanguage();
  return (
    <SectionCard title={translate("Sizing Results", "نتائج التصميم")}>
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4" data-testid="hybrid-sizing-results">
        <Stat label={translate("Backup hours used", "ساعات النسخ الاحتياطي المستخدمة")} value={`${sizing.backupHours.used} h`} hint={sizing.backupHours.overridden ? translate(`Overridden from the ${sizing.backupHours.default}h default`, `تم تغييرها عن الافتراضي ${sizing.backupHours.default} ساعة`) : translate("Site-type default", "القيمة الافتراضية لنوع الموقع")} />
        <Stat label={translate("Battery usable capacity", "السعة القابلة للاستخدام للبطارية")} value={`${sizing.battery.usableKwh} kWh`} />
        <Stat label={translate("Battery nameplate capacity", "السعة الاسمية للبطارية")} value={`${sizing.battery.nameplateKwh} kWh`} hint={`${translate("DoD", "عمق التفريغ")} ${sizing.dod.pctUsed}% (${sizing.dod.fromBatteryData ? translate("from battery data", "من بيانات البطارية") : translate("default", "افتراضي")})`} />
        <Stat label={translate("Minimum hybrid inverter", "أقل سعة للعاكس الهجين")} value={`${sizing.inverter.minKw} kW`} />
        <Stat label={translate("Daily PV energy target", "هدف طاقة الألواح اليومي")} value={`${sizing.pv.dailyTargetKwh} kWh`} />
        <Stat label={translate("PV capacity (before area cap)", "سعة الألواح (قبل حد المساحة)")} value={`${sizing.pv.requiredKwpBeforeAreaCap} kWp`} />
        <Stat
          label={translate("Achievable PV capacity", "سعة الألواح القابلة للتحقيق")}
          value={`${sizing.pv.achievableKwp} kWp`}
          hint={sizing.pv.fitsArea ? translate("Fits the available area", "تناسب المساحة المتاحة") : translate(`Short by ${sizing.pv.areaShortfallKwp} kWp - does not fit`, `ناقصة بمقدار ${sizing.pv.areaShortfallKwp} كيلوواط - لا تناسب`)}
        />
        <Stat label={translate("PV on hybrid inverter", "ألواح على العاكس الهجين")} value={`${sizing.pv.hybridPvKwp} kWp`} hint={sizing.pv.dcAcRatio != null ? `DC/AC ${sizing.pv.dcAcRatio.toFixed(2)}` : undefined} />
        {sizing.pv.onGridPvKwp > 0 && <Stat label={translate("PV on on-grid inverter (overflow)", "ألواح على عاكس الشبكة (الفائض)")} value={`${sizing.pv.onGridPvKwp} kWp`} />}
        <Stat label={translate("Generator", "المولد")} value={sizing.generatorRetained ? translate("Retained (backup)", "محتفظ به (احتياطي)") : "-"} />
      </div>
    </SectionCard>
  );
}

const STATUS_COLOR: Record<string, string> = { PASS: "teal", "PASS WITH FLAG": "yellow", FAIL: "red" };

/** The Hybrid feasibility card (section 17) - status, payback, DC/AC ratio, area fit, and every triggered reason (never just the first one). */
function HybridFeasibilityCard({ feasibility, currency }: { feasibility: HybridFeasibility; currency: string }) {
  const { translate } = useLanguage();
  return (
    <SectionCard title={translate("Feasibility", "الجدوى")}>
      <div className="flex flex-col gap-3" data-testid="hybrid-feasibility-card">
        <Badge size="lg" color={STATUS_COLOR[feasibility.status]} variant="light" data-testid="hybrid-feasibility-status">
          {feasibility.status}
        </Badge>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          <Stat
            label={translate("Simple payback", "فترة الاسترداد البسيطة")}
            value={feasibility.payback.years != null ? translate(`${feasibility.payback.years} years`, `${feasibility.payback.years} سنة`) : translate("Not available", "غير متاح")}
            hint={feasibility.payback.reason || undefined}
          />
          {feasibility.payback.marketBenchmark && (
            <Stat
              label={translate("Market benchmark (grid-tied)", "المعيار السوقي (متصل بالشبكة)")}
              value={translate(`~${feasibility.payback.marketBenchmark.meanYears} years`, `~${feasibility.payback.marketBenchmark.meanYears} سنة`)}
              hint={translate(`Range ${feasibility.payback.marketBenchmark.minYears}-${feasibility.payback.marketBenchmark.maxYears} years - a market figure, not this project's result`, `النطاق ${feasibility.payback.marketBenchmark.minYears}-${feasibility.payback.marketBenchmark.maxYears} سنة - رقم سوقي وليس نتيجة هذا المشروع`)}
            />
          )}
          {feasibility.capexInclVat != null && <Stat label={translate("CAPEX (incl. VAT)", "رأس المال (شامل الضريبة)")} value={formatAmount(feasibility.capexInclVat, currency)} />}
        </div>
        {feasibility.reasons.length > 0 && (
          <div className="flex flex-col gap-1" data-testid="hybrid-feasibility-reasons">
            {feasibility.reasons.map((r, i) => (
              <Alert key={i} color={r.level === "FAIL" ? "red" : "yellow"} variant="light" title={r.rule}>
                {r.text}
              </Alert>
            ))}
          </div>
        )}
      </div>
    </SectionCard>
  );
}
