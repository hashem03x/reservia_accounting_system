import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Badge, Button, Select, TextInput } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { useSystemAccess } from "@/context/SystemAccessContext";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import { formatDate } from "@/utils/helpers/date-formaters";
import { notifySuccess, notifyError } from "@/utils/helpers/notifiers";
import Modal from "@/components/ui/modal";
import ErrorAlert from "@/components/ui/error-alert";
import LoadingSection from "@/components/ui/sections/loading";
import { solidIcons, outlineIcons } from "@/components/icons";
import paths from "@/utils/constants/paths";
import { CRM_CHANNELS, CRM_SOURCES, CrmChannel, CrmContactDetail, CrmRole, CrmSource } from "@/types/crm";
import { crmStageLabel, stageBadgeColor } from "../../_shared/stage";
import ContactFormModal from "./contact-form-modal";

// Reservia CRM Contacts tab (Developer Request, 22 Dec 2026, section 2: "Click a row to open the
// full contact card") / section 4: "A new lead or deal can be created straight from a contact" -
// "Linked leads and deals - shown on the contact card".

export default function ContactDetailModal({ opened, close, contactId, onChanged }: { opened: boolean; close: () => void; contactId: string | null; onChanged: () => void }) {
  const { language, translate } = useLanguage();
  const navigate = useNavigate();
  const { systems } = useSystemAccess();
  const role = systems?.CRM?.role as CrmRole | null | undefined;
  const canAdmin = role === "md" || role === "admin";

  const { privateRequest, loading, setLoading, error, setError, data: detail, setData: setDetail } = useDataHandler<CrmContactDetail | null>({ initialData: null });
  const [editOpened, setEditOpened] = useState(false);
  const [archiveReason, setArchiveReason] = useState("");
  const [archiving, setArchiving] = useState(false);

  const [leadChannel, setLeadChannel] = useState<CrmChannel>("referral");
  const [leadSource, setLeadSource] = useState<CrmSource>("Referral");
  const [creatingLead, setCreatingLead] = useState(false);

  function load() {
    if (!contactId) return;
    handleRequest(language, setLoading, setError, async () => {
      const res = await privateRequest({ url: `crm/contacts/${contactId}`, language });
      setDetail(res.data as CrmContactDetail);
    });
  }

  useEffect(() => {
    if (opened && contactId) load();
    if (!opened) {
      setDetail(null);
      setArchiveReason("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened, contactId]);

  async function handleCreateLeadOrDeal() {
    if (!contactId) return;
    setCreatingLead(true);
    try {
      const res = await privateRequest({ url: `crm/contacts/${contactId}/create-lead`, method: "POST", data: { channel: leadChannel, source: leadSource }, language });
      notifySuccess({ language, message: translate("Lead created/linked successfully.", "تم إنشاء/ربط العميل المحتمل بنجاح.") });
      load();
      onChanged();
      navigate(`/${paths.crm}/${paths.leads}/${res.data._id}`);
    } catch (err) {
      notifyError({ language, message: (err as { message?: string })?.message || translate("Could not create the lead.", "تعذر إنشاء العميل المحتمل.") });
    } finally {
      setCreatingLead(false);
    }
  }

  async function handleArchiveToggle(archive: boolean) {
    if (!contactId) return;
    setArchiving(true);
    try {
      if (archive) {
        await privateRequest({ url: `crm/contacts/${contactId}/archive`, method: "PATCH", data: { reason: archiveReason }, language });
      } else {
        await privateRequest({ url: `crm/contacts/${contactId}/restore`, method: "PATCH", language });
      }
      notifySuccess({ language, message: archive ? translate("Contact deleted (archived).", "تم حذف جهة الاتصال (أرشفة).") : translate("Contact restored.", "تمت استعادة جهة الاتصال.") });
      setArchiveReason("");
      load();
      onChanged();
    } catch (err) {
      notifyError({ language, message: (err as { message?: string })?.message || translate("Action failed.", "فشل الإجراء.") });
    } finally {
      setArchiving(false);
    }
  }

  const contact = detail?.contact;

  return (
    <Modal opened={opened} onClose={close} title={translate("Contact", "جهة الاتصال")} size="lg">
      {loading ? (
        <LoadingSection variant="inline" message={translate("Loading contact...", "جاري تحميل جهة الاتصال...")} />
      ) : error ? (
        <ErrorAlert error={error} />
      ) : contact ? (
        <div className="flex max-h-[75vh] flex-col gap-4 overflow-y-auto pe-1">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-lg font-semibold">{contact.nameEn || contact.nameAr || "-"}</h2>
              {contact.nameAr && contact.nameEn && <p dir="rtl" className="text-sm text-gray-500">{contact.nameAr}</p>}
              <p className="text-sm text-gray-500">{contact.jobTitle}{contact.jobTitle && (contact.companyName || contact.company?.name) ? " · " : ""}{contact.companyName || contact.company?.name}</p>
            </div>
            <div className="flex shrink-0 gap-2">
              {contact.archived && <Badge color="gray">{translate("Archived", "مؤرشف")}</Badge>}
              <Button size="xs" variant="light" leftSection={<outlineIcons.Edit size={14} />} onClick={() => setEditOpened(true)}>
                {translate("Edit", "تعديل")}
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-x-4 gap-y-2 rounded-lg border border-gray-100 p-3 text-sm sm:grid-cols-2">
            <Field label={translate("Category", "الفئة")} value={contact.category} />
            <Field label={translate("Mobile / WhatsApp", "الجوال / واتساب")} value={contact.mobileE164} />
            <Field label={translate("Office phone", "هاتف المكتب")} value={contact.officePhone} />
            <Field label={translate("Email", "البريد الإلكتروني")} value={contact.email} />
            <Field label={translate("Website", "الموقع")} value={contact.website} link />
            <Field label={translate("LinkedIn", "لينكدإن")} value={contact.linkedin} link />
            <Field label={translate("City", "المدينة")} value={contact.city} />
            <Field label={translate("Governorate / Region", "المحافظة / المنطقة")} value={[contact.governorate, contact.region].filter(Boolean).join(" / ")} />
            <Field label={translate("Lead source", "مصدر العميل")} value={contact.leadSource} />
            <Field label={translate("Owner", "المسؤول")} value={contact.owner?.name} />
            <Field label={translate("Created", "تاريخ الإنشاء")} value={`${formatDate(contact.createdAt, language)} · ${contact.createdBy?.name || "-"}`} />
            <Field label={translate("Updated", "تاريخ التحديث")} value={`${formatDate(contact.updatedAt, language)} · ${contact.updatedBy?.name || "-"}`} />
          </div>

          {!!contact.tags?.length && (
            <div className="flex flex-wrap gap-1">
              {contact.tags.map((t) => (
                <Badge key={t} variant="light" color="grape">
                  {t}
                </Badge>
              ))}
            </div>
          )}
          {contact.notes && <p className="whitespace-pre-wrap rounded-lg bg-gray-50 p-3 text-sm">{contact.notes}</p>}

          {/* request section 1: "Linked leads and deals - shown on the contact card" */}
          <div>
            <h3 className="mb-2 text-sm font-semibold text-gray-700">{translate("Linked leads", "العملاء المحتملون المرتبطون")}</h3>
            {detail!.linkedLeads.length === 0 ? (
              <p className="text-sm text-gray-400">{translate("No linked leads yet.", "لا يوجد عملاء محتملون مرتبطون بعد.")}</p>
            ) : (
              <ul className="flex flex-col gap-1">
                {detail!.linkedLeads.map((l) => (
                  <li key={l._id}>
                    <button
                      type="button"
                      onClick={() => navigate(`/${paths.crm}/${paths.leads}/${l._id}`)}
                      className="flex w-full items-center justify-between rounded border border-gray-100 px-2 py-1 text-start text-sm hover:bg-gray-50"
                    >
                      <span className="font-mono text-xs">{l.refCode}</span>
                      <span>{l.name || "-"}</span>
                      <Badge size="xs" color={stageBadgeColor(l.stage)} variant="light">
                        {crmStageLabel(translate)(l.stage)}
                      </Badge>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {!!detail!.linkedDeals.length && (
              <>
                <h3 className="mb-2 mt-3 text-sm font-semibold text-gray-700">{translate("Linked deals", "الصفقات المرتبطة")}</h3>
                <ul className="flex flex-col gap-1">
                  {detail!.linkedDeals.map((d) => (
                    <li key={d._id} className="rounded border border-gray-100 px-2 py-1 text-sm">
                      <span className="font-mono text-xs">{d.projectCode}</span> · {d.name} · {d.category}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>

          {/* request section 4: "A new lead or deal can be created straight from a contact." */}
          <div className="rounded-lg border border-gray-100 p-3">
            <h3 className="mb-2 text-sm font-semibold text-gray-700">{translate("Create lead / deal from this contact", "إنشاء عميل محتمل / صفقة من جهة الاتصال هذه")}</h3>
            <p className="mb-2 text-xs text-gray-500">
              {translate(
                "A deal starts as a lead in the Deal Engine's pipeline - creating a lead here links it to this contact by its mobile number.",
                "تبدأ الصفقة كعميل محتمل في مسار محرك الصفقات - إنشاء عميل محتمل هنا يربطه بجهة الاتصال هذه عبر رقم الجوال."
              )}
            </p>
            {!contact.mobileE164 ? (
              <p className="text-xs text-amber-600">{translate("Add a mobile/WhatsApp number to this contact first.", "أضف رقم جوال / واتساب لجهة الاتصال أولاً.")}</p>
            ) : !contact.mobileE164.startsWith("+20") ? (
              <p className="text-xs text-amber-600">{translate("Leads need an Egyptian number, so a lead cannot be created from this contact.", "العملاء المحتملون يحتاجون إلى رقم مصري، لذلك لا يمكن إنشاء عميل محتمل من جهة الاتصال هذه.")}</p>
            ) : (
              <div className="flex flex-wrap items-end gap-2">
                <Select size="xs" label={translate("Channel", "القناة")} value={leadChannel} onChange={(v) => setLeadChannel((v as CrmChannel) || "referral")} data={CRM_CHANNELS.map((c) => ({ value: c, label: c }))} />
                <Select size="xs" label={translate("Source", "المصدر")} value={leadSource} onChange={(v) => setLeadSource((v as CrmSource) || "Referral")} data={CRM_SOURCES.map((s) => ({ value: s, label: s }))} />
                <Button size="xs" loading={creatingLead} onClick={handleCreateLeadOrDeal} leftSection={<solidIcons.Plus size={12} />}>
                  {translate("Create Lead / Deal", "إنشاء عميل محتمل / صفقة")}
                </Button>
              </div>
            )}
          </div>

          {canAdmin && (
            <div className="rounded-lg border border-red-100 p-3">
              {contact.archived ? (
                <Button size="xs" color="teal" variant="light" loading={archiving} onClick={() => handleArchiveToggle(false)}>
                  {translate("Restore Contact", "استعادة جهة الاتصال")}
                </Button>
              ) : (
                <div className="flex flex-wrap items-end gap-2">
                  <TextInput size="xs" value={archiveReason} onChange={(e) => setArchiveReason(e.target.value)} label={translate("Reason (required to delete)", "السبب (مطلوب للحذف)")} className="min-w-[220px] flex-1" />
                  <Button size="xs" color="red" variant="light" loading={archiving} disabled={!archiveReason.trim()} leftSection={<outlineIcons.Trash size={14} />} onClick={() => handleArchiveToggle(true)}>
                    {translate("Delete (archive)", "حذف (أرشفة)")}
                  </Button>
                </div>
              )}
            </div>
          )}

          <ContactFormModal
            opened={editOpened}
            close={() => setEditOpened(false)}
            contact={contact}
            callback={() => {
              load();
              onChanged();
            }}
          />
        </div>
      ) : null}
    </Modal>
  );
}

function Field({ label, value, link = false }: { label: string; value?: string | null; link?: boolean }) {
  if (!value) return null;
  return (
    <div>
      <div className="text-xs text-gray-500">{label}</div>
      {link ? (
        <a href={value.startsWith("http") ? value : `https://${value}`} target="_blank" rel="noreferrer" className="text-sm text-blue-600 hover:underline">
          {value}
        </a>
      ) : (
        <div className="text-sm">{value}</div>
      )}
    </div>
  );
}
