import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import useInvoiceVat from "@/hooks/useInvoiceVat";
import { useLanguage } from "@/context/LanguageContext";
import useDocumentTitle from "@/hooks/useDocumentTitle";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import { Vendor } from "@/types/vendor";
import { Project } from "@/types/project";
import paths from "@/utils/constants/paths";
import { Button, Select, Textarea } from "@mantine/core";
import { DateInput } from "@mantine/dates";
import ErrorAlert from "@/components/ui/error-alert";
import AdminLayoutBox from "@/components/ui/admin-layout-box";
import VendorSearch from "@/components/global/vendor-search";
import PaymentTermsEditor from "@/components/global/payment-terms-editor";
import OrderTaxSection from "@/components/global/order-tax-section";
import { DocumentPaymentTerms, toPaymentTermsPayload, validateDocumentPaymentTerms } from "@/utils/helpers/document-payment-terms";
import RequisitionItemsEditor, { EditableRequisitionItem, emptyRequisitionItem, itemIsComplete, itemPayload, productLabelOf } from "../_components/items-editor";
import useWorkflowForm from "@/components/global/workflow/use-workflow-form";
import WorkflowFormActions from "@/components/global/workflow/workflow-form-actions";
import { WorkflowDocument } from "@/types/workflow";
import AttachmentPicker from "@/components/global/attachments/attachment-picker";

const today = () => new Date().toISOString().slice(0, 10);

// `workflowDocument`: edits an order that is still in its approval workflow.
export default function NewPurchaseRequisition({ workflowDocument = null }: { workflowDocument?: WorkflowDocument | null }) {
  const { language, translate, translations } = useLanguage();
  const navigate = useNavigate();

  const savedDraft = workflowDocument?.data;
  const title = workflowDocument
    ? translate(`Edit Purchase Order ${workflowDocument.documentNumber || workflowDocument.number}`, `تعديل أمر الشراء ${workflowDocument.documentNumber || workflowDocument.number}`)
    : translate("New Purchase Order", "أمر شراء جديد");
  useDocumentTitle(`${title} | ${translations.adminPanel}`);

  const [vendor, setVendor] = useState<Vendor | null>(workflowDocument?.refs.vendor || null);
  const [project, setProject] = useState<string>(savedDraft?.project || "");
  const [issueDate, setIssueDate] = useState<string>(savedDraft?.issueDate ? String(savedDraft.issueDate).slice(0, 10) : today());
  const [items, setItems] = useState<EditableRequisitionItem[]>(() => {
    const lines = (savedDraft?.items || []) as Partial<EditableRequisitionItem>[];
    if (!lines.length) return [emptyRequisitionItem()];
    return lines.map((line) => {
      const product = line.product ? workflowDocument?.refs.products?.[String(line.product)] : null;
      return {
        product: product ? String(line.product) : null,
        productLabel: product ? productLabelOf(product, translate) : undefined,
        // A line the real draft holds without a product is a legacy one, kept as it is.
        legacy: !line.product && !!workflowDocument?.documentId,
        description: line.description || "",
        quantity: line.quantity ?? 1,
        unit: line.unit || "",
        unitPrice: line.unitPrice ?? "",
      };
    });
  });
  // null = the vendor's default terms are applied on save (backend termsFromVendorConfig).
  const [paymentTerms, setPaymentTerms] = useState<DocumentPaymentTerms | null>(savedDraft?.paymentTerms || null);
  const [notes, setNotes] = useState<string>(savedDraft?.notes || "");
  const [attachmentFiles, setAttachmentFiles] = useState<File[]>([]);
  // Feature 4: an ESTIMATE only (requisitionModel.js#vatPercentage) - pre-fills the real Purchase
  // Invoice's own VAT fields when one is later raised against this Purchase Order, nothing more.
  const { vatPercentage, setVatPercentage, vatExemptReason, setVatExemptReason, reasonMissing, vatPayload } = useInvoiceVat(savedDraft);
  const [withholdingTaxPercentage, setWithholdingTaxPercentage] = useState<string | number>(0);

  const {
    privateRequest: fetchProjectsRequest,
    data: projects,
    setData: setProjects,
  } = useDataHandler<Project[]>({ initialData: [] });
  useEffect(() => {
    fetchProjectsRequest({ url: "projects", params: { limit: 500 }, language })
      .then((res) => setProjects(res.data))
      .catch(() => setProjects([]));
  }, []);

  const amount = items.reduce((sum, item) => sum + (Number(item.quantity) || 0) * (Number(item.unitPrice) || 0), 0);
  const termsError = validateDocumentPaymentTerms(paymentTerms, { total: amount, issueDate });
  const canSubmit = !!vendor && !!project && !!issueDate && items.length > 0 && items.every(itemIsComplete) && !termsError && !reasonMissing;

  const { privateRequest, loading, setLoading, error, setError } = useDataHandler({ initialData: null });

  const payload = () => ({
    vendorId: vendor?._id,
    project,
    issueDate,
    items: items.map(itemPayload),
    ...(paymentTerms ? { paymentTerms: toPaymentTermsPayload(paymentTerms) } : {}),
    notes: notes || undefined,
    ...vatPayload(),
  });
  const workflow = useWorkflowForm({
    module: "purchaseOrder",
    document: workflowDocument,
    build: payload,
    files: attachmentFiles,
    validate: () =>
      (!vendor ? translate("Please select a vendor.", "يرجى اختيار بائع.") : "") ||
      (!project ? translate("Please select a project.", "يرجى اختيار مشروع.") : "") ||
      (!issueDate ? translate("Please enter the issue date.", "يرجى إدخال تاريخ الإصدار.") : "") ||
      (!items.length || !items.every(itemIsComplete) ? translate("Every line needs a product, a quantity and a unit price.", "كل بند يحتاج إلى منتج وكمية وسعر وحدة.") : "") ||
      termsError ||
      (reasonMissing ? translate("VAT is 0%: give the reason.", "الضريبة 0%: اذكر السبب.") : ""),
  });

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    handleRequest(language, setLoading, setError, async () => {
      const response = await privateRequest({
        language,
        method: "POST",
        url: "requisitions",
        data: payload(),
      });
      navigate(`/${paths.admin}/${paths.home}/${paths.purchaseRequisitions}/${response.data._id}`);
    });
  }

  return (
    <AdminLayoutBox
      header={{
        title,
        backLink: true,
        border: true,
        sideElements: !workflow.governed && (
          <Button onClick={handleSubmit} size="md" px="xl" radius="md" loading={loading} disabled={!canSubmit || !workflow.ready}>
            {translate("Save", "حفظ")}
          </Button>
        ),
      }}
    >
      {error && (
        <>
          <ErrorAlert error={error} />
          <hr />
        </>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs md:text-sm">
        <div className="flex items-center gap-1.5">
          <span className="text-gray-600">{translate("Purchase Order Amount", "قيمة أمر الشراء")}:</span>
          <span className="font-bold text-gray-800">{`${amount.toFixed(2)} ${translations.currency}`}</span>
        </div>
      </div>

      <hr />

      <div className="flex flex-col gap-3 lg:flex-row lg:items-end">
        <div className="flex-1">
          <VendorSearch
            label={translate("Vendor", "البائع")}
            placeholder={translate("Select Vendor", "اختر البائع")}
            vendor={vendor}
            setVendor={setVendor}
            withAsterisk
            required
          />
        </div>
        <Select
          label={translate("Project", "المشروع")}
          placeholder={translate("Select project", "اختر المشروع")}
          value={project || null}
          onChange={(v) => setProject(v || "")}
          data={projects.map((p) => ({ value: p._id, label: `${p.projectNumber}${p.name ? ` - ${p.name}` : ""}` }))}
          searchable
          required
          withAsterisk
          flex={1}
        />
        <DateInput
          label={translate("Issue date", "تاريخ الإصدار")}
          description={translate("Installment tenors are counted from this date", "تُحسب مدد الأقساط من هذا التاريخ")}
          value={issueDate ? new Date(issueDate) : null}
          onChange={(d) => setIssueDate(d ? d.toISOString().slice(0, 10) : "")}
          valueFormat="YYYY-MM-DD"
          required
          w={220}
        />
      </div>

      <hr />

      <RequisitionItemsEditor items={items} setItems={setItems} />

      <hr />

      <h4>{translate("VAT Estimate", "تقدير ضريبة القيمة المضافة")}</h4>
      <p className="text-xs text-gray-500">
        {translate(
          "An estimate only - it pre-fills the Purchase Invoice's own VAT when one is raised against this Purchase Order, but is never itself posted to accounting.",
          "تقدير فقط - يُستخدم لتعبئة ضريبة فاتورة المشتريات تلقائيًا عند إصدارها لهذا أمر الشراء، ولا يُرحَّل بنفسه إلى الحسابات."
        )}
      </p>
      <OrderTaxSection
        amount={amount}
        vatPercentage={vatPercentage}
        setVatPercentage={setVatPercentage}
        vatExemptReason={vatExemptReason}
        setVatExemptReason={setVatExemptReason}
        withholdingTaxPercentage={withholdingTaxPercentage}
        setWithholdingTaxPercentage={setWithholdingTaxPercentage}
      />

      <hr />

      <h4>{translate("Vendor Payment Terms", "شروط سداد المورد")}</h4>
      <PaymentTermsEditor
        value={paymentTerms}
        onChange={setPaymentTerms}
        total={amount}
        issueDate={issueDate || null}
        issueDateLabel={translate("PO issue date", "تاريخ إصدار أمر الشراء")}
        emptyLabel={translate("Vendor default terms", "شروط المورد الافتراضية")}
      />

      <hr />

      <Textarea label={translate("Notes", "ملاحظات")} value={notes} onChange={(e) => setNotes(e.target.value)} autosize minRows={2} error={workflow.errorFor("notes")} />

      {workflow.governed && !workflowDocument && (
        <>
          <hr />
          <AttachmentPicker files={attachmentFiles} onChange={setAttachmentFiles} disabled={!!workflow.saving} />
        </>
      )}
      <WorkflowFormActions form={workflow} />
    </AdminLayoutBox>
  );
}
