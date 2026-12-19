import { Link } from "react-router-dom";
import { useLanguage } from "@/context/LanguageContext";
import { outlineIcons } from "@/components/icons";
import { WorkflowModuleKey } from "@/types/workflow";
import { workflowDashboardPath } from "./workflow-labels";
import { useWorkflowEntry } from "./use-workflow";

/**
 * On a module's list page while its workflow is active: where the documents still on their way are.
 * Renders nothing otherwise.
 */
export default function WorkflowNotice({ module, hasImport = false }: { module: WorkflowModuleKey; hasImport?: boolean }) {
  const { translate } = useLanguage();
  const { entry } = useWorkflowEntry(module);
  if (!entry.active) return null;
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-line bg-surface-subtle px-3 py-2 text-xs text-ink-secondary" data-testid="workflow-notice">
      <outlineIcons.InfoCircle size={15} className="shrink-0 text-ink-muted" aria-hidden />
      <span>
        {translate("New documents go through an approval workflow before they are final.", "تمر المستندات الجديدة بسير عمل للاعتماد قبل أن تصبح نهائية.")}
        {hasImport && ` ${translate("File import is paused meanwhile.", "الاستيراد من الملفات متوقف خلال ذلك.")}`}
      </span>
      <Link to={`${workflowDashboardPath}?section=all&module=${module}`} className="font-medium text-primary-600 hover:underline dark:text-primary-400">
        {translate("Open documents in workflow", "عرض المستندات في سير العمل")}
      </Link>
    </p>
  );
}
