import { useEffect, useState } from "react";
import { Alert, Button, NumberInput, Select, Table, Textarea } from "@mantine/core";
import errorMessage from "@/utils/helpers/error-message";
import { useLanguage } from "@/context/LanguageContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import SectionCard from "@/components/ui/section-card";
import { DealEngineSettings } from "@/types/commercial";
import PctInput, { toPct } from "../_shared/PctInput";

// The eight Rates matrix regions (backend utils/commercial/regions.js EGYPT_REGIONS).
const REGIONS = [
  "Cairo - 10th of Ramadan",
  "Sharqia - Ismailia",
  "Banha - Tanta - Menoufia",
  "Damanhour - Kafr El Sheikh - Mansoura",
  "Fayoum - Beni Suef",
  "Minya - Sohag - Assiut",
  "Qena - Luxor - Aswan",
  "Kharga - Dakhla - Farafra Oases",
];

type Num = number | "";

const RUNS = [1, 2, 3, 4, 5, 6] as const;
// Used only when a configuration predates the grouping factors (the backend returns them merged anyway).
const DEFAULT_GROUPING: Record<number, number> = { 1: 1, 2: 0.88, 3: 0.82, 4: 0.77, 5: 0.77, 6: 0.77 };

/**
 * Deal Engine Changes Required (12 Nov 2026) - the engine rules that are configuration, not code:
 * C1 MC4 rule and price, C2 accessories rate (the two MD decisions, defaulting to today's
 * behaviour), C3 DC/AC target, C4 yield per region, the NPV discount rate, C7 inverter replacement
 * year and C9 the two-phase tariff path. Saved through the same versioned, audited configuration;
 * new revisions use it and record the settings they were calculated with.
 */
// `endpoint`: where the settings are saved - the global configuration, or a project's own (project Pricing Config tab).
export default function EngineSettingsCard({ engine, canManage, onSaved, endpoint = "commercial/pricing-config" }: { engine: DealEngineSettings; canManage: boolean; onSaved: () => void; endpoint?: string }) {
  const { translate, language } = useLanguage();
  const privateRequest = usePrivateRequest();
  const [mc4Rule, setMc4Rule] = useState(engine.mc4.rule);
  const [mc4Price, setMc4Price] = useState<Num>(engine.mc4.unitPriceEgp);
  const [accessories, setAccessories] = useState<Num>(engine.accessoriesRateEgpPerKwp ?? "");
  const [yieldDefault, setYieldDefault] = useState<Num>(engine.yield.defaultKwhPerKwp);
  const [quickYield, setQuickYield] = useState<Num>(engine.yield.quickEstimateKwhPerKwp ?? 1951);
  const [byRegion, setByRegion] = useState<Record<string, Num>>(() => Object.fromEntries(REGIONS.map((r) => [r, engine.yield.byRegion?.[r] ?? ""])));
  const [discountRate, setDiscountRate] = useState(toPct(engine.discountRate));
  const [replacementYear, setReplacementYear] = useState<Num>(engine.inverterReplacementYear);
  const [tpFirst, setTpFirst] = useState(toPct(engine.twoPhaseEscalation.first));
  const [tpYears, setTpYears] = useState<Num>(engine.twoPhaseEscalation.years);
  const [tpThen, setTpThen] = useState(toPct(engine.twoPhaseEscalation.then));
  const [dcMin, setDcMin] = useState<Num>(engine.dcAcRatio.min);
  const [dcMax, setDcMax] = useState<Num>(engine.dcAcRatio.max);
  const [flagBelow, setFlagBelow] = useState<Num>(engine.dcAcRatio.flagBelow);
  const [flagAbove, setFlagAbove] = useState<Num>(engine.dcAcRatio.flagAbove);
  const [fx, setFx] = useState<Record<string, Num>>({ USD: engine.fxRatesEgp?.USD ?? "", EUR: engine.fxRatesEgp?.EUR ?? "", CNY: engine.fxRatesEgp?.CNY ?? "" });
  // AC parallel runs: grouping factor per number of runs (all six required, each > 0 and <= 1).
  const [grouping, setGrouping] = useState<Record<number, Num>>(() => Object.fromEntries(RUNS.map((n) => [n, engine.acCable?.groupingFactors?.[n] ?? DEFAULT_GROUPING[n]])));
  const groupingError = RUNS.find((n) => { const v = grouping[n]; return v === "" || !(Number(v) > 0) || Number(v) > 1; });
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => setMessage(null), [engine]);

  async function save() {
    setMessage(null);
    if (groupingError !== undefined) {
      setMessage({ ok: false, text: translate(`Enter a grouping factor above 0 and no greater than 1 for ${groupingError} parallel run(s) - all six are required.`, `أدخل معامل تجميع أكبر من 0 ولا يزيد عن 1 لعدد ${groupingError} من المسارات - القيم الست مطلوبة.`) });
      return;
    }
    setSaving(true);
    try {
      await privateRequest({
        url: endpoint,
        method: "PUT",
        language,
        data: {
          note: note || "Deal Engine settings",
          engine: {
            mc4: { rule: mc4Rule, unitPriceEgp: mc4Price === "" ? 0 : mc4Price },
            accessoriesRateEgpPerKwp: accessories === "" ? null : accessories,
            yield: { defaultKwhPerKwp: yieldDefault, ...(quickYield === "" ? {} : { quickEstimateKwhPerKwp: quickYield }), byRegion: Object.fromEntries(Object.entries(byRegion).map(([r, v]) => [r, v === "" ? null : v])) },
            discountRate: discountRate / 100,
            inverterReplacementYear: replacementYear,
            twoPhaseEscalation: { first: tpFirst / 100, years: tpYears, then: tpThen / 100 },
            dcAcRatio: { min: dcMin, max: dcMax, flagBelow, flagAbove },
            fxRatesEgp: Object.fromEntries(Object.entries(fx).map(([c, v]) => [c, v === "" ? null : v])),
            acCable: { groupingFactors: Object.fromEntries(RUNS.map((n) => [n, grouping[n] === "" ? null : Number(grouping[n])])) },
          },
        },
      });
      setNote("");
      setMessage({ ok: true, text: translate("Saved. New revisions use these settings.", "تم الحفظ. النسخ الجديدة تستخدم هذه الإعدادات.") });
      onSaved();
    } catch (e) {
      setMessage({ ok: false, text: errorMessage(e) });
    } finally {
      setSaving(false);
    }
  }

  const dis = !canManage;
  return (
    <SectionCard title={translate("Deal Engine settings", "إعدادات محرك الصفقات")}>
      <div className="flex flex-col gap-4" data-testid="engine-settings">
        <Alert color="yellow" variant="light" p="xs">
          {translate(
            "MC4 connectors and the accessories rate are pending the MD's decision (C1, C2) - they keep today's values until changed here.",
            "موصلات MC4 ومعدل الملحقات بانتظار قرار المدير العام (C1, C2) - تبقى على القيم الحالية حتى تُغيّر هنا.",
          )}
        </Alert>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Select
            label={translate("MC4 connector rule (C1)", "قاعدة موصلات MC4")}
            data={[
              { value: "strings", label: translate("strings x 2 + 4 pieces (R74 master)", "السلاسل × 2 + 4 قطع") },
              { value: "modulePairs", label: translate("ceil(modules / 2) pairs (Rev03)", "نصف عدد الألواح (أزواج)") },
            ]}
            value={mc4Rule}
            onChange={(v) => setMc4Rule((v as "strings" | "modulePairs") || "strings")}
            allowDeselect={false}
            disabled={dis}
          />
          <NumberInput label={translate("MC4 unit price (EGP)", "سعر وحدة MC4")} value={mc4Price} onChange={(v) => setMc4Price(v === "" ? "" : Number(v))} min={0} disabled={dis} />
          <NumberInput
            label={translate("Accessories (EGP per design kWp, C2)", "الملحقات (جنيه لكل كيلوواط)")}
            description={translate("Blank = Rates matrix value (85).", "فارغ = قيمة مصفوفة الأسعار (85).")}
            value={accessories}
            onChange={(v) => setAccessories(v === "" ? "" : Number(v))}
            min={0}
            disabled={dis}
          />
          <NumberInput label={translate("DC/AC target - min (C3)", "نسبة DC/AC - الأدنى")} value={dcMin} onChange={(v) => setDcMin(v === "" ? "" : Number(v))} step={0.05} decimalScale={2} disabled={dis} />
          <NumberInput label={translate("DC/AC target - max", "نسبة DC/AC - الأعلى")} value={dcMax} onChange={(v) => setDcMax(v === "" ? "" : Number(v))} step={0.05} decimalScale={2} disabled={dis} />
          <div className="grid grid-cols-2 gap-2">
            <NumberInput label={translate("Flag below", "تنبيه أقل من")} value={flagBelow} onChange={(v) => setFlagBelow(v === "" ? "" : Number(v))} step={0.05} decimalScale={2} disabled={dis} />
            <NumberInput label={translate("Flag above", "تنبيه أعلى من")} value={flagAbove} onChange={(v) => setFlagAbove(v === "" ? "" : Number(v))} step={0.05} decimalScale={2} disabled={dis} />
          </div>
          <PctInput label={translate("NPV discount rate", "معدل الخصم")} value={discountRate} onChange={setDiscountRate} disabled={dis} />
          <NumberInput label={translate("Inverter replacement year (C7)", "سنة استبدال العاكس")} value={replacementYear} onChange={(v) => setReplacementYear(v === "" ? "" : Number(v))} min={1} max={25} disabled={dis} />
          <div className="grid grid-cols-3 gap-2">
            <PctInput label={translate("Phase 1 (C9)", "المرحلة 1")} value={tpFirst} onChange={setTpFirst} disabled={dis} />
            <NumberInput label={translate("years", "سنوات")} value={tpYears} onChange={(v) => setTpYears(v === "" ? "" : Number(v))} min={1} max={24} disabled={dis} />
            <PctInput label={translate("then", "ثم")} value={tpThen} onChange={setTpThen} disabled={dis} />
          </div>
        </div>

        <div data-testid="grouping-factors">
          <h4 className="mb-1 text-sm font-semibold">{translate("AC cable grouping factors by number of parallel runs", "معاملات التجميع لكابلات التيار المتردد حسب عدد المسارات المتوازية")}</h4>
          <Alert color="orange" variant="light" p="xs" mb="xs">
            {translate(
              "Grouping factors are initial typical values for cables touching on a tray. Engineering must confirm the applicable correction factors against IEC 60364-5-52 and the cable manufacturer's datasheet before approving the design.",
              "معاملات التجميع قيم أولية نموذجية لكابلات متلامسة على حامل كابلات. يجب على الفريق الهندسي التحقق من معاملات التصحيح المطبقة وفق IEC 60364-5-52 ونشرة بيانات الشركة المصنعة للكابل قبل اعتماد التصميم.",
            )}
          </Alert>
          <p className="mb-2 text-xs text-gray-500">
            {translate(
              "Sizing rule: runs x cable rated current x 0.8 derating x grouping factor >= breaker rating. Each value must be above 0 and no greater than 1; new calculations use the saved values.",
              "قاعدة التحديد: عدد المسارات × التيار المقنن للكابل × 0.8 × معامل التجميع ≥ تيار القاطع. كل قيمة يجب أن تكون أكبر من 0 ولا تزيد عن 1؛ الحسابات الجديدة تستخدم القيم المحفوظة.",
            )}
          </p>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
            {RUNS.map((n) => (
              <NumberInput
                key={n}
                size="xs"
                label={translate(`${n} run${n > 1 ? "s" : ""}`, `${n} مسار`)}
                value={grouping[n]}
                onChange={(v) => setGrouping((p) => ({ ...p, [n]: v === "" ? "" : Number(v) }))}
                min={0.01}
                max={1}
                step={0.01}
                decimalScale={3}
                error={groupingError === n ? " " : undefined}
                disabled={dis}
                data-testid={`grouping-factor-${n}`}
              />
            ))}
          </div>
        </div>

        <div>
          <h4 className="mb-1 text-sm font-semibold">{translate("Exchange rates for supplier price lists (EGP per unit, C23)", "أسعار الصرف لقوائم أسعار الموردين (جنيه لكل وحدة)")}</h4>
          <div className="grid grid-cols-3 gap-2">
            {(["USD", "EUR", "CNY"] as const).map((c) => (
              <NumberInput key={c} size="xs" label={c} value={fx[c]} onChange={(v) => setFx((p) => ({ ...p, [c]: v === "" ? "" : Number(v) }))} min={0} decimalScale={4} placeholder={translate("not set", "غير محدد")} disabled={dis} />
            ))}
          </div>
          <p className="mt-1 text-xs text-gray-500">{translate("A foreign-currency row is blocked at import until its rate is set here.", "يُمنع استيراد صف بعملة أجنبية حتى يُحدد سعرها هنا.")}</p>
        </div>

        <div>
          <h4 className="mb-1 text-sm font-semibold">{translate("Deal Engine design and feasibility yield by region (C4), kWh/kWp/yr", "إنتاجية التصميم ودراسة الجدوى في محرك الصفقات حسب المنطقة")}</h4>
          <p className="mb-2 text-xs text-gray-500">
            {translate(
              "Used for the yearly generation, payback and feasibility of every proposal, and (divided by 365) for hybrid PV sizing. A region without its own value uses the default. A revision can still override it with a site value and its source. The quick-estimate yield below is separate.",
              "تُستخدم للإنتاج السنوي وفترة الاسترداد ودراسة الجدوى في كل عرض، و(مقسومة على 365) لتحديد حجم الألواح في الأنظمة الهجينة. المنطقة بدون قيمة خاصة تستخدم القيمة الافتراضية. ويمكن لكل نسخة استخدام قيمة خاصة بالموقع مع ذكر مصدرها. إنتاجية التقدير السريع أدناه منفصلة.",
            )}
          </p>
          <div className="overflow-x-auto">
            <Table verticalSpacing={4} fz="sm" miw={420}>
              <Table.Tbody>
                <Table.Tr>
                  <Table.Td className="font-medium">{translate("Default (any region)", "الافتراضي (أي منطقة)")}</Table.Td>
                  <Table.Td>
                    <NumberInput size="xs" value={yieldDefault} onChange={(v) => setYieldDefault(v === "" ? "" : Number(v))} min={800} max={2600} disabled={dis} />
                  </Table.Td>
                </Table.Tr>
                {REGIONS.map((r) => (
                  <Table.Tr key={r}>
                    <Table.Td>{r}</Table.Td>
                    <Table.Td>
                      <NumberInput
                        size="xs"
                        placeholder={String(yieldDefault || "")}
                        value={byRegion[r]}
                        onChange={(v) => setByRegion((p) => ({ ...p, [r]: v === "" ? "" : Number(v) }))}
                        min={800}
                        max={2600}
                        disabled={dis}
                      />
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </div>
          <NumberInput
            mt="sm"
            size="xs"
            maw={420}
            label={translate("Quick-estimate yield, kWh/kWp/yr (CRM size helper and website calculator)", "الإنتاجية للتقدير السريع (مساعد الحجم في CRM وحاسبة الموقع)")}
            description={translate(
              "One value for both, so they never differ. A change rebuilds the website. Proposals use the design yield above.",
              "قيمة واحدة للاثنين حتى لا تختلفا. أي تغيير يعيد بناء الموقع. العروض تستخدم الإنتاجية أعلاه."
            )}
            value={quickYield}
            onChange={(v) => setQuickYield(v === "" ? "" : Number(v))}
            min={800}
            max={2600}
            disabled={dis}
            data-testid="engine-quick-yield"
          />
        </div>

        {canManage && (
          <>
            <Textarea label={translate("Reason for the change (kept in the audit log)", "سبب التغيير (يُحفظ في السجل)")} value={note} onChange={(e) => setNote(e.currentTarget.value)} />
            <Button color="teal" loading={saving} onClick={save} className="self-start" data-testid="engine-settings-save">
              {translate("Save Deal Engine settings", "حفظ إعدادات محرك الصفقات")}
            </Button>
          </>
        )}
        {message && <p className={`text-sm ${message.ok ? "text-teal-700" : "text-red-600"}`}>{message.text}</p>}
      </div>
    </SectionCard>
  );
}
