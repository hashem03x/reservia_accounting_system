'use strict';

// DE-CR-CAT-01 Rev 03, C-01 / C-02 - the single source for "what is a category": name, code prefix,
// size label and unit, input form, BOQ sections and proposal template. The built-in definitions below
// are merged with the CommercialCategory settings table, so a later category needs settings only.
//
// Reads are synchronous (schemas and pure helpers need them) from an in-memory copy. `load()`
// refreshes that copy at most once a minute and is awaited by the Deal Engine routes; after a
// settings change, `load({ force: true })` applies it at once.

const PV_SECTIONS = [
  { key: 'equipment', en: 'Equipment', ar: 'المعدات' },
  { key: 'installation', en: 'Installation', ar: 'التركيب' },
  { key: 'transport', en: 'Transport and site costs', ar: 'النقل وتكاليف الموقع' },
];
// Section keys follow the letters of the BOQ tables in 3.5 and 4.6.
const LIGHTING_SECTIONS = [
  { key: 'survey', en: 'Survey, design and permits', ar: 'المعاينة والتصميم والتصاريح' },
  { key: 'lights', en: 'Light equipment', ar: 'معدات الإنارة' },
  { key: 'poles', en: 'Poles and foundations', ar: 'الأعمدة والقواعد' },
  { key: 'labour', en: 'Labour', ar: 'العمالة' },
  { key: 'lifting', en: 'Lifting and tools', ar: 'الرفع والمعدات' },
  { key: 'transport', en: 'Transport and site costs', ar: 'النقل وتكاليف الموقع' },
  { key: 'handover', en: 'Testing, handover and risk', ar: 'الاختبار والتسليم والمخاطر' },
];
const WATER_SECTIONS = [
  { key: 'survey', en: 'Survey, design and permits', ar: 'المعاينة والتصميم والتصاريح' },
  { key: 'solar', en: 'Solar equipment', ar: 'المعدات الشمسية' },
  { key: 'safety', en: 'Safety, water quality and measuring', ar: 'السلامة وجودة المياه والقياس' },
  { key: 'pipework', en: 'Pipework, power and building work', ar: 'المواسير والكهرباء وأعمال البناء' },
  { key: 'labour', en: 'Labour', ar: 'العمالة' },
  { key: 'transport', en: 'Lifting, transport and site costs', ar: 'الرفع والنقل وتكاليف الموقع' },
  { key: 'handover', en: 'Testing, handover and risk', ar: 'الاختبار والتسليم والمخاطر' },
];
const OTHER_SECTION = { key: 'other', en: 'Other', ar: 'أخرى' };
const SECTIONS = { pv: PV_SECTIONS, lighting: LIGHTING_SECTIONS, water_heating: WATER_SECTIONS, generic: PV_SECTIONS };

// 38% target and 35% floor: section 5.3 of the change request. For a PV category they apply only to a
// project in basic mode; an engineered PV project keeps its own levers and the existing 15% floor.
const MARGIN = { targetGpPct: 0.38, gpFloorPct: 0.35 };
const pv = (name, nameAr, codePrefix, inputForm, order) => ({
  name, nameAr, aliases: [], codePrefix, sizeLabelEn: 'Approx. system size (kWp)', sizeLabelAr: 'الحجم التقريبي للنظام (ك.و.ذ)',
  sizeUnit: 'kWp', sizeKind: 'kwp', inputForm, boqTemplate: 'pv', proposalTemplate: 'pv', isPv: true, ...MARGIN, minYearlyOmFeeEgp: null, active: true, order,
});

const BUILT_IN = [
  pv('On-Grid C&I', 'ربط بالشبكة', 'ONG', 'on_grid', 1),
  pv('Off-Grid', 'خارج الشبكة', 'OFG', 'off_grid', 2),
  pv('Hybrid', 'هجين', 'HYB', 'hybrid', 3),
  pv('Agriculture Pumping', 'ضخ مياه زراعي', 'PMP', 'pumping', 4),
  pv('Utility Scale', 'محطات كبرى', 'UTL', 'on_grid', 5),
  {
    // C-01: renamed. Projects stored as "Street Lighting" and their issued STL numbers stay as they are.
    name: 'Solar Lighting', nameAr: 'إنارة شمسية', aliases: ['Street Lighting'], codePrefix: 'SLT',
    sizeLabelEn: 'Approx. number of lights', sizeLabelAr: 'العدد التقريبي لوحدات الإنارة', sizeUnit: 'lights', sizeKind: 'lights',
    inputForm: 'lighting', boqTemplate: 'lighting', proposalTemplate: 'lighting', isPv: false, ...MARGIN, minYearlyOmFeeEgp: null, active: true, order: 6,
  },
  {
    name: 'Solar Water Heating', nameAr: 'تسخين المياه بالطاقة الشمسية', aliases: [], codePrefix: 'SWH',
    sizeLabelEn: 'Approx. litres per day', sizeLabelAr: 'عدد اللترات التقريبي يومياً', sizeUnit: 'L/day', sizeKind: 'litres_per_day',
    inputForm: 'water_heating', boqTemplate: 'water_heating', proposalTemplate: 'water_heating', isPv: false, ...MARGIN, minYearlyOmFeeEgp: null, active: true, order: 7,
  },
];
// A settings row that adds a category and leaves something out gets these.
const NEW_CATEGORY = { nameAr: null, aliases: [], sizeLabelEn: 'Approx. size', sizeLabelAr: 'الحجم التقريبي', sizeUnit: '', sizeKind: 'number', inputForm: 'none', boqTemplate: 'generic', proposalTemplate: 'generic', isPv: false, ...MARGIN, minYearlyOmFeeEgp: null, active: true, order: 100 };

const TTL_MS = 60 * 1000;
let current = BUILT_IN;
let loadedAt = 0;

/** Built-ins with the settings rows on top; blank settings never erase a built-in value. */
function merge(rows) {
  const byName = new Map(BUILT_IN.map(c => [c.name, c]));
  for (const row of rows || []) {
    const set = Object.fromEntries(Object.entries(row).filter(([, v]) => v !== undefined && v !== null));
    byName.set(row.name, { ...(byName.get(row.name) || NEW_CATEGORY), ...set });
  }
  return [...byName.values()].sort((a, b) => a.order - b.order);
}

async function load({ force = false } = {}) {
  if (!force && Date.now() - loadedAt < TTL_MS) return current;
  // eslint-disable-next-line global-require
  const rows = await require('../../models/commercial/commercialCategoryModel').find({}).lean();
  current = merge(rows);
  loadedAt = Date.now();
  return current;
}

/** The definition for a name or an earlier name of it, or null. */
function get(name) {
  if (!name) return null;
  return current.find(c => c.name === name) || current.find(c => (c.aliases || []).includes(name)) || null;
}
const list = ({ activeOnly = false } = {}) => current.filter(c => !activeOnly || c.active !== false);
const names = opts => list(opts).map(c => c.name);
const isKnown = name => !!get(name);
/** Today's name of a stored category ("Street Lighting" -> "Solar Lighting"); an unknown name is returned as it is. */
const canonical = name => get(name)?.name || name;
/** Every spelling a category may be stored under - for database filters. */
const namesFor = name => (get(name) ? [get(name).name, ...(get(name).aliases || [])] : [name]);
const isPv = name => get(name)?.isPv === true;
const sectionsFor = name => [...(SECTIONS[get(name)?.boqTemplate] || SECTIONS.generic), OTHER_SECTION];

module.exports = { load, get, list, names, isKnown, canonical, namesFor, isPv, sectionsFor, merge, BUILT_IN, SECTIONS, OTHER_SECTION };
