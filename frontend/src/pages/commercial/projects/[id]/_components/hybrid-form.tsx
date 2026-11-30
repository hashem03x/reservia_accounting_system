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

// Hybrid engineering input (30 Nov 2026, A2). There are NO approved hybrid sizing rules yet, so this
// form does not size anything: the engineer picks the hybrid inverter and the lithium battery (and
// optionally the PV modules) from the Price Book and enters every quantity; other lines (mounting,
// cables, installation...) are typed as balance-of-system lines. The backend
// (services/commercial/boqService.js#runHybrid) prices the picks from the Price Book and refuses an
// item without a valid price - a missing price is never taken as 0. Feasibility is not calculated.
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
      const engineeringInput: Record<string, unknown> = {
        hybridInverterKey, hybridInverterQty: Number(hybridInverterQty),
        batteryKey, batteryQty: Number(batteryQty),
        pvModuleKey: pvModuleKey || null, pvModuleQty: pvModuleKey ? Number(pvModuleQty) : null,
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
          "Hybrid sizing rules are not approved yet. Select the hybrid inverter and lithium battery manually from the Price Book and enter the quantities - nothing is sized or estimated automatically, and feasibility is not calculated.",
          "لم يتم اعتماد قواعد تصميم الأنظمة الهجينة بعد. اختر العاكس الهجين وبطارية الليثيوم يدوياً من قائمة الأسعار وأدخل الكميات - لا يتم أي حساب أو تقدير تلقائي ولا يتم حساب الجدوى."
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

      <SectionCard
        title={translate("Balance of System (entered by the engineer)", "مكونات النظام الأخرى (يدخلها المهندس)")}
        action={
          canEditCosts ? (
            <Button size="xs" variant="light" leftSection={<solidIcons.Plus />} onClick={() => setBos((prev) => [...prev, { component: "", unit: "lot", qty: 1, unitPrice: "" }])}>
              {translate("Add line", "إضافة بند")}
            </Button>
          ) : null
        }
      >
        {bos.length === 0 ? (
          <p className="text-sm text-gray-500">{translate("No other lines - add mounting, cables, protection, installation and transport as needed.", "لا توجد بنود أخرى - أضف الهياكل والكابلات والحماية والتركيب والنقل حسب الحاجة.")}</p>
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
