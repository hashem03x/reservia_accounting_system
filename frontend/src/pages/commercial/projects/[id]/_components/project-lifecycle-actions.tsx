import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Button, Group, List, Loader, Menu, Modal, Text, Textarea, TextInput } from "@mantine/core";
import dayjs from "dayjs";
import { useLanguage } from "@/context/LanguageContext";
import useDataHandler from "@/hooks/useDataHandler";
import { notifyError, notifySuccess } from "@/utils/helpers/notifiers";
import errorMessage from "@/utils/helpers/error-message";
import paths from "@/utils/constants/paths";
import { navIcons } from "@/components/icons";
import { CommercialProject, ProjectDependencyReport } from "@/types/commercial";
import { notifyCommercialProjectsChanged } from "../../../_shared/projectEvents";

// Deal Engine - the MD's Archive / Restore / Delete (2 Dec 2026). Shown to the MD only; the API refuses
// every other role (services/commercial/projectLifecycleService.js). Every action asks for a reason;
// delete first shows what is linked, and when anything outside the Deal Engine depends on the project
// (ERP project, purchase requisitions from its BOQ, a Won contract) it is refused with the reasons and
// archiving is offered instead.

type Mode = "archive" | "restore" | "delete" | null;

export function ArchivedBanner({ project }: { project: CommercialProject }) {
  const { translate } = useLanguage();
  if (!project.archived) return null;
  const last = [...(project.lifecycle || [])].reverse().find((l) => l.action === "archived");
  return (
    <Alert color="gray" variant="light" mb="md" title={translate("This project is archived", "هذا المشروع مؤرشف")} data-testid="project-archived-banner">
      {translate("Archived", "أُرشف")}
      {project.archivedAt ? ` ${dayjs(project.archivedAt).format("DD MMM YYYY HH:mm")}` : ""}
      {last?.byName ? ` ${translate("by", "بواسطة")} ${last.byName}` : ""}
      {project.archiveReason ? ` - ${translate("Reason", "السبب")}: ${project.archiveReason}` : ""}.{" "}
      {translate(
        "Everything is kept (revisions, BOQ, pricing, approvals, proposals, documents) and read-only: it cannot be recalculated, approved, proposed or converted until the MD restores it.",
        "كل شيء محفوظ (النسخ وجدول الكميات والتسعير والموافقات والعروض والمستندات) للقراءة فقط: لا يمكن إعادة حسابه أو اعتماده أو إصدار عرض له أو تحويله حتى يستعيده المدير العام."
      )}
    </Alert>
  );
}

export default function ProjectLifecycleActions({ project, onChanged }: { project: CommercialProject; onChanged: () => void }) {
  const { translate, language } = useLanguage();
  const navigate = useNavigate();
  const { privateRequest } = useDataHandler({ initialData: null });
  const [mode, setMode] = useState<Mode>(null);
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [deps, setDeps] = useState<ProjectDependencyReport | null>(null);
  const [depsError, setDepsError] = useState("");
  const label = project.dealNumber || project.projectCode;

  // What is linked (CRM lead, ERP project, dependent records) - shown in the archive and delete dialogs.
  useEffect(() => {
    if (mode !== "archive" && mode !== "delete") return;
    setDeps(null);
    setDepsError("");
    privateRequest({ url: `commercial/projects/${project._id}/delete-check`, language })
      .then((res) => setDeps(res.data as ProjectDependencyReport))
      .catch((e) => setDepsError(errorMessage(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, project._id]);

  const open = (m: Mode) => {
    setReason("");
    setConfirm("");
    setMode(m);
  };
  const close = () => !busy && setMode(null);

  async function submit() {
    setBusy(true);
    try {
      if (mode === "archive") {
        await privateRequest({ url: `commercial/projects/${project._id}/archive`, method: "PATCH", data: { reason }, language });
        notifySuccess({ language, message: translate(`Deal ${label} archived`, `تمت أرشفة الصفقة ${label}`) });
        setMode(null);
        notifyCommercialProjectsChanged(); // the dashboard totals (Estimated Project Value) refresh at once
        onChanged();
      } else if (mode === "restore") {
        await privateRequest({ url: `commercial/projects/${project._id}/restore`, method: "PATCH", data: { reason }, language });
        notifySuccess({ language, message: translate(`Deal ${label} restored`, `تمت استعادة الصفقة ${label}`) });
        setMode(null);
        notifyCommercialProjectsChanged(); // the dashboard totals (Estimated Project Value) refresh at once
        onChanged();
      } else if (mode === "delete") {
        await privateRequest({ url: `commercial/projects/${project._id}`, method: "DELETE", data: { reason, confirm }, language });
        notifySuccess({ language, message: translate(`Deal ${label} permanently deleted`, `تم حذف الصفقة ${label} نهائياً`) });
        setMode(null);
        notifyCommercialProjectsChanged();
        navigate(`/${paths.commercial}/${paths.commercialProjects}`);
      }
    } catch (e) {
      notifyError({ language, message: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  }

  const linked = deps && (
    <div className="mb-3 rounded-md border border-gray-100 p-3 text-sm" data-testid="project-dependencies">
      <Text fw={600} size="sm" mb={4}>
        {translate("Linked records", "السجلات المرتبطة")}
      </Text>
      <List size="sm" spacing={2}>
        <List.Item>
          {translate("CRM lead", "العميل المحتمل في CRM")}: {deps.crm ? `${deps.crm.refCode || deps.crm.lead}${deps.crm.stage ? ` (${deps.crm.stage})` : ""}${deps.crm.missing ? ` - ${translate("not found", "غير موجود")}` : ""}` : translate("none", "لا يوجد")}
        </List.Item>
        <List.Item>
          {translate("ERP project", "مشروع ERP")}: {deps.erp.project ? deps.erp.project.projectNumber || deps.erp.project.id : translate("none", "لا يوجد")}
          {deps.erp.project && ` - ${[["purchaseOrders", "POs"], ["salesOrders", "SOs"], ["journalEntries", "journal entries"], ["payments", "payments"], ["advancePayments", "advance payments"], ["stockTransfers", "stock transfers"]].map(([k, l]) => `${(deps.erp as Record<string, unknown>)[k] || 0} ${l}`).join(", ")}`}
        </List.Item>
        <List.Item>
          {translate("Deal Engine", "محرك الصفقات")}: {deps.dealEngine.revisions} {translate("revisions", "نسخ")}, {deps.dealEngine.approvals} {translate("approvals", "موافقات")}, {deps.dealEngine.proposals} {translate("proposals", "عروض")}
          {deps.dealEngine.proposalNumbers.length ? ` (${deps.dealEngine.proposalNumbers.join(", ")})` : ""}, {deps.dealEngine.documents} {translate("documents", "مستندات")}
        </List.Item>
      </List>
    </div>
  );

  const reasonField = (
    <Textarea
      label={translate("Reason", "السبب")}
      required
      autosize
      minRows={2}
      value={reason}
      onChange={(e) => setReason(e.currentTarget.value)}
      placeholder={translate("Why (recorded in the audit trail and on the CRM lead)", "السبب (يُسجَّل في سجل التدقيق وعلى العميل المحتمل)")}
      data-testid="lifecycle-reason"
    />
  );

  return (
    <>
      <Menu position="bottom-end" withinPortal>
        <Menu.Target>
          <Button variant="default" rightSection={<navIcons.Chevron />} data-testid="project-md-actions">
            {translate("MD actions", "إجراءات المدير العام")}
          </Button>
        </Menu.Target>
        <Menu.Dropdown>
          {project.archived ? (
            <Menu.Item onClick={() => open("restore")} data-testid="project-restore">
              {translate("Restore project", "استعادة المشروع")}
            </Menu.Item>
          ) : (
            <Menu.Item onClick={() => open("archive")} data-testid="project-archive">
              {translate("Archive project", "أرشفة المشروع")}
            </Menu.Item>
          )}
          <Menu.Item color="red" onClick={() => open("delete")} data-testid="project-delete">
            {translate("Delete permanently", "حذف نهائي")}
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>

      <Modal opened={mode === "archive"} onClose={close} title={translate(`Archive deal ${label}?`, `أرشفة الصفقة ${label}؟`)} centered size="lg">
        <Text size="sm" mb="sm">
          {translate(
            "The project leaves the active views and becomes read-only. Nothing is deleted: revisions, BOQ, pricing, approvals, proposals and documents are kept, the CRM lead keeps its link (marked deal archived) and any ERP project and its records are not touched. You can restore it at any time.",
            "يخرج المشروع من القوائم النشطة ويصبح للقراءة فقط. لا يُحذف شيء: تبقى النسخ وجدول الكميات والتسعير والموافقات والعروض والمستندات، ويحتفظ العميل المحتمل بالربط (مع حالة صفقة مؤرشفة) ولا يُمس مشروع ERP وسجلاته. يمكنك استعادته في أي وقت."
          )}
        </Text>
        {depsError ? <Alert color="red" mb="sm">{depsError}</Alert> : deps ? linked : <Loader size="sm" mb="sm" />}
        {reasonField}
        <Group justify="flex-end" mt="md">
          <Button variant="default" onClick={close} disabled={busy}>
            {translate("Cancel", "إلغاء")}
          </Button>
          <Button color="orange" onClick={submit} loading={busy} disabled={reason.trim().length < 3} data-testid="lifecycle-confirm-archive">
            {translate("Archive", "أرشفة")}
          </Button>
        </Group>
      </Modal>

      <Modal opened={mode === "restore"} onClose={close} title={translate(`Restore deal ${label}?`, `استعادة الصفقة ${label}؟`)} centered>
        <Text size="sm" mb="sm">
          {translate(
            "The same project comes back with the same Deal Number and CRM link - nothing is re-created - and its workflows (recalculation, approvals, proposals, conversion) are open again.",
            "يعود المشروع نفسه بنفس رقم الصفقة والربط مع CRM - لا يُعاد إنشاء أي شيء - وتُفتح سير العمل (إعادة الحساب والموافقات والعروض والتحويل) مرة أخرى."
          )}
        </Text>
        {reasonField}
        <Group justify="flex-end" mt="md">
          <Button variant="default" onClick={close} disabled={busy}>
            {translate("Cancel", "إلغاء")}
          </Button>
          <Button color="teal" onClick={submit} loading={busy} disabled={reason.trim().length < 3} data-testid="lifecycle-confirm-restore">
            {translate("Restore", "استعادة")}
          </Button>
        </Group>
      </Modal>

      <Modal opened={mode === "delete"} onClose={close} title={translate(`Permanently delete deal ${label}?`, `حذف الصفقة ${label} نهائياً؟`)} centered size="lg">
        {depsError ? (
          <Alert color="red">{depsError}</Alert>
        ) : !deps ? (
          <Loader size="sm" />
        ) : !deps.canDelete ? (
          <>
            <Alert color="red" variant="light" mb="sm" title={translate("Permanent deletion is not allowed", "الحذف النهائي غير مسموح")} data-testid="delete-blocked">
              <Text size="sm" mb={4}>
                {translate("This project cannot be deleted because:", "لا يمكن حذف هذا المشروع لأن:")}
              </Text>
              <List size="sm">
                {deps.blockers.map((b) => (
                  <List.Item key={b}>{b}</List.Item>
                ))}
              </List>
              <Text size="sm" mt={6}>
                {translate("ERP and accounting records are never deleted or reversed with a deal. Archive it instead - nothing is lost and it can be restored.", "لا تُحذف سجلات ERP والمحاسبة ولا تُعكس مع الصفقة. قم بأرشفتها بدلاً من ذلك - لا يضيع شيء ويمكن استعادتها.")}
              </Text>
            </Alert>
            {linked}
            <Group justify="flex-end">
              <Button variant="default" onClick={close}>
                {translate("Close", "إغلاق")}
              </Button>
              {!project.archived && (
                <Button color="orange" onClick={() => open("archive")} data-testid="delete-archive-instead">
                  {translate("Archive instead", "الأرشفة بدلاً من ذلك")}
                </Button>
              )}
            </Group>
          </>
        ) : (
          <>
            <Alert color="red" variant="light" mb="sm">
              {translate(
                "This removes the project with its revisions, BOQ, pricing, approvals, proposals and documents. It cannot be undone (a full snapshot is kept in the audit log). The CRM lead is kept - with its stage, owner and history - and unlinked; the Deal Number stays on it as history.",
                "يحذف هذا المشروع مع نسخه وجدول الكميات والتسعير والموافقات والعروض والمستندات. لا يمكن التراجع (تُحفظ نسخة كاملة في سجل التدقيق). يبقى العميل المحتمل - بمرحلته ومسؤوله وسجله - ويُفك ربطه؛ ويبقى رقم الصفقة عليه كمرجع."
              )}
            </Alert>
            {linked}
            {reasonField}
            <TextInput
              mt="sm"
              label={translate(`Type ${label} to confirm`, `اكتب ${label} للتأكيد`)}
              value={confirm}
              onChange={(e) => setConfirm(e.currentTarget.value)}
              data-testid="lifecycle-confirm-text"
            />
            <Group justify="flex-end" mt="md">
              <Button variant="default" onClick={close} disabled={busy}>
                {translate("Cancel", "إلغاء")}
              </Button>
              <Button color="red" onClick={submit} loading={busy} disabled={reason.trim().length < 3 || confirm.trim() !== label} data-testid="lifecycle-confirm-delete">
                {translate("Delete permanently", "حذف نهائي")}
              </Button>
            </Group>
          </>
        )}
      </Modal>
    </>
  );
}
