import { Bilingual, WorkflowStage } from "@/types/workflow";

// What a stage is for. It decides which button moves the document on: Save as Complete, Approve or Post.
export type StageKind = "work" | "approval" | "posting";
export const STAGE_KINDS: Record<StageKind, { label: Bilingual; hint: Bilingual }> = {
  work: { label: { en: "Work step", ar: "خطوة عمل" }, hint: { en: "Finished with Save as Complete.", ar: "تنتهي بـ «حفظ كمكتمل»." } },
  approval: { label: { en: "Approval", ar: "اعتماد" }, hint: { en: "Finished with Approve.", ar: "تنتهي بـ «اعتماد»." } },
  posting: { label: { en: "Posting", ar: "ترحيل" }, hint: { en: "The last stage. Finished with Post.", ar: "المرحلة الأخيرة. تنتهي بـ «ترحيل»." } },
};
export const kindOf = (s: WorkflowStage): StageKind => (s.isPosting ? "posting" : s.approvalRequired ? "approval" : "work");

export const VERSION_STATUS = {
  draft: { label: { en: "Draft", ar: "مسودة" }, color: "yellow" },
  active: { label: { en: "Active", ar: "مُفعّل" }, color: "green" },
  inactive: { label: { en: "Inactive", ar: "غير مُفعّل" }, color: "gray" },
} as const;
