import { useState } from "react";
import { Button, NumberInput, Text, Textarea, TextInput } from "@mantine/core";
import errorMessage from "@/utils/helpers/error-message";
import { useLanguage } from "@/context/LanguageContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import SectionCard from "@/components/ui/section-card";

export type ProposalSettings = {
  validityDays: number;
  senderMailbox: string;
  inclusions: string;
  exclusions: string;
  priceNote: string;
  paymentTerms: { standard: string; small: string; smallDealMaxNetEgp: number | null; byCategory?: Record<string, string> };
  deliveryWarranty: string[];
  terms: string[];
  // Developer Note Rev 01, P1: the short warranty text in the proposal's option comparison table.
  warrantySummary?: string;
  // Client retest 18 Dec 2026: the warranty per equipment category (printed per option, only for the equipment it contains).
  warrantyByEquipment?: Partial<Record<WarrantyKey, string>>;
  // DE-CR-CAT-01, section 7: wording of budget offers and of scopes that are not solar PV.
  scopes?: ScopeTexts;
};

type ScopeKey = "lighting" | "water_heating" | "generic";
type CategoryTexts = { exclusions: string[]; clientDuties: string[]; waterTreatmentExclusion?: string };
type ScopeTexts = { budgetOffer: string; manufacturerWarranty: string; priceNote: string; delivery: string; terms: string[] } & Record<ScopeKey, CategoryTexts>;
const SCOPE_CATEGORIES: { key: ScopeKey; en: string; ar: string }[] = [
  { key: "lighting", en: "Solar lighting", ar: "الإنارة الشمسية" },
  { key: "water_heating", en: "Solar water heating", ar: "تسخين المياه بالطاقة الشمسية" },
  { key: "generic", en: "Other categories", ar: "الفئات الأخرى" },
];

type WarrantyKey = "modules" | "inverter" | "battery" | "workmanship";
const WARRANTY_FIELDS: { key: WarrantyKey; en: string; ar: string }[] = [
  { key: "modules", en: "Warranty - PV modules", ar: "الضمان - الألواح الشمسية" },
  { key: "inverter", en: "Warranty - inverter", ar: "الضمان - العاكس" },
  { key: "battery", en: "Warranty - battery", ar: "الضمان - البطاريات" },
  { key: "workmanship", en: "Warranty - installation workmanship", ar: "الضمان - أعمال التركيب" },
];

const lines = (v: string) => v.split("\n").map((l) => l.trim()).filter(Boolean);

/**
 * Deal Engine C13 / Spec Part 2 section 3.2 - the proposal's text blocks are configuration, not code:
 * validity, sending mailbox, inclusions and exclusions, payment terms (standard and small deals),
 * delivery and warranty, terms and conditions. Saved through the same versioned, audited
 * configuration; issued proposals keep the text they were issued with. Legal review before first
 * external use (A6) - the terms here are the sample's wording until then.
 */
export default function ProposalTextCard({ proposal, canManage, onSaved, endpoint = "commercial/pricing-config" }: { proposal: ProposalSettings; canManage: boolean; onSaved: () => void; endpoint?: string }) {
  const { translate, language } = useLanguage();
  const privateRequest = usePrivateRequest();
  const [validityDays, setValidityDays] = useState<number | "">(proposal.validityDays);
  const [mailbox, setMailbox] = useState(proposal.senderMailbox);
  const [inclusions, setInclusions] = useState(proposal.inclusions);
  const [exclusions, setExclusions] = useState(proposal.exclusions);
  const [priceNote, setPriceNote] = useState(proposal.priceNote);
  const [standard, setStandard] = useState(proposal.paymentTerms.standard);
  // Client retest 18 Dec 2026: C&I payment terms (70/20/10) - replace the standard terms for On-Grid C&I only.
  const [ciTerms, setCiTerms] = useState(proposal.paymentTerms.byCategory?.["On-Grid C&I"] ?? "");
  const [small, setSmall] = useState(proposal.paymentTerms.small);
  const [smallMax, setSmallMax] = useState<number | "">(proposal.paymentTerms.smallDealMaxNetEgp ?? "");
  const [delivery, setDelivery] = useState(proposal.deliveryWarranty.join("\n"));
  const [warrantySummary, setWarrantySummary] = useState(proposal.warrantySummary || "");
  const [warrantyByEquipment, setWarrantyByEquipment] = useState<Record<WarrantyKey, string>>({
    modules: proposal.warrantyByEquipment?.modules ?? "",
    inverter: proposal.warrantyByEquipment?.inverter ?? "",
    battery: proposal.warrantyByEquipment?.battery ?? "",
    workmanship: proposal.warrantyByEquipment?.workmanship ?? "",
  });
  const [terms, setTerms] = useState(proposal.terms.join("\n"));
  // Lists are edited one item per line and split again on save.
  const [scopeText, setScopeText] = useState<Record<string, string>>(() => {
    const s = proposal.scopes;
    if (!s) return {};
    return {
      budgetOffer: s.budgetOffer,
      manufacturerWarranty: s.manufacturerWarranty,
      priceNote: s.priceNote,
      delivery: s.delivery,
      terms: s.terms.join("\n"),
      waterTreatmentExclusion: s.water_heating.waterTreatmentExclusion || "",
      ...Object.fromEntries(SCOPE_CATEGORIES.flatMap(({ key }) => [[`${key}.exclusions`, s[key].exclusions.join("\n")], [`${key}.clientDuties`, s[key].clientDuties.join("\n")]])),
    };
  });
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const dis = !canManage;

  const scopesPatch = () => ({
    budgetOffer: scopeText.budgetOffer,
    manufacturerWarranty: scopeText.manufacturerWarranty,
    priceNote: scopeText.priceNote,
    delivery: scopeText.delivery,
    terms: lines(scopeText.terms),
    ...Object.fromEntries(
      SCOPE_CATEGORIES.map(({ key }) => [
        key,
        {
          exclusions: lines(scopeText[`${key}.exclusions`]),
          clientDuties: lines(scopeText[`${key}.clientDuties`]),
          ...(key === "water_heating" ? { waterTreatmentExclusion: scopeText.waterTreatmentExclusion } : {}),
        },
      ]),
    ),
  });
  const scopeField = (key: string, label: string, description?: string) => (
    <Textarea
      key={key}
      label={label}
      description={description}
      value={scopeText[key]}
      onChange={(e) => {
        const v = e.target.value;
        setScopeText((prev) => ({ ...prev, [key]: v }));
      }}
      autosize
      minRows={2}
      disabled={dis}
      data-testid={`scope-text-${key}`}
    />
  );

  async function save() {
    setSaving(true);
    setMessage(null);
    try {
      await privateRequest({
        url: endpoint,
        method: "PUT",
        language,
        data: {
          note: note || "Proposal text blocks",
          proposal: {
            validityDays,
            senderMailbox: mailbox,
            inclusions,
            exclusions,
            warrantySummary,
            warrantyByEquipment,
            priceNote,
            paymentTerms: { standard, small, smallDealMaxNetEgp: smallMax === "" ? null : smallMax, byCategory: { ...(proposal.paymentTerms.byCategory || {}), "On-Grid C&I": ciTerms } },
            deliveryWarranty: lines(delivery),
            terms: lines(terms),
            ...(proposal.scopes ? { scopes: scopesPatch() } : {}),
          },
        },
      });
      setNote("");
      setMessage({ ok: true, text: translate("Saved. The next proposal uses this text.", "تم الحفظ. العرض التالي يستخدم هذا النص.") });
      onSaved();
    } catch (e) {
      setMessage({ ok: false, text: errorMessage(e) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <SectionCard title={translate("Proposal text", "نصوص العرض")}>
      <div className="flex flex-col gap-3" data-testid="proposal-text-settings">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <NumberInput label={translate("Validity (days)", "مدة الصلاحية (أيام)")} value={validityDays} onChange={(v) => setValidityDays(v === "" ? "" : Number(v))} min={1} max={120} disabled={dis} />
          <TextInput label={translate("Sending mailbox (footer)", "البريد المرسل (التذييل)")} value={mailbox} onChange={(e) => setMailbox(e.target.value)} disabled={dis} />
        </div>
        <Textarea label={translate("Inclusions", "المشمول")} value={inclusions} onChange={(e) => setInclusions(e.target.value)} autosize minRows={2} disabled={dis} />
        <Textarea label={translate("Exclusions", "غير المشمول")} value={exclusions} onChange={(e) => setExclusions(e.target.value)} autosize minRows={2} disabled={dis} />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Textarea label={translate("Payment terms - standard", "شروط الدفع - العادية")} value={standard} onChange={(e) => setStandard(e.target.value)} autosize minRows={2} disabled={dis} />
          <Textarea
            label={translate("Payment terms - C&I projects (On-Grid C&I)", "شروط الدفع - مشروعات C&I")}
            description={translate("Replaces the standard terms for On-Grid C&I proposals. Blank = C&I uses the standard terms.", "تحل محل الشروط العادية لعروض C&I. فارغ = تستخدم الشروط العادية.")}
            value={ciTerms}
            onChange={(e) => setCiTerms(e.target.value)}
            autosize
            minRows={2}
            disabled={dis}
            data-testid="payment-terms-ci"
          />
          <Textarea label={translate("Payment terms - small deals", "شروط الدفع - الصفقات الصغيرة")} value={small} onChange={(e) => setSmall(e.target.value)} autosize minRows={2} disabled={dis} />
        </div>
        <NumberInput
          label={translate("Small deal: net price up to (EGP)", "الصفقة الصغيرة: السعر الصافي حتى (جنيه)")}
          description={translate("Blank = every proposal uses the standard terms (the threshold is not set yet).", "فارغ = كل العروض تستخدم الشروط العادية (لم يُحدد الحد بعد).")}
          value={smallMax}
          onChange={(v) => setSmallMax(v === "" ? "" : Number(v))}
          min={0}
          thousandSeparator=","
          disabled={dis}
        />
        <Textarea label={translate("Price note", "ملاحظة السعر")} value={priceNote} onChange={(e) => setPriceNote(e.target.value)} autosize minRows={1} disabled={dis} />
        <Textarea label={translate("Delivery and warranty (one point per line)", "التسليم والضمان (نقطة في كل سطر)")} value={delivery} onChange={(e) => setDelivery(e.target.value)} autosize minRows={3} disabled={dis} />
        <TextInput
          label={translate("Warranty - short form (options comparison table)", "الضمان - مختصر (جدول مقارنة الخيارات)")}
          description={translate("Shown in the Warranty column when a proposal has more than one option. Keep it in line with the delivery and warranty text above.", "يظهر في عمود الضمان عندما يحتوي العرض على أكثر من خيار. اجعله متوافقاً مع نص التسليم والضمان أعلاه.")}
          value={warrantySummary}
          onChange={(e) => setWarrantySummary(e.target.value)}
          maxLength={200}
          disabled={dis}
        />
        <Text size="xs" c="dimmed">
          {translate(
            "Warranty per equipment: each option lists only the equipment it contains, with the selected brand. Leave a field empty if no warranty has been confirmed - the proposal then prints none for it and the Proposal tab warns.",
            "الضمان لكل معدة: كل خيار يعرض المعدات التي يحتويها فقط مع العلامة التجارية المختارة. اترك الحقل فارغاً إن لم يتم تأكيد الضمان - لن يطبع العرض ضماناً لها وسيظهر تنبيه في تبويب العرض."
          )}
        </Text>
        {WARRANTY_FIELDS.map((f) => (
          <TextInput
            key={f.key}
            label={translate(f.en, f.ar)}
            value={warrantyByEquipment[f.key]}
            onChange={(e) => {
              const v = e.target.value;
              setWarrantyByEquipment((prev) => ({ ...prev, [f.key]: v }));
            }}
            maxLength={200}
            disabled={dis}
            data-testid={`warranty-${f.key}`}
          />
        ))}
        <Textarea
          label={translate("Terms and conditions (one clause per line)", "الشروط والأحكام (بند في كل سطر)")}
          description={translate("Legal review before first external use.", "مراجعة قانونية قبل أول استخدام خارجي.")}
          value={terms}
          onChange={(e) => setTerms(e.target.value)}
          autosize
          minRows={4}
          disabled={dis}
        />
        {proposal.scopes && (
          <>
            <Text size="sm" fw={600}>
              {translate("Solar lighting, water heating and budget offers", "الإنارة الشمسية وتسخين المياه وعروض الميزانية")}
            </Text>
            {scopeField("budgetOffer", translate("Budget offer text", "نص عرض الميزانية"), translate("Printed on page 1 when engineering is not complete.", "يُطبع في الصفحة الأولى عندما لا تكتمل الدراسة الهندسية."))}
            {scopeField("manufacturerWarranty", translate("Manufacturer warranty", "ضمان المصنع"))}
            {scopeField("priceNote", translate("Price note (lighting and water heating)", "ملاحظة السعر (الإنارة وتسخين المياه)"))}
            {scopeField("delivery", translate("Delivery", "التسليم"))}
            {scopeField(
              "terms",
              translate("Terms and conditions for these offers (one clause per line)", "شروط وأحكام هذه العروض (بند في كل سطر)"),
              translate("1 to 12 clauses. {validityDays} prints the number of validity days.", "من 1 إلى 12 بنداً. تُطبع {validityDays} كعدد أيام الصلاحية."),
            )}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {SCOPE_CATEGORIES.flatMap((c) => [
                scopeField(`${c.key}.exclusions`, `${translate(c.en, c.ar)}: ${translate("exclusions (one per line)", "غير المشمول (بند في كل سطر)")}`),
                scopeField(`${c.key}.clientDuties`, `${translate(c.en, c.ar)}: ${translate("client duties (one per line)", "التزامات العميل (بند في كل سطر)")}`),
              ])}
            </div>
            {scopeField("waterTreatmentExclusion", translate("Water treatment exclusion", "استثناء معالجة المياه"), translate("Printed as an exclusion when water treatment is not in the offer.", "يُطبع ضمن غير المشمول عندما لا يتضمن العرض معالجة المياه."))}
          </>
        )}
        {canManage && (
          <>
            <Textarea label={translate("Reason for the change (kept in the audit log)", "سبب التغيير (يُحفظ في السجل)")} value={note} onChange={(e) => setNote(e.currentTarget.value)} />
            <Button color="teal" loading={saving} onClick={save} className="self-start" data-testid="proposal-text-save">
              {translate("Save proposal text", "حفظ نصوص العرض")}
            </Button>
          </>
        )}
        {message && <p className={`text-sm ${message.ok ? "text-teal-700" : "text-red-600"}`}>{message.text}</p>}
      </div>
    </SectionCard>
  );
}
