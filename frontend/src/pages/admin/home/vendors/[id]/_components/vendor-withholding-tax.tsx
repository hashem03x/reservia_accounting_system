import { useEffect, useState } from "react";
import { Button, Select, Switch } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import { notifyError, notifySuccess } from "@/utils/helpers/notifiers";
import errorMessage from "@/utils/helpers/error-message";
import { Vendor } from "@/types/vendor";

/**
 * Withholding Tax defaults (30 Nov 2026): whether this vendor is subject to WHT and its default rate.
 * Suggested on purchase invoices and fixed asset purchases from this vendor (the user may override it).
 * Saved through PATCH /vendors/:id/withholding-tax (audited: who, when, old and new value).
 */
export default function VendorWithholdingTax({ vendor, canEdit, onSaved }: { vendor: Vendor; canEdit: boolean; onSaved: () => void }) {
  const { translate, language } = useLanguage();
  const privateRequest = usePrivateRequest();
  const [rates, setRates] = useState<{ value: string; label: string }[]>([]);
  const [applicable, setApplicable] = useState(!!vendor.whtApplicable);
  const [code, setCode] = useState<string | null>(vendor.whtTaxCode || null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    privateRequest({ url: "taxes", params: { type: "WHT", active: "true" }, language })
      .then((res) => setRates(((res.data?.taxes || []) as { code: string; ratePct: number; name: string }[]).map((t) => ({ value: t.code, label: `${t.ratePct}% - ${t.name}` }))))
      .catch(() => setRates([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  async function save() {
    setSaving(true);
    try {
      await privateRequest({ url: `vendors/${vendor._id}/withholding-tax`, method: "PATCH", data: { whtApplicable: applicable, whtTaxCode: applicable ? code : null }, language });
      notifySuccess({ language, message: translate("Withholding tax saved", "تم حفظ ضريبة الخصم") });
      onSaved();
    } catch (e) {
      notifyError({ language, message: errorMessage(e) });
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="flex flex-col gap-2 rounded-md border border-gray-200 p-3" data-testid="vendor-wht">
      <span className="font-semibold">{translate("Withholding Tax", "ضريبة الخصم من المنبع")}</span>
      <Switch label={translate("Subject to withholding tax", "خاضع لضريبة الخصم")} checked={applicable} onChange={(e) => setApplicable(e.currentTarget.checked)} disabled={!canEdit} />
      {applicable && <Select label={translate("Default rate", "النسبة الافتراضية")} data={rates} value={code} onChange={setCode} disabled={!canEdit} allowDeselect={false} />}
      {canEdit && (
        <Button size="xs" className="self-start" onClick={save} loading={saving} disabled={applicable && !code}>
          {translate("Save", "حفظ")}
        </Button>
      )}
    </div>
  );
}
