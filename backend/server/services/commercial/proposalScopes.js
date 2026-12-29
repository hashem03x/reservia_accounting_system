'use strict';

// DE-CR-CAT-01 Rev 03, section 7 - what a customer proposal says about a scope that is not solar PV
// (title, headline size, scope by BOQ section, performance, exclusions, client duties, warranty, unit
// price, O&M). Everything returned is plain customer-safe data: it is frozen on an issued proposal.
// Quantities come only from supplied BOQ lines (boqLineRules) and figures only from a calculation.

const categoryRegistry = require('../../utils/commercial/categoryRegistry');
const { customerLines, optionalLines, inBase, customerText, isSupplied } = require('../../utils/commercial/boqLineRules');

// Editable wording: a stored `proposal.scopes` block is merged over these.
const SCOPE_TEXTS = Object.freeze({
  budgetOffer: 'This offer is based on the quantities provided by the client. Final design, quantities and price are confirmed after a site survey.',
  manufacturerWarranty: "According to the manufacturer's warranty certificate",
  priceNote: 'Equipment prices are current at the date of this proposal.',
  delivery: 'Delivery and installation dates are agreed with the order, subject to equipment availability.',
  terms: [
    'This proposal is valid for {validityDays} days from its date. Prices may be revised after that date to reflect market prices and exchange rates.',
    'The offer is based on the quantities and site information available at its date. A site survey before contract signature confirms them.',
    'Title to equipment passes on full payment. Risk passes on delivery to site.',
    'Any work outside the scope of supply above is quoted separately.',
    'This proposal is confidential and prepared for the named customer.',
  ],
  lighting: {
    exclusions: ['Moving of buried services', 'Grid cabling'],
    clientDuties: ['Clear access to the site', 'Agreed pole positions', 'Unshaded pole and panel positions'],
  },
  water_heating: {
    exclusions: ['Roof strengthening', "Changes to the building's internal pipes", 'Fuel for the backup heater'],
    waterTreatmentExclusion: 'Water treatment',
    clientDuties: ['Safe access to the roof', 'Water and power supply at site', 'Approval of the roof load check'],
  },
  generic: { exclusions: [], clientDuties: [] },
});

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
function scopeTexts(stored, defaults = SCOPE_TEXTS) {
  const out = {};
  for (const [k, v] of Object.entries(defaults)) {
    const s = isObj(stored) ? stored[k] : undefined;
    if (isObj(v)) out[k] = scopeTexts(s, v);
    else if (Array.isArray(v)) out[k] = Array.isArray(s) ? s.map(String).filter(t => t.trim()) : [...v];
    else out[k] = typeof s === 'string' && s.trim() ? s : v;
  }
  return out;
}

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const positive = v => (num(v) > 0 ? v : null);
const fmt = (v, dp = 2) => v.toLocaleString('en-US', { maximumFractionDigits: dp });
const many = (n, one, plural) => `${fmt(n)} ${n === 1 ? one : plural}`;
const round2 = v => Math.round(v * 100) / 100;

const templateOf = category => categoryRegistry.get(category)?.proposalTemplate || 'pv';

/** The scopes a revision (or option) holds: the main one, then every extra scope its lines or inputs name. */
function scopeGroups(option, project) {
  const lines = option.boqLines || [];
  const main = { key: 'main', category: option.category || project.category, lines: lines.filter(l => !l.scopeKey || l.scopeKey === 'main'), input: option.engineeringInput || {}, result: option.engineeringResult || {} };
  const extras = new Map((option.extraScopes || []).map(s => [s.key, s]));
  for (const l of lines) if (l.scopeKey && l.scopeKey !== 'main' && !extras.has(l.scopeKey)) extras.set(l.scopeKey, { key: l.scopeKey });
  const rest = [...extras.values()].map(s => ({
    key: s.key,
    category: s.category || (s.key === 'water_heating' ? 'Solar Water Heating' : 'Solar Lighting'),
    lines: lines.filter(l => l.scopeKey === s.key),
    input: s.engineeringInput || {},
    result: s.engineeringResult || {},
  }));
  // A combined revision whose main scope holds nothing prints only the scopes that do.
  return (rest.length && !customerLines(main.lines).length ? rest : [main, ...rest]).map(g => ({ ...g, template: templateOf(g.category) }));
}

/** Completion items an engine still reports, on the main scope or an added one. */
const hasOpenItems = option => [option, ...(option.extraScopes || [])].some(s => s.engineeringResult?.openItems?.length);

/** B-15: priced without completed engineering, so the customer copy is a budget offer. */
function isBudgetOffer(option, project) {
  const status = project.engineeringStatus || null;
  // A stored "Complete" does not outlive open items a later calculation brought.
  if (status !== 'Not needed' && hasOpenItems(option)) return true;
  if (status === 'Complete') return false;
  return option.engineeringMode === 'basic' || (!!project.startedBasic && (status === 'Not started' || status === 'In progress'));
}

const isContingency = l => ['LB-37', 'WB-39'].includes(l.templateCode) || /^contingency\b|warranty reserve/i.test(l.component || '');
const isWarrantyVisit = l => ['LB-36', 'WB-38'].includes(l.templateCode) || /warranty visit/i.test(l.component || '');
const isSharedWithPv = l => /^shared with pv$/i.test(String(l.zeroCostReason || '').trim());

const INTERNAL_WORDING = /NOT AVAILABLE|quote required|manual entry required|price book|\bEGP\b/i;
/** The customer text of a line; engine wording that carries rates or placeholders falls back to the item name. */
function lineText(l) {
  const t = customerText(l);
  const safe = !l.customerDescription && l.source !== 'manual' && INTERNAL_WORDING.test(t) ? String(l.component || '') : t;
  return safe.replace(/\s*\(manual\)$/i, '').trim();
}

const joined = texts => [...new Set(texts.filter(Boolean))].join('; ');
const counted = l => (['pc', 'pcs', 'set'].includes(l.unit) ? `${lineText(l)} (${fmt(l.qty)} ${l.unit === 'set' ? (l.qty === 1 ? 'set' : 'sets') : l.qty === 1 ? 'pc' : 'pcs'})` : lineText(l));
const sectionKey = l => l.section || 'other';

/** LB-39: one row per BOQ section with a quantity above 0 - never person-days, rates, contingency or reserves. */
function sectionRows(group) {
  const lines = customerLines(group.lines).filter(l => !isContingency(l) && !isWarrantyVisit(l) && !isSharedWithPv(l));
  const by = {};
  for (const l of lines) (by[sectionKey(l)] = by[sectionKey(l)] || []).push(l);
  const rows = [];
  const add = (name, key, describe) => {
    if (by[key]) rows.push([name, describe(by[key])]);
  };
  const items = ls => joined(ls.map(counted));
  const texts = ls => joined(ls.map(lineText));
  const lighting = group.template === 'lighting';
  const water = group.template === 'water_heating';
  add('Survey, design and permits', 'survey', texts);
  if (lighting) {
    add('Lights', 'lights', items);
    add('Poles and foundations', 'poles', items);
  } else if (water) {
    add('Solar equipment', 'solar', items);
    add('Safety, water quality and measuring', 'safety', items);
    add('Pipework, power and building work', 'pipework', texts);
  }
  if (by.labour || by.lifting) {
    const work = by.labour && by.lifting ? ['Installation and lifting', 'Installation by our crew, with the lifting equipment'] : by.labour ? ['Installation', 'Installation by our crew'] : ['Lifting and tools', 'Lifting equipment for the installation'];
    rows.push(work);
  }
  if (by.transport) {
    const crane = by.transport.filter(l => /crane|lifting/i.test(l.component || ''));
    const delivery = by.transport.filter(l => !crane.includes(l) && !/travel|accommodation|meals|vehicle|scaffold|safety gear|storage/i.test(l.component || ''));
    const travel = by.transport.filter(l => !crane.includes(l) && !delivery.includes(l));
    if (crane.length) rows.push(['Lifting', texts(crane)]);
    if (delivery.length) rows.push(['Delivery', 'Delivery to site']);
    if (travel.length) rows.push(['Site logistics', 'Crew travel and site requirements']);
  }
  add('Testing and handover', 'handover', texts);
  const listed = ['survey', 'labour', 'lifting', 'transport', 'handover', ...(lighting ? ['lights', 'poles'] : water ? ['solar', 'safety', 'pipework'] : [])];
  for (const s of categoryRegistry.sectionsFor(group.category)) if (!listed.includes(s.key)) add(s.key === 'other' ? 'Other items' : s.en, s.key, items);
  const known = new Set([...listed, ...categoryRegistry.sectionsFor(group.category).map(s => s.key)]);
  const unknown = lines.filter(l => !known.has(sectionKey(l)));
  if (unknown.length) rows.push(['Other items', items(unknown)]);
  return rows.filter(r => r[1]);
}

/** How many lights / heaters / m² of collector the price is for; null when the BOQ does not say. */
function quantityOf(group, project) {
  const lines = group.lines.filter(isSupplied);
  const r = group.result || {};
  const byCode = code => lines.filter(l => l.templateCode === code).reduce((s, l) => s + l.qty, 0) || null;
  const onlyPieces = section => {
    const found = lines.filter(l => l.section === section && ['pc', 'pcs', 'set'].includes(l.unit));
    return found.length === 1 ? found[0].qty : null;
  };
  // The project's own size, when it is in this category's unit.
  const sized = unit => (group.key === 'main' && project.estimatedSize?.unit === unit ? positive(project.estimatedSize.value) : null);
  if (group.template === 'lighting') return { lights: byCode('LB-06') ?? positive(r.quantity) ?? onlyPieces('lights') ?? sized('lights') };
  if (group.template === 'water_heating') {
    const central = (r.systemType || group.input.systemType) === 'central';
    return {
      central,
      units: central ? null : byCode('WB-03') ?? positive(r.units) ?? onlyPieces('solar'),
      areaM2: central ? byCode('WB-05') ?? positive(r.collectorAreaM2) : null,
      storageL: central ? byCode('WB-06') ?? positive(r.tankLitres) : null,
      litresPerDay: positive(r.dailyLitres) ?? sized('L/day'),
    };
  }
  return {};
}

function headline(group, q, project, items) {
  if (group.template === 'lighting') {
    if (!q.lights) return 'Size to be confirmed';
    const light = itemOf(group, items, 'Solar Light');
    const lumens = positive(light?.attrs?.lumens);
    return `${many(q.lights, 'solar light', 'solar lights')}${lumens ? `, ${fmt(lumens)} lumens each` : ''}`;
  }
  if (group.template === 'water_heating') {
    if (q.central && q.areaM2) return `${fmt(q.areaM2)} m² of collectors${q.storageL ? `, ${fmt(q.storageL)} litres of storage` : ''}`;
    return q.litresPerDay ? `${fmt(q.litresPerDay)} litres a day` : 'Size to be confirmed';
  }
  const size = group.key === 'main' ? project.estimatedSize : null;
  return positive(size?.value) ? `${fmt(size.value)} ${size.unit || ''}`.trim() : null;
}

const itemOf = (group, items, category) =>
  group.lines.filter(isSupplied).map(l => items.get(l.materialItemKey)).find(i => i && i.category === category) || null;

/** Price Book warranty years, light/battery and tank/collector apart; never a made-up duration. */
function warrantyRows(group, items, texts, workmanship) {
  const supplied = group.lines.filter(isSupplied);
  const years = v => (positive(v) ? `${many(v, 'year', 'years')} (manufacturer)` : texts.manufacturerWarranty);
  const rows = [];
  if (group.template === 'lighting' && supplied.some(l => l.section === 'lights')) {
    const light = itemOf(group, items, 'Solar Light');
    rows.push(['Solar light', years(light?.attrs?.warrantyYears)], ['Battery', years(light?.attrs?.batteryWarrantyYears)]);
  } else if (group.template === 'water_heating' && supplied.some(l => l.section === 'solar')) {
    const heater = itemOf(group, items, 'Solar Water Heater');
    const collector = itemOf(group, items, 'Solar Collector');
    const tank = group.lines.filter(isSupplied).map(l => items.get(l.materialItemKey)).find(i => i?.category === 'Hot Water Part' && i.attrs?.partType === 'tank');
    rows.push(['Tank', years(heater?.attrs?.warrantyYears ?? tank?.attrs?.warrantyYears)], ['Collector', years(heater?.attrs?.collectorWarrantyYears ?? collector?.attrs?.warrantyYears)]);
  } else if (group.template === 'generic' && supplied.length) {
    rows.push(['Equipment', texts.manufacturerWarranty]);
  }
  if (workmanship && supplied.some(l => l.section === 'labour')) rows.push(['Installation workmanship', workmanship]);
  return rows;
}

// The engine warnings that put a printed lighting figure in doubt; a typed reason closes one.
const LUX_WARNINGS = ['lux_below_class'];
const BATTERY_WARNINGS = ['nights_below_autonomy', 'autonomy_below_minimum', 'panel_below_needed', 'power_assumed', 'chemistry_assumed'];

/** Performance figures: only calculated ones, for lighting never one with a warning still open. */
function performanceRows(group, warnings, basic) {
  if (basic) return [];
  const r = group.result || {};
  const clear = codes => !warnings.some(w => codes.includes(w.code) && !String(w.reason || '').trim());
  const typed = k => num(group.input[k]) ?? num(r.defaults?.[k]);
  const rows = [];
  if (group.template === 'lighting') {
    if (positive(r.avgLux) && clear(LUX_WARNINGS)) rows.push(['Average light level', `${fmt(r.avgLux)} lux`]);
    if (positive(r.nightsCovered) && clear(BATTERY_WARNINGS)) rows.push(['Nights of autonomy', fmt(r.nightsCovered, 1)]);
    const [full, dimmed, level] = ['hoursFull', 'hoursDimmed', 'dimmedPct'].map(typed);
    if (positive(r.energyWh) && full !== null && dimmed !== null && level !== null && clear(BATTERY_WARNINGS)) {
      rows.push(['Dimming profile', `${fmt(full)} hours at full power, then ${fmt(dimmed)} hours at ${fmt(level)}%`]);
    }
  } else if (group.template === 'water_heating') {
    if (positive(r.dailyLitres) && num(r.hotC) !== null) rows.push(['Hot water a day', `${fmt(r.dailyLitres, 0)} litres at ${fmt(r.hotC)} °C`]);
    if (positive(r.solarFractionPct)) rows.push(['Solar fraction', `${fmt(r.solarFractionPct, 1)}% of the yearly water heating energy`]);
    if (positive(r.heatSavedKwhPerYear)) rows.push(['Heat saved per year', `${fmt(r.heatSavedKwhPerYear, 0)} kWh of heat`]);
  }
  return rows;
}

/** Water heating only: what the entered tariff or fuel price saves, with its date and source. */
function savingsOf(group, basic) {
  const s = !basic && group.template === 'water_heating' ? group.result?.savings : null;
  if (!s || !positive(s.yearlyEgp) || !positive(s.price) || !s.date || !s.source) return null;
  return {
    tariffText: `EGP ${fmt(s.price)} per ${s.kwhPerUnit === 1 ? 'kWh' : 'unit of fuel'}`,
    date: s.date,
    source: String(s.source),
    yearlySavingEgp: Math.round(s.yearlyEgp),
  };
}

/** LI-42 / WI-42: what the client does, by customer text; a line with quantity 0 is not needed at all. */
const byClientTexts = lines => [...new Set((lines || []).filter(l => l.byClient === true && l.qty !== 0 && l.showToCustomer !== false).map(lineText).filter(Boolean))];

function exclusionsOf(group, texts) {
  const t = texts[group.template] || texts.generic;
  const list = byClientTexts(group.lines).map(x => `${x} (by the client)`);
  list.push(...t.exclusions);
  if (group.template === 'water_heating' && ![...customerLines(group.lines), ...optionalLines(group.lines)].some(l => /scale treatment|water treatment|softener/i.test(l.component || ''))) list.push(t.waterTreatmentExclusion);
  return list;
}

/** The one O&M statement: the sold service built from the project, else only the BOQ's warranty visits. */
function omStatement(option) {
  const om = option.omBuild;
  if (om && positive(om.years) && positive(om.yearlyPrice)) {
    return { sold: { years: om.years, visitsPerYear: om.visitsPerYear ?? null, repairHours: om.repairHours ?? null, yearlyPrice: om.yearlyPrice } };
  }
  const visits = (option.boqLines || []).filter(l => isSupplied(l) && l.showToCustomer !== false && isWarrantyVisit(l)).reduce((s, l) => s + l.qty, 0);
  return visits ? { sold: null, warrantyVisits: visits } : null;
}

/** O&M sold without a price yet: it blocks the customer copy like any unpriced line (F-03). */
const omUnpriced = option => !!(option.omBuild && positive(option.omBuild.years) && !positive(option.omBuild.yearlyPrice));

const NAMES = { lighting: ['Solar lighting', 'solar lighting system'], water_heating: ['Solar water heating', 'solar water heating system'] };
const nameOf = group => (NAMES[group.template] || [group.category])[0];
const nounOf = group => (NAMES[group.template] || [null, group.category])[1];

const UNIT_LABELS = { lights: 'Price per light, excl. VAT', units: 'Price per heater, excl. VAT', areaM2: 'Price per m² of collector, excl. VAT' };
function unitPrice(q, net) {
  for (const key of Object.keys(UNIT_LABELS)) {
    if (positive(q[key]) && positive(net)) return { label: UNIT_LABELS[key], value: round2(net / q[key]) };
  }
  return null;
}

/** Selling figures of each scope (never cost): the stored scope totals, else the whole price for a single scope. */
function totalsOf(group, groups, option) {
  const stored = (option.scopeTotals || []).find(s => s.key === group.key);
  const p = option.pricing || {};
  if (stored) return { netExclVat: stored.netExclVat, vatAmt: stored.vatAmt, grossInclVat: stored.grossInclVat };
  if (groups.length === 1) return { netExclVat: p.netExclVat ?? null, vatAmt: p.vatAmt ?? null, grossInclVat: p.grossInclVat ?? null };
  const net = round2(group.lines.filter(inBase).reduce((s, l) => s + (l.lineSellingTotal || 0), 0));
  const vat = round2(net * (p.vatPct || 0));
  return { netExclVat: net, vatAmt: vat, grossInclVat: round2(net + vat) };
}

/** Internal copy and screens only: each section's share of the scope's cost. */
function sectionShares(group) {
  const cost = l => (isSupplied(l) ? l.netTotal ?? l.total ?? 0 : 0);
  const total = group.lines.reduce((s, l) => s + cost(l), 0);
  if (!total) return [];
  const names = new Map(categoryRegistry.sectionsFor(group.category).map(s => [s.key, s.en]));
  const by = new Map();
  for (const l of group.lines) by.set(sectionKey(l), (by.get(sectionKey(l)) || 0) + cost(l));
  return [...by.entries()].filter(([, v]) => v > 0).map(([key, v]) => [names.get(key) || 'Other', round2(v), v / total]);
}

/** Everything the proposal prints about one non-PV scope. */
function describeScope(group, { option, groups, project, items, texts, workmanship }) {
  const basic = isBudgetOffer(option, project) || option.engineeringMode === 'basic';
  const q = quantityOf(group, project);
  const totals = totalsOf(group, groups, option);
  const t = texts[group.template] || texts.generic;
  return {
    key: group.key,
    name: nameOf(group),
    noun: nounOf(group),
    headline: headline(group, q, project, items),
    installs: customerLines(group.lines).some(l => l.section === 'labour'),
    rows: sectionRows(group),
    performance: performanceRows(group, option.engineeringWarnings || [], basic),
    savings: savingsOf(group, basic),
    exclusions: exclusionsOf(group, texts),
    clientDuties: t.clientDuties,
    warranty: warrantyRows(group, items, texts, workmanship),
    totals,
    unitPrice: unitPrice(q, totals.netExclVat),
    shares: sectionShares(group),
  };
}

module.exports = { SCOPE_TEXTS, scopeTexts, scopeGroups, hasOpenItems, isBudgetOffer, describeScope, sectionRows, totalsOf, omStatement, omUnpriced, templateOf, nameOf, nounOf, lineText, byClientTexts };
