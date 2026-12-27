import { useEffect, useState } from "react";
import { useDebounce } from "use-debounce";
import { Autocomplete, Button, Select, TagsInput, Textarea, TextInput } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import Modal from "@/components/ui/modal";
import ErrorAlert from "@/components/ui/error-alert";
import GovernorateSelect from "@/pages/crm/_shared/governorate-select";
import { CRM_CONTACT_LEAD_SOURCES, CrmContact, CrmContactCategory } from "@/types/crm";
import { CONTACT_EMAIL_ERROR, CONTACT_MOBILE_ERROR, isValidContactEmail, isValidContactPhone } from "@/utils/crm/contactValidation";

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

  // While-typing validation (Developer Request gap-fill, 23 Dec 2026): never show an error for an
  // empty or still-being-typed field - only once the field is blurred, OR the value has been
  // stable for a short pause (debounced), matching this codebase's own `useDebounce` convention
  // (pages/crm/contacts/index.tsx's search box). Re-validated again at submit time regardless, so a
  // value pasted in and submitted before the debounce fires can never slip through.
  const [mobileTouched, setMobileTouched] = useState(false);
  const [emailTouched, setEmailTouched] = useState(false);
  const [debouncedMobile] = useDebounce(mobile, 500);
  const [debouncedEmail] = useDebounce(email, 500);
  const mobileInvalid = !!mobile.trim() && !isValidContactPhone(mobile);
  const emailInvalid = !!email.trim() && !isValidContactEmail(email);
  const showMobileError = mobileInvalid && (mobileTouched || debouncedMobile === mobile);
  const showEmailError = emailInvalid && (emailTouched || debouncedEmail === email);

  const [categories, setCategories] = useState<CrmContactCategory[]>([]);
  const [companyOptions, setCompanyOptions] = useState<string[]>([]);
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
    setMobileTouched(false);
    setEmailTouched(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened, contact]);

  function handleClose() {
    close();
  }

  async function searchCompanies(q: string) {
    if (!q || q.length < 2) return;
    try {
      const res = await privateRequest({ url: "crm/contacts/companies/search", params: { q }, language });
      setCompanyOptions((res.data as { _id: string; name: string }[]).map((c) => c.name));
    } catch {
      /* typeahead failures are silent - the free-text value is still usable */
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    // Always re-validate before allowing save, regardless of whether the debounce/blur above has
    // already shown an inline error - a value pasted in and submitted immediately must still be
    // caught here rather than relying on the (also enforced) backend 400 response.
    setMobileTouched(true);
    setEmailTouched(true);
    if (mobileInvalid || emailInvalid) return;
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
          {/* Free text on purpose: a Select drops a name that is not in its list. The server finds or creates the company. */}
          <Autocomplete
            value={companyName}
            onChange={(v) => {
              setCompanyName(v);
              searchCompanies(v);
            }}
            data={companyOptions}
            label={translate("Company", "الشركة")}
            placeholder={translate("Type to search or add a new company", "اكتب للبحث أو إضافة شركة جديدة")}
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
          <TextInput
            value={mobile}
            onChange={(e) => {
              setMobile(e.target.value);
              // Correcting a flagged error must not instantly re-flag it keystroke-by-keystroke -
              // it reappears only once the value is stable again (debounce) or on the next blur.
              setMobileTouched(false);
            }}
            onBlur={() => setMobileTouched(true)}
            label={translate("Mobile / WhatsApp", "الجوال / واتساب")}
            placeholder={translate("01012345678 or +971501234567", "01012345678 أو +971501234567")}
            type="tel"
            error={showMobileError ? translate(CONTACT_MOBILE_ERROR.en, CONTACT_MOBILE_ERROR.ar) : null}
          />
          <TextInput value={officePhone} onChange={(e) => setOfficePhone(e.target.value)} label={translate("Office phone (optional)", "هاتف المكتب (اختياري)")} type="tel" maxLength={40} />
        </div>
        <TextInput
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            setEmailTouched(false);
          }}
          onBlur={() => setEmailTouched(true)}
          label={translate("Email", "البريد الإلكتروني")}
          type="email"
          placeholder="name@example.com"
          maxLength={200}
          error={showEmailError ? translate(CONTACT_EMAIL_ERROR.en, CONTACT_EMAIL_ERROR.ar) : null}
        />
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
          <Button type="submit" loading={loading} disabled={(!nameEn.trim() && !nameAr.trim()) || mobileInvalid || emailInvalid} fullWidth color="teal">
            {isEdit ? translate("Save Changes", "حفظ التغييرات") : translate("Create Contact", "إنشاء جهة اتصال")}
          </Button>
        </div>
        {error && <ErrorAlert error={error} />}
      </form>
    </Modal>
  );
}
