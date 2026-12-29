import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import dayjs from "dayjs";
import { Badge, Button, Table, Tooltip } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import useDocumentTitle from "@/hooks/useDocumentTitle";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import AdminLayoutBox from "@/components/ui/admin-layout-box";
import LoadingSection from "@/components/ui/sections/loading";
import ErrorSection from "@/components/ui/sections/error";
import EmptySection from "@/components/ui/sections/empty";
import { DataTable, DataTableContainer, dataTableHeadClassName } from "@/components/ui/data-table";
import paths from "@/utils/constants/paths";
import { categoryLabel } from "../_shared/categoryLabel";
import { CommercialCategory } from "@/types/commercial";
import { formatAmount } from "@/utils/helpers/format-amount";
import { gpPct } from "../_shared/gpRequestLabels";

/** One approval waiting for the signed-in user (GET /commercial/approvals/tasks). Only the MD's GP requests carry prices. */
export type ApprovalTask = {
  projectId: string;
  revisionId: string;
  revisionNumber: number;
  dealNumber: string | null;
  projectCode: string | null;
  projectName: string;
  customerName: string | null;
  category: CommercialCategory;
  stage: "STAGE1" | "STAGE2" | "MD" | "GP";
  kind?: "gp";
  requestId?: string;
  optionKey?: string;
  currentGpPct?: number;
  requestedGpPct?: number;
  currentPrice?: number;
  requestedPrice?: number;
  stageLabel: string;
  requestedAction: string;
  assignedRole: string | null;
  assignedRoleLabel: string | null;
  stageApprovers: string;
  submittedAt: string | null;
  status: string;
  workflowStatus: string;
  stage2Missing?: string[];
  mdReasons?: string[];
};

/**
 * Approval Tasks (1 Dec 2026): the deals waiting for THIS user's approval right now, by their role.
 * The list comes from the server, from the stored approval state and the same rule the decision
 * itself uses - a task appears only when the user may sign it, and disappears once the stage is
 * approved, returned, reset by a recalculation or the deal is closed. The approval itself is made on
 * the deal's Approvals tab (one click away), where the existing checks still apply.
 */
export default function ApprovalTasks() {
  const { translate, language } = useLanguage();
  const navigate = useNavigate();
  const catLabel = categoryLabel(translate);
  useDocumentTitle(`${translate("Approval Tasks", "مهام الموافقة")} | Reservia Deal Engine`);
  const { privateRequest, loading, setLoading, error, setError, data, setData } = useDataHandler<ApprovalTask[] | null>({ initialData: null, initialLoading: true });
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const canceled = { current: false };
    handleRequest(language, setLoading, setError, async () => {
      const res = await privateRequest({ url: "commercial/approvals/tasks", signal: controller.signal, language });
      if (!canceled.current) setData(((res.data as { tasks?: ApprovalTask[] })?.tasks || []) as ApprovalTask[]);
    }, canceled);
    return () => {
      controller.abort();
      canceled.current = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadKey]);

  const open = (t: ApprovalTask) => navigate(`/${paths.commercial}/${paths.commercialProjects}/${t.projectId}?tab=approvals`);
  const tasks = data || [];

  return (
    <AdminLayoutBox
      header={{
        title: translate("Approval Tasks", "مهام الموافقة"),
        sideElements: (
          <Button variant="default" onClick={() => setReloadKey((k) => k + 1)} loading={loading} data-testid="approval-tasks-refresh">
            {translate("Refresh", "تحديث")}
          </Button>
        ),
      }}
    >
      <p className="mb-3 text-sm text-gray-600">
        {translate(
          "Deals waiting for your approval now, for your Deal Engine role. Open a task to review and approve or return it on the deal's Approvals tab. A task leaves this list once its stage is decided or the revision is recalculated.",
          "الصفقات التي تنتظر موافقتك الآن حسب دورك في محرك الصفقات. افتح المهمة لمراجعتها والموافقة عليها أو إعادتها من تبويب الموافقات. تختفي المهمة بعد البت في المرحلة أو إعادة حساب النسخة."
        )}
      </p>
      {loading && !data ? (
        <LoadingSection />
      ) : error ? (
        <ErrorSection errorTitle={translate("Could not load your approval tasks", "تعذر تحميل مهام الموافقة")} errorMessage={error} />
      ) : !tasks.length ? (
        <EmptySection useDefaultImg message={translate("Nothing is waiting for your approval.", "لا توجد مهام بانتظار موافقتك.")} />
      ) : (
        <DataTableContainer>
          <DataTable className="min-w-[1100px]" data-testid="approval-tasks">
            <Table.Thead className={dataTableHeadClassName}>
              <Table.Tr>
                <Table.Th>{translate("Deal / project", "الصفقة / المشروع")}</Table.Th>
                <Table.Th>{translate("Customer", "العميل")}</Table.Th>
                <Table.Th>{translate("Project", "المشروع")}</Table.Th>
                <Table.Th>{translate("Approval stage", "مرحلة الموافقة")}</Table.Th>
                <Table.Th>{translate("Requested action", "الإجراء المطلوب")}</Table.Th>
                <Table.Th>{translate("Your role", "دورك")}</Table.Th>
                <Table.Th>{translate("Submitted", "تاريخ الطلب")}</Table.Th>
                <Table.Th>{translate("Status", "الحالة")}</Table.Th>
                <Table.Th />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {tasks.map((t) => (
                <Table.Tr key={`${t.revisionId}-${t.stage}-${t.requestId || ""}`} className="cursor-pointer" onClick={() => open(t)} data-testid={`approval-task-${t.stage}`}>
                  <Table.Td className="align-top">
                    <div className="font-medium">{t.dealNumber || t.projectCode}</div>
                    <div className="text-xs text-gray-500">
                      {t.projectCode} - {translate(`Rev ${t.revisionNumber}`, `نسخة ${t.revisionNumber}`)}
                    </div>
                  </Table.Td>
                  <Table.Td className="align-top">{t.customerName || "-"}</Table.Td>
                  <Table.Td className="align-top">
                    <div>{t.projectName}</div>
                    <div className="text-xs text-gray-500">{catLabel(t.category)}</div>
                  </Table.Td>
                  <Table.Td className="align-top">
                    <div>{t.kind === "gp" ? translate("Overall GP adjustment", "تعديل هامش الربح الإجمالي") : t.stageLabel}</div>
                    {t.kind === "gp" && (
                      <div className="text-xs tabular-nums text-gray-500">
                        <div>
                          {translate("Option", "الخيار")} {t.optionKey} - {translate("GP", "هامش الربح")}: {gpPct(t.currentGpPct)} → {gpPct(t.requestedGpPct)}
                        </div>
                        <div>
                          {translate("Price", "السعر")}: {formatAmount(t.currentPrice, "EGP")} → {formatAmount(t.requestedPrice, "EGP")}
                        </div>
                      </div>
                    )}
                    {t.stage2Missing && t.stage2Missing.length > 0 && (
                      <div className="text-xs text-gray-500">
                        {translate("Still needs", "ما زال يحتاج")}: {t.stage2Missing.join(", ")}
                      </div>
                    )}
                    {t.mdReasons && t.mdReasons.length > 0 && (
                      <Tooltip label={t.mdReasons.join(" | ")} multiline w={320}>
                        <span className="text-xs text-amber-700 underline decoration-dotted">{translate("Why the MD signs", "سبب توقيع العضو المنتدب")}</span>
                      </Tooltip>
                    )}
                  </Table.Td>
                  <Table.Td className="align-top text-sm">{t.kind === "gp" ? translate("Approve or reject the GP request", "اعتماد أو رفض طلب هامش الربح") : t.requestedAction}</Table.Td>
                  <Table.Td className="align-top">{t.assignedRoleLabel || "-"}</Table.Td>
                  <Table.Td className="align-top whitespace-nowrap text-sm">{t.submittedAt ? dayjs(t.submittedAt).format("DD MMM YYYY HH:mm") : "-"}</Table.Td>
                  <Table.Td className="align-top">
                    <Badge size="sm" variant="light" color={t.status === "Requires Reapproval" ? "orange" : "blue"}>
                      {t.status}
                    </Badge>
                    <div className="mt-1 text-xs text-gray-500">{t.workflowStatus}</div>
                  </Table.Td>
                  <Table.Td className="align-top">
                    <Button
                      size="compact-xs"
                      variant="light"
                      color="teal"
                      onClick={(e) => {
                        e.stopPropagation();
                        open(t);
                      }}
                    >
                      {translate("Open approvals", "فتح الموافقات")}
                    </Button>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </DataTable>
        </DataTableContainer>
      )}
    </AdminLayoutBox>
  );
}
