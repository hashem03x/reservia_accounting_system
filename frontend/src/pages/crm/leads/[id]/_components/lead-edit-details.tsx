import { useEffect, useState } from "react";
import { Button, NumberInput, Select, TextInput } from "@mantine/core";
import { useDisclosure } from "@mantine/hooks";
import { useLanguage } from "@/context/LanguageContext";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import Modal from "@/components/ui/modal";
import ErrorAlert from "@/components/ui/error-alert";
import { CRM_FORM_SEGMENTS, CRM_SYSTEM_TYPES, CrmLead } from "@/types/crm";
import { segmentLabel, systemTypeLabel } from "../../../_shared/lead-display";
import GovernorateSelect from "../../../_shared/governorate-select";
import { CRM_DEAL_TYPES, CrmDealType, dealTypeLabel, isOmDealType, sizeError } from "../../../_shared/lead-size";
import LeadOmFields, { EMPTY_LEAD_OM, LeadOmValue, leadOmPayload } from "../../../_shared/lead-om-fields";
import { LeadCommentsField, LeadSizeField } from "../../../_shared/lead-size-field";

// CRM Changes Required (12 Nov 2026), item 1: a lead's contact and qualification details can be
// corrected after intake - above all the governorate, so a failed Deal Engine sync can be fixed and
// retried. PATCH /crm/leads/:id (MD, Admin and Sales; the server checks the role and every value,
// and writes each change to the lead's timeline).
export default function LeadEditDetails({ lead, onSaved }: { lead: CrmLead; onSaved: () => void }) {
  const { language, translate } = useLanguage();
  const [opened, { open, close }] = useDisclosure();
  const { privateRequest, loading, setLoading, error, setError } = useDataHandler({ initialData: null });
  const [om, setOm] = useState<LeadOmValue>(EMPTY_LEAD_OM);
  const [form, setForm] = useState({ name: "", email: "", governorate: "", segment: "", systemType: "", dealType: "new_system" as CrmDealType, monthlyBillEgp: "" as string | number, systemSizeKwp: "" as number | "", partnerName: "", comments: "" });

  useEffect(() => {
    if (!opened) return;
    setForm({
      name: lead.name || "",
      email: lead.email || "",
      governorate: lead.governorate || "",
      segment: lead.segment && lead.segment !== "unknown" ? lead.segment : "",
      systemType: lead.systemType || "",
      dealType: lead.dealType || "new_system",
      monthlyBillEgp: lead.monthlyBillEgp ?? "",
      systemSizeKwp: lead.systemSizeKwp ?? "",
      partnerName: lead.partnerName || "",
      comments: "",
    });
    setOm({
      omInverterBrand: lead.om?.inverterBrand || "",
      omCommissioningYear: lead.om?.commissioningYear ?? "",
      omBuiltByReservia: !!lead.om?.builtByReservia,
      customer: typeof lead.customer === "string" ? lead.customer : lead.customer?._id || "",
      omProject: lead.om?.project || "",
    });
    setError("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened]);

  const set = (key: keyof typeof form) => (value: string | number) => setForm((f) => ({ ...f, [key]: value }));
  // L2: a size, once entered, can not be cleared; a lead still "Size missing" may be saved without one
  // (it just can not move past Contacted until it has one).
  const sizeProblem = form.systemSizeKwp === "" && !(Number(lead.systemSizeKwp) > 0) ? null : sizeError(translate, form.systemSizeKwp, form.dealType);

  function save() {
    if (sizeProblem) {
      setError(sizeProblem);
      return;
    }
    handleRequest(language, setLoading, setError, async () => {
      await privateRequest({
        language,
        method: "PATCH",
        url: `crm/leads/${lead._id}`,
        data: {
          name: form.name,
          email: form.email,
          governorate: form.governorate || null,
          ...(form.segment ? { segment: form.segment } : {}),
          systemType: form.systemType || null,
          dealType: form.dealType,
          monthlyBillEgp: form.monthlyBillEgp === "" ? null : Number(form.monthlyBillEgp),
          ...(form.systemSizeKwp === "" ? {} : { systemSizeKwp: Number(form.systemSizeKwp) }),
          partnerName: form.partnerName,
          comments: form.comments.trim() || undefined,
          ...(isOmDealType(form.dealType) ? leadOmPayload(om) : {}),
        },
      });
      close();
      onSaved();
    });
  }

  return (
    <>
      <Button size="compact-xs" variant="subtle" onClick={open} data-testid="lead-edit-details">
        {translate("Edit", "تعديل")}
      </Button>
      <Modal opened={opened} onClose={close} title={translate("Edit lead details", "تعديل بيانات العميل")} size="md">
        <div className="flex flex-col gap-3">
          <TextInput label={translate("Name", "الاسم")} value={form.name} onChange={(e) => set("name")(e.target.value)} maxLength={150} />
          <TextInput label={translate("Email", "البريد الإلكتروني")} type="email" value={form.email} onChange={(e) => set("email")(e.target.value)} maxLength={200} />
          <GovernorateSelect
            value={form.governorate}
            onChange={set("governorate")}
            description={translate("Needed from Qualified on - it decides the Deal Engine region.", "مطلوبة من مرحلة مؤهل - تحدد منطقة محرك الصفقات.")}
          />
          <Select
            label={translate("Segment", "القطاع")}
            value={form.segment || null}
            onChange={(v) => set("segment")(v || "")}
            data={CRM_FORM_SEGMENTS.map((s) => ({ value: s, label: segmentLabel(translate)(s) }))}
          />
          <Select
            label={translate("System type", "نوع النظام")}
            value={form.systemType || null}
            onChange={(v) => set("systemType")(v || "")}
            data={CRM_SYSTEM_TYPES.map((s) => ({ value: s, label: systemTypeLabel(translate)(s) }))}
            description={translate("On-Grid, Off-Grid or Hybrid - decides the Deal Engine category.", "مرتبط بالشبكة أو خارج الشبكة أو هجين - يحدد فئة محرك الصفقات.")}
            clearable
          />
          <Select
            label={translate("Deal type", "نوع الصفقة")}
            value={form.dealType}
            onChange={(v) => set("dealType")((v as CrmDealType) || "new_system")}
            data={CRM_DEAL_TYPES.map((t) => ({ value: t, label: dealTypeLabel(translate)(t) }))}
            allowDeselect={false}
          />
          {isOmDealType(form.dealType) && <LeadOmFields value={om} onChange={setOm} />}
          <NumberInput label={translate("Monthly bill - EGP", "الفاتورة الشهرية - جنيه")} value={form.monthlyBillEgp} onChange={set("monthlyBillEgp")} min={0} />
          <LeadSizeField value={form.systemSizeKwp} onChange={set("systemSizeKwp")} dealType={form.dealType} segment={form.segment} error={sizeProblem} required={Number(lead.systemSizeKwp) > 0} />
          <TextInput label={translate("Partner / dealer", "الشريك / الموزع")} value={form.partnerName} onChange={(e) => set("partnerName")(e.target.value)} maxLength={150} />
          <LeadCommentsField value={form.comments} onChange={set("comments")} label={translate("Add a comment (internal)", "إضافة ملاحظة (داخلية)")} />
          <div className="flex gap-2 pt-1">
            <Button onClick={close} variant="light" color="dark" fullWidth>
              {translate("Cancel", "إلغاء")}
            </Button>
            <Button onClick={save} loading={loading} fullWidth color="teal" data-testid="lead-edit-save">
              {translate("Save", "حفظ")}
            </Button>
          </div>
          {error && <ErrorAlert error={error} />}
        </div>
      </Modal>
    </>
  );
}
