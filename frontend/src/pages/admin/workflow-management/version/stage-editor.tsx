import { Button, Checkbox, MultiSelect, Select, Switch, Table, Textarea, TextInput } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { DataTable, DataTableContainer, dataTableHeadClassName } from "@/components/ui/data-table";
import SectionCard from "@/components/ui/section-card";
import { outlineIcons } from "@/components/icons";
import { PERMISSION_LABELS, stageName, tr } from "@/components/global/workflow/workflow-labels";
import { getRoleLabel } from "@/utils/constants/roles";
import { Role } from "@/types/user";
import { kindOf, STAGE_KINDS, StageKind } from "../stage-kinds";
import { Bilingual, WorkflowAccess, WorkflowPermission, WorkflowStage, WorkflowUser } from "@/types/workflow";

/** Why a permission has no effect at this stage, or "" when it has. */
function unused(action: WorkflowPermission, s: WorkflowStage, first: boolean, t: (en: string, ar: string) => string): string {
  const kind = kindOf(s);
  if (action === "edit" && !s.allowEditing) return t("Editing is off at this stage", "التعديل متوقف في هذه المرحلة");
  if (action === "park" && !s.allowParking) return t("Parking is off at this stage", "الإيقاف المؤقت متوقف في هذه المرحلة");
  if (action === "complete" && kind !== "work") return t("Only a work step is completed", "الإكمال لخطوات العمل فقط");
  if (action === "approve" && kind !== "approval") return t("Only an approval stage is approved", "الاعتماد لمراحل الاعتماد فقط");
  if (action === "reject" && (kind !== "approval" || !s.allowRejecting || first)) return t("Rejecting is off at this stage", "الرفض متوقف في هذه المرحلة");
  if (action === "return" && (!s.allowReturning || first)) return t("Returning is off at this stage", "الإعادة متوقفة في هذه المرحلة");
  if (action === "post" && kind !== "posting") return t("Only the posting stage posts", "الترحيل لمرحلة الترحيل فقط");
  return "";
}

const userOf = (a: WorkflowAccess) => (a.user && typeof a.user === "object" ? a.user : null);
const keyOf = (a: WorkflowAccess) => (a.kind === "role" ? `role:${a.role}` : `user:${userOf(a)?._id || a.user}`);

/** Everything about one stage: its name, what happens there, and who may do what. */
export default function StageEditor({ stage, stages, fields, roles, actions, users, editable, onChange, onRemove }: { stage: WorkflowStage; stages: WorkflowStage[]; fields: { key: string; label: Bilingual }[]; roles: Role[]; actions: WorkflowPermission[]; users: WorkflowUser[]; editable: boolean; onChange: (changes: Partial<WorkflowStage>) => void; onRemove?: () => void }) {
  const { language, translate } = useLanguage();
  const index = stages.findIndex((s) => s.code === stage.code);
  const first = index === 0;
  const kind = kindOf(stage);
  const main: WorkflowPermission = { work: "complete", approval: "approve", posting: "post" }[kind] as WorkflowPermission;

  function setKind(next: StageKind) {
    onChange({
      isPosting: next === "posting",
      approvalRequired: next === "approval",
      ...(next === "approval" ? { allowRejecting: true, allowReturning: true } : { allowRejecting: false, blockCreator: false }),
      ...(next === "posting" ? { allowReturning: true, nextStage: null } : {}),
      // People who could finish the stage before can finish it in its new form.
      access: stage.access.map((a) => {
        const finishes = a.actions.includes(main);
        const target: WorkflowPermission = { work: "complete", approval: "approve", posting: "post" }[next] as WorkflowPermission;
        return finishes ? { ...a, actions: [...new Set([...a.actions.filter((x) => x !== main), target])] } : a;
      }),
    });
  }

  const add = (entry: WorkflowAccess) => onChange({ access: [...stage.access, entry] });
  const toggle = (key: string, action: WorkflowPermission, on: boolean) =>
    onChange({ access: stage.access.map((a) => (keyOf(a) === key ? { ...a, actions: on ? [...a.actions, action] : a.actions.filter((x) => x !== action) } : a)) });

  const used = new Set(stage.access.map(keyOf));
  const freeRoles = roles.filter((r) => !used.has(`role:${r}`));
  const freeUsers = users.filter((u) => !used.has(`user:${u._id}`));
  const starting: WorkflowPermission[] = ["view", main];

  return (
    <SectionCard
      title={stageName(language, stage) || translate("Stage", "المرحلة")}
      action={
        editable &&
        onRemove && (
          <Button size="compact-sm" variant="subtle" color="red" leftSection={<outlineIcons.Trash size={14} />} onClick={onRemove} data-testid="workflow-remove-stage">
            {translate("Remove stage", "حذف المرحلة")}
          </Button>
        )
      }
    >
      <div className="flex flex-col gap-5" data-testid="workflow-stage-editor">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <TextInput label={translate("Name (English)", "الاسم (إنجليزي)")} value={stage.name} onChange={(e) => onChange({ name: e.currentTarget.value })} maxLength={80} readOnly={!editable} required={editable} data-testid="workflow-stage-name" />
          <TextInput label={translate("Name (Arabic)", "الاسم (عربي)")} value={stage.nameAr} onChange={(e) => onChange({ nameAr: e.currentTarget.value })} maxLength={80} dir="rtl" readOnly={!editable} />
          <Select label={translate("Kind of stage", "نوع المرحلة")} description={tr(language, STAGE_KINDS[kind].hint)} allowDeselect={false} value={kind} onChange={(v) => v && setKind(v as StageKind)} data={Object.entries(STAGE_KINDS).map(([value, k]) => ({ value, label: tr(language, k.label) }))} disabled={!editable} data-testid="workflow-stage-kind" />
          <MultiSelect
            label={translate("Required fields", "الحقول المطلوبة")}
            description={translate("Besides what the document always needs.", "بالإضافة إلى ما يتطلبه المستند دائمًا.")}
            value={stage.requiredFields}
            onChange={(v) => onChange({ requiredFields: v })}
            data={fields.map((f) => ({ value: f.key, label: tr(language, f.label) }))}
            disabled={!editable}
            clearable
            data-testid="workflow-stage-required"
          />
        </div>
        <Textarea label={translate("What happens here (optional)", "ما الذي يتم هنا (اختياري)")} value={stage.description} onChange={(e) => onChange({ description: e.currentTarget.value })} maxLength={300} autosize minRows={1} maxRows={3} readOnly={!editable} />

        <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-2" disabled={!editable}>
          <legend className="mb-2 text-sm font-semibold text-ink">{translate("Allowed at this stage", "المسموح في هذه المرحلة")}</legend>
          <Switch label={translate("Edit the document", "تعديل المستند")} checked={stage.allowEditing} onChange={(e) => onChange({ allowEditing: e.currentTarget.checked })} disabled={!editable} />
          <Switch label={translate("Park the document", "إيقاف المستند مؤقتًا")} checked={stage.allowParking} onChange={(e) => onChange({ allowParking: e.currentTarget.checked })} disabled={!editable} />
          {!first && <Switch label={translate("Return it to an earlier stage", "إعادته إلى مرحلة سابقة")} checked={stage.allowReturning} onChange={(e) => onChange({ allowReturning: e.currentTarget.checked })} disabled={!editable} />}
          {kind === "approval" && !first && <Switch label={translate("Reject it", "رفضه")} checked={stage.allowRejecting} onChange={(e) => onChange({ allowRejecting: e.currentTarget.checked })} disabled={!editable} />}
          {kind === "approval" && <Switch label={translate("The creator cannot approve their own document", "لا يعتمد المُنشئ مستنده بنفسه")} checked={stage.blockCreator} onChange={(e) => onChange({ blockCreator: e.currentTarget.checked })} disabled={!editable} />}
        </fieldset>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {kind !== "posting" && (
            <Select
              label={translate("Next stage", "المرحلة التالية")}
              value={stage.nextStage || ""}
              allowDeselect={false}
              onChange={(v) => onChange({ nextStage: v || null })}
              data={[{ value: "", label: translate("The one after it", "التي تليها") }, ...stages.slice(index + 1).map((s) => ({ value: s.code, label: stageName(language, s) || s.code }))]}
              disabled={!editable}
            />
          )}
          {kind === "approval" && stage.allowRejecting && !first && (
            <Select
              label={translate("A rejected document goes back to", "يعود المستند المرفوض إلى")}
              value={stage.rejectTo || ""}
              allowDeselect={false}
              onChange={(v) => onChange({ rejectTo: v || null })}
              data={[{ value: "", label: translate("The stage before it", "المرحلة السابقة") }, ...stages.slice(0, index).map((s) => ({ value: s.code, label: stageName(language, s) || s.code }))]}
              disabled={!editable}
            />
          )}
        </div>

        <section className="flex flex-col gap-3">
          <div>
            <h4>{translate("Who can do what", "من يمكنه فعل ماذا")}</h4>
            <p className="text-xs text-ink-muted">
              {translate("Roles and people listed here act at this stage. Their normal ERP permissions still apply; being able to open the module is not enough.", "الأدوار والأشخاص المذكورون هنا يعملون في هذه المرحلة. تبقى صلاحياتهم المعتادة سارية، ولا يكفي مجرد الوصول إلى الوحدة.")}
            </p>
          </div>
          {stage.access.length === 0 ? (
            <p className="rounded-md border border-dashed border-line-strong px-3 py-4 text-center text-sm text-ink-muted">{translate("Nobody is assigned yet.", "لم يُسند أحد بعد.")}</p>
          ) : (
            <DataTableContainer>
              <DataTable className="min-w-[640px]" horizontalSpacing={6} data-testid="workflow-matrix">
                <Table.Thead className={dataTableHeadClassName}>
                  <Table.Tr>
                    <Table.Th>{translate("Role / person", "الدور / الشخص")}</Table.Th>
                    {actions.map((a) => {
                      const why = unused(a, stage, first, translate);
                      return (
                        <Table.Th key={a} className={`text-center text-xs ${why ? "opacity-50" : ""}`} title={why || undefined}>
                          {tr(language, PERMISSION_LABELS[a])}
                        </Table.Th>
                      );
                    })}
                    {editable && <Table.Th />}
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {stage.access.map((a) => {
                    const key = keyOf(a);
                    const person = userOf(a) || users.find((u) => u._id === a.user);
                    const label = a.kind === "role" ? getRoleLabel(a.role as Role, language) : person?.name || translate("Unknown user", "مستخدم غير معروف");
                    return (
                      <Table.Tr key={key}>
                        <Table.Td>
                          <span className="block font-medium">{label}</span>
                          <span className="block text-xs text-ink-muted">{a.kind === "role" ? translate("Role", "دور") : person ? getRoleLabel(person.role, language) : ""}</span>
                        </Table.Td>
                        {actions.map((action) => {
                          const why = unused(action, stage, first, translate);
                          const implied = action === "view" && a.actions.length > 0;
                          return (
                            <Table.Td key={action}>
                              <span className="flex justify-center" title={why || undefined}>
                                <Checkbox
                                  aria-label={`${label}: ${tr(language, PERMISSION_LABELS[action])}`}
                                  checked={a.actions.includes(action) || implied}
                                  disabled={!editable || !!why || (implied && a.actions.some((x) => x !== "view"))}
                                  onChange={(e) => toggle(key, action, e.currentTarget.checked)}
                                />
                              </span>
                            </Table.Td>
                          );
                        })}
                        {editable && (
                          <Table.Td>
                            <button type="button" onClick={() => onChange({ access: stage.access.filter((x) => keyOf(x) !== key) })} aria-label={translate(`Remove ${label}`, `إزالة ${label}`)} className="p-1 text-red-500 hover:text-red-700">
                              <outlineIcons.Trash size={16} aria-hidden />
                            </button>
                          </Table.Td>
                        )}
                      </Table.Tr>
                    );
                  })}
                </Table.Tbody>
              </DataTable>
            </DataTableContainer>
          )}
          {editable && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Select
                aria-label={translate("Add a role", "إضافة دور")}
                placeholder={translate("Add a role...", "إضافة دور...")}
                value={null}
                onChange={(v) => v && add({ kind: "role", role: v as Role, user: null, actions: starting })}
                data={freeRoles.map((r) => ({ value: r, label: getRoleLabel(r, language) }))}
                data-testid="workflow-add-role"
              />
              <Select
                aria-label={translate("Add a person", "إضافة شخص")}
                placeholder={translate("Add a person...", "إضافة شخص...")}
                searchable
                value={null}
                onChange={(v) => {
                  const user = users.find((u) => u._id === v);
                  if (user) add({ kind: "user", role: null, user, actions: starting });
                }}
                data={freeUsers.map((u) => ({ value: u._id, label: `${u.name} (${getRoleLabel(u.role, language)})` }))}
                nothingFoundMessage={translate("No ERP user matches", "لا يوجد مستخدم مطابق")}
                data-testid="workflow-add-user"
              />
            </div>
          )}
        </section>
      </div>
    </SectionCard>
  );
}
