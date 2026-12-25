import { useEffect, useState } from "react";
import { useLanguage } from "@/context/LanguageContext";
import { useSystemAccess } from "@/context/SystemAccessContext";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import { CRM_CHANNELS, CRM_FORM_SEGMENTS, CRM_GOVERNORATES, CRM_SOURCES, CrmChannel, CrmLead, CrmRole, CrmSegment, CrmSource } from "@/types/crm";
import { Button, NumberInput, Select, Text, TextInput } from "@mantine/core";
import Modal from "@/components/ui/modal";
import ErrorAlert from "@/components/ui/error-alert";
import { segmentLabel } from "@/pages/crm/_shared/lead-display";
import { CRM_DEAL_TYPES, CrmDealType, dealTypeLabel, findCategory, isOmDealType, sizeError, usesKwp } from "@/pages/crm/_shared/lead-size";
import useCrmCategories from "@/pages/crm/_shared/use-categories";
import LeadOmFields, { EMPTY_LEAD_OM, LeadOmValue, leadOmPayload } from "@/pages/crm/_shared/lead-om-fields";
import { LeadCategorySelect, LeadCommentsField, LeadSizeField } from "@/pages/crm/_shared/lead-size-field";

const CHANNEL_LABELS: Record<CrmChannel, { en: string; ar: string }> = {
  phone: { en: "Phone", ar: "هاتف" },
  walk_in: { en: "Walk-in", ar: "زيارة مباشرة" },
  dealer: { en: "Dealer / partner", ar: "موزع / شريك" },
  referral: { en: "Referral", ar: "ترشيح" },
  event: { en: "Event", ar: "فعالية" },
  outreach: { en: "Outreach", ar: "تواصل مباشر" },
  email: { en: "Email", ar: "بريد إلكتروني" },
  whatsapp: { en: "WhatsApp", ar: "واتساب" },
  web_form: { en: "Website form", ar: "نموذج الموقع" },
  landing_page: { en: "Landing page", ar: "صفحة هبوط" },
  ad_lead_form: { en: "Ad lead form (Meta / TikTok / Google)", ar: "نموذج إعلان (ميتا / تيك توك / جوجل)" },
};

export default function LeadModal({
  opened,
  close,
  callback,
}: {
  opened: boolean;
  close: () => void;
  callback: (lead: CrmLead) => void;
}) {
  const { language, translate, translations } = useLanguage();
  const { systems } = useSystemAccess();
  const role = systems?.CRM?.role as CrmRole | null | undefined;
  const canSetOwner = role === "md" || role === "admin";

  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [campaign, setCampaign] = useState("");
  const [channel, setChannel] = useState<CrmChannel | "">("");
  const [segment, setSegment] = useState<CrmSegment | "">("");
  const [category, setCategory] = useState("");
  const [source, setSource] = useState<CrmSource | "">("");
  const [governorate, setGovernorate] = useState("");
  const [valueEgp, setValueEgp] = useState<string | number>("");
  // Developer Note Rev 01, Part C: deal type (A - O&M contract), the mandatory size (L2/L6) and Comments (L1).
  const [dealType, setDealType] = useState<CrmDealType>("new_system");
  const [size, setSize] = useState<number | "">("");
  const [comments, setComments] = useState("");
  const [submitted, setSubmitted] = useState(false);
  // L-T1 retest: the size message shows beside the field as soon as the user has started the form.
  const [sizeTouched, setSizeTouched] = useState(false);
  const [om, setOm] = useState<LeadOmValue>(EMPTY_LEAD_OM);
  const [owner, setOwner] = useState("");
  const [team, setTeam] = useState<{ value: string; label: string }[]>([]);

  const { privateRequest, loading, setLoading, error, setError } = useDataHandler({ initialData: null });

  // Pending Fixes item 1: the owner list is only ever needed (and only ever shown) to MD/admin.
  useEffect(() => {
    if (!opened || !canSetOwner) return;
    privateRequest({ url: "crm/team", language })
      .then((res) => setTeam((res.data as { _id: string; name: string }[]).map((u) => ({ value: u._id, label: u.name }))))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened, canSetOwner]);

  function reset() {
    setName("");
    setPhone("");
    setEmail("");
    setCampaign("");
    setChannel("");
    setSegment("");
    setCategory("");
    setSource("");
    setGovernorate("");
    setValueEgp("");
    setDealType("new_system");
    setSize("");
    setComments("");
    setSubmitted(false);
    setSizeTouched(false);
    setOm(EMPTY_LEAD_OM);
    setOwner("");
    setError("");
  }

  function handleClose() {
    close();
    setTimeout(reset, 250);
  }

  const categories = useCrmCategories(opened);
  const chosen = findCategory(categories, category);
  const sizeProblem = sizeError(translate, size, dealType, chosen);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitted(true);
    // L-T1: never saved without a size - the message names the field (the server checks it again).
    if (sizeProblem) {
      setError(sizeProblem);
      return;
    }
    handleRequest(language, setLoading, setError, async () => {
      const res = await privateRequest({
        language,
        method: "POST",
        url: "crm/leads",
        data: {
          name: name || undefined,
          phone,
          email: email.trim() || undefined,
          campaign: campaign.trim() || undefined,
          channel,
          segment: segment || undefined,
          category: category || undefined,
          source: source || undefined,
          governorate: governorate || undefined,
          valueEgp: valueEgp === "" ? undefined : Number(valueEgp),
          dealType,
          ...(usesKwp(chosen, dealType) ? { systemSizeKwp: Number(size) } : { sizeValue: Number(size) }),
          comments: comments.trim() || undefined,
          ...(isOmDealType(dealType) ? leadOmPayload(om) : {}),
          owner: canSetOwner && owner ? owner : undefined,
        },
      });
      callback(res.data);
      handleClose();
    });
  }

  return (
    <Modal opened={opened} onClose={handleClose} title={translate("New Lead", "عميل محتمل جديد")} size="md">
      <form onSubmit={handleSubmit} className="flex flex-col gap-3">
        <TextInput
          value={name}
          onChange={(e) => setName(e.target.value)}
          label={translate("Name (optional)", "الاسم (اختياري)")}
          placeholder={translate("Enter name", "أدخل الاسم")}
          autoFocus
        />
        <TextInput
          type="tel"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          label={translate("Phone", "الهاتف")}
          placeholder="01012345678"
          required
        />
        <TextInput
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          label={translate("Email (optional)", "البريد الإلكتروني (اختياري)")}
          placeholder="name@example.com"
        />
        <Select
          value={channel || null}
          onChange={(v) => setChannel((v as CrmChannel) || "")}
          data={CRM_CHANNELS.map((c) => ({ value: c, label: translate(CHANNEL_LABELS[c].en, CHANNEL_LABELS[c].ar) }))}
          label={translate("Channel", "القناة")}
          placeholder={translate("How did this lead reach us?", "كيف تواصل معنا هذا العميل؟")}
          required
        />
        <Select
          value={segment || null}
          onChange={(v) => setSegment((v as CrmSegment) || "")}
          data={CRM_FORM_SEGMENTS.map((s) => ({ value: s, label: segmentLabel(translate)(s) }))}
          label={translate("Segment (optional)", "القطاع (اختياري)")}
          clearable
        />
        <Select
          value={dealType}
          onChange={(v) => setDealType((v as CrmDealType) || "new_system")}
          data={CRM_DEAL_TYPES.map((t) => ({ value: t, label: dealTypeLabel(translate)(t) }))}
          label={translate("Deal type", "نوع الصفقة")}
          allowDeselect={false}
          data-testid="lead-deal-type"
        />
        <LeadCategorySelect
          categories={categories}
          value={category}
          onChange={(v) => {
            // A number of lights is not a kWp figure: the size is asked again when the unit changes.
            if (findCategory(categories, v)?.sizeUnit !== chosen?.sizeUnit && !(usesKwp(findCategory(categories, v), dealType) && usesKwp(chosen, dealType))) setSize("");
            setCategory(v);
          }}
        />
        <LeadSizeField
          value={size}
          onChange={(v) => {
            setSizeTouched(true);
            setSize(v);
          }}
          category={chosen}
          dealType={dealType}
          segment={segment}
          error={submitted || sizeTouched || phone ? sizeProblem : null}
        />
        {isOmDealType(dealType) && <LeadOmFields value={om} onChange={setOm} />}
        <Select
          value={source || null}
          onChange={(v) => setSource((v as CrmSource) || "")}
          data={CRM_SOURCES.map((s) => ({ value: s, label: s }))}
          // Change Request 1: source must be explicitly chosen for every channel except WhatsApp
          // (resolved automatically server-side from the Ref code, or "WhatsApp Direct") - never
          // silently defaulted to "Other".
          label={channel === "whatsapp" ? translate("Source (optional - resolved automatically)", "المصدر (اختياري - يُحدد تلقائياً)") : translate("Source", "المصدر")}
          placeholder={translate("Where did this lead come from?", "من أين جاء هذا العميل المحتمل؟")}
          required={channel !== "whatsapp"}
          clearable={channel === "whatsapp"}
        />
        <TextInput
          value={campaign}
          onChange={(e) => setCampaign(e.target.value)}
          label={translate("Campaign (optional)", "الحملة (اختياري)")}
          placeholder={translate("e.g. Villas November", "مثال: فلل نوفمبر")}
          maxLength={200}
        />
        <Select
          value={governorate || null}
          onChange={(v) => setGovernorate(v || "")}
          data={CRM_GOVERNORATES.map((g) => ({ value: g.en, label: translate(g.en, g.ar) }))}
          label={translate("Governorate (optional)", "المحافظة (اختياري)")}
          searchable
          clearable
        />
        <NumberInput
          value={valueEgp}
          onChange={setValueEgp}
          label={translate("Estimated value - EGP (optional)", "القيمة التقديرية - جنيه (اختياري)")}
          min={0}
        />
        <LeadCommentsField value={comments} onChange={setComments} />
        {canSetOwner && (
          <Select
            value={owner || null}
            onChange={(v) => setOwner(v || "")}
            data={team}
            label={translate("Owner (optional)", "المسؤول (اختياري)")}
            description={translate("Leave empty to assign yourself, or auto-assign for automated channels.", "اتركه فارغًا لتعيين نفسك، أو التعيين التلقائي للقنوات التلقائية.")}
            searchable
            clearable
            data-testid="lead-owner-select"
          />
        )}

        <div className="flex gap-2 pt-1">
          <Button onClick={handleClose} variant="light" color="dark" fullWidth>
            {translations.cancel}
          </Button>
          <Button type="submit" loading={loading} disabled={!phone || !channel || (channel !== "whatsapp" && !source) || !!sizeProblem} fullWidth color="teal" data-testid="lead-create-submit">
            {translate("Create Lead", "إنشاء عميل محتمل")}
          </Button>
        </div>

        {sizeProblem && (
          <Text size="xs" c="red" data-testid="lead-create-size-blocked">
            {translate("Create Lead is disabled until the size is entered: ", "زر الإنشاء معطل حتى إدخال الحجم: ")}
            {sizeProblem}
          </Text>
        )}

        {error && <ErrorAlert error={error} />}
      </form>
    </Modal>
  );
}
