// A PDF attached to a purchase order, sales order or journal entry
// (backend: services/files/attachmentService.js, routes /attachments).
export type AttachmentOwnerKey = "purchase-orders" | "sales-orders" | "journal-entries" | "workflow-instances";

export interface Attachment {
  _id: string;
  ownerType: "PurchaseOrder" | "SalesOrder" | "JournalEntry" | "WorkflowInstance";
  owner: string;
  originalName: string;
  contentType: string;
  size: number;
  sha256: string;
  uploadedBy?: { _id: string; name: string } | null;
  createdAt: string;
}

export interface AttachmentLimits {
  maxBytes: number;
  maxFiles: number;
}
