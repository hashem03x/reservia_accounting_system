// Types and pure helpers of the solar water heating form (DE-CR-CAT-01 section 4). The rules live in
// backend services/commercial/waterHeatingEngine.js: the form only sends inputs and shows its answer.

export type Values = Record<string, unknown>;

export type PreviewLine = {
  templateCode?: string;
  component: string;
  unit: string;
  qty: number | null;
  unitPrice?: number | null;
  total?: number | null;
  byClient?: boolean;
  locked?: boolean;
  zeroCostReason?: string | null;
  internalNote?: string | null;
};

export type PreviewWarning = { code: string; message: string; needsReason?: boolean };
export type PreviewError = { field: string; message: string; completionOnly?: boolean };

export type Preview = {
  result: Record<string, unknown> & { applied?: Values };
  warnings: PreviewWarning[];
  errors: PreviewError[];
  lines: PreviewLine[];
  om: { lines: PreviewLine[]; tasks: { task: string; frequency: string }[]; visitsPerYear: number; years: number } | null;
};

/** What is sent to the server: untouched and emptied fields are left out, so the server's defaults apply. */
export function toEngineeringInput(values: Values): Values {
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined && v !== null && v !== ""));
}

type Label = [string, string];

export const WARNING_TITLES: Record<string, Label> = {
  STORAGE_BELOW_60: ["Storage temperature below 60°C", "درجة حرارة التخزين أقل من 60 درجة"],
  SUN_NOT_ENTERED: ["Regional sun value not entered", "لم يتم إدخال قيمة الإشعاع للمنطقة"],
  TARGET_ABOVE_80: ["Summer overheating risk", "خطر السخونة الزائدة صيفاً"],
  SOLAR_FRACTION_BELOW_TARGET: ["Solar fraction below target", "نسبة الطاقة الشمسية أقل من المستهدف"],
  COLLECTOR_TYPE_DIFFERS: ["Collector type differs from the model", "نوع المجمع يختلف عن الموديل"],
  ROOF_AREA_SHORT: ["Not enough free roof area", "مساحة السطح المتاحة غير كافية"],
  ROOF_LOAD_UNCHECKED: ["Roof load not checked", "لم يتم فحص حمل السطح"],
  TEST_WATER: ["Test the water", "يجب اختبار المياه"],
  PRESSURE_ABOVE_RATED: ["Water pressure above the model's rating", "ضغط المياه أعلى من تحمل الموديل"],
  PRESSURE_NOT_RATED: ["Check the model's rated pressure", "تحقق من ضغط التشغيل للموديل"],
  REVIEW_TANK_DAYTIME: ["Review the tank size for daytime use", "راجع حجم الخزان للاستخدام النهاري"],
  CLOSED_IN_SUMMER: ["Summer closure: overheating risk", "إغلاق صيفي: خطر السخونة الزائدة"],
  NO_BACKUP: ["No backup heater", "لا يوجد سخان احتياطي"],
  SAVINGS_NEED_DATE_AND_SOURCE: ["Savings need the price date and source", "حساب الوفر يحتاج تاريخ السعر ومصدره"],
  SAVINGS_NEED_HEATER: ["Savings need the existing heater data", "حساب الوفر يحتاج بيانات السخان الحالي"],
  ELEMENT_TOO_SMALL: ["Tank element below the backup power needed", "قدرة عنصر الخزان أقل من المطلوب"],
  OFF_SOUTH: ["Collectors far off south", "انحراف المجمعات كبير عن الجنوب"],
  SHADING: ["Shading: attach a photo", "يوجد تظليل: أرفق صورة"],
  ANTIFREEZE: ["Antifreeze needed", "مطلوب مانع تجمد"],
  COASTAL: ["Coastal site: corrosion-proof supports", "موقع ساحلي: دعامات مقاومة للتآكل"],
  NO_POWER_SUPPLY: ["No power near the tank", "لا يوجد مصدر كهرباء قرب الخزان"],
  NO_CERTIFICATE: ["No product certificate", "لا توجد شهادة للمنتج"],
};

export const CLIENT_ITEMS: { key: string; label: Label }[] = [
  { key: "roofBases", label: ["Roof bases", "قواعد السطح"] },
  { key: "crane", label: ["Crane", "الونش"] },
  { key: "removeOldHeater", label: ["Removal of the old heater", "فك السخان القديم"] },
  { key: "waterTreatment", label: ["Water treatment", "معالجة المياه"] },
  { key: "powerSupply", label: ["Power supply", "مصدر الكهرباء"] },
  { key: "permits", label: ["Permits", "التصاريح"] },
];
