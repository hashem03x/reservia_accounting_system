// Arabic wording of the messages of waterHeatingEngine.js. The engine sends only { field | code,
// message }, so numbers are read back out of its English text; anything not listed here keeps that text.
import { PreviewError, PreviewWarning } from "./water-heating-model";

const FIELDS: Record<string, string> = {
  systemType: "نوع النظام",
  buildingType: "نوع المبنى",
  demandBasis: "أساس الطلب",
  measuredLitresPerDay: "اللترات المقاسة يومياً",
  rooms: "عدد الغرف",
  guestsPerRoom: "النزلاء لكل غرفة",
  people: "عدد الأشخاص",
  occupancyPct: "نسبة الإشغال",
  litresPerPerson: "لتر لكل فرد يومياً",
  otherUseLPerDay: "استخدام المطبخ أو المغسلة أو التصنيع",
  hotC: "درجة حرارة تخزين الماء الساخن",
  coldC: "درجة حرارة الماء البارد",
  sunKwhM2Day: "متوسط الإشعاع السنوي",
  solarFractionPct: "نسبة الطاقة الشمسية المستهدفة",
  collectorEfficiencyPct: "كفاءة المجمع",
  collectorType: "نوع المجمع",
  unitKey: "الموديل",
  tankCount: "عدد الخزانات",
  freeRoofAreaM2: "مساحة السطح المتاحة",
  roofType: "نوع السطح",
  roofLoadChecked: "فحص حمل السطح",
  pipeToUseM: "طول الماسورة من الخزان لنقطة الاستخدام",
  waterHardness: "عسر المياه",
  waterPressure: "ضغط المياه",
  waterPressureBar: "الضغط المقاس",
  usePattern: "وقت استخدام الماء الساخن",
  backupHeater: "السخان الاحتياطي",
  backupReason: "سبب عدم وجود سخان احتياطي",
  existingHeaterType: "السخان الحالي",
  existingHeaterEfficiencyPct: "كفاءة السخان الحالي",
  tariffPrice: "التعريفة أو سعر الوقود",
  tariffKwhPerUnit: "ك.و.س في وحدة الوقود",
  returnLoopM: "طول خط الرجوع",
  collectorsToTankM: "طول الماسورة من المجمعات للخزان",
  offSouthDeg: "الانحراف عن الجنوب",
  tiltDeg: "زاوية الميل",
  lowestNightC: "أدنى درجة حرارة ليلاً",
  distanceToSeaKm: "المسافة إلى البحر",
  floors: "ارتفاع المبنى بالأدوار",
  tankRoomSpaceM: "المساحة المتاحة بغرفة الخزان",
  doorWidthM: "عرض الباب",
  powerSupply: "مصدر الكهرباء قرب الخزان",
  certificate: "شهادة المنتج",
  distanceKm: "المسافة من مخزننا",
  workingLimits: "قيود العمل",
  omYears: "سنوات التشغيل والصيانة",
  visitsPerYear: "زيارات الخدمة سنوياً",
};

/** Messages with their own wording, matched on the engine's English sentence. */
const SPECIFIC: [RegExp, (m: RegExpMatchArray) => string][] = [
  [/^A central system can not store water below (\S+)°C/, (m) => `لا يمكن للنظام المركزي تخزين الماء تحت ${m[1]} درجة مئوية (بكتيريا الليجيونيلا).`],
  [/^Cold water temperature must be below the storage/, () => "يجب أن تكون درجة حرارة الماء البارد أقل من درجة حرارة التخزين."],
  [/^Choose a collector model/, () => "اختر موديل المجمع."],
  [/^Choose a packaged unit model/, () => "اختر موديل الوحدة المتكاملة."],
  [/no collector area in the Price Book/, () => "الموديل المختار ليس له مساحة مجمع في قائمة الأسعار."],
  [/no tank litres in the Price Book/, () => "الموديل المختار ليس له سعة خزان في قائمة الأسعار."],
  [/no empty weight in the Price Book/, () => "الموديل المختار ليس له وزن فارغ في قائمة الأسعار."],
  [/^Type why there is no backup heater/, () => "اكتب سبب عدم وجود سخان احتياطي."],
  [/^An engineer must check the roof load/, () => "يجب أن يفحص مهندس حمل السطح قبل اعتبار التصميم مكتملاً."],
  [/^Measure the return loop/, () => "قم بقياس خط الرجوع: مواسيره غير مضافة إلى الكميات بعد."],
  [/^Enter the tank room free space and door width/, () => "أدخل المساحة المتاحة بغرفة الخزان وعرض الباب."],
];

function arabicError({ field, message }: PreviewError): string | null {
  for (const [pattern, text] of SPECIFIC) {
    const m = message.match(pattern);
    if (m) return text(m);
  }
  const name = field === "people" && /beds/.test(message) ? "عدد الأسرة" : FIELDS[field];
  if (!name) return null;
  if (/^Enter /.test(message)) return `أدخل ${name}.`;
  const between = message.match(/ must be between (\S+) and (\S+)\.$/);
  if (between) return `يجب أن تكون قيمة «${name}» بين ${between[1]} و${between[2]}.`;
  const least = message.match(/ must be (\S+) or more\.$/);
  if (least) return `يجب ألا تقل قيمة «${name}» عن ${least[1]}.`;
  const choice = message.match(/^"(.*)" is not one of the choices\.$/);
  if (choice) return `"${choice[1]}" ليست من اختيارات «${name}».`;
  return null;
}

type Numbers = string[];
const WARNINGS: Record<string, (n: Numbers, message: string) => string> = {
  STORAGE_BELOW_60: ([min]) => `التخزين تحت ${min ? `${min} درجة مئوية` : "الحد الأدنى"} ينطوي على خطر بكتيريا الليجيونيلا.`,
  SUN_NOT_ENTERED: ([sun]) => `لم يتم إدخال قيمة الإشعاع للمنطقة: تُستخدم قيمة القاهرة${sun ? ` ${sun} ك.و.س/م²/يوم` : ""}.`,
  TARGET_ABOVE_80: ([limit]) => `نسبة طاقة شمسية مستهدفة ${limit ? `أعلى من ${limit}%` : "مرتفعة"} تعرض النظام للسخونة الزائدة صيفاً.`,
  SOLAR_FRACTION_BELOW_TARGET: ([reached, target]) =>
    target ? `نسبة الطاقة الشمسية المحققة ${reached}% وهي أقل من المستهدف ${target}%.` : "نسبة الطاقة الشمسية المحققة أقل من المستهدف.",
  COLLECTOR_TYPE_DIFFERS: (_, message) => {
    const own = message.match(/"(.*)"/)?.[1];
    return `نوع المجمع في الموديل المختار${own ? ` ("${own}")` : ""} يختلف عن النوع المحدد.`;
  },
  ROOF_AREA_SHORT: ([needed, free]) => (free ? `يحتاج النظام إلى ${needed} م² من السطح، والمتاح ${free} م².` : "مساحة السطح المتاحة لا تكفي النظام."),
  ROOF_LOAD_UNCHECKED: () => "لم يفحص مهندس حمل السطح.",
  TEST_WATER: () => "عسر المياه غير معروف: يجب اختبار المياه.",
  PRESSURE_ABOVE_RATED: ([pressure, rated]) => (rated ? `ضغط المياه ${pressure} بار أعلى من تحمل الموديل ${rated} بار.` : "ضغط المياه أعلى من تحمل الموديل."),
  PRESSURE_NOT_RATED: () => "الموديل بلا ضغط تشغيل معلن: تحقق من ملاءمته لضغط الشبكة أو مضخة الرفع.",
  REVIEW_TANK_DAYTIME: () => "الاستخدام النهاري قد يكفيه خزان أصغر: يراجع المهندس حجم الخزان.",
  CLOSED_IN_SUMMER: () => "المبنى مغلق أو نصف مشغول صيفاً: قد ترتفع حرارة النظام أكثر من اللازم.",
  NO_BACKUP: (_, message) => {
    const reason = message.match(/^No backup heater: ([\s\S]*)$/)?.[1];
    return `لا يوجد سخان احتياطي${reason ? `: ${reason}` : "."}`;
  },
  SAVINGS_NEED_DATE_AND_SOURCE: () => "لا يظهر الوفر قبل إدخال تاريخ السعر ومصدره.",
  SAVINGS_NEED_HEATER: () => "لا يظهر الوفر قبل معرفة السخان الحالي وكفاءته وك.و.س في وحدة وقوده.",
  ELEMENT_TOO_SMALL: ([gives, needed]) =>
    needed ? `عنصر الخزان يعطي ${gives} ك.و، والمطلوب ${needed} ك.و لتغطية كامل الطلب.` : "عنصر الخزان لا يكفي لتغطية كامل الطلب.",
  OFF_SOUTH: ([limit]) => `المجمعات منحرفة عن الجنوب${limit ? ` بأكثر من ${limit} درجة` : ""}.`,
  SHADING: () => "يوجد تظليل بين 9:00 و15:00: أرفق صورة للتظليل.",
  ANTIFREEZE: ([limit]) => `الليالي ${limit ? `تحت ${limit} درجات مئوية` : "شديدة البرودة"}: يلزم دائرة مغلقة بمانع تجمد.`,
  COASTAL: ([km]) => `الموقع ${km ? `على بعد أقل من ${km} كم من البحر` : "ساحلي"}: استخدم دعامات مقاومة للتآكل.`,
  NO_POWER_SUPPLY: () => "لا يوجد مصدر كهرباء قرب الخزان: أضف مسار الكابل يدوياً.",
  NO_CERTIFICATE: () => "المنتج المختار بلا شهادة شمسي (SHAMCI) أو Solar Keymark.",
};

const isArabic = (language: string) => language === "ar-EG";

export function errorText(error: PreviewError, language: string): string {
  return (isArabic(language) && arabicError(error)) || error.message;
}

export function warningText({ code, message }: PreviewWarning, language: string): string {
  if (!isArabic(language) || !Object.prototype.hasOwnProperty.call(WARNINGS, code)) return message;
  return WARNINGS[code](message.match(/\d+(?:\.\d+)?/g) || [], message);
}
