import { ReactNode, useEffect, useState } from "react";
import dayjs from "dayjs";
import errorMessage from "@/utils/helpers/error-message";
import { notifyError, notifySuccess } from "@/utils/helpers/notifiers";
import { Alert, Badge, Button, Modal, NumberInput, Select, Switch, Table, Textarea } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import useDocumentTitle from "@/hooks/useDocumentTitle";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import AdminLayoutBox from "@/components/ui/admin-layout-box";
import LoadingSection from "@/components/ui/sections/loading";
import ErrorSection from "@/components/ui/sections/error";
import SectionCard from "@/components/ui/section-card";
import PersonalLimits from "./_components/personal-limits";
import { CogsAccountOption, ErpCostAccountCodes, PricingConfig, PricingLevers } from "@/types/commercial";
import PctInput, { toPct } from "../_shared/PctInput";
import { ConfigScopeProvider, ScopeMark, ScopeOverride, ScopeSection } from "./config-scope";

// Nullable Sales-limits fields (R6/R7) - "" means "not set" (never 0, which is a real, different
// value from "no limit configured"). Mirrors toPct's fraction<->percent convention.
type NullablePct = number | "";
const toPctOrUnset = (fraction: number | null | undefined): NullablePct => (fraction == null ? "" : toPct(fraction));
const fromPctOrUnset = (pct: NullablePct): number | null => (pct === "" ? null : pct / 100);
import EngineSettingsCard from "./engine-settings-card";
import OmPolicyCard, { OmPolicySettings } from "./om-policy-card";
import OptionTemplatesCard, { OptionTemplatesSettings } from "./option-templates-card";
import RatesMatrixCard from "./rates-matrix-card";
import RegionsYieldCard from "./regions-yield-card";
import ProposalTextCard, { ProposalSettings } from "./proposal-text-card";
import ScopeSettingsCard, { ScopeSettings } from "./scope-settings-card";
import ServiceRatesCard from "./service-rates-card";
import CategoriesCard from "./categories-card";

const ERP_COST_LEVERS: { key: keyof ErpCostAccountCodes; en: string; ar: string }[] = [
  { key: "overhead", en: "Overhead", ar: "المصروفات العامة" },
  { key: "contingency", en: "Contingency", ar: "الاحتياطي" },
  { key: "salesBonus", en: "Sales bonus", ar: "مكافأة المبيعات" },
  { key: "engineeringIncentive", en: "Engineering incentive", ar: "حافز الهندسة" },
];

// Config v13 ("GP, Bonus and EBITDA Pricing"): overhead, contingency and profit are a % of COGS; the
// sales bonus and the engineering incentive a % of GP (net - COGS) - of the markup pool on a record
// still on the v12 method; category addition and discount a % of each line's cost.
const LEVERS: { key: keyof PricingLevers; en: string; ar: string; hint: string; gpHint?: string }[] = [
  { key: "overheadPct", en: "Overhead", ar: "المصروفات العامة", hint: "% of COGS" },
  { key: "contingencyPct", en: "Contingency", ar: "الاحتياطي", hint: "% of COGS" },
  { key: "profitPct", en: "Profit", ar: "الربح", hint: "% of COGS" },
  { key: "salesBonusPct", en: "Sales bonus", ar: "مكافأة المبيعات", hint: "% of the markup pool (v12 method)", gpHint: "% of GP (net - COGS)" },
  { key: "engineeringIncentivePct", en: "Engineering incentive", ar: "حافز الهندسة", hint: "% of the markup pool (v12 method)", gpHint: "% of GP (net - COGS)" },
  { key: "categoryAdditionPct", en: "Category addition", ar: "إضافة الفئة", hint: "% of the line cost (default per line)" },
  { key: "discountPct", en: "Customer discount", ar: "خصم العميل", hint: "% of the NET line cost (after the supplier discount below)" },
  // 4 Dec 2026 ("Supplier Discount & Net COGS Pricing") - negotiated with the supplier, SEPARATE
  // from the customer discount above: reduces COGS first (N = list cost x (1 - this %)); category
  // addition, customer discount and markup are then all taken on N, never on the list cost.
  { key: "supplierDiscountPct", en: "Supplier discount", ar: "خصم المورد", hint: "% of the list cost - reduces COGS first, before anything else" },
];

type AuditRow = {
  _id: string; version: number;
  before: { levers?: PricingLevers; vatPctByCountry?: Record<string, number>; overrides?: { key: string; value: unknown }[] } | null;
  after: { levers?: PricingLevers; vatPctByCountry?: Record<string, number>; overrides?: { key: string; value: unknown }[]; changed?: string[]; reset?: string[] | "all" };
  note: string; changedByName: string | null; createdAt: string;
};

/** The project-scope extras GET commercial/projects/:id/pricing-config returns on top of the configuration. */
type ScopedConfig = PricingConfig & {
  scopes?: ScopeSettings;
  overrides?: ScopeOverride[];
  project?: { id: string; projectCode: string; dealNumber: string | null; name: string; category: string; archived: boolean };
  scope?: { projectVersion: number; updatedAt: string | null; updatedByName: string | null };
  globalVersion?: number;
};

/** One setting with its project-scope mark under it (nothing extra on the global page). */
function Field({ path, label, children }: { path: string; label?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      {children}
      <ScopeMark path={path} label={label} />
    </div>
  );
}

export type ProjectScope = {
  id: string;
  /** The project's current revision - for "Re-price the current revision with this configuration". */
  revision?: { _id: string; engineeringInput?: Record<string, unknown> | null } | null;
  onRepriced?: () => void;
};

/**
 * The Pricing Configuration - global (the default page) or, with `project`, ONE project's own
 * configuration: the same fields and cards, saved against that project only (backend
 * pricingConfigService.updateProjectConfig); each setting shows whether it is the project's value or
 * inherited from the global configuration, with a reset to the global default.
 */
export function PricingConfigView({ project }: { project?: ProjectScope }) {
  const { translate, language } = useLanguage();
  const base = project ? `commercial/projects/${project.id}/pricing-config` : "commercial/pricing-config";

  const { privateRequest, loading, setLoading, error, setError, data: config, setData: setConfig } = useDataHandler<ScopedConfig | null>({ initialData: null, initialLoading: true });
  const [levers, setLevers] = useState<Record<keyof PricingLevers, number> | null>(null);
  const [vatEgypt, setVatEgypt] = useState(14);
  const [vatKsa, setVatKsa] = useState(15);
  const [discountAuthority, setDiscountAuthority] = useState(5);
  const [categoryAdditionDefault, setCategoryAdditionDefault] = useState(19);
  const [categoryAdditionMin, setCategoryAdditionMin] = useState<NullablePct>("");
  const [categoryAdditionMax, setCategoryAdditionMax] = useState<NullablePct>("");
  const [discountMax, setDiscountMax] = useState(5);
  const [concessionCeiling, setConcessionCeiling] = useState<NullablePct>("");
  const [gpFloor, setGpFloor] = useState(15);
  const [requireMdApproval, setRequireMdApproval] = useState(false);
  const [erpCostAccountCodes, setErpCostAccountCodes] = useState<ErpCostAccountCodes>({ overhead: null, contingency: null, salesBonus: null, engineeringIncentive: null });
  const [cogsAccounts, setCogsAccounts] = useState<CogsAccountOption[]>([]);
  const [note, setNote] = useState("");
  const [history, setHistory] = useState<AuditRow[]>([]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [saved, setSaved] = useState("");
  const [resetAllOpen, setResetAllOpen] = useState(false);
  const [resetNote, setResetNote] = useState("");
  const [resetting, setResetting] = useState(false);
  const [repriceOpen, setRepriceOpen] = useState(false);
  const [repricing, setRepricing] = useState(false);
  // "Resulting GP % with no category addition or discount" - computed by the backend pricing service
  // (POST commercial/pricing-config/preview) for the values being edited; never a formula here.
  const [preview, setPreview] = useState<{ markupMultiplier: number | null; resultingGpPct: number | null; error: string | null } | null>(null);
  const [adoptGp, setAdoptGp] = useState(false);

  function load() {
    handleRequest(language, setLoading, setError, async () => {
      const [res, hist] = await Promise.all([privateRequest({ url: base, language }), privateRequest({ url: `${base}/history`, language })]);
      const c = res.data as ScopedConfig;
      setConfig(c);
      setLevers(Object.fromEntries(LEVERS.map((l) => [l.key, toPct(c.levers[l.key])])) as Record<keyof PricingLevers, number>);
      setVatEgypt(toPct(c.vatPctByCountry.Egypt ?? 0.14));
      setVatKsa(toPct(c.vatPctByCountry["Saudi Arabia"] ?? 0.15));
      setDiscountAuthority(toPct(c.discountAuthorityPct ?? 0.05));
      setCategoryAdditionDefault(toPct(c.salesLimits?.categoryAdditionDefaultPct ?? 0.19));
      setCategoryAdditionMin(toPctOrUnset(c.salesLimits?.categoryAdditionMinPct));
      setCategoryAdditionMax(toPctOrUnset(c.salesLimits?.categoryAdditionMaxPct));
      setDiscountMax(toPct(c.salesLimits?.discountMaxPct ?? 0.05));
      setConcessionCeiling(toPctOrUnset(c.salesLimits?.concessionCeilingPct));
      setGpFloor(toPct(c.salesLimits?.gpFloorPct ?? 0.15));
      setRequireMdApproval(!!c.requireMdApprovalForPolicyChange);
      setErpCostAccountCodes(c.erpCostAccountCodes || { overhead: null, contingency: null, salesBonus: null, engineeringIncentive: null });
      setHistory(hist.data as AuditRow[]);
      // Only a configuration manager may even call this (same gate as the Save button below) - a
      // read-only viewer never needs the picker, so this is skipped rather than failing with a 403.
      if (c.canManage) {
        const cogs = await privateRequest({ url: "commercial/pricing-config/cogs-accounts", language });
        setCogsAccounts(cogs.data as CogsAccountOption[]);
      }
    });
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base]);

  const method = adoptGp ? "gp" : config?.pricingMethod || "pool";
  useEffect(() => {
    if (!levers) return undefined;
    const t = setTimeout(() => {
      privateRequest({ url: "commercial/pricing-config/preview", method: "POST", data: { levers: Object.fromEntries(LEVERS.map((l) => [l.key, levers[l.key] / 100])), pricingMethod: method }, language })
        .then((res) => setPreview(res.data as { markupMultiplier: number | null; resultingGpPct: number | null; error: string | null }))
        .catch(() => setPreview(null));
    }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [levers, method]);

  async function save() {
    if (!levers) return;
    setSaving(true);
    setSaveError("");
    setSaved("");
    try {
      await privateRequest({
        url: base,
        method: "PUT",
        data: {
          ...(adoptGp ? { pricingMethod: "gp" } : {}),
          levers: Object.fromEntries(LEVERS.map((l) => [l.key, levers[l.key] / 100])),
          vatPctByCountry: { Egypt: vatEgypt / 100, "Saudi Arabia": vatKsa / 100 },
          discountAuthorityPct: discountAuthority / 100,
          salesLimits: {
            categoryAdditionDefaultPct: categoryAdditionDefault / 100,
            categoryAdditionMinPct: fromPctOrUnset(categoryAdditionMin),
            categoryAdditionMaxPct: fromPctOrUnset(categoryAdditionMax),
            discountMaxPct: discountMax / 100,
            concessionCeilingPct: fromPctOrUnset(concessionCeiling),
            gpFloorPct: gpFloor / 100,
          },
          requireMdApprovalForPolicyChange: requireMdApproval,
          erpCostAccountCodes,
          note,
        },
        language,
      });
      setNote("");
      setAdoptGp(false);
      setSaved(
        project
          ? translate("Saved for this project only. Its new revisions use it; the current revision keeps its rates until it is re-priced. The global configuration and other projects are unchanged.", "تم الحفظ لهذا المشروع فقط. النسخ الجديدة تستخدمه؛ النسخة الحالية تحتفظ بأسعارها حتى إعادة التسعير. الإعدادات العامة والمشاريع الأخرى لم تتغير.")
          : translate("Saved. New revisions use this configuration; existing revisions keep the rates they were priced with.", "تم الحفظ. النسخ الجديدة تستخدم هذه الإعدادات؛ النسخ الحالية تحتفظ بأسعارها.")
      );
      load();
    } catch (e) {
      setSaveError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  /** Resets settings (or, with `all`, the whole project) to the global defaults. */
  async function reset(paths: string[] | null, label: string, reason?: string) {
    setSaveError("");
    setSaved("");
    try {
      await privateRequest({ url: `${base}/reset`, method: "POST", data: paths ? { paths, note: reason || `Reset to the global default: ${label}` } : { all: true, note: reason }, language });
      setSaved(paths ? translate(`${label}: back on the global default.`, `${label}: عاد إلى القيمة العامة.`) : translate("All settings are back on the global defaults.", "كل الإعدادات عادت إلى القيم العامة."));
      load();
    } catch (e) {
      setSaveError(errorMessage(e));
    }
  }

  async function reprice() {
    if (!project?.revision) return;
    setRepricing(true);
    setSaveError("");
    setSaved("");
    try {
      // Re-prices the STORED BOQ (costs as they are) with this project's configuration - works for every
      // revision, also one whose Price Book items have since been removed (no engineering recalculation).
      await privateRequest({ url: `commercial/revisions/${project.revision._id}/apply-pricing-config`, method: "POST", data: {}, language });
      const msg = translate("The current revision was re-priced with this project's configuration.", "أُعيد تسعير النسخة الحالية بإعدادات هذا المشروع.");
      setSaved(msg);
      // A notification too: the project page reloads after a re-price, which remounts this tab.
      notifySuccess({ language, message: msg });
      setRepriceOpen(false);
      project.onRepriced?.();
    } catch (e) {
      setSaveError(errorMessage(e));
      notifyError({ language, message: errorMessage(e) });
    } finally {
      setRepricing(false);
    }
  }

  if (error) return <ErrorSection errorTitle={translate("Error loading the pricing configuration", "خطأ في تحميل إعدادات التسعير")} errorMessage={error} button={{ text: translate("Try again", "حاول مرة أخرى"), onClick: load }} />;
  if (loading || !config || !levers) return <LoadingSection />;
  const canManage = !!config.canManage;
  const overrides = config.overrides || [];
  const version = project ? `project v${config.scope?.projectVersion || 0} · global v${config.globalVersion ?? config.version}` : `v${config.version}`;

  return (
    <ConfigScopeProvider value={{ project: !!project, overrides, canManage, reset: (paths, label) => reset(paths, label) }}>
      {project && config.project && (
        <div className="mb-4" data-testid="project-pricing-config">
          <SectionCard title={`${translate("Pricing Config", "إعدادات التسعير")} - ${config.project.dealNumber || config.project.projectCode} · ${config.project.name}`}>
            <p className="text-sm text-gray-600">
              {translate(
                "This project's own pricing configuration. Changes here apply to this project only - never to the global configuration, other projects or future projects. Settings marked \"Inherited from global\" follow the global Pricing Configuration; a setting changed here becomes a project value and keeps it when the global configuration changes.",
                "إعدادات التسعير الخاصة بهذا المشروع. التغييرات هنا تخص هذا المشروع فقط - لا تؤثر على الإعدادات العامة أو المشاريع الأخرى أو المستقبلية. الإعدادات \"الموروثة\" تتبع الإعدادات العامة؛ والإعداد الذي يُغيّر هنا يصبح قيمة للمشروع ويبقى عند تغيير الإعدادات العامة."
              )}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
              <Badge color={overrides.length ? "orange" : "gray"} variant="light" data-testid="project-override-count">
                {overrides.length
                  ? translate(`${overrides.length} project value${overrides.length === 1 ? "" : "s"}`, `${overrides.length} قيمة خاصة بالمشروع`)
                  : translate("All settings inherited from global", "كل الإعدادات موروثة من العامة")}
              </Badge>
              {config.project.archived && <Badge color="gray">{translate("Archived - read-only", "مؤرشف - للقراءة فقط")}</Badge>}
              {canManage && overrides.length > 0 && (
                <Button size="xs" variant="light" color="red" onClick={() => setResetAllOpen(true)} data-testid="project-reset-all">
                  {translate("Reset all to global defaults", "إعادة الكل للقيم العامة")}
                </Button>
              )}
              {canManage && project.revision && (
                <Button size="xs" variant="light" onClick={() => setRepriceOpen(true)} data-testid="project-reprice">
                  {translate("Re-price the current revision with this configuration", "إعادة تسعير النسخة الحالية بهذه الإعدادات")}
                </Button>
              )}
            </div>
            {saveError && <p className="mt-2 text-sm text-red-600" data-testid="config-error">{saveError}</p>}
            {saved && <p className="mt-2 text-sm text-teal-700" data-testid="config-saved">{saved}</p>}
          </SectionCard>
          <Modal opened={resetAllOpen} onClose={() => setResetAllOpen(false)} title={translate("Reset the whole project configuration?", "إعادة ضبط كل إعدادات المشروع؟")}>
            <p className="text-sm text-gray-600">
              {translate(
                `All ${overrides.length} project values are removed and every setting returns to the current global defaults. Existing revisions keep their rates until re-priced.`,
                `ستُحذف كل القيم الخاصة بالمشروع (${overrides.length}) وتعود كل الإعدادات إلى القيم العامة الحالية. النسخ الحالية تحتفظ بأسعارها حتى إعادة التسعير.`
              )}
            </p>
            <Textarea mt="sm" label={translate("Reason (required - kept in the audit log)", "السبب (مطلوب - يُحفظ في السجل)")} value={resetNote} onChange={(e) => setResetNote(e.currentTarget.value)} required data-testid="project-reset-all-note" />
            <div className="mt-3 flex justify-end gap-2">
              <Button variant="default" onClick={() => setResetAllOpen(false)}>
                {translate("Cancel", "إلغاء")}
              </Button>
              <Button
                color="red"
                loading={resetting}
                disabled={!resetNote.trim()}
                data-testid="project-reset-all-confirm"
                onClick={async () => {
                  setResetting(true);
                  await reset(null, "all", resetNote.trim());
                  setResetting(false);
                  setResetNote("");
                  setResetAllOpen(false);
                }}
              >
                {translate("Reset all", "إعادة الكل")}
              </Button>
            </div>
          </Modal>
          <Modal opened={repriceOpen} onClose={() => setRepriceOpen(false)} title={translate("Re-price the current revision?", "إعادة تسعير النسخة الحالية؟")}>
            <p className="text-sm text-gray-600">
              {translate(
                "The current revision's BOQ is re-priced with this project's configuration (levers, pricing method, VAT): costs, quantities and each line's category addition and discount stay as they are - nothing is recalculated from the engineering inputs. Sign-offs follow the usual re-approval rule. A revision already issued to the client is not changed.",
                "تُعاد حسابات النسخة الحالية بإعدادات هذا المشروع. تتبع الموافقات قاعدة إعادة الموافقة المعتادة. العروض الصادرة لا تتغير."
              )}
            </p>
            <div className="mt-3 flex justify-end gap-2">
              <Button variant="default" onClick={() => setRepriceOpen(false)}>
                {translate("Cancel", "إلغاء")}
              </Button>
              <Button loading={repricing} onClick={reprice} data-testid="project-reprice-confirm">
                {translate("Re-price", "إعادة التسعير")}
              </Button>
            </div>
          </Modal>
        </div>
      )}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <SectionCard title={`${translate("Default pricing levers", "عوامل التسعير الافتراضية")} - ${version}`}>
          <div className="mb-2 flex flex-wrap items-center gap-2 text-xs" data-testid="pricing-method">
            <Badge color={method === "gp" ? "teal" : "gray"} variant="light">
              {method === "gp" ? translate("Method: GP, bonus and EBITDA (Config v13)", "الطريقة: إجمالي الربح والعمولة والأرباح (الإعداد 13)") : translate("Method: markup pool (v12)", "الطريقة: مجمع الهامش (v12)")}
            </Badge>
            {!project && canManage && config.pricingMethod !== "gp" && (
              <Button size="compact-xs" variant={adoptGp ? "filled" : "light"} onClick={() => setAdoptGp((v) => !v)} data-testid="adopt-gp">
                {adoptGp ? translate("Will save as Config v13 (undo)", "سيُحفظ كإعداد 13 (تراجع)") : translate("Adopt the GP, bonus and EBITDA method (Config v13)", "اعتماد طريقة إجمالي الربح (الإعداد 13)")}
              </Button>
            )}
          </div>
          {!canManage && (
            <Alert color="gray" variant="light" mb="sm">
              {translate("Read-only. Only the MD can change the configuration.", "للقراءة فقط. يمكن للمدير العام فقط تعديل الإعدادات.")}
            </Alert>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {LEVERS.map((l) => (
              <Field key={l.key} path={`levers.${l.key}`} label={l.en}>
                <PctInput label={translate(l.en, l.ar)} description={method === "gp" && l.gpHint ? l.gpHint : l.hint} value={levers[l.key]} onChange={(v) => setLevers((prev) => (prev ? { ...prev, [l.key]: v } : prev))} disabled={!canManage} data-testid={`lever-${l.key}`} />
              </Field>
            ))}
            <div className="sm:col-span-2 rounded border border-teal-100 bg-teal-50 px-3 py-2 text-sm" data-testid="resulting-gp">
              {preview?.error ? (
                <span className="text-red-700" data-testid="lever-error">{preview.error}</span>
              ) : (
                <>
                  <b>{translate("Resulting GP % with no category addition or discount", "نسبة إجمالي الربح الناتجة بدون إضافة فئة أو خصم")} = {preview?.resultingGpPct != null ? `${Math.round(preview.resultingGpPct * 1000) / 10}%` : config.resultingGpPct != null ? `${Math.round(config.resultingGpPct * 1000) / 10}%` : "-"}</b>
                  <span className="ms-2 text-xs text-gray-600">
                    (m = {preview?.markupMultiplier != null ? preview.markupMultiplier.toFixed(4) : config.markupMultiplier != null ? config.markupMultiplier.toFixed(4) : "-"})
                  </span>
                </>
              )}
            </div>
            <Field path="vatPctByCountry.Egypt" label="VAT - Egypt">
              <PctInput label={translate("VAT - Egypt", "الضريبة - مصر")} value={vatEgypt} onChange={setVatEgypt} disabled={!canManage} />
            </Field>
            <Field path="vatPctByCountry.Saudi Arabia" label="VAT - Saudi Arabia">
              <PctInput label={translate("VAT - Saudi Arabia", "الضريبة - السعودية")} value={vatKsa} onChange={setVatKsa} disabled={!canManage} />
            </Field>
            <Field path="discountAuthorityPct" label="Discount authority">
              <PctInput label={translate("Discount authority (Stage 2 reviews above)", "حد صلاحية الخصم")} value={discountAuthority} onChange={setDiscountAuthority} disabled={!canManage} />
            </Field>
          </div>
          {canManage && (
            <>
              <Textarea
                mt="sm"
                label={translate("Reason for the change (required - kept in the audit log)", "سبب التغيير (مطلوب - يُحفظ في السجل)")}
                value={note}
                onChange={(e) => setNote(e.currentTarget.value)}
                required
                data-testid="config-note"
              />
              {!project && saveError && <p className="mt-2 text-sm text-red-600">{saveError}</p>}
              {!project && saved && <p className="mt-2 text-sm text-teal-700">{saved}</p>}
              <Button mt="sm" color="teal" loading={saving} onClick={save} disabled={!note.trim() || !!preview?.error} data-testid="config-save">
                {project ? translate("Save for this project", "حفظ لهذا المشروع") : translate("Save configuration", "حفظ الإعدادات")}
              </Button>
            </>
          )}
          <p className="mt-3 text-xs text-gray-400">
            {translate("Last changed", "آخر تغيير")}:{" "}
            {project
              ? config.scope?.updatedAt
                ? `${dayjs(config.scope.updatedAt).format("DD MMM YYYY HH:mm")}${config.scope.updatedByName ? ` - ${config.scope.updatedByName}` : ""}`
                : translate("never - the project follows the global configuration", "أبدًا - المشروع يتبع الإعدادات العامة")
              : `${dayjs(config.updatedAt).format("DD MMM YYYY HH:mm")}${config.updatedByName ? ` - ${config.updatedByName}` : ""}`}
          </p>
        </SectionCard>

        <SectionCard title={translate("How it is applied", "كيف تُطبق")}>
          <ul className="list-disc space-y-1 ps-5 text-sm text-gray-600">
            {project ? (
              <>
                <li>{translate("This project's configuration = the global configuration with the project values marked on this tab.", "إعدادات المشروع = الإعدادات العامة مع القيم الخاصة بالمشروع الموضحة هنا.")}</li>
                <li>{translate("A new revision of this project starts from it; the current revision keeps its rates until you re-price it (button above).", "تبدأ النسخ الجديدة لهذا المشروع منها؛ النسخة الحالية تحتفظ بأسعارها حتى إعادة التسعير (الزر أعلاه).")}</li>
                <li>{translate("The Rates Matrix (installation and transport rates) is shared by every project - it is edited on the global page only.", "مصفوفة الأسعار (التركيب والنقل) مشتركة بين كل المشاريع - تُعدّل من الصفحة العامة فقط.")}</li>
              </>
            ) : (
              <>
                <li>{translate("A new revision starts from these levers and records the configuration version it used. A project's own Pricing Config tab can override any setting for that project only.", "تبدأ النسخة الجديدة بهذه القيم وتسجل إصدار الإعدادات المستخدم. يمكن لتبويب إعدادات التسعير في المشروع تجاوز أي إعداد لذلك المشروع فقط.")}</li>
                <li>{translate("Existing revisions are never changed by a configuration edit. Category addition and discount are set on each BOQ line (the category default above is where a new line starts).", "لا تتغير النسخ الحالية بتعديل الإعدادات. إضافة الفئة والخصم تُحدد لكل بند في جدول الكميات (القيمة الافتراضية للفئة أعلاه هي بداية البند الجديد).")}</li>
              </>
            )}
            {method === "gp" ? (
              <>
                <li>{translate("Overhead (OH), contingency (C) and profit (P) are a % of COGS. The sales bonus (SB) and engineering incentive (EI) are a % of GP = net price - COGS.", "المصاريف العامة والطوارئ والربح نسبة من التكلفة. عمولة المبيعات وحافز الهندسة نسبة من إجمالي الربح = السعر الصافي - التكلفة.")}</li>
                <li>{translate("The price is solved so GP covers all of them: m = (OH + C + P) / (1 - SB - EI); net = COGS x (1 + m); GP % = m / (1 + m). SB + EI must be below 100%.", "يُحسب السعر بحيث يغطي إجمالي الربح كل ذلك: m = (م + ط + ر) / (1 - ع - ح)؛ الصافي = التكلفة × (1 + m). يجب أن يكون ع + ح أقل من 100%.")}</li>
                <li>{translate("Each BOQ line: selling = line cost x (1 + m) + category addition - discount (both a % of the line cost). Final GP = sum of line selling - COGS; SB and EI are recalculated on the final GP, so a category addition raises them and a discount lowers them.", "لكل بند: سعر البيع = التكلفة × (1 + m) + إضافة الفئة - الخصم. إجمالي الربح النهائي = مجموع أسعار البيع - التكلفة؛ وتُعاد حساب العمولة والحافز عليه.")}</li>
                <li>{translate("EBITDA = GP - OH - C - SB - EI (= the profit lever with no category addition or discount); the GP floor in Sales limits is tested against GP % of net.", "الأرباح قبل الفوائد = إجمالي الربح - المصاريف - الطوارئ - العمولة - الحافز (= الربح بدون إضافة أو خصم)؛ ويُختبر الحد الأدنى لإجمالي الربح على نسبته من الصافي.")}</li>
              </>
            ) : (
              <li>{translate("v12 method (markup pool): overhead, contingency and profit on COGS; sales bonus and engineering incentive a % of that pool, added on top; category addition and discount on the line cost. Adopt Config v13 above to price new revisions with the GP, bonus and EBITDA method.", "طريقة الإعداد 12 (مجمع الهامش): المصاريف والطوارئ والربح على التكلفة؛ العمولة والحافز نسبة من المجمع. اعتمد الإعداد 13 أعلاه لتسعير النسخ الجديدة بالطريقة الجديدة.")}</li>
            )}
            <li>{translate("Existing revisions keep the figures and the method they were priced with until a new revision is started (or the current configuration is applied to them).", "النسخ الحالية تحتفظ بأرقامها وطريقتها حتى بدء نسخة جديدة.")}</li>
          </ul>
        </SectionCard>
      </div>

      <div className="mt-4">
        <SectionCard title={translate("Sales limits (Deal Engine Changes Required Rev 02)", "حدود المبيعات (التغييرات المطلوبة لمحرك الصفقات، نسخة 2)")}>
          <p className="mb-3 text-xs text-gray-500">
            {translate(
              "What Sales, BDM and the Technical Engineer may set on a deal's BOQ lines without the Sales and Commercial Director's approval. A blank minimum, maximum or concession ceiling means it is not yet set - Sales may move that value freely until the MD confirms a real limit.",
              "ما يمكن لفريق المبيعات تغييره في تبويب التسعير دون موافقة المدير التجاري والمبيعات. الحد الأدنى أو الأقصى أو سقف التنازل الفارغ يعني أنه لم يُحدد بعد - يمكن للمبيعات تغيير هذه القيمة بحرية حتى يؤكد المدير العام حدًا حقيقيًا."
            )}
          </p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field path="salesLimits.categoryAdditionDefaultPct" label="Category addition - default">
              <PctInput label={translate("Category addition - default", "إضافة الفئة - الافتراضي")} value={categoryAdditionDefault} onChange={setCategoryAdditionDefault} disabled={!canManage} />
            </Field>
            <Field path="salesLimits.categoryAdditionMinPct" label="Category addition - minimum">
              <NumberInput
                label={translate("Category addition - minimum", "إضافة الفئة - الحد الأدنى")}
                placeholder={translate("Not set", "غير محدد")}
                value={categoryAdditionMin}
                onChange={(v) => setCategoryAdditionMin(typeof v === "number" ? v : "")}
                suffix="%" min={0} max={100} disabled={!canManage}
              />
            </Field>
            <Field path="salesLimits.categoryAdditionMaxPct" label="Category addition - maximum">
              <NumberInput
                label={translate("Category addition - maximum", "إضافة الفئة - الحد الأقصى")}
                placeholder={translate("Not set", "غير محدد")}
                value={categoryAdditionMax}
                onChange={(v) => setCategoryAdditionMax(typeof v === "number" ? v : "")}
                suffix="%" min={0} max={100} disabled={!canManage}
              />
            </Field>
            <Field path="salesLimits.discountMaxPct" label="Discount - maximum">
              <PctInput label={translate("Discount - maximum", "الخصم - الحد الأقصى")} value={discountMax} onChange={setDiscountMax} disabled={!canManage} />
            </Field>
            <Field path="salesLimits.concessionCeilingPct" label="Overall concession ceiling">
              <NumberInput
                label={translate("Overall concession ceiling", "سقف التنازل الإجمالي")}
                description={translate("Max combined drop of the net price from category addition + discount together", "أقصى انخفاض إجمالي في السعر الصافي من إضافة الفئة والخصم معًا")}
                placeholder={translate("Not set", "غير محدد")}
                value={concessionCeiling}
                onChange={(v) => setConcessionCeiling(typeof v === "number" ? v : "")}
                suffix="%" min={0} max={100} disabled={!canManage}
              />
            </Field>
            <Field path="salesLimits.gpFloorPct" label="GP floor">
              <PctInput label={translate("GP floor", "الحد الأدنى لإجمالي الربح")} description={translate("Stage 1 cannot pass below it (gross margin = (net - COGS) / net)", "لا يمكن أن تمر المرحلة الأولى دون هذا الحد")} value={gpFloor} onChange={setGpFloor} disabled={!canManage} />
            </Field>
          </div>
          <Field path="requireMdApprovalForPolicyChange" label="Require MD approval">
            <Switch
              mt="md"
              label={translate("Require MD approval for any pricing policy change", "تتطلب أي تغيير في سياسة التسعير موافقة المدير العام")}
              description={translate("Off by default. When on, only the MD (not the Commercial Director) can save this page.", "معطل افتراضيًا. عند التفعيل، يمكن للمدير العام فقط (دون المدير التجاري) حفظ هذه الصفحة.")}
              checked={requireMdApproval}
              onChange={(e) => setRequireMdApproval(e.currentTarget.checked)}
              disabled={!canManage}
            />
          </Field>
          {project && canManage && (
            <p className="mt-2 text-xs text-gray-500">{translate("Saved with the levers above (Save for this project).", "تُحفظ مع العوامل أعلاه (حفظ لهذا المشروع).")}</p>
          )}
        </SectionCard>
      </div>

      <div className="mt-4">
        <ScopeSection prefix="personalLimits" />
        <PersonalLimits limits={config.personalLimits || []} canManage={canManage} onSaved={load} endpoint={base} />
      </div>

      <div className="mt-4">
        <SectionCard title={translate("ERP cost-account mapping (Won to ERP handover)", "ربط حسابات التكلفة في النظام (تسليم الصفقة الرابحة للنظام)")}>
          <p className="mb-3 text-xs text-gray-500">
            {translate(
              "Each lever below needs its own real COGS account before a Won deal's Average Cost can include it - unmapped levers are skipped (with a clear warning on the ERP project) rather than guessed. Raw Materials, Labour Wages, Fuel & Logistics and Engineering & Design are matched by name automatically and need no mapping here.",
              "يحتاج كل عامل أدناه إلى حساب تكلفة فعلي قبل أن تتضمنه التكلفة المتوسطة للصفقة الرابحة - يتم تجاوز أي عامل غير مربوط (مع تحذير واضح في مشروع النظام) دون تخمين. تُطابق المواد الخام والأجور والوقود واللوجستيات والهندسة والتصميم تلقائيًا بالاسم ولا تحتاج ربطًا هنا."
            )}
          </p>
          {canManage && cogsAccounts.length === 0 && (
            <Alert color="yellow" variant="light" mb="sm">
              {translate(
                "No active COGS accounts exist yet. Create them on the Chart of Accounts page first (type: COGS), then come back here to map them.",
                "لا توجد حسابات تكلفة تشغيل نشطة بعد. أنشئها أولاً من صفحة دليل الحسابات (النوع: تكاليف تشغيل)، ثم عد هنا لربطها."
              )}
            </Alert>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {ERP_COST_LEVERS.map((l) => (
              <Field key={l.key} path={`erpCostAccountCodes.${l.key}`} label={l.en}>
                <Select
                  label={translate(l.en, l.ar)}
                  placeholder={translate("Not mapped", "غير مربوط")}
                  data={cogsAccounts.map((a) => ({ value: a.code, label: `${a.code} - ${translate(a.name, a.nameAr)}` }))}
                  value={erpCostAccountCodes[l.key]}
                  onChange={(v) => setErpCostAccountCodes((prev) => ({ ...prev, [l.key]: v }))}
                  searchable
                  clearable
                  disabled={!canManage}
                />
              </Field>
            ))}
          </div>
          {project && canManage && (
            <p className="mt-2 text-xs text-gray-500">{translate("Saved with the levers above (Save for this project).", "تُحفظ مع العوامل أعلاه (حفظ لهذا المشروع).")}</p>
          )}
        </SectionCard>
      </div>

      {/* The installation / transport Rates Matrix that Engineering calculations for Egypt need - shared by every project. */}
      {!project && (
        <div className="mt-4">
          <RatesMatrixCard country="Egypt" />
        </div>
      )}
      {/* DE-CR-CAT-01 6.1: labour, plant, civil, transport and service rates - shared by every project. */}
      {!project && (
        <div className="mt-4">
          <ServiceRatesCard canManage={canManage} />
        </div>
      )}
      {config.scopes && (
        <div className="mt-4">
          <ScopeSection prefix="scopes" />
          <ScopeSettingsCard key={`sc-${config.version}-${config.scope?.projectVersion ?? 0}`} scopes={config.scopes} canManage={canManage} onSaved={load} endpoint={base} />
        </div>
      )}
      {!project && (
        <div className="mt-4">
          <CategoriesCard canManage={canManage} />
        </div>
      )}
      {config.engine && (
        <div className="mt-4">
          <ScopeSection prefix="engine" />
          <EngineSettingsCard key={`${config.version}-${config.scope?.projectVersion ?? 0}`} engine={config.engine} canManage={canManage} onSaved={load} endpoint={base} />
        </div>
      )}
      {/* Region Management (18 Dec 2026): every region's areas, distance band and own yield. */}
      {config.engine && config.regions && (
        <div className="mt-4">
          <RegionsYieldCard key={`rg-${config.version}-${config.scope?.projectVersion ?? 0}`} regions={config.regions} engine={config.engine} canManage={canManage} onSaved={load} endpoint={base} areasEditable={!project} sun={config.scopes?.shared.sun} />
        </div>
      )}
      {/* Developer Note Rev 01, Part A: the O&M price policy - global only (O&M contracts price from the global configuration). */}
      {!project && (config.engine as unknown as { om?: OmPolicySettings } | undefined)?.om && (
        <div className="mt-4">
          <OmPolicyCard key={`om-${config.version}`} om={(config.engine as unknown as { om: OmPolicySettings }).om} canManage={canManage} onSaved={load} endpoint={base} epcLevers={config.levers as unknown as Record<string, number>} />
        </div>
      )}
      {/* Developer Note Rev 01, P7: option templates (Size, Equipment tier; Scope C is on Add option) - global only. */}
      {!project && (config.engine as unknown as { optionTemplates?: OptionTemplatesSettings } | undefined)?.optionTemplates && (
        <div className="mt-4">
          <OptionTemplatesCard key={`ot-${config.version}`} templates={(config.engine as unknown as { optionTemplates: OptionTemplatesSettings }).optionTemplates} canManage={canManage} onSaved={load} endpoint={base} />
        </div>
      )}
      {config.proposal && (
        <div className="mt-4">
          <ScopeSection prefix="proposal" />
          <ProposalTextCard key={`p-${config.version}-${config.scope?.projectVersion ?? 0}`} proposal={config.proposal as unknown as ProposalSettings} canManage={canManage} onSaved={load} endpoint={base} />
        </div>
      )}

      <div className="mt-4">
        <SectionCard title={project ? translate("This project's change history (audit log)", "سجل تغييرات هذا المشروع") : translate("Change history (audit log)", "سجل التغييرات")}>
          {history.length === 0 ? (
            <p className="text-sm text-gray-500">
              {project ? translate("No project changes yet - the project follows the global configuration.", "لا توجد تغييرات للمشروع بعد - المشروع يتبع الإعدادات العامة.") : translate("No changes yet - the brief 3.3 defaults are in force.", "لا توجد تغييرات بعد - القيم الافتراضية سارية.")}
            </p>
          ) : (
            <Table striped>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>{translate("Version", "الإصدار")}</Table.Th>
                  <Table.Th>{translate("When", "التاريخ")}</Table.Th>
                  <Table.Th>{translate("By", "بواسطة")}</Table.Th>
                  <Table.Th>{translate("Changes", "التغييرات")}</Table.Th>
                  <Table.Th>{translate("Reason", "السبب")}</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {history.map((h) => {
                  const changed = project
                    ? h.after.reset
                      ? [h.after.reset === "all" ? "Reset all to global" : `Reset to global: ${h.after.reset.join(", ")}`]
                      : (h.after.changed || [])
                    : LEVERS.filter((l) => h.before?.levers?.[l.key] !== h.after.levers?.[l.key]).map(
                        (l) => `${l.en}: ${h.before?.levers ? `${toPct(h.before.levers[l.key])}%` : "-"} -> ${toPct(h.after.levers?.[l.key])}%`
                      );
                  return (
                    <Table.Tr key={h._id}>
                      <Table.Td>v{h.version}</Table.Td>
                      <Table.Td>{dayjs(h.createdAt).format("DD MMM YYYY HH:mm")}</Table.Td>
                      <Table.Td>{h.changedByName || "-"}</Table.Td>
                      <Table.Td className="text-xs">{changed.join("; ") || translate("VAT / authority only", "الضريبة / الصلاحية فقط")}</Table.Td>
                      <Table.Td className="text-xs">{h.note || "-"}</Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          )}
        </SectionCard>
      </div>
    </ConfigScopeProvider>
  );
}

// QA finding B3 - the ONE global pricing configuration record. New revisions start from it (or from
// their project's own Pricing Config tab, which overrides it for that project only); existing
// revisions keep the rates they were priced with. Editable only by the MD - enforced by the backend.
export default function PricingConfigPage() {
  const { translate } = useLanguage();
  useDocumentTitle(`${translate("Pricing Configuration", "إعدادات التسعير")} | Reservia Deal Engine`);
  return (
    <AdminLayoutBox header={{ title: translate("Pricing Configuration", "إعدادات التسعير") }}>
      <PricingConfigView />
    </AdminLayoutBox>
  );
}
