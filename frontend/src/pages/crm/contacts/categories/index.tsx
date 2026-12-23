import { useEffect, useState } from "react";
import { Badge, Button, Switch, Table, TextInput } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import useDocumentTitle from "@/hooks/useDocumentTitle";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import paths from "@/utils/constants/paths";
import AdminLayoutBox from "@/components/ui/admin-layout-box";
import LoadingSection from "@/components/ui/sections/loading";
import ErrorSection from "@/components/ui/sections/error";
import ErrorAlert from "@/components/ui/error-alert";
import Modal from "@/components/ui/modal";
import { DataTable, DataTableContainer, dataTableHeadClassName } from "@/components/ui/data-table";
import { solidIcons } from "@/components/icons";
import { CrmContactCategory } from "@/types/crm";
import errorMessage from "@/utils/helpers/error-message";

// Reservia CRM Contacts tab (Developer Request, 22 Dec 2026, section 1: "Category... (editable
// list)") - the admin-only screen to list/add/rename/retire-or-reactivate contact categories.
// Backend CRUD already existed (controller/crm/contactController.js#listCategories/createCategory/
// updateCategory, routes/crm/contactRoute.js's own CRM_CONTACT_ADMIN_ROLES = ['md','admin'] gate -
// this route is wrapped in the SAME CrmRoleGuard, see App.tsx) - this page was the missing frontend.
//
// "Retiring is a status flip, never a delete" (contactCategoryModel.js's own header comment: a
// `system` default "may be deactivated... but is never deleted outright, so a historical contact's
// category value always still resolves to a real label") - there is deliberately no Delete button
// here at all, only Retire/Reactivate (PATCH active:true/false). Mirrors
// pages/admin/expense-categories/index.tsx's own shape (list + modal form + inline status toggle)
// so this reads as a natural extension of the existing admin-category pattern in this codebase, not
// a new one - the one difference is the missing Delete button, which that page keeps (expense
// categories CAN be hard-deleted while unused; contact categories, per the request, never can).

export default function CrmContactCategories() {
  const { language, translate } = useLanguage();
  useDocumentTitle(`${translate("Contact Categories", "فئات جهات الاتصال")} | Reservia CRM`);

  const { privateRequest, loading, setLoading, error, setError, data, setData } = useDataHandler<CrmContactCategory[]>({
    initialData: [],
    initialLoading: true,
  });

  function load() {
    handleRequest(language, setLoading, setError, async () => {
      const res = await privateRequest({ url: "crm/contacts/categories", language });
      setData((res.data as CrmContactCategory[]) || []);
    });
  }
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [editing, setEditing] = useState<CrmContactCategory | "new" | null>(null);
  const [labelEn, setLabelEn] = useState("");
  const [labelAr, setLabelAr] = useState("");
  const [active, setActive] = useState(true);
  const { loading: saving, setLoading: setSaving, error: saveError, setError: setSaveError, privateRequest: saveRequest } = useDataHandler({ initialData: null });
  const [actionError, setActionError] = useState("");

  function openForm(category: CrmContactCategory | "new") {
    setEditing(category);
    setSaveError("");
    setLabelEn(category === "new" ? "" : category.labelEn);
    setLabelAr(category === "new" ? "" : category.labelAr || "");
    setActive(category === "new" ? true : category.active);
  }

  function save(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    handleRequest(language, setSaving, setSaveError, async () => {
      if (editing === "new") {
        await saveRequest({ method: "POST", url: "crm/contacts/categories", data: { labelEn: labelEn.trim(), labelAr: labelAr.trim() || null }, language });
      } else {
        await saveRequest({ method: "PATCH", url: `crm/contacts/categories/${editing._id}`, data: { labelEn: labelEn.trim(), labelAr: labelAr.trim() || null, active }, language });
      }
      setEditing(null);
      load();
    });
  }

  async function toggleActive(category: CrmContactCategory) {
    setActionError("");
    try {
      await privateRequest({ method: "PATCH", url: `crm/contacts/categories/${category._id}`, data: { active: !category.active }, language });
      load();
    } catch (err) {
      setActionError(errorMessage(err));
    }
  }

  return (
    <AdminLayoutBox
      header={{
        title: translate("Contact Categories", "فئات جهات الاتصال"),
        subTitle: translate("The editable category list every contact is filed under - retiring hides it from new contacts without touching history.", "قائمة الفئات القابلة للتعديل التي تُصنَّف تحتها جهات الاتصال - الإيقاف يخفيها عن الجهات الجديدة دون المساس بالسجل."),
        backLink: `/${paths.crm}/${paths.contacts}`,
        sideElements: (
          <Button onClick={() => openForm("new")} color="teal" leftSection={<solidIcons.Plus />}>
            {translate("New Category", "فئة جديدة")}
          </Button>
        ),
      }}
    >
      {actionError && <ErrorAlert error={actionError} />}
      {loading ? (
        <LoadingSection message={translate("Loading categories...", "جاري تحميل الفئات...")} />
      ) : error ? (
        <ErrorSection errorTitle={translate("Error loading categories", "خطأ في تحميل الفئات")} errorMessage={error} button={{ text: translate("Try again", "حاول مرة أخرى"), onClick: load }} />
      ) : (
        <DataTableContainer>
          <DataTable className="text-sm">
            <Table.Thead className={dataTableHeadClassName}>
              <Table.Tr>
                <Table.Th>{translate("Name", "الاسم")}</Table.Th>
                <Table.Th>{translate("Key", "المعرّف")}</Table.Th>
                <Table.Th>{translate("Status", "الحالة")}</Table.Th>
                <Table.Th />
                <Table.Th />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {data.map((c) => (
                <Table.Tr key={c._id} className={c.active ? "" : "opacity-60"}>
                  <Table.Td className="max-w-[260px]">
                    <p className="truncate font-medium">{language === "ar-EG" && c.labelAr ? c.labelAr : c.labelEn}</p>
                    {c.labelAr && <p className="truncate text-xs text-gray-500">{language === "ar-EG" ? c.labelEn : c.labelAr}</p>}
                  </Table.Td>
                  <Table.Td className="whitespace-nowrap font-mono text-xs text-gray-500">{c.key}</Table.Td>
                  <Table.Td>
                    <Badge color={c.active ? "green" : "gray"} variant="light">
                      {c.active ? translate("Active", "نشطة") : translate("Retired", "متوقفة")}
                    </Badge>
                    {c.system && (
                      <Badge color="grape" variant="outline" size="xs" className="ms-1">
                        {translate("Default", "افتراضية")}
                      </Badge>
                    )}
                  </Table.Td>
                  <Table.Td className="whitespace-nowrap text-end">
                    <Button size="compact-sm" variant="subtle" onClick={() => openForm(c)}>
                      {translate("Edit", "تعديل")}
                    </Button>
                  </Table.Td>
                  <Table.Td className="whitespace-nowrap text-end">
                    <Button size="compact-sm" variant="subtle" color={c.active ? "gray" : "green"} onClick={() => toggleActive(c)}>
                      {c.active ? translate("Retire", "إيقاف") : translate("Reactivate", "إعادة تفعيل")}
                    </Button>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </DataTable>
        </DataTableContainer>
      )}

      <Modal opened={!!editing} onClose={() => setEditing(null)} title={editing === "new" ? translate("New Category", "فئة جديدة") : translate("Edit Category", "تعديل الفئة")}>
        <form onSubmit={save} className="flex flex-col gap-3">
          {saveError && <ErrorAlert error={saveError} />}
          <TextInput label={translate("Name (English)", "الاسم (إنجليزي)")} value={labelEn} onChange={(e) => setLabelEn(e.target.value)} maxLength={100} autoFocus required />
          <TextInput label={translate("Name (Arabic)", "الاسم (عربي)")} value={labelAr} onChange={(e) => setLabelAr(e.target.value)} maxLength={100} dir="rtl" />
          {editing && editing !== "new" && (
            <Switch
              label={translate("Active - can be chosen for new/edited contacts", "نشطة - يمكن اختيارها لجهات الاتصال الجديدة/المعدَّلة")}
              checked={active}
              onChange={(e) => setActive(e.currentTarget.checked)}
              description={editing.system ? translate("A default category can be retired like any other, but is never deleted - existing contacts keep it.", "يمكن إيقاف الفئات الافتراضية كغيرها، لكنها لا تُحذف أبداً - تحتفظ بها جهات الاتصال الحالية.") : undefined}
            />
          )}
          <Button type="submit" loading={saving} disabled={!labelEn.trim()} color="teal">
            {translate("Save", "حفظ")}
          </Button>
        </form>
      </Modal>
    </AdminLayoutBox>
  );
}
