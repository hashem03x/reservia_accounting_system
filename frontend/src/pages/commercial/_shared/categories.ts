import { CategoryDetail, CategorySection, CommercialProject, CommercialRevision, COMMERCIAL_CATEGORIES } from "@/types/commercial";
import { hasPricedLine } from "./boqLineStatus";

// DE-CR-CAT-01 Rev 03, C-01 / C-04: the categories come from form-options `categoryDetails` (the
// settings table); this built-in list is what the screens use until, or if, that has not arrived.
const section = (key: string, en: string, ar: string): CategorySection => ({ key, en, ar });
export const OTHER_SECTION = section("other", "Other", "أخرى");
const PV_SECTIONS = [section("equipment", "Equipment", "المعدات"), section("installation", "Installation", "التركيب"), section("transport", "Transport and site costs", "النقل وتكاليف الموقع"), OTHER_SECTION];
const LIGHTING_SECTIONS = [
  section("survey", "Survey, design and permits", "المعاينة والتصميم والتصاريح"),
  section("lights", "Light equipment", "معدات الإنارة"),
  section("poles", "Poles and foundations", "الأعمدة والقواعد"),
  section("labour", "Labour", "العمالة"),
  section("lifting", "Lifting and tools", "الرفع والمعدات"),
  section("transport", "Transport and site costs", "النقل وتكاليف الموقع"),
  section("handover", "Testing, handover and risk", "الاختبار والتسليم والمخاطر"),
  OTHER_SECTION,
];
const WATER_SECTIONS = [
  section("survey", "Survey, design and permits", "المعاينة والتصميم والتصاريح"),
  section("solar", "Solar equipment", "المعدات الشمسية"),
  section("safety", "Safety, water quality and measuring", "السلامة وجودة المياه والقياس"),
  section("pipework", "Pipework, power and building work", "المواسير والكهرباء وأعمال البناء"),
  section("labour", "Labour", "العمالة"),
  section("transport", "Lifting, transport and site costs", "الرفع والنقل وتكاليف الموقع"),
  section("handover", "Testing, handover and risk", "الاختبار والتسليم والمخاطر"),
  OTHER_SECTION,
];

const pv = (name: string, inputForm: string): CategoryDetail => ({
  name, inputForm, boqTemplate: "pv", isPv: true, sizeKind: "kwp", sizeUnit: "kWp", sizeLabelEn: "Estimated capacity, kWp", sizeLabelAr: "القدرة التقديرية بالكيلووات", sections: PV_SECTIONS,
});

export const BUILT_IN_CATEGORIES: CategoryDetail[] = [
  pv("On-Grid C&I", "on_grid"),
  pv("Off-Grid", "off_grid"),
  pv("Hybrid", "hybrid"),
  pv("Agriculture Pumping", "pumping"),
  pv("Utility Scale", "on_grid"),
  { name: "Solar Lighting", nameAr: "إنارة شمسية", aliases: ["Street Lighting"], inputForm: "lighting", boqTemplate: "lighting", isPv: false, sizeKind: "lights", sizeUnit: "lights", sizeLabelEn: "Approx. number of lights", sizeLabelAr: "العدد التقريبي لوحدات الإنارة", sections: LIGHTING_SECTIONS },
  { name: "Solar Water Heating", nameAr: "سخانات شمسية", inputForm: "water_heating", boqTemplate: "water_heating", isPv: false, sizeKind: "litres_per_day", sizeUnit: "L/day", sizeLabelEn: "Approx. litres per day", sizeLabelAr: "عدد اللترات التقريبي يومياً", sections: WATER_SECTIONS },
];

export function findCategory(details: CategoryDetail[] | undefined, name: string | null | undefined): CategoryDetail | null {
  if (!name) return null;
  const match = (list: CategoryDetail[]) => list.find((c) => c.name === name) || list.find((c) => (c.aliases || []).includes(name));
  return match(details || []) || match(BUILT_IN_CATEGORIES) || null;
}
/** Today's name of a stored category ("Street Lighting" -> "Solar Lighting"). */
export const canonicalCategory = (name: string, details?: CategoryDetail[]) => findCategory(details, name)?.name || name;
/** An unknown category is treated as PV, which is how every screen behaved before this change. */
export const isPvCategory = (name: string, details?: CategoryDetail[]) => findCategory(details, name)?.isPv !== false;
export const categorySections = (name: string, details?: CategoryDetail[]) => findCategory(details, name)?.sections || PV_SECTIONS;

/** The category pickers: active names from the settings table, else the built-in list. */
export const categoryNames = (details: CategoryDetail[] | undefined) =>
  details?.length ? details.filter((c) => c.active !== false).map((c) => c.name) : (COMMERCIAL_CATEGORIES as string[]);

/** B-11: basic-mode and lighting / water heating revisions only, current, calculated, priced and not won. */
export const targetPriceAvailable = (project: CommercialProject, revision: CommercialRevision, details?: CategoryDetail[]) =>
  revision.isCurrent && revision.status !== "Draft" && project.outcome !== "Won" && hasPricedLine(revision.boqLines) && (revision.engineeringMode === "basic" || !isPvCategory(project.category, details));

/** "47 lights", "25 kWp", or "Size to be confirmed" (B-04). */
export function sizeText(project: CommercialProject, translate: (en: string, ar: string) => string, details?: CategoryDetail[]) {
  const cat = findCategory(details, project.category);
  const value = project.estimatedSize?.value ?? (cat?.isPv !== false ? project.estimatedKwp : null);
  if (typeof value === "number" && value > 0) {
    const unit = cat?.sizeUnit || project.estimatedSize?.unit || "";
    const shown = unit === "lights" ? translate("lights", "وحدة إنارة") : unit === "L/day" ? translate("L/day", "لتر/يوم") : unit === "kWp" ? translate("kWp", "ك.و.ذ") : unit;
    return `${value.toLocaleString("en-US")} ${shown}`.trim();
  }
  return translate("Size to be confirmed", "الحجم قيد التأكيد");
}
