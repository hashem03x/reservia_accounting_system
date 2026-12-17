import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Alert, Badge, Button, Group, Select, Switch, Text } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import errorMessage from "@/utils/helpers/error-message";
import { formatAmount } from "@/utils/helpers/format-amount";
import { notifyError, notifySuccess } from "@/utils/helpers/notifiers";
import paths from "@/utils/constants/paths";
import SectionCard from "@/components/ui/section-card";
import { CommercialOmContract, CommercialProject, CommercialRevision, OmPolicyView, OmTierPrice } from "@/types/commercial";

// Developer Note Rev 01, Part A - the O&M pieces on a Deal Engine project page.
//   M5 OmContractsPanel: "Add O&M contract" on a Won project (MD, S&C Director, BDM) creates
//      DEAL-xxx-OM1, OM2... - a separate record; this project's revisions, approvals and ERP project
//      stay locked and unchanged. Lists the project's O&M contracts.
//   M4 OmSectionCard: the BOQ's "O&M (annual service)" section for the option being edited - off by
//      default; tier and term; the fee is computed by the server from the design kWp and the O&M
//      policy (minimum fee applied) and is never added to the EPC price.

export function OmContractsPanel({ project, canAdd }: { project: CommercialProject; canAdd: boolean }) {
  const { language, translate } = useLanguage();
  const privateRequest = usePrivateRequest();
  const navigate = useNavigate();
  const [rows, setRows] = useState<CommercialOmContract[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    privateRequest({ url: "commercial/om-contracts", params: { parentProject: project._id }, language }).then((r) => setRows(r.data)).catch(() => setRows([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project._id]);

  if (project.outcome !== "Won" && rows.length === 0) return null;

  async function add() {
    setBusy(true);
    try {
      const res = await privateRequest({ url: `commercial/om-contracts/from-project/${project._id}`, method: "POST", data: {}, language });
      const c = res.data as CommercialOmContract;
      notifySuccess({ language, message: translate(`O&M contract ${c.dealNumber} added - the EPC project is unchanged`, `تمت إضافة عقد ${c.dealNumber} - مشروع EPC دون تغيير`) });
      navigate(`/${paths.commercial}/${paths.commercialOmContracts}/${c._id}`);
    } catch (e) {
      notifyError({ language, message: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mb-4 rounded-md border border-gray-100 p-3" data-testid="om-contracts-panel">
      <Group justify="space-between">
        <Text fw={600} size="sm">{translate("O&M contracts", "عقود التشغيل والصيانة")}</Text>
        {canAdd && project.outcome === "Won" && (
          <Button size="xs" variant="light" loading={busy} onClick={add} data-testid="om-add-contract">
            {translate("Add O&M contract", "إضافة عقد تشغيل وصيانة")}
          </Button>
        )}
      </Group>
      {rows.map((c) => (
        <Group key={c._id} gap="xs" mt={4}>
          <Link className="text-sm text-blue-600 underline" to={`/${paths.commercial}/${paths.commercialOmContracts}/${c._id}`}>{c.dealNumber}</Link>
          <Badge size="xs" variant="light">{c.status}</Badge>
          {c.pricing?.yearlyFee != null && <Text size="xs">{formatAmount(c.pricing.yearlyFee, "EGP")} / {translate("year", "سنة")}</Text>}
        </Group>
      ))}
    </div>
  );
}

type OmSegmentInfo = { segmentLabel?: string; segmentSource?: "chosen" | "project"; segmentBasis?: string; derivedSegment?: string };
type OmOffer = (OmTierPrice & OmSegmentInfo & { enabled: true; minimumFeeNote?: string | null; escalationPct?: number | null }) | (OmSegmentInfo & { enabled: true; incomplete: true; reason: string; segment?: string }) | null;
type OmSectionChoice = { enabled: boolean; tier?: string | null; termYears?: number | null; segment?: string | null };
type OmSectionView = { section: OmSectionChoice; offer: OmOffer; note: string; viewOptionKey?: string | null; options?: { key: string; name?: string; section: OmSectionChoice; offer: OmOffer }[] };
const TIER_TEXT: Record<string, string> = { essential: "Essential", standard: "Standard", premium: "Premium" };

/**
 * Client retest 18 Dec 2026: the Feasibility tab's "O&M included" line for the option being viewed -
 * included or not, tier, term and yearly fee (the same server offer as the BOQ card). O&M is a
 * separate annual fee: it is NOT part of the EPC project cost, the CapEx or the GP of the feasibility.
 * The fee is selling information; a role that cannot see it gets the included / tier / term only.
 */
export function FeasibilityOmIndicator({ revision, currency = "EGP" }: { revision: CommercialRevision; currency?: string }) {
  const { language, translate } = useLanguage();
  const privateRequest = usePrivateRequest();
  const [view, setView] = useState<OmSectionView | null>(null);
  const [denied, setDenied] = useState(false);

  useEffect(() => {
    setDenied(false);
    privateRequest({ url: `commercial/revisions/${revision._id}/om-section`, language })
      .then((r) => setView(r?.data?.section ? r.data : null))
      .catch(() => { setView(null); setDenied(true); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision._id, revision.updatedAt, revision.viewOptionKey]);

  const fallback = (revision as unknown as { omSection?: OmSectionChoice }).omSection || null;
  const section: OmSectionChoice | null = view?.section || (denied ? fallback : null);
  if (!section) return null;
  const offer = view?.offer && !("incomplete" in view.offer) ? (view.offer as OmTierPrice) : null;
  const term = section.termYears ? `${section.termYears} ${translate(section.termYears > 1 ? "years" : "year", "سنة")}` : "-";
  return (
    <SectionCard title={translate("O&M (annual service) - this option", "التشغيل والصيانة - هذا الخيار")}>
      <div className="flex flex-col gap-1 text-sm" data-testid="feasibility-om">
        <div className="flex justify-between gap-3">
          <span className="text-gray-500">{translate("O&M included", "التشغيل والصيانة مشمولة")}</span>
          <span className="font-semibold" data-testid="feasibility-om-included">{section.enabled ? translate("Yes", "نعم") : translate("No", "لا")}</span>
        </div>
        {section.enabled && (
          <>
            <div className="flex justify-between gap-3"><span className="text-gray-500">{translate("Tier", "الباقة")}</span><span className="font-semibold" data-testid="feasibility-om-tier">{TIER_TEXT[section.tier || ""] || section.tier || "-"}</span></div>
            <div className="flex justify-between gap-3"><span className="text-gray-500">{translate("Contract duration", "مدة العقد")}</span><span className="font-semibold" data-testid="feasibility-om-term">{term}</span></div>
            {offer && (
              <>
                <div className="flex justify-between gap-3"><span className="text-gray-500">{translate("Yearly fee excl. VAT", "الرسوم السنوية بدون ضريبة")}</span><span className="font-semibold" data-testid="feasibility-om-fee">{formatAmount(offer.yearlyFee, currency)}</span></div>
                <div className="flex justify-between gap-3"><span className="text-gray-500">{translate("Contract value excl. VAT", "قيمة العقد بدون ضريبة")}</span><span className="font-semibold">{formatAmount(offer.contractValue, currency)}</span></div>
              </>
            )}
            {view?.offer && "incomplete" in view.offer && <Text size="xs" c="orange">{view.offer.reason}</Text>}
          </>
        )}
        <Text size="xs" c="dimmed">{translate("O&M is a separate annual fee: it is not included in the project cost, the price or the payback above.", "التشغيل والصيانة رسوم سنوية منفصلة ولا تدخل في تكلفة المشروع أو السعر أو فترة الاسترداد.")}</Text>
      </div>
    </SectionCard>
  );
}
const SEGMENT_CHOICES = [
  { value: "commercial", en: "Factory / commercial", ar: "مصانع / تجاري" },
  { value: "home", en: "Home", ar: "منازل" },
  { value: "farm", en: "Farm", ar: "مزارع" },
];

export function OmSectionCard({ revision, canEdit }: { revision: CommercialRevision; canEdit: boolean }) {
  const { language, translate } = useLanguage();
  const privateRequest = usePrivateRequest();
  const [view, setView] = useState<OmSectionView | null>(null);
  const [policy, setPolicy] = useState<OmPolicyView | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    privateRequest({ url: `commercial/revisions/${revision._id}/om-section`, language }).then((r) => setView(r?.data?.section ? r.data : null)).catch((e) => setError(errorMessage(e)));
    privateRequest({ url: "commercial/om-contracts/policy", language }).then((r) => setPolicy(r.data)).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision._id, revision.updatedAt, revision.viewOptionKey]);

  async function save(next: OmSectionChoice) {
    setBusy(true);
    setError("");
    try {
      const res = await privateRequest({ url: `commercial/revisions/${revision._id}/om-section`, method: "PATCH", data: next, language });
      if (res?.data?.section) setView(res.data);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (error && !view) return null; // not a selling role - the fee is not shown
  if (!view || !view.section) return null; // nothing (or not an O&M section) came back - show nothing rather than guess
  const s = view.section;
  const offer = view.offer;
  const tier = s.tier || "standard";
  const term = s.termYears || 1;
  const seg = s.segment || null; // null = automatic, from the project
  return (
    <SectionCard title={translate("O&M (annual service) - optional", "التشغيل والصيانة (خدمة سنوية) - اختياري")}>
      <div className="flex flex-col gap-2" data-testid="om-section">
        <Switch
          label={translate("Offer O&M with this option", "عرض التشغيل والصيانة مع هذا الخيار")}
          checked={s.enabled}
          disabled={!canEdit || busy}
          onChange={(e) => save(e.currentTarget.checked ? { enabled: true, tier, termYears: term, segment: seg } : { enabled: false })}
          data-testid="om-section-toggle"
        />
        {s.enabled && (
          <Group grow>
            <Select label={translate("Tier", "المستوى")} value={s.tier || null} disabled={!canEdit || busy} data={(policy?.tiers || []).map((t) => ({ value: t.value, label: t.label }))} onChange={(v) => v && save({ enabled: true, tier: v, termYears: term, segment: seg })} allowDeselect={false} />
            <Select label={translate("Term", "المدة")} value={s.termYears ? String(s.termYears) : null} disabled={!canEdit || busy} data={(policy?.terms || [1, 3, 5]).map((t) => ({ value: String(t), label: `${t} ${translate("years", "سنوات")}` }))} onChange={(v) => v && save({ enabled: true, tier, termYears: Number(v), segment: seg })} allowDeselect={false} />
            <Select
              label={translate("Rate segment", "شريحة السعر")}
              value={seg || "auto"}
              disabled={!canEdit || busy}
              data={[
                { value: "auto", label: translate(`Automatic${offer?.derivedSegment ? ` (${SEGMENT_CHOICES.find((c) => c.value === offer.derivedSegment)?.en})` : ""}`, `تلقائي${offer?.derivedSegment ? ` (${SEGMENT_CHOICES.find((c) => c.value === offer.derivedSegment)?.ar})` : ""}`) },
                ...SEGMENT_CHOICES.map((c) => ({ value: c.value, label: translate(c.en, c.ar) })),
              ]}
              onChange={(v) => v && save({ enabled: true, tier, termYears: term, segment: v === "auto" ? null : v })}
              allowDeselect={false}
              data-testid="om-section-segment"
            />
          </Group>
        )}
        {offer && offer.segmentLabel && (
          <Text size="xs" c="dimmed" data-testid="om-section-segment-basis">
            {translate(`Rate and minimum fee: ${offer.segmentLabel} (${offer.segmentBasis})`, `السعر والحد الأدنى: ${offer.segmentLabel} (${offer.segmentBasis})`)}
          </Text>
        )}
        {offer && "incomplete" in offer && <Alert color="orange" variant="light" py={4}>{offer.reason}</Alert>}
        {offer && !("incomplete" in offer) && (
          <div className="text-sm" data-testid="om-section-offer">
            <div>
              {translate("Yearly fee", "الرسوم السنوية")}: <strong>{formatAmount(offer.yearlyFee, "EGP")}</strong> ({offer.kwp} kWp x {formatAmount(offer.ratePerKwpYear, "EGP")})
            </div>
            <div>{translate("Contract value", "قيمة العقد")} ({offer.termYears} {translate("years", "سنوات")}): {formatAmount(offer.contractValue, "EGP")}</div>
            {offer.escalationPct != null && (
              <div>
                {translate("Yearly escalation", "الزيادة السنوية")}: {Math.round(offer.escalationPct * 1000) / 10}% {translate("(fee fixed for this term; applies from the first renewal)", "(الرسوم ثابتة طوال المدة؛ تُطبق الزيادة من أول تجديد)")}
              </div>
            )}
          </div>
        )}
        {offer && !("incomplete" in offer) && offer.minimumFeeApplied && (
          <Alert color="blue" variant="light" py={4} data-testid="om-section-minimum-fee">
            {translate(
              offer.minimumFeeNote || `Minimum annual fee applied: ${formatAmount(offer.minimumFee, "EGP")}`,
              `تم تطبيق الحد الأدنى للرسوم السنوية: ${offer.kwp} ك.و ذروة × ${formatAmount(offer.ratePerKwpYear, "EGP")} = ${formatAmount(offer.rateFee, "EGP")} أقل من الحد الأدنى ${formatAmount(offer.minimumFee, "EGP")}، لذا الرسوم السنوية ${formatAmount(offer.yearlyFee, "EGP")}.`
            )}
          </Alert>
        )}
        <Text size="xs" c="dimmed">{translate(view.note, "رسوم سنوية منفصلة أسفل سعر EPC - لا تُضاف أبداً إلى صافي سعر EPC أو ربحه أو اعتماده.")}</Text>
        {error && <Text size="xs" c="red">{error}</Text>}
      </div>
    </SectionCard>
  );
}
