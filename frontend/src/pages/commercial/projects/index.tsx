import { useEffect, useState } from "react";
import { useDisclosure } from "@mantine/hooks";
import { useNavigate, useSearchParams } from "react-router-dom";
import dayjs from "dayjs";
import { ActionIcon, Badge, Button, SegmentedControl, Select, Table, Tooltip } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { useSystemAccess } from "@/context/SystemAccessContext";
import useDocumentTitle from "@/hooks/useDocumentTitle";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import { PaginatedData } from "@/types/global";
import { CommercialCategory, CommercialProject } from "@/types/commercial";
import AdminLayoutBox from "@/components/ui/admin-layout-box";
import LoadingSection from "@/components/ui/sections/loading";
import ErrorSection from "@/components/ui/sections/error";
import EmptySection from "@/components/ui/sections/empty";
import PaginationHandler from "@/components/ui/pagination-handler";
import { DataTable, DataTableContainer, dataTableHeadClassName } from "@/components/ui/data-table";
import { outlineIcons, solidIcons } from "@/components/icons";
import paths from "@/utils/constants/paths";
import { categoryLabel } from "../_shared/categoryLabel";
import { canonicalCategory, categoryNames } from "../_shared/categories";
import useFormOptions from "../_shared/useFormOptions";
import CreateProjectModal from "./_components/create-project-modal";

export default function CommercialProjects() {
  const { language, translate } = useLanguage();
  const navigate = useNavigate();
  const { categories } = useFormOptions();
  const catLabel = categoryLabel(translate, categories);
  // 1 Dec 2026: creating a project (and its CRM lead) is for the MD and the BDM - the API refuses every other role.
  const { systems } = useSystemAccess();
  const canCreate = ["md", "bdm"].includes(systems?.COMMERCIAL?.role || "");

  useDocumentTitle(`${translate("Projects", "المشاريع")} | Reservia Deal Engine`);

  const [searchParams, setSearchParams] = useSearchParams();
  const [activePage, setActivePage] = useState(parseInt(searchParams.get("page") || "1"));
  const [category, setCategory] = useState<CommercialCategory | "">((searchParams.get("category") as CommercialCategory) || "");
  // 2 Dec 2026: the Archived projects view (read-only; archive / restore / delete are MD actions on the project page).
  const [archived, setArchived] = useState(searchParams.get("archived") === "true");

  // QA B1: edit an existing project from the list (same form as New Project, writing to that project).
  const [editing, setEditing] = useState<CommercialProject | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const params = { page: activePage.toString(), ...(category ? { category } : {}), ...(archived ? { archived: "true" } : {}) };

  const { privateRequest, loading, setLoading, error, setError, data: paginatedProjects, setData: setPaginatedProjects } = useDataHandler<PaginatedData<CommercialProject>>({
    initialData: null,
    initialLoading: true,
  });

  useEffect(() => {
    setSearchParams(params, { replace: true });
    const controller = new AbortController();
    const canceled = { current: false };
    handleRequest(language, setLoading, setError, async () => {
      const res = await privateRequest({ url: "commercial/projects", params: { sort: "-createdAt", ...params }, signal: controller.signal, language });
      if (!canceled.current) setPaginatedProjects(res as PaginatedData<CommercialProject>);
    }, canceled);
    return () => {
      controller.abort();
      canceled.current = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePage, category, archived, reloadKey]);

  const [modalOpened, { open: openModal, close: closeModal }] = useDisclosure(false);

  return (
    <AdminLayoutBox
      header={{
        title: translate("Deal Engine Projects", "مشاريع محرك الصفقات"),
        sideElements: canCreate ? (
          <Button onClick={openModal} color="teal" leftSection={<solidIcons.Plus />} data-testid="new-project">
            {translate("New Project", "مشروع جديد")}
          </Button>
        ) : undefined,
      }}
    >
      <div className="mb-4 grid grid-cols-1 gap-3 rounded-lg border border-gray-100 p-3 sm:grid-cols-3">
        <div>
          <div className="mb-1 text-sm font-medium">{translate("View", "العرض")}</div>
          <SegmentedControl
            fullWidth
            value={archived ? "archived" : "active"}
            onChange={(v) => (setActivePage(1), setArchived(v === "archived"))}
            data={[
              { value: "active", label: translate("Active projects", "المشاريع النشطة") },
              { value: "archived", label: translate("Archived projects", "المشاريع المؤرشفة") },
            ]}
            data-testid="projects-view"
          />
        </div>
        <Select
          label={translate("Category", "الفئة")}
          placeholder={translate("All categories", "كل الفئات")}
          clearable
          data={categoryNames(categories).map((c) => ({ value: c, label: catLabel(c) }))}
          value={category ? (canonicalCategory(category, categories) as string) : null}
          onChange={(v) => (setActivePage(1), setCategory((v as CommercialCategory) || ""))}
        />
      </div>

      {error ? (
        <ErrorSection errorTitle={translate("Error loading projects", "خطأ في تحميل المشاريع")} errorMessage={error} button={{ text: translate("Try again", "حاول مرة أخرى"), onClick: () => setActivePage((p) => p) }} />
      ) : loading ? (
        <LoadingSection />
      ) : !paginatedProjects?.data.length ? (
        <EmptySection useDefaultImg message={archived ? translate("No archived projects", "لا توجد مشاريع مؤرشفة") : translate("No commercial projects yet", "لا توجد مشاريع تجارية بعد")} />
      ) : (
        <>
          <DataTableContainer>
            <DataTable>
              <Table.Thead className={dataTableHeadClassName}>
                <Table.Tr>
                  <Table.Th>{translate("Project Code", "رمز المشروع")}</Table.Th>
                  <Table.Th>{translate("Deal #", "رقم الصفقة")}</Table.Th>
                  <Table.Th>{translate("Name", "الاسم")}</Table.Th>
                  <Table.Th>{translate("Customer", "العميل")}</Table.Th>
                  <Table.Th>{translate("Category", "الفئة")}</Table.Th>
                  <Table.Th>{translate("Country / Region", "الدولة / المنطقة")}</Table.Th>
                  <Table.Th>{translate("Engineering", "الهندسة")}</Table.Th>
                  <Table.Th>{translate("Commercial", "التجاري")}</Table.Th>
                  <Table.Th>{translate("Outcome", "النتيجة")}</Table.Th>
                  {/* DE-CR-OPT-01 (14 Dec 2026): which option the customer accepted, on deals that have more than one. */}
                  <Table.Th>{translate("Accepted option", "الخيار المقبول")}</Table.Th>
                  {archived && <Table.Th>{translate("Archived", "تاريخ الأرشفة")}</Table.Th>}
                  <Table.Th>{translate("Created", "تاريخ الإنشاء")}</Table.Th>
                  <Table.Th />
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {paginatedProjects.data.map((p) => (
                  <Table.Tr key={p._id} className="cursor-pointer" onClick={() => navigate(`/${paths.commercial}/${paths.commercialProjects}/${p._id}`)}>
                    <Table.Td className="font-medium text-primary-600">{p.projectCode}</Table.Td>
                    <Table.Td className="whitespace-nowrap text-xs text-gray-600">
                      {p.dealNumber || "-"}
                      {p.crmLeadRef && <div className="text-[11px] text-gray-400">{translate("Lead", "العميل المحتمل")} {p.crmLeadRef}</div>}
                    </Table.Td>
                    <Table.Td>{p.name}</Table.Td>
                    <Table.Td>{p.customer?.name || "-"}</Table.Td>
                    <Table.Td>{catLabel(p.category)}</Table.Td>
                    <Table.Td>{[p.country, p.region].filter(Boolean).join(" - ")}</Table.Td>
                    <Table.Td>
                      <Badge color={p.engineeringApprovalRollup === "APPROVED" ? "teal" : "gray"} variant="light">
                        {p.engineeringApprovalRollup}
                      </Badge>
                    </Table.Td>
                    <Table.Td>
                      <Badge color={p.commercialApprovalRollup === "APPROVED" ? "teal" : "gray"} variant="light">
                        {p.commercialApprovalRollup}
                      </Badge>
                    </Table.Td>
                    <Table.Td>
                      <Badge color={p.outcome === "Won" ? "teal" : p.outcome === "Lost" ? "red" : "gray"} variant="light">
                        {p.outcome || "Open"}
                      </Badge>
                    </Table.Td>
                    <Table.Td className="text-xs text-gray-600">{p.selectedOptionKey || "-"}</Table.Td>
                    {archived && (
                      <Table.Td className="text-xs">
                        {p.archivedAt ? dayjs(p.archivedAt).format("DD MMM YYYY") : "-"}
                        {p.archiveReason && <div className="max-w-[220px] truncate text-[11px] text-gray-500" title={p.archiveReason}>{p.archiveReason}</div>}
                      </Table.Td>
                    )}
                    <Table.Td>{dayjs(p.createdAt).format("DD MMM YYYY")}</Table.Td>
                    <Table.Td onClick={(e) => e.stopPropagation()}>
                      <Tooltip label={translate("Edit project", "تعديل المشروع")}>
                        <ActionIcon variant="subtle" color="gray" aria-label={translate("Edit project", "تعديل المشروع")} onClick={() => setEditing(p)} disabled={p.archived}>
                          <outlineIcons.Edit />
                        </ActionIcon>
                      </Tooltip>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </DataTable>
          </DataTableContainer>
          <PaginationHandler paginatedData={paginatedProjects} activePage={activePage} setActivePage={setActivePage} />
        </>
      )}

      <CreateProjectModal opened={modalOpened} onClose={closeModal} />
      <CreateProjectModal opened={!!editing} project={editing} onClose={() => setEditing(null)} onSaved={() => setReloadKey((k) => k + 1)} />
    </AdminLayoutBox>
  );
}
