import { ReactNode } from "react";
import { Alert, Button } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import useConfirmDialog from "@/hooks/useConfirmDialog";
import ErrorAlert from "@/components/ui/error-alert";
import { outlineIcons } from "@/components/icons";
import { stageName, tr } from "./workflow-labels";
import { WorkflowForm } from "./use-workflow-form";

/**
 * The end of a create / edit form. Without a workflow it is the form's own Save button (`children`),
 * untouched (none = the form has it elsewhere); with one it is Save, Park and Save as Complete - whichever the user has at this stage.
 */
export default function WorkflowFormActions({ form, children, disabled = false, onCancel }: { form: WorkflowForm; children?: ReactNode; disabled?: boolean; onCancel?: () => void }) {
  const { language, translate } = useLanguage();
  const { confirm, dialog } = useConfirmDialog();
  if (!form.governed) return <>{children}</>;

  const { document: doc, entry, saving } = form;
  const stage = doc ? doc.stages.find((s) => s.code === doc.currentStage) : entry.stage;
  const name = stageName(language, stage);
  const required = stage?.requiredFields || [];
  const cancel = onCancel || (doc ? form.cancel : undefined);

  if (!form.canSave)
    return (
      <Alert color="yellow" radius="md" icon={<outlineIcons.InfoCircle size={18} />} data-testid="workflow-form-refused">
        {doc
          ? translate("You cannot edit this document at its current stage.", "لا يمكنك تعديل هذا المستند في مرحلته الحالية.")
          : translate(`New documents go through a workflow, and you are not one of the people who enter them ("${name}"). Ask your administrator if you should be.`, `تمر المستندات الجديدة بسير عمل، ولست ممن يُدخلونها ("${name}"). تواصل مع مدير النظام إذا لزم الأمر.`)}
      </Alert>
    );

  async function complete() {
    if (!form.check()) return;
    const ok = await confirm({
      title: translate("Complete this stage", "إكمال هذه المرحلة"),
      message: translate(
        `The document leaves "${name}" for the next stage and can no longer be edited here. Nothing is posted yet.`,
        `ينتقل المستند من "${name}" إلى المرحلة التالية ولا يمكن تعديله هنا بعد ذلك. لا يتم ترحيل أي شيء الآن.`,
      ),
      confirmLabel: translate("Save as Complete", "حفظ كمكتمل"),
    });
    if (ok) form.submit("complete");
  }

  return (
    <div className="flex w-full flex-col gap-3" data-testid="workflow-form-actions">
      <p className="flex items-start gap-1.5 text-xs text-ink-muted">
        <outlineIcons.InfoCircle size={14} className="mt-0.5 shrink-0" aria-hidden />
        <span>
          {translate(`Workflow stage: ${name}. It is not final until it is posted.`, `مرحلة سير العمل: ${name}. لا يصبح المستند نهائيًا إلا بعد ترحيله.`)}
          {required.length > 0 && ` ${translate("Required to complete:", "مطلوب للإكمال:")} ${required.map((f) => tr(language, f.label)).join(translate(", ", "، "))}.`}
        </span>
      </p>
      {form.error && <ErrorAlert error={form.error} />}
      {form.problems.length > 1 && (
        <ul className="list-disc ps-5 text-sm text-[var(--mantine-color-red-light-color)]" data-testid="workflow-form-problems">
          {form.problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {cancel && (
          <Button variant="subtle" color="dark" onClick={cancel} disabled={!!saving}>
            {translate("Close", "إغلاق")}
          </Button>
        )}
        <Button variant="default" onClick={() => form.submit("save")} loading={saving === "save"} disabled={disabled || (!!saving && saving !== "save")} data-testid="workflow-form-save">
          {translate("Save", "حفظ")}
        </Button>
        {form.canPark && (
          <Button variant="light" color="dark" onClick={() => form.submit("park")} loading={saving === "park"} disabled={disabled || (!!saving && saving !== "park")} data-testid="workflow-form-park">
            {translate("Park", "إيقاف مؤقت")}
          </Button>
        )}
        {form.canComplete && (
          <Button color="teal" onClick={complete} loading={saving === "complete"} disabled={disabled || (!!saving && saving !== "complete")} data-testid="workflow-form-complete">
            {translate("Save as Complete", "حفظ كمكتمل")}
          </Button>
        )}
      </div>
      {dialog}
    </div>
  );
}
