import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { ActionIcon, Button, Menu, NumberInput, Select, Table, TextInput } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import useDocumentTitle from "@/hooks/useDocumentTitle";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import AdminLayoutBox from "@/components/ui/admin-layout-box";
import LoadingSection from "@/components/ui/sections/loading";
import ErrorSection from "@/components/ui/sections/error";
import SectionCard from "@/components/ui/section-card";
import ErrorAlert from "@/components/ui/error-alert";
import Modal from "@/components/ui/modal";
import { outlineIcons, solidIcons } from "@/components/icons";
import { SandboxComparisonRow, SandboxSimulation } from "@/types/commercial";
import { formatDate } from "@/utils/helpers/date-formaters";
import { categoryLabel } from "../../_shared/categoryLabel";

const egp = (n: number | null | undefined) => (n == null ? "-" : Math.round(n).toLocaleString("en-US"));
const pct = (n: number | null | undefined) => (n == null ? "-" : `${Math.round(n * 1000) / 10}%`);

// ----------------------------------------------------------------- category engineering fields
// Each category's DEFAULT engineering input mirrors the real project form's own defaults
// (on-grid-form.tsx / off-grid-form.tsx / hybrid-form.tsx / pumping-form.tsx) exactly, so a
// simulation calculated here uses the SAME assumptions a real project would start from. Equipment
// (module/battery/inverter) is a Price Book key/model. Hybrid's battery/inverter are genuinely
// OPTIONAL (confirmed in boqService.js#runHybrid - left blank, the engine auto-selects the
// cheapest technically valid candidate). On-Grid's PV module and every one of Off-Grid's three
// equipment keys have NO such fallback (priceBookLookup.js#resolvePvModule / boqService.js
// #resolveOffGridInput both throw "Choose the ..." when blank) - so these default to a real,
// valid Price Book model/key, matching the real project form's own default, never left blank.

type EngInput = Record<string, unknown>;

function onGridDefaults(): EngInput {
  return { kWp: 80, structureType: "Hangar Roof", acLengthM: 20, pvModuleModel: "JKM475M-7RL3", annualConsumptionKwh: "" };
}
function offGridDefaults(): EngInput {
  return {
    appliances: [
      { description: "Lighting", qty: 12, watts: 20, hoursPerDay: 18, daytimeHours: 6 },
      { description: "Air Conditioner", qty: 2, watts: 800, hoursPerDay: 16, daytimeHours: 6 },
      { description: "Refrigerator", qty: 1, watts: 400, hoursPerDay: 24, daytimeHours: 6 },
    ],
    moduleKey: "", batteryKey: "", inverterKey: "",
    peakSunHours: 5.5, performanceFactor: 0.8, autonomyNights: 1, depthOfDischarge: 1, systemEfficiency: 0.9,
    simultaneityFactor: 1, safetyMargin: 0.25, maxPvInputW: 12000,
    dcCablePricePerM: 51, acLengthM: 20, acCablePricePerM: 110, mc4Pairs: 4, mc4PricePerPair: 90, dcProtectionPrice: 2500,
    mountingStructureRatePerKwp: 2200, earthingRatePerKwp: 100, miscRatePerKwp: { cableTrayPerM: 70, accessoriesPerKwp: 150 },
    installationRatePerKwp: 650, transportationRatePerKwp: 500,
    contingencyRate: 0.02, profitMarginRate: 0.1, vatRate: 0.14,
    dieselPriceEgpPerL: 20, dieselTransportEgpPerL: 2, dieselAnnualEscalation: 0.025,
    generatorSpecificFuelUseLPerKwh: 0.3, generatorMaintenancePct: 0.1, generatorReplacementIntervalYears: 10,
    solarAnnualOmPct: 0.025, batteryReplacementIntervalYears: 10, analysisPeriodYears: 25, discountRate: 0.1,
  };
}
function hybridDefaults(): EngInput {
  return {
    dailyEnergyKwh: 100, peakLoadKw: 15, dataSource: "Bills", criticalLoadKw: 9, nightSharePct: 30, siteType: "Commercial site",
    dieselPriceEgpPerLitre: 20, generatorLitresPerKwh: 0.3, generatorSizeKva: 20, availableAreaM2: 1000,
    batteryKey: "", hybridInverterKey: "",
  };
}
function pumpingDefaults(): EngInput {
  return {
    fieldCropRows: [{ areaFeddan: 20, irrigationCode: 1, intervalDays: 2, sunHours: 5 }],
    treeRows: [{ areaFeddan: 30, treeCode: 7, intervalDays: 2 }],
    waterLevelM: 60, safetyAllowanceM: 5, wellDepthM: 60, pumpQty: 1, pvModuleModel: "",
  };
}
function defaultsFor(category: string): EngInput {
  if (category === "On-Grid C&I" || category === "Utility Scale") return onGridDefaults();
  if (category === "Off-Grid") return offGridDefaults();
  if (category === "Hybrid") return hybridDefaults();
  if (category === "Agriculture Pumping") return pumpingDefaults();
  return {};
}
const HAS_ENGINE = ["On-Grid C&I", "Off-Grid", "Hybrid", "Agriculture Pumping", "Utility Scale"];

function OnGridFields({ value, onChange }: { value: EngInput; onChange: (v: EngInput) => void }) {
  const { translate } = useLanguage();
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <NumberInput label={translate("System capacity (kWp)", "قدرة النظام (كيلوواط بيك)")} value={value.kWp as number} onChange={(v) => onChange({ ...value, kWp: v })} min={1} data-testid="eng-kwp" />
      <Select
        label={translate("Mounting structure", "نظام التثبيت")}
        data={["Rooftop", "Ground Mounted", "Hangar Roof"]}
        value={(value.structureType as string) || "Hangar Roof"}
        onChange={(v) => onChange({ ...value, structureType: v || "Hangar Roof" })}
      />
      <NumberInput label={translate("AC feeder length (m)", "طول موصل التيار المتردد (م)")} value={value.acLengthM as number} onChange={(v) => onChange({ ...value, acLengthM: v })} min={0} />
      <NumberInput label={translate("Annual consumption (kWh, optional)", "الاستهلاك السنوي (كيلوواط ساعة، اختياري)")} value={value.annualConsumptionKwh as number | ""} onChange={(v) => onChange({ ...value, annualConsumptionKwh: v })} min={0} />
      <TextInput
        className="sm:col-span-2"
        label={translate("PV module model (required - must exist in the Price Book)", "موديل الألواح الشمسية (مطلوب - يجب أن يكون موجودًا في قائمة الأسعار)")}
        value={(value.pvModuleModel as string) || ""}
        onChange={(e) => onChange({ ...value, pvModuleModel: e.target.value })}
      />
    </div>
  );
}

function OffGridFields({ value, onChange }: { value: EngInput; onChange: (v: EngInput) => void }) {
  const { translate } = useLanguage();
  const appliances = (value.appliances as { description: string; qty: number; watts: number; hoursPerDay: number; daytimeHours: number }[]) || [];
  const setAppliances = (next: typeof appliances) => onChange({ ...value, appliances: next });
  return (
    <div className="flex flex-col gap-4">
      <SectionCard
        title={translate("Appliance load", "حمل الأجهزة")}
        action={
          <Button size="xs" variant="light" leftSection={<solidIcons.Plus />} onClick={() => setAppliances([...appliances, { description: "", qty: 1, watts: 100, hoursPerDay: 8, daytimeHours: 4 }])}>
            {translate("Add", "إضافة")}
          </Button>
        }
      >
        <Table>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>{translate("Appliance", "الجهاز")}</Table.Th>
              <Table.Th>{translate("Qty", "العدد")}</Table.Th>
              <Table.Th>{translate("Watts", "واط")}</Table.Th>
              <Table.Th>{translate("Hours/day", "ساعات/يوم")}</Table.Th>
              <Table.Th>{translate("Daytime hours", "ساعات نهارية")}</Table.Th>
              <Table.Th></Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {appliances.map((a, i) => (
              <Table.Tr key={i}>
                <Table.Td><TextInput value={a.description} onChange={(e) => setAppliances(appliances.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))} /></Table.Td>
                <Table.Td><NumberInput value={a.qty} min={0} onChange={(v) => setAppliances(appliances.map((x, j) => (j === i ? { ...x, qty: Number(v) || 0 } : x)))} /></Table.Td>
                <Table.Td><NumberInput value={a.watts} min={0} onChange={(v) => setAppliances(appliances.map((x, j) => (j === i ? { ...x, watts: Number(v) || 0 } : x)))} /></Table.Td>
                <Table.Td><NumberInput value={a.hoursPerDay} min={0} max={24} onChange={(v) => setAppliances(appliances.map((x, j) => (j === i ? { ...x, hoursPerDay: Number(v) || 0 } : x)))} /></Table.Td>
                <Table.Td><NumberInput value={a.daytimeHours} min={0} max={24} onChange={(v) => setAppliances(appliances.map((x, j) => (j === i ? { ...x, daytimeHours: Number(v) || 0 } : x)))} /></Table.Td>
                <Table.Td>
                  <ActionIcon color="red" variant="subtle" onClick={() => setAppliances(appliances.filter((_, j) => j !== i))}>
                    <outlineIcons.Trash />
                  </ActionIcon>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </SectionCard>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <TextInput label={translate("PV module Price Book key (required)", "مفتاح الألواح في قائمة الأسعار (مطلوب)")} value={(value.moduleKey as string) || ""} onChange={(e) => onChange({ ...value, moduleKey: e.target.value })} placeholder={translate("Find the exact key on Deal Engine -> Materials", "ابحث عن المفتاح الدقيق في محرك الصفقات -> المواد")} />
        <TextInput label={translate("Battery Price Book key (required)", "مفتاح البطارية في قائمة الأسعار (مطلوب)")} value={(value.batteryKey as string) || ""} onChange={(e) => onChange({ ...value, batteryKey: e.target.value })} />
        <TextInput label={translate("Inverter Price Book key (required)", "مفتاح العاكس في قائمة الأسعار (مطلوب)")} value={(value.inverterKey as string) || ""} onChange={(e) => onChange({ ...value, inverterKey: e.target.value })} />
      </div>
    </div>
  );
}

function HybridFields({ value, onChange }: { value: EngInput; onChange: (v: EngInput) => void }) {
  const { translate } = useLanguage();
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <NumberInput label={translate("Daily energy use (kWh)", "استخدام الطاقة اليومي (كيلوواط ساعة)")} value={value.dailyEnergyKwh as number} onChange={(v) => onChange({ ...value, dailyEnergyKwh: v })} min={0} />
      <NumberInput label={translate("Peak load (kW)", "الحمل الأقصى (كيلوواط)")} value={value.peakLoadKw as number} onChange={(v) => onChange({ ...value, peakLoadKw: v })} min={0} />
      <NumberInput label={translate("Critical load (kW)", "الحمل الحرج (كيلوواط)")} value={value.criticalLoadKw as number} onChange={(v) => onChange({ ...value, criticalLoadKw: v })} min={0} />
      <NumberInput label={translate("Night share of load (%)", "نسبة الحمل الليلي (%)")} value={value.nightSharePct as number} onChange={(v) => onChange({ ...value, nightSharePct: v })} min={0} max={100} />
      <Select label={translate("Site type", "نوع الموقع")} data={["Commercial site", "Remote camp"]} value={(value.siteType as string) || "Commercial site"} onChange={(v) => onChange({ ...value, siteType: v || "Commercial site" })} />
      <Select label={translate("Data source", "مصدر البيانات")} data={["Bills", "Diesel records", "Load log"]} value={(value.dataSource as string) || "Bills"} onChange={(v) => onChange({ ...value, dataSource: v || "Bills" })} />
      <NumberInput label={translate("Diesel price (EGP/litre)", "سعر الديزل (جنيه/لتر)")} value={value.dieselPriceEgpPerLitre as number} onChange={(v) => onChange({ ...value, dieselPriceEgpPerLitre: v })} min={0} />
      <NumberInput label={translate("Generator litres/kWh", "لترات المولد/كيلوواط ساعة")} value={value.generatorLitresPerKwh as number} onChange={(v) => onChange({ ...value, generatorLitresPerKwh: v })} min={0} step={0.01} />
      <NumberInput label={translate("Generator size (kVA)", "قدرة المولد (كيلو فولت أمبير)")} value={value.generatorSizeKva as number} onChange={(v) => onChange({ ...value, generatorSizeKva: v })} min={0} />
      <NumberInput label={translate("Available area (m2)", "المساحة المتاحة (م2)")} value={value.availableAreaM2 as number} onChange={(v) => onChange({ ...value, availableAreaM2: v })} min={0} />
      <TextInput label={translate("Battery model (optional)", "موديل البطارية (اختياري)")} value={(value.batteryKey as string) || ""} onChange={(e) => onChange({ ...value, batteryKey: e.target.value })} />
      <TextInput label={translate("Hybrid inverter model (optional)", "موديل العاكس الهجين (اختياري)")} value={(value.hybridInverterKey as string) || ""} onChange={(e) => onChange({ ...value, hybridInverterKey: e.target.value })} />
    </div>
  );
}

function PumpingFields({ value, onChange }: { value: EngInput; onChange: (v: EngInput) => void }) {
  const { translate } = useLanguage();
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <NumberInput label={translate("Water level (m)", "مستوى المياه (م)")} value={value.waterLevelM as number} onChange={(v) => onChange({ ...value, waterLevelM: v })} min={0} />
        <NumberInput label={translate("Safety allowance (m)", "هامش الأمان (م)")} value={value.safetyAllowanceM as number} onChange={(v) => onChange({ ...value, safetyAllowanceM: v })} min={0} />
        <NumberInput label={translate("Well depth (m)", "عمق البئر (م)")} value={value.wellDepthM as number} onChange={(v) => onChange({ ...value, wellDepthM: v })} min={0} />
        <NumberInput label={translate("Pump quantity", "عدد المضخات")} value={value.pumpQty as number} onChange={(v) => onChange({ ...value, pumpQty: v })} min={1} />
      </div>
      <TextInput label={translate("PV module model (optional)", "موديل الألواح (اختياري)")} value={(value.pvModuleModel as string) || ""} onChange={(e) => onChange({ ...value, pvModuleModel: e.target.value })} />
      <p className="text-xs text-gray-500">{translate("Field crop and tree irrigation rows use standard defaults for this simulation.", "تستخدم صفوف المحاصيل الحقلية والأشجار قيمًا افتراضية قياسية لهذه المحاكاة.")}</p>
    </div>
  );
}

function EngineeringFields({ category, value, onChange }: { category: string; value: EngInput; onChange: (v: EngInput) => void }) {
  const { translate } = useLanguage();
  if (category === "On-Grid C&I" || category === "Utility Scale") return <OnGridFields value={value} onChange={onChange} />;
  if (category === "Off-Grid") return <OffGridFields value={value} onChange={onChange} />;
  if (category === "Hybrid") return <HybridFields value={value} onChange={onChange} />;
  if (category === "Agriculture Pumping") return <PumpingFields value={value} onChange={onChange} />;
  return <p className="text-sm text-gray-500">{translate("The sandbox calculates the PV categories only - use a project for this category.", "بيئة التجارب تحسب فئات الطاقة الشمسية فقط - استخدم مشروعاً لهذه الفئة.")}</p>;
}

// ----------------------------------------------------------------------------------- results

function ResultsPanel({ sim }: { sim: SandboxSimulation }) {
  const { translate } = useLanguage();
  const r = sim.lastResult;
  if (!r) return <p className="text-sm text-gray-500">{translate("Calculate the simulation to see its BOQ and pricing.", "احسب المحاكاة لرؤية جدول الكميات والتسعير.")}</p>;
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div><div className="text-xs text-gray-500">{translate("Capacity", "القدرة")}</div><div className="font-semibold">{r.pricing.designKwp != null ? `${r.pricing.designKwp} kWp` : "-"}</div></div>
        <div><div className="text-xs text-gray-500">{translate("COGS", "التكلفة")}</div><div className="font-semibold">{egp(r.pricing.cogs)}</div></div>
        <div><div className="text-xs text-gray-500">{translate("Selling price (excl. VAT)", "سعر البيع (قبل الضريبة)")}</div><div className="font-semibold">{egp(r.pricing.netExclVat)}</div></div>
        <div><div className="text-xs text-gray-500">{translate("Gross profit", "الربح الإجمالي")}</div><div className="font-semibold">{egp(r.pricing.grossProfit)} ({pct(r.pricing.grossProfitPct)})</div></div>
      </div>
      <div className="overflow-x-auto">
        <Table striped miw={700} data-testid="sandbox-boq-table">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>{translate("Component", "البند")}</Table.Th>
              <Table.Th>{translate("Qty", "الكمية")}</Table.Th>
              <Table.Th>{translate("Unit", "الوحدة")}</Table.Th>
              <Table.Th>{translate("Unit cost", "تكلفة الوحدة")}</Table.Th>
              <Table.Th>{translate("Total cost", "التكلفة الإجمالية")}</Table.Th>
              <Table.Th>{translate("Selling price", "سعر البيع")}</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {r.boqLines.map((l, i) => (
              <Table.Tr key={i}>
                <Table.Td>{l.description || l.component}</Table.Td>
                <Table.Td>{l.qty ?? "-"}</Table.Td>
                <Table.Td>{l.unit}</Table.Td>
                <Table.Td>{egp(l.unitPrice)}</Table.Td>
                <Table.Td>{egp(l.total)}</Table.Td>
                <Table.Td>{egp(l.lineSellingTotal)}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </div>
    </div>
  );
}

function ComparisonTable({ rows }: { rows: SandboxComparisonRow[] }) {
  const { translate } = useLanguage();
  return (
    <div className="overflow-x-auto">
      <Table striped miw={700} data-testid="sandbox-comparison-table">
        <Table.Thead>
          <Table.Tr>
            <Table.Th>{translate("Scenario", "السيناريو")}</Table.Th>
            <Table.Th>{translate("Capacity", "القدرة")}</Table.Th>
            <Table.Th>{translate("COGS", "التكلفة")}</Table.Th>
            <Table.Th>{translate("Selling price", "سعر البيع")}</Table.Th>
            <Table.Th>{translate("Gross profit", "الربح الإجمالي")}</Table.Th>
            <Table.Th>{translate("Margin", "الهامش")}</Table.Th>
            <Table.Th>{translate("BOQ lines", "بنود الجدول")}</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map((r, i) => (
            <Table.Tr key={i} className={r.name === "Current" ? "font-semibold" : undefined}>
              <Table.Td>{r.name}</Table.Td>
              <Table.Td>{r.kWp != null ? `${r.kWp} kWp` : "-"}</Table.Td>
              <Table.Td>{egp(r.cogs)}</Table.Td>
              <Table.Td>{egp(r.sellingPrice)}</Table.Td>
              <Table.Td>{egp(r.grossProfit)}</Table.Td>
              <Table.Td>{pct(r.grossProfitPct)}</Table.Td>
              <Table.Td>{r.lineCount ?? "-"}</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </div>
  );
}

// ----------------------------------------------------------------------------------- page

export default function SandboxSimulationPage() {
  const { id } = useParams<{ id: string }>();
  const { translate, language } = useLanguage();
  const catLabel = categoryLabel(translate);
  const { privateRequest, loading, setLoading, error, setError, data: sim, setData: setSim } = useDataHandler<SandboxSimulation | null>({ initialData: null, initialLoading: true });
  const [eng, setEng] = useState<EngInput>({});
  const calc = useDataHandler<null>({ initialData: null });
  const [renameOpen, setRenameOpen] = useState(false);
  const [name, setName] = useState("");
  const [scenarioOpen, setScenarioOpen] = useState(false);
  const [scenarioName, setScenarioName] = useState("");
  const scenarioSave = useDataHandler<null>({ initialData: null });
  const [comparison, setComparison] = useState<SandboxComparisonRow[] | null>(null);

  function load() {
    handleRequest(language, setLoading, setError, async () => {
      const res = await privateRequest({ url: `commercial/sandbox/${id}`, language });
      const s = res.data as SandboxSimulation;
      setSim(s);
      setName(s.name);
      setEng(Object.keys(s.engineeringInput || {}).length ? (s.engineeringInput as EngInput) : defaultsFor(s.category));
      setComparison(null);
    });
  }
  useEffect(load, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  useDocumentTitle(`${sim ? `${sim.simCode} - ${sim.name}` : translate("Simulation", "محاكاة")} | Reservia Deal Engine`);

  function recalculate() {
    handleRequest(language, calc.setLoading, calc.setError, async () => {
      const res = await calc.privateRequest({ url: `commercial/sandbox/${id}/calculate`, method: "POST", data: { engineeringInput: eng }, language });
      setSim(res.data as SandboxSimulation);
      setComparison(null);
    });
  }

  function rename() {
    handleRequest(language, setLoading, setError, async () => {
      await privateRequest({ url: `commercial/sandbox/${id}`, method: "PATCH", data: { name }, language });
      setRenameOpen(false);
      load();
    });
  }

  function saveScenario() {
    handleRequest(language, scenarioSave.setLoading, scenarioSave.setError, async () => {
      const res = await scenarioSave.privateRequest({ url: `commercial/sandbox/${id}/scenarios`, method: "POST", data: { name: scenarioName }, language });
      setSim(res.data as SandboxSimulation);
      setScenarioOpen(false);
      setScenarioName("");
    });
  }

  function removeScenario(scenarioId: string) {
    handleRequest(language, setLoading, setError, async () => {
      const res = await privateRequest({ url: `commercial/sandbox/${id}/scenarios/${scenarioId}`, method: "DELETE", language });
      setSim(res.data as SandboxSimulation);
    });
  }

  function compare() {
    handleRequest(language, setLoading, setError, async () => {
      const res = await privateRequest({ url: `commercial/sandbox/${id}/scenarios/compare`, language });
      setComparison((res.data as { rows: SandboxComparisonRow[] }).rows);
    });
  }

  async function exportFile(kind: "xlsx" | "pdf") {
    await privateRequest({
      url: kind === "xlsx" ? `commercial/sandbox/${id}/export.xlsx` : `commercial/sandbox/${id}/export-summary.pdf`,
      download: true,
      filename: `${sim?.simCode || "Simulation"}_${kind === "xlsx" ? "BOQ.xlsx" : "Summary.pdf"}`,
      language,
    });
  }

  if (loading && !sim) return <LoadingSection className="h-screen" />;
  if (error && !sim) return <ErrorSection errorTitle={translate("Could not load the simulation", "تعذر تحميل المحاكاة")} errorMessage={error} button={{ text: translate("Try again", "حاول مرة أخرى"), onClick: load }} />;
  if (!sim) return null;

  return (
    <AdminLayoutBox
      header={{
        title: `${sim.simCode} - ${sim.name}`,
        subTitle: translate(
          `${catLabel(sim.category)} - internal simulation, not a real project (no project number, customer, or approval workflow).`,
          `${catLabel(sim.category)} - محاكاة داخلية، ليست مشروعًا حقيقيًا (بلا رقم مشروع أو عميل أو سير موافقات).`
        ),
        backLink: true,
        sideElements: (
          <div className="flex flex-wrap gap-2">
            <Button variant="default" leftSection={<outlineIcons.Edit />} onClick={() => setRenameOpen(true)}>
              {translate("Rename", "إعادة تسمية")}
            </Button>
            <Menu>
              <Menu.Target>
                <Button variant="default" disabled={!sim.lastResult}>
                  {translate("Export", "تصدير")}
                </Button>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item onClick={() => exportFile("xlsx")}>{translate("BOQ (Excel)", "جدول الكميات (إكسل)")}</Menu.Item>
                <Menu.Item onClick={() => exportFile("pdf")}>{translate("Summary (PDF)", "الملخص (PDF)")}</Menu.Item>
              </Menu.Dropdown>
            </Menu>
          </div>
        ),
      }}
    >
      <SectionCard title={translate("Technical inputs", "المدخلات الفنية")}>
        <EngineeringFields category={sim.category} value={eng} onChange={setEng} />
        <div className="mt-4 flex items-center gap-3">
          <Button color="teal" onClick={recalculate} loading={calc.loading} disabled={!HAS_ENGINE.includes(sim.category)} data-testid="sandbox-calculate">
            {translate("Calculate", "احسب")}
          </Button>
          {calc.error && <ErrorAlert error={calc.error} />}
        </div>
      </SectionCard>

      <SectionCard title={translate("BOQ and pricing", "جدول الكميات والتسعير")}>
        <ResultsPanel sim={sim} />
      </SectionCard>

      <SectionCard
        title={translate("Scenarios", "السيناريوهات")}
        action={
          <div className="flex gap-2">
            <Button size="xs" variant="light" onClick={() => setScenarioOpen(true)} disabled={!sim.lastResult} data-testid="sandbox-save-scenario">
              {translate("Save current as scenario", "حفظ الحالي كسيناريو")}
            </Button>
            <Button size="xs" variant="light" onClick={compare} disabled={!sim.scenarios.length} data-testid="sandbox-compare">
              {translate("Compare", "مقارنة")}
            </Button>
          </div>
        }
      >
        {!sim.scenarios.length ? (
          <p className="text-sm text-gray-500">{translate("No saved scenarios yet.", "لا توجد سيناريوهات محفوظة.")}</p>
        ) : (
          <div className="flex flex-col gap-2">
            {sim.scenarios.map((s) => (
              <div key={s._id} className="flex items-center justify-between rounded border p-2">
                <div>
                  <span className="font-medium">{s.name}</span>{" "}
                  <span className="text-xs text-gray-500">{egp(s.result?.pricing.netExclVat)} EGP - {formatDate(s.createdAt, language)}</span>
                </div>
                <ActionIcon color="red" variant="subtle" onClick={() => removeScenario(s._id)}>
                  <outlineIcons.Trash />
                </ActionIcon>
              </div>
            ))}
          </div>
        )}
        {comparison && (
          <div className="mt-4">
            <ComparisonTable rows={comparison} />
          </div>
        )}
      </SectionCard>

      <Modal opened={renameOpen} onClose={() => setRenameOpen(false)} title={translate("Rename simulation", "إعادة تسمية المحاكاة")} size="sm">
        <div className="flex flex-col gap-3">
          <TextInput value={name} onChange={(e) => setName(e.target.value)} />
          <Button color="teal" onClick={rename} disabled={!name.trim()}>
            {translate("Save", "حفظ")}
          </Button>
        </div>
      </Modal>

      <Modal opened={scenarioOpen} onClose={() => setScenarioOpen(false)} title={translate("Save as scenario", "حفظ كسيناريو")} size="sm">
        <div className="flex flex-col gap-3">
          <TextInput label={translate("Scenario name", "اسم السيناريو")} value={scenarioName} onChange={(e) => setScenarioName(e.target.value)} placeholder={translate("e.g. Alternative supplier", "مثال: مورد بديل")} />
          <Button color="teal" onClick={saveScenario} loading={scenarioSave.loading}>
            {translate("Save scenario", "حفظ السيناريو")}
          </Button>
          {scenarioSave.error && <ErrorAlert error={scenarioSave.error} />}
        </div>
      </Modal>
    </AdminLayoutBox>
  );
}
