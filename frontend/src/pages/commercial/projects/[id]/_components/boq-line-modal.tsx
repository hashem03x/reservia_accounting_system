import { useEffect, useState } from "react";
import { Alert, Autocomplete, Button, FileInput, NumberInput, Select, Switch, TextInput, Textarea } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import Modal from "@/components/ui/modal";
import { CategoryDetail, ExtraScopeKey, LineClassification, MaterialItem, ManualBoqLine, VatBasis } from "@/types/commercial";
import { notifyRecalculated } from "../../../_shared/recalcNotice";
import { categorySections } from "../../../_shared/categories";
import { BOQ_UNITS } from "../../../_shared/useFormOptions";
import { useClassificationOptions } from "./boq-classification";

export type BoqLineModalMode = { kind: "add" } | { kind: "edit"; line: ManualBoqLine } | { kind: "pick"; component: string; materialItemKey?: string | null; qty?: number | null };

export const OWN_WORK = "Reservia own work";
const WHOLE_UNITS = ["pc", "pcs", "set"];
const MAX_QUOTE_BYTES = 10 * 1024 * 1024;

type Scope = { key: ExtraScopeKey; category: string };

/**
 * Add or edit a manual BOQ line (DE-CR-CAT-01 table 5.2), or pick the Price Book item of the DC Circuit
 * Breaker line. A project with no revision saves through the project route, which creates revision 1. A
 * cost may be left blank ("Price needed"); fields that do not apply to the line are hidden.
 */
export default function BoqLineModal({
  opened,
  onClose,
  mode,
  projectId,
  revisionId,
  category,
  scopes = [],
  categories,
  units = BOQ_UNITS,
  currency,
  canTypeCost,
  onSaved,
}: {
  opened: boolean;
  onClose: () => void;
  mode: BoqLineModalMode;
  projectId: string;
  revisionId?: string | null;
  category: string;
  /** Extra scopes of a combined project: the line then says which scope it belongs to. */
  scopes?: Scope[];
  categories?: CategoryDetail[];
  units?: string[];
  currency: string;
  canTypeCost: boolean;
  onSaved: () => void;
}) {
  const { translate, language } = useLanguage();
  const { privateRequest, loading, setLoading, error, setError } = useDataHandler<null>({ initialData: null });
  const editing = mode.kind === "edit" ? mode.line : null;
  const picking = mode.kind === "pick";
  const [component, setComponent] = useState("");
  const [scopeKey, setScopeKey] = useState("main");
  const [section, setSection] = useState<string | null>(null);
  const [customerDescription, setCustomerDescription] = useState("");
  const [brandModel, setBrandModel] = useState("");
  const [unit, setUnit] = useState("pc");
  const [qty, setQty] = useState<number | "">("");
  const [itemKey, setItemKey] = useState<string | null>(null);
  const [unitCost, setUnitCost] = useState<number | "">("");
  const [zeroReason, setZeroReason] = useState("");
  const [vatBasis, setVatBasis] = useState<VatBasis>("not_stated");
  const [supplier, setSupplier] = useState("");
  const [quoteDate, setQuoteDate] = useState("");
  const [quoteValidUntil, setQuoteValidUntil] = useState("");
  const [quoteFile, setQuoteFile] = useState<{ attachmentId: string; name: string } | null>(null);
  const [newFile, setNewFile] = useState<File | null>(null);
  const [showToCustomer, setShowToCustomer] = useState(true);
  const [byClient, setByClient] = useState(false);
  const [classification, setClassification] = useState<LineClassification>("included");
  const classificationOptions = useClassificationOptions();
  const [internalNote, setInternalNote] = useState("");
  const [search, setSearch] = useState("");
  const [items, setItems] = useState<MaterialItem[]>([]);
  const [suppliers, setSuppliers] = useState<string[]>([]);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!opened) return;
    setError("");
    setFieldErrors({});
    setSearch("");
    setNewFile(null);
    const l = mode.kind === "edit" ? mode.line : null;
    setComponent(mode.kind === "pick" ? mode.component : l?.component || "");
    setScopeKey(l?.scopeKey || "main");
    setSection(l?.section || null);
    setCustomerDescription(l?.customerDescription || "");
    setBrandModel(l?.brandModel || "");
    setUnit(l?.unit || "pc");
    setQty(mode.kind === "pick" ? mode.qty || "" : (l?.qty ?? ""));
    setItemKey(mode.kind === "pick" ? mode.materialItemKey || null : l?.materialItemKey || null);
    setUnitCost(l?.typedUnitCost ?? l?.unitPrice ?? "");
    setZeroReason(l?.zeroCostReason || "");
    setVatBasis(l?.vatBasis || "not_stated");
    setSupplier(l?.ownWork ? OWN_WORK : l?.supplierNameTyped || "");
    setQuoteDate(l?.quoteDate?.slice(0, 10) || "");
    setQuoteValidUntil(l?.quoteValidUntil?.slice(0, 10) || "");
    setQuoteFile(l?.quoteFile || null);
    setShowToCustomer(l?.showToCustomer !== false);
    setByClient(l?.byClient === true);
    setClassification(l?.classification || "included");
    setInternalNote(l?.internalNote || "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened, mode]);

  // Server-side Price Book search (any category; "DC Breaker" first for the DC breaker line).
  useEffect(() => {
    if (!opened) return;
    let canceled = false;
    const t = setTimeout(() => {
      const params: Record<string, string> = { limit: "50", ...(search.trim() ? { keyword: search.trim() } : {}), ...(picking && !search.trim() ? { category: "DC Breaker" } : {}) };
      privateRequest({ url: "commercial/materials", params, language })
        .then((res) => {
          if (!canceled) setItems((res.data as MaterialItem[]) || []);
        })
        .catch(() => {
          if (!canceled) setItems([]);
        });
    }, 250);
    return () => {
      canceled = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened, search, picking]);

  useEffect(() => {
    if (!opened || picking) return;
    Promise.resolve(privateRequest({ url: "commercial/suppliers", language }))
      .then((res) => setSuppliers(((res?.data || []) as { legalName?: string; status?: string }[]).filter((s) => s.legalName && ["Approved", "Conditional"].includes(s.status || "")).map((s) => s.legalName!)))
      .catch(() => setSuppliers([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened, picking]);

  const selected = items.find((m) => m.key === itemKey) || null;
  const itemOptions = [
    ...(itemKey && !selected ? [{ value: itemKey, label: itemKey }] : []),
    ...items.map((m) => ({ value: m.key, label: `${m.brand} ${m.model}${m.spec ? ` - ${m.spec}` : ""} (${m.category})` })),
  ].filter((o, i, a) => a.findIndex((x) => x.value === o.value) === i);

  const lineCategory = scopes.find((s) => s.key === scopeKey)?.category || category;
  const sectionOptions = categorySections(lineCategory, categories).map((s) => ({ value: s.key, label: translate(s.en, s.ar) }));
  const unitOptions = units.includes(unit) || !unit ? units : [...units, unit];
  // What applies to this line: a Price Book item prices itself, a client line has no cost or supplier.
  const typed = !picking && !itemKey && !byClient;
  const costShown = typed && canTypeCost;
  const zeroCost = costShown && unitCost === 0;
  const quoteShown = typed && supplier !== OWN_WORK;

  function validate() {
    const errs: Record<string, string> = {};
    if (!picking) {
      if (!component.trim()) errs.component = translate("Enter the item name.", "أدخل اسم البند.");
      if (!section) errs.section = translate("Choose the section.", "اختر القسم.");
      if (!customerDescription.trim()) errs.customerDescription = translate("Enter the customer description.", "أدخل الوصف للعميل.");
      if (!unit) errs.unit = translate("Choose the unit.", "اختر الوحدة.");
    }
    if (!(typeof qty === "number" && qty > 0)) errs.qty = translate("Quantity must be above 0.", "يجب أن تكون الكمية أكبر من صفر.");
    else if (WHOLE_UNITS.includes(unit) && !picking && !Number.isInteger(qty)) errs.qty = translate("Whole numbers only for pc and set.", "أعداد صحيحة فقط للقطعة والطقم.");
    else if (Math.abs(Math.round(qty * 100) - qty * 100) >= 1e-6) errs.qty = translate("At most two decimals.", "منزلتان عشريتان بحد أقصى.");
    if (picking && !itemKey) errs.item = translate("Choose a Price Book item.", "اختر بنداً من قائمة الأسعار.");
    if (zeroCost && !zeroReason.trim()) errs.zeroReason = translate("A cost of 0 needs a reason.", "التكلفة صفر تحتاج سبباً.");
    if (quoteShown && quoteDate && quoteValidUntil && quoteValidUntil < quoteDate) errs.quoteValidUntil = translate("Valid until is before the quote date.", "تاريخ الصلاحية قبل تاريخ العرض.");
    if (newFile && newFile.size > MAX_QUOTE_BYTES) errs.quoteFile = translate("The file is larger than 10 MB.", "الملف أكبر من 10 ميجابايت.");
    setFieldErrors(errs);
    return !Object.keys(errs).length;
  }

  /** The quote file is kept with the project's attachments; the line stores its id and name. */
  async function uploadQuote(file: File) {
    const form = new FormData();
    form.append("files", file, file.name);
    const res = await privateRequest({ url: `commercial/projects/${projectId}/attachments`, method: "POST", data: form, language });
    const rows = (res.data || []) as { _id: string; originalName: string }[];
    const saved = [...rows].reverse().find((a) => a.originalName === file.name) || rows[rows.length - 1];
    if (!saved) throw new Error(translate("The quote file was not saved.", "لم يتم حفظ ملف العرض."));
    return { attachmentId: saved._id, name: saved.originalName };
  }

  function save() {
    if (!validate()) return;
    const excluding = !picking && !byClient && classification === "excluded" && editing?.classification !== "excluded";
    if (excluding && !window.confirm(translate("Exclude this line? It will not be offered and counts in no total.", "استبعاد هذا البند؟ لن يُعرض على العميل ولن يُحتسب في أي إجمالي."))) return;
    handleRequest(language, setLoading, setError, async () => {
      let res;
      if (picking) {
        res = await privateRequest({ url: `commercial/revisions/${revisionId}/boq-lines/${encodeURIComponent(mode.component)}/item`, method: "PUT", data: { materialItemKey: itemKey, qty }, language });
      } else {
        let file = quoteShown ? quoteFile : null;
        if (quoteShown && newFile) {
          file = await uploadQuote(newFile);
          // Kept, so a retry after a refused line does not upload the file twice.
          setQuoteFile(file);
          setNewFile(null);
        }
        const data = {
          component: component.trim(),
          section,
          customerDescription: customerDescription.trim(),
          brandModel: brandModel.trim(),
          unit,
          qty,
          materialItemKey: itemKey,
          byClient,
          // A line left to the client is neither optional nor excluded.
          classification: byClient ? "included" : classification,
          showToCustomer,
          internalNote: internalNote.trim(),
          ...(scopes.length ? { scopeKey } : {}),
          ...(costShown ? { unitPrice: unitCost === "" ? null : unitCost, vatBasis, zeroCostReason: zeroCost ? zeroReason.trim() : "" } : {}),
          ...(typed
            ? {
                ownWork: supplier === OWN_WORK,
                supplierNameTyped: supplier === OWN_WORK ? "" : supplier.trim(),
                quoteDate: quoteShown && quoteDate ? quoteDate : null,
                quoteValidUntil: quoteShown && quoteValidUntil ? quoteValidUntil : null,
                quoteFile: file,
              }
            : {}),
        };
        res = editing
          ? await privateRequest({ url: `commercial/revisions/${revisionId}/manual-lines/${editing._id}`, method: "PATCH", data, language })
          : await privateRequest({ url: revisionId ? `commercial/revisions/${revisionId}/manual-lines` : `commercial/projects/${projectId}/manual-lines`, method: "POST", data, language });
      }
      notifyRecalculated({ language, translate, response: res, currency });
      onClose();
      onSaved();
    });
  }

  const title = picking
    ? translate(`${mode.component}: choose the Price Book item`, `${mode.component}: اختر بند قائمة الأسعار`)
    : editing
      ? translate("Edit BOQ line", "تعديل بند جدول الكميات")
      : translate("Add BOQ line", "إضافة بند لجدول الكميات");

  const itemSelect = (
    <Select
      label={translate("Price Book item", "بند قائمة الأسعار")}
      placeholder={translate("Search the Price Book", "ابحث في قائمة الأسعار")}
      data={itemOptions}
      value={itemKey}
      onChange={(v) => {
        setItemKey(v);
        const m = items.find((x) => x.key === v);
        if (!m || picking) return;
        if (m.unit) setUnit(m.unit);
        setComponent((c) => c || `${m.brand} ${m.model}`.trim().slice(0, 120));
        setBrandModel((b) => b || `${m.brand} ${m.model}`.trim().slice(0, 160));
      }}
      searchable
      clearable={!picking}
      searchValue={search}
      onSearchChange={setSearch}
      filter={({ options }) => options}
      nothingFoundMessage={translate("No Price Book item found", "لا يوجد بند مطابق")}
      required={picking}
      error={fieldErrors.item}
      data-testid="boq-line-item"
    />
  );
  const qtyInput = (
    <NumberInput label={translate("Quantity", "الكمية")} min={0} decimalScale={2} value={qty} onChange={(v) => setQty(v === "" ? "" : Number(v))} required error={fieldErrors.qty} data-testid="boq-line-qty" />
  );

  return (
    <Modal opened={opened} onClose={onClose} title={title} size="lg">
      <div className="flex flex-col gap-3" data-testid="boq-line-modal">
        <p className="text-xs text-gray-600">
          {picking
            ? translate(
                "No automatic sizing rule exists for this line: choose the item and enter the quantity. It is priced from the Price Book (best valid supplier price, supplier comparison and switching), with the line's category addition and discount.",
                "لا توجد قاعدة تحجيم تلقائية لهذا البند: اختر البند وأدخل الكمية. يُسعّر من قائمة الأسعار (أفضل سعر مورد صالح ومقارنة الموردين) مع إضافة الفئة والخصم الخاصين بالبند."
              )
            : translate(
                "The line is saved with this revision and kept by Recalculate BOQ. Choose a Price Book item to price it from supplier offers, or enter a unit cost. A cost left blank shows \"Price needed\".",
                "يُحفظ البند مع هذه النسخة ويبقى عند إعادة حساب جدول الكميات. اختر بنداً من قائمة الأسعار أو أدخل تكلفة الوحدة. التكلفة الفارغة تظهر \"السعر مطلوب\"."
              )}
        </p>
        {picking ? (
          <>
            {itemSelect}
            {qtyInput}
          </>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {scopes.length > 0 && (
                <Select
                  className="sm:col-span-2"
                  label={translate("Scope", "النطاق")}
                  data={[{ value: "main", label: category }, ...scopes.map((s) => ({ value: s.key, label: s.category }))]}
                  value={scopeKey}
                  allowDeselect={false}
                  onChange={(v) => {
                    setScopeKey(v || "main");
                    setSection(null);
                  }}
                />
              )}
              <Select label={translate("Section", "القسم")} data={sectionOptions} value={section} onChange={setSection} required error={fieldErrors.section} data-testid="boq-line-section" />
              <TextInput label={translate("Item name", "اسم البند")} value={component} maxLength={120} onChange={(e) => setComponent(e.target.value)} required error={fieldErrors.component} data-testid="boq-line-name" />
              <TextInput className="sm:col-span-2" label={translate("Customer description", "الوصف للعميل")} description={translate("Printed on the customer copy when the line is visible.", "يُطبع في نسخة العميل عندما يكون البند ظاهراً.")} value={customerDescription} maxLength={300} onChange={(e) => setCustomerDescription(e.target.value)} required error={fieldErrors.customerDescription} data-testid="boq-line-customer-description" />
              <TextInput label={translate("Brand and model", "الماركة والموديل")} value={brandModel} maxLength={160} onChange={(e) => setBrandModel(e.target.value)} />
              {!byClient && (
                <Select
                  className="sm:col-span-2"
                  label={translate("In the offer", "في العرض")}
                  description={translate("Optional is priced separately; excluded is listed under exclusions and counts in no total.", "الاختياري يُسعّر منفصلاً؛ المستبعد يُدرج ضمن الاستثناءات ولا يدخل في أي إجمالي.")}
                  data={classificationOptions}
                  value={classification}
                  onChange={(v) => setClassification((v as LineClassification) || "included")}
                  allowDeselect={false}
                  data-testid="boq-line-class-field"
                />
              )}
            </div>
            {!byClient && itemSelect}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {qtyInput}
              <Select label={translate("Unit", "الوحدة")} data={unitOptions} value={unit} onChange={(v) => setUnit(v || "")} allowDeselect={false} searchable required error={fieldErrors.unit} data-testid="boq-line-unit" />
              {costShown && (
                <>
                  <NumberInput label={translate(`Unit cost (${currency})`, `تكلفة الوحدة (${currency})`)} description={translate("May be left blank while drafting.", "يمكن تركها فارغة أثناء الإعداد.")} min={0} decimalScale={2} thousandSeparator="," value={unitCost} onChange={(v) => setUnitCost(v === "" ? "" : Number(v))} data-testid="boq-line-unit-cost" />
                  <Select
                    label={translate("VAT basis", "أساس الضريبة")}
                    description={translate("Not stated is treated as excluding VAT.", "غير المحدد يُعامل كغير شامل الضريبة.")}
                    data={[
                      { value: "excl", label: translate("Excludes VAT", "بدون الضريبة") },
                      { value: "incl", label: translate("Includes VAT", "شامل الضريبة") },
                      { value: "not_stated", label: translate("Not stated", "غير محدد") },
                    ]}
                    value={vatBasis}
                    allowDeselect={false}
                    onChange={(v) => setVatBasis((v as VatBasis) || "not_stated")}
                    data-testid="boq-line-vat"
                  />
                </>
              )}
              {zeroCost && (
                <TextInput className="sm:col-span-2" label={translate("Reason for the 0 cost", "سبب التكلفة صفر")} value={zeroReason} maxLength={300} onChange={(e) => setZeroReason(e.target.value)} required error={fieldErrors.zeroReason} data-testid="boq-line-zero-reason" />
              )}
              {typed && (
                <Autocomplete className="sm:col-span-2" label={translate("Supplier", "المورد")} description={translate("Pick a supplier, type a new name, or \"Reservia own work\".", "اختر مورداً أو اكتب اسماً جديداً أو \"Reservia own work\".")} data={[OWN_WORK, ...Array.from(new Set(suppliers))]} value={supplier} onChange={setSupplier} maxLength={160} data-testid="boq-line-supplier-name" />
              )}
              {quoteShown && (
                <>
                  <TextInput type="date" label={translate("Quote date", "تاريخ العرض")} value={quoteDate} onChange={(e) => setQuoteDate(e.target.value)} data-testid="boq-line-quote-date" />
                  <TextInput type="date" label={translate("Valid until", "صالح حتى")} value={quoteValidUntil} onChange={(e) => setQuoteValidUntil(e.target.value)} error={fieldErrors.quoteValidUntil} data-testid="boq-line-quote-valid" />
                  <FileInput
                    className="sm:col-span-2"
                    label={translate("Quote file", "ملف عرض السعر")}
                    description={quoteFile ? `${translate("Attached", "مرفق")}: ${quoteFile.name}` : translate("PDF or image, kept with the project attachments.", "PDF أو صورة، تُحفظ مع مرفقات المشروع.")}
                    accept="application/pdf,image/jpeg,image/png,image/webp"
                    value={newFile}
                    onChange={setNewFile}
                    error={fieldErrors.quoteFile}
                    clearable
                  />
                </>
              )}
            </div>
            {typed && !canTypeCost && (
              <Alert color="gray" variant="light">
                {translate("A typed unit cost is set by the Technical Engineer or the MD - without one the line shows \"Price needed\".", "تكلفة الوحدة يحددها المهندس الفني أو العضو المنتدب - بدونها يظهر البند \"السعر مطلوب\".")}
              </Alert>
            )}
            <div className="flex flex-wrap gap-4">
              <Switch label={translate("Show to customer", "يظهر للعميل")} description={translate("No keeps the cost and hides the line.", "لا: تبقى التكلفة ويُخفى البند.")} checked={showToCustomer} onChange={(e) => setShowToCustomer(e.currentTarget.checked)} data-testid="boq-line-show" />
              <Switch label={translate("Done by the client", "ينفذه العميل")} description={translate("Zero cost, printed as an exclusion.", "بدون تكلفة، يُطبع ضمن الاستثناءات.")} checked={byClient} onChange={(e) => { setByClient(e.currentTarget.checked); if (e.currentTarget.checked) setItemKey(null); }} data-testid="boq-line-by-client" />
            </div>
            <Textarea label={translate("Internal note", "ملاحظة داخلية")} description={translate("Never printed on a customer copy.", "لا تُطبع أبداً في نسخة العميل.")} value={internalNote} maxLength={1000} autosize minRows={2} onChange={(e) => setInternalNote(e.currentTarget.value)} data-testid="boq-line-note" />
          </>
        )}
        {error && <p className="text-sm text-red-600">{error}</p>}
        <p className="text-xs text-amber-700">{translate("Saving recalculates this revision and resets earlier sign-offs where the figures change.", "الحفظ يعيد حساب هذه النسخة ويلغي التوقيعات السابقة إن تغيرت الأرقام.")}</p>
        <Button onClick={save} loading={loading} color="teal" data-testid="boq-line-save">
          {picking ? translate("Use this item", "استخدام هذا البند") : editing ? translate("Save line", "حفظ البند") : translate("Add line", "إضافة البند")}
        </Button>
      </div>
    </Modal>
  );
}
