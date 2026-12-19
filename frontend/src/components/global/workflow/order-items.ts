import { ItemDiscount } from "@/types/orders";
import { WorkflowDocument } from "@/types/workflow";

type SavedLine = { product?: string; productId?: string; unitPrice?: number; itemDiscount?: ItemDiscount; starterQuantity?: number };

/**
 * The lines of a sales / purchase invoice still in its workflow, as its form's rows. A product that no
 * longer exists is left out (the form could not show it, and the server would refuse it).
 */
export function orderItemsFrom(doc: WorkflowDocument) {
  return ((doc.data.items || []) as SavedLine[]).flatMap((line) => {
    const product = doc.refs.products?.[String(line.product || line.productId || "")];
    if (!product) return [];
    const unitPrice = Number(line.unitPrice) || 0;
    const itemDiscount: ItemDiscount = line.itemDiscount || { type: "percentage", value: 0 };
    const discount = Number(itemDiscount.value) || 0;
    const unitPriceAfterDiscount = itemDiscount.type === "percentage" ? unitPrice - (unitPrice * discount) / 100 : unitPrice - discount;
    const starterQuantity = Number(line.starterQuantity) || 0;
    return [{ productCode: product.barcode || "", productError: false, productData: product, unitPrice, itemDiscount, unitPriceAfterDiscount, starterQuantity, starterSubtotal: unitPriceAfterDiscount * starterQuantity }];
  });
}
