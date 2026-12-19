import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Alert, Badge, Button, Textarea, TextInput } from "@mantine/core";
import { DndContext, DragEndEvent, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors } from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useLanguage } from "@/context/LanguageContext";
import useDocumentTitle from "@/hooks/useDocumentTitle";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import useConfirmDialog from "@/hooks/useConfirmDialog";
import AdminLayoutBox from "@/components/ui/admin-layout-box";
import SectionCard from "@/components/ui/section-card";
import ErrorAlert from "@/components/ui/error-alert";
import ErrorSection from "@/components/ui/sections/error";
import LoadingSection from "@/components/ui/sections/loading";
import { navIcons, outlineIcons, solidIcons } from "@/components/icons";
import { failureMessage, stageName, tr } from "@/components/global/workflow/workflow-labels";
import { forgetWorkflowEntry } from "@/components/global/workflow/use-workflow";
import { notifySuccess } from "@/utils/helpers/notifiers";
import paths from "@/utils/constants/paths";
import { WorkflowDefinitionDetail, WorkflowModuleConfig, WorkflowModulesPayload, WorkflowStage, WorkflowUser } from "@/types/workflow";
import { kindOf, STAGE_KINDS, VERSION_STATUS } from "../stage-kinds";
import StageEditor from "./stage-editor";
import MigrateDialog from "./migrate-dialog";

const home = `/${paths.admin}/${paths.workflowManagement}`;

/** A code no other stage has; the server keeps it, so a renamed stage stays the same stage. */
function newCode(stages: WorkflowStage[]) {
  for (let n = stages.length + 1; ; n += 1) if (!stages.some((s) => s.code === `stage-${n}`)) return `stage-${n}`;
}
// No Arabic name yet: until one is written, Arabic screens show the English one.
const emptyStage = (code: string, name: string): WorkflowStage => ({
  code, name, nameAr: "", description: "", access: [], requiredFields: [], approvalRequired: true, allowEditing: false, allowParking: true,
  allowRejecting: true, allowReturning: true, blockCreator: true, isPosting: false, nextStage: null, rejectTo: null,
});

/** One version of a module's workflow: its stages in order (drag to reorder) and the selected stage's rules. */
export default function WorkflowVersionPage() {
  const { id } = useParams();
  const { language, translate } = useLanguage();
  const navigate = useNavigate();
  const privateRequest = usePrivateRequest();
  const { confirm, dialog } = useConfirmDialog();
  const [detail, setDetail] = useState<WorkflowDefinitionDetail | null>(null);
  const [config, setConfig] = useState<WorkflowModulesPayload | null>(null);
  const [users, setUsers] = useState<WorkflowUser[]>([]);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [stages, setStages] = useState<WorkflowStage[]>([]);
  const [selected, setSelected] = useState("");
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [migrating, setMigrating] = useState(false);

  const show = useCallback((d: WorkflowDefinitionDetail) => {
    setDetail(d);
    setName(d.definition.name);
    setDescription(d.definition.description || "");
    setStages(d.definition.stages);
    setSelected((code) => (d.definition.stages.some((s) => s.code === code) ? code : d.definition.stages[0]?.code || ""));
  }, []);

  const load = useCallback(async () => {
    setLoadError("");
    try {
      const [d, c, u] = await Promise.all([
        privateRequest({ url: `workflow/definitions/${id}`, language }),
        privateRequest({ url: "workflow/modules", language }),
        privateRequest({ url: "workflow/users", language }),
      ]);
      setConfig(c.data);
      setUsers(u.data || []);
      show(d.data);
    } catch (err) {
      setLoadError(failureMessage(err, language));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, language]);
  useEffect(() => {
    load();
  }, [load]);

  const module: WorkflowModuleConfig | undefined = config?.modules.find((m) => m.key === detail?.definition.module);
  useDocumentTitle(module ? `${tr(language, module.label)} | ${translate("Workflow Management", "إدارة سير العمل")}` : translate("Workflow Management", "إدارة سير العمل"));

  const editable = detail?.definition.status === "draft";
  const dirty = useMemo(
    () => !!detail && editable && JSON.stringify([name, description, stages]) !== JSON.stringify([detail.definition.name, detail.definition.description || "", detail.definition.stages]),
    [detail, editable, name, description, stages],
  );
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const move = (from: number, to: number) => to >= 0 && to < stages.length && setStages((list) => arrayMove(list, from, to));
  function onDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return;
    move(stages.findIndex((s) => s.code === active.id), stages.findIndex((s) => s.code === over.id));
  }

  const patch = (code: string, changes: Partial<WorkflowStage>) => setStages((list) => list.map((s) => (s.code === code ? { ...s, ...changes } : s)));

  function addStage() {
    const code = newCode(stages);
    const stage = emptyStage(code, "New stage");
    // Before the posting stage, which always stays last.
    const at = stages.findIndex((s) => s.isPosting);
    setStages((list) => (at < 0 ? [...list, stage] : [...list.slice(0, at), stage, ...list.slice(at)]));
    setSelected(code);
  }

  async function removeStage(stage: WorkflowStage) {
    const ok = await confirm({ title: translate("Remove stage", "حذف المرحلة"), message: translate(`Remove "${stage.name}" from this draft?`, `حذف "${stageName(language, stage)}" من هذه المسودة؟`), confirmLabel: translate("Remove", "حذف"), danger: true });
    if (!ok) return;
    const index = stages.findIndex((s) => s.code === stage.code);
    const rest = stages.filter((s) => s.code !== stage.code).map((s) => ({ ...s, nextStage: s.nextStage === stage.code ? null : s.nextStage, rejectTo: s.rejectTo === stage.code ? null : s.rejectTo }));
    setStages(rest);
    setSelected(rest[Math.min(index, rest.length - 1)]?.code || "");
  }

  async function run(key: string, work: () => Promise<void>) {
    setBusy(key);
    setError("");
    try {
      await work();
    } catch (err) {
      setError(failureMessage(err, language));
    } finally {
      setBusy("");
    }
  }

  const save = async () => {
    const body = { name, description, updatedAt: detail?.definition.updatedAt, stages: stages.map((s) => ({ ...s, access: s.access.map((a) => ({ ...a, user: a.user && typeof a.user === "object" ? a.user._id : a.user })) })) };
    const res = await privateRequest({ url: `workflow/definitions/${id}`, method: "PATCH", data: body, language });
    show(res.data);
    return res.data as WorkflowDefinitionDetail;
  };

  const onSave = () =>
    run("save", async () => {
      await save();
      notifySuccess({ language, message: translate("Draft saved.", "تم حفظ المسودة.") });
    });

  const onActivate = () =>
    run("activate", async () => {
      const current = dirty ? await save() : detail;
      if (current?.check.errors.length) {
        setError(translate("Fix the problems listed below before activating.", "أصلح المشكلات المذكورة أدناه قبل التفعيل."));
        return;
      }
      const ok = await confirm({
        title: translate(`Activate version ${current?.definition.version}`, `تفعيل الإصدار ${current?.definition.version}`),
        message: translate(
          `New ${module?.label.en.toLowerCase()} will go through this workflow. While it is active they cannot be saved directly or imported from a file. An activated version can no longer be edited - you change it with a new version.`,
          `ستمر ${module?.label.ar} الجديدة بسير العمل هذا. أثناء تفعيله لا يمكن حفظها مباشرة أو استيرادها من ملف. لا يمكن تعديل الإصدار بعد تفعيله، بل بإنشاء إصدار جديد.`,
        ),
        confirmLabel: translate("Activate", "تفعيل"),
      });
      if (!ok) return;
      const res = await privateRequest({ url: `workflow/definitions/${id}/activate`, method: "POST", data: {}, language });
      forgetWorkflowEntry();
      show(res.data);
      notifySuccess({ language, message: translate("The workflow is active.", "تم تفعيل سير العمل.") });
    });

  const onDelete = async () => {
    const ok = await confirm({ title: translate("Delete draft", "حذف المسودة"), message: translate("Delete this draft version? It was never used.", "حذف هذه المسودة؟ لم تُستخدم من قبل."), confirmLabel: translate("Delete", "حذف"), danger: true });
    if (!ok) return;
    run("delete", async () => {
      await privateRequest({ url: `workflow/definitions/${id}`, method: "DELETE", language });
      navigate(home, { replace: true });
    });
  };

  const onCopy = () =>
    run("copy", async () => {
      const res = await privateRequest({ url: "workflow/definitions", method: "POST", data: { module: detail?.definition.module, copyFrom: id }, language });
      navigate(`${home}/${res.data._id}`);
    });

  if (loadError) return <ErrorSection errorTitle={translate("This workflow could not be opened", "تعذر فتح سير العمل")} errorMessage={loadError} button={{ text: translate("Try again", "حاول مرة أخرى"), onClick: load }} />;
  if (!detail || !config || !module) return <LoadingSection />;

  const { definition, check } = detail;
  const status = VERSION_STATUS[definition.status];
  const current = stages.find((s) => s.code === selected) || null;
  const issues = [...check.errors.map((i) => ({ ...i, error: true })), ...check.warnings.map((i) => ({ ...i, error: false }))];

  return (
    <AdminLayoutBox
      header={{
        title: `${tr(language, module.label)} v${definition.version}`,
        subTitle: translate("The stages a document passes, in order. The last one is where it is posted.", "المراحل التي يمر بها المستند بالترتيب. الأخيرة هي مرحلة الترحيل."),
        backLink: home,
        border: true,
        sideElements: (
          <div className="flex flex-wrap items-center gap-2">
            <Badge color={status.color} variant="light" radius="sm" className="normal-case" data-testid="workflow-version-status">
              {tr(language, status.label)}
            </Badge>
            {editable && (
              <Button variant="subtle" color="red" size="sm" onClick={onDelete} loading={busy === "delete"}>
                {translate("Delete draft", "حذف المسودة")}
              </Button>
            )}
            {editable && (
              <Button variant="default" size="sm" onClick={onSave} loading={busy === "save"} disabled={!dirty} data-testid="workflow-version-save">
                {translate("Save draft", "حفظ المسودة")}
              </Button>
            )}
            {!editable && (
              <Button variant="default" size="sm" onClick={onCopy} loading={busy === "copy"} data-testid="workflow-version-copy">
                {translate("New version from this", "إصدار جديد من هذا")}
              </Button>
            )}
            {definition.status !== "active" && (
              <Button color="teal" size="sm" onClick={onActivate} loading={busy === "activate"} data-testid="workflow-version-activate">
                {translate("Activate", "تفعيل")}
              </Button>
            )}
          </div>
        ),
      }}
    >
      {dialog}
      {error && <ErrorAlert error={error} />}
      {!editable && (
        <Alert color="blue" variant="light" radius="md" icon={<outlineIcons.Lock size={18} />}>
          {translate("This version was activated, so it is locked: documents depend on it. Create a new version to change the workflow.", "تم تفعيل هذا الإصدار فأصبح مقفلًا لأن مستندات تعتمد عليه. أنشئ إصدارًا جديدًا لتغيير سير العمل.")}
        </Alert>
      )}
      {definition.status === "active" && detail.openOnOtherVersions > 0 && (
        <Alert color="yellow" variant="light" radius="md" icon={<outlineIcons.InfoCircle size={18} />}>
          <span className="flex flex-wrap items-center gap-3">
            {translate(`${detail.openOnOtherVersions} open document(s) still follow an earlier version. They finish it unless you move them.`, `${detail.openOnOtherVersions} مستند جارٍ ما زال على إصدار سابق، ويستكمله ما لم تنقله.`)}
            <Button size="compact-sm" variant="light" onClick={() => setMigrating(true)} data-testid="workflow-migrate-open">
              {translate("Move documents...", "نقل المستندات...")}
            </Button>
          </span>
        </Alert>
      )}

      {issues.length > 0 && (
        <section className="flex flex-col gap-1.5 rounded-lg border border-line bg-surface p-4 text-sm" data-testid="workflow-issues">
          <h4>{translate(dirty ? "Found when last saved" : "Check", dirty ? "نتيجة الفحص عند آخر حفظ" : "الفحص")}</h4>
          <ul className="flex flex-col gap-1.5">
            {issues.map((i) => (
              <li key={`${i.stage}${i.message}`} className="flex items-start gap-2">
                <Badge color={i.error ? "red" : "yellow"} variant="light" size="sm" radius="sm" className="mt-0.5 shrink-0 normal-case">
                  {i.error ? translate("Must fix", "يجب إصلاحه") : translate("Check", "راجع")}
                </Badge>
                {i.stage ? (
                  <button type="button" className="text-start text-ink-secondary hover:underline" onClick={() => setSelected(i.stage as string)}>
                    {i.message}
                  </button>
                ) : (
                  <span className="text-ink-secondary">{i.message}</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <TextInput label={translate("Workflow name", "اسم سير العمل")} value={name} onChange={(e) => setName(e.currentTarget.value)} maxLength={120} readOnly={!editable} required={editable} />
        <Textarea label={translate("Description (optional)", "الوصف (اختياري)")} value={description} onChange={(e) => setDescription(e.currentTarget.value)} maxLength={500} autosize minRows={1} maxRows={3} readOnly={!editable} />
      </div>

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[270px_minmax(0,1fr)]">
        <SectionCard
          title={translate("Stages", "المراحل")}
          action={
            editable && (
              <Button size="compact-sm" variant="light" leftSection={<solidIcons.Plus size={13} />} onClick={addStage} data-testid="workflow-add-stage">
                {translate("Add stage", "إضافة مرحلة")}
              </Button>
            )
          }
        >
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext items={stages.map((s) => s.code)} strategy={verticalListSortingStrategy}>
              <ol className="flex flex-col gap-2" data-testid="workflow-stages">
                {stages.map((s, i) => (
                  <StageRow
                    key={s.code}
                    stage={s}
                    index={i}
                    last={i === stages.length - 1}
                    selected={s.code === selected}
                    editable={editable}
                    hasError={check.errors.some((x) => x.stage === s.code)}
                    onSelect={() => setSelected(s.code)}
                    onUp={() => move(i, i - 1)}
                    onDown={() => move(i, i + 1)}
                  />
                ))}
              </ol>
            </SortableContext>
          </DndContext>
          {!stages.length && <p className="text-sm text-ink-muted">{translate("Add the first stage.", "أضف المرحلة الأولى.")}</p>}
        </SectionCard>

        {current && (
          <StageEditor
            key={current.code}
            stage={current}
            stages={stages}
            fields={module.fields}
            roles={config.roles}
            actions={config.actions}
            users={users}
            editable={editable}
            onChange={(changes) => patch(current.code, changes)}
            onRemove={stages.length > 1 ? () => removeStage(current) : undefined}
          />
        )}
      </div>

      <MigrateDialog
        definitionId={definition._id}
        version={definition.version}
        opened={migrating}
        onClose={() => setMigrating(false)}
        onDone={() => {
          setMigrating(false);
          load();
        }}
      />
    </AdminLayoutBox>
  );
}

function StageRow({ stage, index, last, selected, editable, hasError, onSelect, onUp, onDown }: { stage: WorkflowStage; index: number; last: boolean; selected: boolean; editable: boolean; hasError: boolean; onSelect: () => void; onUp: () => void; onDown: () => void }) {
  const { language, translate } = useLanguage();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: stage.code, disabled: !editable });
  const kind = STAGE_KINDS[kindOf(stage)];
  const name = stageName(language, stage);
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`flex items-center gap-1 rounded-md border bg-surface ${selected ? "border-primary-500" : "border-line"} ${isDragging ? "z-10 shadow-md" : ""}`}
      data-testid={`workflow-stage-row-${stage.code}`}
    >
      {editable && (
        <button type="button" {...attributes} {...listeners} aria-label={translate(`Drag to reorder ${stage.name}`, `اسحب لإعادة ترتيب ${name}`)} className="flex h-11 w-8 shrink-0 cursor-grab touch-none items-center justify-center text-ink-muted outline-none focus-visible:ring-2 focus-visible:ring-primary-400">
          <navIcons.Drag size={16} aria-hidden />
        </button>
      )}
      <button type="button" onClick={onSelect} aria-current={selected ? "true" : undefined} className="flex min-w-0 flex-1 flex-col py-2 ps-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-primary-400">
        <span className="truncate text-sm font-medium text-ink">
          {index + 1}. {name || translate("(no name)", "(بدون اسم)")}
        </span>
        <span className="text-xs text-ink-muted">
          {tr(language, kind.label)}
          {hasError ? ` · ${translate("needs attention", "تحتاج مراجعة")}` : ""}
        </span>
      </button>
      {editable && (
        <span className="flex shrink-0 flex-col pe-1">
          <button type="button" onClick={onUp} disabled={index === 0} aria-label={translate(`Move ${stage.name} up`, `نقل ${name} لأعلى`)} className="p-1 text-ink-muted hover:text-ink disabled:opacity-30">
            <solidIcons.AngleUp size={11} aria-hidden />
          </button>
          <button type="button" onClick={onDown} disabled={last} aria-label={translate(`Move ${stage.name} down`, `نقل ${name} لأسفل`)} className="p-1 text-ink-muted hover:text-ink disabled:opacity-30">
            <solidIcons.AngleDown size={11} aria-hidden />
          </button>
        </span>
      )}
    </li>
  );
}
