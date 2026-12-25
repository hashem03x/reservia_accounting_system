import { ReactNode, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useDisclosure } from "@mantine/hooks";
import { MonthPickerInput } from "@mantine/dates";
import { Select, Badge, Table, Button, Tooltip } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { useSystemAccess } from "@/context/SystemAccessContext";
import useDocumentTitle from "@/hooks/useDocumentTitle";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import { toMonthOnly } from "@/utils/helpers/format-date";
import { formatAmount } from "@/utils/helpers/format-amount";
import AdminLayoutBox from "@/components/ui/admin-layout-box";
import LoadingSection from "@/components/ui/sections/loading";
import ErrorSection from "@/components/ui/sections/error";
import { outlineIcons } from "@/components/icons";
import { CrmDashboard, CrmRole } from "@/types/crm";
import { crmStageLabel } from "../_shared/stage";
import { segmentLabel, systemTypeLabel } from "../_shared/lead-display";
import TargetsModal from "./_components/targets-modal";

// Brand colors (acceptance report section 4).
// Design-system colors (src/theme/tokens.json via CSS variables): section titles use the shared card
// title color; good / warning figures the brand green and gold. Theme-aware in light and dark.
const TITLE = "var(--rsv-text)";
const GOOD = "var(--mantine-color-green-6)";
const WARN = "var(--mantine-color-yellow-6)";

function TargetTile({ label, actual, target, translate }: { label: string; actual: number; target: number | null; translate: (en: string, ar: string) => string }) {
  const pct = target && target > 0 ? Math.min(Math.round((actual / target) * 100), 100) : null;
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-gray-100 p-2.5">
      <span className="text-xs font-medium uppercase tracking-wide text-gray-500">{label}</span>
      <span className="text-lg font-semibold" style={{ color: GOOD }}>
        {actual}
        {target != null && <span className="text-sm font-normal text-gray-400"> / {target}</span>}
      </span>
      {pct != null ? (
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-gray-100">
          <div className="h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: pct >= 100 ? GOOD : WARN }} />
        </div>
      ) : (
        <span className="text-xs text-gray-400">{translate("No target set", "لم يُحدد هدف")}</span>
      )}
    </div>
  );
}

// A deliberately compact stat tile for this page only - the shared KpiCard component
// (components/ui/kpi-card.tsx) has a min-h-[104px] sized for the main ERP's spacious financial
// cards; reusing it here is what made the Dashboard taller than one laptop screen (acceptance
// report section 4: "no vertical scrolling"). This one is label + value only, no min-height.
function StatTile({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  const tile = (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-gray-100 p-2">
      <span className="flex items-center gap-1 text-[10px] font-medium uppercase tracking-wide text-gray-500">
        {label}
        {hint && <outlineIcons.InfoCircle size={11} aria-hidden />}
      </span>
      <span className="text-base font-semibold text-gray-800">{value}</span>
    </div>
  );
  if (!hint) return tile;
  return (
    <Tooltip label={hint} multiline w={260} withArrow>
      {/* Keyboard users reach the explanation too, not only mouse hover. */}
      <div tabIndex={0} aria-label={`${label}: ${hint}`}>
        {tile}
      </div>
    </Tooltip>
  );
}

/** "(n=3)" beside a rate/average, so a tiny sample never reads as a confident figure. */
function SampleSize({ n }: { n: number }) {
  return <span className="ms-1 text-[10px] font-normal text-gray-400">(n={n})</span>;
}

type Translate = (en: string, ar: string) => string;

function spendBasisLabel(basis: "planned" | "actual" | "mixed" | null, translate: Translate) {
  if (basis === "actual") return translate("Actual spend entered by the MD.", "الإنفاق الفعلي المُدخل من المدير العام.");
  if (basis === "mixed") return translate("Actual spend where entered, planned budget for the other lines.", "الإنفاق الفعلي حيث أُدخل، والميزانية المخططة لباقي البنود.");
  if (basis === "planned") return translate("Planned budget - no actual spend entered yet.", "الميزانية المخططة - لم يُدخل إنفاق فعلي بعد.");
  return translate("No spend entered for this month.", "لا يوجد إنفاق مُدخل لهذا الشهر.");
}

function costHint(spend: number | null, count: number, translate: Translate) {
  if (spend == null) return translate("Shown once spend is entered for this month.", "يظهر عند إدخال الإنفاق لهذا الشهر.");
  if (count === 0) return translate("No leads yet this month - a cost per lead would be misleading.", "لا يوجد عملاء هذا الشهر بعد - تكلفة العميل ستكون مضللة.");
  return translate(`Spend / ${count}`, `الإنفاق / ${count}`);
}

export default function CrmDashboardPage() {
  const { translate, translations, language } = useLanguage();
  const navigate = useNavigate();
  const { systems } = useSystemAccess();
  const role = systems?.CRM?.role as CrmRole | null | undefined;
  const isManager = role === "md" || role === "admin";
  const stageLabel = crmStageLabel(translate);
  const segLabel = segmentLabel(translate);

  useDocumentTitle(`${translate("Dashboard", "لوحة التحكم")} | Reservia CRM`);

  const [month, setMonth] = useState<Date | null>(new Date());
  const [owner, setOwner] = useState<string>("");
  const [team, setTeam] = useState<{ value: string; label: string }[]>([]);
  const [targetsOpened, { open: openTargets, close: closeTargets }] = useDisclosure(false);

  const { privateRequest, loading, setLoading, error, setError, data, setData } = useDataHandler<CrmDashboard | null>({ initialData: null, initialLoading: true });

  useEffect(() => {
    if (!isManager) return;
    privateRequest({ url: "crm/team", language })
      .then(res => setTeam((res.data as { _id: string; name: string }[]).map(u => ({ value: u._id, label: u.name }))))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isManager]);

  function loadDashboard(signal?: AbortSignal) {
    if (!month) return;
    handleRequest(
      language,
      setLoading,
      setError,
      async () => {
        const res = await privateRequest({
          url: "crm/reports/dashboard",
          params: { month: toMonthOnly(month), ...(isManager && owner ? { owner } : {}) },
          signal,
          language,
        });
        setData(res.data as CrmDashboard);
      },
      { current: false },
    );
  }

  useEffect(() => {
    const controller = new AbortController();
    loadDashboard(controller.signal);
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month, owner]);

  return (
    <AdminLayoutBox
      header={{
        title: translate("Dashboard", "لوحة التحكم"),
        sideElements: (
          <div className="flex flex-wrap items-center gap-2">
            <MonthPickerInput value={month} onChange={setMonth} className="w-[160px]" placeholder={translate("Month", "الشهر")} />
            {isManager && (
              <Select
                value={owner || null}
                onChange={v => setOwner(v || "")}
                data={team}
                placeholder={translate("All owners", "كل المسؤولين")}
                clearable
                searchable
                className="w-[180px]"
              />
            )}
            {role === "md" && (
              <Button variant="light" color="teal" leftSection={<outlineIcons.Edit size={14} />} onClick={openTargets}>
                {translate("Targets & Spend", "الأهداف والإنفاق")}
              </Button>
            )}
          </div>
        ),
      }}
    >
      {loading ? (
        <LoadingSection message={translate("Loading dashboard...", "جاري تحميل لوحة التحكم...")} />
      ) : error ? (
        <ErrorSection errorTitle={translate("Error loading dashboard", "خطأ في تحميل لوحة التحكم")} errorMessage={error} />
      ) : (
        data && (
          <div className="flex flex-col gap-2 text-sm">
            {/* Targets */}
            <section>
              <h3 className="mb-1.5 text-sm font-semibold" style={{ color: TITLE }}>
                {translate("Targets", "الأهداف")}
              </h3>
              {!data.targets.targetSet && (
                <p className="mb-1.5 text-xs text-amber-700">
                  {role === "md"
                    ? translate("No targets have been entered for this month - use Targets & Spend to add them.", "لم تُدخل أهداف لهذا الشهر - استخدم الأهداف والإنفاق لإضافتها.")
                    : translate("No targets have been entered for this month yet.", "لم تُدخل أهداف لهذا الشهر بعد.")}
                </p>
              )}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                <TargetTile label={translate("Enquiries", "الاستفسارات")} actual={data.targets.enquiries.actual} target={data.targets.enquiries.target} translate={translate} />
                <TargetTile label={translate("Qualified", "مؤهل")} actual={data.targets.qualified.actual} target={data.targets.qualified.target} translate={translate} />
                <TargetTile label={translate("Surveys", "المعاينات")} actual={data.targets.surveys.actual} target={data.targets.surveys.target} translate={translate} />
                <TargetTile label={translate("Proposals", "العروض")} actual={data.targets.proposals.actual} target={data.targets.proposals.target} translate={translate} />
                <TargetTile label={translate("Signed", "موقّع")} actual={data.targets.signed.actual} target={data.targets.signed.target} translate={translate} />
                <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-gray-100 p-2.5">
                  <span className="text-xs font-medium uppercase tracking-wide text-gray-500">{translate("Value target", "هدف القيمة")}</span>
                  <span className="text-lg font-semibold" style={{ color: GOOD }}>
                    {data.targets.valueEgp.target != null ? formatAmount(data.targets.valueEgp.target, translations.currency) : "-"}
                  </span>
                </div>
              </div>
            </section>

            <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-3">
              {/* Pipeline by stage - Change Request 2, item 4: the FULL value and the WEIGHTED value
                  are two separate, labelled figures, and the probability behind every weighted
                  row is printed beside it (straight from the API - never a frontend copy). */}
              <section className="rounded-lg border border-gray-100 p-2.5">
                <h3 className="mb-1.5 text-sm font-semibold" style={{ color: TITLE }}>
                  {translate("Pipeline by stage", "المسار حسب المرحلة")}
                </h3>
                <div className="mb-2 grid grid-cols-2 gap-2">
                  <StatTile
                    label={translate("Pipeline value", "قيمة المسار")}
                    value={formatAmount(data.pipeline.totalValueEgp, translations.currency)}
                    hint={translate("Full value of every open lead (not won, lost or archived).", "القيمة الكاملة لكل عميل مفتوح (غير مربوح أو خاسر أو مؤرشف).")}
                  />
                  <StatTile
                    label={translate("Weighted value", "القيمة المرجحة")}
                    value={formatAmount(data.pipeline.totalWeightedValueEgp, translations.currency)}
                    hint={translate("Each open lead's value x the probability of its stage (table below).", "قيمة كل عميل مفتوح × احتمال مرحلته (الجدول أدناه).")}
                  />
                </div>
                <Table.ScrollContainer minWidth={380}>
                <Table verticalSpacing={2} fz="xs">
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>{translate("Stage", "المرحلة")}</Table.Th>
                      <Table.Th className="text-right">#</Table.Th>
                      <Table.Th className="text-right">{translate("Prob.", "الاحتمال")}</Table.Th>
                      <Table.Th className="text-right">{translate("Value", "القيمة")}</Table.Th>
                      <Table.Th className="text-right">{translate("Weighted", "مرجح")}</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {data.pipeline.stages.map(s => (
                      <Table.Tr key={s.stage}>
                        <Table.Td>{stageLabel(s.stage)}</Table.Td>
                        <Table.Td className="text-right">{s.count}</Table.Td>
                        <Table.Td className="text-right text-gray-500">{s.probability != null ? `${Math.round(s.probability * 100)}%` : translate("not set", "غير محدد")}</Table.Td>
                        <Table.Td className="text-right">{formatAmount(s.valueEgp, translations.currency)}</Table.Td>
                        <Table.Td className="text-right text-gray-500">{s.weightedValueEgp != null ? formatAmount(s.weightedValueEgp, translations.currency) : "-"}</Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
                </Table.ScrollContainer>
                {data.pipeline.unconfiguredStages?.length > 0 && (
                  <p className="mt-1 text-xs text-red-600">
                    {translate("Some stages have no configured probability and are left out of the weighted value.", "بعض المراحل ليس لها احتمال محدد ولم تُحتسب في القيمة المرجحة.")}
                  </p>
                )}
              </section>

              {/* Speed - Change Request 2, item 3: every first-reply figure says what it counts. */}
              <section className="rounded-lg border border-gray-100 p-2.5">
                <h3 className="mb-1.5 text-sm font-semibold" style={{ color: TITLE }}>
                  {translate("Speed", "السرعة")}
                </h3>
                <div className="grid grid-cols-2 gap-2">
                  <StatTile
                    label={translate("Past SLA", "تجاوز الحد")}
                    value={data.speed.leadsPastSlaLimit}
                    hint={translate("Open leads with no reply after 8 working hours.", "عملاء مفتوحون بلا رد بعد 8 ساعات عمل.")}
                  />
                  <StatTile label={translate("No follow-up", "بدون متابعة")} value={data.speed.leadsWithNoFollowUpDate} />
                  <StatTile
                    label={translate("Avg hrs to reply", "متوسط ساعات الرد")}
                    value={
                      <>
                        {data.speed.avgHoursToFirstReply != null ? (
                          <>
                            {data.speed.avgHoursToFirstReply}
                            <SampleSize n={data.speed.firstReply?.repliedCount ?? 0} />
                          </>
                        ) : (
                          <span className="text-xs font-normal text-gray-500">{translate("No replies recorded yet", "لا توجد ردود مسجلة بعد")}</span>
                        )}
                      </>
                    }
                    hint={translate(
                      "Working hours (Sun-Thu 09:00-18:00 Cairo) from the original enquiry to the first reply: the first move out of New, or the first logged call, WhatsApp or email - whichever came first.",
                      "ساعات العمل (الأحد-الخميس 9-18 بتوقيت القاهرة) من وقت الاستفسار الأصلي حتى أول رد: أول نقل من مرحلة جديد، أو أول مكالمة أو واتساب أو بريد مسجل - أيها أسبق.",
                    )}
                  />
                  <StatTile
                    label={translate("% within 8h", "% خلال 8 ساعات")}
                    value={
                      <>
                        {data.speed.pctWithinSla != null ? (
                          <>
                            {`${data.speed.pctWithinSla}%`}
                            <span className="ms-1 text-xs font-normal text-gray-500">
                              ({data.speed.firstReply?.withinSlaCount ?? 0}/{data.speed.firstReply?.slaSampleSize ?? 0}
                              {data.speed.firstReply?.overdueUnrepliedCount ? `, ${data.speed.firstReply.overdueUnrepliedCount} ${translate("overdue unreplied", "متأخرة بلا رد")}` : ""})
                            </span>
                          </>
                        ) : (
                          <span className="text-xs font-normal text-gray-500">{translate("No leads with a known outcome yet", "لا يوجد عملاء بنتيجة معروفة بعد")}</span>
                        )}
                      </>
                    }
                    hint={translate(
                      "Replied within 8 working hours, out of every lead whose outcome is known (replied, or unreplied and already past its deadline). Leads still inside their 8 hours are not counted yet.",
                      "نسبة من تم الرد عليهم خلال 8 ساعات عمل من كل عميل نتيجته معروفة (تم الرد، أو لم يُرد وتجاوز المهلة). العملاء الذين ما زالوا ضمن المهلة لا يُحتسبون بعد.",
                    )}
                  />
                </div>
              </section>

              {/* Segment quality (Change Request 1, Feature 5C) */}
              <section className="rounded-lg border border-gray-100 p-2.5">
                <h3 className="mb-1.5 text-sm font-semibold" style={{ color: TITLE }}>
                  {translate("Segment quality", "جودة القطاع")}
                </h3>
                {/* Change Request 2, item 5: overall marketing cost, with the spend basis stated. */}
                <div className="mb-2 grid grid-cols-3 gap-2">
                  <StatTile
                    label={translate("Spend", "الإنفاق")}
                    value={data.segmentQuality.totals?.effectiveSpendEgp != null ? formatAmount(data.segmentQuality.totals.effectiveSpendEgp, translations.currency) : "-"}
                    hint={spendBasisLabel(data.segmentQuality.totals?.basis ?? null, translate)}
                  />
                  <StatTile
                    label={translate("Cost/enquiry", "التكلفة/استفسار")}
                    value={data.segmentQuality.totals?.costPerEnquiry != null ? formatAmount(data.segmentQuality.totals.costPerEnquiry, translations.currency) : "-"}
                    hint={costHint(data.segmentQuality.totals?.effectiveSpendEgp ?? null, data.segmentQuality.totals?.enquiries ?? 0, translate)}
                  />
                  <StatTile
                    label={translate("Cost/qualified", "التكلفة/مؤهل")}
                    value={data.segmentQuality.totals?.costPerQualifiedLead != null ? formatAmount(data.segmentQuality.totals.costPerQualifiedLead, translations.currency) : "-"}
                    hint={costHint(data.segmentQuality.totals?.effectiveSpendEgp ?? null, data.segmentQuality.totals?.qualified ?? 0, translate)}
                  />
                </div>
                <Table.ScrollContainer minWidth={380}>
                <Table verticalSpacing={2} fz="xs">
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>{translate("Segment", "القطاع")}</Table.Th>
                      <Table.Th className="text-right">{translate("Leads", "محتملون")}</Table.Th>
                      <Table.Th className="text-right">{translate("Qual.", "مؤهل")}</Table.Th>
                      <Table.Th className="text-right">{translate("Cost/qual.", "التكلفة/مؤهل")}</Table.Th>
                      <Table.Th className="text-right">{translate("Cost/enquiry", "التكلفة/استفسار")}</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {data.segmentQuality.segments.map(s => (
                      <Table.Tr key={s.segment}>
                        <Table.Td>{segLabel(s.segment)}</Table.Td>
                        <Table.Td className="text-right">{s.leads}</Table.Td>
                        <Table.Td className="text-right">{s.qualified}</Table.Td>
                        <Table.Td className={`text-right ${s.overCostLimit ? "font-semibold text-red-600" : "text-gray-500"}`}>
                          {s.costPerQualifiedLead != null ? formatAmount(s.costPerQualifiedLead, translations.currency) : "-"}
                        </Table.Td>
                        <Table.Td className="text-right text-gray-500">
                          {s.costPerEnquiry != null ? formatAmount(s.costPerEnquiry, translations.currency) : "-"}
                        </Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
                </Table.ScrollContainer>
              </section>
            </div>

            {/* DE-CR-CAT-01 C-06: leads by category; gross profit only when the server sends it. */}
            {!!data.categories?.length && (
              <section className="rounded-lg border border-gray-100 p-2.5" data-testid="crm-categories">
                <h3 className="mb-2 text-sm font-semibold" style={{ color: TITLE }}>
                  {translate("By category", "حسب الفئة")}
                </h3>
                <Table.ScrollContainer minWidth={380}>
                  <Table verticalSpacing={2} fz="xs">
                    <Table.Thead>
                      <Table.Tr>
                        <Table.Th>{translate("Category", "الفئة")}</Table.Th>
                        <Table.Th className="text-right">{translate("Open", "مفتوح")}</Table.Th>
                        <Table.Th className="text-right">{translate("Open value", "القيمة المفتوحة")}</Table.Th>
                        <Table.Th className="text-right">{translate("Won", "مكسوب")}</Table.Th>
                        <Table.Th className="text-right">{translate("Won value", "قيمة المكسوب")}</Table.Th>
                        <Table.Th className="text-right">{translate("Lost", "مفقود")}</Table.Th>
                        {data.categories[0].grossProfitEgp !== undefined && <Table.Th className="text-right">{translate("Deal gross profit", "إجمالي ربح الصفقات")}</Table.Th>}
                      </Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                      {data.categories.map((r) => (
                        <Table.Tr key={r.category}>
                          <Table.Td>{r.category === "none" ? translate("Not set", "غير محددة") : translate(r.category, r.nameAr || r.category)}</Table.Td>
                          <Table.Td className="text-right">{r.open}</Table.Td>
                          <Table.Td className="text-right">{formatAmount(r.openValueEgp, translations.currency)}</Table.Td>
                          <Table.Td className="text-right">{r.won}</Table.Td>
                          <Table.Td className="text-right">{formatAmount(r.wonValueEgp, translations.currency)}</Table.Td>
                          <Table.Td className="text-right">{r.lost}</Table.Td>
                          {r.grossProfitEgp !== undefined && <Table.Td className="text-right">{formatAmount(r.grossProfitEgp, translations.currency)}</Table.Td>}
                        </Table.Tr>
                      ))}
                    </Table.Tbody>
                  </Table>
                </Table.ScrollContainer>
              </section>
            )}

            {/* A2: leads by system type (On-Grid / Off-Grid / Hybrid / not set). */}
            {data.systemTypes && (
              <section className="rounded-lg border border-gray-100 p-2.5" data-testid="crm-system-types">
                <h3 className="mb-2 text-sm font-semibold" style={{ color: TITLE }}>
                  {translate("By system type", "حسب نوع النظام")}
                </h3>
                <Table.ScrollContainer minWidth={380}>
                  <Table verticalSpacing={2} fz="xs">
                    <Table.Thead>
                      <Table.Tr>
                        <Table.Th>{translate("System type", "نوع النظام")}</Table.Th>
                        <Table.Th className="text-right">{translate("Open", "مفتوح")}</Table.Th>
                        <Table.Th className="text-right">{translate("Open value", "القيمة المفتوحة")}</Table.Th>
                        <Table.Th className="text-right">{translate("Won", "مكسوب")}</Table.Th>
                        <Table.Th className="text-right">{translate("Won value", "قيمة المكسوب")}</Table.Th>
                        <Table.Th className="text-right">{translate("Lost", "مفقود")}</Table.Th>
                      </Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                      {data.systemTypes.map((r) => (
                        <Table.Tr key={r.systemType}>
                          <Table.Td>{systemTypeLabel(translate)(r.systemType)}</Table.Td>
                          <Table.Td className="text-right">{r.open}</Table.Td>
                          <Table.Td className="text-right">{formatAmount(r.openValueEgp, translations.currency)}</Table.Td>
                          <Table.Td className="text-right">{r.won}</Table.Td>
                          <Table.Td className="text-right">{formatAmount(r.wonValueEgp, translations.currency)}</Table.Td>
                          <Table.Td className="text-right">{r.lost}</Table.Td>
                        </Table.Tr>
                      ))}
                    </Table.Tbody>
                  </Table>
                </Table.ScrollContainer>
              </section>
            )}

            {/* Team totals (Change Request 1, Feature 3) - the SAME org-wide reconciliation figures
                the Pipeline board shows, surfaced here whenever this view is scoped to a single
                owner, so a sales user's own numbers and the always-org-wide Pipeline total can be
                read side by side instead of looking like a disagreement. */}
            {data.team && (
              <section className="rounded-lg border border-gray-100 p-2.5">
                <div className="mb-2 flex items-center justify-between">
                  <h3 className="text-sm font-semibold" style={{ color: TITLE }}>
                    {translate("Whole-CRM totals (for comparison)", "إجماليات النظام بالكامل (للمقارنة)")}
                  </h3>
                  <div className="flex flex-wrap gap-1">
                    <Badge color="gray" variant="light">
                      {translate("Pipeline value", "قيمة المسار")}: {formatAmount(data.team.totalValueEgp, translations.currency)}
                    </Badge>
                    <Badge color="gray" variant="light">
                      {translate("Weighted", "مرجح")}: {formatAmount(data.team.totalWeightedValueEgp, translations.currency)}
                    </Badge>
                  </div>
                </div>
                <p className="mb-2 text-xs text-gray-400">
                  {translate(
                    "These are organization-wide figures, including every unassigned/other-owner lead - the same totals the Pipeline board shows.",
                    "هذه أرقام على مستوى المنظمة بالكامل، بما في ذلك كل عميل غير مُعيَّن أو تابع لمسؤول آخر - نفس إجماليات لوحة المسار.",
                  )}
                </p>
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-7">
                  <StatTile label={translate("Enquiries", "الاستفسارات")} value={data.team.enquiries} />
                  <StatTile
                    label={translate("Unassigned", "غير مخصص")}
                    value={data.team.unassignedEnquiries ?? 0}
                    hint={translate("Enquiries this month with no owner - included in every whole-CRM figure.", "استفسارات هذا الشهر بلا مسؤول - مشمولة في كل أرقام النظام.")}
                  />
                  <StatTile label={translate("Qualified", "مؤهل")} value={data.team.qualified} />
                  <StatTile label={translate("Surveys", "المعاينات")} value={data.team.surveys} />
                  <StatTile label={translate("Proposals", "العروض")} value={data.team.proposals} />
                  <StatTile label={translate("Won", "مربوح")} value={data.team.wonCount} />
                  <StatTile label={translate("Lost", "خاسر")} value={data.team.lostCount} />
                </div>
              </section>
            )}

            <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-2">
              {/* Won and lost */}
              <section className="rounded-lg border border-gray-100 p-2.5">
                <h3 className="mb-1.5 text-sm font-semibold" style={{ color: TITLE }}>
                  {translate("Won and lost", "المربوح والخاسر")}
                </h3>
                <div className="mb-2 grid grid-cols-3 gap-2">
                  <StatTile label={translate("Won", "مربوح")} value={data.wonLost.wonCount} />
                  <StatTile label={translate("Lost", "خاسر")} value={data.wonLost.lostCount} />
                  <StatTile label={translate("Median days to close", "متوسط أيام الإغلاق")} value={data.wonLost.medianDaysToClose ?? "-"} />
                </div>
                {data.wonLost.lostReasonsRanked.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {data.wonLost.lostReasonsRanked.map(r => (
                      <Badge key={r.reason} color="gray" variant="light">
                        {r.reason}: {r.count}
                      </Badge>
                    ))}
                  </div>
                )}
              </section>

              {/* This week */}
              <section className="rounded-lg border border-gray-100 p-2.5">
                <div className="mb-2 flex items-center justify-between">
                  <h3 className="text-sm font-semibold" style={{ color: TITLE }}>
                    {translate("This week", "هذا الأسبوع")}
                  </h3>
                  <div className="flex gap-3 text-xs text-gray-500">
                    <span>
                      {translate("New", "جديد")}: <b>{data.thisWeek.newLeads}</b>
                    </span>
                    <span>
                      {translate("Moves", "تحركات")}: <b>{data.thisWeek.moves}</b>
                    </span>
                  </div>
                </div>
                {data.thisWeek.oldestUnanswered.length === 0 ? (
                  <p className="text-xs text-gray-400">{translate("Nothing unanswered - well done.", "لا يوجد عملاء دون رد - أحسنت.")}</p>
                ) : (
                  <ul className="flex flex-col gap-0.5">
                    {data.thisWeek.oldestUnanswered.map(l => (
                      <li
                        key={l._id}
                        className="flex cursor-pointer items-center justify-between rounded px-2 py-0.5 text-xs hover:bg-gray-50"
                        onClick={() => navigate(`/crm/leads/${l._id}`)}
                      >
                        <span className="font-mono">{l.refCode}</span>
                        <TruncatedName name={l.name} />
                        <Badge size="xs" variant="light">
                          {stageLabel(l.stage)}
                        </Badge>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          </div>
        )
      )}

      {role === "md" && <TargetsModal opened={targetsOpened} close={closeTargets} onSaved={() => loadDashboard()} />}
    </AdminLayoutBox>
  );
}

function TruncatedName({ name }: { name: string | null }) {
  return <span className="max-w-[140px] truncate">{name || "-"}</span>;
}
