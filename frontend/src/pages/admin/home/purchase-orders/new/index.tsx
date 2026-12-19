import { useEffect, useRef, useState } from "react";
import useInvoiceVat from "@/hooks/useInvoiceVat";
import { useNavigate } from "react-router-dom";
import { useLanguage } from "@/context/LanguageContext";
import { useWarehouses } from "@/context/WarehousesContext";
import useDocumentTitle from "@/hooks/useDocumentTitle";
import useDataHandler from "@/hooks/useDataHandler";
import handleRequest from "@/utils/helpers/handle-request";
import { Vendor } from "@/types/vendor";
import { Project } from "@/types/project";
import { Requisition } from "@/types/requisition";
import paths from "@/utils/constants/paths";
import { Button, Select, TextInput } from "@mantine/core";
import ErrorAlert from "@/components/ui/error-alert";
import AdminLayoutBox from "@/components/ui/admin-layout-box";
import { OrderItemInput, PurchaseOrderLines } from "./types";
import validation from "./_utils/validation";
import noProductDetails from "./_utils/no-variant-details";
import VendorWarehouseSection from "./_components/vendor-warehouse-section";
import RequisitionSelect from "./_components/requisition-select";
import OrderItemsSection from "./_components/order-items-section";
import OrderTaxSection from "@/components/global/order-tax-section";
import { calculateOrderTotals } from "@/utils/helpers/order-totals";
import AttachmentPicker from "@/components/global/attachments/attachment-picker";
import useAttachmentUpload, { uploadPendingAttachments } from "@/components/global/attachments/use-attachment-upload";
import { notifyError } from "@/utils/helpers/notifiers";
import usePrivateRequest from "@/hooks/usePrivateRequest";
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
export default function NewPurchaseOrder({ workflowDocument = null }: { workflowDocument?: WorkflowDocument | null }) {
  const { language, translate, translations } = useLanguage();

  const savedDraft = workflowDocument?.data;
  const title = workflowDocument
    ? translate(`Edit Purchase Invoice ${workflowDocument.number}`, `تعديل فاتورة المشتريات ${workflowDocument.number}`)
    : translate("New Purchase Invoice", "فاتورة مشتريات جديدة");

  useDocumentTitle(`${title} | ${translations.adminPanel}`);

  const navigate = useNavigate();

  const { data: warehouses } = useWarehouses();
  const defatulWarehouseId = warehouses.find((warehouse) => warehouse.isDefault)?._id || warehouses[0]?._id || "";

  const [requisition, setRequisition] = useState<Requisition | null>(workflowDocument?.refs.requisition || null);
  const [vendor, setVendor] = useState<Vendor | null>(workflowDocument?.refs.vendor || null);
  const [warehouseId, setWarehouseId] = useState<string>(savedDraft?.warehouseId || defatulWarehouseId);
  const [items, setItems] = useState<OrderItemInput[]>([emptyOrderItem]);
  const [project, setProject] = useState<string>(savedDraft?.project || "");
  // The selected Purchase Order's lines: what each item may still be invoiced for, at what price.
  const [poLines, setPoLines] = useState<PurchaseOrderLines | null>(null);
  const linesRequest = usePrivateRequest();

  // ERP CHG-06: VAT starts from the company rate; 0% needs a reason.
  const { vatPercentage, setVatPercentage, vatExemptReason, setVatExemptReason, vatTreatment, setVatTreatment, reasonMissing, vatPayload } = useInvoiceVat(savedDraft);

  // Selecting a Purchase Order sets and locks its vendor and project (docs section "Link Purchase
  // Invoices to Purchase Orders") - the backend rejects a mismatch, so the UI never offers one.
  // Clearing the selection resets both back - otherwise they'd keep showing the previous Purchase
  // Order's vendor/project, unlocked, with no selection backing them.
  // Items are priced and limited by their Purchase Order, so changing it starts the items over.
  // Feature 4: the Purchase Order's own VAT estimate (requisitionModel.js#vatPercentage) is just as
  // much a "starting point" as the vendor/project - it pre-fills the invoice's real VAT fields,
  // same as it already pre-fills from the company rate, but stays fully editable afterward.
  // A workflow document keeps what was saved for its own Purchase Order.
  useEffect(() => {
    const own = !!savedDraft && !!requisition && requisition._id === savedDraft.requisition;
    const rows = own && workflowDocument ? orderItemsFrom(workflowDocument) : [];
    setItems(rows.length ? rows : [emptyOrderItem]);
    setPoLines(null);
    if (!requisition) {
      setVendor(null);
      setProject("");
      return;
    }
    setVendor((requisition.vendorId as unknown as Vendor) || null);
    setProject(requisition.project?._id || "");
    setVatPercentage((own ? savedDraft.vatPercentage : requisition.vatPercentage) ?? 0);
    setVatExemptReason((own ? savedDraft.vatExemptReason : requisition.vatExemptReason) || "");
    const hasUnmatchableLines = (requisition.items || []).some((item) => !item.product);
    linesRequest({ url: `requisitions/${requisition._id}/remaining-quantities`, language })
      .then((res) => setPoLines({ lines: res.data || [], hasUnmatchableLines }))
      .catch((err) => notifyError({ language, message: (err as { message?: string })?.message || translate("Could not load the Purchase Order lines.", "تعذر تحميل بنود أمر الشراء.") }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requisition]);
  const [withholdingTaxPercentage, setWithholdingTaxPercentage] = useState<string | number>(savedDraft?.withholdingTaxPercentage ?? 0);
  // Optional PDFs, uploaded right after the order is created.
  const [attachmentFiles, setAttachmentFiles] = useState<File[]>([]);
  const uploadAttachment = useAttachmentUpload();

  // Preview only (the backend recomputes and stores every amount) - same canonical formula.
  const subtotal = items.reduce((acc, item) => acc + (item.starterSubtotal || 0), 0);
  const orderTotals = calculateOrderTotals(subtotal, vatPercentage, withholdingTaxPercentage);

  // No vendor<->project relationship exists in the data model (unlike Sales Order's customer
  // scoping) - every project is offered regardless of the selected vendor (docs section "Purchase
  // Orders - Add Project Number").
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

  const addNewItem = () => setItems((prevItems) => [...prevItems, emptyOrderItem]);

  const { privateRequest, loading, setLoading, error, setError } = useDataHandler({ initialData: null });

  const enteredItems = items.filter((item) => item.productData);
  const payload = () => ({
    warehouseId,
    vendorId: vendor?._id,
    requisition: requisition?._id,
    project: project || undefined,
    ...vatPayload(),
    vatTreatment,
    withholdingTaxPercentage: Number(withholdingTaxPercentage) || 0,
    items: enteredItems.map((item) => ({
      productId: item.productData?._id,
      unitPrice: item.unitPrice,
      itemDiscount: item.itemDiscount,
      starterQuantity: item.starterQuantity,
    })),
  });
  /** What keeps the invoice from being saved, or "". */
  const problem = () =>
    (!requisition ? translate("A Purchase Order is required to create a Purchase Invoice.", "يجب اختيار أمر شراء لإنشاء فاتورة مشتريات.") : "") ||
    validation({ vendor, warehouse: warehouseId, items: enteredItems, poLines }, language) ||
    (reasonMissing ? translate("VAT is 0%: give the reason this invoice carries no VAT.", "الضريبة 0%: اذكر سبب عدم وجود ضريبة على هذه الفاتورة.") : "") ||
    (!project ? translate("A project is required to create a Purchase Invoice.", "يجب اختيار مشروع لإنشاء فاتورة مشتريات.") : "");

  const workflow = useWorkflowForm({ module: "purchaseInvoice", document: workflowDocument, build: payload, validate: problem, files: attachmentFiles });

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
        url: `purchaseorder`,
        data: payload(),
      });

      // The order is saved; a file that fails to upload is reported and can be attached from its page.
      const failed = await uploadPendingAttachments(uploadAttachment, "purchase-orders", response.data._id, attachmentFiles);
      if (failed.length)
        notifyError({
          language,
          message: translate(
            `The order was saved, but ${failed.length} attachment(s) could not be uploaded: ${failed.map((f) => `${f.file.name} (${f.error})`).join(", ")}`,
            `تم حفظ الطلب، لكن تعذر رفع ${failed.length} من المرفقات: ${failed.map((f) => `${f.file.name} (${f.error})`).join("، ")}`,
          ),
        });
      navigate(`/${paths.admin}/${paths.home}/${paths.purchaseOrders}/${response.data._id}`);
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
            disabled={!requisition || !project || !workflow.ready}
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

      {/* Total Amount */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs md:text-sm">
        <div className="flex items-center gap-1.5">
          <span className="text-gray-600">{translate("Order Total Amount", "اجمالى سعر الطلب")}:</span>
          <span className="font-bold text-gray-800">{`${orderTotals.total.toFixed(2)} ${translations.currency}`}</span>
        </div>
        {orderTotals.total !== subtotal && (
          <div className="flex items-center gap-1.5">
            <span className="text-gray-500">{translate("Subtotal (before tax)", "الإجمالي قبل الضريبة")}:</span>
            <span className="text-gray-700">{`${subtotal.toFixed(2)} ${translations.currency}`}</span>
          </div>
        )}
      </div>

      <hr />

      {/* Required - selecting a Purchase Order sets and locks its vendor and project below (docs
          section "Link Purchase Invoices to Purchase Orders"). */}
      <RequisitionSelect requisition={requisition} setRequisition={setRequisition} />

      <hr />

      <VendorWarehouseSection
        vendor={vendor}
        setVendor={setVendor}
        warehouseId={warehouseId}
        setWarehouseId={setWarehouseId}
        locked={!!requisition}
      />

      <hr />

      {/* Project (mandatory - docs section "Purchase Orders - Project is Required") - locked to the
          selected Purchase Order's project once one is chosen. */}
      {requisition ? (
        <TextInput
          label={translate("Project", "المشروع")}
          value={`${requisition.project?.projectNumber || ""}${requisition.project?.name ? ` - ${requisition.project.name}` : ""}`}
          readOnly
          description={translate("Set by the selected Purchase Order.", "محدد من أمر الشراء المختار.")}
          style={{ maxWidth: 300 }}
        />
      ) : (
        <Select
          label={translate("Project", "المشروع")}
          placeholder={translate("Select a Purchase Order first", "اختر أمر شراء أولاً")}
          value={project || null}
          onChange={(v) => setProject(v || "")}
          data={projects.map((p) => ({ value: p._id, label: `${p.projectNumber}${p.name ? ` - ${p.name}` : ""}` }))}
          searchable
          required
          withAsterisk
          disabled
          style={{ maxWidth: 300 }}
        />
      )}

      <hr />

      <OrderTaxSection
        amount={subtotal}
        vatPercentage={vatPercentage}
        setVatPercentage={setVatPercentage}
        vatExemptReason={vatExemptReason}
        setVatExemptReason={setVatExemptReason}
        withholdingTaxPercentage={withholdingTaxPercentage}
        setWithholdingTaxPercentage={setWithholdingTaxPercentage}
        vatTreatment={vatTreatment}
        setVatTreatment={setVatTreatment}
        taxScope="purchase"
        vendorWhtTaxCode={vendor?.whtApplicable ? vendor.whtTaxCode || null : null}
      />

      <hr />

      <OrderItemsSection items={items} setItems={setItems} addNewItem={addNewItem} poLines={poLines} />

      <hr />

      {!workflowDocument && <AttachmentPicker files={attachmentFiles} onChange={setAttachmentFiles} disabled={loading || !!workflow.saving} />}
      <WorkflowFormActions form={workflow} />
    </AdminLayoutBox>
  );
}
