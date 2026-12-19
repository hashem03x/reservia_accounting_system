import AdminLayoutBox from "@/components/ui/admin-layout-box";
import { DocumentWorkflowPanel } from "@/components/global/workflow/workflow-panel";
import { useOrder } from "../../../context";
import HeaderSection from "./_components/header-section";
import VendorWarehouseSection from "./_components/vendor-warehouse-section";
import OrderItemsSection from "./_components/order-items-section";
import ProjectAllocationSection from "./_components/project-allocation-section";

export default function Overview() {
  const { order } = useOrder();

  return (
    <AdminLayoutBox>
      <DocumentWorkflowPanel module="purchaseInvoice" documentId={order._id} />
      <HeaderSection />
      <hr />
      <VendorWarehouseSection />
      <hr />
      <OrderItemsSection />
      <hr />
      <ProjectAllocationSection />
    </AdminLayoutBox>
  );
}
