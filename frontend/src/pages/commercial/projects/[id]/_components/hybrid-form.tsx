import { useState } from "react";
import { ActionIcon, Alert, Button, NumberInput, Select, Table, TextInput } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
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

// Hybrid engineering input (30 Nov 2026, A2; expanded 2 Dec 2026). There are NO approved hybrid SIZING
// rules, so the engineer picks the hybrid inverter, the lithium battery and (optionally) the PV modules
// from the Price Book with their quantities. The backend (services/commercial/boqService.js#runHybrid)
// derives the rest of the BOQ from those picks and the balance-of-system inputs below with the On-Grid
// rules (PV cable, mounting, MC4, AC breaker / cable / tray / board, earthing, accessories, installation,
// transport, site personnel); battery and backup lines with no rule are listed on the BOQ tab for the
// engineer to complete. A missing price is never taken as 0. Feasibility is not calculated.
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
  const [hybridInverterQty, setHybridInverterQty] = useState<number | "">((input.hybridInverterQty as number) || 1);
  const [batteryKey, setBatteryKey] = useState<string>((input.batteryKey as string) || "");
  const [batteryQty, setBatteryQty] = useState<number | "">((input.batteryQty as number) || "");
  const [pvModuleKey, setPvModuleKey] = useState<string>((input.pvModuleKey as string) || "");
  const [pvModuleQty, setPvModuleQty] = useState<number | "">((input.pvModuleQty as number) || "");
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

  const updateBos = (i: number, field: keyof BosLine, value: string | number | "") => setBos((prev) => prev.map((l, idx) => (idx === i ? { ...l, [field]: value } : l)));

  function handleSubmit() {
    handleRequest(language, setLoading, setError, async () => {
      if (!hybridInverterKey || !batteryKey) {
        throw new Error(translate("Select the hybrid inverter and the lithium battery from the Price Book.", "اختر العاكس الهجين وبطارية الليثيوم من قائمة الأسعار."));
      }
      if (!(Number(hybridInverterQty) > 0) || !(Number(batteryQty) > 0)) {
        throw new Error(translate("Enter the inverter and battery quantities.", "أدخل كميات العاكس والبطاريات."));
      }
      if (pvModuleKey && !(Number(pvModuleQty) > 0)) throw new Error(translate("Enter the PV module quantity, or clear the PV module.", "أدخل عدد الألواح أو احذف اختيار اللوح."));
      if ((siteCrew === "") !== (siteDays === "")) throw new Error(translate("Enter both crew size and days on site, or neither.", "أدخل عدد الطاقم وعدد الأيام معاً أو اتركهما فارغين."));
      const engineeringInput: Record<string, unknown> = {
        hybridInverterKey, hybridInverterQty: Number(hybridInverterQty),
        batteryKey, batteryQty: Number(batteryQty),
        pvModuleKey: pvModuleKey || null, pvModuleQty: pvModuleKey ? Number(pvModuleQty) : null,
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
      const res = await privateRequest({ url, method: revision ? "PATCH" : "POST", data: revision ? { engineeringInput: sent } : { engineeringInput: sent, requestId }, language });
      notifyRecalculated({ language, translate, response: res, currency: project.currency });
      onSaved();
    });
  }

  return (
    <div className="flex flex-col gap-4" data-testid="hybrid-form">
      <Alert color="blue" variant="light">
        {translate(
          "Hybrid sizing rules are not approved yet. Select the hybrid inverter, lithium battery and PV modules manually from the Price Book and enter their quantities. The BOQ combines the On-Grid and Off-Grid BOQ items (each common item once): PV cable, mounting, MC4, DC breaker, DC protection / combiner, AC breaker and cable, cable tray, distribution board, earthing, accessories, installation, transport and site personnel are derived from your selections with the existing rules. Add any other item with 'Add BOQ line' on the BOQ tab. Feasibility is not calculated.",
          "لم يتم اعتماد قواعد تصميم الأنظمة الهجينة بعد. اختر العاكس الهجين وبطارية الليثيوم والألواح يدوياً من قائمة الأسعار وأدخل الكميات. يجمع جدول الكميات بنود الأنظمة المتصلة بالشبكة والمنفصلة عنها (كل بند مشترك مرة واحدة): تُحسب كابلات الألواح والهياكل وموصلات MC4 وقاطع التيار المستمر والحماية / المجمّع وقاطع وكابل التيار المتردد ومجرى الكابلات ولوحة التوزيع والتأريض والملحقات والتركيب والنقل وبدل الطاقم من اختياراتك بالقواعد الحالية. أضف أي بند آخر من 'إضافة بند' في تبويب جدول الكميات. لا يتم حساب الجدوى."
        )}
      </Alert>

      <SectionCard title={translate("Hybrid Inverter, Battery and PV (Price Book)", "العاكس الهجين والبطاريات والألواح (قائمة الأسعار)")}>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[2fr_1fr]">
          <PriceBookSelect label={translate("Hybrid inverter", "العاكس الهجين")} items={inverters} value={hybridInverterKey} onChange={setHybridInverterKey} spec={(i) => (i.attrs?.ratedKw ?? i.n1 ? `${i.attrs?.ratedKw ?? i.n1} kW` : i.spec || "")} required />
          <NumberInput label={translate("Inverter quantity", "عدد العواكس")} value={hybridInverterQty} onChange={(v) => setHybridInverterQty(v === "" ? "" : Number(v))} min={1} allowDecimal={false} required />
          <PriceBookSelect label={translate("Lithium battery", "بطارية الليثيوم")} items={batteries} value={batteryKey} onChange={setBatteryKey} spec={(i) => `${i.attrs?.voltageV ?? i.n1 ?? ""} V / ${i.attrs?.capacityAh ?? i.n2 ?? ""} Ah`} required />
          <NumberInput label={translate("Battery quantity", "عدد البطاريات")} value={batteryQty} onChange={(v) => setBatteryQty(v === "" ? "" : Number(v))} min={1} allowDecimal={false} required />
          <PriceBookSelect label={translate("PV module (optional)", "اللوح الشمسي (اختياري)")} items={pvModules} value={pvModuleKey} onChange={setPvModuleKey} spec={(i) => `${i.attrs?.pmaxW ?? i.n1 ?? ""} W`} clearable />
          <NumberInput label={translate("PV module quantity", "عدد الألواح")} value={pvModuleQty} onChange={(v) => setPvModuleQty(v === "" ? "" : Number(v))} min={1} allowDecimal={false} disabled={!pvModuleKey} />
        </div>
      </SectionCard>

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

      {error && <p className="text-sm text-red-600">{error}</p>}
      <Button onClick={handleSubmit} loading={loading} color="teal" className="self-start">
        {revision ? translate("Recalculate", "إعادة الحساب") : translate("Calculate & Create Revision", "حساب وإنشاء النسخة")}
      </Button>
    </div>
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
