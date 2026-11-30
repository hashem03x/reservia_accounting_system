import { useEffect, useState } from "react";
import { NumberInput, Select, TextInput } from "@mantine/core";
import usePrivateRequest from "@/hooks/usePrivateRequest";
import { useLanguage } from "@/context/LanguageContext";
import { calculateOrderTotals } from "@/utils/helpers/order-totals";
import VatTreatmentSelect from "@/components/global/vat-treatment-select";
import { VatTreatmentValue } from "@/utils/constants/vat-treatment";

// Withholding Tax rates now come from the tax settings (GET /taxes, 30 Nov 2026); this list is only the
// fallback while they load (the earlier fixed rates, which the settings start from).
const FALLBACK_WHT_RATES = [1, 3, 5];

// Shared by Sales Order and Purchase Order creation forms (docs sections "VAT on Sales Orders and
// Purchase Orders" / "Withholding Tax") - a single implementation so both order types look and
// behave identically. The displayed amounts here are a client-side PREVIEW only, computed with the
// same canonical formula as the backend (utils/helpers/order-totals.ts) - the backend independently
// recomputes vatAmount/withholdingTaxAmount/grandTotal from the real item total on submit and never
// trusts these. A tax that is 0 is not displayed as a line at all.
export default function OrderTaxSection({
  amount,
  vatPercentage,
  setVatPercentage,
  withholdingTaxPercentage,
  setWithholdingTaxPercentage,
  vatExemptReason,
  setVatExemptReason,
  vatTreatment,
  setVatTreatment,
  taxScope,
  vendorWhtTaxCode,
}: {
  amount: number;
  vatPercentage: string | number;
  setVatPercentage: (value: string | number) => void;
  withholdingTaxPercentage: string | number;
  setWithholdingTaxPercentage: (value: string | number) => void;
  /** ERP CHG-06: when given, a 0% VAT asks for the reason (sales and purchase invoices). */
  vatExemptReason?: string;
  setVatExemptReason?: (value: string) => void;
  /** VAT Accounting Treatment (utils/vatTreatment.js) - purchase-side only (Purchase Invoices).
   * When given, shows the Recoverable/Non-Recoverable selector; a Sales Order never passes this. */
  vatTreatment?: VatTreatmentValue;
  setVatTreatment?: (value: VatTreatmentValue) => void;
  /** Which tax settings apply ("purchase" or "sales"). */
  taxScope?: "purchase" | "sales";
  /** The vendor's default WHT tax code - pre-fills the rate when the vendor changes (purchase side). */
  vendorWhtTaxCode?: string | null;
}) {
  const { translate, translations, language } = useLanguage();
  const privateRequest = usePrivateRequest();
  const [rates, setRates] = useState<{ code: string; ratePct: number; name: string }[] | null>(null);
  useEffect(() => {
    privateRequest({ url: "taxes", params: { type: "WHT", active: "true", ...(taxScope ? { appliesTo: taxScope } : {}) }, language })
      .then((res) => setRates(((res.data?.taxes || []) as { code: string; ratePct: number; name: string }[]).map((t) => ({ code: t.code, ratePct: t.ratePct, name: t.name }))))
      .catch(() => setRates(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taxScope]);
  // The vendor's default rate is suggested whenever the vendor changes (the user may still override it).
  useEffect(() => {
    if (!rates) return;
    const def = vendorWhtTaxCode ? rates.find((r) => r.code === vendorWhtTaxCode) : null;
    setWithholdingTaxPercentage(def ? def.ratePct : 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vendorWhtTaxCode, rates]);
  const whtOptions = [0, ...new Set((rates ? rates.map((r) => r.ratePct) : FALLBACK_WHT_RATES).filter((p) => p > 0))];

  const vatPct = Number(vatPercentage) || 0;
  const withholdingPct = Number(withholdingTaxPercentage) || 0;
  const { vatAmount, withholdingTaxAmount, total } = calculateOrderTotals(amount, vatPct, withholdingPct);

  const nonRecoverable = vatTreatment === "non_recoverable";

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <NumberInput
          label={translate("VAT Percentage", "نسبة ضريبة القيمة المضافة")}
          placeholder={translate("Enter VAT percentage", "أدخل نسبة الضريبة")}
          value={vatPercentage}
          onChange={setVatPercentage}
          min={0}
          decimalScale={2}
          suffix="%"
          data-testid="vat-percentage"
        />
        <Select
          label={translate("Withholding Tax", "ضريبة الخصم والإضافة")}
          value={String(withholdingPct)}
          onChange={(v) => setWithholdingTaxPercentage(v || "0")}
          data={whtOptions.map((p) => ({
            value: String(p),
            label: p === 0 ? translate("No Withholding Tax (0%)", "بدون ضريبة خصم (0%)") : `${p}%${rates?.find((r) => r.ratePct === p) ? ` - ${rates.find((r) => r.ratePct === p)!.name}` : ""}`,
          }))}
          description={translate("Deducted from what the vendor is owed - never added to the cost.", "تُخصم من مستحقات المورد - لا تُضاف إلى التكلفة.")}
          allowDeselect={false}
        />
      </div>

      {vatTreatment && setVatTreatment && <VatTreatmentSelect value={vatTreatment} onChange={setVatTreatment} />}

      {setVatExemptReason && vatPct === 0 && (
        <TextInput
          label={translate("Reason for no VAT", "سبب عدم وجود ضريبة")}
          description={translate("No VAT is an explicit choice - the reason is listed on the 0% VAT review report.", "عدم وجود ضريبة اختيار صريح - يظهر السبب في تقرير مراجعة فواتير 0%.")}
          placeholder={translate("e.g. Export / exempt customer", "مثال: تصدير / عميل معفى")}
          value={vatExemptReason || ""}
          onChange={(e) => setVatExemptReason(e.target.value)}
          maxLength={300}
          required
          data-testid="vat-exempt-reason"
        />
      )}

      <div className="flex flex-col gap-1 rounded-lg bg-gray-50 p-3 text-sm">
        <div className="flex justify-between">
          <span>{translate("Subtotal", "الإجمالي قبل الضريبة")}</span>
          <b>
            {amount.toLocaleString()} {translations.currency}
          </b>
        </div>
        {vatAmount > 0 && (
          <div className="flex justify-between">
            <span>
              {nonRecoverable
                ? translate("VAT (included, non-recoverable)", "ضريبة (مُضمَّنة، غير قابلة للخصم)")
                : translate("VAT", "ضريبة القيمة المضافة")}{" "}
              ({vatPct}%)
            </span>
            <b>
              {vatAmount.toLocaleString()} {translations.currency}
            </b>
          </div>
        )}
        {withholdingTaxAmount > 0 && (
          <div className="flex justify-between">
            <span>
              {translate("Withholding Tax", "ضريبة الخصم")} ({withholdingPct}%)
            </span>
            <b className="text-red-600">
              -{withholdingTaxAmount.toLocaleString()} {translations.currency}
            </b>
          </div>
        )}
        <hr className="my-1" />
        <div className="flex justify-between text-base">
          <span className="font-semibold">{translate("Total Amount", "المبلغ الإجمالي")}</span>
          <b>
            {total.toLocaleString()} {translations.currency}
          </b>
        </div>
      </div>
    </div>
  );
}
