import { useEffect, useState } from "react";
import { Alert, Button, MultiSelect, NumberInput, Select, Switch, TextInput } from "@mantine/core";
import { useSystemAccess } from "@/context/SystemAccessContext";
import { useLanguage } from "@/context/LanguageContext";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import Modal from "@/components/ui/modal";
import { MaterialItem } from "@/types/commercial";
import { Product } from "@/types/product";
import ProductSearch from "@/components/global/product-search";
import usePricingAccess from "../../_shared/usePricingAccess";

// Editing the price here APPENDS to the material's priceHistory (materialController.js), never
// overwrites it - a project revision that already resolved this item's price at an earlier value
// keeps that value, per the project's own "price updates never change an issued quotation" rule.
type SpecField = { key: string; label: string; unit: string; required: boolean; positive?: boolean; negative?: boolean; type?: "text" | "choice" | "list"; options?: string[] };
type SpecValue = number | string | string[];
type EditableMaterial = MaterialItem & { calcMissing?: string[]; approvable?: boolean; waitingApproval?: boolean };
// A4: where the MD may set "Approved for pricing" (backend utils/commercial/itemRating.js).
const APPROVABLE = ["AC Breaker", "DC Breaker", "Electrical Protection", "MC4 Connectors", "Cable Lug", "Cable Tray", "Accessories", "Mounting Structure", "Metallic Panel", "Submersible Pump", "Pump Motor", "Pipe", "Well Accessories"];
let specFieldsCache: Record<string, SpecField[]> | null = null;

export default function EditMaterialModal({ opened, onClose, material, onSaved }: { opened: boolean; onClose: () => void; material: EditableMaterial | null; onSaved: () => void }) {
  const { translate, language } = useLanguage();
  const { canSeeCosts: showMoney } = usePricingAccess();
  const [unitPrice, setUnitPrice] = useState<number>(0);
  // ERP BOQ mapping fix: the real catalog Product this Price Book item corresponds to - used by
  // wonToErpService.js#buildErpBoqLines as the one trustworthy match for a Won deal's BOQ transfer.
  const [erpProduct, setErpProduct] = useState<Product | null>(null);
  const { privateRequest, loading, setLoading, error, setError } = useDataHandler<null>({ initialData: null });
  // Technical data the design engines size with (backend utils/commercial/engineSpecs.js). A module or
  // inverter a supplier upload created has its rated value only and stays PLACEHOLDER - unusable in a
  // calculation - until this is completed; saving it complete makes the item Available.
  const [specFields, setSpecFields] = useState<Record<string, SpecField[]> | null>(specFieldsCache);
  const [specs, setSpecs] = useState<Record<string, SpecValue>>({});
  const { systems } = useSystemAccess();
  const isMd = systems?.COMMERCIAL?.role === "md";
  const [approved, setApproved] = useState(false);

  useEffect(() => {
    if (specFieldsCache) return;
    privateRequest({ url: "commercial/materials/spec-fields", language })
      .then((res) => {
        specFieldsCache = res.data as Record<string, SpecField[]>;
        setSpecFields(specFieldsCache);
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const fields = (material && specFields?.[material.category]) || [];
  const original = (k: string) => {
    const v = material?.attrs?.[k] as unknown;
    return typeof v === "number" || typeof v === "string" || Array.isArray(v) ? (v as SpecValue) : "";
  };

  useEffect(() => {
    if (!material) return;
    setUnitPrice(material.unitPrice);
    setSpecs(Object.fromEntries(Object.entries(material.attrs || {}).filter(([, v]) => typeof v === "number" || typeof v === "string" || Array.isArray(v))) as Record<string, SpecValue>);
    setApproved(!!material.approvedForPricing);
    // ProductSearch only ever reads `_id`/`title` to render its picker (see components/global/
    // product-search) - this API response is already the real product, just not the full shape,
    // so the remaining required fields are never read rather than fabricated with fake values.
    setErpProduct(
      material.erpProduct
        ? ({ _id: material.erpProduct._id, type: "product", title: material.erpProduct.title, sku: material.erpProduct.sku || undefined, model: material.erpProduct.model || undefined } as Product)
        : null
    );
  }, [material]);

  function handleSave() {
    if (!material) return;
    handleRequest(language, setLoading, setError, async () => {
      const changed = fields.filter((f) => JSON.stringify(specs[f.key] ?? "") !== JSON.stringify(original(f.key)));
      const attrs = changed.length ? Object.fromEntries(fields.map((f) => [f.key, specs[f.key] === "" || specs[f.key] === undefined ? null : specs[f.key]])) : undefined;
      // Pricing confidentiality: only a pricing role sends (and sees) the price.
      await privateRequest({ url: `commercial/materials/${material._id}`, method: "PATCH", data: { ...(showMoney ? { unitPrice } : {}), erpProduct: erpProduct?._id || null, ...(attrs ? { attrs } : {}) }, language });
      // A4: the MD's "Approved for pricing" is its own audited action.
      if (isMd && approved !== !!material.approvedForPricing) {
        await privateRequest({ url: `commercial/materials/${material._id}/approved-for-pricing`, method: "PATCH", data: { approved }, language });
      }
      onClose();
      onSaved();
    });
  }

  if (!material) return null;

  return (
    <Modal opened={opened} onClose={onClose} title={`${material.brand} ${material.model}`}>
      <div className="flex flex-col gap-3">
        <p className="text-xs text-gray-500">
          {translate("Source", "المصدر")}: {material.sourceWorkbook} - {material.sourceSheet}
        </p>
        {showMoney && <NumberInput label={translate("Unit Price", "سعر الوحدة")} value={unitPrice} onChange={(v) => setUnitPrice((v as number) || 0)} suffix={` ${material.currency}`} />}
        <ProductSearch
          label={translate("Linked ERP product", "المنتج المرتبط في النظام")}
          description={translate("Used to transfer this item's BOQ lines into the ERP project when a deal is Won. Leave unset until Purchasing confirms the match.", "يُستخدم لترحيل بنود الكميات لهذا البند إلى مشروع النظام عند ربح الصفقة. اتركه دون ربط حتى يؤكد قسم المشتريات التطابق.")}
          product={erpProduct}
          setProduct={setErpProduct}
          placeholder={translate("Search the ERP product catalog...", "ابحث في كتالوج منتجات النظام...")}
        />
        {fields.length > 0 && (
          <div className="flex flex-col gap-2" data-testid="material-specs">
            <p className="text-sm font-semibold">{translate("Technical data (used by the design calculation)", "البيانات الفنية (تستخدم في حساب التصميم)")}</p>
            {material.missingSpecs && material.missingSpecs.length > 0 && (
              <Alert color="orange" variant="light" data-testid="material-specs-missing">
                {translate(
                  `Not usable in a calculation yet - missing: ${material.missingSpecs.join(", ")}. Enter them from the datasheet; the item becomes Available when complete.`,
                  `لا يمكن استخدامه في الحساب بعد - ناقص: ${material.missingSpecs.join("، ")}. أدخلها من نشرة البيانات؛ يصبح البند متاحاً عند اكتمالها.`
                )}
              </Alert>
            )}
            {!!material.calcMissing?.length && (
              <Alert color="yellow" variant="light" data-testid="material-specs-needed">
                {translate(
                  `The calculation needs: ${material.calcMissing.join(", ")}. The item can still be added to a BOQ by hand.`,
                  `يحتاج الحساب إلى: ${material.calcMissing.join("، ")}. يمكن مع ذلك إضافة البند يدوياً إلى جدول الكميات.`
                )}
              </Alert>
            )}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {fields.map((f) =>
                f.type === "choice" ? (
                  <Select key={f.key} size="sm" clearable label={f.label} data={f.options} value={(specs[f.key] as string) || null} onChange={(v) => setSpecs((s) => ({ ...s, [f.key]: v || "" }))} data-testid={`spec-${f.key}`} />
                ) : f.type === "list" ? (
                  <MultiSelect key={f.key} size="sm" label={f.label} data={f.options} value={Array.isArray(specs[f.key]) ? (specs[f.key] as string[]) : []} onChange={(v) => setSpecs((s) => ({ ...s, [f.key]: v }))} data-testid={`spec-${f.key}`} />
                ) : f.type === "text" ? (
                  <TextInput key={f.key} size="sm" label={f.label} value={String(specs[f.key] ?? "")} onChange={(e) => setSpecs((s) => ({ ...s, [f.key]: e.currentTarget.value }))} data-testid={`spec-${f.key}`} />
                ) : (
                <NumberInput
                  key={f.key}
                  size="sm"
                  label={`${f.label}${f.unit ? ` (${f.unit})` : ""}`}
                  required={f.required}
                  decimalScale={4}
                  allowNegative={!!f.negative}
                  min={f.negative ? undefined : 0}
                  max={f.negative ? 0 : undefined}
                  hideControls
                  value={(specs[f.key] as number | string | undefined) ?? ""}
                  onChange={(v) => setSpecs((s) => ({ ...s, [f.key]: v === "" ? "" : Number(v) }))}
                  data-testid={`spec-${f.key}`}
                />
                )
              )}
            </div>
          </div>
        )}
        {isMd && (material.approvable ?? APPROVABLE.includes(material.category)) && (
          <Switch
            label={translate("Approved for pricing", "معتمد للتسعير")}
            description={translate("The engine may use this price with the minimum data (rated value and unit) while technical data is missing.", "يمكن للمحرك استخدام هذا السعر بالحد الأدنى من البيانات (القيمة المقننة والوحدة) أثناء نقص البيانات الفنية.")}
            checked={approved}
            onChange={(e) => setApproved(e.currentTarget.checked)}
            data-testid="material-approved-for-pricing"
          />
        )}
        {material.waitingApproval && (
          <Alert color="orange" variant="light" data-testid="material-waiting-approval">
            {translate(
              "Waiting for approval: saved from a manual BOQ line. Other projects can use it once it is approved for pricing.",
              "في انتظار الاعتماد: محفوظ من بند يدوي في جدول كميات. يمكن للمشروعات الأخرى استخدامه بعد اعتماده للتسعير."
            )}
          </Alert>
        )}
        {error && <p className="text-sm text-red-600">{error}</p>}
        <Button onClick={handleSave} loading={loading} color="teal" fullWidth>
          {translate("Save", "حفظ")}
        </Button>
      </div>
    </Modal>
  );
}
