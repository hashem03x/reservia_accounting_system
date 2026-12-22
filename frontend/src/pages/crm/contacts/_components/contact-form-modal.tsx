import { useEffect, useState } from "react";
import { Button, Select, TagsInput, Textarea, TextInput } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import Modal from "@/components/ui/modal";
import ErrorAlert from "@/components/ui/error-alert";
import GovernorateSelect from "@/pages/crm/_shared/governorate-select";
import { CRM_CONTACT_LEAD_SOURCES, CrmContact, CrmContactCategory } from "@/types/crm";

// Reservia CRM Contacts tab (Developer Request, 22 Dec 2026) - the create/edit form. One component
// for both: `contact` present -> PATCH /crm/contacts/:id (edit); absent -> POST /crm/contacts
// (create). Mirrors components/global/lead-modal/index.tsx's own shape (Modal + plain useState per
// field + handleRequest) so this reads as a natural extension of the existing CRM, not a new pattern.

export default function ContactFormModal({
  opened,
  close,
  contact,
  callback,
}: {
  opened: boolean;
  close: () => void;
  contact?: CrmContact | null;
  callback: (contact: CrmContact) => void;
}) {
  const { language, translate, translations } = useLanguage();
  const isEdit = !!contact;

  const [nameEn, setNameEn] = useState("");
  const [nameAr, setNameAr] = useState("");
  const [jobTitle, setJobTitle] = useState("");
  const [companyName, setCompanyName] = useState("");
  const [category, setCategory] = useState("");
  const [mobile, setMobile] = useState("");
  const [officePhone, setOfficePhone] = useState("");
  const [email, setEmail] = useState("");
  const [website, setWebsite] = useState("");
  const [linkedin, setLinkedin] = useState("");
  const [city, setCity] = useState("");
  const [governorate, setGovernorate] = useState("");
  const [leadSource, setLeadSource] = useState("");
  const [owner, setOwner] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [notes, setNotes] = useState("");

  const [categories, setCategories] = useState<CrmContactCategory[]>([]);
  const [companyOptions, setCompanyOptions] = useState<{ value: string; label: string }[]>([]);
  const [team, setTeam] = useState<{ value: string; label: string }[]>([]);

  const { privateRequest, loading, setLoading, error, setError } = useDataHandler({ initialData: null });

  useEffect(() => {
    if (!opened) return;
    privateRequest({ url: "crm/contacts/categories", language })
      .then((res) => setCategories(res.data as CrmContactCategory[]))
      .catch(() => {});
    privateRequest({ url: "crm/team", language })
      .then((res) => setTeam((res.data as { _id: string; name: string }[]).map((u) => ({ value: u._id, label: u.name }))))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened]);

  useEffect(() => {
    if (!opened) return;
    setNameEn(contact?.nameEn || "");
    setNameAr(contact?.nameAr || "");
    setJobTitle(contact?.jobTitle || "");
    setCompanyName(contact?.companyName || contact?.company?.name || "");
    setCategory(contact?.category || "");
    setMobile(contact?.mobileE164 || "");
    setOfficePhone(contact?.officePhone || "");
    setEmail(contact?.email || "");
    setWebsite(contact?.website || "");
    setLinkedin(contact?.linkedin || "");
    setCity(contact?.city || "");
    setGovernorate(contact?.governorate || "");
    setLeadSource(contact?.leadSource || "");
    setOwner(contact?.owner?._id || "");
    setTags(contact?.tags || []);
    setNotes(contact?.notes || "");
    setError("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened, contact]);

  function handleClose() {
    close();
  }

  async function searchCompanies(q: string) {
    if (!q || q.length < 2) return;
    try {
      const res = await privateRequest({ url: "crm/contacts/companies/search", params: { q }, language });
      setCompanyOptions((res.data as { _id: string; name: string }[]).map((c) => ({ value: c.name, label: c.name })));
    } catch {
      /* typeahead failures are silent - the free-text value is still usable */
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    handleRequest(language, setLoading, setError, async () => {
      const payload = {
        nameEn: nameEn.trim() || undefined,
        nameAr: nameAr.trim() || undefined,
        jobTitle: jobTitle.trim() || undefined,
        companyName: companyName.trim() || null,
        category: category || null,
        mobile: mobile.trim() || null,
        officePhone: officePhone.trim() || null,
        email: email.trim() || null,
        website: website.trim() || null,
        linkedin: linkedin.trim() || null,
        city: city.trim() || null,
        governorate: governorate || null,
        leadSource: leadSource || null,
        owner: owner || null,
        tags,
        notes: notes.trim() || null,
      };
      const res = isEdit
        ? await privateRequest({ url: `crm/contacts/${contact!._id}`, method: "PATCH", data: payload, language })
        : await privateRequest({ url: "crm/contacts", method: "POST", data: payload, language });
      callback(res.data as CrmContact);
      handleClose();
    });
  }

  return (
    <Modal opened={opened} onClose={handleClose} title={isEdit ? translate("Edit Contact", "تعديل جهة الاتصال") : translate("New Contact", "جهة اتصال جديدة")} size="lg">
      <form onSubmit={handleSubmit} className="flex max-h-[70vh] flex-col gap-3 overflow-y-auto pe-1">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <TextInput value={nameEn} onChange={(e) => setNameEn(e.target.value)} label={translate("Name (English)", "الاسم (إنجليزي)")} autoFocus maxLength={150} />
          <TextInput value={nameAr} onChange={(e) => setNameAr(e.target.value)} label={translate("Name (Arabic)", "الاسم (عربي)")} dir="rtl" maxLength={150} />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <TextInput value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} label={translate("Job title", "المسمى الوظيفي")} maxLength={150} />
          <Select
            value={companyName || null}
            onChange={(v) => setCompanyName(v || "")}
            onSearchChange={(q) => {
              setCompanyName(q);
              searchCompanies(q);
            }}
            searchValue={companyName}
            data={companyOptions}
            label={translate("Company", "الشركة")}
            placeholder={translate("Type to search or add a new company", "اكتب للبحث أو إضافة شركة جديدة")}
            searchable
            clearable
          />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Select
            value={category || null}
            onChange={(v) => setCategory(v || "")}
            data={categories.filter((c) => c.active || c.key === category).map((c) => ({ value: c.key, label: translate(c.labelEn, c.labelAr || c.labelEn) }))}
            label={translate("Category", "الفئة")}
            clearable
            searchable
          />
          <Select
            value={leadSource || null}
            onChange={(v) => setLeadSource(v || "")}
            data={CRM_CONTACT_LEAD_SOURCES.map((s) => ({ value: s, label: s }))}
            label={translate("Lead source", "مصدر العميل")}
            clearable
          />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <TextInput value={mobile} onChange={(e) => setMobile(e.target.value)} label={translate("Mobile / WhatsApp", "الجوال / واتساب")} placeholder="01012345678" type="tel" />
          <TextInput value={officePhone} onChange={(e) => setOfficePhone(e.target.value)} label={translate("Office phone (optional)", "هاتف المكتب (اختياري)")} type="tel" maxLength={40} />
        </div>
        <TextInput value={email} onChange={(e) => setEmail(e.target.value)} label={translate("Email", "البريد الإلكتروني")} type="email" placeholder="name@example.com" maxLength={200} />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <TextInput value={website} onChange={(e) => setWebsite(e.target.value)} label={translate("Website", "الموقع الإلكتروني")} maxLength={300} />
          <TextInput value={linkedin} onChange={(e) => setLinkedin(e.target.value)} label={translate("LinkedIn profile", "ملف لينكدإن")} maxLength={300} />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <TextInput value={city} onChange={(e) => setCity(e.target.value)} label={translate("City", "المدينة")} maxLength={100} />
          <GovernorateSelect value={governorate} onChange={setGovernorate} />
        </div>
        <Select
          value={owner || null}
          onChange={(v) => setOwner(v || "")}
          data={team}
          label={translate("Owner - Reservia staff member", "المسؤول - موظف ريزيرفيا")}
          searchable
          clearable
        />
        <TagsInput value={tags} onChange={setTags} label={translate("Tags", "الوسوم")} placeholder={translate("Press Enter to add a tag", "اضغط Enter لإضافة وسم")} />
        <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} label={translate("Notes", "ملاحظات")} autosize minRows={2} maxRows={6} maxLength={5000} />

        <div className="flex gap-2 pt-1">
          <Button onClick={handleClose} variant="light" color="dark" fullWidth>
            {translations.cancel}
          </Button>
          <Button type="submit" loading={loading} disabled={!nameEn.trim() && !nameAr.trim()} fullWidth color="teal">
            {isEdit ? translate("Save Changes", "حفظ التغييرات") : translate("Create Contact", "إنشاء جهة اتصال")}
          </Button>
        </div>
        {error && <ErrorAlert error={error} />}
      </form>
    </Modal>
  );
}
