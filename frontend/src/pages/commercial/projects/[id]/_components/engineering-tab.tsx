import { useState } from "react";
import { Button } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { useSystemAccess } from "@/context/SystemAccessContext";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import { CategoryDetail, CommercialProject, CommercialRevision, CommercialRole, ExtraScopeKey } from "@/types/commercial";
import EmptySection from "@/components/ui/sections/empty";
import { canEdit, canEditCosts, canView, projectTabAccess } from "../../../_shared/dealEnginePermissions";
import { findCategory } from "../../../_shared/categories";
import { categoryLabel } from "../../../_shared/categoryLabel";
import { hasNoEngineering } from "../../../_shared/engineeringStatus";
import { ClashProvider } from "../../../_shared/useClashDecisions";
import OnGridForm from "./on-grid-form";
import OffGridForm from "./off-grid-form";
import PumpingForm from "./pumping-form";
import HybridForm from "./hybrid-form";
import LightingForm from "./lighting-form";
import WaterHeatingForm from "./water-heating-form";
import DesignChecks from "./design-checks";
import BoqAddActions from "./boq-add-actions";

const SCOPES: { key: ExtraScopeKey; category: string; en: string; ar: string }[] = [
  { key: "lighting", category: "Solar Lighting", en: "Add solar lighting", ar: "إضافة الإنارة الشمسية" },
  { key: "water_heating", category: "Solar Water Heating", en: "Add solar water heating", ar: "إضافة تسخين المياه بالشمس" },
];

// Dispatches to the right engineering form for the project's category (its settings name the input
// form). A project opened with basics starts on an empty state until "Add engineering".
export default function EngineeringTab({
  project,
  revision,
  onSaved,
  categories,
  adding = false,
  onAddEngineering,
}: {
  project: CommercialProject;
  revision: CommercialRevision | null;
  onSaved: () => void;
  categories?: CategoryDetail[];
  adding?: boolean;
  onAddEngineering?: () => void;
}) {
  const { translate, language } = useLanguage();
  const { systems } = useSystemAccess();
  const role = systems?.COMMERCIAL?.role as CommercialRole | null | undefined;
  const roles = role ? [role] : [];
  // designChecks has its OWN matrix row (md/technical only - judged QA detail, not needed by
  // Sales/S&C for their commercial work), separate from the engineeringInputDesign/Customer rows
  // that gate this whole tab - a role that can see the tab is NOT automatically allowed this card.
  const showDesignChecks = canView(projectTabAccess(roles, "designChecks"));
  const canEditBoq = canEdit(projectTabAccess(roles, "boqLines"));
  const [opened, setOpened] = useState(false);
  const readOnly = project.archived || project.outcome === "Won" || (!!revision && !revision.isCurrent) || !canEdit(projectTabAccess(roles, "engineeringInputDesign"));
  const inputForm = findCategory(categories, project.category)?.inputForm || "none";
  const locked = project.archived || project.outcome === "Won" || (!!revision && !revision.isCurrent);

  const noEngineering = hasNoEngineering(revision);
  const startedBasic = !!(project.state?.basic || project.startedBasic || revision?.engineeringMode === "basic");
  const addActions = canEditBoq && !locked && (
    <BoqAddActions project={project} revision={revision} categories={categories} canTypeCost={canEditCosts(roles)} onSaved={onSaved} />
  );

  if (inputForm === "none" || (noEngineering && startedBasic && !adding && !opened && !revision?.extraScopes?.length)) {
    return (
      <EmptySection
        message={
          inputForm === "none"
            ? translate("This category has no engineering calculation - add the BOQ lines by hand.", "لا يوجد حساب هندسي لهذه الفئة - أضف بنود جدول الكميات يدوياً.")
            : translate("No engineering yet. The BOQ can be priced by hand in the meantime.", "لا توجد هندسة بعد. يمكن تسعير جدول الكميات يدوياً في الأثناء.")
        }
      >
        <div className="flex flex-wrap justify-center gap-2" data-testid="engineering-empty">
          {inputForm !== "none" && !readOnly && (
            <Button size="xs" color="teal" onClick={() => (setOpened(true), onAddEngineering?.())} data-testid="add-engineering">
              {translate("Add engineering", "إضافة الهندسة")}
            </Button>
          )}
          {addActions}
        </div>
      </EmptySection>
    );
  }

  // The PV forms create the first engineering revision, not a recalculation, on a basic one (B-18).
  const pvRevision = revision?.engineeringMode === "basic" ? null : revision;
  const common = { project, revision, onSaved, readOnly };
  const form =
    inputForm === "on_grid" ? (
      <div className="flex flex-col gap-4">
        {showDesignChecks && <DesignChecks revision={pvRevision} />}
        <OnGridForm project={project} revision={pvRevision} onSaved={onSaved} />
      </div>
    ) : inputForm === "off_grid" ? (
      <OffGridForm project={project} revision={pvRevision} onSaved={onSaved} />
    ) : inputForm === "hybrid" ? (
      <HybridForm project={project} revision={pvRevision} onSaved={onSaved} />
    ) : inputForm === "pumping" ? (
      <PumpingForm project={project} revision={pvRevision} onSaved={onSaved} />
    ) : inputForm === "lighting" ? (
      <LightingForm {...common} />
    ) : (
      <WaterHeatingForm {...common} />
    );

  return (
    <ClashProvider project={project} revision={revision}>
      <div className="flex flex-col gap-4">
        {form}
        {findCategory(categories, project.category)?.isPv && <ExtraScopes {...common} categories={categories} language={language} />}
      </div>
    </ClashProvider>
  );
}

/** C-04: lighting or water heating inside a PV project - its own inputs, BOQ block and subtotal. */
function ExtraScopes({
  project,
  revision,
  onSaved,
  readOnly,
  categories,
  language,
}: {
  project: CommercialProject;
  revision: CommercialRevision | null;
  onSaved: () => void;
  readOnly: boolean;
  categories?: CategoryDetail[];
  language: ReturnType<typeof useLanguage>["language"];
}) {
  const { translate } = useLanguage();
  const { privateRequest, loading, setLoading, error, setError } = useDataHandler<null>({ initialData: null });
  const [adding, setAdding] = useState<ExtraScopeKey[]>([]);
  const saved = (revision?.extraScopes || []).map((s) => s.key);
  const shown = SCOPES.filter((s) => saved.includes(s.key) || adding.includes(s.key));
  const free = SCOPES.filter((s) => !shown.includes(s));

  function remove(key: ExtraScopeKey, label: string) {
    if (!window.confirm(translate(`Remove the ${label} scope and its BOQ lines?`, `حذف نطاق ${label} وبنود جدول الكميات الخاصة به؟`))) return;
    if (!saved.includes(key)) return setAdding((a) => a.filter((k) => k !== key));
    handleRequest(language, setLoading, setError, async () => {
      await privateRequest({ url: `commercial/revisions/${revision!._id}/scopes/${key}`, method: "DELETE", language });
      setAdding((a) => a.filter((k) => k !== key));
      onSaved();
    });
  }

  if (readOnly && !shown.length) return null;
  return (
    <div className="flex flex-col gap-4" data-testid="extra-scopes">
      {shown.map((s) => {
        const label = categoryLabel(translate, categories)(s.category);
        const Form = s.key === "lighting" ? LightingForm : WaterHeatingForm;
        return (
          <div key={s.key} className="flex flex-col gap-3 border-t border-gray-200 pt-3" data-testid={`scope-${s.key}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-semibold">{label}</h3>
              {!readOnly && (
                <Button size="xs" variant="subtle" color="red" loading={loading} onClick={() => remove(s.key, label)} data-testid={`scope-remove-${s.key}`}>
                  {translate("Remove scope", "حذف النطاق")}
                </Button>
              )}
            </div>
            <Form project={project} revision={revision} scopeKey={s.key as "lighting"} readOnly={readOnly} onSaved={onSaved} />
          </div>
        );
      })}
      {error && <p className="text-sm text-red-600">{error}</p>}
      {!readOnly && free.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {free.map((s) => (
            <Button key={s.key} size="xs" variant="light" color="teal" disabled={!revision} onClick={() => setAdding((a) => [...a, s.key])} data-testid={`scope-add-${s.key}`}>
              {translate(s.en, s.ar)}
            </Button>
          ))}
          {!revision && <span className="text-xs text-gray-500">{translate("Calculate the PV design or add a BOQ line first.", "احسب تصميم الطاقة الشمسية أو أضف بنداً أولاً.")}</span>}
        </div>
      )}
    </div>
  );
}
