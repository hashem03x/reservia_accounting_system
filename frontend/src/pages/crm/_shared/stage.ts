import { CrmStage } from "@/types/crm";

// Shared stage display helpers for every Reservia CRM page (pipeline board, leads list, lead
// detail) - one place so a stage's label/color can never drift between pages.

const LABELS: Record<CrmStage, { en: string; ar: string }> = {
  new: { en: "New", ar: "جديد" },
  contacted: { en: "Contacted", ar: "تم التواصل" },
  qualified: { en: "Qualified", ar: "مؤهل" },
  site_survey: { en: "Site survey", ar: "مسح الموقع" },
  // 30 Nov 2026 (Part A1): "Request Proposal" - the Technical Engineer asks the Deal Engine for the
  // proposal; NOT when it goes to the client. Key unchanged, history kept.
  proposal_sent: { en: "Request Proposal", ar: "طلب عرض السعر" },
  negotiation: { en: "Negotiation", ar: "تفاوض" },
  won: { en: "Won", ar: "تم الفوز" },
  lost: { en: "Lost", ar: "خسارة" },
};

export const crmStageLabel = (translate: (en: string, ar: string) => string) => (stage: CrmStage) =>
  translate(LABELS[stage]?.en ?? String(stage), LABELS[stage]?.ar ?? String(stage));

const COLORS: Record<CrmStage, string> = {
  new: "gray",
  contacted: "blue",
  qualified: "indigo",
  site_survey: "cyan",
  proposal_sent: "yellow",
  negotiation: "orange",
  won: "teal",
  lost: "red",
};

export const stageBadgeColor = (stage: CrmStage) => COLORS[stage];
