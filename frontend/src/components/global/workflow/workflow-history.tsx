import { useEffect, useState } from "react";
import { Badge } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import LoadingSection from "@/components/ui/sections/loading";
import ErrorAlert from "@/components/ui/error-alert";
import { formatDateAndTime } from "@/utils/helpers/date-formaters";
import { getRoleLabel } from "@/utils/constants/roles";
import { Role } from "@/types/user";
import { WorkflowHistoryRow, WorkflowTimelineStage } from "@/types/workflow";
import { failureMessage, HISTORY_LABELS, stageName, tr } from "./workflow-labels";

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.map((v) => (typeof v === "string" ? v : "")).filter(Boolean) : [];

/**
 * Who did what, when and why - newest first. `stage` limits it to one stage; the server leaves out
 * stages the user may not see, and `partial` says so. `revision` reloads it after an action.
 */
export default function WorkflowHistoryList({
  instanceId,
  stage,
  revision,
  stages = [],
  partial = false,
}: {
  instanceId: string;
  stage?: string;
  revision: number;
  stages?: WorkflowTimelineStage[];
  partial?: boolean;
}) {
  const { language, translate } = useLanguage();
  const privateRequest = usePrivateRequest();
  const [rows, setRows] = useState<WorkflowHistoryRow[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    setError("");
    privateRequest({ url: `workflow/instances/${instanceId}/history`, params: stage ? { stage } : {}, language })
      .then((res) => !cancelled && setRows(res?.data || []))
      .catch((err) => !cancelled && setError(failureMessage(err, language)));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instanceId, stage, revision, language]);

  if (error) return <ErrorAlert error={error} />;
  if (!rows) return <LoadingSection variant="inline" />;
  // The name a stage had when the step was recorded; its Arabic name is only on the stage itself.
  const nameOf = (code?: string | null, recorded?: string | null) =>
    (language === "ar-EG" &&
      stageName(
        language,
        stages.find((s) => s.code === code),
      )) ||
    recorded ||
    code ||
    "";

  const note = partial && (
    <p className="text-xs text-ink-muted" data-testid="workflow-history-partial">
      {translate(
        "Steps from stages you do not have access to are not listed.",
        "لا تظهر هنا خطوات المراحل التي لا تملك صلاحية الاطلاع عليها.",
      )}
    </p>
  );
  if (!rows.length)
    return (
      note || <p className="text-sm text-ink-muted">{translate("Nothing has happened here yet.", "لم يحدث شيء هنا بعد.")}</p>
    );

  return (
    <div className="flex flex-col gap-3">
      {note}
      <ol className="flex flex-col divide-y divide-line" data-testid="workflow-history">
        {rows.map((r) => {
          const kind = HISTORY_LABELS[r.action] || { label: { en: r.action, ar: r.action }, color: "gray" };
          const moved = r.fromStage && r.toStage && r.fromStage !== r.toStage;
          const files = strings(r.metadata?.files);
          const assignee = typeof r.metadata?.assigneeName === "string" ? r.metadata.assigneeName : "";
          const failure = typeof r.metadata?.message === "string" ? r.metadata.message : "";
          return (
            <li key={r._id} className="flex flex-col gap-1 py-2.5 text-sm first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <Badge color={kind.color} variant="light" size="sm" radius="sm" className="min-w-max normal-case">
                  {tr(language, kind.label)}
                </Badge>
                <span className="font-medium text-ink">{r.performedByName || translate("System", "النظام")}</span>
                {r.performedByRole && (
                  <span className="text-xs text-ink-muted">{getRoleLabel(r.performedByRole as Role, language)}</span>
                )}
                <time className="ms-auto text-xs text-ink-muted" dateTime={r.at}>
                  {formatDateAndTime(r.at, language)}
                </time>
              </div>
              {moved ? (
                <span className="text-xs text-ink-muted">
                  {translate(
                    `From "${nameOf(r.fromStage, r.fromStageName)}" to "${nameOf(r.toStage, r.toStageName)}"`,
                    `من "${nameOf(r.fromStage, r.fromStageName)}" إلى "${nameOf(r.toStage, r.toStageName)}"`,
                  )}
                </span>
              ) : (
                (r.fromStageName || r.toStageName) && (
                  <span className="text-xs text-ink-muted">
                    {nameOf(r.fromStage || r.toStage, r.fromStageName || r.toStageName)}
                  </span>
                )
              )}
              {assignee && (
                <span className="text-xs text-ink-muted">
                  {translate(`Assigned to ${assignee}`, `أُسند إلى ${assignee}`)}
                </span>
              )}
              {files.length > 0 && (
                <span className="break-words text-xs text-ink-muted" dir="auto">
                  {files.join(", ")}
                </span>
              )}
              {(r.comment || failure) && (
                <p
                  className="whitespace-pre-wrap break-words rounded-md bg-surface-subtle px-3 py-2 text-ink-secondary"
                  dir="auto"
                >
                  {r.comment || failure}
                </p>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
