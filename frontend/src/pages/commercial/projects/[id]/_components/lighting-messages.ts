// Arabic for the lighting engine's field errors and warnings (lightingEngine.js sends English only).
// Numbers come from the engine result where it holds them; a text never quotes one it was not given.

const choose = (what: string) => `اختر ${what} من القائمة.`;
const positive = (what: string) => `أدخل ${what} برقم أكبر من صفر.`;
const between = (what: string, min: number, max: number) => `أدخل ${what} من ${min} إلى ${max}.`;
const atLeast = (what: string, min: number) => `أدخل ${what} (${min} أو أكثر).`;

const LIGHT_DATA: [string, string][] = [["lumens", "شدة الإضاءة (لومن)"], ["panel Wp", "قدرة اللوح (وات ذروة)"], ["battery Wh", "سعة البطارية (وات ساعة)"]];

// A function where one field has more than one engine message.
export const ERROR_AR: Record<string, string | ((message: string) => string)> = {
  areaType: choose("نوع المنطقة"),
  quantityBasis: choose("أساس الكمية"),
  arrangement: choose("ترتيب الأعمدة"),
  lightingClass: choose("فئة الإضاءة"),
  systemType: choose("نوع النظام"),
  mounting: choose("طريقة التثبيت"),
  foundationType: choose("نوع القاعدة"),
  dust: choose("مستوى الأتربة"),
  soil: choose("نوع التربة"),
  buried: choose("حالة الكابلات والمواسير المدفونة"),
  surfaceType: choose("نوع السطح"),
  poleType: choose("نوع العمود والطلاء"),
  workingLimits: choose("قيود العمل"),
  colourTempK: choose("لون الإضاءة"),
  lightKey: (message) => {
    const missing = LIGHT_DATA.find(([en]) => message.includes(`has no ${en}`));
    return missing ? `موديل وحدة الإنارة لا يحتوي على ${missing[1]}. أضفها في قائمة الأسعار.` : "اختر موديل وحدة الإنارة.";
  },
  lengthM: positive("الطول"),
  areaM2: positive("المساحة المطلوب إنارتها"),
  widthM: between("عرض المنطقة المضاءة (م)", 1, 50),
  clientQty: atLeast("كمية العميل بعدد صحيح", 1),
  studyQty: atLeast("عدد الوحدات من دراسة الإضاءة بعدد صحيح", 1),
  studyFile: "ارفع دراسة الإضاءة للطريق العام.",
  quantityOverride: atLeast("الكمية المعدلة بعدد صحيح", 1),
  quantityOverrideReason: "اذكر سبب تعديل الكمية.",
  mountingHeightM: positive("ارتفاع التركيب"),
  poleSpacingM: positive("المسافة بين الأعمدة"),
  hoursFull: between("ساعات القدرة الكاملة", 0, 14),
  hoursDimmed: (message) => (message.startsWith("Full hours") ? "مجموع ساعات القدرة الكاملة والخافتة يجب ألا يزيد على 14." : between("ساعات الإضاءة الخافتة", 0, 14)),
  dimmedPct: between("مستوى الخفت (%)", 10, 100),
  autonomyNights: between("ليالي الاستقلالية بعدد صحيح", 1, 7),
  sunKwhM2: between("إشعاع أسوأ شهر", 1, 8),
  seaDistanceKm: atLeast("المسافة من البحر (كم)", 0),
  windKmh: positive("سرعة الرياح التصميمية"),
  hottestAirC: between("أعلى درجة حرارة للهواء (°م)", -20, 70),
  surfaceM2: atLeast("مساحة السطح المطلوب إصلاحه (م²)", 0),
  armLengthM: atLeast("طول الذراع (م)", 0),
  tiltDeg: between("زاوية الميل (درجة)", 0, 90),
  foundationLengthM: (message) => {
    if (message.startsWith("Above the foundation table")) return "الارتفاع أعلى من جدول القواعد: يُدخل المهندس مقاس القاعدة.";
    if (message.startsWith("Enter length, width")) return "أدخل طول القاعدة وعرضها وعمقها معاً، أو اتركها كلها فارغة.";
    return positive("طول القاعدة");
  },
  foundationWidthM: positive("عرض القاعدة"),
  foundationDepthM: positive("عمق القاعدة"),
  distanceKm: atLeast("المسافة من المخزن (كم)", 0),
  omYears: between("سنوات التشغيل والصيانة بعدد صحيح", 1, 5),
  visitsPerYear: between("زيارات الخدمة سنوياً بعدد صحيح", 1, 12),
  repairHours: positive("مدة الإصلاح الموعودة"),
  batteryLifeYears: between("عمر البطارية (سنة)", 5, 10),
  sparePct: between("نسبة القطع الاحتياطية (%)", 0, 100),
  supplierCount: atLeast("عدد الموردين بعدد صحيح", 1),
};

type Result = Record<string, unknown>;
// Wraps a figure so that it reads in order inside Arabic text.
const figure = (v: unknown) => (typeof v === "number" ? `\u2068${v.toLocaleString("en-US")}\u2069` : null);
const withFigures = (values: unknown[], text: (...f: string[]) => string, plain: string) => {
  const figures = values.map(figure);
  return figures.every((f) => f !== null) ? text(...(figures as string[])) : plain;
};

export const WARNING_TEXT_AR: Record<string, (result: Result) => string> = {
  power_assumed: (r) => withFigures([r.inputW], (w) => `القدرة مفترضة من اللومن لأن المورد لم يذكرها: ${w} وات.`, "القدرة مفترضة من اللومن لأن المورد لم يذكرها."),
  lux_below_class: (r) => withFigures([r.avgLux, r.classLux], (a, c) => `متوسط الإضاءة ${a} لكس أقل من قيمة الفئة المختارة (${c} لكس).`, "متوسط الإضاءة أقل من قيمة الفئة المختارة."),
  nights_below_autonomy: (r) => withFigures([r.nightsCovered], (n) => `البطارية تغطي ${n} ليلة فقط، أقل من الاستقلالية المطلوبة.`, "البطارية لا تغطي عدد ليالي الاستقلالية المطلوبة."),
  autonomy_below_minimum: () => "الاستقلالية أقل من الحد الأدنى لعدد الليالي.",
  chemistry_assumed: () => "نوع البطارية غير مسجل في قائمة الأسعار: تم افتراض LiFePO4.",
  sun_regional: (r) => withFigures([r.sunKwhM2], (s) => `القيمة الإقليمية غير مدخلة: استُخدم إشعاع أسوأ شهر ${s} ك.و.س/م²/يوم.`, "القيمة الإقليمية لإشعاع أسوأ شهر غير مدخلة."),
  panel_below_needed: (r) => withFigures([r.panelNeededWp, r.panelWp], (n, f) => `مطلوب لوح بقدرة ${n} وات ذروة، والمركب ${f} وات ذروة.`, "قدرة اللوح المطلوبة أكبر من المركبة."),
  height_out_of_range: (r) => withFigures([r.mountingHeightM], (h) => `ارتفاع التركيب ${h} م خارج نطاق الموديل.`, "ارتفاع التركيب خارج نطاق الموديل."),
  spacing_above_max: (r) => withFigures([r.poleSpacingM], (s) => `المسافة بين الأعمدة ${s} م أكبر من الحد الأقصى للموديل.`, "المسافة بين الأعمدة أكبر من الحد الأقصى للموديل."),
  air_temperature: () => "أعلى درجة حرارة للهواء ليست أقل من الحد الأقصى لوحدة الإنارة.",
  colour_temperature: () => "لون الإضاءة المختار يختلف عن المسجل لهذا الموديل.",
  wind_above_design: () => "سرعة الرياح أعلى من التصميم: يؤكد المهندس الإنشائي العمود والقاعدة.",
  shading: () => "الأعمدة مظللة: لن يُعاد شحن الوحدة المتكاملة بالكامل.",
  installation_method: () => "لا يوجد وصول لمعدة الرفع: راجع طريقة التركيب.",
  coastal: () => "موقع ساحلي: طبقة دهان فوق الجلفنة وفحص صدأ سنوي.",
  bolts_by_engineer: () => "يحدد المهندس عدد مسامير التثبيت لهذا الارتفاع.",
  drawing_required: () => "مطلوب رسم قبل الإصدار في موقع عام.",
};

/** The Arabic for one engine error or warning; the engine's own text when there is none. */
export const errorAr = (field: string, message: string) => {
  const entry = ERROR_AR[field];
  return (typeof entry === "function" ? entry(message) : entry) || message;
};
export const warningAr = (code: string, message: string, result: Result) => WARNING_TEXT_AR[code]?.(result) || message;
