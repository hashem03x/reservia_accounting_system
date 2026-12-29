import { useEffect, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { Alert, Badge, Button, Group, SegmentedControl, Tabs, Text } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { useSystemAccess } from "@/context/SystemAccessContext";
import useDocumentTitle from "@/hooks/useDocumentTitle";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import { notifyError } from "@/utils/helpers/notifiers";
import errorMessage from "@/utils/helpers/error-message";
import AdminLayoutBox from "@/components/ui/admin-layout-box";
import LoadingSection from "@/components/ui/sections/loading";
import ErrorSection from "@/components/ui/sections/error";
import { outlineIcons } from "@/components/icons";
import { CommercialProject, CommercialRevision, CommercialRole } from "@/types/commercial";
import { categoryLabel } from "../../_shared/categoryLabel";
import { isPvCategory } from "../../_shared/categories";
import useFormOptions from "../../_shared/useFormOptions";
import { hasNoEngineering } from "../../_shared/engineeringStatus";
import EmptySection from "@/components/ui/sections/empty";
import ProjectStatusBar from "./_components/project-status-bar";
import BoqAddActions from "./_components/boq-add-actions";
import { canView, canEdit, canEditFully, canEditCosts, widestLevel, PROJECT_TAB_MATRIX } from "../../_shared/dealEnginePermissions";
import EngineeringTab from "./_components/engineering-tab";
import BoqTab from "./_components/boq-tab";
import FeasibilityTab from "./_components/feasibility-tab";
import ApprovalsTab from "./_components/approvals-tab";
import ProposalTab from "./_components/proposal-tab";
import OverviewTab, { CapacityGapBanner } from "./_components/overview-tab";
import CreateProjectModal from "../_components/create-project-modal";
import ProjectLifecycleActions, { ArchivedBanner } from "./_components/project-lifecycle-actions";
import PricingTab from "./_components/pricing-tab";
import { PricingConfigView } from "../../pricing-config";
import OptionSwitcher from "./_components/option-switcher";
import { OmContractsPanel } from "./_components/om-project-panels";
import { OptionViewContext } from "../../_shared/optionView";

// Developer Note Rev 01, P2: the tabs that read/write ONE option (the rest - Overview, Approvals,
// Proposal - work on the whole option set).
const OPTION_SCOPED_TABS = ["engineering", "boq", "pricing", "pricing-config", "feasibility"];

export type RevisionLoaded = CommercialRevision | null;

export default function CommercialProjectDetail() {
  const { id } = useParams<{ id: string }>();
  const { translate, language } = useLanguage();
  const { systems } = useSystemAccess();
  const roles = systems?.COMMERCIAL?.role ? [systems.COMMERCIAL.role as CommercialRole] : [];
  const { categories, boqUnits } = useFormOptions();
  const catLabel = categoryLabel(translate, categories);
  // ?tab=approvals (the Approval Tasks page opens a deal straight on its Approvals tab).
  const [searchParams, setSearchParams] = useSearchParams();
  // The URL holds the open tab, so a notification link also switches it on a deal that is already open.
  const tab = searchParams.get("tab") || "overview";
  function setTab(value: string | null) {
    const next = new URLSearchParams(searchParams);
    next.set("tab", value || "overview");
    setSearchParams(next, { replace: true });
  }
  const [editOpen, setEditOpen] = useState(false);
  // B-16: "Add engineering" was chosen (from the BOQ or Overview tab) on a project without engineering.
  const [addingEngineering, setAddingEngineering] = useState(false);

  // R2-R4/R12: mirrors the backend's own tab matrix - a role that cannot see a tab here could not
  // get its data from the API either (dealEnginePermissions.js on the backend is what actually
  // enforces this; this is the UI reflecting it, never the other way around).
  const showEngineering = canView(widestLevel(PROJECT_TAB_MATRIX.engineeringInputDesign, roles)) || canView(widestLevel(PROJECT_TAB_MATRIX.engineeringInputCustomer, roles));
  const showBoq = canView(widestLevel(PROJECT_TAB_MATRIX.boqLines, roles));
  // Part A3 (30 Nov 2026): no Pricing tab - category addition and discount are set on each BOQ line and
  // the price summary is at the bottom of the BOQ tab (selling roles only).
  const showFeasibility = canView(widestLevel(PROJECT_TAB_MATRIX.feasibility, roles));
  const showApprovals = canView(widestLevel(PROJECT_TAB_MATRIX.approvalsStage1, roles)) || canView(widestLevel(PROJECT_TAB_MATRIX.approvalsStage2, roles));
  const showProposal = canView(widestLevel(PROJECT_TAB_MATRIX.proposal, roles));
  // 2 Dec 2026: the BOQ Pricing tab (full breakdown incl. markup, GP and margins) - the MD only; the API
  // (revisions/:id/pricing-breakdown) refuses everyone else.
  const showPricing = roles.includes("md");
  // 2 Dec 2026: the project-level Pricing Config tab (this project's own pricing configuration) - the
  // same MD-only gate as the global Pricing Configuration page; the API refuses everyone else.
  const showPricingConfig = roles.includes("md");

  const { privateRequest, loading, setLoading, error, setError, data: project, setData: setProject } = useDataHandler<CommercialProject | null>({
    initialData: null,
    initialLoading: true,
  });
  const [revision, setRevision] = useState<RevisionLoaded>(null);
  // Developer Note Rev 01, P2: the option being edited (?option=B keeps it across reloads / links).
  // null = the option the server shows by default (the accepted option, else A).
  const [optionKey, setOptionKey] = useState<string | null>(searchParams.get("option"));

  /** An option set's revision is re-read through the revisions API, which shows the chosen option and adds per-option capacity / tier. */
  async function loadOptionView(current: CommercialRevision | null, key: string | null) {
    if (!current || !current.options || current.options.length <= 1) return current;
    const res = await privateRequest({ url: `commercial/revisions/${current._id}`, params: key ? { option: key } : {}, language });
    return res.data as CommercialRevision;
  }

  function reload(key: string | null = optionKey) {
    handleRequest(language, setLoading, setError, async () => {
      const res = await privateRequest({ url: `commercial/projects/${id}`, language });
      const p = res.data as CommercialProject;
      const viewed = await loadOptionView((p.currentRevision as CommercialRevision) || null, key);
      setProject(p);
      setRevision(viewed);
      // The option asked for may no longer exist (removed) - follow what the server actually shows.
      if (key && viewed?.viewOptionKey && viewed.viewOptionKey !== key) setOptionKey(viewed.viewOptionKey);
    });
  }

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const [switching, setSwitching] = useState(false);
  /** Switch the option being edited - only the revision is re-read (no full-page reload). */
  async function selectOption(key: string) {
    if (!revision || key === (optionKey || revision.viewOptionKey)) return;
    setOptionKey(key);
    const next = new URLSearchParams(searchParams);
    next.set("option", key);
    setSearchParams(next, { replace: true });
    setSwitching(true);
    try {
      setRevision(await loadOptionView(revision, key));
    } catch (e) {
      notifyError({ language, message: errorMessage(e) });
    } finally {
      setSwitching(false);
    }
  }

  useDocumentTitle(`${project?.projectCode || translate("Project", "مشروع")} | Reservia Deal Engine`);

  if (error) {
    return <ErrorSection errorTitle={translate("Error loading the project", "خطأ في تحميل المشروع")} errorMessage={error} button={{ text: translate("Try again", "حاول مرة أخرى"), onClick: () => reload() }} />;
  }
  if (loading || !project) return <LoadingSection className="h-screen" />;

  const isDraft = revision?.status === "Draft";
  const hasOptions = !!revision?.options && revision.options.length > 1;
  const viewKey = hasOptions ? optionKey || revision?.viewOptionKey || revision?.options?.[0]?.key || "A" : null;
  const viewed = hasOptions ? revision?.options?.find((o) => o.key === viewKey) : null;

  const isPv = isPvCategory(project.category, categories);
  const noEngineering = hasNoEngineering(revision);
  const canEditBoq = canEdit(widestLevel(PROJECT_TAB_MATRIX.boqLines, roles)) && !project.archived && project.outcome !== "Won";
  const addEngineering = showEngineering && noEngineering && !project.archived ? () => (setAddingEngineering(true), setTab("engineering")) : undefined;
  const openBoq = showBoq ? () => setTab("boq") : undefined;
  /** The later tabs open without a revision (B-04): a clear message and the way to start, never a zero. */
  const nothingYet = (message: string) => (
    <EmptySection message={message}>
      {openBoq && (
        <Button size="xs" color="teal" onClick={openBoq}>
          {translate("Go to the BOQ", "اذهب إلى جدول الكميات")}
        </Button>
      )}
    </EmptySection>
  );

  return (
    <AdminLayoutBox
      header={{
        title: `${project.projectCode} - ${project.name}`,
        subTitle: `${catLabel(project.category)}${project.subCategory ? ` - ${project.subCategory}` : ""} - ${[project.country, project.region].filter(Boolean).join(", ")}${project.dealNumber ? ` - ${project.dealNumber}` : ""}`,
        backLink: true,
        sideElements: (
          <div className="flex flex-wrap gap-2">
            <Button variant="default" leftSection={<outlineIcons.Edit />} onClick={() => setEditOpen(true)} disabled={project.archived}>
              {translate("Edit Project", "تعديل المشروع")}
            </Button>
            {/* 2 Dec 2026: archive / restore / delete - the MD only (the API enforces it too). */}
            {roles.includes("md") && <ProjectLifecycleActions project={project} onChanged={() => reload()} />}
          </div>
        ),
      }}
    >
      <ArchivedBanner project={project} />
      {isDraft && (
        <Alert color="orange" variant="light" mb="md" title={translate("Revision reset to Draft - recalculation required", "تمت إعادة النسخة إلى مسودة - يلزم إعادة الحساب")}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {revision?.invalidationReason}.{" "}
              {translate(
                "The figures below are from before the change and are not valid for approval or issue until the revision is recalculated.",
                "الأرقام أدناه من قبل التغيير وغير صالحة للموافقة أو الإصدار حتى تتم إعادة حساب النسخة."
              )}
            </span>
            <Button size="xs" color="orange" onClick={() => setTab("engineering")}>
              {translate("Recalculate now", "إعادة الحساب الآن")}
            </Button>
          </div>
        </Alert>
      )}
      {!isDraft && revision?.priceChangedSinceCalculation && (
        // C24 on every tab (not only BOQ): pricing, feasibility and the proposal all read figures that
        // were calculated with prices that have since changed - never silently shown as current.
        <Alert color="orange" variant="light" mb="md" title={translate("Prices changed since the last calculation", "تغيّرت الأسعار منذ آخر حساب")} data-testid="project-price-changed">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {translate("Outdated until recalculated", "قديمة حتى إعادة الحساب")}: {(revision.priceChangedItems || []).join(", ")}
            </span>
            {showBoq && (
              <Button size="xs" color="orange" variant="light" onClick={() => setTab("boq")}>
                {translate("Go to BOQ to recalculate", "اذهب لجدول الكميات لإعادة الحساب")}
              </Button>
            )}
          </div>
        </Alert>
      )}
      <OptionViewContext.Provider value={viewKey}>
      {revision && !project.archived && (
        <OptionSwitcher project={project} revision={revision} canManage={canEditFully(widestLevel(PROJECT_TAB_MATRIX.proposal, roles))} onChanged={() => reload()} viewKey={viewKey} onSelect={selectOption} />
      )}
      {/* Developer Note Rev 01, M5: "Add O&M contract" on a Won project; the project's O&M contracts. */}
      {isPv && <CapacityGapBanner check={project.capacityCheck} />}
      <ProjectStatusBar project={project} revision={revision} categories={categories} onChanged={() => reload()} />
      <OmContractsPanel project={project} canAdd={roles.some((r) => r === "md" || r === "commercial_director" || r === "bdm")} />
      {hasOptions && (
        // P2: A | B | C above the Engineering Input, BOQ, Pricing and Feasibility tabs.
        <Group gap="sm" mb="xs" data-testid="option-pills">
          <Text size="sm" fw={500}>{translate("Option", "الخيار")}</Text>
          <SegmentedControl
            size="xs"
            disabled={switching}
            value={viewKey || undefined}
            onChange={selectOption}
            data={(revision?.options || []).map((o) => ({ value: o.key, label: `${o.key}${o.isRecommended ? " ★" : ""}` }))}
          />
        </Group>
      )}
      <Tabs value={tab} onChange={setTab} keepMounted={false}>
        <Tabs.List>
          <Tabs.Tab value="overview">{translate("Overview", "نظرة عامة")}</Tabs.Tab>
          {showEngineering && <Tabs.Tab value="engineering">{translate("Engineering Input", "المدخلات الفنية")}</Tabs.Tab>}
          {showBoq && <Tabs.Tab value="boq">{translate("BOQ", "جدول الكميات")}</Tabs.Tab>}
          {showPricing && <Tabs.Tab value="pricing" data-testid="tab-pricing">{translate("Pricing", "التسعير")}</Tabs.Tab>}
          {showPricingConfig && <Tabs.Tab value="pricing-config" data-testid="tab-pricing-config">{translate("Pricing Config", "إعدادات التسعير")}</Tabs.Tab>}
          {showFeasibility && isPv && <Tabs.Tab value="feasibility" disabled={noEngineering}>{translate("Feasibility", "الجدوى المالية")}</Tabs.Tab>}
          {showApprovals && <Tabs.Tab value="approvals">{translate("Approvals", "الموافقات")}</Tabs.Tab>}
          {showProposal && <Tabs.Tab value="proposal">{translate("Proposal", "العرض")}</Tabs.Tab>}
        </Tabs.List>
        {hasOptions && viewed && tab && OPTION_SCOPED_TABS.includes(tab) && (
          // P2: on every option tab - saves, recalculations and overrides apply to this option only.
          <Alert color="blue" variant="light" mt="sm" py={6} data-testid="editing-option-label">
            <Group gap={6}>
              <Badge variant="filled">{translate(`Editing option ${viewed.key}`, `تعديل الخيار ${viewed.key}`)}</Badge>
              <Text size="sm">
                {viewed.name}
                {viewed.isRecommended ? ` (${translate("Recommended", "موصى به")})` : ""} -{" "}
                {translate("saves, recalculations and overrides apply to this option only.", "الحفظ وإعادة الحساب والتعديلات تنطبق على هذا الخيار فقط.")}
              </Text>
            </Group>
          </Alert>
        )}

        <Tabs.Panel value="overview" pt="md"><OverviewTab project={project} revision={revision} categories={categories} onChanged={() => reload()} onEdit={() => setEditOpen(true)} onOpenBoq={canEditBoq ? openBoq : undefined} onAddEngineering={addEngineering} /></Tabs.Panel>
        {showEngineering && <Tabs.Panel value="engineering" pt="md"><EngineeringTab project={project} revision={revision} categories={categories} adding={addingEngineering} onSaved={() => reload()} /></Tabs.Panel>}
        {showBoq && (
          <Tabs.Panel value="boq" pt="md">
            {revision ? (
              <BoqTab project={project} revision={revision} onChanged={() => reload()} onAddEngineering={addEngineering} />
            ) : (
              <EmptySection message={translate("No BOQ lines yet.", "لا توجد بنود بعد.")}>
                <div className="flex flex-wrap justify-center gap-2" data-testid="boq-empty">
                  {addEngineering && (
                    <Button size="xs" color="teal" onClick={addEngineering} data-testid="boq-add-engineering">
                      {translate("Add engineering", "إضافة الهندسة")}
                    </Button>
                  )}
                  {canEditBoq && <BoqAddActions project={project} revision={null} categories={categories} units={boqUnits} canTypeCost={canEditCosts(roles)} onSaved={() => reload()} />}
                </div>
              </EmptySection>
            )}
          </Tabs.Panel>
        )}
        {showPricing && <Tabs.Panel value="pricing" pt="md">{revision ? <PricingTab project={project} revision={revision} onChanged={() => reload()} /> : nothingYet(translate("Nothing to price yet - add BOQ lines first.", "لا يوجد ما يُسعّر بعد - أضف البنود أولاً."))}</Tabs.Panel>}
        {showPricingConfig && (
          <Tabs.Panel value="pricing-config" pt="md">
            <PricingConfigView project={{ id: project._id, revision: revision ? { _id: revision._id, engineeringInput: revision.engineeringInput as Record<string, unknown> | null } : null, onRepriced: () => reload() }} />
          </Tabs.Panel>
        )}
        {showFeasibility && isPv && <Tabs.Panel value="feasibility" pt="md">{revision && <FeasibilityTab project={project} revision={revision} />}</Tabs.Panel>}
        {showApprovals && <Tabs.Panel value="approvals" pt="md">{revision ? <ApprovalsTab project={project} revision={revision} onChanged={() => reload()} /> : nothingYet(translate("Approvals start once the BOQ has lines.", "تبدأ الموافقات بعد إضافة بنود جدول الكميات."))}</Tabs.Panel>}
        {showProposal && <Tabs.Panel value="proposal" pt="md">{revision ? <ProposalTab project={project} revision={revision} /> : nothingYet(translate("Nothing to propose yet - add BOQ lines first.", "لا يوجد ما يُعرض بعد - أضف البنود أولاً."))}</Tabs.Panel>}
      </Tabs>
      </OptionViewContext.Provider>

      <CreateProjectModal opened={editOpen} project={project} onClose={() => setEditOpen(false)} onSaved={() => reload()} />
    </AdminLayoutBox>
  );
}
