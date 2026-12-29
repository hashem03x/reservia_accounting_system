import { GpRequestStatus } from "@/types/commercial";

export const gpPct = (v: number | null | undefined) => (typeof v === "number" ? `${Math.round(v * 10000) / 100}%` : "-");

export const GP_STATUS: Record<GpRequestStatus, { en: string; ar: string; color: string }> = {
  pending: { en: "Waiting for the Managing Director", ar: "بانتظار العضو المنتدب", color: "yellow" },
  approved: { en: "Approved", ar: "تمت الموافقة", color: "teal" },
  rejected: { en: "Rejected", ar: "مرفوض", color: "red" },
  withdrawn: { en: "Withdrawn", ar: "مسحوب", color: "gray" },
  stale: { en: "No longer valid", ar: "لم يعد صالحاً", color: "orange" },
};
