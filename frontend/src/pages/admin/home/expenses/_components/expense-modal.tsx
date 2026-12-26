import { useEffect, useRef, useState } from "react";
import ExpenseCategorySelect from "@/components/global/expense-category-select";
import { useLanguage } from "@/context/LanguageContext";
import { useWarehouses } from "@/context/WarehousesContext";
import useDataHandler from "@/hooks/useDataHandler";
import useWarehouseHelpers from "@/hooks/useWarehouseHelpers";
import handleRequest from "@/utils/helpers/handle-request";
import { fromDateOnly, toDateOnly } from "@/utils/helpers/format-date";
import { notifySuccess } from "@/utils/helpers/notifiers";
import { Button, NumberInput, Select, Switch, Textarea, TextInput } from "@mantine/core";
import { DateInput } from "@mantine/dates";
import ErrorAlert from "@/components/ui/error-alert";
import Modal from "@/components/ui/modal";
import VendorSearch from "@/components/global/vendor-search";
import PaymentAccountSelect from "@/components/global/payment-account-select";
import LiabilityAccountSelect from "@/components/global/liability-account-select";
import VatTreatmentSelect from "@/components/global/vat-treatment-select";
import { Vendor } from "@/types/vendor";
import { Expense } from "@/types/expense";
import { ChartOfAccountRef } from "@/types/orders";
import { DEFAULT_VAT_TREATMENT, VatTreatmentValue } from "@/utils/constants/vat-treatment";
import useWorkflowForm from "@/components/global/workflow/use-workflow-form";
import WorkflowFormActions from "@/components/global/workflow/workflow-form-actions";
import AttachmentPicker from "@/components/global/attachments/attachment-picker";
import { WorkflowDocument } from "@/types/workflow";

// A vendor expense: Dr the chosen expense account (+ VAT) / Cr the vendor. A salary or liability
// expense credits Salaries Payable / the chosen liability account instead - no vendor at all. Any
// type can be paid at once (Pay now) or later from the expense's page.
// Charges are the exception: already paid from a Cash & Cash Equivalent account (Dr expense / Cr cash),
// so there is no vendor, VAT, withholding tax, payable, payment or warehouse.
// Withholding Tax (1 Dec 2026, vendor expenses only): the vendor's default rate is pre-filled and can
// be changed or cleared; WHT = rate x amount before VAT, deducted from what the vendor is owed (it is
// never an extra expense) - the server posts it to the rate's liability account.
// `workflowDocument`: edits an expense that is still in its approval workflow (not recorded yet).
export default function ExpenseModal({
  opened,
  close,
  callback,
  workflowDocument = null,
}: {
  opened: boolean;
  close: () => void;
  callback: (expense: Expense) => void;
  workflowDocument?: WorkflowDocument | null;
}) {
  const { language, translate, translations } = useLanguage();
  const { data: warehouses } = useWarehouses();
  const { updateWarehouseBalanceById } = useWarehouseHelpers();

  const saved = workflowDocument?.data;
  const formRef = useRef<HTMLFormElement>(null);
  const [expenseType, setExpenseType] = useState<"vendor" | "salary" | "liability" | "charges">(saved?.expenseType || "vendor");
  const [vendor, setVendor] = useState<Vendor | null>(workflowDocument?.refs.vendor || null);
  const [expenseAccount, setExpenseAccount] = useState<string>(saved?.expenseAccount || "");
  const [liabilityAccount, setLiabilityAccount] = useState<string>(saved?.liabilityAccount || "");
  const [cashAccount, setCashAccount] = useState<string>(saved?.cashAccount || "");
  const [category, setCategory] = useState<string>(saved?.category || "");
  const [amount, setAmount] = useState<string | number>(saved?.amount ?? "");
  const [vatPercentage, setVatPercentage] = useState<string | number>(saved?.vatPercentage ?? 0);
  const [vatTreatment, setVatTreatment] = useState<VatTreatmentValue>(saved?.vatTreatment || DEFAULT_VAT_TREATMENT);
  const [date, setDate] = useState<Date | null>(saved ? fromDateOnly(saved.date) : new Date());
  const [reference, setReference] = useState<string>(saved?.reference || "");
  const [notes, setNotes] = useState<string>(saved?.notes || "");
  const [attachmentFiles, setAttachmentFiles] = useState<File[]>([]);
  const [payNow, setPayNow] = useState(!!saved?.payment);
  const [paymentAccount, setPaymentAccount] = useState<string>(saved?.payment?.paymentAccount || "");
  const [warehouseId, setWarehouseId] = useState<string>(saved?.payment?.warehouseId || "");
  const [whtRates, setWhtRates] = useState<{ code: string; ratePct: number; name: string }[]>([]);
  const [whtCode, setWhtCode] = useState<string | null>(saved?.withholdingTaxCode || null);

  const { privateRequest, loading, setLoading, error, setError } = useDataHandler({ initialData: null });
  const {
    privateRequest: loadAccounts,
    data: expenseAccounts,
    setData: setExpenseAccounts,
  } = useDataHandler<ChartOfAccountRef[]>({ initialData: [] });

  useEffect(() => {
    if (!opened || whtRates.length) return;
    loadAccounts({ url: "taxes", params: { type: "WHT", active: "true" }, language })
      .then((res) => setWhtRates(((res.data?.taxes || []) as { code: string; ratePct: number; name: string; appliesTo?: string[] }[]).filter((t) => !t.appliesTo || t.appliesTo.includes("expense") || t.appliesTo.includes("purchase"))))
      .catch(() => setWhtRates([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened]);
  // The vendor's default WHT rate (Vendor page > Withholding Tax) is the starting value - except on a
  // workflow document, which keeps what was saved for its own vendor.
  useEffect(() => {
    if (saved && vendor && vendor._id === saved.vendor) {
      setWhtCode(saved.withholdingTaxCode || null);
      return;
    }
    setWhtCode(vendor && vendor.whtApplicable && vendor.whtTaxCode ? vendor.whtTaxCode : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vendor]);

  useEffect(() => {
    if (!opened || expenseAccounts.length) return;
    loadAccounts({ url: "expenses/account-options", language })
      .then((res) => setExpenseAccounts(res.data))
      .catch(() => setExpenseAccounts([]));
  }, [opened]);

  const isCharges = expenseType === "charges";
  const base = typeof amount === "number" ? amount : 0;
  const vat = !isCharges && typeof vatPercentage === "number" ? vatPercentage : 0;
  const vatAmount = Math.round(base * vat) / 100;
  const total = Math.round((base + vatAmount) * 100) / 100;
  const whtRate = expenseType === "vendor" && whtCode ? whtRates.find((t) => t.code === whtCode)?.ratePct || 0 : 0;
  const whtAmount = Math.round(base * whtRate) / 100;
  const payable = Math.round((total - whtAmount) * 100) / 100;

  const chargesPayload = () => ({
    expenseType,
    expenseAccount,
    cashAccount,
    category: category || undefined,
    amount,
    date: date ? toDateOnly(date) : undefined,
    reference: reference || undefined,
    notes: notes || undefined,
  });

  // Each type sends only its own fields, so nothing left from another choice reaches the server.
  const payload = () => (isCharges ? chargesPayload() : {
    expenseType,
    vendor: expenseType === "salary" || expenseType === "liability" ? undefined : vendor?._id,
    expenseAccount,
    liabilityAccount: expenseType === "liability" ? liabilityAccount : undefined,
    category: category || undefined,
    amount,
    vatPercentage: vat,
    vatTreatment,
    ...(expenseType === "vendor" ? (whtCode ? { withholdingTaxCode: whtCode } : { withholdingTaxPercentage: 0 }) : {}),
    date: date ? toDateOnly(date) : undefined,
    reference: reference || undefined,
    notes: notes || undefined,
    payment: payNow ? { paymentAccount, warehouseId } : undefined,
  });

  const workflow = useWorkflowForm({
    module: "expense",
    document: workflowDocument,
    build: payload,
    files: attachmentFiles,
    validate: () => ((formRef.current && !formRef.current.reportValidity()) || !canSubmit ? translate("Fill in the required fields first.", "أكمل الحقول المطلوبة أولًا.") : ""),
  });

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (workflow.governed || !workflow.ready) return; // saved with the workflow buttons instead
    handleRequest(language, setLoading, setError, async () => {
      const res = await privateRequest({
        language,
        method: "POST",
        url: "expenses",
        data: payload(),
      });
      if (payNow) updateWarehouseBalanceById(warehouseId, payable, "out");
      notifySuccess({ message: translate("Expense created", "تم إنشاء النفقة"), language });
      callback(res.data);
      handleClose();
    });
  }

  function handleClose() {
    close();
    setTimeout(() => {
      setExpenseType("vendor");
      setVendor(null);
      setExpenseAccount("");
      setLiabilityAccount("");
      setCashAccount("");
      setAmount("");
      setVatPercentage(0);
      setVatTreatment(DEFAULT_VAT_TREATMENT);
      setDate(new Date());
      setReference("");
      setNotes("");
      setPayNow(false);
      setPaymentAccount("");
      setWarehouseId("");
      setWhtCode(null);
      setAttachmentFiles([]);
      setError("");
    }, 250);
  }

  const canSubmit =
    (expenseType !== "vendor" || !!vendor) &&
    (!isCharges || !!cashAccount) &&
    (expenseType !== "liability" || !!liabilityAccount) &&
    !!expenseAccount &&
    base > 0 &&
    !!date &&
    (!payNow || (!!paymentAccount && !!warehouseId));

  return (
    <Modal opened={opened} onClose={handleClose} title={workflowDocument ? translate(`Edit expense ${workflowDocument.number}`, `تعديل النفقة ${workflowDocument.number}`) : translate("Add Expense", "إضافة نفقة")} size="lg">
      <form ref={formRef} onSubmit={handleSubmit} className="flex flex-col gap-4">
        {error && <ErrorAlert error={error} />}

        <Select
          label={translate("Expense Type", "نوع المصروف")}
          value={expenseType}
          onChange={(v) => {
            const next = (v as "vendor" | "salary" | "liability" | "charges") || "vendor";
            setExpenseType(next);
            if (next !== "vendor") setVendor(null);
            if (next !== "liability") setLiabilityAccount("");
            if (next !== "charges") setCashAccount("");
            if (next === "charges") {
              setVatPercentage(0);
              setVatTreatment(DEFAULT_VAT_TREATMENT);
              setWhtCode(null);
              setPayNow(false);
              setPaymentAccount("");
              setWarehouseId("");
            }
          }}
          data={[
            { value: "vendor", label: translate("Vendor Expense", "مصروف لمورد") },
            { value: "salary", label: translate("Salary Expense", "مصروف رواتب") },
            { value: "liability", label: translate("Liability Expense", "مصروف خصوم") },
            { value: "charges", label: translate("Charges", "رسوم") },
          ]}
          allowDeselect={false}
        />

        {expenseType === "vendor" && (
          <VendorSearch
            vendor={vendor}
            setVendor={setVendor}
            label={translate("Vendor", "البائع")}
            placeholder={translate("Search for a vendor", "ابحث عن بائع")}
            required
          />
        )}

        <Select
          label={translate("Expense Account", "حساب المصروف")}
          placeholder={translate("Select account", "اختر الحساب")}
          value={expenseAccount || null}
          onChange={(v) => setExpenseAccount(v || "")}
          data={expenseAccounts.map((a) => ({ value: a._id, label: `${a.code} - ${a.name}` }))}
          nothingFoundMessage={translate(
            "No expense accounts in the Chart of Accounts",
            "لا توجد حسابات مصروفات في دليل الحسابات",
          )}
          searchable
          required
        />

        {expenseType === "liability" && (
          <LiabilityAccountSelect value={liabilityAccount} onChange={setLiabilityAccount} required />
        )}

        {isCharges && (
          <PaymentAccountSelect
            value={cashAccount}
            onChange={setCashAccount}
            label={translate("Cash & Cash Equivalent Account", "حساب النقدية وما في حكمها")}
            required
          />
        )}

        <ExpenseCategorySelect value={category} onChange={setCategory} />

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <NumberInput
            label={translate("Amount", "المبلغ")}
            value={amount}
            onChange={setAmount}
            min={0.01}
            decimalScale={2}
            thousandSeparator
            required
            error={workflow.errorFor("amount")}
          />
          {!isCharges && (
            <NumberInput
              label={translate("VAT %", "ضريبة القيمة المضافة %")}
              value={vatPercentage}
              onChange={setVatPercentage}
              min={0}
              max={100}
              decimalScale={2}
            />
          )}
        </div>

        {!isCharges && <VatTreatmentSelect value={vatTreatment} onChange={setVatTreatment} />}

        {expenseType === "vendor" && (
          <Select
            label={translate("Withholding Tax", "ضريبة الخصم من المنبع")}
            description={
              vendor && vendor.whtApplicable && vendor.whtTaxCode
                ? translate(`Vendor default: ${vendor.whtTaxCode}`, `الافتراضي للمورد: ${vendor.whtTaxCode}`)
                : translate("Deducted from what the vendor is owed - never an extra expense.", "تُخصم من مستحقات المورد - ولا تُعد مصروفاً إضافياً.")
            }
            placeholder={translate("No withholding tax", "بدون ضريبة خصم")}
            value={whtCode}
            onChange={setWhtCode}
            data={whtRates.map((t) => ({ value: t.code, label: `${t.ratePct}% - ${t.name}` }))}
            clearable
            data-testid="expense-wht"
          />
        )}

        <p className="-mt-2 text-sm text-gray-600">
          {translate("Total", "الإجمالي")}:{" "}
          <b>
            {total.toLocaleString()} {translations.currency}
          </b>
          {vatAmount > 0 &&
            ` (${vatTreatment === "non_recoverable" ? translate("VAT, included", "الضريبة، مُضمَّنة") : translate("VAT", "الضريبة")} ${vatAmount.toLocaleString()})`}
        </p>
        {isCharges && (
          <p className="-mt-3 text-sm text-gray-600" data-testid="expense-charges-summary">
            {translate("Status", "الحالة")}: <b>{translate("Paid", "مدفوع")}</b> - {translate("Remaining", "المتبقي")}: <b>0 {translations.currency}</b>.{" "}
            {translate("Enter the full amount paid, including any VAT.", "أدخل المبلغ المدفوع بالكامل شاملاً أي ضريبة.")}
          </p>
        )}
        {whtAmount > 0 && (
          <p className="-mt-3 text-sm text-gray-600" data-testid="expense-wht-summary">
            {translate("Withholding tax", "ضريبة الخصم")}: -{whtAmount.toLocaleString()} {translations.currency} - {translate("payable to the vendor", "المستحق للمورد")}:{" "}
            <b>
              {payable.toLocaleString()} {translations.currency}
            </b>
          </p>
        )}

        <DateInput label={translate("Date", "التاريخ")} value={date} onChange={setDate} required error={workflow.errorFor("date")} />
        <TextInput
          label={translate("Reference (optional)", "المرجع (اختياري)")}
          value={reference}
          onChange={(e) => setReference(e.target.value)}
          error={workflow.errorFor("reference")}
        />
        <Textarea
          label={translate("Notes (optional)", "ملاحظات (اختياري)")}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          error={workflow.errorFor("notes")}
          autosize
          minRows={2}
        />

        {!isCharges && (
          <Switch
            label={translate("Pay now", "الدفع الآن")}
            checked={payNow}
            onChange={(e) => setPayNow(e.currentTarget.checked)}
          />
        )}
        {payNow && (
          <>
            <PaymentAccountSelect
              value={paymentAccount}
              onChange={setPaymentAccount}
              label={translate("Payment Method", "طريقة الدفع")}
              required
            />
            <Select
              label={translate("Warehouse", "الفرع")}
              placeholder={translate("Select warehouse", "اختر الفرع")}
              value={warehouseId || null}
              onChange={(v) => setWarehouseId(v || "")}
              data={warehouses.map((w) => ({ value: w._id, label: w.name }))}
              required
            />
          </>
        )}

        {workflow.governed && !workflowDocument && <AttachmentPicker files={attachmentFiles} onChange={setAttachmentFiles} disabled={!!workflow.saving} />}
        <WorkflowFormActions form={workflow} onCancel={handleClose}>
          <Button type="submit" loading={loading} disabled={!canSubmit || !workflow.ready} mt="md">
            {translate("Create", "إنشاء")}
          </Button>
        </WorkflowFormActions>
      </form>
    </Modal>
  );
}
