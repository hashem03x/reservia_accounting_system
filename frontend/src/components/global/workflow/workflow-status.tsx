import { Badge } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { WorkflowStatus } from "@/types/workflow";
import { statusOf, tr } from "./workflow-labels";

/** The status of a document in its workflow - the words carry the meaning, the color only supports it. */
export default function WorkflowStatusBadge({ status, stage, size = "sm" }: { status: WorkflowStatus; stage?: { approvalRequired: boolean; isPosting: boolean } | null; size?: "xs" | "sm" | "md" }) {
  const { language } = useLanguage();
  const { label, color } = statusOf(status, stage);
  return (
    <Badge color={color} variant="light" size={size} radius="sm" data-testid="workflow-status" data-status={status} className="min-w-max shrink-0 normal-case">
      {tr(language, label)}
    </Badge>
  );
}
