import { Fragment, useEffect, useState } from "react";
import ErrorWithItemLinks from "@/pages/commercial/_shared/ErrorWithItemLinks";
import dayjs from "dayjs";
import { Alert, Badge, Button, Menu, NumberInput, Select, Table, Tooltip } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { useSystemAccess } from "@/context/SystemAccessContext";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import { formatAmount } from "@/utils/helpers/format-amount";
import { DataTable, DataTableContainer, dataTableHeadClassName } from "@/components/ui/data-table";
import { solidIcons } from "@/components/icons";
import { notifyError, notifySuccess } from "@/utils/helpers/notifiers";
import errorMessage from "@/utils/helpers/error-message";
import { BoqLine, CommercialProject, CommercialRevision, CommercialRole } from "@/types/commercial";
import { canEdit, canView, canSeeCosts, canEditCosts, projectTabAccess } from "../../../_shared/dealEnginePermissions";
import BoqPriceSummary from "./boq-price-summary";
import GpAdjustmentCard from "./gp-adjustment-card";
import { TargetPriceControl } from "./pricing-extras";
import { OmSectionCard } from "./om-project-panels";
import CreatePrModal from "./create-pr-modal";
import { notifyRecalculated } from "../../../_shared/recalcNotice";
import BoqSupplierSummary from "./boq-supplier-summary";
import SupplierComparisonDrawer from "./supplier-comparison-drawer";
import BoqLineModal, { BoqLineModalMode } from "./boq-line-modal";
import BoqAddActions from "./boq-add-actions";
import BoqGeneratedLineModal from "./boq-generated-line-modal";
import BoqLineBadges from "./boq-line-badges";
import EmptySection from "@/components/ui/sections/empty";
import useFormOptions from "../../../_shared/useFormOptions";
import { categorySections, isPvCategory, targetPriceAvailable } from "../../../_shared/categories";
import { categoryLabel } from "../../../_shared/categoryLabel";
import { classificationOf, hasPricedLine, isIncluded } from "../../../_shared/boqLineStatus";
import BoqLineClassification from "./boq-classification";
import { canChooseSupplier, lineSupplierState, stateLabel, STATE_COLOR } from "../../../_shared/boqSupplier";

// Feature 2/3 - who may select/change a BOQ line's procurement vendor (mirrors backend
// revisionService.js#BOQ_VENDOR_ROLES).
const BOQ_VENDOR_ROLES = ["md", "commercial_director", "procurement"];
// Go-live Developer Pack 5.4: who may Create PR from a BOQ line - a WIDER, separate list (mirrors
// backend createPrService.js#BOQ_VENDOR_ROLES, which gained bdm/sales for this action specifically
// while the vendor-select list above did not change). These two backend lists share a name but have
// diverged - do not collapse them back into one constant here.
const BOQ_CREATE_PR_ROLES = ["md", "commercial_director", "procurement", "bdm", "sales"];

const money = (v: number | null | undefined, currency: string) => formatAmount(typeof v === "number" ? Math.round(v * 100) / 100 : v, currency);

// Supplier-aware BOQ. For pricing roles every Price Book line shows its Best Price (the lowest eligible
// supplier offer, chosen by the server) next to the supplier actually selected, the difference, and a
// comparison drawer to change it; the summary above compares the Best-Price cost with the selected
// cost. Automatic vs manually-overridden quantities/prices are still distinguished (source badge, the
// "auto: X" baseline kept), per the project's own explicit rule. Non-pricing roles get the technical
// BOQ - the API never sends them a price, an offer or the summary.
export default function BoqTab({
  project,
  revision,
  onChanged,
  onAddEngineering,
}: {
  project: CommercialProject;
  revision: CommercialRevision;
  onChanged: () => void;
  /** Given when the project has no engineering yet. */
  onAddEngineering?: () => void;
}) {
  const { translate, language } = useLanguage();
  const { systems } = useSystemAccess();
  const role = (systems?.COMMERCIAL?.role || "") as CommercialRole | "";
  const roles = role ? [role as CommercialRole] : [];
  const canSetVendor = BOQ_VENDOR_ROLES.includes(role);
  const canCreatePr = BOQ_CREATE_PR_ROLES.includes(role);
  // Go-live audit: qty/unit price overrides need EDIT-level BOQ access (backend
  // assertEngineeringInputWriteAllowed/boqLines row) - Sales and Procurement are 'view' only and
  // would always get a 403 on save, so the inputs below must not invite them to try.
  const canEditBoq = canEdit(projectTabAccess(roles, "boqLines"));
  // Pricing confidentiality: roles outside MD / S&C Director / Sales get the TECHNICAL BOQ.
  // Part B3: costs (unit cost, supplier, COGS) for every cost role, the Technical Engineer included; the
  // unit cost and the supplier choice are changed by the Technical Engineer and the MD only.
  const costs = canSeeCosts(roles);
  const costEditor = canEditCosts(roles);
  const [overrides, setOverrides] = useState<Record<string, { qty?: number; unitPrice?: number }>>({});
  // Part A3: per-line category addition % and discount % (MD, BDM, Sales, Technical edit; Marketing
  // views) and the selling figures they produce (selling roles only - never the Technical Engineer).
  const markup = projectTabAccess(roles, "boqMarkup");
  const showMarkup = canView(markup);
  const canSetMarkup = canEdit(markup);
  const selling = canView(projectTabAccess(roles, "boqSelling"));
  // The API's rule for a target price: a selling role that may also edit pricing.
  const canSetTarget = selling && canEdit(projectTabAccess(roles, "pricing"));
  // Supplier discount % (boqSupplierDiscount row, 17 Dec 2026): edited per line by the MD and the
  // Technical Engineer; BDM, Sales, the S&C Director and Marketing see it read-only. Narrower than the
  // boqMarkup list category addition/discount use. The Technical Engineer gets the % only (no amount,
  // no list figures) - its Net cost preview below uses `line.total`, which is the list cost.
  const canViewSupplierDiscount = canView(projectTabAccess(roles, "boqSupplierDiscount"));
  const canEditSupplierDiscount = canEdit(projectTabAccess(roles, "boqSupplierDiscount"));
  // Edited values in PERCENT (the API takes fractions).
  const [linePct, setLinePct] = useState<Record<string, { categoryAdditionPct?: number; discountPct?: number; supplierDiscountPct?: number }>>({});
  const { privateRequest, loading, setLoading, error, setError } = useDataHandler<null>({ initialData: null });
  const { categories, boqUnits } = useFormOptions();
  const catLabel = categoryLabel(translate, categories);

  // Feature 2 - the Approved/Conditional supplier list to pick a procurement vendor from.
  const [suppliers, setSuppliers] = useState<{ _id: string; code: string; legalName: string; status: string }[]>([]);
  const [vendorBusy, setVendorBusy] = useState<string | null>(null);
  const [prLine, setPrLine] = useState<BoqLine | null>(null);
  const [compareFor, setCompareFor] = useState<string | null>(null);
  useEffect(() => {
    if (!canSetVendor && !canCreatePr) return;
    privateRequest({ url: "commercial/suppliers", language })
      .then((res) => setSuppliers((res.data || []).filter((s: { status: string }) => ["Approved", "Conditional"].includes(s.status))))
      .catch(() => setSuppliers([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canSetVendor, canCreatePr]);

  // A5: "Choosing a vendor on a BOQ line reloads the table and drops unsaved price edits" - with edits
  // pending, the chosen vendor is shown from the response and the table is NOT reloaded.
  const [vendorLocal, setVendorLocal] = useState<Record<string, BoqLine["vendor"] | null>>({});
  const vendorOf = (line: BoqLine) => (line.component in vendorLocal ? vendorLocal[line.component] : line.vendor) || null;
  function setLineVendor(component: string, supplierId: string | null) {
    setVendorBusy(component);
    const unsaved = Object.keys(overrides).length > 0 || Object.keys(linePct).length > 0;
    privateRequest({
      url: `commercial/revisions/${revision._id}/boq-lines/${encodeURIComponent(component)}/vendor`,
      method: "PATCH",
      data: { supplierId },
      language,
    })
      .then((res: { data?: { boqLines?: BoqLine[] } }) => {
        if (!unsaved) return onChanged();
        const saved = res?.data?.boqLines?.find((l) => l.component === component);
        setVendorLocal((v) => ({ ...v, [component]: saved ? saved.vendor || null : null }));
      })
      .catch((e: { message?: string }) => notifyError({ language, message: e?.message || translate("Could not update the vendor.", "تعذر تحديث المورد.") }))
      .finally(() => setVendorBusy(null));
  }

  function setOverride(component: string, field: "qty" | "unitPrice", value: number) {
    setOverrides((prev) => ({ ...prev, [component]: { ...prev[component], [field]: value } }));
  }

  // One write path for every BOQ action: the revision is recalculated from its stored engineering
  // input with the LATEST Price Book / supplier prices and Rates matrix, saved, and reloaded. Saved
  // overrides and supplier selections are kept by the server; `null` resets one override.
  const [busy, setBusy] = useState<string | null>(null);
  function recalculate(manualOverrides: Record<string, { qty?: number; unitPrice?: number } | null> | undefined, key: string) {
    setBusy(key);
    handleRequest(language, setLoading, setError, async () => {
      try {
        const res = await privateRequest({
          url: `commercial/revisions/${revision._id}`,
          method: "PATCH",
          data: { engineeringInput: revision.engineeringInput, ...(manualOverrides ? { manualOverrides } : {}) },
          language,
        });
        setOverrides({});
        notifyRecalculated({ language, translate, response: res, currency: project.currency });
        onChanged();
      } finally {
        setBusy(null);
      }
    });
  }
  const handleSave = () => recalculate(overrides, "save");

  // A4 "Refresh prices": AUTO lines re-priced with the price rule, quantities kept; OVERRIDE lines
  // flagged when a cheaper valid quote exists; a line whose Price Book item is gone is named.
  function refreshPrices() {
    setBusy("refresh");
    handleRequest(language, setLoading, setError, async () => {
      try {
        const res = await privateRequest({ url: `commercial/revisions/${revision._id}/refresh-prices`, method: "POST", language });
        notifySuccess({ language, message: (res as { message?: string }).message || translate("Prices refreshed", "تم تحديث الأسعار") });
        onChanged();
      } finally {
        setBusy(null);
      }
    });
  }

  type PctField = "categoryAdditionPct" | "discountPct" | "supplierDiscountPct";
  function setPct(component: string, field: PctField, value: number | string) {
    setLinePct((prev) => ({ ...prev, [component]: { ...prev[component], [field]: value === "" ? undefined : Number(value) } }));
  }
  // Part A3: re-prices the revision in place (costs kept) and resets its sign-offs.
  function saveLinePricing() {
    const lines = Object.entries(linePct)
      .map(([component, v]) => ({
        component,
        ...(v.categoryAdditionPct !== undefined ? { categoryAdditionPct: v.categoryAdditionPct / 100 } : {}),
        ...(v.discountPct !== undefined ? { discountPct: v.discountPct / 100 } : {}),
        ...(v.supplierDiscountPct !== undefined ? { supplierDiscountPct: v.supplierDiscountPct / 100 } : {}),
      }))
      .filter((l) => Object.keys(l).length > 1);
    if (!lines.length) return;
    setBusy("line-pricing");
    handleRequest(language, setLoading, setError, async () => {
      try {
        const res = await privateRequest({ url: `commercial/revisions/${revision._id}/line-pricing`, method: "PATCH", data: { lines }, language });
        setLinePct({});
        notifySuccess({ language, message: (res as { message?: string }).message || translate("Line prices saved", "تم حفظ أسعار البنود") });
        onChanged();
      } finally {
        setBusy(null);
      }
    });
  }
  const pctValue = (line: BoqLine, field: PctField) => {
    const edited = linePct[line.component]?.[field];
    if (edited !== undefined) return edited;
    const stored = line[field];
    return typeof stored === "number" ? Math.round(stored * 10000) / 100 : "";
  };

  // 1 Dec 2026: unsaved category addition / discount edits (4 Dec 2026: + supplier discount). The
  // selling columns show the FINAL prices (after all three) - for an edited line, a preview of what
  // saving will store (the stored price re-scaled by the new percentages, exactly the server
  // formula), marked "unsaved" so a stale price is never shown as final. Recalculating / refreshing /
  // saving overrides is held until the edits are saved or discarded (they would otherwise be dropped
  // silently and the discount would look lost).
  const pricingDirty = Object.keys(linePct).length > 0;
  const storedPct = (line: BoqLine, field: PctField) =>
    typeof line[field] === "number"
      ? (line[field] as number)
      : field === "categoryAdditionPct"
        ? revision.pricing?.categoryAdditionPct ?? 0
        : field === "discountPct"
          ? revision.pricing?.discountPct ?? 0
          : revision.pricing?.supplierDiscountPct ?? 0;
  const editedPct = (line: BoqLine, field: PctField) => {
    const e = linePct[line.component]?.[field];
    return e !== undefined && Number.isFinite(e) ? e / 100 : storedPct(line, field);
  };
  // Net cost N = list cost x (1 - supplier discount) - the ONE basis category addition, customer
  // discount and markup all use from here on (4 Dec 2026, "Supplier Discount & Net COGS Pricing").
  // `listTotal` is the same figure `total` already was before this feature (list cost, unchanged);
  // falls back to `total` for a line calculated before netTotal existed (where total already IS net).
  function netCostOf(line: BoqLine): number | null {
    const list = typeof line.listTotal === "number" ? line.listTotal : line.total;
    if (typeof list !== "number") return null;
    const sd = editedPct(line, "supplierDiscountPct");
    const edited = !!linePct[line.component] && Math.abs(sd - storedPct(line, "supplierDiscountPct")) > 1e-12;
    if (!edited && typeof line.netTotal === "number") return line.netTotal;
    return list * (1 - sd);
  }
  // Final Line Total = NET cost + category addition - discount, both on the NET cost (no markup) -
  // the server's stored value, or the same rule on an unsaved percentage edit (category addition,
  // customer discount, OR supplier discount - any of the three can move this preview).
  function finalOf(line: BoqLine): { total: number | null; preview: boolean } {
    const net = netCostOf(line);
    if (net == null) return { total: null, preview: false };
    const ca = editedPct(line, "categoryAdditionPct");
    const d = editedPct(line, "discountPct");
    const sd = editedPct(line, "supplierDiscountPct");
    const preview =
      !!linePct[line.component] &&
      (Math.abs(ca - storedPct(line, "categoryAdditionPct")) > 1e-12 ||
        Math.abs(d - storedPct(line, "discountPct")) > 1e-12 ||
        Math.abs(sd - storedPct(line, "supplierDiscountPct")) > 1e-12);
    if (!preview && typeof line.finalLineTotal === "number") return { total: line.finalLineTotal, preview: false };
    return { total: net * (1 + ca - d), preview };
  }
  const finalSum = revision.boqLines.filter(isIncluded).reduce((t, l) => t + (finalOf(l).total ?? 0), 0);
  // 1 Dec 2026 (requirement 6): lines added on the BOQ tab, and the DC Circuit Breaker's Price Book item.
  const [lineModal, setLineModal] = useState<BoqLineModalMode | null>(null);
  const manualOf = (line: BoqLine) => (line.manualLineId ? (revision.manualLines || []).find((m) => m._id === line.manualLineId) || null : null);
  function removeManualLine(line: BoqLine) {
    if (!line.manualLineId || !window.confirm(translate(`Remove "${line.component}" from the BOQ?`, `حذف "${line.component}" من جدول الكميات؟`))) return;
    setBusy(`remove-${line.component}`);
    handleRequest(language, setLoading, setError, async () => {
      try {
        const res = await privateRequest({ url: `commercial/revisions/${revision._id}/manual-lines/${line.manualLineId}`, method: "DELETE", language });
        notifyRecalculated({ language, translate, response: res, currency: project.currency });
        onChanged();
      } finally {
        setBusy(null);
      }
    });
  }
  function clearItemPick(line: BoqLine) {
    setBusy(`clear-${line.component}`);
    handleRequest(language, setLoading, setError, async () => {
      try {
        const res = await privateRequest({ url: `commercial/revisions/${revision._id}/boq-lines/${encodeURIComponent(line.component)}/item`, method: "DELETE", language });
        notifyRecalculated({ language, translate, response: res, currency: project.currency });
        onChanged();
      } finally {
        setBusy(null);
      }
    });
  }
  // DE-CR-CAT-01 5.2 (B-06): one write per click; the tab reloads with the server's figures.
  const [generated, setGenerated] = useState<{ line: BoqLine; action: "remove" | "edit" } | null>(null);
  const canChangeLocked = role === "md" || role === "technical";
  function write(key: string, url: string, method: "POST" | "PATCH", data?: Record<string, unknown>) {
    setBusy(key);
    handleRequest(language, setLoading, setError, async () => {
      try {
        const res = await privateRequest({ url: `commercial/revisions/${revision._id}/${url}`, method, data, language });
        notifyRecalculated({ language, translate, response: res, currency: project.currency });
        onChanged();
      } finally {
        setBusy(null);
      }
    });
  }
  const restoreLine = (component: string) => write(`restore-${component}`, `generated-lines/${encodeURIComponent(component)}`, "PATCH", { action: "restore" });

  // B-10: a typed line becomes a Price Book item waiting for approval; an existing one is only updated if asked.
  function saveToPriceBook(line: BoqLine) {
    setBusy(`book-${line.component}`);
    handleRequest(language, setLoading, setError, async () => {
      try {
        const send = (updateExisting: boolean) =>
          privateRequest({ url: `commercial/revisions/${revision._id}/manual-lines/${line.manualLineId}/save-to-price-book`, method: "POST", data: { updateExisting }, language });
        let res = await send(false);
        if (res?.data?.status === "exists") {
          if (!window.confirm(translate(`This supplier, brand and model is already in the Price Book. Update price of the existing item?`, `هذا المورد والماركة والموديل موجود في قائمة الأسعار. تحديث سعر البند الحالي؟`))) return;
          res = await send(true);
        }
        notifySuccess({
          language,
          message:
            res?.data?.status === "updated"
              ? translate("Price Book price updated.", "تم تحديث السعر في قائمة الأسعار.")
              : translate("Saved to the Price Book - waiting for approval.", "حُفظ في قائمة الأسعار - بانتظار الاعتماد."),
        });
      } finally {
        setBusy(null);
      }
    });
  }

  async function downloadQuote(file: { attachmentId: string; name: string }) {
    try {
      await privateRequest({ url: `commercial/attachments/${file.attachmentId}/download`, download: true, filename: file.name, language });
    } catch (e) {
      notifyError({ language, message: errorMessage(e) });
    }
  }

  // Lines grouped by scope (a combined project) and section; a BOQ with neither stays one flat list.
  const scopeKeyOf = (l: BoqLine) => l.scopeKey || "main";
  const extraKeys = (revision.extraScopes || []).map((s) => s.key);
  const scopeKeys = Array.from(new Set(["main", ...extraKeys, ...revision.boqLines.map(scopeKeyOf)]));
  const grouped = revision.engineeringMode === "basic" || revision.boqLines.some((l) => l.section || scopeKeyOf(l) !== "main");
  const scopeCategory = (key: string) => (key === "main" ? project.category : revision.extraScopes?.find((s) => s.key === key)?.category || (key === "lighting" ? "Solar Lighting" : "Solar Water Heating"));
  const groups = grouped
    ? scopeKeys.flatMap((scope) => {
        const lines = revision.boqLines.filter((l) => scopeKeyOf(l) === scope);
        const sections = categorySections(scopeCategory(scope), categories);
        const known = new Set(sections.map((x) => x.key));
        // PV generated lines carry no section: they come first, with no section title or subtotal.
        const untitled = isPvCategory(scopeCategory(scope), categories) ? lines.filter((l) => !l.section) : [];
        const titled = sections.map((sec) => ({ scope, key: `${scope}-${sec.key}`, label: translate(sec.en, sec.ar), lines: lines.filter((l) => !untitled.includes(l) && (l.section && known.has(l.section) ? l.section : "other") === sec.key) }));
        return [{ scope, key: `${scope}-unsectioned`, label: "", lines: untitled }, ...titled].filter((g) => g.lines.length);
      })
    : [{ scope: "main", key: "all", label: "", lines: revision.boqLines }];
  const listSum = (lines: BoqLine[]) => (hasPricedLine(lines.filter(isIncluded)) ? lines.filter(isIncluded).reduce((t, l) => t + (l.listTotal ?? l.total ?? 0), 0) : null);
  const finalSumOf = (lines: BoqLine[]) => (hasPricedLine(lines.filter(isIncluded)) ? lines.filter(isIncluded).reduce((t, l) => t + (finalOf(l).total ?? 0), 0) : null);
  const priced = hasPricedLine(revision.boqLines);
  const columns = 4 + (costs ? 6 : 0) + (canViewSupplierDiscount ? 1 : 0) + (showMarkup ? 2 : 0) + 1;

  // Manual lines move within their own section; the server keeps the whole order.
  const manualShown = groups.flatMap((g) => g.lines.filter((l) => l.manualLineId).map((l) => ({ id: l.manualLineId as string, group: g.key })));
  const neighbour = (line: BoqLine, step: -1 | 1) => {
    const i = manualShown.findIndex((m) => m.id === line.manualLineId);
    const j = i + step;
    return i >= 0 && manualShown[j] && manualShown[j].group === manualShown[i].group ? j : -1;
  };
  function move(line: BoqLine, step: -1 | 1) {
    const j = neighbour(line, step);
    if (j < 0) return;
    const order = manualShown.map((m) => m.id);
    const i = order.indexOf(line.manualLineId as string);
    [order[i], order[j]] = [order[j], order[i]];
    const rest = (revision.manualLines || []).map((m) => m._id).filter((id) => !order.includes(id));
    write(`move-${line.component}`, "manual-lines/reorder", "PATCH", { order: [...order, ...rest] });
  }
  const scopeTotalRow = (scope: string) => {
    const lines = revision.boqLines.filter((l) => scopeKeyOf(l) === scope);
    return (
      <Table.Tr key={`scope-${scope}`} data-testid={`boq-scope-${scope}`}>
        <Table.Td colSpan={columns} className="bg-teal-50 font-semibold dark:bg-transparent">
          <div className="flex flex-wrap justify-between gap-2">
            <span>{catLabel(scopeCategory(scope))}</span>
            {costs && (
              <span className="tabular-nums" data-testid={`boq-scope-total-${scope}`}>
                {translate("Scope subtotal", "إجمالي النطاق")}: {finalSumOf(lines) == null ? translate("Price needed", "السعر مطلوب") : money(finalSumOf(lines), project.currency)}
              </span>
            )}
          </div>
        </Table.Td>
      </Table.Tr>
    );
  };

  const holdReason = translate("Save or discard the category addition / discount changes first.", "احفظ تغييرات إضافة الفئة / الخصم أو تجاهلها أولاً.");

  // Export of the STORED revision (generated server-side from MongoDB, never from this table's state).
  const [exporting, setExporting] = useState<"xlsx" | "csv" | null>(null);
  async function exportBoq(format: "xlsx" | "csv") {
    setExporting(format);
    try {
      await privateRequest({
        url: `commercial/revisions/${revision._id}/boq-export`,
        params: { format },
        download: true,
        filename: `BOQ_${project.projectCode}_Rev${revision.revisionNumber}.${format}`,
        language,
      });
    } catch (e) {
      notifyError({ language, message: errorMessage(e) });
    } finally {
      setExporting(null);
    }
  }
  const hasLines = revision.boqLines.length > 0;
  const isLocked = !revision.isCurrent || project.outcome === "Won";
  const compareLine = compareFor ? revision.boqLines.find((l) => l.component === compareFor) || null : null;
  const comparedBefore = costs && hasLines && revision.boqLines.some((l) => l.materialItemKey && l.priceSource) && !revision.boqLines.some((l) => l.supplierComparison);
  const invalidSelections = costs ? revision.boqLines.filter((l) => l.supplierComparison?.status === "selection-invalid") : [];

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2" data-testid="boq-toolbar">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-semibold">{translate(`Revision ${revision.revisionNumber}`, `النسخة ${revision.revisionNumber}`)}</span>
          <Badge size="sm" variant="light" color={revision.isCurrent ? "teal" : "gray"}>
            {revision.isCurrent ? translate("Current", "الحالية") : translate("Superseded", "سابقة")}
          </Badge>
          {revision.status === "Draft" && (
            <Badge size="sm" variant="light" color="orange">
              {translate("Draft - recalculate", "مسودة - أعد الحساب")}
            </Badge>
          )}
          <span className="text-xs text-gray-500" data-testid="boq-calculated-at">
            {translate("Calculated", "تم الحساب")} {dayjs(revision.lastCalculatedAt || revision.updatedAt).format("DD MMM YYYY HH:mm")}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {costs && canEditBoq && !isLocked && (
            <Tooltip
              label={translate(
                "Re-runs this revision with its engineering inputs and the latest Price Book, supplier prices and rates, keeps your overrides and supplier selections, and saves it.",
                "يعيد حساب هذه النسخة بمدخلاتها الفنية وأحدث الأسعار وأسعار الموردين والمعدلات مع الإبقاء على تعديلاتك واختيارات الموردين ويحفظها."
              )}
              multiline
              w={300}
            >
              <Button size="xs" color="teal" loading={busy === "recalc"} disabled={!!busy || pricingDirty} title={pricingDirty ? holdReason : undefined} onClick={() => recalculate(undefined, "recalc")} data-testid="boq-recalculate">
                {translate("Recalculate BOQ", "إعادة حساب جدول الكميات")}
              </Button>
            </Tooltip>
          )}
          {costs && costEditor && !isLocked && (
            <Tooltip
              label={translate(
                "Re-applies the price rule to the AUTO lines (lowest valid supplier price) and keeps every quantity. Override lines stay and are flagged when a cheaper valid quote exists. Resets the sign-offs if a price moves.",
                "يعيد تطبيق قاعدة السعر على البنود التلقائية (أقل سعر مورد صالح) مع الإبقاء على الكميات. تبقى البنود المعدلة يدوياً وتُعلَّم عند وجود عرض أرخص. يلغي التوقيعات إن تغير سعر."
              )}
              multiline
              w={300}
            >
              <Button size="xs" variant="light" color="teal" loading={busy === "refresh"} disabled={!!busy || pricingDirty} title={pricingDirty ? holdReason : undefined} onClick={refreshPrices} data-testid="boq-refresh-prices">
                {translate("Refresh prices", "تحديث الأسعار")}
              </Button>
            </Tooltip>
          )}
          {canEditBoq && !isLocked && hasLines && (
            <BoqAddActions project={project} revision={revision} categories={categories} units={boqUnits} canTypeCost={costEditor} disabled={!!busy || pricingDirty} title={pricingDirty ? holdReason : undefined} onSaved={onChanged} />
          )}
          {onAddEngineering && hasLines && (
            <Button size="xs" variant="default" onClick={onAddEngineering} data-testid="boq-add-engineering">
              {translate("Add engineering", "إضافة الهندسة")}
            </Button>
          )}
          <Menu position="bottom-end" withinPortal>
            <Menu.Target>
              <Button size="xs" variant="default" loading={!!exporting} disabled={!hasLines} data-testid="boq-export">
                {costs ? translate("Export", "تصدير") : translate("Export technical BOQ (no prices)", "تصدير جدول الكميات الفني (بدون أسعار)")}
              </Button>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Item onClick={() => exportBoq("xlsx")} data-testid="boq-export-xlsx">
                {translate("Export Excel (.xlsx)", "تصدير Excel (.xlsx)")}
              </Menu.Item>
              <Menu.Item onClick={() => exportBoq("csv")} data-testid="boq-export-csv">
                {translate("Export CSV (.csv)", "تصدير CSV (.csv)")}
              </Menu.Item>
            </Menu.Dropdown>
          </Menu>
        </div>
      </div>

      {costs && priced && revision.supplierSummary && <BoqSupplierSummary summary={revision.supplierSummary} boqTotal={revision.boqTotal} currency={project.currency} />}
      {comparedBefore && (
        <Alert color="gray" variant="light" data-testid="boq-not-compared">
          {translate("This revision was calculated before supplier price comparison - recalculate the BOQ to compare supplier offers for each item.", "حُسبت هذه النسخة قبل مقارنة أسعار الموردين - أعد حساب الجدول لمقارنة عروض الموردين لكل صنف.")}
        </Alert>
      )}
      {invalidSelections.length > 0 && (
        <Alert color="red" variant="light" title={translate("A manually selected supplier is no longer valid", "مورد مختار يدوياً لم يعد صالحاً")} data-testid="boq-invalid-selection">
          {invalidSelections.map((l) => (
            <div key={l.component}>
              <button type="button" className="font-medium underline" onClick={() => setCompareFor(l.component)}>
                {l.component}
              </button>
              : {l.supplierComparison?.selection?.invalidReason}
            </div>
          ))}
          <div className="mt-1 text-xs">{translate("Those lines are priced at the Best Price meanwhile. Choose a valid supplier or reset to Best Price - Stage 2 approval and proposal release are blocked until then.", "هذه البنود مسعّرة بأفضل سعر مؤقتاً. اختر مورداً صالحاً أو أعد الضبط - الموافقة الثانية وإصدار العرض موقوفان حتى ذلك.")}</div>
        </Alert>
      )}
      {costs && revision.priceChangedSinceCalculation && (
        // Deal Engine C24 - a price this revision uses changed (supplier price list, supplier approval,
        // Materials edit, workbook import). Nothing recalculates on its own: the figures below stay the
        // stored ones - flagged outdated - until someone recalculates.
        <Alert color="orange" variant="light" title={translate("Prices changed since this calculation - the figures below are outdated", "تغيّرت الأسعار منذ هذا الحساب - الأرقام أدناه قديمة")} data-testid="price-changed-banner">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {translate("Changed", "تغيّر")}: {(revision.priceChangedItems || []).join(", ")}.
            </span>
            {canEditBoq && !isLocked && (
              <Button size="xs" color="orange" loading={busy === "recalc"} disabled={!!busy || pricingDirty} title={pricingDirty ? holdReason : undefined} onClick={() => recalculate(undefined, "recalc")}>
                {translate("Recalculate BOQ now", "أعد حساب جدول الكميات الآن")}
              </Button>
            )}
          </div>
        </Alert>
      )}
      {!hasLines && (
        <EmptySection message={translate("No BOQ lines yet.", "لا توجد بنود بعد.")}>
          <div className="flex flex-wrap justify-center gap-2">
            {onAddEngineering && (
              <Button size="xs" color="teal" onClick={onAddEngineering} data-testid="boq-add-engineering">
                {translate("Add engineering", "إضافة الهندسة")}
              </Button>
            )}
            {canEditBoq && !isLocked && <BoqAddActions project={project} revision={revision} categories={categories} units={boqUnits} canTypeCost={costEditor} onSaved={onChanged} />}
          </div>
        </EmptySection>
      )}

      {pricingDirty && canSetMarkup && !isLocked && (
        <Alert color="yellow" variant="light" data-testid="boq-pricing-unsaved">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {translate(
                "Unsaved category addition / discount changes - the selling prices marked \"unsaved\" are a preview. Save them to apply (recalculating keeps saved values only).",
                "تغييرات غير محفوظة في إضافة الفئة / الخصم - أسعار البيع المعلّمة \"غير محفوظ\" معاينة فقط. احفظها لتطبيقها (إعادة الحساب تحتفظ بالقيم المحفوظة فقط)."
              )}
            </span>
            <span className="flex gap-2">
              <Button size="xs" color="teal" onClick={saveLinePricing} loading={busy === "line-pricing"} disabled={!!busy}>
                {translate("Save", "حفظ")}
              </Button>
              <Button size="xs" variant="default" onClick={() => setLinePct({})} disabled={!!busy} data-testid="boq-discard-line-pricing">
                {translate("Discard", "تجاهل")}
              </Button>
            </span>
          </div>
        </Alert>
      )}
      {hasLines && (
      <DataTableContainer>
        <DataTable className={costs ? "min-w-[1180px]" : "min-w-[760px]"}>
          <Table.Thead className={dataTableHeadClassName}>
            <Table.Tr>
              <Table.Th>{translate("Item", "البند")}</Table.Th>
              <Table.Th>{translate("Category", "الفئة")}</Table.Th>
              <Table.Th className="text-right">{translate("Qty", "الكمية")}</Table.Th>
              <Table.Th>{translate("Unit", "الوحدة")}</Table.Th>
              {costs && <Table.Th>{translate("Best price", "أفضل سعر")}</Table.Th>}
              {costs && <Table.Th>{translate("Selected supplier", "المورد المختار")}</Table.Th>}
              {costs && <Table.Th className="text-right">{translate("List unit price", "سعر الوحدة (القائمة)")}</Table.Th>}
              {costs && <Table.Th className="text-right">{translate("List cost", "تكلفة القائمة")}</Table.Th>}
              {canViewSupplierDiscount && (
                <Table.Th className="text-right">
                  {translate("Supplier discount %", "خصم المورد %")}
                  <div className="text-[10px] font-normal text-gray-500">{translate("negotiated with the supplier - never shown to the customer", "متفاوض عليه مع المورد - لا يُعرض للعميل أبداً")}</div>
                </Table.Th>
              )}
              {costs && (
                <Table.Th className="text-right">
                  {translate("Net unit cost", "التكلفة الصافية للوحدة")}
                  <div className="text-[10px] font-normal text-gray-500">{translate("list price after the supplier discount - the real cost from here on", "سعر القائمة بعد خصم المورد - التكلفة الفعلية من هنا")}</div>
                </Table.Th>
              )}
              {showMarkup && <Table.Th className="text-right">{translate("Category addition %", "إضافة الفئة %")}</Table.Th>}
              {showMarkup && <Table.Th className="text-right">{translate("Discount %", "الخصم %")}</Table.Th>}
              {costs && (
                <Table.Th className="text-right">
                  {translate("Final Line Total", "الإجمالي النهائي للبند")}
                  <div className="text-[10px] font-normal text-gray-500">{translate("net cost + category addition - discount", "التكلفة الصافية + إضافة الفئة - الخصم")}</div>
                </Table.Th>
              )}
              <Table.Th>{translate("Procurement", "التوريد")}</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {groups.map((g, gi) => (
              <Fragment key={g.key}>
                {grouped && scopeKeys.length > 1 && groups[gi - 1]?.scope !== g.scope && scopeTotalRow(g.scope)}
                {grouped && g.label && (
                  <Table.Tr data-testid={`boq-section-${g.key}`}>
                    <Table.Td colSpan={columns} className="bg-gray-50 text-xs font-semibold">{g.label}</Table.Td>
                  </Table.Tr>
                )}
                {g.lines.map((line, i) => {
              const cmp = line.supplierComparison || null;
              const state = lineSupplierState(line);
              const offerCount = cmp ? cmp.offers.length : 0;
              // Generated lighting / water heating lines often repeat the item name as their description.
              const description = line.customerDescription || line.description;
              const repeatsName = !line.manualLineId && !isPvCategory(scopeCategory(scopeKeyOf(line)), categories) && description?.trim().toLowerCase() === line.component.trim().toLowerCase();
              const details = [repeatsName ? "" : description, line.brandModel].filter(Boolean).join(" - ");
              return (
                <Table.Tr key={`${line.component}-${i}`} data-testid={`boq-line-${line.component}`} className={isIncluded(line) ? undefined : "bg-gray-50 text-gray-500 dark:bg-white/5"}>
                  {/* Item: name, description, flags, and the auto/override source with "reset to auto". */}
                  <Table.Td className="max-w-[320px] align-top">
                    <div className="font-medium">
                      <span className={classificationOf(line) === "excluded" ? "line-through" : undefined}>{line.component}</span>
                      {line.flag && (
                        <Tooltip label={line.flag} multiline w={280}>
                          {/* A span: the Tooltip needs a child that takes a ref (the icon component does not). */}
                          <span className="ms-1 inline-flex align-middle" data-testid="boq-line-flag">
                            <solidIcons.ExclamationCircle className="inline text-amber-500" size={14} />
                          </span>
                        </Tooltip>
                      )}
                      {line.source !== "auto" && (
                        <Badge size="xs" ml={6} color={line.source === "override" ? "orange" : "gray"} variant="light">
                          {line.source === "manual" ? translate("Manual", "يدوي") : line.source}
                        </Badge>
                      )}
                    </div>
                    {details && (
                      <div className="truncate text-xs text-gray-500" title={details} data-testid="boq-line-description">
                        {details}
                      </div>
                    )}
                    <BoqLineBadges line={line} showPrices={costs} />
                    <BoqLineClassification
                      line={line}
                      editable={canEditBoq && !isLocked}
                      disabled={!!busy || pricingDirty}
                      busy={busy === `class-${line.component}`}
                      onChange={(classification) => write(`class-${line.component}`, `boq-lines/${encodeURIComponent(line.component)}/classification`, "PATCH", { classification, scopeKey: scopeKeyOf(line) })}
                    />
                    {line.showToCustomer === false && <div className="text-[11px] text-gray-500">{translate("Hidden from the customer copy", "مخفي من نسخة العميل")}</div>}
                    {line.internalNote && <div className="whitespace-normal text-[11px] text-gray-500">{translate("Note", "ملاحظة")}: {line.internalNote}</div>}
                    {costs && line.quoteFile && (
                      <button type="button" className="text-[11px] text-primary-600 underline" onClick={() => downloadQuote(line.quoteFile!)} data-testid="boq-line-quote-file">
                        {line.quoteFile.name}
                      </button>
                    )}
                    {line.source === "override" && (
                      <div className="mt-0.5 text-[10px] text-gray-400">
                        {translate("auto", "تلقائي")}: {line.autoQty}
                        {costs ? ` x ${line.autoUnitPrice}` : ""}
                        {canEditBoq && !isLocked && (
                          <Button
                            size="compact-xs"
                            variant="subtle"
                            color="gray"
                            ml={4}
                            disabled={!!busy}
                            loading={busy === `reset-${line.component}`}
                            onClick={() => recalculate({ [line.component]: null }, `reset-${line.component}`)}
                          >
                            {translate("reset to auto", "إعادة للتلقائي")}
                          </Button>
                        )}
                      </div>
                    )}
                    {costs && line.priceNote && (
                      <div className="whitespace-normal text-[11px] text-amber-700" data-testid="boq-line-price-note">
                        {line.priceNote}
                      </div>
                    )}
                    {line.notes && <div className="whitespace-normal text-[11px] text-amber-700">{line.notes}</div>}
                    {line.manualLineId && canEditBoq && !isLocked && (
                      <div className="mt-1 flex items-center gap-1" data-testid="boq-manual-line-actions">
                        <Button size="compact-xs" variant="light" disabled={!!busy || pricingDirty || !manualOf(line)} onClick={() => { const m = manualOf(line); if (m) setLineModal({ kind: "edit", line: m }); }} data-testid="boq-manual-line-edit">
                          {translate("Edit", "تعديل")}
                        </Button>
                        <Menu position="bottom-start" withinPortal>
                          <Menu.Target>
                            <Button size="compact-xs" variant="subtle" color="gray" disabled={!!busy || pricingDirty} loading={["copy", "move", "book", "remove"].some((k) => busy === `${k}-${line.component}`)} aria-label={translate(`More actions for ${line.component}`, `إجراءات أخرى للبند ${line.component}`)} data-testid="boq-manual-line-more">
                              {translate("More", "المزيد")}
                            </Button>
                          </Menu.Target>
                          <Menu.Dropdown>
                            <Menu.Item disabled={!!busy || pricingDirty} onClick={() => write(`copy-${line.component}`, `manual-lines/${line.manualLineId}/copy`, "POST")} data-testid="boq-manual-line-copy">
                              {translate("Copy", "نسخ")}
                            </Menu.Item>
                            <Menu.Item disabled={!!busy || pricingDirty || neighbour(line, -1) < 0} onClick={() => move(line, -1)} data-testid="boq-manual-line-up">
                              {translate("Move up", "تحريك لأعلى")}
                            </Menu.Item>
                            <Menu.Item disabled={!!busy || pricingDirty || neighbour(line, 1) < 0} onClick={() => move(line, 1)} data-testid="boq-manual-line-down">
                              {translate("Move down", "تحريك لأسفل")}
                            </Menu.Item>
                            {costs && !line.materialItemKey && typeof line.unitPrice === "number" && line.unitPrice > 0 && (
                              <Menu.Item disabled={!!busy || pricingDirty} onClick={() => saveToPriceBook(line)} data-testid="boq-manual-line-price-book">
                                {translate("Save to Price Book", "حفظ في قائمة الأسعار")}
                              </Menu.Item>
                            )}
                            <Menu.Item color="red" disabled={!!busy || pricingDirty || (line.orderedQty || 0) > 0} onClick={() => removeManualLine(line)} data-testid="boq-manual-line-remove">
                              {translate("Remove", "حذف")}
                            </Menu.Item>
                          </Menu.Dropdown>
                        </Menu>
                      </div>
                    )}
                    {!line.manualLineId && canEditBoq && !isLocked && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        <Button size="compact-xs" variant="subtle" disabled={!!busy || pricingDirty || (line.locked && !canChangeLocked)} onClick={() => setGenerated({ line, action: "edit" })} data-testid="boq-line-edit">
                          {translate("Edit", "تعديل")}
                        </Button>
                        <Button size="compact-xs" variant="subtle" color="red" disabled={!!busy || pricingDirty || (line.orderedQty || 0) > 0 || (line.locked && !canChangeLocked)} onClick={() => setGenerated({ line, action: "remove" })} title={line.locked && !canChangeLocked ? translate("Locked - only the Technical Engineer or the MD", "مقفل - للمهندس الفني أو العضو المنتدب فقط") : undefined} data-testid="boq-line-remove">
                          {translate("Remove", "حذف")}
                        </Button>
                      </div>
                    )}
                    {line.component === "DC Circuit Breaker" && canEditBoq && !isLocked && (
                      <div className="mt-1 flex gap-1" data-testid="boq-dc-breaker-item">
                        <Button
                          size="compact-xs"
                          variant="light"
                          disabled={!!busy || pricingDirty}
                          onClick={() => { const p = (revision.itemPicks || []).find((x) => x.component === line.component); setLineModal({ kind: "pick", component: line.component, materialItemKey: p?.materialItemKey ?? null, qty: p?.qty ?? null }); }}
                          data-testid="boq-dc-breaker-choose"
                        >
                          {line.itemPicked ? translate("Change item / quantity", "تغيير البند / الكمية") : translate("Choose Price Book item", "اختيار بند من قائمة الأسعار")}
                        </Button>
                        {line.itemPicked && (
                          <Button size="compact-xs" variant="subtle" color="gray" disabled={!!busy || pricingDirty} loading={busy === `clear-${line.component}`} onClick={() => clearItemPick(line)}>
                            {translate("Clear item", "إلغاء البند")}
                          </Button>
                        )}
                      </div>
                    )}
                    {line.missingItem && (
                      <Badge size="xs" color="red" variant="light" mt={2} data-testid="boq-line-missing-item">
                        {translate("Price Book item no longer exists - price kept, choose a replacement", "بند قائمة الأسعار لم يعد موجوداً - تم الإبقاء على السعر، اختر بديلاً")}
                      </Badge>
                    )}
                    {costs && line.cheaperQuote && (
                      <div className="whitespace-normal text-[11px] text-orange-700" data-testid="boq-line-cheaper-quote">
                        {translate("Cheaper valid quote", "عرض صالح أرخص")}: {money(line.cheaperQuote.unitPrice, project.currency)} - {line.cheaperQuote.supplierName || line.cheaperQuote.supplierCode}
                        {line.cheaperQuote.validUntil ? ` (${translate("valid to", "صالح حتى")} ${String(line.cheaperQuote.validUntil).slice(0, 10)})` : ""}
                      </div>
                    )}
                  </Table.Td>
                  <Table.Td className="align-top text-xs text-gray-600">{line.costGroup}</Table.Td>
                  <Table.Td className="text-right align-top">
                    <NumberInput size="xs" value={overrides[line.component]?.qty ?? line.qty ?? undefined} onChange={(v) => setOverride(line.component, "qty", v as number)} w={90} disabled={!canEditBoq || isLocked || !!line.manualLineId || !!line.itemPicked} title={line.manualLineId || line.itemPicked ? translate("Change it with Edit / Change item", "غيّرها من تعديل / تغيير البند") : undefined} />
                  </Table.Td>
                  <Table.Td className="align-top">{line.unit}</Table.Td>

                  {costs && (
                    <Table.Td className="align-top text-xs" data-testid="boq-line-best">
                      {cmp?.best ? (
                        <>
                          <div className="font-medium tabular-nums">{money(cmp.best.unitPrice, project.currency)}</div>
                          <div className="text-gray-500">
                            {cmp.best.supplierName || cmp.best.supplierCode} ({cmp.best.supplierCode})
                          </div>
                          {cmp.tie.length > 0 && (
                            <Badge size="xs" color="blue" variant="light">
                              {translate(`tie: ${cmp.tie.join(", ")}`, `تعادل: ${cmp.tie.join("، ")}`)}
                            </Badge>
                          )}
                        </>
                      ) : cmp ? (
                        <span className="text-gray-500">{translate("No supplier price available", "لا يوجد سعر مورد")}</span>
                      ) : (
                        <span className="text-gray-400">-</span>
                      )}
                    </Table.Td>
                  )}
                  {costs && (
                    <Table.Td className="align-top text-xs" data-testid="boq-price-source">
                      {line.priceSource && (
                        <div className="font-medium" data-testid="boq-line-supplier">
                          {line.priceSource === "supplier"
                            ? `${line.supplierName || line.supplierCode}${line.supplierName && line.supplierCode ? ` (${line.supplierCode})` : ""}`
                            : translate("Price Book reference price", "سعر مرجعي من دليل الأسعار")}
                        </div>
                      )}
                      {!line.priceSource && (line.ownWork || line.supplierNameTyped) && (
                        <div className="font-medium" data-testid="boq-line-typed-supplier">
                          {line.ownWork ? translate("Reservia own work", "أعمال ريزرفيا الذاتية") : line.supplierNameTyped}
                        </div>
                      )}
                      <div className="mt-0.5 flex flex-wrap items-center gap-1">
                        {/* A typed supplier is named above; "not supplier-priced" would contradict it. */}
                        {!(state === "rate" && line.manualLineId && line.supplierNameTyped) && (
                          <Badge size="xs" variant="light" color={STATE_COLOR[state]} data-testid="boq-line-supplier-state">
                            {stateLabel(state, translate)}
                          </Badge>
                        )}
                        {state === "manual" && cmp && cmp.priceDifference !== 0 && (
                          <span className={`tabular-nums ${cmp.priceDifference > 0 ? "text-red-600" : "text-teal-700"}`} data-testid="boq-line-difference">
                            {cmp.priceDifference > 0 ? "+" : ""}
                            {money(cmp.priceDifference, project.currency)}
                          </span>
                        )}
                        {line.foreignPrice != null && (
                          <span className="text-[10px] text-gray-500">
                            ({line.foreignPrice.toLocaleString("en-US")} {line.priceCurrency} x {line.fxRate})
                          </span>
                        )}
                        {(line.priceFlags || []).map((f) => (
                          <Tooltip key={f} label={f === "RECHECK PRICE" ? line.priceStaleReason || f : translate("No Approved supplier price - a Conditional supplier is used", "لا يوجد سعر من مورد معتمد - يُستخدم مورد مشروط")}>
                            <Badge size="xs" color={f === "RECHECK PRICE" ? "red" : "yellow"} variant="light">
                              {f}
                            </Badge>
                          </Tooltip>
                        ))}
                      </div>
                      {cmp && (
                        <Button size="compact-xs" variant={canChooseSupplier(line, { canSelect: costEditor, locked: isLocked }) ? "light" : "subtle"} mt={4} onClick={() => setCompareFor(line.component)} data-testid="boq-compare-suppliers">
                          {offerCount > 1
                            ? translate(`Compare ${offerCount} offers`, `مقارنة ${offerCount} عروض`)
                            : offerCount === 1
                              ? translate("1 offer", "عرض واحد")
                              : translate("No offers", "لا عروض")}
                        </Button>
                      )}
                    </Table.Td>
                  )}
                  {costs && (
                    <Table.Td className="text-right align-top">
                      <NumberInput size="xs" value={overrides[line.component]?.unitPrice ?? line.unitPrice ?? undefined} onChange={(v) => setOverride(line.component, "unitPrice", v as number)} w={110} disabled={!costEditor || isLocked || !!line.manualLineId || !!line.itemPicked} />
                    </Table.Td>
                  )}
                  {costs && (
                    <Table.Td className="text-right align-top font-medium tabular-nums" data-testid="boq-line-total">
                      {line.total == null ? <span className="text-xs font-normal text-red-600">{translate("No price", "بدون سعر")}</span> : money(line.listTotal ?? line.total, project.currency)}
                    </Table.Td>
                  )}
                  {canViewSupplierDiscount && (
                    <Table.Td className="text-right align-top">
                      <NumberInput
                        size="xs"
                        w={90}
                        min={0}
                        max={100}
                        decimalScale={2}
                        suffix="%"
                        value={pctValue(line, "supplierDiscountPct")}
                        onChange={(v) => setPct(line.component, "supplierDiscountPct", v)}
                        disabled={!canEditSupplierDiscount || isLocked || line.total == null}
                        data-testid="boq-line-supplier-discount"
                      />
                    </Table.Td>
                  )}
                  {costs && (
                    <Table.Td className="text-right align-top font-medium tabular-nums" data-testid="boq-line-net-total">
                      {netCostOf(line) == null ? <span className="text-xs font-normal text-red-600">{translate("No price", "بدون سعر")}</span> : money(netCostOf(line), project.currency)}
                    </Table.Td>
                  )}
                  {showMarkup && (
                    <Table.Td className="text-right align-top">
                      <NumberInput size="xs" w={80} min={0} max={50} decimalScale={2} suffix="%" value={pctValue(line, "categoryAdditionPct")} onChange={(v) => setPct(line.component, "categoryAdditionPct", v)} disabled={!canSetMarkup || isLocked || line.total == null} data-testid="boq-line-category-addition" />
                    </Table.Td>
                  )}
                  {showMarkup && (
                    <Table.Td className="text-right align-top">
                      <NumberInput size="xs" w={80} min={0} max={50} decimalScale={2} suffix="%" value={pctValue(line, "discountPct")} onChange={(v) => setPct(line.component, "discountPct", v)} disabled={!canSetMarkup || isLocked || line.total == null} data-testid="boq-line-discount" />
                    </Table.Td>
                  )}
                  {costs && (
                    <Table.Td className={`text-right align-top font-medium tabular-nums ${finalOf(line).preview ? "text-amber-700" : ""}`} data-testid="boq-line-final-total">
                      {finalOf(line).total == null ? <span className="text-xs font-normal text-red-600">{translate("No price", "بدون سعر")}</span> : money(finalOf(line).total, project.currency)}
                      {/* A discount that takes the line's selling price below its cost (MD sign-off) - selling roles only. */}
                      {selling && line.belowCost && (
                        <Badge size="xs" color="red" variant="light" ml={4} data-testid="boq-line-below-cost">
                          {translate("below cost", "أقل من التكلفة")}
                        </Badge>
                      )}
                    </Table.Td>
                  )}
                  {/* 3 Dec 2026 (MD): the BOQ table itself has no selling columns - selling price/GP
                      live on the MD's Pricing tab and the price summary panel below, never per-line
                      here (see boq-line-pricing.test.tsx). The supplier-discount feature does not
                      change that: no selling-price cell is added alongside Final Line Total. */}

                  <Table.Td className="align-top" data-testid="boq-line-procurement">
                    <div data-testid="boq-line-vendor">
                      {canSetVendor ? (
                        <Select
                          size="xs"
                          w={170}
                          placeholder={translate("No vendor selected", "لم يتم اختيار مورد")}
                          data={suppliers.map((s) => ({ value: s._id, label: `${s.code} - ${s.legalName}` }))}
                          value={vendorOf(line)?._id || null}
                          onChange={(v) => setLineVendor(line.component, v)}
                          disabled={vendorBusy === line.component || isLocked}
                          clearable
                          searchable
                        />
                      ) : vendorOf(line) ? (
                        <span className="text-xs">
                          {vendorOf(line)!.code} - {vendorOf(line)!.legalName}
                        </span>
                      ) : (
                        <span className="text-xs text-gray-400">{translate("No vendor selected", "لم يتم اختيار مورد")}</span>
                      )}
                      {costs && line.vendor && line.priceSource === "supplier" && line.supplierCode && line.vendor.code !== line.supplierCode && (
                        <div className="mt-0.5 max-w-[190px] whitespace-normal text-[10px] text-amber-700" data-testid="boq-vendor-differs">
                          {translate(`Vendor ${line.vendor.code} differs from the priced supplier ${line.supplierCode}.`, `المورد ${line.vendor.code} يختلف عن المورد المسعّر ${line.supplierCode}.`)}
                        </div>
                      )}
                    </div>
                    <div className="mt-1 flex items-center gap-1.5">
                      <Badge size="sm" variant="light" color={!line.orderedQty ? "gray" : line.orderedQty >= (line.qty || 0) ? "green" : "yellow"}>
                        {!line.orderedQty ? translate("Not requested", "لم يُطلب") : line.orderedQty >= (line.qty || 0) ? translate("Fully ordered", "تم طلبه بالكامل") : translate("Partially ordered", "طُلب جزئياً")}
                      </Badge>
                      {canCreatePr && (line.qty || 0) > 0 && (
                        <Button size="compact-xs" variant="subtle" onClick={() => setPrLine(line)}>
                          {translate("Create PR", "إنشاء أمر شراء")}
                        </Button>
                      )}
                    </div>
                  </Table.Td>
                </Table.Tr>
              );
                })}
                {grouped && g.label && costs && (
                  <Table.Tr className="text-xs font-semibold text-ink-secondary" data-testid={`boq-subtotal-${g.key}`}>
                    <Table.Td colSpan={7} className="text-right">
                      {translate("Subtotal", "الإجمالي الفرعي")} - {g.label}
                    </Table.Td>
                    <Table.Td className="text-right tabular-nums">{money(listSum(g.lines), project.currency)}</Table.Td>
                    {canViewSupplierDiscount && <Table.Td />}
                    <Table.Td />
                    {showMarkup && <Table.Td colSpan={2} />}
                    <Table.Td className="text-right tabular-nums" data-testid={`boq-subtotal-final-${g.key}`}>{money(finalSumOf(g.lines), project.currency)}</Table.Td>
                    <Table.Td />
                  </Table.Tr>
                )}
              </Fragment>
            ))}
            {costs && (
              <Table.Tr className="font-semibold">
                <Table.Td colSpan={7} className="text-right">
                  {translate("BOQ Total", "إجمالي جدول الكميات")}
                </Table.Td>
                <Table.Td className="text-right tabular-nums" data-testid="boq-total">
                  {money(priced ? revision.boqTotal : null, project.currency)}
                </Table.Td>
                {canViewSupplierDiscount && <Table.Td />}
                <Table.Td />
                {showMarkup && <Table.Td colSpan={2} />}
                <Table.Td className={`text-right tabular-nums ${pricingDirty ? "text-amber-700" : ""}`} data-testid="boq-final-lines-total">
                  {money(priced ? finalSum : null, project.currency)}
                </Table.Td>
                <Table.Td />
              </Table.Tr>
            )}
          </Table.Tbody>
        </DataTable>
      </DataTableContainer>
      )}
      {(revision.removedLines?.length ?? 0) > 0 && (
        <Alert color="gray" variant="light" title={translate("Removed lines", "البنود المحذوفة")} data-testid="boq-removed-lines">
          <div className="flex flex-col gap-1">
            {revision.removedLines!.map((r) => (
              <div key={`${r.scopeKey || "main"}-${r.component}`} className="flex flex-wrap items-center gap-2 text-sm">
                <span>{r.component}</span>
                <span className="text-xs text-gray-500">{[r.byName, r.reason].filter(Boolean).join(" - ")}</span>
                {canEditBoq && !isLocked && (
                  <Button size="compact-xs" variant="light" disabled={!!busy || pricingDirty} loading={busy === `restore-${r.component}`} onClick={() => restoreLine(r.component)} data-testid="boq-restore-line">
                    {translate("Restore", "استعادة")}
                  </Button>
                )}
              </div>
            ))}
            {canEditBoq && !isLocked && (
              <Button size="compact-xs" variant="default" className="self-start" disabled={!!busy || pricingDirty} loading={busy === "restore-all"} onClick={() => write("restore-all", "generated-lines/restore-all", "POST")} data-testid="boq-restore-all">
                {translate("Restore all removed lines", "استعادة كل البنود المحذوفة")}
              </Button>
            )}
          </div>
        </Alert>
      )}

      <ErrorWithItemLinks error={error} />
      {canSetMarkup && !isLocked && (
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={saveLinePricing} loading={busy === "line-pricing"} color="teal" variant="light" disabled={!Object.keys(linePct).length || !!busy} data-testid="boq-save-line-pricing">
            {translate("Save category addition and discount", "حفظ إضافة الفئة والخصم")}
          </Button>
          {Object.keys(linePct).length > 0 && (
            <span className="text-xs text-amber-700">{translate("Saving re-prices the lines and resets earlier sign-offs on this revision.", "الحفظ يعيد تسعير البنود ويلغي التوقيعات السابقة على هذه النسخة.")}</span>
          )}
        </div>
      )}
      {selling && costs && priced && revision.pricing && revision.pricing.netExclVat != null && <BoqPriceSummary pricing={revision.pricing} lines={revision.boqLines} currency={project.currency} project={project} revision={revision} categories={categories} />}
      {selling && costs && priced && <GpAdjustmentCard project={project} revision={revision} onChanged={onChanged} />}
      {canSetTarget && targetPriceAvailable(project, revision, categories) && <TargetPriceControl revision={revision} currency={project.currency} onChanged={onChanged} disabled={pricingDirty} />}
      {/* Developer Note Rev 01, M4: the optional O&M (annual service) section - a separate fee under the EPC price. */}
      {selling && <OmSectionCard revision={revision} canEdit={projectTabAccess(roles, "proposal") === "edit" && project.outcome !== "Won"} />}
      {canEditBoq && (
        <Button onClick={handleSave} loading={loading && busy === "save"} color="teal" disabled={!Object.keys(overrides).length || !!busy || isLocked || pricingDirty} title={pricingDirty ? holdReason : undefined} className="self-start">
          {translate("Save Overrides", "حفظ التعديلات")}
        </Button>
      )}

      {lineModal && (
        <BoqLineModal opened={!!lineModal} onClose={() => setLineModal(null)} mode={lineModal} projectId={project._id} revisionId={revision._id} category={project.category} scopes={revision.extraScopes} categories={categories} units={boqUnits} currency={project.currency} canTypeCost={costEditor} onSaved={onChanged} />
      )}
      {generated && (
        <BoqGeneratedLineModal line={generated.line} action={generated.action} revisionId={revision._id} currency={project.currency} canTypeCost={costEditor} onClose={() => setGenerated(null)} onSaved={onChanged} />
      )}
      <CreatePrModal showPrices={costs} opened={!!prLine} onClose={() => setPrLine(null)} revisionId={revision._id} line={prLine} suppliers={suppliers} onCreated={onChanged} />
      {costs && <SupplierComparisonDrawer line={compareLine} revisionId={revision._id} currency={project.currency} canSelect={costEditor} locked={isLocked} onClose={() => setCompareFor(null)} onChanged={onChanged} />}
    </div>
  );
}
