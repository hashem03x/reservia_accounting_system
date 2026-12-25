import { useEffect, useState } from "react";
import dayjs from "dayjs";
import { ActionIcon, Alert, Badge, Button, Modal, NumberInput, Table, TextInput, Textarea } from "@mantine/core";
import errorMessage from "@/utils/helpers/error-message";
import { useLanguage } from "@/context/LanguageContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import SectionCard from "@/components/ui/section-card";
import { DataTableContainer, dataTableHeadClassName } from "@/components/ui/data-table";
import { DealEngineSettings, RegionTableRow } from "@/types/commercial";

type Num = number | "";
type AreaDraft = { name: string; distanceKm: Num };
export type SunTables = { worstMonthByRegion: Record<string, number>; yearlyByRegion: Record<string, number> };
const SUN_COLUMNS = [
  { key: "worstMonthByRegion", en: "Worst-month sun, kWh/m²/day", ar: "إشعاع أسوأ شهر، ك.و.س/م²/يوم" },
  { key: "yearlyByRegion", en: "Yearly average sun, kWh/m²/day", ar: "متوسط الإشعاع السنوي، ك.و.س/م²/يوم" },
] as const;

/**
 * Region Management (18 Dec 2026) - the Pricing Config "Regions & Yield" table: every Rates region
 * with its areas, the distance band each area falls in, the region's own yield and when it last
 * changed. Each region is edited on its own, so changing one region's yield never changes another's
 * (the backend merges per region). Region labels are display names only - transport is priced by the
 * Near / Medium / Far band (Rates Matrix), never by the region name.
 *
 * `areasEditable`: the area lists and band limits are shared by every project, so they are edited on
 * the global configuration only; a project's own configuration can still set its own yields.
 */
export default function RegionsYieldCard({
  regions,
  engine,
  canManage,
  onSaved,
  endpoint = "commercial/pricing-config",
  areasEditable = true,
  sun,
}: {
  regions: RegionTableRow[];
  engine: DealEngineSettings;
  canManage: boolean;
  onSaved: () => void;
  endpoint?: string;
  areasEditable?: boolean;
  /** PB-08: the two sun columns (Pricing Config `scopes.shared.sun`), edited on the global configuration only. */
  sun?: SunTables;
}) {
  const { translate, language } = useLanguage();
  const privateRequest = usePrivateRequest();
  const [editing, setEditing] = useState<RegionTableRow | null>(null);
  const [yieldValue, setYieldValue] = useState<Num>("");
  const [areas, setAreas] = useState<AreaDraft[]>([]);
  const [note, setNote] = useState("");
  const [sunValues, setSunValues] = useState<Record<keyof SunTables, Num>>({ worstMonthByRegion: "", yearlyByRegion: "" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [nearMax, setNearMax] = useState<Num>(engine.distanceBands?.nearMaxKm ?? 150);
  const [mediumMax, setMediumMax] = useState<Num>(engine.distanceBands?.mediumMaxKm ?? 400);
  const [bandNote, setBandNote] = useState("");
  const [bandSaving, setBandSaving] = useState(false);
  const [bandError, setBandError] = useState<string | null>(null);

  useEffect(() => {
    setNearMax(engine.distanceBands?.nearMaxKm ?? 150);
    setMediumMax(engine.distanceBands?.mediumMaxKm ?? 400);
  }, [engine]);

  const open = (r: RegionTableRow) => {
    setEditing(r);
    setYieldValue(r.yield.own ?? "");
    setAreas(r.areas.map((a) => ({ name: a.name, distanceKm: a.distanceKm ?? "" })));
    setNote("");
    setError(null);
    setSunValues({ worstMonthByRegion: sun?.worstMonthByRegion[r.region] ?? "", yearlyByRegion: sun?.yearlyByRegion[r.region] ?? "" });
  };

  const areasChanged = (r: RegionTableRow) =>
    JSON.stringify(areas.map((a) => [a.name.trim(), a.distanceKm])) !== JSON.stringify(r.areas.map((a) => [a.name, a.distanceKm ?? ""]));

  async function saveRegion() {
    if (!editing) return;
    setError(null);
    if (areasEditable && areas.some((a) => !a.name.trim() || a.distanceKm === "")) {
      setError(translate("Every area needs a name and its road distance from Cairo (km).", "كل منطقة فرعية تحتاج إلى اسم والمسافة بالطريق من القاهرة (كم)."));
      return;
    }
    const enginePatch: Record<string, unknown> = { yield: { byRegion: { [editing.region]: yieldValue === "" ? null : yieldValue } } };
    if (areasEditable && areasChanged(editing)) enginePatch.regionAreas = { [editing.region]: areas.map((a) => ({ name: a.name.trim(), distanceKm: a.distanceKm })) };
    // The stored tables replace the defaults, so the whole table goes back with this one region changed.
    const sunPatch: Partial<SunTables> = {};
    if (sun && areasEditable) {
      for (const { key } of SUN_COLUMNS) {
        const value = sunValues[key];
        if (value === (sun[key][editing.region] ?? "")) continue;
        const table = { ...sun[key] };
        if (value === "") delete table[editing.region];
        else table[editing.region] = value;
        sunPatch[key] = table;
      }
    }
    setSaving(true);
    try {
      await privateRequest({ url: endpoint, method: "PUT", language, data: { note: note || `Region ${editing.region}`, engine: enginePatch, ...(Object.keys(sunPatch).length ? { scopes: { shared: { sun: sunPatch } } } : {}) } });
      setMessage(translate(`${editing.region} saved. New calculations use it; existing revisions keep their figures until recalculated.`, `تم حفظ ${editing.region}. الحسابات الجديدة تستخدمها؛ وتحتفظ النسخ الحالية بأرقامها حتى إعادة الحساب.`));
      setEditing(null);
      onSaved();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  async function saveBands() {
    setBandError(null);
    if (nearMax === "" || mediumMax === "" || !(Number(nearMax) < Number(mediumMax))) {
      setBandError(translate("The Near limit must be below the Medium limit.", "يجب أن يكون حد القريبة أقل من حد المتوسطة."));
      return;
    }
    setBandSaving(true);
    try {
      await privateRequest({ url: endpoint, method: "PUT", language, data: { note: bandNote || "Distance band limits", engine: { distanceBands: { nearMaxKm: nearMax, mediumMaxKm: mediumMax } } } });
      setBandNote("");
      onSaved();
    } catch (e) {
      setBandError(errorMessage(e));
    } finally {
      setBandSaving(false);
    }
  }

  const dis = !canManage;
  const limits = engine.distanceBands ?? { nearMaxKm: 150, mediumMaxKm: 400 };
  const transportLabel = (r: RegionTableRow) => (r.transportBasis === "cairo" ? translate("Cairo rates", "أسعار القاهرة") : r.bands.join(" / ") || "—");
  const yieldLabel = (r: RegionTableRow) => {
    if (r.yield.own != null) return translate("own value", "قيمة خاصة");
    if (r.yield.followsRegion) return translate(`follows ${r.yield.followsRegion}`, `تتبع ${r.yield.followsRegion}`);
    return translate("Egypt default", "الافتراضي لمصر");
  };

  return (
    <SectionCard title={translate("Regions & yield", "المناطق والإنتاجية")}>
      <div className="flex flex-col gap-3" data-testid="regions-yield">
        <p className="text-xs text-ink-muted">
          {translate(
            `Each region keeps its own name, areas and yield. Transport is priced by the distance band of the project's area (Near up to ${limits.nearMaxKm} km, Medium up to ${limits.mediumMaxKm} km, Far above), so several regions share one band's rates in the Rates Matrix. A region without its own yield uses the region it follows, else the Egypt default (${engine.yield.defaultKwhPerKwp}). Proposals record the yield and region they were calculated with.`,
            `لكل منطقة اسمها ومناطقها الفرعية وإنتاجيتها. يُسعّر النقل حسب فئة مسافة المنطقة الفرعية للمشروع (قريبة حتى ${limits.nearMaxKm} كم، متوسطة حتى ${limits.mediumMaxKm} كم، بعيدة بعد ذلك)، فتشترك عدة مناطق في أسعار الفئة نفسها في مصفوفة الأسعار. المنطقة بدون إنتاجية خاصة تستخدم المنطقة التي تتبعها، وإلا القيمة الافتراضية لمصر (${engine.yield.defaultKwhPerKwp}).`,
          )}
        </p>
        {message && (
          <Alert color="green" variant="light" p="xs" withCloseButton onClose={() => setMessage(null)}>
            {message}
          </Alert>
        )}
        <DataTableContainer>
          <Table className="min-w-[960px] text-sm" verticalSpacing="xs">
            <Table.Thead className={dataTableHeadClassName}>
              <Table.Tr>
                <Table.Th>{translate("Region", "المنطقة")}</Table.Th>
                <Table.Th>{translate("Included areas (road km from Cairo)", "المناطق الفرعية (كم بالطريق من القاهرة)")}</Table.Th>
                <Table.Th>{translate("Distance band", "فئة المسافة")}</Table.Th>
                <Table.Th>{translate("Yield, kWh/kWp/yr", "الإنتاجية، ك.و.س/ك.و ذروة/سنة")}</Table.Th>
                {sun && SUN_COLUMNS.map((c) => <Table.Th key={c.key}>{translate(c.en, c.ar)}</Table.Th>)}
                <Table.Th>{translate("Last updated", "آخر تحديث")}</Table.Th>
                <Table.Th>{translate("Actions", "إجراءات")}</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {regions.map((r, i) => (
                <Table.Tr key={r.region} data-testid={`region-row-${i}`}>
                  <Table.Td className="whitespace-nowrap font-medium">{r.region}</Table.Td>
                  <Table.Td>
                    <div className="flex flex-wrap gap-1">
                      {r.areas.map((a) => (
                        <Badge key={a.name} variant="light" color="gray" size="sm" className="normal-case">
                          {a.name}
                          {a.distanceKm != null ? ` · ${a.distanceKm} km` : ""}
                          {r.transportBasis === "distance" && a.band ? ` · ${a.band}` : ""}
                        </Badge>
                      ))}
                    </div>
                  </Table.Td>
                  <Table.Td className="whitespace-nowrap">{transportLabel(r)}</Table.Td>
                  <Table.Td className="whitespace-nowrap" data-testid={`region-yield-${i}`}>
                    <span className="font-medium">{r.yield.effective}</span> <span className="text-xs text-ink-muted">({yieldLabel(r)})</span>
                  </Table.Td>
                  {sun &&
                    SUN_COLUMNS.map((c) => (
                      <Table.Td key={c.key} data-testid={`region-${c.key}-${i}`}>
                        {sun[c.key][r.region] ?? <span className="text-xs text-ink-muted">{translate("regional value not entered, Cairo used", "قيمة المنطقة غير مدخلة، تُستخدم قيمة القاهرة")}</span>}
                      </Table.Td>
                    ))}
                  <Table.Td className="whitespace-nowrap text-xs text-ink-muted">{r.yield.updatedAt ? dayjs(r.yield.updatedAt).format("DD MMM YYYY HH:mm") : "—"}</Table.Td>
                  <Table.Td>
                    <Button size="compact-xs" variant="light" onClick={() => open(r)} disabled={dis} data-testid={`region-edit-${i}`}>
                      {translate("Edit", "تعديل")}
                    </Button>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </DataTableContainer>

        {areasEditable && (
          <div className="flex flex-wrap items-end gap-3" data-testid="band-limits">
            <NumberInput size="xs" w={170} label={translate("Near: up to (km)", "قريبة: حتى (كم)")} value={nearMax} min={1} max={2000} onChange={(v) => setNearMax(v === "" ? "" : Number(v))} disabled={dis} />
            <NumberInput size="xs" w={170} label={translate("Medium: up to (km)", "متوسطة: حتى (كم)")} value={mediumMax} min={1} max={3000} onChange={(v) => setMediumMax(v === "" ? "" : Number(v))} disabled={dis} />
            <TextInput size="xs" className="min-w-[220px] flex-1" label={translate("Reason for the change", "سبب التغيير")} value={bandNote} onChange={(e) => setBandNote(e.currentTarget.value)} disabled={dis} />
            <Button size="xs" onClick={saveBands} loading={bandSaving} disabled={dis || (nearMax === limits.nearMaxKm && mediumMax === limits.mediumMaxKm)}>
              {translate("Save band limits", "حفظ حدود الفئات")}
            </Button>
            {bandError && <p className="w-full text-xs text-red-600">{bandError}</p>}
          </div>
        )}
      </div>

      <Modal opened={!!editing} onClose={() => setEditing(null)} title={editing ? translate(`Edit ${editing.region}`, `تعديل ${editing.region}`) : ""} size="lg">
        {editing && (
          <div className="flex flex-col gap-3" data-testid="region-edit-modal">
            <NumberInput
              label={translate("Yield, kWh/kWp/yr", "الإنتاجية، ك.و.س/ك.و ذروة/سنة")}
              description={translate(
                `Leave blank to use ${editing.yieldFrom ? editing.yieldFrom : "the Egypt default"}. Changing this region does not change any other region.`,
                `اتركها فارغة لاستخدام ${editing.yieldFrom ? editing.yieldFrom : "القيمة الافتراضية لمصر"}. تغيير هذه المنطقة لا يغيّر أي منطقة أخرى.`,
              )}
              placeholder={String(editing.yield.followsRegion || editing.yield.own == null ? editing.yield.effective : engine.yield.defaultKwhPerKwp)}
              value={yieldValue}
              min={800}
              max={2600}
              onChange={(v) => setYieldValue(v === "" ? "" : Number(v))}
              data-testid="region-yield-input"
            />
            {sun && areasEditable && (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {SUN_COLUMNS.map((c) => (
                  <NumberInput
                    key={c.key}
                    label={translate(c.en, c.ar)}
                    description={translate("Blank: the Cairo value is used.", "فارغ: تُستخدم قيمة القاهرة.")}
                    value={sunValues[c.key]}
                    min={1}
                    max={8}
                    decimalScale={2}
                    onChange={(v) => setSunValues((s) => ({ ...s, [c.key]: v === "" ? "" : Number(v) }))}
                    data-testid={`region-input-${c.key}`}
                  />
                ))}
              </div>
            )}
            {areasEditable ? (
              <div className="flex flex-col gap-2">
                <p className="text-sm font-medium">{translate("Areas and road distance from Cairo", "المناطق الفرعية والمسافة بالطريق من القاهرة")}</p>
                {areas.map((a, n) => (
                  <div key={n} className="flex items-end gap-2">
                    <TextInput size="xs" className="flex-1" label={n === 0 ? translate("Area", "المنطقة الفرعية") : undefined} value={a.name} onChange={(e) => { const v = e.currentTarget.value; setAreas((p) => p.map((x, j) => (j === n ? { ...x, name: v } : x))); }} data-testid={`region-area-name-${n}`} />
                    <NumberInput size="xs" w={140} label={n === 0 ? translate("km from Cairo", "كم من القاهرة") : undefined} value={a.distanceKm} min={0} max={3000} decimalScale={1} onChange={(v) => setAreas((p) => p.map((x, j) => (j === n ? { ...x, distanceKm: v === "" ? "" : Number(v) } : x)))} data-testid={`region-area-km-${n}`} />
                    <ActionIcon variant="subtle" color="red" aria-label={translate("Remove area", "حذف المنطقة الفرعية")} onClick={() => setAreas((p) => p.filter((_, j) => j !== n))} disabled={areas.length <= 1}>
                      ×
                    </ActionIcon>
                  </div>
                ))}
                <Button size="compact-xs" variant="subtle" className="self-start" onClick={() => setAreas((p) => [...p, { name: "", distanceKm: "" }])} data-testid="region-area-add">
                  {translate("+ Add area", "+ إضافة منطقة فرعية")}
                </Button>
                <p className="text-xs text-ink-muted">
                  {translate(
                    "A new area uses the band its distance falls in - no new transport rates are needed. An area may belong to one region only. Projects already saved keep their area and are repriced only when they are next recalculated.",
                    "المنطقة الفرعية الجديدة تستخدم فئة مسافتها - لا حاجة لأسعار نقل جديدة. المنطقة الفرعية تتبع منطقة واحدة فقط. المشاريع المحفوظة تحتفظ بمنطقتها ولا يُعاد تسعيرها إلا عند إعادة الحساب.",
                  )}
                </p>
              </div>
            ) : (
              <p className="text-xs text-ink-muted">{translate("Areas and distances are set on the global Pricing Config.", "المناطق الفرعية والمسافات تُحدد في إعدادات التسعير العامة.")}</p>
            )}
            <Textarea label={translate("Reason for the change", "سبب التغيير")} value={note} onChange={(e) => setNote(e.currentTarget.value)} autosize minRows={2} data-testid="region-note" />
            {error && (
              <Alert color="red" variant="light" p="xs">
                {error}
              </Alert>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="default" onClick={() => setEditing(null)}>
                {translate("Cancel", "إلغاء")}
              </Button>
              <Button onClick={saveRegion} loading={saving} data-testid="region-save">
                {translate("Save", "حفظ")}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </SectionCard>
  );
}

