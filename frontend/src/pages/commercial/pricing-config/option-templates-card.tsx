import { useState } from "react";
import { ActionIcon, Button, Select, Text, Textarea, TextInput } from "@mantine/core";
import errorMessage from "@/utils/helpers/error-message";
import { useLanguage } from "@/context/LanguageContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import SectionCard from "@/components/ui/section-card";
import { MaterialItem } from "@/types/commercial";
import useMaterialOptions from "../_shared/useMaterialOptions";
import { materialSelectOptions } from "../_shared/selectOptions";

export type EquipmentTier = { name: string; pvModuleKey: string; pvModuleModel?: string | null; inverterKey?: string | null; inverterModel?: string | null };
export type OptionTemplatesSettings = { sizePctOfConsumption: number[]; equipmentTiers: EquipmentTier[] };

const itemLabel = (m: MaterialItem) => [m.brand, m.model].filter(Boolean).join(" ") || m.key;

/**
 * Developer Note Rev 01, P7 (client retest 18 Dec 2026): the option templates of DE-CR-OPT-01 -
 * Size (a share of the yearly consumption at the design yield), Equipment tier (a module / inverter
 * chosen here from the Price Book; the Price Book has no "equivalent tier" link, so nothing is
 * guessed) and Scope C "with O&M" (on the Add option dialog). On-Grid C&I and Utility Scale.
 */
export default function OptionTemplatesCard({ templates, canManage, onSaved, endpoint }: { templates: OptionTemplatesSettings; canManage: boolean; onSaved: () => void; endpoint: string }) {
  const { translate, language } = useLanguage();
  const privateRequest = usePrivateRequest();
  const modules = useMaterialOptions("PV Modules");
  const inverters = useMaterialOptions("On-Grid Inverter");
  const [pcts, setPcts] = useState((templates.sizePctOfConsumption || []).join(", "));
  const [tiers, setTiers] = useState<EquipmentTier[]>(templates.equipmentTiers || []);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const dis = !canManage;

  const parsedPcts = pcts.split(/[,\s]+/).filter(Boolean).map(Number);
  const pctProblem = parsedPcts.some((p) => !(p >= 1 && p <= 150)) ? translate("Each percentage must be 1 to 150.", "كل نسبة يجب أن تكون من 1 إلى 150.") : parsedPcts.length > 5 ? translate("At most 5 percentages.", "5 نسب كحد أقصى.") : null;
  const tierProblem = tiers.some((t) => !t.name.trim() || !t.pvModuleKey) ? translate("Each equipment tier needs a name and a PV module.", "كل فئة معدات تحتاج اسماً ولوحاً شمسياً.") : null;

  const setTier = (i: number, patch: Partial<EquipmentTier>) => setTiers((prev) => prev.map((t, j) => (j === i ? { ...t, ...patch } : t)));
  const moduleData = materialSelectOptions(modules, itemLabel);
  const inverterData = materialSelectOptions(inverters, itemLabel);

  async function save() {
    setSaving(true);
    setMessage(null);
    try {
      await privateRequest({
        url: endpoint,
        method: "PUT",
        language,
        data: { note: note || "Option templates", engine: { optionTemplates: { sizePctOfConsumption: parsedPcts, equipmentTiers: tiers } } },
      });
      setNote("");
      setMessage({ ok: true, text: translate("Option templates saved.", "تم حفظ قوالب الخيارات.") });
      onSaved();
    } catch (e) {
      setMessage({ ok: false, text: errorMessage(e) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <SectionCard title={translate("Option templates (Size, Equipment tier, Scope)", "قوالب الخيارات (الحجم، فئة المعدات، النطاق)")}>
      <div className="flex flex-col gap-3" data-testid="option-templates-card">
        <Text size="xs" c="dimmed">
          {translate(
            "Used from Add option on an On-Grid C&I or Utility Scale revision. Size: kWp = % x yearly consumption / design yield; the engine then sizes the rest. The roof area is not held in the Deal Engine - the engineer checks it. Scope C \"with O&M\" is the O&M switch on the same dialog.",
            "تُستخدم من إضافة خيار في مشاريع الشبكة التجارية والصناعية أو المحطات. الحجم: كيلوواط = النسبة × الاستهلاك السنوي ÷ إنتاجية التصميم، ثم يحدد المحرك الباقي. مساحة السطح غير محفوظة في محرك الصفقات - يتحقق منها المهندس. النطاق C \"مع التشغيل والصيانة\" هو خيار التشغيل والصيانة في نفس النافذة."
          )}
        </Text>
        <TextInput
          label={translate("Size template - % of yearly consumption (comma separated)", "قالب الحجم - نسبة من الاستهلاك السنوي (مفصولة بفواصل)")}
          value={pcts}
          onChange={(e) => setPcts(e.target.value)}
          error={pctProblem}
          disabled={dis}
          maw={420}
          data-testid="option-templates-size"
        />
        <div className="flex flex-col gap-2">
          <Text size="sm" fw={500}>{translate("Equipment tiers", "فئات المعدات")}</Text>
          {tiers.length === 0 && <Text size="xs" c="dimmed">{translate("None yet - the Equipment-tier template is not offered until a tier is added.", "لا يوجد بعد - لن يظهر قالب فئة المعدات حتى تضاف فئة.")}</Text>}
          {tiers.map((t, i) => (
            <div key={i} className="grid grid-cols-1 gap-2 md:grid-cols-[1fr_2fr_2fr_auto] md:items-end">
              <TextInput label={translate("Name", "الاسم")} value={t.name} onChange={(e) => setTier(i, { name: e.target.value })} disabled={dis} maxLength={60} />
              <Select
                label={translate("PV module", "اللوح الشمسي")}
                data={moduleData}
                value={t.pvModuleKey || null}
                onChange={(v) => setTier(i, { pvModuleKey: v || "", pvModuleModel: modules.find((m) => m.key === v)?.model || null })}
                searchable
                disabled={dis}
              />
              <Select
                label={translate("Inverter (optional - else chosen by the engine)", "العاكس (اختياري - وإلا يختاره المحرك)")}
                data={inverterData}
                value={t.inverterKey || null}
                onChange={(v) => setTier(i, { inverterKey: v || null, inverterModel: inverters.find((m) => m.key === v)?.model || null })}
                searchable
                clearable
                disabled={dis}
              />
              <ActionIcon variant="subtle" color="red" onClick={() => setTiers((prev) => prev.filter((_, j) => j !== i))} disabled={dis} aria-label={translate("Remove tier", "إزالة الفئة")}>
                ×
              </ActionIcon>
            </div>
          ))}
          {canManage && tiers.length < 5 && (
            <Button variant="light" size="xs" w="fit-content" onClick={() => setTiers((prev) => [...prev, { name: "", pvModuleKey: "" }])}>
              {translate("Add equipment tier", "إضافة فئة معدات")}
            </Button>
          )}
          {tierProblem && <Text size="xs" c="red">{tierProblem}</Text>}
        </div>
        {canManage && (
          <>
            <Textarea label={translate("Change note", "ملاحظة التغيير")} value={note} onChange={(e) => setNote(e.target.value)} autosize minRows={1} />
            <Button onClick={save} loading={saving} disabled={!!pctProblem || !!tierProblem} w="fit-content" data-testid="option-templates-save">
              {translate("Save option templates", "حفظ قوالب الخيارات")}
            </Button>
          </>
        )}
        {message && <Text size="sm" c={message.ok ? "teal" : "red"}>{message.text}</Text>}
      </div>
    </SectionCard>
  );
}
