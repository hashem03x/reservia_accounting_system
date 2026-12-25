'use strict';

// DE-CR-CAT-01 Rev 03 - runs the lighting / water heating engines and prices their lines. The engines
// are pure (quantities only): prices come from the service rates (6.1) or the Price Book, or stay blank.
const ApiError = require('../../utils/apiError');
const categoryRegistry = require('../../utils/commercial/categoryRegistry');
const { regionSun } = require('../../utils/commercial/scopeDefaults');
const { locate } = require('../../utils/commercial/regions');
const { isSupplied } = require('../../utils/commercial/boqLineRules');
const priceBook = require('./priceBookLookup');
const serviceRates = require('./serviceRates');
const boqManualLines = require('./boqManualLines');

const ENGINES = { lighting: () => require('./lightingEngine'), water_heating: () => require('./waterHeatingEngine') }; // eslint-disable-line global-require
const SCOPE_CATEGORY = { lighting: 'Solar Lighting', water_heating: 'Solar Water Heating' };
const SCOPE_WORDS = { lighting: 'lighting', water_heating: 'water heating' };
const NO_BASE_REASON = 'No cost in the sections it is calculated on';
const round2 = n => Math.round((n + Number.EPSILON) * 100) / 100;

const templateOf = category => categoryRegistry.get(category)?.boqTemplate || null;
const engineFor = category => ENGINES[templateOf(category)]?.() || null;
const sectionLabel = (category, key) => categoryRegistry.sectionsFor(category).find(s => s.key === key)?.en || 'Other';

async function chosenItem(key, categories, field) {
  if (!key) return null;
  const live = await priceBook.findLiveItemByKey(String(key));
  if (!live) return null;
  const item = await priceBook.getItemByKey(live.key);
  if (!categories.includes(item.category)) throw new ApiError(`${field}: "${item.key}" is a "${item.category}" item, not ${categories.join(' or ')}.`, 400);
  return { key: item.key, brand: item.brand, model: item.model, attrs: item.attrs || {} };
}

function siteOf(project, scopes, areaSettings, sunKind) {
  const at = locate(project.region, project.area || null, areaSettings);
  return { name: project.region || null, area: at.area, distanceKm: at.distanceKm, band: at.band, sun: regionSun(scopes, project.region, sunKind) };
}

/** The engine's own answer for one category, with the Price Book items the input names. */
async function run(category, input, { project, scopes, areaSettings, combinedWithPv = false }) {
  const engine = engineFor(category);
  if (!engine) throw new ApiError(`"${category}" has no engineering calculation - price it with BOQ lines.`, 400);
  const kind = templateOf(category);
  const raw = input || {};
  const region = siteOf(project, scopes, areaSettings, kind === 'lighting' ? 'worst' : 'yearly');
  const context = { settings: scopes, region, combinedWithPv };
  if (kind === 'lighting') {
    context.light = await chosenItem(raw.lightKey, ['Solar Light'], 'lightKey');
    await chosenItem(raw.poleKey, ['Pole and Bracket'], 'poleKey');
  } else {
    const central = (raw.systemType || (raw.buildingType && raw.buildingType !== 'Home' ? 'central' : 'packaged')) === 'central';
    context.unit = await chosenItem(raw.unitKey, [central ? 'Solar Collector' : 'Solar Water Heater'], 'unitKey');
  }
  return { ...engine.calculate(raw, context), region };
}

const ratesFor = (project, region) => serviceRates.resolverFor({ country: project.country, region: project.region, band: region.band });

/** One engine line as a BOQ line with its unit price; never a 0 that nobody gave a reason for. */
async function priceLine(line, { category, rates }) {
  const out = {
    lineNo: line.templateCode, templateCode: line.templateCode, section: line.section, component: line.component,
    customerDescription: line.customerDescription, description: line.customerDescription || '', unit: line.unit, qty: line.qty,
    costGroup: sectionLabel(category, line.section), source: 'auto', unitPrice: null, total: null, materialItemKey: line.materialItemKey || null,
  };
  for (const k of ['internalNote', 'brandModel', 'zeroCostReason', 'byClient', 'locked', 'rateKey']) if (line[k]) out[k] = line[k];
  if (line.contingencyOf) return { ...out, contingency: { of: line.contingencyOf, pct: line.contingencyPct } };
  if (line.byClient || line.zeroCostReason) return { ...out, unitPrice: 0, total: 0 };
  const parts = line.rateMix || (line.rateKey ? [{ rateKey: line.rateKey, perUnit: 1 }] : null);
  if (parts) {
    const found = parts.map(p => ({ ...rates(p.rateKey), perUnit: p.perUnit }));
    const blank = found.filter(r => r.unitPrice === null);
    // LB-19, LB-20, LB-26: any blank rate leaves the whole line "Price needed", never a part sum.
    out.unitPrice = blank.length ? null : round2(found.reduce((s, r) => s + r.unitPrice * r.perUnit, 0));
    if (blank.length) out.flag = blank.map(r => r.note).join('; ');
    else if (found.some(r => r.expired)) Object.assign(out, { priceFlags: ['RECHECK PRICE'], flag: 'Price outdated: the rate has passed its validity date.' });
  } else if (line.materialItemKey) {
    const { itemDescription, itemCategory, itemUnit, ...priced } = await boqManualLines.pricedFromItem(line.materialItemKey, line.qty);
    Object.assign(out, priced);
    if (itemDescription) out.description = itemDescription;
  }
  out.total = typeof out.qty === 'number' && out.unitPrice !== null ? round2(out.qty * out.unitPrice) : null;
  if (out.unitPrice === null) Object.assign(out, { flag: out.flag || 'Price needed.', placeholder: true });
  return out;
}

/**
 * LB-37, WB-39, WM-07: a percentage of the cost of named sections, within the same scope. Blank while
 * any line it is calculated on is blank. `lines` carry the rule as `contingency`; `from` is the BOQ
 * the sections are read from (the yearly O&M reserve reads the installation BOQ).
 */
function applyContingency(lines, from = lines) {
  for (const line of lines) {
    const rule = line.contingency;
    if (!rule || line.byClient || line.source === 'override') continue;
    const scope = line.scopeKey || 'main';
    const base = from.filter(l => !l.contingency && (l.scopeKey || 'main') === scope && rule.of.includes(l.section) && isSupplied(l));
    if (base.some(l => typeof l.total !== 'number')) {
      Object.assign(line, { unitPrice: null, total: null, flag: 'Price needed: a line it is calculated on has no price.' });
      continue;
    }
    const amount = round2(rule.pct * base.reduce((s, l) => s + l.total, 0));
    Object.assign(line, { unitPrice: amount, total: round2(amount * (line.qty || 0)), flag: null });
    if (amount === 0) line.zeroCostReason = NO_BASE_REASON;
    else if (line.zeroCostReason === NO_BASE_REASON) delete line.zeroCostReason;
  }
  return lines;
}

/**
 * Runs and prices one scope. `strict` (a save) refuses input errors, naming the field; errors marked
 * completionOnly never stop the calculation (they only keep engineering from being marked Complete).
 */
async function buildScope(category, input, { project, scopes, areaSettings, combinedWithPv = false, scopeKey = null, strict = true }) {
  const out = await run(category, input, { project, scopes, areaSettings, combinedWithPv });
  const hard = out.errors.filter(e => !e.completionOnly);
  if (strict && hard.length) throw new ApiError(hard.map(e => `${e.field}: ${e.message}`).join(' '), 400, { errors: hard });
  const rates = await ratesFor(project, out.region);
  const tag = line => (scopeKey ? { ...line, scopeKey } : line);
  const lines = [];
  for (const l of out.lines) lines.push(tag(await priceLine(l, { category, rates }))); // eslint-disable-line no-await-in-loop
  let om = null;
  if (out.om) {
    const omLines = [];
    for (const l of out.om.lines) omLines.push(tag(await priceLine(l, { category, rates }))); // eslint-disable-line no-await-in-loop
    om = { ...out.om, lines: omLines };
  }
  const warnings = out.warnings.map(w => ({ code: w.code, message: w.message, needsReason: w.needsReason !== false, scopeKey: scopeKey || 'main' }));
  return { result: out.result, warnings, errors: out.errors, lines, om, region: out.region };
}

module.exports = { SCOPE_CATEGORY, SCOPE_WORDS, engineFor, templateOf, sectionLabel, run, ratesFor, priceLine, applyContingency, buildScope };
