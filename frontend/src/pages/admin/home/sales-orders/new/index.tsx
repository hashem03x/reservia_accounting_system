import { useEffect, useRef, useState } from "react";
import useInvoiceVat from "@/hooks/useInvoiceVat";
import { useNavigate } from "react-router-dom";
import { useLanguage } from "@/context/LanguageContext";
import { useWarehouses } from "@/context/WarehousesContext";
import useDocumentTitle from "@/hooks/useDocumentTitle";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import { Customer } from "@/types/customer";
import { Project } from "@/types/project";
import paths from "@/utils/constants/paths";
import { Alert, Button, Select } from "@mantine/core";
import ErrorAlert from "@/components/ui/error-alert";
import AdminLayoutBox from "@/components/ui/admin-layout-box";
import { OrderItemInput } from "./types";
import validation from "./_utils/validation";
import noProductDetails from "./_utils/no-variant-details";
import CustomerWarehouseSection from "./_components/customer-warehouse-section";
import OrderItemsSection from "./_components/order-items-section";
import InfoItem from "@/components/ui/info-item";
import OrderTaxSection from "@/components/global/order-tax-section";
import { calculateOrderTotals } from "@/utils/helpers/order-totals";
import AttachmentPicker from "@/components/global/attachments/attachment-picker";
import useAttachmentUpload, { uploadPendingAttachments } from "@/components/global/attachments/use-attachment-upload";
import { notifyError } from "@/utils/helpers/notifiers";
import useWorkflowForm from "@/components/global/workflow/use-workflow-form";
import WorkflowFormActions from "@/components/global/workflow/workflow-form-actions";
import { WorkflowDocument } from "@/types/workflow";
import { orderItemsFrom } from "@/components/global/workflow/order-items";

const emptyOrderItem: OrderItemInput = {
  productCode: "",
  productError: false,
  ...noProductDetails,
};

// `workflowDocument`: edits an invoice that is still in its approval workflow (not recorded yet).
export default function NewSalesOrder({ workflowDocument = null }: { workflowDocument?: WorkflowDocument | null }) {
  const { language, translate, translations } = useLanguage();

  const savedDraft = workflowDocument?.data;
  const title = workflowDocument
    ? translate(`Edit Sales Invoice ${workflowDocument.number}`, `تعديل فاتورة المبيعات ${workflowDocument.number}`)
    : translate("New Sales Invoice", "فاتورة مبيعات جديدة");

  useDocumentTitle(`${title} | ${translations.adminPanel}`);

  const navigate = useNavigate();

  const { data: warehouses } = useWarehouses();
  const defatulWarehouseId = warehouses.find((warehouse) => warehouse.isDefault)?._id || warehouses[0]?._id || "";

  const [customer, setCustomer] = useState<Customer | null>(workflowDocument?.refs.customer || null);
  const [warehouseId, setWarehouseId] = useState<string>(savedDraft?.warehouse || defatulWarehouseId);
  const [items, setItems] = useState<OrderItemInput[]>(() => {
    const rows = workflowDocument ? orderItemsFrom(workflowDocument) : [];
    return rows.length ? rows : [emptyOrderItem];
  });
  const [project, setProject] = useState<string>(savedDraft?.project || "");
  // ERP CHG-06: VAT starts from the company rate; 0% needs a reason.
  const { vatPercentage, setVatPercentage, vatExemptReason, setVatExemptReason, reasonMissing, vatPayload, defaultVat } = useInvoiceVat(savedDraft);
  const [withholdingTaxPercentage, setWithholdingTaxPercentage] = useState<string | number>(savedDraft?.withholdingTaxPercentage ?? 0);
  // Optional PDFs, uploaded right after the order is created.
  const [attachmentFiles, setAttachmentFiles] = useState<File[]>([]);
  const uploadAttachment = useAttachmentUpload();

  // Preview only - the backend recomputes every amount on save (utils/orderTotals.js) and never
  // trusts these. `subtotal` is the pre-tax sum of the lines; `orderTotals.total` is the order's
  // Total Amount (subtotal + VAT - withholding), the one figure shown as the order amount.
  const subtotal = items.reduce((acc, item) => acc + (item.starterSubtotal || 0), 0);
  const orderTotals = calculateOrderTotals(subtotal, vatPercentage, withholdingTaxPercentage);

  const addNewItem = () => setItems((prevItems) => [...prevItems, emptyOrderItem]);

  const { privateRequest, loading, setLoading, error, setError } = useDataHandler({ initialData: null });

  // Available regardless of payment method (docs section "Sales Orders - Add Project Number") -
  // only scoped to the selected customer's own projects (docs section "One Project = One
  // Customer"). Reloaded any time the customer changes, never carried over from a previous one.
  const {
    privateRequest: fetchProjectsRequest,
    data: customerProjects,
    setData: setCustomerProjects,
  } = useDataHandler<Project[]>({ initialData: [] });
  useEffect(() => {
    // Its own saved customer keeps its saved project; any other customer starts without one.
    setProject(savedDraft && customer && customer._id === savedDraft.customer ? savedDraft.project || "" : "");
    if (!customer) {
      setCustomerProjects([]);
      return;
    }
    fetchProjectsRequest({ url: "projects", params: { customer: customer._id, limit: 100 }, language })
      .then((res) => setCustomerProjects(res.data))
      .catch(() => setCustomerProjects([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customer?._id]);

  const enteredItems = items.filter((item) => item.productData);
  const payload = () => ({
    isPrepaid: false,
    warehouse: warehouseId,
    project: project || undefined,
    customer: customer?._id,
    items: enteredItems.map((item) => ({
      product: item.productData?._id,
      unitPrice: item.unitPrice,
      itemDiscount: item.itemDiscount,
      starterQuantity: item.starterQuantity,
    })),
    // Always explicit numbers; 0% goes with its reason (ERP CHG-06).
    ...vatPayload(),
    withholdingTaxPercentage: Number(withholdingTaxPercentage) || 0,
  });
  /** What keeps the invoice from being saved, or "". */
  const problem = () =>
    validation({ customer, warehouse: warehouseId, items: enteredItems }, language) ||
    (reasonMissing ? translate("VAT is 0%: give the reason this invoice carries no VAT.", "الضريبة 0%: اذكر سبب عدم وجود ضريبة على هذه الفاتورة.") : "") ||
    (!project ? translate("A project is required to create a Sales Invoice.", "يجب اختيار مشروع لإنشاء فاتورة مبيعات.") : "");

  const workflow = useWorkflowForm({ module: "salesOrder", document: workflowDocument, build: payload, validate: problem, files: attachmentFiles });

  // ERP CHG-05: a second click while the first save is still running is ignored - the ref is set
  // synchronously, before React re-renders the button as loading.
  const inFlight = useRef(false);
  async function handleSaveOrder(e: React.FormEvent) {
    e.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      await saveOrder();
    } finally {
      inFlight.current = false;
    }
  }

  function saveOrder() {
    return handleRequest(language, setLoading, setError, async () => {
      const refusal = problem();
      if (refusal) {
        setError(refusal);
        return;
      }

      const response = await privateRequest({
        language,
        method: "POST",
        url: `sale-orders`,
        data: payload(),
      });

      // The order is saved; a file that fails to upload is reported and can be attached from its page.
      const failed = await uploadPendingAttachments(uploadAttachment, "sales-orders", response.data._id, attachmentFiles);
      if (failed.length)
        notifyError({
          language,
          message: translate(
            `The order was saved, but ${failed.length} attachment(s) could not be uploaded: ${failed.map((f) => `${f.file.name} (${f.error})`).join(", ")}`,
            `تم حفظ الطلب، لكن تعذر رفع ${failed.length} من المرفقات: ${failed.map((f) => `${f.file.name} (${f.error})`).join("، ")}`,
          ),
        });
      navigate(`/${paths.admin}/${paths.home}/${paths.salesOrders}/${response.data._id}`);
    });
  }

  return (
    <AdminLayoutBox
      header={{
        title,
        backLink: true,
        border: true,
        sideElements: !workflow.governed && (
          <Button
            onClick={handleSaveOrder}
            size="md"
            px="xl"
            radius="md"
            loading={loading}
            disabled={!project || !workflow.ready}
          >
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

      {/* Order amount = the order's final Total Amount (incl. VAT, net of withholding). */}
      <div className="flex flex-col gap-2">
        <InfoItem
          label={translate("Order Total Amount", "إجمالي مبلغ الطلب")}
          value={`${orderTotals.total.toFixed(2)} ${translations.currency}`}
        />
        {orderTotals.total !== subtotal && (
          <InfoItem
            label={translate("Subtotal (before tax)", "الإجمالي قبل الضريبة")}
            value={`${subtotal.toFixed(2)} ${translations.currency}`}
          />
        )}
      </div>

      <hr />

      <CustomerWarehouseSection
        customer={customer}
        setCustomer={setCustomer}
        warehouseId={warehouseId}
        setWarehouseId={setWarehouseId}
      />

      <hr />

      {/* Project (mandatory - docs section "Sales Orders - Project is Required") */}
      <Select
        label={translate("Project", "المشروع")}
        placeholder={
          !customer ? translate("Select a customer first", "اختر عميلاً أولاً") : translate("Select project", "اختر المشروع")
        }
        value={project || null}
        onChange={(v) => setProject(v || "")}
        data={customerProjects.map((p) => ({ value: p._id, label: `${p.projectNumber}${p.name ? ` - ${p.name}` : ""}` }))}
        disabled={!customer}
        searchable
        required
        withAsterisk
        style={{ maxWidth: 300 }}
      />
      {customer && customerProjects.length === 0 && (
        <Alert color="yellow" variant="light">
          {translate("This customer has no projects.", "ليس لدى هذا العميل أي مشاريع.")}
        </Alert>
      )}

      <hr />

      {/* Output VAT is a pass-through liability collected from the customer, not a recoverable
          cost - "No VAT" on a sale has no "fold into cost" equivalent (unlike purchases); it
          reuses the existing 0%-VAT/exemption-reason mechanism below (ERP CHG-06), just surfaced
          here as a clear, dedicated choice instead of only a percentage field to type into. */}
      <Select
        label={translate("VAT", "ضريبة القيمة المضافة")}
        description={
          Number(vatPercentage) === 0
            ? translate("No VAT is an explicit choice - a reason is required below.", "عدم وجود ضريبة اختيار صريح - السبب مطلوب أدناه.")
            : translate("VAT is charged at the rate below and owed to the Tax Authority.", "تُحسب الضريبة بالنسبة أدناه وتكون مستحقة لمصلحة الضرائب.")
        }
        value={Number(vatPercentage) === 0 ? "no_vat" : "with_vat"}
        onChange={(v) => setVatPercentage(v === "no_vat" ? 0 : defaultVat)}
        data={[
          { value: "with_vat", label: translate("14% VAT", "ضريبة 14%") },
          { value: "no_vat", label: translate("No VAT", "بدون ضريبة") },
        ]}
        allowDeselect={false}
        style={{ maxWidth: 300 }}
        data-testid="sales-vat-treatment-select"
      />

      <OrderTaxSection
        amount={subtotal}
        vatPercentage={vatPercentage}
        setVatPercentage={setVatPercentage}
        vatExemptReason={vatExemptReason}
        setVatExemptReason={setVatExemptReason}
        withholdingTaxPercentage={withholdingTaxPercentage}
        setWithholdingTaxPercentage={setWithholdingTaxPercentage}
        taxScope="sales"
      />

      <hr />

      <OrderItemsSection items={items} setItems={setItems} addNewItem={addNewItem} warehouseId={warehouseId} projectId={project || undefined} />

      <hr />

      {/* Total Items */}
      <InfoItem
        label={translate("Total Items", "إجمالي القطع")}
        value={items.reduce((acc, item) => acc + (item.starterQuantity || 0), 0).toString()}
      />

      <hr />

      {!workflowDocument && <AttachmentPicker files={attachmentFiles} onChange={setAttachmentFiles} disabled={loading || !!workflow.saving} />}
      <WorkflowFormActions form={workflow} />
    </AdminLayoutBox>
  );
}
