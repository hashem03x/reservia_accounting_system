'use strict';

const ExcelJS = require('exceljs');
const mongoose = require('mongoose');
const ApiError = require('../../utils/apiError');
const { lineAfterCategoryAddition, finalLineTotalOf, withGrossProfit } = require('./commercialPricingService');

const pctText = v => (v == null || !Number.isFinite(v) ? '-' : `${Math.round(v * 1000) / 10}%`);
const CommercialRevision = require('../../models/commercial/commercialRevisionModel');
const MaterialItem = require('../../models/commercial/materialItemModel');
const categoryRegistry = require('../../utils/commercial/categoryRegistry');
const { STATUS, lineStatus, unpricedLines, classificationOf, inBase, optionalLines, excludedLines } = require('../../utils/commercial/boqLineRules');
const proposalScopes = require('./proposalScopes');
const { scopeRows, offerText, qtyText } = require('./proposalPdf');
const { offerTotals } = require('../../utils/commercial/offerTotals');
const { PROJECT_TAB_MATRIX, widestLevel, canView, canSeePricing, canSeeCosts, scrubMoneyText } = require('../../utils/commercial/dealEnginePermissions');

// Deal Engine - export one revision's BOQ (Excel or CSV). Built from the STORED revision in MongoDB
// (never the dashboard's state), so the file is exactly what was calculated and saved. The current
// revision is exported unless the caller names a historical one. Cost columns follow the same R12
// matrix as the API (dealEnginePermissions.js#shapeRevisionForRole): a role that cannot see BOQ
// costs gets the quantities without prices, and the pricing summary needs Pricing access.

const PRICE_SOURCE_LABEL = {
  supplier: 'Supplier price list',
  reference: 'Price Book reference price',
};
const SELECTION_LABEL = { best: 'Best Price', review: 'Best Price - review', manual: 'Manual selection', 'selection-invalid': 'INVALID selection', reference: 'No supplier price' };

const COLUMNS = [
  { key: 'lineNo', header: 'Item No', width: 8 },
  { key: 'category', header: 'Category', width: 20 },
  { key: 'subcategory', header: 'Subcategory', width: 24 },
  { key: 'product', header: 'Item / Product', width: 34 },
  { key: 'description', header: 'Description', width: 44 },
  { key: 'specs', header: 'Technical Specifications', width: 36 },
  { key: 'unit', header: 'Unit', width: 9 },
  { key: 'qty', header: 'Quantity', width: 11, num: '#,##0.###' },
  { key: 'unitPrice', header: 'Unit Price', width: 15, num: '#,##0.00', cost: true },
  { key: 'total', header: 'Total Price', width: 17, num: '#,##0.00', cost: true },
  { key: 'currency', header: 'Currency', width: 9, cost: true },
  // Part A3: per-line category addition / discount (cost roles - the Technical Engineer sets them) and
  // the selling figures they produce (selling roles only - never in the Technical Engineer's export).
  { key: 'categoryAdditionPct', header: 'Category Addition %', width: 12, num: '0.0%', cost: true },
  { key: 'discountPct', header: 'Discount %', width: 11, num: '0.0%', cost: true },
  // 2 Dec 2026: Total Price + category addition - discount, both on the line cost (no markup).
  { key: 'finalLineTotal', header: 'Final Line Total', width: 17, num: '#,##0.00', cost: true },
  // Selling prices in the order they are built: after the line's category addition, then after its
  // discount (= the FINAL selling price - the stored values the BOQ tab, the price summary and the
  // proposal use; the "Price after Discount" column adds up to the net price).
  { key: 'unitAfterCategoryAddition', header: 'Unit Price after Category Addition (excl. VAT)', width: 18, num: '#,##0.00', selling: true },
  { key: 'lineAfterCategoryAddition', header: 'Price after Category Addition (excl. VAT)', width: 18, num: '#,##0.00', selling: true },
  { key: 'unitSellingPrice', header: 'Unit Price after Discount (final, excl. VAT)', width: 18, num: '#,##0.00', selling: true },
  { key: 'lineSellingTotal', header: 'Price after Discount (final, excl. VAT)', width: 20, num: '#,##0.00', selling: true },
  { key: 'belowCost', header: 'Below Cost', width: 10, selling: true },
  { key: 'supplierName', header: 'Supplier Name', width: 28, cost: true },
  { key: 'supplierCode', header: 'Supplier Code', width: 12, cost: true },
  { key: 'supplierSelection', header: 'Supplier Selection', width: 16, cost: true },
  { key: 'bestSupplier', header: 'Best Price Supplier', width: 28, cost: true },
  { key: 'bestUnitPrice', header: 'Best Unit Price', width: 15, num: '#,##0.00', cost: true },
  { key: 'priceDifference', header: 'Difference vs Best (per unit)', width: 15, num: '#,##0.00', cost: true },
  { key: 'quoteCurrency', header: 'Quote Currency', width: 10, cost: true },
  { key: 'foreignPrice', header: 'Quoted Price (foreign)', width: 14, num: '#,##0.00', cost: true },
  { key: 'fxRate', header: 'Exchange Rate', width: 11, num: '#,##0.0000', cost: true },
  { key: 'priceSource', header: 'Pricing Source', width: 24, cost: true },
  { key: 'priceReference', header: 'Pricing Reference', width: 44, cost: true },
  { key: 'lineSource', header: 'Line Source', width: 11 },
  { key: 'autoQty', header: 'Auto Quantity', width: 11, num: '#,##0.###' },
  { key: 'autoUnitPrice', header: 'Auto Unit Price', width: 14, num: '#,##0.00', cost: true },
  { key: 'engineeringReference', header: 'Engineering Reference', width: 44 },
  { key: 'priceNotes', header: 'Price Flags / Notes', width: 44, cost: true },
];

const SPEC_ATTRS = [
  ['pmaxW', 'W'], ['vmp', 'Vmp'], ['voc', 'Voc'], ['ratedKw', 'kW'], ['mpptCount', 'MPPT'], ['maxDcV', 'V max DC'],
  ['voltageV', 'V'], ['capacityAh', 'Ah'], ['sizeMm2', 'mm2'], ['ratingA', 'A'], ['hp', 'HP'],
];

// DE-CR-CAT-01 Rev 03: the BOQ section, price status and line texts of the internal export.
const DETAIL_COLUMNS = [
  { key: 'classification', header: 'Classification', width: 14 },
  { key: 'section', header: 'Section', width: 28 },
  { key: 'status', header: 'Status', width: 18, cost: true },
  { key: 'customerDescription', header: 'Customer Description', width: 36 },
  { key: 'brandModel', header: 'Brand / Model', width: 22 },
  { key: 'byClient', header: 'By Client', width: 10 },
  { key: 'shownToCustomer', header: 'Shown to Customer', width: 10 },
  { key: 'zeroCostReason', header: 'Zero Cost Reason', width: 26, cost: true },
  { key: 'internalNote', header: 'Internal Note', width: 40, cost: true },
];
const STATUS_LABEL = {
  [STATUS.NOT_SUPPLIED]: 'Not supplied', [STATUS.BY_CLIENT]: 'By client', [STATUS.PRICE_NEEDED]: 'Price needed', [STATUS.ZERO_NEEDS_REASON]: 'Zero cost: reason needed',
  [STATUS.ZERO_WITH_REASON]: 'Zero cost (reason given)', [STATUS.OUTDATED]: 'Price outdated', [STATUS.PRICED]: 'Priced', [STATUS.EXCLUDED]: 'Excluded',
};
const CLASS_LABEL = { included: 'Included', optional: 'Optional', excluded: 'Excluded' };
const isUnpriced = line => unpricedLines([line]).length > 0;

function detailOf(line, project, costs) {
  const group = proposalScopes.scopeGroups({ boqLines: [line] }, project).find(g => g.lines.length);
  const section = line.section ? categoryRegistry.sectionsFor(group?.category).find(s => s.key === line.section)?.en || line.section : '';
  const text = v => (costs ? v || '' : scrubMoneyText(v || ''));
  return {
    classification: CLASS_LABEL[classificationOf(line)],
    section,
    customerDescription: text(line.customerDescription),
    brandModel: line.brandModel || '',
    byClient: line.byClient ? 'Yes' : '',
    shownToCustomer: line.showToCustomer === false ? 'No' : '',
    ...(costs ? { status: STATUS_LABEL[lineStatus(line)], zeroCostReason: line.zeroCostReason || '', internalNote: line.internalNote || '' } : {}),
  };
}

const date = d => (d ? new Date(d).toISOString().slice(0, 10) : '');
/** The stored Final Line Total; for a line priced before it existed, the same rule on its stored cost and percentages. */
function specText(item) {
  if (!item) return '';
  const a = item.attrs || {};
  const parts = SPEC_ATTRS.filter(([k]) => a[k] != null && a[k] !== '').map(([k, u]) => `${a[k]} ${u}`);
  return [item.spec, parts.length ? parts.join(', ') : null].filter(Boolean).join(' | ');
}

/** One export row per stored BOQ line. */
function toRow(line, item, currency, costs, selling = false) {
  const ref = [
    line.materialItemKey ? `Price Book: ${line.materialItemKey}` : null,
    line.priceCheckedAt ? `checked ${date(line.priceCheckedAt)}` : null,
    line.priceValidUntil ? `valid until ${date(line.priceValidUntil)}` : null,
  ].filter(Boolean).join('; ');
  const row = {
    lineNo: line.lineNo,
    category: item?.category || line.costGroup || '',
    subcategory: line.component,
    product: item ? `${item.brand} ${item.model}` : line.component,
    description: costs ? line.description || '' : scrubMoneyText(line.description || ''),
    specs: specText(item),
    unit: line.unit,
    qty: line.qty ?? null,
    lineSource: line.source || 'auto',
    autoQty: line.source === 'override' ? line.autoQty ?? null : null,
    engineeringReference: [line.flag, line.notes].filter(Boolean).map(t => (costs ? t : scrubMoneyText(t))).join(' | '),
  };
  if (costs) {
    Object.assign(row, {
      unitPrice: line.unitPrice ?? null,
      total: line.total ?? null,
      currency,
      supplierName: line.supplierName || '',
      supplierCode: line.supplierCode || '',
      // Supplier price comparison (boqSupplierSelection.js): how the supplier was chosen and the Best Price.
      supplierSelection: SELECTION_LABEL[line.supplierComparison?.status] || '',
      bestSupplier: line.supplierComparison?.best ? `${line.supplierComparison.best.supplierName || ''} (${line.supplierComparison.best.supplierCode || ''})`.trim() : '',
      bestUnitPrice: line.supplierComparison?.best ? line.supplierComparison.best.unitPrice : null,
      priceDifference: line.supplierComparison?.status === 'manual' ? line.supplierComparison.priceDifference ?? null : null,
      quoteCurrency: line.priceCurrency || (line.priceSource ? 'EGP' : ''),
      foreignPrice: line.foreignPrice ?? null,
      fxRate: line.fxRate ?? null,
      priceSource: line.source === 'override' ? 'Manual override' : PRICE_SOURCE_LABEL[line.priceSource] || (line.total != null ? 'Engineering rule / Rates matrix' : 'Not priced'),
      priceReference: ref,
      autoUnitPrice: line.source === 'override' ? line.autoUnitPrice ?? null : null,
      categoryAdditionPct: line.categoryAdditionPct ?? null,
      discountPct: line.discountPct ?? null,
      finalLineTotal: finalLineTotalOf(line),
      priceNotes: [...(line.priceFlags || []), line.priceStaleReason, line.priceNote, isUnpriced(line) ? 'NO PRICE - quotation required' : null].filter(Boolean).join(' | '),
    });
  }
  if (costs && selling) {
    const afterCa = lineAfterCategoryAddition(line);
    Object.assign(row, { lineAfterCategoryAddition: afterCa, unitAfterCategoryAddition: afterCa != null && line.qty ? afterCa / line.qty : null, unitSellingPrice: line.unitSellingPrice ?? null, lineSellingTotal: line.lineSellingTotal ?? null, belowCost: line.belowCost ? 'YES - MD sign-off' : '' });
  }
  return row;
}

async function loadRevision(revisionId, roles) {
  if (!mongoose.isValidObjectId(revisionId)) throw new ApiError('Invalid revision id.', 400);
  if (!canView(widestLevel(PROJECT_TAB_MATRIX.boqLines, roles))) throw new ApiError('You do not have access to the BOQ on this deal.', 403);
  const revision = await CommercialRevision.findById(revisionId)
    .populate({ path: 'project', select: 'projectCode name dealNumber category subCategory country region area currency customer engineeringStatus startedBasic estimatedSize', populate: { path: 'customer', select: 'name' } })
    .lean();
  if (!revision) throw new ApiError('Revision not found.', 404);
  if (!revision.boqLines?.length) throw new ApiError('This revision has no BOQ lines to export yet - calculate it first.', 400);
  return revision;
}

async function loadExport(revisionId, roles) {
  const revision = await loadRevision(revisionId, roles);
  // Pricing confidentiality: a role that may not see prices gets the TECHNICAL BOQ - no price, total,
  // supplier, exchange rate or pricing column, no amount inside a description, no pricing summary.
  // Costs (unit cost, supplier) for cost roles; the pricing summary (selling) for selling roles only -
  // the Technical Engineer's export carries costs but no selling price (Part B3).
  const costs = canSeeCosts(roles) && canView(widestLevel(PROJECT_TAB_MATRIX.boqCosts, roles));
  const pricing = costs && canSeePricing(roles) && canView(widestLevel(PROJECT_TAB_MATRIX.pricing, roles));
  const keys = [...new Set(revision.boqLines.map(l => l.materialItemKey).filter(Boolean))];
  const items = keys.length ? await MaterialItem.find({ key: { $in: keys } }).select('key category brand model spec attrs').lean() : [];
  const byKey = new Map(items.map(i => [i.key, i]));
  const currency = revision.project?.currency || 'EGP';
  const selling = pricing && canView(widestLevel(PROJECT_TAB_MATRIX.boqSelling, roles));
  const p = revision.project || {};
  const rows = revision.boqLines.map(l => ({ ...toRow(l, byKey.get(l.materialItemKey), currency, costs, selling), ...detailOf(l, p, costs), unpriced: isUnpriced(l) }));
  const columns = [...COLUMNS, ...DETAIL_COLUMNS].filter(c => (costs || !c.cost) && (selling || !c.selling));
  const fileBase = `BOQ_${p.projectCode || 'project'}_Rev${revision.revisionNumber}${costs ? '' : '_technical'}`.replace(/[^A-Za-z0-9_.-]+/g, '-');
  return { revision, project: p, rows, columns, costs, pricing, currency, fileBase };
}

const sumOf = (rows, key) => rows.reduce((s, r) => s + (r[key] || 0), 0);
const rowsOf = (rows, kind) => rows.filter(r => r.classification === CLASS_LABEL[kind]);

/**
 * The total rows under the BOQ, by column key. The first is the base offer (included lines); optional
 * and excluded lines, when there are any, are totalled apart. Selling roles also get all options together.
 */
function totalRows({ revision, rows, pricing }) {
  const base = rowsOf(rows, 'included');
  const optional = rowsOf(rows, 'optional');
  const excluded = rowsOf(rows, 'excluded');
  const net = revision.pricing?.netExclVat;
  const selling = pricing && net != null;
  const sums = list => ({ total: sumOf(list, 'total'), finalLineTotal: sumOf(list, 'finalLineTotal') });
  const out = [{ label: 'BOQ TOTAL', ...sums(base), total: revision.boqTotal ?? sumOf(base, 'total'), ...(selling ? { lineSellingTotal: net, lineAfterCategoryAddition: sumOf(base, 'lineAfterCategoryAddition') } : {}) }];
  if (optional.length) {
    const offer = offerTotals(revision);
    out.push({ label: 'OPTIONAL TOTAL', ...sums(optional), ...(selling ? { lineSellingTotal: offer.optional.netExclVat, lineAfterCategoryAddition: sumOf(optional, 'lineAfterCategoryAddition') } : {}) });
    if (selling) out.push({ label: 'TOTAL WITH ALL OPTIONS', lineSellingTotal: offer.withAllOptions.netExclVat });
  }
  if (excluded.length) out.push({ label: 'EXCLUDED (in no total)', ...sums(excluded) });
  return out;
}

/** Category subtotals in the order the categories first appear. */
function subtotals(rows) {
  const map = new Map();
  for (const r of rows) {
    const name = r.section || r.category;
    const s = map.get(name) || { category: name, lines: 0, total: 0, unpriced: 0 };
    s.lines += 1;
    if (r.unpriced) s.unpriced += 1;
    s.total += r.total || 0;
    map.set(name, s);
  }
  return [...map.values()];
}

function infoRows({ revision, project, user, costs }) {
  return [
    ['Project', `${project.projectCode || ''} - ${project.name || ''}`],
    ['Deal number', project.dealNumber || ''],
    ['Customer', project.customer?.name || ''],
    ['Category', [project.category, project.subCategory].filter(Boolean).join(' - ')],
    ['Location', [project.country, project.region].filter(Boolean).join(', ')],
    ['Revision', `${revision.revisionNumber}${revision.isCurrent ? ' (current)' : ' (superseded - historical)'}`],
    ['Revision status', revision.status === 'Draft' ? `Draft - recalculation required${revision.invalidationReason ? `: ${revision.invalidationReason}` : ''}` : 'Calculated'],
    ['Calculated at (UTC)', revision.lastCalculatedAt ? new Date(revision.lastCalculatedAt).toISOString().replace('T', ' ').slice(0, 16) : date(revision.updatedAt)],
    ...(revision.priceChangedSinceCalculation && costs ? [['Warning', `Prices changed since this calculation (${(revision.priceChangedItems || []).join(', ')}) - these figures are outdated until the revision is recalculated.`]] : []),
    ['Exported at (UTC)', new Date().toISOString().replace('T', ' ').slice(0, 16)],
    ['Exported by', user?.name || ''],
  ];
}

/**
 * The customer variant: the proposal's own scope rows (F-04 to F-06, LB-39) - no price, supplier,
 * note or internal wording, for any role that may see the BOQ.
 */
async function customerExport(revisionId, roles) {
  const revision = await loadRevision(revisionId, roles);
  const project = revision.project || {};
  const budget = proposalScopes.isBudgetOffer(revision, project) ? proposalScopes.scopeTexts().budgetOffer : null;
  const groups = proposalScopes.scopeGroups(revision, project);
  const rows = groups.flatMap(g => {
    const name = g.template === 'pv' ? 'Solar PV' : proposalScopes.nameOf(g);
    const er = g.result;
    const eng = g.template === 'pv' ? { structure: g.input.structureType, moduleBrand: er.module?.brand, inverterBrand: er.inverter?.brand, inverterModel: er.inverter?.model, inverterKw: er.inverter?.ratedKw, moduleW: er.module?.pmaxW } : null;
    const supplied = g.template === 'pv' ? scopeRows(g.lines, eng).map(([item, description, qty]) => [name, item, description, qty]) : proposalScopes.sectionRows(g).map(([section, text]) => [name, section, text, '']);
    const offered = (label, list, qty) => list.map(l => [name, label, offerText(l, g.template === 'pv', { structure: g.input.structureType }), qty(l)]);
    return [
      ...supplied,
      ...proposalScopes.byClientTexts(g.lines).map(text => [name, 'By the client (not included)', text, '']),
      ...offered('Optional (priced separately)', optionalLines(g.lines), l => qtyText(l.qty, l.unit)),
      ...offered('Excluded (not offered)', excludedLines(g.lines), () => ''),
    ];
  });
  const fileBase = `Scope_${project.projectCode || 'project'}_Rev${revision.revisionNumber}`.replace(/[^A-Za-z0-9_.-]+/g, '-');
  const title = `Scope of supply - ${project.projectCode || ''} ${project.name || ''}`;
  return { title, budget, header: ['Scope', 'Item', 'Description', 'Quantity'], rows, fileBase };
}

async function buildXlsx(revisionId, { roles, user, customer = false } = {}) {
  if (customer) {
    const c = await customerExport(revisionId, roles);
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet('Scope');
    sheet.columns = [{ width: 22 }, { width: 34 }, { width: 90 }, { width: 16 }];
    sheet.addRow([c.title]).font = { bold: true, size: 14 };
    if (c.budget) sheet.addRow([`Budget offer. ${c.budget}`]).font = { bold: true };
    sheet.addRow([]);
    sheet.addRow(c.header).font = { bold: true };
    for (const r of c.rows) sheet.addRow(r).alignment = { wrapText: true, vertical: 'top' };
    return { buffer: Buffer.from(await book.xlsx.writeBuffer()), fileName: `${c.fileBase}.xlsx`, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
  }
  const data = await loadExport(revisionId, roles);
  const { revision, project, rows, columns, costs, pricing, currency } = data;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Reservia Deal Engine';
  wb.created = new Date();
  const HEAD_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F766E' } };
  const SOFT_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };

  // BOQ sheet: a title block, then the table (header frozen, auto-filter), then the total row.
  const ws = wb.addWorksheet('BOQ', { views: [{ state: 'frozen', ySplit: 4 }] });
  ws.columns = columns.map(c => ({ key: c.key, width: c.width }));
  ws.getCell('A1').value = `Bill of Quantities - ${project.projectCode || ''} ${project.name || ''}`;
  ws.getCell('A1').font = { bold: true, size: 14 };
  ws.getCell('A2').value = `Revision ${revision.revisionNumber}${revision.isCurrent ? ' (current)' : ' (historical)'} - ${project.dealNumber || ''} - ${project.category || ''} - ${[project.country, project.region].filter(Boolean).join(', ')}${costs ? ` - prices in ${currency}` : ''}`;
  ws.getCell('A2').font = { color: { argb: 'FF475569' } };
  const header = ws.getRow(4);
  columns.forEach((c, i) => {
    const cell = header.getCell(i + 1);
    cell.value = c.header;
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = HEAD_FILL;
    cell.alignment = { vertical: 'middle', wrapText: true };
  });
  header.height = 30;
  rows.forEach((r, i) => {
    const row = ws.getRow(5 + i);
    columns.forEach((c, j) => {
      const cell = row.getCell(j + 1);
      cell.value = r[c.key] ?? null;
      if (c.num) cell.numFmt = c.num;
      if (['description', 'specs', 'priceReference', 'engineeringReference', 'priceNotes'].includes(c.key)) cell.alignment = { wrapText: true, vertical: 'top' };
      else cell.alignment = { vertical: 'top' };
    });
  });
  const last = 4 + rows.length;
  ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: last, column: columns.length } };
  if (costs) {
    totalRows({ revision, rows, pricing }).forEach((t, n) => {
      const tr = ws.getRow(last + 1 + n);
      tr.getCell(1).value = t.label;
      columns.forEach((c, j) => {
        if (t[c.key] == null) return;
        tr.getCell(j + 1).value = t[c.key];
        tr.getCell(j + 1).numFmt = '#,##0.00';
      });
      tr.eachCell(c => { c.font = { bold: true }; c.fill = SOFT_FILL; });
    });
  }

  // Summary sheet: deal/revision information, category subtotals, pricing (if visible).
  const ss = wb.addWorksheet('Summary');
  ss.columns = [{ width: 34 }, { width: 22 }, { width: 14 }, { width: 16 }];
  ss.addRow(['Reservia Deal Engine - BOQ summary']).font = { bold: true, size: 14 };
  ss.addRow([]);
  for (const [k, v] of infoRows({ revision, project, user, costs })) {
    const r = ss.addRow([k, v]);
    r.getCell(1).font = { bold: true };
  }
  ss.addRow([]);
  const included = rowsOf(rows, 'included');
  const categoryRows = list => {
    for (const s of subtotals(list)) {
      const r = costs ? ss.addRow([s.category, s.total, s.lines, s.unpriced || '']) : ss.addRow([s.category, s.lines]);
      if (costs) r.getCell(2).numFmt = '#,##0.00';
    }
  };
  const h = ss.addRow(['Category', costs ? `Subtotal (${currency})` : 'Lines', costs ? 'Lines' : '', costs ? 'Unpriced lines' : '']);
  h.eachCell(c => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = HEAD_FILL; });
  categoryRows(included);
  if (costs) {
    const t = ss.addRow(['BOQ TOTAL (direct cost)', revision.boqTotal ?? null, included.length]);
    t.getCell(2).numFmt = '#,##0.00';
    t.eachCell(c => { c.font = { bold: true }; c.fill = SOFT_FILL; });
  }
  for (const [title, kind] of [['Optional, priced separately', 'optional'], ['Excluded, in no total', 'excluded']]) {
    const list = rowsOf(rows, kind);
    if (!list.length) continue;
    ss.addRow([]);
    ss.addRow([title]).font = { bold: true };
    categoryRows(list);
  }
  if (columns.some(c => c.selling) && revision.pricing?.netExclVat != null && included.length !== rows.length) {
    const offer = offerTotals(revision);
    ss.addRow([]);
    ss.addRow(['Offer totals', `Excl. VAT (${currency})`, 'VAT', 'Incl. VAT']).eachCell(c => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = HEAD_FILL; });
    for (const [label, t] of [['Base offer', offer.base], ['Optional items', offer.optional], ['With all optional items', offer.withAllOptions]]) {
      const r = ss.addRow([label, t.netExclVat, t.vatAmt, t.grossInclVat]);
      for (const i of [2, 3, 4]) r.getCell(i).numFmt = '#,##0.00';
    }
  }
  if (pricing && revision.pricing) {
    const p = withGrossProfit(revision.pricing);
    ss.addRow([]);
    ss.addRow(['Pricing', `Amount (${currency})`]).eachCell(c => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = HEAD_FILL; });
    for (const [label, v] of [
      // Config v13 order: COGS, GP, sales bonus, engineering incentive, overhead, contingency, EBITDA, net, VAT, final, per kWp.
      ['COGS (materials + site costs)', p.cogs],
      [`Gross profit (net price - COGS), ${p.grossProfitPct != null ? Math.round(p.grossProfitPct * 1000) / 10 : '-'}% of net`, p.grossProfit],
      [`Sales bonus (${pctText(p.salesBonusPct)} of ${p.pricingMethod === 'gp' ? 'GP' : 'the markup pool'})`, p.salesBonusAmt],
      [`Engineering incentive (${pctText(p.engineeringIncentivePct)} of ${p.pricingMethod === 'gp' ? 'GP' : 'the markup pool'})`, p.engineeringIncentiveAmt],
      [`Overhead (${pctText(p.overheadPct)} of COGS)`, p.overheadAmt],
      [`Contingency (${pctText(p.contingencyPct)} of COGS)`, p.contingencyAmt],
      [`EBITDA (${pctText(p.ebitdaPctOfGp)} of GP, ${pctText(p.ebitdaPctOfNet)} of net)`, p.ebitda],
      [`Category addition (${pctText(p.categoryAdditionPct)} of cost, in the price)`, p.categoryAdditionAmt],
      [`Discount (${pctText(p.discountPct)} of cost, in the price)`, p.discountAmt != null ? -p.discountAmt : null],
      ['Net price (excl. VAT) = sum of the "Price after Discount" column', p.netExclVat],
      [`VAT (${pctText(p.vatPct)})`, p.vatAmt],
      ['Final price (incl. VAT)', p.grossInclVat],
      [`Price per kWp (excl. VAT)${p.designKwp ? ` - ${p.designKwp} kWp` : ''}`, p.perKwpExclVat],
    ]) {
      const r = ss.addRow([label, v ?? null]);
      r.getCell(2).numFmt = '#,##0.00';
    }
  }
  const buffer = Buffer.from(await wb.xlsx.writeBuffer());
  return { buffer, fileName: `${data.fileBase}.xlsx`, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
}

/** RFC 4180 field: quoted when it holds a comma, quote, CR or LF; quotes doubled. */
function csvField(v) {
  if (v === null || v === undefined) return '';
  const s = typeof v === 'number' ? String(v) : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const csvFile = (lines, fileBase) => ({ buffer: Buffer.from(`\uFEFF${lines.join('\r\n')}\r\n`, 'utf8'), fileName: `${fileBase}.csv`, contentType: 'text/csv; charset=utf-8' });

async function buildCsv(revisionId, { roles, customer = false } = {}) {
  if (customer) {
    const c = await customerExport(revisionId, roles);
    const top = c.budget ? [csvField(`Budget offer. ${c.budget}`)] : [];
    return csvFile([...top, ...[c.header, ...c.rows].map(r => r.map(csvField).join(','))], c.fileBase);
  }
  const data = await loadExport(revisionId, roles);
  const { rows, columns, costs, revision } = data;
  const lines = [columns.map(c => csvField(c.header)).join(',')];
  for (const r of rows) lines.push(columns.map(c => csvField(r[c.key])).join(','));
  if (costs) {
    for (const total of totalRows(data)) {
      const t = columns.map(c => (total[c.key] == null ? '' : csvField(total[c.key])));
      t[0] = csvField(total.label);
      lines.push(t.join(','));
    }
  }
  // UTF-8 with a BOM (Excel opens Arabic text and EGP amounts correctly) and CRLF row endings.
  return csvFile(lines, data.fileBase);
}

module.exports = { buildXlsx, buildCsv, csvField, toRow, COLUMNS };
