import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button, Select, Textarea } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import Modal from "@/components/ui/modal";
import ErrorAlert from "@/components/ui/error-alert";
import { outlineIcons, solidIcons } from "@/components/icons";
import { notifySuccess } from "@/utils/helpers/notifiers";
import { formatAmount } from "@/utils/helpers/format-amount";
import { WorkflowAction, WorkflowDocument } from "@/types/workflow";
import { failureFields, failureMessage, stageName, tr, workflowDocumentPath } from "./workflow-labels";
import { newRequestId } from "./use-workflow";

type Dialog = Exclude<WorkflowAction, "edit">;
type L = { en: string; ar: string };

const DIALOGS: Record<Dialog, { button: L; title: L; done: L; color: string; reason?: boolean }> = {
  resume: { button: { en: "Resume", ar: "استئناف" }, title: { en: "Resume document", ar: "استئناف المستند" }, done: { en: "The document is active again.", ar: "عاد المستند إلى العمل." }, color: "blue" },
  park: { button: { en: "Park", ar: "إيقاف مؤقت" }, title: { en: "Park document", ar: "إيقاف المستند مؤقتًا" }, done: { en: "The document is parked.", ar: "تم إيقاف المستند مؤقتًا." }, color: "gray" },
  complete: { button: { en: "Save as Complete", ar: "حفظ كمكتمل" }, title: { en: "Complete this stage", ar: "إكمال هذه المرحلة" }, done: { en: "Stage completed.", ar: "اكتملت المرحلة." }, color: "teal" },
  approve: { button: { en: "Approve", ar: "اعتماد" }, title: { en: "Approve document", ar: "اعتماد المستند" }, done: { en: "Document approved.", ar: "تم اعتماد المستند." }, color: "teal" },
  reject: { button: { en: "Reject", ar: "رفض" }, title: { en: "Reject document", ar: "رفض المستند" }, done: { en: "Document rejected.", ar: "تم رفض المستند." }, color: "red", reason: true },
  return: { button: { en: "Return", ar: "إعادة" }, title: { en: "Return for correction", ar: "إعادة للتصحيح" }, done: { en: "Document returned.", ar: "تمت إعادة المستند." }, color: "orange", reason: true },
  post: { button: { en: "Post", ar: "ترحيل" }, title: { en: "Post document", ar: "ترحيل المستند" }, done: { en: "Document posted.", ar: "تم ترحيل المستند." }, color: "teal" },
  reassign: { button: { en: "Reassign", ar: "إعادة إسناد" }, title: { en: "Reassign this stage", ar: "إعادة إسناد هذه المرحلة" }, done: { en: "Stage reassigned.", ar: "تمت إعادة الإسناد." }, color: "blue" },
  cancel: { button: { en: "Cancel document", ar: "إلغاء المستند" }, title: { en: "Cancel document", ar: "إلغاء المستند" }, done: { en: "Document cancelled.", ar: "تم إلغاء المستند." }, color: "red", reason: true },
};
const PRIMARY: Dialog[] = ["resume", "post", "approve", "complete"];
const SECONDARY: Dialog[] = ["park", "return", "reject", "reassign", "cancel"];
const ANYONE = "";

/**
 * The buttons this user has for this document right now - the server decided which, and checks again
 * on every one - and the dialog that confirms each with its comment, reason, destination or assignee.
 */
export default function WorkflowActions({ document: doc, onChange, onReload, showEdit = true }: { document: WorkflowDocument; onChange: (doc: WorkflowDocument) => void; onReload: () => void; showEdit?: boolean }) {
  const { language, translate } = useLanguage();
  const navigate = useNavigate();
  const privateRequest = usePrivateRequest();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [comment, setComment] = useState("");
  const [toStage, setToStage] = useState<string | null>(null);
  const [assignee, setAssignee] = useState<string>(ANYONE);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [problems, setProblems] = useState<string[]>([]);
  // One id per opened dialog: a double click or a retry is applied once.
  const requestId = useRef("");

  const can = (a: WorkflowAction) => doc.actions.includes(a);
  const cfg = dialog ? DIALOGS[dialog] : null;
  const index = doc.stages.findIndex((s) => s.code === doc.currentStage);
  const next = doc.stages[index + 1];

  function open(action: Dialog) {
    requestId.current = newRequestId();
    setComment("");
    setToStage(action === "return" ? doc.returnTargets[doc.returnTargets.length - 1]?.code || null : null);
    setAssignee(doc.assignee?._id || ANYONE);
    setError("");
    setProblems([]);
    setDialog(action);
  }

  async function submit() {
    if (!dialog || !cfg || saving) return;
    if (cfg.reason && !comment.trim()) {
      setError(translate("Write the reason first.", "اكتب السبب أولًا."));
      return;
    }
    if (dialog === "return" && !toStage) {
      setError(translate("Choose the stage it goes back to.", "اختر المرحلة التي يعود إليها."));
      return;
    }
    setSaving(true);
    setError("");
    setProblems([]);
    try {
      const res = await privateRequest({
        url: `workflow/instances/${doc._id}/actions/${dialog}`,
        method: "POST",
        data: {
          revision: doc.revision,
          requestId: requestId.current,
          comment: comment.trim() || undefined,
          ...(dialog === "return" ? { toStage } : {}),
          ...(dialog === "reassign" ? { assignee: assignee || null } : {}),
        },
        language,
      });
      notifySuccess({ language, message: tr(language, cfg.done) });
      setDialog(null);
      onChange(res.data);
    } catch (err) {
      setError(failureMessage(err, language));
      setProblems(failureFields(err).map((p) => p.message));
    } finally {
      setSaving(false);
    }
  }

  function message(): string {
    const stage = stageName(language, doc.stages[index]);
    const nextName = next ? stageName(language, next) : "";
    switch (dialog) {
      case "resume":
        return translate(`The document continues at "${stage}".`, `يستكمل المستند من مرحلة "${stage}".`);
      case "park":
        return translate("The document stays at this stage, on hold, until somebody resumes it. Nothing is approved or posted.", "يبقى المستند في هذه المرحلة موقوفًا حتى يستأنفه أحد. لا يتم اعتماد أو ترحيل أي شيء.");
      case "complete":
        return translate(`The document moves to "${nextName}" and can no longer be edited at this stage. Nothing is posted yet.`, `ينتقل المستند إلى "${nextName}" ولا يمكن تعديله في هذه المرحلة بعد ذلك. لا يتم ترحيل أي شيء الآن.`);
      case "approve":
        return translate(`The document moves to "${nextName}". Approving does not post it.`, `ينتقل المستند إلى "${nextName}". الاعتماد لا يعني الترحيل.`);
      case "reject":
        return translate(`The document goes back to "${stageName(language, doc.rejectTarget)}" for correction.`, `يعود المستند إلى "${stageName(language, doc.rejectTarget)}" للتصحيح.`);
      case "return":
        return translate("The document goes back to the stage you choose. The stages in between are done again.", "يعود المستند إلى المرحلة التي تختارها، وتُعاد المراحل التي بعدها.");
      case "post":
        return doc.moduleInfo.postsToLedger
          ? translate(
              `${tr("en-US", doc.moduleInfo.singular)} ${doc.number} (${formatAmount(doc.summary.amount, doc.summary.currency || "EGP")}) is recorded in the accounts now and locked. This cannot be undone from the workflow.`,
              `يُسجَّل ${tr("ar-EG", doc.moduleInfo.singular)} ${doc.number} (${formatAmount(doc.summary.amount, doc.summary.currency || "EGP")}) في الحسابات الآن ويُقفل. لا يمكن التراجع عن ذلك من سير العمل.`,
            )
          : translate(`${tr("en-US", doc.moduleInfo.singular)} ${doc.documentNumber || doc.number} is released now and leaves the workflow.`, `يُفتح ${tr("ar-EG", doc.moduleInfo.singular)} ${doc.documentNumber || doc.number} الآن ويخرج من سير العمل.`);
      case "reassign":
        return translate("Choose who is responsible for this stage. Only that person can then act on it.", "اختر المسؤول عن هذه المرحلة. لن يتمكن غيره من اتخاذ إجراء عليها.");
      case "cancel":
        return translate("The document leaves the workflow for good. Its history is kept.", "يخرج المستند من سير العمل نهائيًا مع الاحتفاظ بسجله.");
      default:
        return "";
    }
  }

  const button = (action: Dialog, primary: boolean) => (
    <Button key={action} size="sm" color={DIALOGS[action].color === "gray" ? "dark" : DIALOGS[action].color} variant={primary ? "filled" : "light"} onClick={() => open(action)} data-testid={`workflow-action-${action}`}>
      {tr(language, DIALOGS[action].button)}
    </Button>
  );
  const primary = PRIMARY.filter(can);
  const secondary = SECONDARY.filter(can);
  const edit = showEdit && can("edit") && doc.status !== "parked";
  if (!primary.length && !secondary.length && !edit && !doc.blocked.length) return null;

  return (
    <div className="flex flex-col gap-2" data-testid="workflow-actions">
      <div className="flex flex-wrap gap-2">
        {primary.map((a) => button(a, true))}
        {edit && (
          <Button size="sm" variant="light" color="blue" leftSection={<outlineIcons.Edit size={16} />} onClick={() => navigate(`${workflowDocumentPath(doc._id)}/edit`)} data-testid="workflow-action-edit">
            {translate("Edit", "تعديل")}
          </Button>
        )}
        {secondary.map((a) => button(a, false))}
      </div>
      {doc.blocked.map((text) => (
        <p key={text} className="flex items-start gap-1.5 text-xs text-ink-muted">
          <outlineIcons.InfoCircle size={14} className="mt-0.5 shrink-0" aria-hidden />
          {text}
        </p>
      ))}

      <Modal opened={!!dialog} onClose={() => !saving && setDialog(null)} title={cfg ? tr(language, cfg.title) : ""} size="md">
        {cfg && dialog && (
          <form
            className="flex flex-col gap-4"
            data-testid="workflow-dialog"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <p className="text-sm text-ink-secondary">{message()}</p>
            {dialog === "return" && (
              <Select
                label={translate("Return to", "إعادة إلى")}
                withAsterisk
                allowDeselect={false}
                data={doc.returnTargets.map((s) => ({ value: s.code, label: stageName(language, s) }))}
                value={toStage}
                onChange={setToStage}
                data-testid="workflow-return-stage"
              />
            )}
            {dialog === "reassign" && (
              <Select
                label={translate("Responsible person", "الشخص المسؤول")}
                searchable
                allowDeselect={false}
                data={[{ value: ANYONE, label: translate("Anyone this stage names", "أي شخص تحدده المرحلة") }, ...doc.assignable.map((u) => ({ value: u._id, label: u.name }))]}
                value={assignee}
                onChange={(v) => setAssignee(v || ANYONE)}
                data-testid="workflow-assignee"
              />
            )}
            <Textarea
              label={cfg.reason ? translate("Reason", "السبب") : translate("Comment (optional)", "تعليق (اختياري)")}
              withAsterisk={!!cfg.reason}
              autosize
              minRows={2}
              maxRows={6}
              maxLength={2000}
              value={comment}
              onChange={(e) => setComment(e.currentTarget.value)}
              data-testid="workflow-comment"
            />
            {error && <ErrorAlert error={error} radius="sm" />}
            {problems.length > 1 && (
              <ul className="list-disc ps-5 text-sm text-[var(--mantine-color-red-light-color)]">
                {problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              {error && (
                <Button
                  variant="subtle"
                  color="dark"
                  leftSection={<solidIcons.ArrowPath size={14} />}
                  onClick={() => {
                    setDialog(null);
                    onReload();
                  }}
                  disabled={saving}
                >
                  {translate("Reload document", "تحديث المستند")}
                </Button>
              )}
              <Button variant="default" onClick={() => setDialog(null)} disabled={saving}>
                {translate("Close", "إغلاق")}
              </Button>
              <Button type="submit" color={cfg.color === "gray" ? "dark" : cfg.color} loading={saving} data-testid="workflow-confirm">
                {tr(language, cfg.button)}
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
