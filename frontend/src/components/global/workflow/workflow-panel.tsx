import { useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { formatDateAndTime } from "@/utils/helpers/date-formaters";
import { WorkflowDocument, WorkflowModuleKey } from "@/types/workflow";
import { workflowDocumentPath } from "./workflow-labels";
import WorkflowStatusBadge from "./workflow-status";
import WorkflowTimeline from "./workflow-timeline";
import WorkflowActions from "./workflow-actions";
import WorkflowHistoryList from "./workflow-history";
import { useDocumentWorkflow } from "./use-workflow";

/** The panel with its own loading, for pages whose other buttons do not depend on the workflow. */
export function DocumentWorkflowPanel({ module, documentId }: { module: WorkflowModuleKey; documentId?: string }) {
  const { workflow, setWorkflow, reload } = useDocumentWorkflow(module, documentId);
  return <WorkflowPanel workflow={workflow} onChange={setWorkflow} onReload={reload} />;
}

/**
 * The workflow of a document on its own page (expense, sales invoice, purchase order, purchase
 * invoice, journal entry): status, timeline, the actions still open, and the full activity history.
 * Renders nothing for a document that never went through a workflow.
 */
export default function WorkflowPanel({ workflow, onChange, onReload }: { workflow: WorkflowDocument | null; onChange: (doc: WorkflowDocument) => void; onReload: () => void }) {
  const { language, translate } = useLanguage();
  const [showHistory, setShowHistory] = useState(false);
  if (!workflow) return null;
  const stage = workflow.stages.find((s) => s.code === workflow.currentStage);

  return (
    <section className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-4 sm:p-5" data-testid="workflow-panel" aria-label={translate("Workflow", "سير العمل")}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold text-ink">{translate("Workflow", "سير العمل")}</h3>
        <WorkflowStatusBadge status={workflow.status} stage={stage} />
        <span className="text-xs text-ink-muted">
          {workflow.postedAt
            ? translate(`Posted by ${workflow.postedBy?.name || "-"} on ${formatDateAndTime(workflow.postedAt, language)}`, `رحّله ${workflow.postedBy?.name || "-"} في ${formatDateAndTime(workflow.postedAt, language)}`)
            : `${workflow.definition.name} v${workflow.definition.version}`}
        </span>
        <Link to={workflowDocumentPath(workflow._id)} className="ms-auto text-xs font-medium text-primary-600 hover:underline dark:text-primary-400">
          {workflow.number}
        </Link>
      </div>
      <WorkflowTimeline document={workflow} />
      <WorkflowActions document={workflow} onChange={onChange} onReload={onReload} />
      <div>
        <Button size="compact-xs" variant="subtle" onClick={() => setShowHistory((v) => !v)} aria-expanded={showHistory} data-testid="workflow-toggle-history">
          {showHistory ? translate("Hide activity history", "إخفاء سجل النشاط") : translate("Show activity history", "عرض سجل النشاط")}
        </Button>
        {showHistory && (
          <div className="mt-3">
            <WorkflowHistoryList instanceId={workflow._id} revision={workflow.revision} stages={workflow.stages} partial={workflow.stages.some((s) => s.enteredAt && !s.canViewHistory)} />
          </div>
        )}
      </div>
    </section>
  );
}
