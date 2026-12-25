import dayjs from "dayjs";
import { Badge, Button } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { useSystemAccess } from "@/context/SystemAccessContext";
import { ApprovalStage, CategoryDetail, CommercialProject, CommercialRevision } from "@/types/commercial";
import { isPvCategory, sizeText } from "../../../_shared/categories";
import { hasNoEngineering } from "../../../_shared/engineeringStatus";
import { hasPricedLine } from "../../../_shared/boqLineStatus";
import { unitPriceRows } from "../../../_shared/unitPrices";
import ProjectFilesCard from "./project-files-card";
import { formatAmount } from "@/utils/helpers/format-amount";
import SectionCard from "@/components/ui/section-card";
import { outlineIcons } from "@/components/icons";
import { approverName, displayStatus, statusColor, stageMetaFor } from "../../../_shared/approvalStages";
import { perKwpBasis, ruleVersionLabel } from "../../../_shared/ruleVersion";
import usePricingAccess from "../../../_shared/usePricingAccess";
import ProjectHistoryCard from "./project-history-card";

export default function OverviewTab({
  project,
  revision,
  onEdit,
  categories,
  onOpenBoq,
  onAddEngineering,
}: {
  project: CommercialProject;
  revision: CommercialRevision | null;
  onChanged: () => void;
  onEdit?: () => void;
  categories?: CategoryDetail[];
  onOpenBoq?: () => void;
  onAddEngineering?: () => void;
}) {
  const { translate } = useLanguage();
  const isPv = isPvCategory(project.category, categories);
  // Nothing priced yet shows "Price needed", never a 0 price.
  const priced = !revision?.boqLines || hasPricedLine(revision.boqLines);
  const amount = (v: number | null | undefined) => (priced ? formatAmount(v, project.currency) : translate("Price needed", "السعر مطلوب"));
  // Pricing confidentiality: price rows are not rendered at all for roles that may not see them
  // (the API does not send the values either) - never an empty "-" that hints a hidden figure.
  const { canSeePricing: showMoney, canSeeCosts: showCosts } = usePricingAccess();
  const { systems } = useSystemAccess();
  const hasCrm = !!systems?.CRM;

  const Row = ({ label, value }: { label: string; value: React.ReactNode }) => (
    <div className="flex justify-between gap-3 border-b border-gray-50 py-1.5 text-sm">
      <span className="text-gray-500">{label}</span>
      <span className="text-end font-medium text-gray-800">{value ?? "-"}</span>
    </div>
  );

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <SectionCard
        title={translate("Project Details", "تفاصيل المشروع")}
        action={
          onEdit && (
            <Button size="xs" variant="light" leftSection={<outlineIcons.Edit />} onClick={onEdit} disabled={project.archived}>
              {translate("Edit", "تعديل")}
            </Button>
          )
        }
      >
        <Row label={translate("Customer", "العميل")} value={project.customer?.name} />
        <Row label={translate("Country", "الدولة")} value={project.country} />
        <Row label={translate("Region (Rates matrix)", "المنطقة (جدول الأسعار)")} value={project.region} />
        {project.area && <Row label={translate("Area", "المنطقة الفرعية")} value={project.area} />}
        {revision?.regionPricing && (
          <Row
            label={translate("Transport pricing", "تسعير النقل")}
            value={
              revision.regionPricing.transportBasis === "cairo"
                ? translate("Cairo rates", "أسعار القاهرة")
                : [revision.regionPricing.band ? `${revision.regionPricing.band} band` : null, revision.regionPricing.distanceKm != null ? `${revision.regionPricing.distanceKm} km` : null].filter(Boolean).join(" - ") || translate("Region's own row", "صف المنطقة")
            }
          />
        )}
        {project.regionNote && <p className="py-1 text-xs text-amber-700">{project.regionNote}</p>}
        <Row label={translate("Scope", "النطاق")} value={project.scope} />
        <Row label={translate("Size", "الحجم")} value={sizeText(project, translate, categories)} />
        {project.oneLineScope && <Row label={translate("One-line scope", "النطاق في سطر")} value={project.oneLineScope} />}
        {project.owner && typeof project.owner === "object" && <Row label={translate("Owner", "المسؤول")} value={project.owner.name} />}
        {project.nextStep && <Row label={translate("Next step", "الخطوة التالية")} value={[project.nextStep, project.nextStepDate ? dayjs(project.nextStepDate).format("DD MMM YYYY") : null].filter(Boolean).join(" - ")} />}
        <Row
          label={translate("Project Manager", "مدير المشروع")}
          value={project.projectManager ? `${project.projectManager.name}${project.projectManager.isActive === false ? ` (${translate("inactive", "غير نشط")})` : ""}` : translate("Not yet assigned", "لم يُحدد بعد")}
        />
        <Row label={translate("Currency", "العملة")} value={project.currency} />
        <Row label={translate("Created By", "تم الإنشاء بواسطة")} value={project.createdBy?.name} />
        {project.editHistory && project.editHistory.length > 0 && (
          <Row
            label={translate("Last edited", "آخر تعديل")}
            value={`${dayjs(project.editHistory[project.editHistory.length - 1].at).format("DD MMM YYYY HH:mm")} - ${project.editHistory[project.editHistory.length - 1].byName || ""}`}
          />
        )}
      </SectionCard>

      <SectionCard title={translate("Deal & Identifiers", "الصفقة والأرقام المرجعية")}>
        <Row label={translate("Lead # (CRM)", "رقم العميل المحتمل")} value={project.crmLeadRef ? (hasCrm && project.crmLead ? <a className="text-primary-600 underline" href={`/crm/leads/${project.crmLead}`}>{project.crmLeadRef}</a> : project.crmLeadRef) : translate("Not from CRM", "ليس من CRM")} />
        {project.crmLeadLink && (
          <Row
            label={translate("CRM lead origin", "مصدر العميل المحتمل")}
            value={`${project.crmLeadLink.mode === "linked" ? translate("Existing lead linked from the Deal Engine", "عميل محتمل موجود رُبط من محرك الصفقات") : translate("Created from the Deal Engine", "أُنشئ من محرك الصفقات")} - ${project.crmLeadLink.byName || ""} ${dayjs(project.crmLeadLink.at).format("DD MMM YYYY HH:mm")}`}
          />
        )}
        <Row label={translate("Deal #", "رقم الصفقة")} value={project.dealNumber} />
        <Row label={translate("Proposal # (next)", "رقم العرض (التالي)")} value={project.proposalNumber} />
        <Row label={translate("ERP project # (proposed)", "رقم مشروع ERP (مقترح)")} value={project.proposedErpProjectNumber} />
        <Row label={translate("ERP project # (actual)", "رقم مشروع ERP (فعلي)")} value={project.erpProjectNumber || translate("Assigned when the ERP project is created", "يُحدد عند إنشاء مشروع ERP")} />
        <Row
          label={translate("Outcome", "النتيجة")}
          value={
            <Badge color={project.outcome === "Won" ? "teal" : project.outcome === "Lost" ? "red" : "gray"} variant="light">
              {project.outcome || "Open"}
              {project.lostReason ? ` - ${project.lostReason}` : ""}
            </Badge>
          }
        />
        {project.crmLead && (
          <Row
            label={translate("CRM sync", "مزامنة CRM")}
            value={
              <span>
                <Badge color={project.crmSync?.status === "failed" ? "red" : "teal"} variant="light">
                  {project.crmSync?.status || "-"}
                </Badge>
                {project.crmSync?.lastSyncAt && <span className="ms-2 text-xs text-gray-500">{dayjs(project.crmSync.lastSyncAt).format("DD MMM HH:mm")}</span>}
                {project.crmSync?.lastError && <span className="block text-xs text-red-600">{project.crmSync.lastError}</span>}
              </span>
            }
          />
        )}
        {(project.estimatedValueEgp != null || (isPv && project.estimatedKwp != null)) && (
          <Row
            label={translate("Lead estimate", "تقدير العميل")}
            value={[isPv && project.estimatedKwp != null ? `${project.estimatedKwp} kWp` : null, project.estimatedValueEgp != null ? formatAmount(project.estimatedValueEgp, "EGP") : null].filter(Boolean).join(" - ")}
          />
        )}
        {/* Developer Note Rev 01, L5: the lead's estimate next to the design kWp; flagged above a 30% gap. */}
        {isPv && <CapacityCheckRow estimatedKwp={project.capacityCheck?.estimatedKwp ?? project.estimatedKwp ?? null} designKwp={revision?.capacity?.designKwp ?? project.capacityCheck?.designKwp ?? null} estimateSource={project.capacityCheck?.estimateSource ?? null} />}
        {project.leadSource && <Row label={translate("Lead source", "مصدر العميل")} value={[project.leadSource, project.leadCampaign].filter(Boolean).join(" - ")} />}
      </SectionCard>

      <SectionCard title={translate("Current Revision", "النسخة الحالية")}>
        {!revision ? (
          <div className="flex flex-col items-start gap-2">
            <p className="text-sm text-gray-500">{translate("No engineering and no BOQ yet.", "لا توجد هندسة ولا جدول كميات بعد.")}</p>
            <div className="flex flex-wrap gap-2">
              {onAddEngineering && (
                <Button size="xs" color="teal" onClick={onAddEngineering} data-testid="overview-add-engineering">
                  {translate("Add engineering", "إضافة الهندسة")}
                </Button>
              )}
              {onOpenBoq && (
                <Button size="xs" variant="light" onClick={onOpenBoq}>
                  {translate("Add BOQ line", "إضافة بند")}
                </Button>
              )}
            </div>
          </div>
        ) : (
          <>
            <Row
              label={translate("Revision", "النسخة")}
              value={
                <span>
                  #{revision.revisionNumber}{" "}
                  <Badge color={revision.status === "Draft" ? "orange" : "teal"} variant="light">
                    {revision.status === "Draft" ? translate("Draft - recalculate", "مسودة - أعد الحساب") : hasNoEngineering(revision) ? translate("Typed BOQ", "جدول يدوي") : translate("Calculated", "محسوبة")}
                  </Badge>
                </span>
              }
            />
            {showMoney && (
              <>
            <Row label={translate("BOQ Total (COGS)", "إجمالي جدول الكميات (التكلفة)")} value={amount(revision.boqTotal)} />
            <Row label={translate("Net Price (excl. VAT)", "السعر الصافي (قبل الضريبة)")} value={amount(revision.pricing?.netExclVat)} />
            <Row label={translate("Final Price (incl. VAT)", "السعر النهائي (شامل الضريبة)")} value={amount(revision.pricing?.grossInclVat)} />
            {!isPv && priced && (unitPriceRows(project, revision, categories) || []).map((u) => <Row key={u.key} label={translate(u.en, u.ar)} value={formatAmount(Math.round(u.value * 100) / 100, project.currency)} />)}
            {isPv && priced && <Row
              label={
                perKwpBasis(revision) === "installed"
                  ? translate("Price per installed kWp (excl. VAT) - calculated before 12 Nov 2026", "السعر لكل كيلوواط مركب (قبل الضريبة) - حُسب قبل 12 نوفمبر 2026")
                  : translate("Price per design kWp (excl. VAT)", "السعر لكل كيلوواط تصميمي (قبل الضريبة)")
              }
              value={revision.pricing?.perKwpExclVat != null ? `${formatAmount(revision.pricing.perKwpExclVat, project.currency)}${revision.pricing.designKwp ? ` / ${revision.pricing.designKwp} kWp` : ""}` : "-"}
            />}
              </>
            )}
            {!hasNoEngineering(revision) && <Row label={translate("Rule version", "إصدار القواعد")} value={ruleVersionLabel(revision)} />}
            {showMoney && revision.priceChangedSinceCalculation && (
              <Row label={translate("Prices", "الأسعار")} value={<Badge color="orange" variant="light" data-testid="overview-price-changed">{translate("Price changed since calculation - recalculate", "تغيّر السعر منذ الحساب - أعد الحساب")}</Badge>} />
            )}
            {showMoney && <Row label={translate("Gross Profit", "الربح الإجمالي")} value={priced && revision.pricing?.grossProfitPct != null ? `${(revision.pricing.grossProfitPct * 100).toFixed(1)}%` : "-"} />}
            <Row label={translate("Release Status", "حالة الإصدار")} value={<Badge color={revision.releaseStatus === "APPROVED FOR ISSUE" ? "teal" : "yellow"} variant="light">{revision.releaseStatus}</Badge>} />
          </>
        )}
      </SectionCard>

      <SectionCard title={translate("Approvals", "الموافقات")}>
        {!revision ? (
          <p className="text-sm text-gray-500">{translate("Approvals start once a revision is calculated.", "تبدأ الموافقات بعد حساب نسخة.")}</p>
        ) : (
          <>
            {stageMetaFor(revision.approvalWorkflow).map((s) => {
              const stage = revision[s.key] as ApprovalStage;
              // The earlier workflow's MD sign-off depended on the deal value; Stage 3 is always required.
              const notRequired = revision.approvalWorkflow === 3 ? s.key === "md" && revision.md?.status === "Pending" && !revision.md?.requiresReapproval && revision.releaseStatus === "APPROVED FOR ISSUE" : revision.approvalWorkflow !== 2 && s.key === "md" && revision.mdRequired === false;
              const name = approverName(stage);
              return (
                <Row
                  key={s.key}
                  label={`${translate(s.title.en, s.title.ar)} (${translate(s.who.en, s.who.ar)})`}
                  value={
                    notRequired ? (
                      <span className="text-xs text-gray-400">{translate("Not required (net at or below EGP 1.5M)", "غير مطلوبة (الصافي حتى 1.5 مليون)")}</span>
                    ) : (
                      <span>
                        <Badge color={statusColor(displayStatus(stage))} variant="light">{displayStatus(stage)}</Badge>
                        {name && <span className="ms-2 text-xs text-gray-500">{name}{stage.decidedAt ? ` - ${dayjs(stage.decidedAt).format("DD MMM YYYY")}` : ""}</span>}
                      </span>
                    )
                  }
                />
              );
            })}
            {revision.waitingOn && <p className="pt-2 text-xs text-gray-500">{translate("Waiting on", "في انتظار")}: {revision.waitingOn}</p>}
          </>
        )}
      </SectionCard>

      {project.startedBasic && <ProjectFilesCard projectId={project._id} readOnly={project.archived} />}

      {/* Region Management (18 Dec 2026): the saved project history, region changes flagged as pricing-impacting. */}
      <div className="lg:col-span-2">
        <ProjectHistoryCard history={project.editHistory || []} showMoney={showMoney} showCosts={showCosts} />
      </div>
    </div>
  );
}

/** Developer Note Rev 01, L5: "Estimate 50 kWp | Design 80 kWp | +60%" - red above a 30% gap either way. */
export function CapacityCheckRow({ estimatedKwp, designKwp, estimateSource = null }: { estimatedKwp: number | null; designKwp: number | null; estimateSource?: "project" | "lead" | null }) {
  const { translate } = useLanguage();
  // L5 (client retest 18 Dec 2026): always shown - a missing figure is said, never hidden.
  if (!(Number(estimatedKwp) > 0) || !(Number(designKwp) > 0)) {
    return (
      <div className="flex justify-between gap-3 border-b border-gray-50 py-1.5 text-sm">
        <span className="text-gray-500">{translate("Estimate vs design", "التقدير مقابل التصميم")}</span>
        <span data-testid="capacity-check" className="text-end text-gray-500">
          {translate("Estimate", "التقدير")} {Number(estimatedKwp) > 0 ? `${estimatedKwp} kWp` : translate("not entered on the CRM lead", "غير مُدخل في العميل المحتمل")} | {translate("Design", "التصميم")}{" "}
          {Number(designKwp) > 0 ? `${designKwp} kWp` : translate("not calculated yet", "لم يُحسب بعد")}
        </span>
      </div>
    );
  }
  const gap = capacityGap(Number(estimatedKwp), Number(designKwp));
  return (
    <div className="flex justify-between gap-3 border-b border-gray-50 py-1.5 text-sm">
      <span className="text-gray-500">
        {translate("Estimate vs design", "التقدير مقابل التصميم")}
        {estimateSource === "lead" && <span className="ms-1 text-xs">({translate("estimate from the CRM lead", "التقدير من العميل المحتمل")})</span>}
      </span>
      <span data-testid="capacity-check" className={`text-end font-medium ${gap.flag ? "text-red-600" : "text-gray-800"}`}>
        {translate("Estimate", "التقدير")} {estimatedKwp} kWp | {translate("Design", "التصميم")} {designKwp} kWp | {gap.gapPct >= 0 ? "+" : ""}
        {Math.round(gap.gapPct * 1000) / 10}%
        {gap.flag && <span className="ms-1">{translate("- gap above 30%, check the estimate or the design", "- فرق أكبر من 30%، راجع التقدير أو التصميم")}</span>}
      </span>
    </div>
  );
}

/** Same rule as backend utils/commercial/capacityGap.js: (design - estimate) / estimate, flagged above 30%. */
export function capacityGap(estimatedKwp: number, designKwp: number) {
  const gapPct = (designKwp - estimatedKwp) / estimatedKwp;
  return { gapPct, flag: Math.abs(gapPct) > 0.3 + 1e-9 };
}

/**
 * L5 (client retest 18 Dec 2026): a visible warning on the project, above the tabs, when the design
 * of any option is more than 30% away from the CRM lead's estimate (saved data; it follows every
 * recalculation because the project is reloaded).
 */
export function CapacityGapBanner({ check }: { check: CommercialProject["capacityCheck"] }) {
  const { translate } = useLanguage();
  if (!check || !(check.flag || check.anyFlag)) return null;
  const rows = check.options && check.options.length ? check.options.filter((o) => o.flag) : [{ key: "", name: "", ...check }];
  return (
    <div className="mb-3 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700" data-testid="capacity-gap-banner">
      <strong>{translate("Capacity gap above 30%", "فرق القدرة أكبر من 30%")}: </strong>
      {rows.map((o, i) => (
        <span key={o.key || i}>
          {i > 0 ? "; " : ""}
          {o.key ? `${translate("Option", "الخيار")} ${o.key}: ` : ""}
          {translate("estimate", "التقدير")} {o.estimatedKwp} kWp, {translate("design", "التصميم")} {o.designKwp} kWp ({(o.gapPct ?? 0) >= 0 ? "+" : ""}
          {Math.round((o.gapPct ?? 0) * 1000) / 10}%)
        </span>
      ))}
      . {translate("Check the estimate on the CRM lead or the design.", "راجع التقدير في العميل المحتمل أو التصميم.")}
    </div>
  );
}
