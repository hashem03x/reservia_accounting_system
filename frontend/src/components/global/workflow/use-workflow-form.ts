import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useLanguage } from "@/context/LanguageContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import useAttachmentUpload, { uploadPendingAttachments } from "@/components/global/attachments/use-attachment-upload";
import { notifyError, notifySuccess } from "@/utils/helpers/notifiers";
import { WorkflowDocument, WorkflowModuleKey } from "@/types/workflow";
import { failureFields, failureMessage, workflowDocumentPath } from "./workflow-labels";
import { newRequestId, useWorkflowEntry } from "./use-workflow";

export type WorkflowFormAction = "save" | "park" | "complete";

type Options = {
  module: WorkflowModuleKey;
  /** The workflow document being edited; none = a new one. */
  document?: WorkflowDocument | null;
  /** The form's data, in the shape its own create endpoint takes. Called for every action. */
  build: () => Record<string, unknown>;
  /** The form's own validation, for Save as Complete only: what is wrong, or "" when nothing is. */
  validate: () => string;
  /** PDFs chosen on a new form. */
  files?: File[];
  /** Runs instead of opening the document's page (a modal closing itself, for instance). */
  onDone?: (doc: WorkflowDocument) => void;
};

/**
 * Connects an existing create form to the module's workflow. While the workflow is active (or the form
 * edits a workflow document) the form saves here instead of to its create endpoint: Save and Park keep
 * whatever was entered, Save as Complete is validated by the form and then by the server.
 */
export default function useWorkflowForm({ module, document: existing, build, validate, files = [], onDone }: Options) {
  const { language, translate } = useLanguage();
  const navigate = useNavigate();
  const privateRequest = usePrivateRequest();
  const upload = useAttachmentUpload();
  const { ready, entry } = useWorkflowEntry(module);
  const [saving, setSaving] = useState<WorkflowFormAction | null>(null);
  const [error, setError] = useState("");
  const [problems, setProblems] = useState<{ field?: string | null; message: string }[]>([]);
  // The document as last saved: a failed second step (an upload, the completion) is retried on the
  // same document instead of creating another one.
  const saved = useRef<WorkflowDocument | null>(null);
  const uploaded = useRef(new Set<File>());
  const attempt = useRef({ key: "", id: "" });

  // The same content sent again is the same request; changed content is a new one.
  const requestIdFor = (content: string) => {
    if (attempt.current.key !== content) attempt.current = { key: content, id: newRequestId() };
    return attempt.current.id;
  };

  const start = async (action: WorkflowFormAction, data: Record<string, unknown>): Promise<WorkflowDocument> =>
    (await privateRequest({ url: "workflow/instances", method: "POST", data: { module, data, action, requestId: requestIdFor(JSON.stringify([action, data])) }, language })).data;
  const act = async (doc: WorkflowDocument, action: WorkflowFormAction, data?: Record<string, unknown>): Promise<WorkflowDocument> =>
    (
      await privateRequest({
        url: `workflow/instances/${doc._id}/actions/${action}`,
        method: "POST",
        data: { revision: doc.revision, requestId: requestIdFor(JSON.stringify([doc._id, doc.revision, action, data])), data },
        language,
      })
    ).data;

  /** The form's own validation; what is wrong is shown beside the buttons. */
  function check() {
    const problem = validate();
    setProblems([]);
    setError(problem);
    return !problem;
  }

  async function submit(action: WorkflowFormAction) {
    if (saving) return;
    setError("");
    setProblems([]);
    if (action === "complete" && !check()) return;
    setSaving(action);
    try {
      const data = build();
      const pending = files.filter((f) => !uploaded.current.has(f));
      let doc = saved.current || existing || null;
      if (!pending.length) doc = doc ? await act(doc, action, data) : await start(action, data);
      else {
        // Files need a saved, unparked document: save first, attach, then park or complete.
        doc = doc ? await act(doc, "save", data) : await start("save", data);
        saved.current = doc;
        const failed = await uploadPendingAttachments(upload, "workflow-instances", doc._id, pending);
        pending.filter((f) => !failed.some((x) => x.file === f)).forEach((f) => uploaded.current.add(f));
        if (failed.length) {
          setError(
            translate(
              `Saved as ${doc.number}, but some files were not attached: ${failed.map((f) => f.error).join(" ")} Try again.`,
              `تم الحفظ برقم ${doc.number}، لكن تعذر إرفاق بعض الملفات: ${failed.map((f) => f.error).join(" ")} حاول مرة أخرى.`,
            ),
          );
          return;
        }
        if (action !== "save") doc = await act(doc, action);
      }
      saved.current = doc;
      notifySuccess({
        language,
        message: {
          save: translate(`${doc.number} saved.`, `تم حفظ ${doc.number}.`),
          park: translate(`${doc.number} is parked.`, `تم إيقاف ${doc.number} مؤقتًا.`),
          complete: translate(`${doc.number} completed and sent to the next stage.`, `اكتمل ${doc.number} وأُرسل إلى المرحلة التالية.`),
        }[action],
      });
      if (onDone) onDone(doc);
      else navigate(workflowDocumentPath(doc._id), { replace: !!existing });
    } catch (err) {
      const message = failureMessage(err, language);
      setError(message);
      setProblems(failureFields(err));
      notifyError({ language, message });
    } finally {
      setSaving(null);
    }
  }

  const can = (a: "edit" | "park" | "complete") => !!existing?.actions.includes(a);
  return {
    ready: !!existing || ready,
    /** The form saves to a workflow instead of its create endpoint. */
    governed: !!existing || entry.active,
    entry,
    document: existing || null,
    canSave: existing ? can("edit") : !!entry.canStart,
    canPark: existing ? can("edit") && can("park") : !!entry.canPark,
    canComplete: existing ? can("edit") && can("complete") : !!entry.canComplete,
    saving,
    error,
    problems: problems.map((p) => p.message),
    /** What the server said about one field, to show beside it. */
    errorFor: (field: string) => problems.find((p) => p.field === field)?.message,
    check,
    submit,
    cancel: () => (existing ? navigate(workflowDocumentPath(existing._id)) : navigate(-1)),
  };
}

export type WorkflowForm = ReturnType<typeof useWorkflowForm>;
