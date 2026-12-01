import { useEffect, useState } from "react";
import { Alert, Button, NumberInput, Select, TextInput } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import Modal from "@/components/ui/modal";
import { MaterialItem, ManualBoqLine } from "@/types/commercial";
import { notifyRecalculated } from "../../../_shared/recalcNotice";

export type BoqLineModalMode = { kind: "add" } | { kind: "edit"; line: ManualBoqLine } | { kind: "pick"; component: string; materialItemKey?: string | null; qty?: number | null };

/**
 * 1 Dec 2026 (requirement 6): add or edit a BOQ line on the BOQ tab, or pick the Price Book item of the DC
 * Circuit Breaker line. The line is stored on the revision and rebuilt into the BOQ by the server on every
 * calculation - priced from the chosen Price Book item (supplier comparison and switching like any line) or
 * from a typed unit cost (Technical Engineer / MD only). Saving recalculates the revision.
 */
export default function BoqLineModal({
  opened,
  onClose,
  mode,
  revisionId,
  currency,
  canTypeCost,
  onSaved,
}: {
  opened: boolean;
  onClose: () => void;
  mode: BoqLineModalMode;
  revisionId: string;
  currency: string;
  canTypeCost: boolean;
  onSaved: () => void;
}) {
  const { translate, language } = useLanguage();
  const { privateRequest, loading, setLoading, error, setError } = useDataHandler<null>({ initialData: null });
  const editing = mode.kind === "edit" ? mode.line : null;
  const picking = mode.kind === "pick";
  const [component, setComponent] = useState("");
  const [description, setDescription] = useState("");
  const [costGroup, setCostGroup] = useState("");
  const [unit, setUnit] = useState("pcs");
  const [qty, setQty] = useState<number | "">("");
  const [itemKey, setItemKey] = useState<string | null>(null);
  const [unitPrice, setUnitPrice] = useState<number | "">("");
  const [search, setSearch] = useState("");
  const [items, setItems] = useState<MaterialItem[]>([]);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!opened) return;
    setError("");
    setFieldErrors({});
    setSearch("");
    if (mode.kind === "edit") {
      const l = mode.line;
      setComponent(l.component);
      setDescription(l.description || "");
      setCostGroup(l.costGroup || "");
      setUnit(l.unit);
      setQty(l.qty);
      setItemKey(l.materialItemKey || null);
      setUnitPrice(typeof l.unitPrice === "number" ? l.unitPrice : "");
    } else {
      setComponent(mode.kind === "pick" ? mode.component : "");
      setDescription("");
      setCostGroup("");
      setUnit("pcs");
      setQty(mode.kind === "pick" && mode.qty ? mode.qty : "");
      setItemKey(mode.kind === "pick" ? mode.materialItemKey || null : null);
      setUnitPrice("");
    }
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

  const selected = items.find((m) => m.key === itemKey) || null;
  const itemOptions = [
    ...(itemKey && !selected ? [{ value: itemKey, label: itemKey }] : []),
    ...items.map((m) => ({ value: m.key, label: `${m.brand} ${m.model}${m.spec ? ` - ${m.spec}` : ""} (${m.category})` })),
  ].filter((o, i, a) => a.findIndex((x) => x.value === o.value) === i);

  function validate() {
    const errs: Record<string, string> = {};
    if (!picking && !component.trim()) errs.component = translate("Enter the item name.", "أدخل اسم البند.");
    if (!picking && !unit.trim()) errs.unit = translate("Enter the unit of measurement.", "أدخل وحدة القياس.");
    if (!(typeof qty === "number" && qty > 0)) errs.qty = translate("Quantity must be above 0.", "يجب أن تكون الكمية أكبر من صفر.");
    if (picking && !itemKey) errs.item = translate("Choose a Price Book item.", "اختر بنداً من قائمة الأسعار.");
    if (!picking && !itemKey && unitPrice === "") errs.item = canTypeCost ? translate("Choose a Price Book item or enter the unit cost.", "اختر بنداً من قائمة الأسعار أو أدخل تكلفة الوحدة.") : translate("Choose a Price Book item.", "اختر بنداً من قائمة الأسعار.");
    setFieldErrors(errs);
    return !Object.keys(errs).length;
  }

  function save() {
    if (!validate()) return;
    handleRequest(language, setLoading, setError, async () => {
      let res;
      if (picking) {
        res = await privateRequest({ url: `commercial/revisions/${revisionId}/boq-lines/${encodeURIComponent(mode.component)}/item`, method: "PUT", data: { materialItemKey: itemKey, qty }, language });
      } else {
        const data = { component: component.trim(), description: description.trim(), costGroup: costGroup.trim() || null, unit: unit.trim(), qty, materialItemKey: itemKey, ...(itemKey ? {} : { unitPrice: unitPrice === "" ? undefined : unitPrice }) };
        res = editing
          ? await privateRequest({ url: `commercial/revisions/${revisionId}/manual-lines/${editing._id}`, method: "PATCH", data, language })
          : await privateRequest({ url: `commercial/revisions/${revisionId}/manual-lines`, method: "POST", data, language });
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
                "The line is saved with this revision and kept by Recalculate BOQ. Choose a Price Book item to price it from supplier offers, or enter a unit cost.",
                "يُحفظ البند مع هذه النسخة ويبقى عند إعادة حساب جدول الكميات. اختر بنداً من قائمة الأسعار لتسعيره من عروض الموردين، أو أدخل تكلفة الوحدة."
              )}
        </p>
        {!picking && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <TextInput label={translate("Item name", "اسم البند")} value={component} maxLength={120} onChange={(e) => setComponent(e.target.value)} required error={fieldErrors.component} data-testid="boq-line-name" />
            <TextInput label={translate("Category", "الفئة")} placeholder={translate("e.g. Accessories", "مثال: ملحقات")} value={costGroup} maxLength={60} onChange={(e) => setCostGroup(e.target.value)} />
            <TextInput className="sm:col-span-2" label={translate("Description", "الوصف")} value={description} maxLength={300} onChange={(e) => setDescription(e.target.value)} />
          </div>
        )}
        <Select
          label={translate("Price Book item", "بند قائمة الأسعار")}
          placeholder={translate("Search the Price Book", "ابحث في قائمة الأسعار")}
          data={itemOptions}
          value={itemKey}
          onChange={(v) => {
            setItemKey(v);
            const m = items.find((x) => x.key === v);
            if (m && !picking && m.unit) setUnit(m.unit);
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
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <NumberInput label={translate("Quantity", "الكمية")} min={0} value={qty} onChange={(v) => setQty(v === "" ? "" : Number(v))} required error={fieldErrors.qty} data-testid="boq-line-qty" />
          {!picking && <TextInput label={translate("Unit", "الوحدة")} value={unit} maxLength={20} onChange={(e) => setUnit(e.target.value)} required error={fieldErrors.unit} data-testid="boq-line-unit" />}
          {!picking && !itemKey && canTypeCost && (
            <NumberInput label={translate(`Unit cost (${currency})`, `تكلفة الوحدة (${currency})`)} min={0} decimalScale={2} thousandSeparator="," value={unitPrice} onChange={(v) => setUnitPrice(v === "" ? "" : Number(v))} data-testid="boq-line-unit-cost" />
          )}
        </div>
        {!picking && !itemKey && !canTypeCost && (
          <Alert color="gray" variant="light">
            {translate("A typed unit cost is set by the Technical Engineer or the MD - choose a Price Book item.", "تكلفة الوحدة يحددها المهندس الفني أو العضو المنتدب - اختر بنداً من قائمة الأسعار.")}
          </Alert>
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
