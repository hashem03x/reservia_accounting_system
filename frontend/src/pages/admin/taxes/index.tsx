import { useEffect, useState } from "react";
import { Badge, Button, Modal, MultiSelect, NumberInput, Select, Switch, Table, TextInput } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import useDocumentTitle from "@/hooks/useDocumentTitle";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import AdminLayoutBox from "@/components/ui/admin-layout-box";
import LoadingSection from "@/components/ui/sections/loading";
import ErrorSection from "@/components/ui/sections/error";
import { notifyError, notifySuccess } from "@/utils/helpers/notifiers";
import errorMessage from "@/utils/helpers/error-message";

/** A configured tax rate (backend models/accounting/taxModel.js). */
export type TaxRate = {
  _id: string;
  type: "VAT" | "WHT";
  name: string;
  code: string;
  ratePct: number;
  active: boolean;
  appliesTo: string[];
  effectiveFrom: string | null;
  effectiveTo: string | null;
  liabilityAccountCode: string | null;
  notes: string;
};

const APPLIES = ["purchase", "fixed_asset", "sales", "expense"];

// ERP tax settings (30 Nov 2026): VAT and Withholding Tax rates. Withholding Tax is deducted from what a
// vendor is owed and posted to its liability account - it is never an extra expense and never changes a
// purchase or asset cost. Any ERP user reads the list; accounting administrators / the MD manage it (the
// server enforces it and returns `canManage`).
export default function Taxes() {
  const { translate, language } = useLanguage();
  useDocumentTitle(`${translate("Taxes", "الضرائب")} | Reservia`);
  const { privateRequest, loading, setLoading, error, setError, data, setData } = useDataHandler<{ taxes: TaxRate[]; canManage: boolean } | null>({ initialData: null, initialLoading: true });
  const [editing, setEditing] = useState<Partial<TaxRate> | null>(null);
  const [saving, setSaving] = useState(false);

  function load() {
    handleRequest(language, setLoading, setError, async () => {
      const res = await privateRequest({ url: "taxes", language });
      setData(res.data as { taxes: TaxRate[]; canManage: boolean });
    });
  }
  useEffect(load, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function save() {
    if (!editing) return;
    setSaving(true);
    try {
      const body = {
        type: editing.type, name: editing.name, code: editing.code, ratePct: editing.ratePct, active: editing.active ?? true, appliesTo: editing.appliesTo,
        effectiveFrom: editing.effectiveFrom || null, effectiveTo: editing.effectiveTo || null, liabilityAccountCode: editing.liabilityAccountCode || null, notes: editing.notes || "",
      };
      await privateRequest({ url: editing._id ? `taxes/${editing._id}` : "taxes", method: editing._id ? "PATCH" : "POST", data: body, language });
      notifySuccess({ language, message: translate("Tax saved", "تم حفظ الضريبة") });
      setEditing(null);
      load();
    } catch (e) {
      notifyError({ language, message: errorMessage(e) });
    } finally {
      setSaving(false);
    }
  }

  const canManage = !!data?.canManage;
  return (
    <AdminLayoutBox
      header={{
        title: translate("Taxes", "الضرائب"),
        sideElements: canManage ? (
          <Button onClick={() => setEditing({ type: "WHT", active: true, appliesTo: ["purchase", "fixed_asset"], ratePct: 0, name: "", code: "" })} data-testid="tax-add">
            {translate("Add tax rate", "إضافة نسبة ضريبة")}
          </Button>
        ) : null,
      }}
    >
      <p className="mb-3 text-sm text-gray-500">
        {translate(
          "Withholding Tax (WHT) is deducted from what the vendor is owed and kept as a liability to the Tax Authority - it never increases a purchase, expense or asset cost.",
          "ضريبة الخصم من المنبع تُخصم من مستحقات المورد وتُسجل كالتزام لمصلحة الضرائب - لا تزيد تكلفة المشتريات أو المصروفات أو الأصول."
        )}
      </p>
      {loading ? (
        <LoadingSection />
      ) : error ? (
        <ErrorSection errorTitle={translate("Error loading taxes", "خطأ في تحميل الضرائب")} errorMessage={error} button={{ text: translate("Try again", "حاول مرة أخرى"), onClick: load }} />
      ) : (
        <div className="overflow-x-auto">
          <Table highlightOnHover data-testid="tax-table">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{translate("Type", "النوع")}</Table.Th>
                <Table.Th>{translate("Code", "الرمز")}</Table.Th>
                <Table.Th>{translate("Name", "الاسم")}</Table.Th>
                <Table.Th className="text-right">{translate("Rate", "النسبة")}</Table.Th>
                <Table.Th>{translate("Applies to", "ينطبق على")}</Table.Th>
                <Table.Th>{translate("Liability account", "حساب الالتزام")}</Table.Th>
                <Table.Th>{translate("Status", "الحالة")}</Table.Th>
                <Table.Th />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {(data?.taxes || []).map((t) => (
                <Table.Tr key={t._id}>
                  <Table.Td>{t.type}</Table.Td>
                  <Table.Td className="font-mono">{t.code}</Table.Td>
                  <Table.Td>{t.name}</Table.Td>
                  <Table.Td className="text-right">{t.ratePct}%</Table.Td>
                  <Table.Td className="text-xs">{t.appliesTo.join(", ")}</Table.Td>
                  <Table.Td>{t.liabilityAccountCode || "-"}</Table.Td>
                  <Table.Td>
                    <Badge color={t.active ? "teal" : "gray"} variant="light">
                      {t.active ? translate("Active", "نشط") : translate("Inactive", "غير نشط")}
                    </Badge>
                  </Table.Td>
                  <Table.Td>
                    {canManage && (
                      <Button size="compact-xs" variant="subtle" onClick={() => setEditing({ ...t })}>
                        {translate("Edit", "تعديل")}
                      </Button>
                    )}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </div>
      )}

      <Modal opened={!!editing} onClose={() => setEditing(null)} title={editing?._id ? translate("Edit tax rate", "تعديل نسبة الضريبة") : translate("Add tax rate", "إضافة نسبة ضريبة")}>
        {editing && (
          <div className="flex flex-col gap-3">
            <Select label={translate("Type", "النوع")} data={["WHT", "VAT"]} value={editing.type} onChange={(v) => setEditing({ ...editing, type: v as "VAT" | "WHT" })} disabled={!!editing._id} allowDeselect={false} />
            <TextInput label={translate("Code", "الرمز")} value={editing.code || ""} onChange={(e) => setEditing({ ...editing, code: e.currentTarget.value.toUpperCase() })} disabled={!!editing._id} required />
            <TextInput label={translate("Name", "الاسم")} value={editing.name || ""} onChange={(e) => setEditing({ ...editing, name: e.currentTarget.value })} required />
            <NumberInput label={translate("Rate (%)", "النسبة (%)")} value={editing.ratePct ?? 0} onChange={(v) => setEditing({ ...editing, ratePct: Number(v) || 0 })} min={0} max={100} decimalScale={2} />
            <MultiSelect label={translate("Applies to", "ينطبق على")} data={APPLIES} value={editing.appliesTo || []} onChange={(v) => setEditing({ ...editing, appliesTo: v })} />
            {editing.type === "WHT" && (
              <TextInput label={translate("Liability account code", "رمز حساب الالتزام")} description={translate("Blank = Withholding Taxes Payable (31000012).", "فارغ = ضرائب الخصم المستحقة (31000012).")} value={editing.liabilityAccountCode || ""} onChange={(e) => setEditing({ ...editing, liabilityAccountCode: e.currentTarget.value })} />
            )}
            <div className="grid grid-cols-2 gap-2">
              <TextInput type="date" label={translate("Effective from", "ساري من")} value={(editing.effectiveFrom || "").slice(0, 10)} onChange={(e) => setEditing({ ...editing, effectiveFrom: e.currentTarget.value || null })} />
              <TextInput type="date" label={translate("Effective to", "ساري حتى")} value={(editing.effectiveTo || "").slice(0, 10)} onChange={(e) => setEditing({ ...editing, effectiveTo: e.currentTarget.value || null })} />
            </div>
            <Switch label={translate("Active", "نشط")} checked={editing.active ?? true} onChange={(e) => setEditing({ ...editing, active: e.currentTarget.checked })} />
            <Button onClick={save} loading={saving} data-testid="tax-save">
              {translate("Save", "حفظ")}
            </Button>
          </div>
        )}
      </Modal>
    </AdminLayoutBox>
  );
}
