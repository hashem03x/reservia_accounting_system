// DE-CR-CAT-01 Rev 03, section 3 - the lighting form's choices, labels and Arabic wording.
type Pair = [en: string, ar: string];
export type Option = [value: string, en: string, ar: string];

export const CHOICES: Record<string, Option[]> = {
  areaType: [
    ["internal_road", "Internal road", "طريق داخلي"],
    ["public_road", "Public road", "طريق عام"],
    ["car_park", "Car park or yard", "موقف سيارات أو ساحة"],
    ["pathway", "Pathway", "ممر مشاة"],
    ["perimeter", "Perimeter fence", "سور محيطي"],
    ["garden", "Garden", "حديقة"],
  ],
  quantityBasis: [["calculated", "Calculated", "محسوبة"], ["client", "Client quantity", "كمية العميل"]],
  arrangement: [["one_side", "One side", "جانب واحد"], ["both_sides", "Both sides", "الجانبان"], ["staggered", "Staggered", "متبادل"], ["area_grid", "Area grid", "شبكة على المساحة"]],
  lightingClass: [["P1", "P1 - 15 lux (busy gates, loading)", "P1 - 15 لكس (بوابات ومناطق تحميل)"], ["P2", "P2 - 10 lux (car parks, yards)", "P2 - 10 لكس (مواقف وساحات)"], ["P3", "P3 - 7.5 lux (internal roads)", "P3 - 7.5 لكس (طرق داخلية)"], ["P4", "P4 - 5 lux (quiet residential)", "P4 - 5 لكس (طرق سكنية هادئة)"], ["P5", "P5 - 3 lux (pathways)", "P5 - 3 لكس (ممرات)"], ["P6", "P6 - 2 lux (gardens, perimeter)", "P6 - 2 لكس (حدائق وأسوار)"]],
  systemType: [["all_in_one", "All-in-one", "وحدة متكاملة"], ["split", "Split (separate panel and battery)", "منفصلة (لوح وبطارية منفصلان)"]],
  mounting: [["new_pole", "New pole", "عمود جديد"], ["existing_pole", "Existing pole", "عمود قائم"], ["wall_bracket", "Wall bracket", "حامل حائط"]],
  foundationType: [["precast", "Precast concrete", "قاعدة سابقة الصب"], ["cast", "Cast on site", "صب في الموقع"], ["client", "By client", "على العميل"]],
  dust: [["normal", "Normal", "عادي"], ["heavy", "Heavy (desert track, cement, quarry)", "كثيف (طريق صحراوي، أسمنت، محجر)"]],
  soil: [["sand", "Sand", "رملية"], ["clay", "Clay", "طينية"], ["rock", "Rock", "صخرية"], ["filled", "Filled ground", "ردم"], ["unknown", "Unknown", "غير معروفة"]],
  buried: [["none", "None", "لا يوجد"], ["marked", "Marked on drawing", "موضحة على الرسم"], ["not_checked", "Not checked", "لم يتم الفحص"]],
  surfaceType: [["none", "None", "لا يوجد"], ["asphalt", "Asphalt", "أسفلت"], ["tiles", "Tiles", "بلاط"], ["concrete", "Concrete", "خرسانة"]],
  poleType: [["galvanised", "Galvanised steel", "حديد مجلفن"], ["galvanised_painted", "Galvanised and painted", "مجلفن ومدهون"], ["aluminium", "Aluminium", "ألومنيوم"], ["client", "By client", "على العميل"]],
  colourTempK: [["3000", "3,000 K", "3,000 كلفن"], ["4000", "4,000 K", "4,000 كلفن"], ["5000", "5,000 K", "5,000 كلفن"], ["6500", "6,500 K", "6,500 كلفن"]],
  workingLimits: [["day", "Day work", "عمل نهاري"], ["night", "Night only", "ليلاً فقط"], ["permit", "Permit area", "منطقة بتصريح"]],
};

export const EXTRA_CHOICES: Option[] = [
  ["motion_sensor", "Motion sensor", "حساس حركة"],
  ["remote_monitoring", "Remote monitoring", "مراقبة عن بعد"],
  ["anti_theft_bolts", "Anti-theft bolts", "مسامير ضد السرقة"],
  ["anti_climb", "Anti-climb", "مانع تسلق"],
];

export const DUTY_CHOICES: Option[] = [
  ["foundations", "Foundations", "القواعد"],
  ["lifting", "Lifting", "الرفع"],
  ["permits", "Permits", "التصاريح"],
  ["surfaceRepair", "Surface repair", "إصلاح السطح"],
  ["storage", "Storage", "التخزين"],
  ["training", "Client training", "تدريب العميل"],
];

/** Shown until the first preview returns the Pricing Config values (result.defaults). */
export const FALLBACK: Record<string, unknown> = {
  areaType: "internal_road", quantityBasis: "calculated", arrangement: "one_side", lightingClass: "P3",
  systemType: "all_in_one", mounting: "new_pole", foundationType: "precast", liftingAccess: true, shading: false,
  dust: "normal", soil: "unknown", highGroundwater: false, buried: "not_checked", surfaceType: "none",
  poleType: "galvanised", colourTempK: 4000, workingLimits: "day", hasPower: true, hasWater: true, hasStore: true,
  offerOm: false, batteryReserve: true, priceDelivered: false, bracketIncluded: false,
};

export const O_AND_M: Record<string, Pair> = {
  "LM-01": ["Service crew (person-days)", "طاقم الخدمة (يوم فرد)"],
  "LM-02": ["Vehicle days", "أيام السيارة"],
  "LM-03": ["Lift or ladder truck days", "أيام سيارة الرفع"],
  "LM-04": ["Cleaning (light-visits)", "التنظيف (وحدة-زيارة)"],
  "LM-05": ["Repair call-outs", "زيارات الإصلاح"],
  "LM-06": ["Batteries in reserve per year", "بطاريات الاحتياطي سنوياً"],
  "LM-07": ["Yearly report with night test", "التقرير السنوي مع اختبار ليلي"],
};
