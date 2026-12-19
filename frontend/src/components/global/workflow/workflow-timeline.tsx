import { useState } from "react";
import { useLanguage } from "@/context/LanguageContext";
import { solidIcons } from "@/components/icons";
import { formatDateAndTime } from "@/utils/helpers/date-formaters";
import { WorkflowDocument, WorkflowStageState, WorkflowTimelineStage } from "@/types/workflow";
import { HISTORY_LABELS, responsibleNames, stageName, STAGE_STATE_LABELS, timeSince, tr } from "./workflow-labels";
import WorkflowHistoryList from "./workflow-history";

const MARK: Record<WorkflowStageState, { circle: string; icon?: keyof typeof solidIcons }> = {
  completed: { circle: "border-transparent bg-[var(--mantine-color-green-light)] text-[var(--mantine-color-green-light-color)]", icon: "Check" },
  current: { circle: "border-[var(--mantine-color-blue-filled)] bg-[var(--mantine-color-blue-light)] text-[var(--mantine-color-blue-light-color)]" },
  rejected: { circle: "border-transparent bg-[var(--mantine-color-red-light)] text-[var(--mantine-color-red-light-color)]", icon: "XMark" },
  returned: { circle: "border-transparent bg-[var(--mantine-color-orange-light)] text-[var(--mantine-color-orange-light-color)]", icon: "Return" },
  pending: { circle: "border-line-strong bg-surface text-ink-muted" },
};

/**
 * Where the document is: every stage in order with its state, who is responsible, and when it was
 * finished. Selecting a stage opens its details and history (when the user may see them).
 */
export default function WorkflowTimeline({ document: doc }: { document: WorkflowDocument }) {
  const { language, translate } = useLanguage();
  const [openCode, setOpenCode] = useState<string | null>(null);
  const open = doc.stages.find((s) => s.code === openCode) || null;
  const finished = doc.status === "posted";

  // A posted document has no current stage: its last stage reads as completed.
  const stateOf = (s: WorkflowTimelineStage): WorkflowStageState => (finished && s.state === "current" ? "completed" : s.state);

  return (
    <div className="flex flex-col gap-3" data-testid="workflow-timeline">
      <ol className="flex flex-col gap-1 lg:flex-row lg:gap-0 lg:overflow-x-auto lg:pb-1">
        {doc.stages.map((s, i) => {
          const state = stateOf(s);
          const mark = MARK[state];
          const Icon = mark.icon ? solidIcons[mark.icon] : null;
          const names = responsibleNames(language, s.responsible);
          const selected = openCode === s.code;
          return (
            <li key={s.code} className="lg:min-w-[150px] lg:flex-1" data-testid={`workflow-stage-${s.code}`} data-state={state}>
              <button
                type="button"
                onClick={() => setOpenCode(selected ? null : s.code)}
                aria-expanded={selected}
                className={`flex w-full gap-3 rounded-md p-2 text-start outline-none transition-colors hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-primary-400 lg:flex-col lg:gap-2 ${selected ? "bg-surface-subtle" : ""}`}
              >
                <span className="flex shrink-0 items-center gap-2">
                  <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-xs font-semibold ${mark.circle}`}>{Icon ? <Icon size={13} aria-hidden /> : i + 1}</span>
                  {i < doc.stages.length - 1 && <span aria-hidden className={`hidden h-px w-full flex-1 lg:block ${state === "completed" ? "bg-[var(--mantine-color-green-light-color)]" : "bg-line-strong"}`} />}
                </span>
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className={`break-words text-sm ${state === "current" ? "font-semibold text-ink" : "font-medium text-ink-secondary"}`}>{stageName(language, s)}</span>
                  <span className="text-xs text-ink-muted">
                    {tr(language, STAGE_STATE_LABELS[state].label)}
                    {s.finishedAt && state !== "current" ? ` · ${formatDateAndTime(s.finishedAt, language)}` : state === "current" && s.enteredAt ? ` · ${timeSince(s.enteredAt, language)}` : ""}
                  </span>
                  <span className="truncate text-xs text-ink-muted" title={(s.by?.name && state !== "current" ? [s.by.name] : names).join(", ")}>
                    {s.by?.name && state !== "current" ? s.by.name : names.join(", ") || translate("Nobody", "لا أحد")}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>

      {open && (
        <section className="rsv-fade-in flex flex-col gap-3 rounded-lg border border-line bg-surface p-4" data-testid="workflow-stage-details" aria-label={stageName(language, open)}>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h4>{stageName(language, open)}</h4>
              {open.description && <p className="text-xs text-ink-muted">{open.description}</p>}
            </div>
            <button type="button" onClick={() => setOpenCode(null)} aria-label={translate("Close", "إغلاق")} className="shrink-0 rounded-md p-1.5 text-ink-muted hover:bg-surface-hover">
              <solidIcons.XMark size={16} aria-hidden />
            </button>
          </div>
          <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <Detail label={translate("Responsible", "المسؤول")} value={responsibleNames(language, open.responsible).join(", ") || "-"} />
            <Detail label={translate("Entered", "بدأت")} value={open.enteredAt ? formatDateAndTime(open.enteredAt, language) : "-"} />
            <Detail label={translate("Finished", "انتهت")} value={open.finishedAt ? formatDateAndTime(open.finishedAt, language) : "-"} />
            <Detail label={translate("Finished by", "أنهاها")} value={open.by?.name ? `${open.by.name}${open.action && HISTORY_LABELS[open.action] ? ` (${tr(language, HISTORY_LABELS[open.action].label)})` : ""}` : "-"} />
            {open.requiredFields.length > 0 && <Detail label={translate("Required here", "مطلوب هنا")} value={open.requiredFields.map((f) => tr(language, f.label)).join(", ")} />}
          </dl>
          {open.canViewHistory ? (
            <WorkflowHistoryList instanceId={doc._id} stage={open.code} revision={doc.revision} stages={doc.stages} />
          ) : (
            <p className="text-sm text-ink-muted">{translate("The history of this stage is visible to the people who work on it.", "سجل هذه المرحلة متاح لمن يعملون عليها.")}</p>
          )}
        </section>
      )}
    </div>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-ink-muted">{label}</dt>
      <dd className="break-words text-ink">{value}</dd>
    </div>
  );
}
