import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Badge, Button, Table } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import useDocumentTitle from "@/hooks/useDocumentTitle";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import useConfirmDialog from "@/hooks/useConfirmDialog";
import AdminLayoutBox from "@/components/ui/admin-layout-box";
import { DataTable, DataTableContainer, dataTableHeadClassName } from "@/components/ui/data-table";
import SectionCard from "@/components/ui/section-card";
import ErrorSection from "@/components/ui/sections/error";
import LoadingSection from "@/components/ui/sections/loading";
import { failureMessage, tr } from "@/components/global/workflow/workflow-labels";
import { forgetWorkflowEntry } from "@/components/global/workflow/use-workflow";
import { formatDateAndTime } from "@/utils/helpers/date-formaters";
import { notifyError, notifySuccess } from "@/utils/helpers/notifiers";
import paths from "@/utils/constants/paths";
import { VERSION_STATUS } from "./stage-kinds";
import { WorkflowModuleConfig, WorkflowVersionRow } from "@/types/workflow";

const versionPath = (id: string) => `/${paths.admin}/${paths.workflowManagement}/${id}`;

/** Settings > Workflow Management: per module, whether a workflow is on and its versions. Administrators only. */
export default function WorkflowManagementPage() {
  const { language, translate } = useLanguage();
  useDocumentTitle(translate("Workflow Management", "إدارة سير العمل"));
  const navigate = useNavigate();
  const privateRequest = usePrivateRequest();
  const { confirm, dialog } = useConfirmDialog();
  const [modules, setModules] = useState<WorkflowModuleConfig[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      const res = await privateRequest({ url: "workflow/modules", language });
      setModules(res.data.modules);
    } catch (err) {
      setError(failureMessage(err, language));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language]);
  useEffect(() => {
    load();
  }, [load]);

  async function run(key: string, work: () => Promise<void>) {
    setBusy(key);
    try {
      await work();
    } catch (err) {
      notifyError({ language, message: failureMessage(err, language) });
    } finally {
      setBusy("");
    }
  }

  const create = (m: WorkflowModuleConfig, copyFrom?: string) =>
    run(`new-${m.key}`, async () => {
      const res = await privateRequest({ url: "workflow/definitions", method: "POST", data: { module: m.key, copyFrom }, language });
      navigate(versionPath(res.data._id));
    });

  async function switchOff(m: WorkflowModuleConfig, v: WorkflowVersionRow) {
    const ok = await confirm({
      title: translate("Turn the workflow off", "إيقاف سير العمل"),
      message: translate(
        `New ${m.label.en.toLowerCase()} will be saved directly again, without approval. ${v.openDocuments ? `The ${v.openDocuments} document(s) already in the workflow finish it.` : ""}`,
        `ستُحفظ ${m.label.ar} الجديدة مباشرة دون اعتماد. ${v.openDocuments ? `تستكمل المستندات الجارية (${v.openDocuments}) سير عملها.` : ""}`,
      ),
      confirmLabel: translate("Turn off", "إيقاف"),
      danger: true,
    });
    if (!ok) return;
    run(v._id, async () => {
      await privateRequest({ url: `workflow/definitions/${v._id}/deactivate`, method: "POST", data: {}, language });
      forgetWorkflowEntry();
      notifySuccess({ language, message: translate("The workflow is off.", "تم إيقاف سير العمل.") });
      await load();
    });
  }

  async function switchOn(m: WorkflowModuleConfig, v: WorkflowVersionRow) {
    const ok = await confirm({
      title: translate(`Activate version ${v.version}`, `تفعيل الإصدار ${v.version}`),
      message: translate(
        `New ${m.label.en.toLowerCase()} will go through this workflow. While it is active they cannot be saved directly or imported from a file. Documents already under way keep their version.`,
        `ستمر ${m.label.ar} الجديدة بسير العمل هذا. أثناء تفعيله لا يمكن حفظها مباشرة أو استيرادها من ملف. تبقى المستندات الجارية على إصدارها.`,
      ),
      confirmLabel: translate("Activate", "تفعيل"),
    });
    if (!ok) return;
    run(v._id, async () => {
      await privateRequest({ url: `workflow/definitions/${v._id}/activate`, method: "POST", data: {}, language });
      forgetWorkflowEntry();
      notifySuccess({ language, message: translate("The workflow is active.", "تم تفعيل سير العمل.") });
      await load();
    });
  }

  if (error) return <ErrorSection errorTitle={translate("The workflows could not be loaded", "تعذر تحميل سير العمل")} errorMessage={error} button={{ text: translate("Try again", "حاول مرة أخرى"), onClick: load }} />;
  if (!modules) return <LoadingSection />;

  return (
    <AdminLayoutBox
      header={{
        title: translate("Workflow Management", "إدارة سير العمل"),
        subTitle: translate("Choose which documents need approval before they are recorded, and who does each step.", "حدد المستندات التي تحتاج إلى اعتماد قبل تسجيلها، ومن يقوم بكل خطوة."),
        border: true,
      }}
    >
      {dialog}
      {modules.map((m) => {
        const latest = m.versions[0];
        return (
          <div key={m.key} data-testid={`workflow-module-${m.key}`}>
            <SectionCard
              title={tr(language, m.label)}
              action={
                <span className="flex flex-wrap items-center justify-end gap-2">
                  <Badge color={m.active ? "green" : "gray"} variant="light" radius="sm" className="min-w-max normal-case">
                    {m.active ? translate(`On - version ${m.active.version}`, `مُفعّل - الإصدار ${m.active.version}`) : translate("Off - saved directly", "متوقف - يُحفظ مباشرة")}
                  </Badge>
                  <Button size="xs" variant="light" loading={busy === `new-${m.key}`} onClick={() => create(m, m.active?._id || latest?._id)} data-testid={`workflow-new-${m.key}`}>
                    {m.versions.length ? translate("New version", "إصدار جديد") : translate("Set up workflow", "إعداد سير العمل")}
                  </Button>
                </span>
              }
            >
              {m.versions.length === 0 ? (
                <p className="text-sm text-ink-muted">{translate("No workflow yet. Setting one up creates a draft you can edit before turning it on.", "لا يوجد سير عمل بعد. ينشئ الإعداد مسودة يمكنك تعديلها قبل التفعيل.")}</p>
              ) : (
                <DataTableContainer>
                  <DataTable className="min-w-[600px]" horizontalSpacing="xs">
                    <Table.Thead className={dataTableHeadClassName}>
                      <Table.Tr>
                        <Table.Th>{translate("Version", "الإصدار")}</Table.Th>
                        <Table.Th>{translate("Status", "الحالة")}</Table.Th>
                        <Table.Th>{translate("Stages", "المراحل")}</Table.Th>
                        <Table.Th>{translate("In progress", "جارية")}</Table.Th>
                        <Table.Th>{translate("Last changed", "آخر تعديل")}</Table.Th>
                        <Table.Th />
                      </Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                      {m.versions.map((v) => (
                        <Table.Tr key={v._id}>
                          <Table.Td>
                            <Link to={versionPath(v._id)} className="font-medium text-ink hover:underline">
                              v{v.version}
                            </Link>
                            <span className="block text-xs text-ink-muted">{v.name}</span>
                          </Table.Td>
                          <Table.Td>
                            <Badge color={VERSION_STATUS[v.status].color} variant="light" size="sm" radius="sm" className="min-w-max normal-case">
                              {tr(language, VERSION_STATUS[v.status].label)}
                            </Badge>
                          </Table.Td>
                          <Table.Td>{v.stageCount}</Table.Td>
                          <Table.Td>{v.openDocuments}</Table.Td>
                          <Table.Td>
                            {formatDateAndTime(v.updatedAt, language)}
                            {v.updatedBy && <span className="block text-xs text-ink-muted">{v.updatedBy}</span>}
                          </Table.Td>
                          <Table.Td>
                            <span className="flex justify-end gap-1">
                              <Button component={Link} to={versionPath(v._id)} size="compact-xs" variant="subtle">
                                {v.status === "draft" ? translate("Edit", "تعديل") : translate("View", "عرض")}
                              </Button>
                              {v.status === "active" ? (
                                <Button size="compact-xs" variant="subtle" color="red" loading={busy === v._id} onClick={() => switchOff(m, v)} data-testid={`workflow-deactivate-${m.key}`}>
                                  {translate("Turn off", "إيقاف")}
                                </Button>
                              ) : (
                                <Button size="compact-xs" variant="subtle" color="teal" loading={busy === v._id} onClick={() => switchOn(m, v)} data-testid={`workflow-activate-${m.key}-${v.version}`}>
                                  {translate("Activate", "تفعيل")}
                                </Button>
                              )}
                            </span>
                          </Table.Td>
                        </Table.Tr>
                      ))}
                    </Table.Tbody>
                  </DataTable>
                </DataTableContainer>
              )}
            </SectionCard>
          </div>
        );
      })}
    </AdminLayoutBox>
  );
}
