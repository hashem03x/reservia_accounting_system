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

/** DE-CR-CAT-01: a Deal Engine category as GET crm/leads/categories returns it. */
export type CrmCategory = { name: string; nameAr: string | null; aliases: string[]; sizeLabelEn: string; sizeLabelAr: string; sizeUnit: string; isPv: boolean; active: boolean };

// A lead saved without a category reads it from its system type (backend utils/crm/leadSize.js#categoryOfLead).
const SYSTEM_TYPE_CATEGORY: Record<string, string> = { on_grid: "On-Grid C&I", off_grid: "Off-Grid", hybrid: "Hybrid" };
export const categoryNameOfLead = (lead: { category?: string | null; systemType?: string | null }) => lead.category || SYSTEM_TYPE_CATEGORY[lead.systemType || ""] || null;

export const findCategory = (categories: CrmCategory[], name: string | null | undefined) =>
  (name ? categories.find((c) => c.name === name || c.aliases.includes(name)) : null) || null;

export const categoryLabel = (translate: Translate, categories: CrmCategory[], name: string | null | undefined) => {
  const found = findCategory(categories, name);
  return found ? translate(found.name, found.nameAr || found.name) : name || "-";
};

/** True when the lead's size is the PV size in kWp; false for a solar lead of a non-PV category. */
export const usesKwp = (category: CrmCategory | null | undefined, dealType: CrmDealType | null | undefined) => isOmDealType(dealType) || !category || category.isPv;

/** L2 / L6: the kWp label, or the category's own size label (number of lights, litres per day). */
export const sizeLabel = (translate: Translate, dealType: CrmDealType | null | undefined, category?: CrmCategory | null) => {
  if (!usesKwp(category, dealType)) return translate(category!.sizeLabelEn, category!.sizeLabelAr);
  return isOmDealType(dealType) ? translate("Installed system size (kWp)", "حجم النظام المركّب (كيلووات ذروة)") : translate("Approx. system size (kWp)", "حجم النظام التقريبي (كيلووات ذروة)");
};

const UNIT_AR: Record<string, string> = { kWp: "ك.و.ذ", lights: "وحدة إنارة", "L/day": "لتر/يوم" };
/** "12 kWp", "47 lights". Only one of the two size fields is ever filled (the server keeps it so). */
export const leadSizeText = (translate: Translate, categories: CrmCategory[], lead: { category?: string | null; systemSizeKwp?: number | null; sizeValue?: number | null }) => {
  if (lead.systemSizeKwp != null) return `${lead.systemSizeKwp} ${translate("kWp", UNIT_AR.kWp)}`;
  const unit = findCategory(categories, lead.category)?.sizeUnit || "";
  return `${lead.sizeValue ?? ""} ${translate(unit, UNIT_AR[unit] || unit)}`.trim();
};

/** Same message as the server, naming the field; null when valid. */
export function sizeError(translate: Translate, value: string | number | null | undefined, dealType: CrmDealType | null | undefined, category?: CrmCategory | null): string | null {
  const label = sizeLabel(translate, dealType, category);
  if (value === "" || value === null || value === undefined) return translate(`${label} is required - a number above 0 with up to two decimals.`, `${label} مطلوب - رقم أكبر من صفر بحد أقصى منزلتين عشريتين.`);
  const n = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(n) || n <= 0) return translate(`${label} must be a number above 0.`, `${label} يجب أن يكون رقماً أكبر من صفر.`);
  if (Math.abs(Math.round(n * 100) - n * 100) > 1e-6) return translate(`${label} can have at most two decimals.`, `${label} بحد أقصى منزلتين عشريتين.`);
  return null;
}

/** L4: the "Size missing" flag (a lead that arrived without a size - CSV / website / ad form). */
export const isSizeMissing = (lead: { systemSizeKwp?: number | null; sizeValue?: number | null } | null | undefined) => !(Number(lead?.systemSizeKwp ?? lead?.sizeValue) > 0);

export type SizeSuggestion = { kwp: number | null; basis: string; monthlyKwh?: number | null; missing?: string };
