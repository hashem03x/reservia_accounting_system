// Developer Note Rev 01, Part C (17 Dec 2026) - the lead's system size and comments, UI side. Mirrors
// backend utils/crm/leadSize.js (labels and the validation message); the server checks again and is
// the real rule. The size SUGGESTION (L3) is never computed here - the form asks the server
// (POST crm/leads/size-suggestion), so the configurator rules live in one place.

// Part A, M1: New system (default), O&M contract, Expansion, Service call.
export type CrmDealType = "new_system" | "om_contract" | "expansion" | "service_call";
export const CRM_DEAL_TYPES: CrmDealType[] = ["new_system", "om_contract", "expansion", "service_call"];
/** M1 / L6: about an installed system - opens an O&M record (not a solar project); the size is the installed size. */
export const isOmDealType = (t: CrmDealType | null | undefined) => t === "om_contract" || t === "service_call";
export const COMMENT_MAX_LENGTH = 1000;

type Translate = (en: string, ar: string) => string;

const DEAL_TYPE_LABELS: Record<CrmDealType, [string, string]> = {
  new_system: ["New system", "نظام جديد"],
  om_contract: ["O&M contract", "عقد تشغيل وصيانة"],
  expansion: ["Expansion", "توسعة"],
  service_call: ["Service call", "طلب خدمة"],
};
export const dealTypeLabel = (translate: Translate) => (t: CrmDealType | null | undefined) => {
  const [en, ar] = DEAL_TYPE_LABELS[t || "new_system"] || DEAL_TYPE_LABELS.new_system;
  return translate(en, ar);
};

/** L2 / L6: "Approx. system size (kWp)", or "Installed system size (kWp)" on an O&M contract lead. */
export const sizeLabel = (translate: Translate, dealType: CrmDealType | null | undefined) =>
  isOmDealType(dealType) ? translate("Installed system size (kWp)", "حجم النظام المركّب (كيلووات ذروة)") : translate("Approx. system size (kWp)", "حجم النظام التقريبي (كيلووات ذروة)");

/** Same message as the server, naming the field; null when valid. */
export function sizeError(translate: Translate, value: string | number | null | undefined, dealType: CrmDealType | null | undefined): string | null {
  const label = sizeLabel(translate, dealType);
  if (value === "" || value === null || value === undefined) return translate(`${label} is required - a number above 0 with up to two decimals.`, `${label} مطلوب - رقم أكبر من صفر بحد أقصى منزلتين عشريتين.`);
  const n = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(n) || n <= 0) return translate(`${label} must be a number above 0.`, `${label} يجب أن يكون رقماً أكبر من صفر.`);
  if (Math.abs(Math.round(n * 100) - n * 100) > 1e-6) return translate(`${label} can have at most two decimals.`, `${label} بحد أقصى منزلتين عشريتين.`);
  return null;
}

/** L4: the "Size missing" flag (a lead that arrived without a size - CSV / website / ad form). */
export const isSizeMissing = (lead: { systemSizeKwp?: number | null } | null | undefined) => !(Number(lead?.systemSizeKwp) > 0);

export type SizeSuggestion = { kwp: number | null; basis: string; monthlyKwh?: number | null; missing?: string };
