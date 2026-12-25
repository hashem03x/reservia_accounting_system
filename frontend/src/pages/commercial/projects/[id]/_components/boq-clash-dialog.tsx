import { useState } from "react";
import { Button, SegmentedControl, Select } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import Modal from "@/components/ui/modal";
import { BUILT_IN_CATEGORIES } from "../../../_shared/categories";

export type LineDecision = { manualLineId: string; component: string; decision: "manual" | "generated" | "both" };
type ClashLine = { _id?: string; manualLineId?: string; component: string; qty?: number | null; unit?: string | null; total?: number | null };
export type ClashPair = { section: string; manual: ClashLine[]; generated: ClashLine[] };

const idOf = (l: ClashLine) => String(l.manualLineId || l._id || "");
const words = (s: string) => s.toLowerCase().split(/\W+/).filter((w) => w.length > 3);
/** A starting suggestion only: the single generated line of the section, else one sharing a word. */
const suggest = (line: ClashLine, generated: ClashLine[]) =>
  generated.length === 1 ? generated[0].component : generated.find((g) => words(g.component).some((w) => words(line.component).includes(w)))?.component || null;

/**
 * B-17: manual and generated lines of the same section side by side. The user picks for every matched
 * pair; a manual line with no match is kept beside the generated lines.
 */
export default function BoqClashDialog({ pairs, onResolve, onCancel }: { pairs: ClashPair[]; onResolve: (decisions: LineDecision[]) => void; onCancel: () => void }) {
  const { translate } = useLanguage();
  const [choice, setChoice] = useState<Record<string, { component: string | null; decision: LineDecision["decision"] | null }>>(() =>
    Object.fromEntries(pairs.flatMap((p) => p.manual.map((m) => [idOf(m), { component: suggest(m, p.generated), decision: null }])))
  );
  const label = (key: string) => {
    const s = BUILT_IN_CATEGORIES.flatMap((c) => c.sections).find((x) => x.key === key);
    return s ? translate(s.en, s.ar) : key;
  };
  const text = (l: ClashLine) =>
    [l.component, [l.qty, l.unit].filter((v) => v !== null && v !== undefined).join(" "), typeof l.total === "number" && l.total > 0 ? l.total.toLocaleString("en-US") : null].filter(Boolean).join(" - ");
  const decisions = () => Object.entries(choice).flatMap(([manualLineId, c]) => (c.component && c.decision ? [{ manualLineId, component: c.component, decision: c.decision }] : []));
  const open = Object.values(choice).filter((c) => c.component && !c.decision).length;

  return (
    <Modal opened onClose={onCancel} size="xl" title={translate("Manual and generated lines", "البنود اليدوية والمولدة")}>
      <div className="flex flex-col gap-3" data-testid="clash-dialog">
        <p className="text-sm text-gray-600">{translate("For each manual line choose the generated line it stands for, and which to keep. Nothing is replaced without your choice.", "لكل بند يدوي اختر البند المولد المقابل وأيهما يبقى. لا يُستبدل شيء بدون اختيارك.")}</p>
        {pairs.map((p) => (
          <div key={p.section} className="flex flex-col gap-2">
            <div className="text-sm font-semibold">{label(p.section)}</div>
            {p.manual.map((m) => {
              const c = choice[idOf(m)];
              const set = (patch: Partial<typeof c>) => setChoice((all) => ({ ...all, [idOf(m)]: { ...all[idOf(m)], ...patch } }));
              return (
                <div key={idOf(m)} className="grid grid-cols-1 gap-2 rounded-md border border-gray-100 p-2 sm:grid-cols-2" data-testid={`clash-${idOf(m)}`}>
                  <div className="text-sm">
                    <div className="text-xs text-gray-500">{translate("Manual line", "بند يدوي")}</div>
                    {text(m)}
                  </div>
                  <Select
                    size="xs"
                    label={translate("Generated line", "البند المولد")}
                    placeholder={translate("No matching line - keep both", "لا يوجد مقابل - الإبقاء على الاثنين")}
                    data={p.generated.map((g) => ({ value: g.component, label: text(g) }))}
                    value={c?.component || null}
                    onChange={(v) => set({ component: v, decision: null })}
                    clearable
                  />
                  {/* Remounted per match: the highlight would otherwise stay on the old choice. */}
                  <SegmentedControl
                    key={c?.component || ""}
                    className="sm:col-span-2"
                    size="xs"
                    fullWidth
                    disabled={!c?.component}
                    value={c?.component ? c.decision || "" : "both"}
                    onChange={(v) => set({ decision: v as LineDecision["decision"] })}
                    data={[
                      { value: "manual", label: translate("Keep manual", "الإبقاء على اليدوي") },
                      { value: "generated", label: translate("Use generated", "استخدام المولد") },
                      { value: "both", label: translate("Keep both", "الإبقاء على الاثنين") },
                    ]}
                  />
                  {c?.component && c.decision === "both" && <p className="text-xs text-amber-700 dark:text-amber-400 sm:col-span-2">{translate("Both are counted in the cost", "يُحتسب الاثنان في التكلفة")}</p>}
                </div>
              );
            })}
          </div>
        ))}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {open > 0 && (
            <span className="me-auto text-sm text-gray-600" data-testid="clash-left">
              {translate(`Choose for each pair: ${open} left`, `اختر لكل زوج: المتبقي ${open}`)}
            </span>
          )}
          <Button variant="default" onClick={onCancel}>
            {translate("Cancel", "إلغاء")}
          </Button>
          <Button color="teal" disabled={open > 0} onClick={() => onResolve(decisions())} data-testid="clash-confirm">
            {translate("Continue", "متابعة")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
