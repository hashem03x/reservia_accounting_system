import { useEffect, useState } from "react";
import { categoryLabel, categoryNameOfLead, isSizeMissing, leadSizeText } from "../_shared/lead-size";
import { useDebounce } from "use-debounce";
import { useDisclosure } from "@mantine/hooks";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useLanguage } from "@/context/LanguageContext";
import useDocumentTitle from "@/hooks/useDocumentTitle";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import { formatDate } from "@/utils/helpers/date-formaters";
import { formatAmount } from "@/utils/helpers/format-amount";
import { PaginatedData } from "@/types/global";
import { CRM_SEGMENTS, CRM_STAGES, CrmLead, CrmRole, CrmSegment, CrmStage } from "@/types/crm";
import useCrmCategories from "../_shared/use-categories";
import { Badge, Button, Select, Switch, Table, TextInput } from "@mantine/core";
import { useSystemAccess } from "@/context/SystemAccessContext";
import AdminLayoutBox from "@/components/ui/admin-layout-box";
import LoadingSection from "@/components/ui/sections/loading";
import ErrorSection from "@/components/ui/sections/error";
import EmptySection from "@/components/ui/sections/empty";
import PaginationHandler from "@/components/ui/pagination-handler";
import { DataTable, DataTableContainer, dataTableHeadClassName } from "@/components/ui/data-table";
import { ClickableRow } from "@/components/ui/clickable-row";
import TruncatedText from "@/components/ui/truncated-text";
import { solidIcons } from "@/components/icons";
import LeadModal from "@/components/global/lead-modal";
import ImportWizardModal from "@/components/global/csv-import/import-wizard-modal";
import DownloadSampleButton from "@/components/global/csv-import/download-sample-button";
import { crmStageLabel, stageBadgeColor } from "../_shared/stage";

export default function CrmLeads() {
  const { language, translate, translations } = useLanguage();
  const navigate = useNavigate();
  const { systems } = useSystemAccess();
  const role = systems?.CRM?.role as CrmRole | null | undefined;
  const stageLabel = crmStageLabel(translate);

  useDocumentTitle(`${translate("Leads", "العملاء المحتملون")} | Reservia CRM`);

  const [searchParams, setSearchParams] = useSearchParams();
  const [activePage, setActivePage] = useState(parseInt(searchParams.get("page") || "1"));
  const [stage, setStage] = useState((searchParams.get("stage") as CrmStage) || "");
  const [segment, setSegment] = useState((searchParams.get("segment") as CrmSegment) || "");
  const [category, setCategory] = useState(searchParams.get("category") || "");
  const categories = useCrmCategories();
  const [q, setQ] = useState(searchParams.get("q") || "");
  const [debouncedQ] = useDebounce(q, 350);
  // MD/BDM only (acceptance report finding 7; BDM added by go-live 5.5 alongside the archive/
  // restore actions themselves) - everyone else never even sees archived leads exist. Mirrors
  // backend controller/crm/leadController.js#ARCHIVE_VISIBILITY_ROLES exactly.
  const canSeeArchived = role === "md" || role === "bdm";
  const [includeArchived, setIncludeArchived] = useState(false);

  const params = {
    page: activePage.toString(),
    ...(stage ? { stage } : {}),
    ...(segment ? { segment } : {}),
    ...(category ? { category } : {}),
    ...(debouncedQ ? { q: debouncedQ } : {}),
    ...(includeArchived && canSeeArchived ? { includeArchived: "1" } : {}),
  };

  const {
    privateRequest,
    loading,
    setLoading,
    error,
    setError,
    data: paginatedLeads,
    setData: setPaginatedLeads,
  } = useDataHandler<PaginatedData<CrmLead>>({ initialData: null, initialLoading: true });

  function handleLoadLeads() {
    const controller = new AbortController();
    const canceled = { current: false };
    const executeFetch = async () => {
      const response = await privateRequest({ url: "crm/leads", params: { sort: "-createdAt", ...params }, signal: controller.signal, language });
      setPaginatedLeads(response);
    };
    handleRequest(language, setLoading, setError, executeFetch, canceled);
    return () => {
      controller.abort();
      canceled.current = true;
    };
  }

  useEffect(() => {
    setSearchParams(params, { replace: true });
    const cancelRequest = handleLoadLeads();
    return cancelRequest;
  }, [activePage, stage, segment, category, debouncedQ, includeArchived]);

  const [modalOpened, { open: openModal, close: closeModal }] = useDisclosure(false);
  const [importOpened, { open: openImport, close: closeImport }] = useDisclosure(false);
  // Acceptance report finding 8: "CSV import... not in menu" - matches the backend's own gate
  // (requireCrmRole('admin', 'md') on routes/import/importCrmLeadRoute.js), so the button is only
  // ever shown to a role that can actually use it.
  const canImport = role === "admin" || role === "md";

  return (
    <AdminLayoutBox
      header={{
        title: translate("Leads", "العملاء المحتملون"),
        sideElements: (
          <div className="flex flex-wrap items-center gap-2">
            {canImport && (
              <>
                <DownloadSampleButton url="import/crm-leads/sample" filename="reservia-crm-leads-template.csv" />
                <Button onClick={openImport} variant="light" color="grape" leftSection={<solidIcons.ArrowUp />}>
                  {translate("Import CSV", "استيراد CSV")}
                </Button>
              </>
            )}
            <Button onClick={openModal} color="teal" leftSection={<solidIcons.Plus />}>
              {translate("New Lead", "عميل محتمل جديد")}
            </Button>
          </div>
        ),
      }}
    >
      <div className="mb-4 grid grid-cols-1 gap-3 rounded-lg border border-gray-100 p-3 sm:grid-cols-3">
        <TextInput
          value={q}
          onChange={(e) => (setActivePage(1), setQ(e.target.value))}
          label={translate("Search", "بحث")}
          placeholder={translate("Name or reference code", "الاسم أو الرمز المرجعي")}
        />
        <Select
          value={stage || null}
          onChange={(v) => (setActivePage(1), setStage((v as CrmStage) || ""))}
          data={CRM_STAGES.map((s) => ({ value: s, label: stageLabel(s) }))}
          label={translate("Stage", "المرحلة")}
          clearable
        />
        <Select
          value={segment || null}
          onChange={(v) => (setActivePage(1), setSegment((v as CrmSegment) || ""))}
          data={CRM_SEGMENTS.map((s) => ({ value: s, label: s }))}
          label={translate("Segment", "القطاع")}
          clearable
        />
        <Select
          value={category || null}
          onChange={(v) => (setActivePage(1), setCategory(v || ""))}
          data={categories.map((c) => ({ value: c.name, label: translate(c.name, c.nameAr || c.name) }))}
          label={translate("Category", "الفئة")}
          clearable
          data-testid="leads-category-filter"
        />
        {canSeeArchived && (
          <Switch
            checked={includeArchived}
            onChange={(e) => (setActivePage(1), setIncludeArchived(e.currentTarget.checked))}
            label={translate("Show archived leads", "إظهار العملاء المؤرشفين")}
            className="self-center sm:col-span-3"
          />
        )}
      </div>

      {loading ? (
        <LoadingSection message={translate("Loading leads...", "جاري تحميل العملاء المحتملين...")} />
      ) : error ? (
        <ErrorSection
          errorTitle={translate("Error loading leads", "خطأ في تحميل العملاء المحتملين")}
          errorMessage={error}
          button={{ text: translate("Try again", "حاول مرة أخرى"), onClick: handleLoadLeads }}
        />
      ) : (
        paginatedLeads &&
        (paginatedLeads.data.length === 0 ? (
          <EmptySection useDefaultImg message={translate("No leads found", "لا يوجد عملاء محتملون")} />
        ) : (
          <>
            <DataTableContainer>
              <DataTable className="min-w-[1100px]">
                <Table.Thead className={dataTableHeadClassName}>
                  <Table.Tr>
                    <Table.Th>{translate("Ref", "الرمز")}</Table.Th>
                    <Table.Th>{translate("Name", "الاسم")}</Table.Th>
                    <Table.Th>{translate("Phone", "الهاتف")}</Table.Th>
                    <Table.Th>{translate("Segment", "القطاع")}</Table.Th>
                    <Table.Th>{translate("Category / size", "الفئة / الحجم")}</Table.Th>
                    <Table.Th>{translate("Stage", "المرحلة")}</Table.Th>
                    <Table.Th>{translate("Owner", "المسؤول")}</Table.Th>
                    <Table.Th className="text-right">{translate("Value", "القيمة")}</Table.Th>
                    <Table.Th>{translate("Created", "تاريخ الإنشاء")}</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {paginatedLeads.data.map((lead) => (
                    <ClickableRow
                      key={lead._id}
                      className={`cursor-pointer ${lead.archived ? "opacity-50" : ""}`}
                      onClick={() => navigate(lead._id)}
                    >
                      <Table.Td className="whitespace-nowrap font-mono text-xs">
                        {lead.refCode}
                        {lead.archived && (
                          <Badge color="gray" variant="light" className="ms-2">
                            {translate("Archived", "مؤرشف")}
                          </Badge>
                        )}
                      </Table.Td>
                      <Table.Td>
                        <TruncatedText text={lead.name || "-"} maxWidthClassName="max-w-[160px]" />
                      </Table.Td>
                      <Table.Td className="whitespace-nowrap">{lead.phoneE164}</Table.Td>
                      <Table.Td className="whitespace-nowrap">{lead.segment}</Table.Td>
                      <Table.Td className="whitespace-nowrap">
                        {categoryLabel(translate, categories, categoryNameOfLead(lead))}
                        {/* Developer Note Rev 01, L4: arrived without a size - can not move past Contacted until one is entered. */}
                        {isSizeMissing(lead) ? (
                          <Badge color="red" variant="light" size="xs" className="ms-2" data-testid={`lead-size-missing-${lead._id}`}>
                            {translate("Size missing", "الحجم غير محدد")}
                          </Badge>
                        ) : (
                          <span className="ms-2 text-xs text-gray-500">{leadSizeText(translate, categories, lead)}</span>
                        )}
                      </Table.Td>
                      <Table.Td className="whitespace-nowrap">
                        <Badge color={stageBadgeColor(lead.stage)} variant="light">
                          {stageLabel(lead.stage)}
                        </Badge>
                      </Table.Td>
                      <Table.Td className="whitespace-nowrap">{lead.owner?.name || "-"}</Table.Td>
                      <Table.Td className="whitespace-nowrap text-right tabular-nums">
                        {lead.valueEgp ? formatAmount(lead.valueEgp, translations.currency) : "-"}
                      </Table.Td>
                      <Table.Td className="whitespace-nowrap">{formatDate(lead.createdAt, language)}</Table.Td>
                    </ClickableRow>
                  ))}
                </Table.Tbody>
              </DataTable>
            </DataTableContainer>

            <PaginationHandler<CrmLead> paginatedData={paginatedLeads} activePage={activePage} setActivePage={setActivePage} />
          </>
        ))
      )}

      <LeadModal opened={modalOpened} close={closeModal} callback={(lead) => navigate(lead._id)} />

      {canImport && (
        <ImportWizardModal
          opened={importOpened}
          close={closeImport}
          title={translate("Import Leads from CSV", "استيراد العملاء المحتملين من CSV")}
          previewUrl="import/crm-leads/preview"
          commitUrl="import/crm-leads/commit"
          onImported={() => handleLoadLeads()}
        />
      )}
    </AdminLayoutBox>
  );
}
