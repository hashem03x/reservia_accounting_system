'use strict';

const path = require('path');
const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');
const ApiError = require('../../utils/apiError');
const MaterialItem = require('../../models/commercial/materialItemModel');
const { toRow, COLUMNS } = require('./boqExportService');
const { withGrossProfit } = require('./commercialPricingService');
const sandboxService = require('./sandboxService');

// MD Project Sandbox - export. Reuses boqExportService.js's PURE row-shaping (`toRow`/`COLUMNS`) -
// the sandbox's BOQ lines go through the exact same withLineSelling/priceLines pipeline as a real
// revision's, so the same row shaper applies unchanged. Everything else here is sandbox-only: no
// role-based scrubbing (only the owning MD ever sees their own simulation's export - costs/selling
// are always shown), and every file carries the mandatory "not a real project" watermark text.
const WATERMARK = 'INTERNAL SIMULATION - NOT AN APPROVED PROJECT OR COMMERCIAL OFFER';
const NAVY = '#0f3550';
const AMBER = '#f0a500';
const GREY = '#5f6b76';
const LOGO = path.join(__dirname, '..', '..', 'assets', 'reservia-logo-full.png');

const pctText = v => (v == null || !Number.isFinite(v) ? '-' : `${Math.round(v * 1000) / 10}%`);
const egp = v => (v == null || !Number.isFinite(v) ? '-' : Math.round(v).toLocaleString('en-US'));
const safeName = s => String(s || 'simulation').replace(/[^A-Za-z0-9_.-]+/g, '-');

async function loadForExport(id, userId) {
  const sim = await sandboxService.getSimulation(id, userId);
  if (!sim.lastResult) throw new ApiError('Calculate the simulation before exporting it.', 400);
  return sim;
}

async function buildXlsx(id, userId) {
  const sim = await loadForExport(id, userId);
  const r = sim.lastResult;
  const keys = [...new Set((r.boqLines || []).map(l => l.materialItemKey).filter(Boolean))];
  const items = keys.length ? await MaterialItem.find({ key: { $in: keys } }).select('key category brand model spec attrs').lean() : [];
  const byKey = new Map(items.map(i => [i.key, i]));
  const rows = (r.boqLines || []).map(l => toRow(l, byKey.get(l.materialItemKey), 'EGP', true, true));
  const columns = COLUMNS;

  const wb = new ExcelJS.Workbook();
  wb.creator = 'Reservia Deal Engine - MD Sandbox';
  wb.created = new Date();
  const HEAD_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F766E' } };
  const WARN_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF3CD' } };

  const ws = wb.addWorksheet('BOQ (simulation)', { views: [{ state: 'frozen', ySplit: 5 }] });
  ws.columns = columns.map(c => ({ key: c.key, width: c.width }));
  ws.getCell('A1').value = WATERMARK;
  ws.getCell('A1').font = { bold: true, color: { argb: 'FFB45309' }, size: 12 };
  ws.getCell('A1').fill = WARN_FILL;
  ws.getCell('A2').value = `Simulation ${sim.simCode} - ${sim.name}`;
  ws.getCell('A2').font = { bold: true, size: 14 };
  ws.getCell('A3').value = `${sim.category}${sim.country ? ` - ${[sim.country, sim.region].filter(Boolean).join(', ')}` : ''} - calculated ${sim.lastCalculatedAt ? new Date(sim.lastCalculatedAt).toISOString().slice(0, 10) : ''}`;
  ws.getCell('A3').font = { color: { argb: 'FF475569' } };
  const header = ws.getRow(5);
  columns.forEach((c, i) => {
    const cell = header.getCell(i + 1);
    cell.value = c.header;
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = HEAD_FILL;
    cell.alignment = { vertical: 'middle', wrapText: true };
  });
  header.height = 30;
  rows.forEach((row, i) => {
    const wr = ws.getRow(6 + i);
    columns.forEach((c, j) => {
      const cell = wr.getCell(j + 1);
      cell.value = row[c.key] ?? null;
      if (c.num) cell.numFmt = c.num;
    });
  });
  const last = 5 + rows.length;
  ws.autoFilter = { from: { row: 5, column: 1 }, to: { row: last, column: columns.length } };

  const ss = wb.addWorksheet('Summary');
  ss.columns = [{ width: 36 }, { width: 22 }];
  ss.addRow([WATERMARK]).font = { bold: true, color: { argb: 'FFB45309' } };
  ss.addRow([]);
  const p = withGrossProfit(r.pricing || {});
  for (const [label, value] of [
    ['Simulation', `${sim.simCode} - ${sim.name}`],
    ['Category', sim.category],
    ['Location', [sim.country, sim.region].filter(Boolean).join(', ') || '-'],
    ['System capacity (kWp)', r.engineeringResult?.kWp ?? '-'],
    ['BOQ total (direct cost)', egp(r.boqTotal)],
    ['COGS', egp(p.cogs)],
    [`Gross profit (${pctText(p.grossProfitPct)} of net)`, egp(p.grossProfit)],
    ['Net selling price (excl. VAT)', egp(p.netExclVat)],
    ['Final selling price (incl. VAT)', egp(p.grossInclVat)],
    ['Calculated at', sim.lastCalculatedAt ? new Date(sim.lastCalculatedAt).toISOString().slice(0, 10) : '-'],
  ]) {
    ss.addRow([label, value]).getCell(1).font = { bold: true };
  }

  const buffer = Buffer.from(await wb.xlsx.writeBuffer());
  return { buffer, fileName: `Simulation_${safeName(sim.simCode)}_BOQ.xlsx`, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
}

/** A one-page technical/pricing summary, with every saved scenario if there are any. */
async function buildSummaryPdf(id, userId) {
  const sim = await loadForExport(id, userId);
  const r = sim.lastResult;
  const p = withGrossProfit(r.pricing || {});

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margins: { top: 60, bottom: 60, left: 56, right: 56 }, info: { Title: `Simulation ${sim.simCode}`, Author: 'Reservia Deal Engine - MD Sandbox' } });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve({ buffer: Buffer.concat(chunks), fileName: `Simulation_${safeName(sim.simCode)}_Summary.pdf`, contentType: 'application/pdf' }));
    doc.on('error', reject);

    try {
      doc.image(LOGO, 56, 36, { width: 120 });
    } catch {
      /* logo asset optional - never block the export on a missing file */
    }
    doc.fillColor('#B45309').font('Helvetica-Bold').fontSize(12).text(WATERMARK, 56, 100, { width: 483, align: 'center' });
    doc.moveDown(0.6);
    doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(18).text(`Simulation ${sim.simCode}`, 56, doc.y);
    doc.font('Helvetica').fontSize(11).fillColor(GREY).text(sim.name);
    doc.moveDown(0.6);

    doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(13).text('Technical summary');
    doc.font('Helvetica').fontSize(10).fillColor('#10243a');
    [
      ['Category', sim.category],
      ['Location', [sim.country, sim.region].filter(Boolean).join(', ') || 'Not set'],
      ['System capacity', r.engineeringResult?.kWp != null ? `${r.engineeringResult.kWp} kWp` : 'n/a'],
      ['BOQ line items', String((r.boqLines || []).length)],
      ['Calculated at', sim.lastCalculatedAt ? new Date(sim.lastCalculatedAt).toISOString().slice(0, 16).replace('T', ' ') : '-'],
    ].forEach(([k, v]) => doc.text(`${k}: ${v}`));

    doc.moveDown(0.8);
    doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(13).text('Pricing summary');
    doc.font('Helvetica').fontSize(10).fillColor('#10243a');
    [
      ['BOQ total (direct cost)', `EGP ${egp(r.boqTotal)}`],
      ['COGS', `EGP ${egp(p.cogs)}`],
      [`Gross profit (${pctText(p.grossProfitPct)} of net)`, `EGP ${egp(p.grossProfit)}`],
      ['Net selling price (excl. VAT)', `EGP ${egp(p.netExclVat)}`],
      ['Final selling price (incl. VAT)', `EGP ${egp(p.grossInclVat)}`],
    ].forEach(([k, v]) => doc.text(`${k}: ${v}`));

    if ((sim.scenarios || []).length) {
      doc.moveDown(0.8);
      doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(13).text('Scenario comparison');
      const rows = [...sim.scenarios.map(s => ({ name: s.name, result: s.result })), { name: 'Current', result: r }];
      const colW = [120, 75, 75, 90, 85, 55];
      const head = ['Scenario', 'kWp', 'COGS', 'Selling price', 'Gross profit', 'Lines'];
      let y = doc.y + 6;
      let x = 56;
      doc.font('Helvetica-Bold').fontSize(9).fillColor('#ffffff');
      doc.rect(56, y, colW.reduce((a, b) => a + b, 0), 18).fill(NAVY);
      doc.fillColor('#ffffff');
      head.forEach((h, i) => {
        doc.text(h, x + 4, y + 5, { width: colW[i] - 6 });
        x += colW[i];
      });
      y += 18;
      doc.font('Helvetica').fontSize(9).fillColor('#10243a');
      rows.forEach(row => {
        x = 56;
        const rp = withGrossProfit(row.result?.pricing || {});
        const cells = [row.name, row.result?.engineeringResult?.kWp ?? '-', egp(rp.cogs), egp(rp.netExclVat), egp(rp.grossProfit), String((row.result?.boqLines || []).length)];
        cells.forEach((c, i) => {
          doc.text(String(c ?? '-'), x + 4, y + 4, { width: colW[i] - 6, ellipsis: true });
          x += colW[i];
        });
        y += 16;
      });
    }

    doc.moveDown(1.2);
    doc.fontSize(8).fillColor(GREY).text(`${WATERMARK}. Generated ${new Date().toISOString().slice(0, 10)}.`, 56, doc.page.height - 70, { width: 483 });
    doc.end();
  });
}

module.exports = { buildXlsx, buildSummaryPdf, WATERMARK };
