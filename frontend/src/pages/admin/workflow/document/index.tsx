import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Alert, Table } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import useDocumentTitle from "@/hooks/useDocumentTitle";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import AdminLayoutBox from "@/components/ui/admin-layout-box";
import { DataTable, DataTableContainer, dataTableHeadClassName } from "@/components/ui/data-table";
import SectionCard from "@/components/ui/section-card";
import ErrorSection from "@/components/ui/sections/error";
import LoadingSection from "@/components/ui/sections/loading";
import AttachmentsPanel from "@/components/global/attachments/attachments-panel";
import WorkflowActions from "@/components/global/workflow/workflow-actions";
import WorkflowHistoryList from "@/components/global/workflow/workflow-history";
import WorkflowStatusBadge from "@/components/global/workflow/workflow-status";
import WorkflowTimeline from "@/components/global/workflow/workflow-timeline";
import { cellText, documentPath, failureMessage, responsibleNames, stageName, timeSince, tr, workflowDashboardPath } from "@/components/global/workflow/workflow-labels";
import { outlineIcons, solidIcons } from "@/components/icons";
import { formatDateAndTime } from "@/utils/helpers/date-formaters";
import { formatAmount } from "@/utils/helpers/format-amount";
import paths from "@/utils/constants/paths";
import { WorkflowDocument } from "@/types/workflow";

/**
 * One document on its way through its workflow: where it is, what it contains, what the signed-in user
 * can do with it now, its files, and everything that happened to it.
 */
export default function WorkflowDocumentPage() {
  const { id } = useParams();
  const { language, translate } = useLanguage();
  const privateRequest = usePrivateRequest();
  const [doc, setDoc] = useState<WorkflowDocument | null>(null);
  const [error, setError] = useState("");
  useDocumentTitle(doc ? `${doc.documentNumber || doc.number} | ${translate("Workflow", "سير العمل")}` : translate("Workflow", "سير العمل"));

  const load = useCallback(async () => {
    setError("");
    try {
      const res = await privateRequest({ url: `workflow/instances/${id}`, language });
      setDoc(res.data);
    } catch (err) {
      setError(failureMessage(err, language));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, language]);
  useEffect(() => {
    setDoc(null);
    load();
  }, [load]);

  if (error && !doc)
    return <ErrorSection errorTitle={translate("This document could not be opened", "تعذر فتح هذا المستند")} errorMessage={error} button={{ text: translate("Try again", "حاول مرة أخرى"), onClick: load }} />;
  if (!doc) return <LoadingSection />;

  const stage = doc.stages.find((s) => s.code === doc.currentStage);
  const open = !["posted", "cancelled"].includes(doc.status);
  const currency = doc.summary.currency || "EGP";
  const sentBack = ["returned", "rejected"].includes(doc.status) ? doc.stages.find((s) => s.state === doc.status) : null;
  const ledger = doc.journalEntries || [];

  return (
    <AdminLayoutBox
      header={{
        title: `${tr(language, doc.moduleInfo.singular)} ${doc.documentNumber || doc.number}`,
        subTitle: [doc.summary.partyName, doc.summary.projectLabel].filter(Boolean).join(" · ") || undefined,
        backLink: workflowDashboardPath,
        border: true,
        sideElements: <span className="text-lg font-semibold tabular-nums text-ink">{formatAmount(doc.summary.amount, currency)}</span>,
      }}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-secondary" data-testid="workflow-document-state">
        <WorkflowStatusBadge status={doc.status} stage={stage} size="md" />
        {open && stage && (
          <span>
            {translate("Stage", "المرحلة")}: <b className="text-ink">{stageName(language, stage)}</b>
          </span>
        )}
        {open && (
          <span>
            {translate("Responsible", "المسؤول")}: <b className="text-ink">{doc.assignee?.name || (stage ? responsibleNames(language, stage.responsible).join(translate(", ", "، ")) : "") || "-"}</b>
          </span>
        )}
        {open && <span>{translate(`Time in stage: ${timeSince(doc.stageEnteredAt, language)}`, `المدة في المرحلة: ${timeSince(doc.stageEnteredAt, language)}`)}</span>}
        <span className="text-xs text-ink-muted">
          {translate(`Created by ${doc.createdBy?.name || "-"} on ${formatDateAndTime(doc.startedAt, language)}`, `أنشأه ${doc.createdBy?.name || "-"} في ${formatDateAndTime(doc.startedAt, language)}`)}
          {" · "}
          {doc.number}
        </span>
      </div>

      {sentBack && (
        <Alert color={doc.status === "rejected" ? "red" : "orange"} radius="md" icon={<solidIcons.Return size={16} />} data-testid="workflow-sent-back" title={doc.status === "rejected" ? translate(`Rejected at "${sentBack.name}"${sentBack.by?.name ? ` by ${sentBack.by.name}` : ""}`, `رُفض في "${stageName(language, sentBack)}"${sentBack.by?.name ? ` بواسطة ${sentBack.by.name}` : ""}`) : translate(`Returned from "${sentBack.name}"${sentBack.by?.name ? ` by ${sentBack.by.name}` : ""}`, `أُعيد من "${stageName(language, sentBack)}"${sentBack.by?.name ? ` بواسطة ${sentBack.by.name}` : ""}`)}>
          <span className="whitespace-pre-wrap break-words" dir="auto">
            {sentBack.comment}
          </span>
        </Alert>
      )}
      {doc.status === "parked" && (
        <Alert color="gray" radius="md" icon={<outlineIcons.Clock size={18} />}>
          {translate(`Parked by ${doc.parkedBy?.name || "-"} on ${doc.parkedAt ? formatDateAndTime(doc.parkedAt, language) : "-"}. Resume it to continue.`, `أوقفه مؤقتًا ${doc.parkedBy?.name || "-"} في ${doc.parkedAt ? formatDateAndTime(doc.parkedAt, language) : "-"}. استأنفه للمتابعة.`)}
        </Alert>
      )}
      {open && doc.lastPostError && (
        <Alert color="red" radius="md" icon={<solidIcons.ExclamationCircle />} title={translate("The last attempt to post this document failed. Nothing was recorded.", "فشلت آخر محاولة لترحيل هذا المستند، ولم يُسجَّل أي شيء.")}>
          {doc.lastPostError.message}
        </Alert>
      )}
      {doc.status === "posted" && (
        <Alert color="green" radius="md" icon={<solidIcons.CheckCircle />} data-testid="workflow-posted">
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>{translate(`Posted by ${doc.postedBy?.name || "-"} on ${doc.postedAt ? formatDateAndTime(doc.postedAt, language) : "-"}. The document is locked.`, `رحّله ${doc.postedBy?.name || "-"} في ${doc.postedAt ? formatDateAndTime(doc.postedAt, language) : "-"}. المستند مقفل.`)}</span>
            {ledger.map((entry, i) => (
              <Link key={entry} to={`/${paths.admin}/${paths.journalEntries}/${entry}`} className="font-medium underline">
                {ledger.length > 1 ? translate(`Journal entry ${i + 1}`, `القيد ${i + 1}`) : translate("Journal entry", "القيد اليومي")}
              </Link>
            ))}
          </span>
        </Alert>
      )}
      {doc.documentId && (
        <p className="text-sm">
          <Link to={documentPath(doc.module, doc.documentId)} className="font-medium text-primary-600 hover:underline dark:text-primary-400" data-testid="workflow-open-document">
            {translate(`Open ${tr("en-US", doc.moduleInfo.singular)} ${doc.documentNumber || ""}`, `فتح ${tr("ar-EG", doc.moduleInfo.singular)} ${doc.documentNumber || ""}`)}
          </Link>
        </p>
      )}

      <WorkflowActions document={doc} onChange={setDoc} onReload={load} />

      <SectionCard title={translate("Progress", "التقدم")} action={<span className="text-xs text-ink-muted">{`${doc.definition.name} v${doc.definition.version}`}</span>}>
        <WorkflowTimeline document={doc} />
      </SectionCard>

      <SectionCard title={translate("Details", "التفاصيل")}>
        <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-4" data-testid="workflow-fields">
          {doc.fields.map((f) => (
            <div key={f.key} className="min-w-0">
              <dt className="text-xs text-ink-muted">{tr(language, f.label)}</dt>
              <dd className="whitespace-pre-wrap break-words text-ink">
                <bdi>{cellText(f.value, f.type, language, currency)}</bdi>
              </dd>
            </div>
          ))}
        </dl>
        {doc.lines && (
          <DataTableContainer>
            <DataTable className="min-w-[640px]">
              <Table.Thead className={dataTableHeadClassName}>
                <Table.Tr>
                  {doc.lines.columns.map((c) => (
                    <Table.Th key={c.key} className={["number", "money", "amount"].includes(c.type) ? "text-end" : ""}>
                      {tr(language, c.label)}
                    </Table.Th>
                  ))}
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {doc.lines.rows.map((row, i) => (
                  <Table.Tr key={i}>
                    {doc.lines!.columns.map((c) => (
                      <Table.Td key={c.key} className={["number", "money", "amount"].includes(c.type) ? "whitespace-nowrap text-end tabular-nums" : "break-words"}>
                        {cellText(row[c.key], c.type, language, currency)}
                      </Table.Td>
                    ))}
                  </Table.Tr>
                ))}
                {!doc.lines.rows.length && (
                  <Table.Tr>
                    <Table.Td colSpan={doc.lines.columns.length} className="text-center text-ink-muted">
                      {translate("No lines entered yet.", "لم يتم إدخال بنود بعد.")}
                    </Table.Td>
                  </Table.Tr>
                )}
              </Table.Tbody>
            </DataTable>
          </DataTableContainer>
        )}
      </SectionCard>

      <div className="rounded-lg border border-line bg-surface p-4 sm:p-5">
        <AttachmentsPanel ownerKey="workflow-instances" ownerId={doc._id} canEdit={doc.actions.includes("edit")} />
      </div>

      <SectionCard title={translate("Activity history", "سجل النشاط")}>
        <WorkflowHistoryList instanceId={doc._id} revision={doc.revision} stages={doc.stages} partial={doc.stages.some((s) => s.enteredAt && !s.canViewHistory)} />
      </SectionCard>
    </AdminLayoutBox>
  );
}
