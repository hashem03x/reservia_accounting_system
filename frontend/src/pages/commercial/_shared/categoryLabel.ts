import { CategoryDetail, CommercialCategory } from "@/types/commercial";
import { findCategory } from "./categories";

// Arabic labels for the built-in categories - one translate-aware label function reused across every
// Commercial page. A settings-only category is labelled from its own `details`.
const LABELS: Partial<Record<CommercialCategory, { en: string; ar: string }>> = {
  "On-Grid C&I": { en: "On-Grid C&I", ar: "ربط بالشبكة" },
  "Off-Grid": { en: "Off-Grid", ar: "خارج الشبكة" },
  Hybrid: { en: "Hybrid", ar: "هجين" },
  "Agriculture Pumping": { en: "Agriculture Pumping", ar: "ضخ مياه زراعي" },
  "Utility Scale": { en: "Utility Scale", ar: "محطات كبرى" },
  "Solar Lighting": { en: "Solar Lighting", ar: "إنارة شمسية" },
  "Street Lighting": { en: "Solar Lighting", ar: "إنارة شمسية" },
  "Solar Water Heating": { en: "Solar Water Heating", ar: "سخانات شمسية" },
};

export function categoryLabel(translate: (en: string, ar: string) => string, details?: CategoryDetail[]) {
  return (category: CommercialCategory | string) => {
    const l = LABELS[category as CommercialCategory];
    if (l) return translate(l.en, l.ar);
    const d = findCategory(details, category);
    return d ? translate(d.name, d.nameAr || d.name) : category;
  };
}
