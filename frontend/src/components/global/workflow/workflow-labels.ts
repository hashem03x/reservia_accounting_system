import { Language } from "@/types/language";
import translate from "@/utils/helpers/translate";
import paths from "@/utils/constants/paths";
import { getRoleLabel } from "@/utils/constants/roles";
import { Role } from "@/types/user";
import { formatDate } from "@/utils/helpers/date-formaters";
import { formatAmount } from "@/utils/helpers/format-amount";
import { WorkflowCellType, WorkflowModuleKey, WorkflowPermission, WorkflowResponsible, WorkflowSection, WorkflowStageState, WorkflowStatus } from "@/types/workflow";

// The words of the workflow screens in one place. Stage names are NOT here: they are data.

type L = { en: string; ar: string };
export const tr = (language: Language, label?: L | null) => (label ? translate(language, label.en, label.ar) : "");

export const STATUS_LABELS: Record<WorkflowStatus, { label: L; color: string }> = {
  active: { label: { en: "In progress", ar: "قيد التنفيذ" }, color: "blue" },
  parked: { label: { en: "Parked", ar: "موقوف مؤقتًا" }, color: "gray" },
  returned: { label: { en: "Returned", ar: "مُعاد" }, color: "orange" },
  rejected: { label: { en: "Rejected", ar: "مرفوض" }, color: "red" },
  posted: { label: { en: "Posted", ar: "مُرحّل" }, color: "green" },
  cancelled: { label: { en: "Cancelled", ar: "ملغي" }, color: "gray" },
};

export const STAGE_STATE_LABELS: Record<WorkflowStageState, { label: L; color: string }> = {
  pending: { label: { en: "Upcoming", ar: "لاحقة" }, color: "gray" },
  current: { label: { en: "Current", ar: "الحالية" }, color: "blue" },
  completed: { label: { en: "Completed", ar: "مكتملة" }, color: "green" },
  returned: { label: { en: "Returned", ar: "أُعيد منها" }, color: "orange" },
  rejected: { label: { en: "Rejected", ar: "رُفض فيها" }, color: "red" },
};

export const PERMISSION_LABELS: Record<WorkflowPermission, L> = {
  view: { en: "View", ar: "عرض" },
  edit: { en: "Edit", ar: "تعديل" },
  park: { en: "Park", ar: "إيقاف مؤقت" },
  complete: { en: "Complete", ar: "إكمال" },
  approve: { en: "Approve", ar: "اعتماد" },
  reject: { en: "Reject", ar: "رفض" },
  return: { en: "Return", ar: "إعادة" },
  post: { en: "Post", ar: "ترحيل" },
  reassign: { en: "Reassign", ar: "إعادة إسناد" },
};

export const HISTORY_LABELS: Record<string, { label: L; color: string }> = {
  created: { label: { en: "Created", ar: "إنشاء" }, color: "blue" },
  edited: { label: { en: "Edited", ar: "تعديل" }, color: "gray" },
  parked: { label: { en: "Parked", ar: "إيقاف مؤقت" }, color: "gray" },
  resumed: { label: { en: "Resumed", ar: "استئناف" }, color: "blue" },
  completed: { label: { en: "Completed", ar: "إكمال" }, color: "green" },
  approved: { label: { en: "Approved", ar: "اعتماد" }, color: "green" },
  rejected: { label: { en: "Rejected", ar: "رفض" }, color: "red" },
  returned: { label: { en: "Returned", ar: "إعادة" }, color: "orange" },
  reassigned: { label: { en: "Reassigned", ar: "إعادة إسناد" }, color: "blue" },
  posted: { label: { en: "Posted", ar: "ترحيل" }, color: "green" },
  post_failed: { label: { en: "Posting failed", ar: "فشل الترحيل" }, color: "red" },
  cancelled: { label: { en: "Cancelled", ar: "إلغاء" }, color: "red" },
  migrated: { label: { en: "Moved to another workflow version", ar: "نقل إلى إصدار آخر" }, color: "gray" },
  attachment_added: { label: { en: "File attached", ar: "إرفاق ملف" }, color: "gray" },
  attachment_removed: { label: { en: "File removed", ar: "حذف ملف" }, color: "gray" },
};

export const SECTION_LABELS: Record<WorkflowSection, { label: L; hint: L; empty: L }> = {
  pending: {
    label: { en: "My Pending Actions", ar: "إجراءاتي المعلقة" },
    hint: { en: "Documents you can complete, approve or post now", ar: "مستندات يمكنك إكمالها أو اعتمادها أو ترحيلها الآن" },
    empty: { en: "Nothing is waiting for you.", ar: "لا يوجد ما ينتظر إجراءك." },
  },
  role: {
    label: { en: "Assigned to My Role", ar: "المسندة إلى دوري" },
    hint: { en: "Open documents at a stage your role works on", ar: "مستندات مفتوحة في مرحلة يعمل عليها دورك" },
    empty: { en: "No open documents are assigned to your role.", ar: "لا توجد مستندات مفتوحة مسندة إلى دورك." },
  },
  parked: {
    label: { en: "Parked Documents", ar: "المستندات الموقوفة" },
    hint: { en: "Saved and put on hold; resume to continue", ar: "محفوظة وموقوفة؛ استأنفها للمتابعة" },
    empty: { en: "No documents are parked.", ar: "لا توجد مستندات موقوفة." },
  },
  approval: {
    label: { en: "Waiting for Approval", ar: "بانتظار الاعتماد" },
    hint: { en: "Documents at an approval stage", ar: "مستندات في مرحلة اعتماد" },
    empty: { en: "No documents are waiting for approval.", ar: "لا توجد مستندات بانتظار الاعتماد." },
  },
  completed: {
    label: { en: "Completed by Me", ar: "أكملتها" },
    hint: { en: "Documents you completed, approved or posted a stage of", ar: "مستندات أكملت أو اعتمدت أو رحّلت إحدى مراحلها" },
    empty: { en: "You have not completed any stage yet.", ar: "لم تكمل أي مرحلة بعد." },
  },
  returned: {
    label: { en: "Returned Documents", ar: "المستندات المعادة" },
    hint: { en: "Sent back for correction", ar: "أُعيدت للتصحيح" },
    empty: { en: "No documents are returned.", ar: "لا توجد مستندات معادة." },
  },
  posted: {
    label: { en: "Posted Documents", ar: "المستندات المُرحّلة" },
    hint: { en: "Finished and locked", ar: "منتهية ومقفلة" },
    empty: { en: "No documents have been posted yet.", ar: "لم يتم ترحيل أي مستند بعد." },
  },
  all: {
    label: { en: "All Documents", ar: "كل المستندات" },
    hint: { en: "Everything you may see", ar: "كل ما يمكنك الاطلاع عليه" },
    empty: { en: "No workflow documents yet.", ar: "لا توجد مستندات بعد." },
  },
};

export const stageName = (language: Language, stage?: { name: string; nameAr?: string } | null) => (stage ? translate(language, stage.name, stage.nameAr || stage.name) : "");

export const responsibleNames = (language: Language, list: WorkflowResponsible[]) =>
  list.map((r) => (r.kind === "role" ? getRoleLabel(r.role as Role, language) : r.name || translate(language, "Unknown user", "مستخدم غير معروف")));

/** The status the user reads: "Waiting for approval" / "Ready to post" are the stage's kind, not a stored status. */
export function statusOf(status: WorkflowStatus, stage?: { approvalRequired: boolean; isPosting: boolean } | null): { label: L; color: string } {
  if (status === "active" && stage?.isPosting) return { label: { en: "Ready to post", ar: "جاهز للترحيل" }, color: "teal" };
  if (status === "active" && stage?.approvalRequired) return { label: { en: "Waiting for approval", ar: "بانتظار الاعتماد" }, color: "yellow" };
  return STATUS_LABELS[status];
}

/** "3 d 4 h" since a moment - how long a document has been sitting at its stage. */
export function timeSince(from: string | null | undefined, language: Language, now = Date.now()): string {
  if (!from) return "-";
  const minutes = Math.max(0, Math.floor((now - new Date(from).getTime()) / 60000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const part = (n: number, en: string, ar: string) => `${n} ${translate(language, en, ar)}`;
  if (days) return hours ? `${part(days, "d", "ي")} ${part(hours, "h", "س")}` : part(days, "d", "ي");
  if (hours) return part(hours, "h", "س");
  return minutes ? part(minutes, "min", "د") : translate(language, "just now", "الآن");
}

export const workflowDocumentPath = (id: string) => `/${paths.admin}/${paths.workflow}/${paths.workflowDocuments}/${id}`;
export const workflowDashboardPath = `/${paths.admin}/${paths.workflow}`;

/** The page of the real document, once it exists. */
export function documentPath(module: WorkflowModuleKey, documentId: string): string {
  const home = `/${paths.admin}/${paths.home}`;
  const base: Record<WorkflowModuleKey, string> = {
    expense: `${home}/${paths.expenses}`,
    salesOrder: `${home}/${paths.salesOrders}`,
    purchaseOrder: `${home}/${paths.purchaseRequisitions}`,
    purchaseInvoice: `${home}/${paths.purchaseOrders}`,
    journalEntry: `/${paths.admin}/${paths.journalEntries}`,
  };
  return `${base[module]}/${documentId}`;
}

/** One value of the read-only document view. */
export function cellText(value: unknown, type: WorkflowCellType, language: Language, currency = "EGP"): string {
  if (value === null || value === undefined || value === "") return "-";
  if (type === "date") return formatDate(value as string, language);
  if (type === "money") return formatAmount(Number(value), currency);
  if (type === "amount" || type === "number") return Number(value).toLocaleString();
  if (type === "i18n") return translate(language, (value as L).en, (value as L).ar) || "-";
  return String(value);
}

type ApiFailure = { message?: string; errors?: { msg: string }[]; details?: { validationErrors?: { field?: string | null; message: string }[] }; validationErrors?: { field?: string | null; message: string }[] };

/** The server's message, or its first validation message. */
export function failureMessage(err: unknown, language: Language): string {
  const e = err as ApiFailure;
  return e?.message || e?.errors?.[0]?.msg || translate(language, "Something went wrong. Please try again later.", "حدث خطأ ما. يرجى المحاولة مرة أخرى لاحقًا.");
}
/** Field-level problems of a refused save ([] when there are none). */
export function failureFields(err: unknown): { field?: string | null; message: string }[] {
  const e = err as ApiFailure;
  return e?.details?.validationErrors || e?.validationErrors || [];
}
