import { useEffect, useMemo, useState } from "react";
import { useDebounce } from "use-debounce";
import { useDisclosure } from "@mantine/hooks";
import { Link, useSearchParams } from "react-router-dom";
import { useLanguage } from "@/context/LanguageContext";
import { useSystemAccess } from "@/context/SystemAccessContext";
import useDocumentTitle from "@/hooks/useDocumentTitle";
import useDataHandler from "@/hooks/useDataHandler";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import handleRequest from "@/utils/helpers/handle-request";
import { formatDate } from "@/utils/helpers/date-formaters";
import { notifyError } from "@/utils/helpers/notifiers";
import { PaginatedData } from "@/types/global";
import paths from "@/utils/constants/paths";
import { CRM_GOVERNORATES, CRM_CONTACT_LEAD_SOURCES, CrmContact, CrmContactCategory, CrmRole } from "@/types/crm";
import { Badge, Button, Checkbox, Menu, Select, Switch, Table, TextInput } from "@mantine/core";
import AdminLayoutBox from "@/components/ui/admin-layout-box";
import LoadingSection from "@/components/ui/sections/loading";
import ErrorSection from "@/components/ui/sections/error";
import EmptySection from "@/components/ui/sections/empty";
import PaginationHandler from "@/components/ui/pagination-handler";
import { DataTable, DataTableContainer, dataTableHeadClassName } from "@/components/ui/data-table";
import { ClickableRow } from "@/components/ui/clickable-row";
import TruncatedText from "@/components/ui/truncated-text";
import { solidIcons } from "@/components/icons";
import { InlineSelectCell, InlineTextCell } from "./_components/inline-cells";
import { CONTACT_EMAIL_ERROR, CONTACT_MOBILE_ERROR, isValidContactEmail, isValidEgyptianPhone } from "@/utils/crm/contactValidation";
import ContactFormModal from "./_components/contact-form-modal";
import ContactDetailModal from "./_components/contact-detail-modal";
import ContactImportWizardModal from "./_components/contact-import-wizard-modal";

// Reservia CRM Contacts tab (Developer Request, 22 Dec 2026): "Please add a new Contacts tab to the
// CRM toolbar, holding all Reservia contacts in one spreadsheet-style list, with upload from Excel."
// Extends the SAME DataTable/DataTableContainer primitives pages/crm/leads/index.tsx already uses -
// no new table library.

type ColumnKey = "name" | "jobTitle" | "company" | "category" | "mobile" | "officePhone" | "email" | "website" | "linkedin" | "city" | "region" | "leadSource" | "owner" | "tags" | "created" | "updated";

const COLUMN_LABELS: Record<ColumnKey, { en: string; ar: string }> = {
  name: { en: "Name", ar: "الاسم" },
  jobTitle: { en: "Job Title", ar: "المسمى الوظيفي" },
  company: { en: "Company", ar: "الشركة" },
  category: { en: "Category", ar: "الفئة" },
  mobile: { en: "Mobile / WhatsApp", ar: "الجوال / واتساب" },
  officePhone: { en: "Office Phone", ar: "هاتف المكتب" },
  email: { en: "Email", ar: "البريد الإلكتروني" },
  website: { en: "Website", ar: "الموقع" },
  linkedin: { en: "LinkedIn", ar: "لينكدإن" },
  city: { en: "City", ar: "المدينة" },
  region: { en: "Governorate / Region", ar: "المحافظة / المنطقة" },
  leadSource: { en: "Lead Source", ar: "مصدر العميل" },
  owner: { en: "Owner", ar: "المسؤول" },
  tags: { en: "Tags", ar: "الوسوم" },
  created: { en: "Created", ar: "تاريخ الإنشاء" },
  updated: { en: "Updated", ar: "تاريخ التحديث" },
};
const DEFAULT_VISIBLE: ColumnKey[] = ["name", "jobTitle", "company", "category", "mobile", "email", "region", "owner", "created"];
const ALL_COLUMNS = Object.keys(COLUMN_LABELS) as ColumnKey[];
const VISIBILITY_STORAGE_KEY = "crm-contacts-visible-columns-v1";

export default function CrmContacts() {
  const { language, translate } = useLanguage();
  const privateRequest = usePrivateRequest();
  const { systems } = useSystemAccess();
  const role = systems?.CRM?.role as CrmRole | null | undefined;
  const canAdmin = role === "md" || role === "admin";

  useDocumentTitle(`${translate("Contacts", "جهات الاتصال")} | Reservia CRM`);

  const [searchParams, setSearchParams] = useSearchParams();
  const [activePage, setActivePage] = useState(parseInt(searchParams.get("page") || "1"));
  const [q, setQ] = useState(searchParams.get("q") || "");
  const [debouncedQ] = useDebounce(q, 350);
  const [category, setCategory] = useState(searchParams.get("category") || "");
  const [governorate, setGovernorate] = useState(searchParams.get("governorate") || "");
  const [leadSource, setLeadSource] = useState(searchParams.get("leadSource") || "");
  const [owner, setOwner] = useState(searchParams.get("owner") || "");
  // Gap-fill (23 Dec 2026) - Mobile/WhatsApp, Email, City: free-text CONTAINS filters (never part of
  // the cross-column `q` search - see controller/crm/contactController.js's own comment for why),
  // debounced exactly like `q` above so every keystroke doesn't fire a request.
  const [mobile, setMobile] = useState(searchParams.get("mobile") || "");
  const [debouncedMobile] = useDebounce(mobile, 350);
  const [emailFilter, setEmailFilter] = useState(searchParams.get("email") || "");
  const [debouncedEmailFilter] = useDebounce(emailFilter, 350);
  const [city, setCity] = useState(searchParams.get("city") || "");
  const [debouncedCity] = useDebounce(city, 350);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [sort, setSort] = useState(searchParams.get("sort") || "-createdAt");

  const [categories, setCategories] = useState<CrmContactCategory[]>([]);
  const [team, setTeam] = useState<{ value: string; label: string }[]>([]);

  const [visibleColumns, setVisibleColumns] = useState<Set<ColumnKey>>(() => {
    try {
      const stored = localStorage.getItem(VISIBILITY_STORAGE_KEY);
      return stored ? new Set(JSON.parse(stored)) : new Set(DEFAULT_VISIBLE);
    } catch {
      return new Set(DEFAULT_VISIBLE);
    }
  });
  function toggleColumn(key: ColumnKey) {
    setVisibleColumns((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      localStorage.setItem(VISIBILITY_STORAGE_KEY, JSON.stringify([...next]));
      return next;
    });
  }
  const isVisible = (k: ColumnKey) => visibleColumns.has(k);

  const params = {
    page: activePage.toString(),
    sort,
    ...(debouncedQ ? { q: debouncedQ } : {}),
    ...(category ? { category } : {}),
    ...(governorate ? { governorate } : {}),
    ...(leadSource ? { leadSource } : {}),
    ...(owner ? { owner } : {}),
    ...(debouncedMobile ? { mobile: debouncedMobile } : {}),
    ...(debouncedEmailFilter ? { email: debouncedEmailFilter } : {}),
    ...(debouncedCity ? { city: debouncedCity } : {}),
    ...(includeArchived && canAdmin ? { includeArchived: "1" } : {}),
  };

  const {
    privateRequest: dataRequest,
    loading,
    setLoading,
    error,
    setError,
    data: paginatedContacts,
    setData: setPaginatedContacts,
  } = useDataHandler<PaginatedData<CrmContact>>({ initialData: null, initialLoading: true });

  function handleLoad() {
    const controller = new AbortController();
    const canceled = { current: false };
    const executeFetch = async () => {
      const response = await dataRequest({ url: "crm/contacts", params, signal: controller.signal, language });
      setPaginatedContacts(response);
    };
    handleRequest(language, setLoading, setError, executeFetch, canceled);
    return () => {
      controller.abort();
      canceled.current = true;
    };
  }

  useEffect(() => {
    setSearchParams(params, { replace: true });
    const cancel = handleLoad();
    return cancel;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePage, debouncedQ, category, governorate, leadSource, owner, debouncedMobile, debouncedEmailFilter, debouncedCity, includeArchived, sort]);

  useEffect(() => {
    privateRequest({ url: "crm/contacts/categories", language })
      .then((res) => setCategories(res.data as CrmContactCategory[]))
      .catch(() => {});
    privateRequest({ url: "crm/team", language })
      .then((res) => setTeam((res.data as { _id: string; name: string }[]).map((u) => ({ value: u._id, label: u.name }))))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function toggleSort(field: string) {
    setActivePage(1);
    setSort((prev) => (prev === field ? `-${field}` : prev === `-${field}` ? field : field));
  }
  function sortIndicator(field: string) {
    if (sort === field) return <solidIcons.ArrowUp size={10} className="inline ms-1" />;
    if (sort === `-${field}`) return <solidIcons.ArrowDown size={10} className="inline ms-1" />;
    return null;
  }
  function SortableTh({ field, children }: { field: string; children: React.ReactNode }) {
    return (
      <Table.Th>
        <button type="button" className="flex items-center whitespace-nowrap" onClick={() => toggleSort(field)}>
          {children}
          {sortIndicator(field)}
        </button>
      </Table.Th>
    );
  }

  async function patchContact(id: string, patch: Partial<Record<string, unknown>>) {
    try {
      const res = await privateRequest({ url: `crm/contacts/${id}`, method: "PATCH", data: patch, language });
      setPaginatedContacts((prev) => (prev ? { ...prev, data: prev.data.map((c) => (c._id === id ? (res.data as CrmContact) : c)) } : prev));
    } catch (err) {
      notifyError({ language, message: (err as { message?: string })?.message || translate("Could not save this change.", "تعذر حفظ هذا التغيير.") });
    }
  }

  const [createOpened, { open: openCreate, close: closeCreate }] = useDisclosure(false);
  const [importOpened, { open: openImport, close: closeImport }] = useDisclosure(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailOpened, { open: openDetail, close: closeDetail }] = useDisclosure(false);

  const categoryOptions = useMemo(() => categories.filter((c) => c.active).map((c) => ({ value: c.key, label: translate(c.labelEn, c.labelAr || c.labelEn) })), [categories, translate]);

  async function handleExport() {
    try {
      await privateRequest({
        url: "crm/contacts/export",
        params: { ...params, columns: [...visibleColumns].flatMap((k) => EXPORT_COLUMN_FOR[k] || []).join(",") },
        download: true,
        filename: `reservia-crm-contacts-${new Date().toISOString().slice(0, 10)}.csv`,
        language,
      });
    } catch (err) {
      notifyError({ language, message: (err as { message?: string })?.message || translate("Nothing to export for the current view.", "لا يوجد شيء للتصدير للعرض الحالي.") });
    }
  }

  return (
    <AdminLayoutBox
      header={{
        title: translate("Contacts", "جهات الاتصال"),
        sideElements: (
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={handleExport} variant="light" color="gray" leftSection={<solidIcons.Download />}>
              {translate("Export to Excel", "تصدير إلى إكسل")}
            </Button>
            {canAdmin && (
              <Button onClick={openImport} variant="light" color="grape" leftSection={<solidIcons.ArrowUp />}>
                {translate("Import from Excel", "استيراد من إكسل")}
              </Button>
            )}
            {canAdmin && (
              <Button component={Link} to={`/${paths.crm}/${paths.contacts}/${paths.contactCategories}`} variant="light" color="dark" leftSection={<solidIcons.Adjustments />}>
                {translate("Manage Categories", "إدارة الفئات")}
              </Button>
            )}
            <Menu closeOnItemClick={false} position="bottom-end">
              <Menu.Target>
                <Button variant="light" color="dark" leftSection={<solidIcons.Adjustments />}>
                  {translate("Columns", "الأعمدة")}
                </Button>
              </Menu.Target>
              <Menu.Dropdown>
                {ALL_COLUMNS.map((k) => (
                  <Menu.Item key={k} onClick={() => toggleColumn(k)}>
                    <Checkbox readOnly checked={isVisible(k)} label={translate(COLUMN_LABELS[k].en, COLUMN_LABELS[k].ar)} />
                  </Menu.Item>
                ))}
              </Menu.Dropdown>
            </Menu>
            <Button onClick={openCreate} color="teal" leftSection={<solidIcons.Plus />}>
              {translate("New Contact", "جهة اتصال جديدة")}
            </Button>
          </div>
        ),
      }}
    >
      <div className="mb-4 grid grid-cols-1 gap-3 rounded-lg border border-gray-100 p-3 sm:grid-cols-3 lg:grid-cols-5">
        <TextInput
          value={q}
          onChange={(e) => (setActivePage(1), setQ(e.target.value))}
          label={translate("Search", "بحث")}
          placeholder={translate("Name, company, job title, tags...", "الاسم، الشركة، المسمى الوظيفي، الوسوم...")}
        />
        <Select value={category || null} onChange={(v) => (setActivePage(1), setCategory(v || ""))} data={categoryOptions} label={translate("Category", "الفئة")} clearable searchable />
        <Select value={governorate || null} onChange={(v) => (setActivePage(1), setGovernorate(v || ""))} data={CRM_GOVERNORATES.map((g) => ({ value: g.en, label: translate(g.en, g.ar) }))} label={translate("Governorate", "المحافظة")} clearable searchable />
        <Select value={leadSource || null} onChange={(v) => (setActivePage(1), setLeadSource(v || ""))} data={CRM_CONTACT_LEAD_SOURCES.map((s) => ({ value: s, label: s }))} label={translate("Lead Source", "مصدر العميل")} clearable />
        <Select value={owner || null} onChange={(v) => (setActivePage(1), setOwner(v || ""))} data={team} label={translate("Owner", "المسؤول")} clearable searchable />
        <TextInput
          value={mobile}
          onChange={(e) => (setActivePage(1), setMobile(e.target.value))}
          label={translate("Mobile / WhatsApp", "الجوال / واتساب")}
          placeholder={translate("Any format - 01012345678, +20...", "أي صيغة - 01012345678، +20...")}
          type="tel"
        />
        <TextInput
          value={emailFilter}
          onChange={(e) => (setActivePage(1), setEmailFilter(e.target.value))}
          label={translate("Email", "البريد الإلكتروني")}
          placeholder={translate("Contains...", "يحتوي على...")}
          type="email"
        />
        <TextInput
          value={city}
          onChange={(e) => (setActivePage(1), setCity(e.target.value))}
          label={translate("City", "المدينة")}
          placeholder={translate("Contains...", "يحتوي على...")}
        />
        {canAdmin && (
          <Switch
            checked={includeArchived}
            onChange={(e) => (setActivePage(1), setIncludeArchived(e.currentTarget.checked))}
            label={translate("Show deleted (archived) contacts", "إظهار جهات الاتصال المحذوفة (المؤرشفة)")}
            className="self-center lg:col-span-2"
          />
        )}
      </div>

      {loading ? (
        <LoadingSection message={translate("Loading contacts...", "جاري تحميل جهات الاتصال...")} />
      ) : error ? (
        <ErrorSection errorTitle={translate("Error loading contacts", "خطأ في تحميل جهات الاتصال")} errorMessage={error} button={{ text: translate("Try again", "حاول مرة أخرى"), onClick: handleLoad }} />
      ) : (
        paginatedContacts &&
        (paginatedContacts.data.length === 0 ? (
          <EmptySection useDefaultImg message={translate("No contacts found", "لا توجد جهات اتصال")} />
        ) : (
          <>
            <DataTableContainer>
              <DataTable className="min-w-[1400px]">
                <Table.Thead className={dataTableHeadClassName}>
                  <Table.Tr>
                    <SortableTh field="nameEn">{translate(COLUMN_LABELS.name.en, COLUMN_LABELS.name.ar)}</SortableTh>
                    {isVisible("jobTitle") && <Table.Th>{translate(COLUMN_LABELS.jobTitle.en, COLUMN_LABELS.jobTitle.ar)}</Table.Th>}
                    {isVisible("company") && <Table.Th>{translate(COLUMN_LABELS.company.en, COLUMN_LABELS.company.ar)}</Table.Th>}
                    {isVisible("category") && <Table.Th>{translate(COLUMN_LABELS.category.en, COLUMN_LABELS.category.ar)}</Table.Th>}
                    {isVisible("mobile") && <SortableTh field="mobileE164">{translate(COLUMN_LABELS.mobile.en, COLUMN_LABELS.mobile.ar)}</SortableTh>}
                    {isVisible("officePhone") && <Table.Th>{translate(COLUMN_LABELS.officePhone.en, COLUMN_LABELS.officePhone.ar)}</Table.Th>}
                    {isVisible("email") && <SortableTh field="email">{translate(COLUMN_LABELS.email.en, COLUMN_LABELS.email.ar)}</SortableTh>}
                    {isVisible("website") && <Table.Th>{translate(COLUMN_LABELS.website.en, COLUMN_LABELS.website.ar)}</Table.Th>}
                    {isVisible("linkedin") && <Table.Th>{translate(COLUMN_LABELS.linkedin.en, COLUMN_LABELS.linkedin.ar)}</Table.Th>}
                    {isVisible("city") && <SortableTh field="city">{translate(COLUMN_LABELS.city.en, COLUMN_LABELS.city.ar)}</SortableTh>}
                    {isVisible("region") && <Table.Th>{translate(COLUMN_LABELS.region.en, COLUMN_LABELS.region.ar)}</Table.Th>}
                    {isVisible("leadSource") && <Table.Th>{translate(COLUMN_LABELS.leadSource.en, COLUMN_LABELS.leadSource.ar)}</Table.Th>}
                    {isVisible("owner") && <Table.Th>{translate(COLUMN_LABELS.owner.en, COLUMN_LABELS.owner.ar)}</Table.Th>}
                    {isVisible("tags") && <Table.Th>{translate(COLUMN_LABELS.tags.en, COLUMN_LABELS.tags.ar)}</Table.Th>}
                    {isVisible("created") && <SortableTh field="createdAt">{translate(COLUMN_LABELS.created.en, COLUMN_LABELS.created.ar)}</SortableTh>}
                    {isVisible("updated") && <SortableTh field="updatedAt">{translate(COLUMN_LABELS.updated.en, COLUMN_LABELS.updated.ar)}</SortableTh>}
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {paginatedContacts.data.map((c) => (
                    <ClickableRow
                      key={c._id}
                      className={c.archived ? "opacity-50" : ""}
                      onClick={() => {
                        setDetailId(c._id);
                        openDetail();
                      }}
                    >
                      <Table.Td className="whitespace-nowrap">
                        <InlineTextCell value={c.nameEn || ""} onSave={(v) => patchContact(c._id, { nameEn: v })} placeholder={c.nameAr || "-"} />
                        {c.archived && (
                          <Badge color="gray" variant="light" size="xs" className="ms-1">
                            {translate("Archived", "مؤرشف")}
                          </Badge>
                        )}
                      </Table.Td>
                      {isVisible("jobTitle") && (
                        <Table.Td>
                          <InlineTextCell value={c.jobTitle || ""} onSave={(v) => patchContact(c._id, { jobTitle: v })} />
                        </Table.Td>
                      )}
                      {isVisible("company") && (
                        <Table.Td className="whitespace-nowrap">
                          <TruncatedText text={c.companyName || c.company?.name || "-"} maxWidthClassName="max-w-[160px]" />
                        </Table.Td>
                      )}
                      {isVisible("category") && (
                        <Table.Td>
                          <InlineSelectCell value={c.category || ""} options={categoryOptions} onSave={(v) => patchContact(c._id, { category: v || null })} />
                        </Table.Td>
                      )}
                      {isVisible("mobile") && (
                        <Table.Td className="whitespace-nowrap">
                          <InlineTextCell
                            value={c.mobileE164 || ""}
                            onSave={(v) => patchContact(c._id, { mobile: v })}
                            type="tel"
                            validate={(v) => (v.trim() && !isValidEgyptianPhone(v) ? translate(CONTACT_MOBILE_ERROR.en, CONTACT_MOBILE_ERROR.ar) : null)}
                          />
                        </Table.Td>
                      )}
                      {isVisible("officePhone") && (
                        <Table.Td className="whitespace-nowrap">
                          <InlineTextCell value={c.officePhone || ""} onSave={(v) => patchContact(c._id, { officePhone: v })} type="tel" />
                        </Table.Td>
                      )}
                      {isVisible("email") && (
                        <Table.Td className="whitespace-nowrap">
                          <InlineTextCell
                            value={c.email || ""}
                            onSave={(v) => patchContact(c._id, { email: v })}
                            type="email"
                            validate={(v) => (v.trim() && !isValidContactEmail(v) ? translate(CONTACT_EMAIL_ERROR.en, CONTACT_EMAIL_ERROR.ar) : null)}
                          />
                        </Table.Td>
                      )}
                      {isVisible("website") && (
                        <Table.Td>
                          <TruncatedText text={c.website || "-"} maxWidthClassName="max-w-[140px]" />
                        </Table.Td>
                      )}
                      {isVisible("linkedin") && (
                        <Table.Td>
                          <TruncatedText text={c.linkedin || "-"} maxWidthClassName="max-w-[140px]" />
                        </Table.Td>
                      )}
                      {isVisible("city") && (
                        <Table.Td className="whitespace-nowrap">
                          <InlineTextCell value={c.city || ""} onSave={(v) => patchContact(c._id, { city: v })} />
                        </Table.Td>
                      )}
                      {isVisible("region") && (
                        <Table.Td className="whitespace-nowrap">
                          <InlineSelectCell value={c.governorate || ""} options={CRM_GOVERNORATES.map((g) => ({ value: g.en, label: translate(g.en, g.ar) }))} onSave={(v) => patchContact(c._id, { governorate: v || null })} />
                          {c.region && <div className="text-xs text-gray-400">{c.region}</div>}
                        </Table.Td>
                      )}
                      {isVisible("leadSource") && (
                        <Table.Td className="whitespace-nowrap">
                          <InlineSelectCell value={c.leadSource || ""} options={CRM_CONTACT_LEAD_SOURCES.map((s) => ({ value: s, label: s }))} onSave={(v) => patchContact(c._id, { leadSource: v || null })} />
                        </Table.Td>
                      )}
                      {isVisible("owner") && (
                        <Table.Td className="whitespace-nowrap">
                          <InlineSelectCell value={c.owner?._id || ""} options={team} onSave={(v) => patchContact(c._id, { owner: v || null })} />
                        </Table.Td>
                      )}
                      {isVisible("tags") && (
                        <Table.Td className="whitespace-nowrap">
                          {(c.tags || []).map((t) => (
                            <Badge key={t} size="xs" variant="light" color="grape" className="me-1">
                              {t}
                            </Badge>
                          ))}
                        </Table.Td>
                      )}
                      {isVisible("created") && <Table.Td className="whitespace-nowrap">{formatDate(c.createdAt, language)}</Table.Td>}
                      {isVisible("updated") && <Table.Td className="whitespace-nowrap">{formatDate(c.updatedAt, language)}</Table.Td>}
                    </ClickableRow>
                  ))}
                </Table.Tbody>
              </DataTable>
            </DataTableContainer>

            <PaginationHandler<CrmContact> paginatedData={paginatedContacts} activePage={activePage} setActivePage={setActivePage} />
          </>
        ))
      )}

      <ContactFormModal opened={createOpened} close={closeCreate} callback={() => handleLoad()} />
      <ContactDetailModal opened={detailOpened} close={closeDetail} contactId={detailId} onChanged={() => handleLoad()} />
      {canAdmin && <ContactImportWizardModal opened={importOpened} close={closeImport} onImported={() => handleLoad()} />}
    </AdminLayoutBox>
  );
}

// Maps a grid column to the backend export's column key (controller/crm/contactController.js
// EXPORT_COLUMNS) - "Export the current view" (request section 2) means the columns currently
// visible, not necessarily every column that exists.
const EXPORT_COLUMN_FOR: Record<ColumnKey, string[]> = {
  name: ["NameEN", "NameAR"],
  jobTitle: ["JobTitle"],
  company: ["Company"],
  category: ["Category"],
  mobile: ["Mobile"],
  officePhone: ["OfficePhone"],
  email: ["Email"],
  website: ["Website"],
  linkedin: ["LinkedIn"],
  city: ["City"],
  region: ["Governorate", "Region"],
  leadSource: ["LeadSource"],
  owner: ["Owner"],
  tags: ["Tags"],
  created: ["CreatedAt", "CreatedBy"],
  updated: ["UpdatedAt", "UpdatedBy"],
};
