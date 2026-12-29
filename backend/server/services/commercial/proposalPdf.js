'use strict';

const { lineAfterCategoryAddition, finalLineTotalOf } = require('./commercialPricingService');
const { customerLines, classificationOf, inBase } = require('../../utils/commercial/boqLineRules');
const { lineText, byClientTexts } = require('./proposalScopes');

const path = require('path');
const PDFDocument = require('pdfkit');

// Deal Engine C12-C16 / Spec Part 2 section 3 - the proposal PDF on the Reservia letterhead.
//
// Content, in order (attachment A1 is the visual target): cover block, 1 summary, 2 scope of supply
// (no unit prices on the customer copy), 3 technical design, 4 customer feasibility (scenario table,
// cumulative cash chart, basis, abbreviated year-by-year), 5 price and payment, 6 delivery and
// warranty, 7 terms and conditions, signature block. Every figure comes from the revision snapshot
// passed in; every text block from the proposal settings (dealEngineSettings.PROPOSAL_DEFAULTS).
//
// `copy: 'internal'` adds the priced BOQ, the pricing stack and the approval log. `draft: true`
// writes "DRAFT, NOT FOR ISSUE" across every page (the preview before issue).

const LOGO = path.join(__dirname, '..', '..', 'assets', 'reservia-logo-full.png');
const NAVY = '#0f3550';
const AMBER = '#f0a500';
const GREEN = '#1d5e3a';
const GREY = '#5f6b76';
const LIGHT = '#e8edf2';
const PAGE = { w: 595.28, h: 841.89, left: 56, right: 56, top: 140, bottom: 92 };
const CONTENT_W = PAGE.w - PAGE.left - PAGE.right;

const egp = v => (v == null || !Number.isFinite(v) ? '-' : Math.round(v).toLocaleString('en-US'));
// Two decimals - the internal BOQ table, so its line figures add up to the totals to the piastre.
const egp2 = v => (v == null || !Number.isFinite(v) ? '-' : v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const egpText = v => (v == null || !Number.isFinite(v) ? '-' : `EGP ${egp(v)}`);
const pct = (v, dp = 1) => (v == null || !Number.isFinite(v) ? '-' : `${(v * 100).toFixed(dp)}%`);
const kwh = v => (v == null ? '-' : Math.round(v).toLocaleString('en-US'));
const dateText = d =>
  d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Cairo' }) : '-';

// BOQ component -> customer-facing scope item (A1 section 2). Lines of the same item are merged.
const SCOPE_ITEMS = [
  [/^PV Modules/i, 'PV modules'],
  [/^Solar Inverters|Inverter/i, 'Inverter'],
  [/^Mounting Structure/i, 'Mounting structure'],
  [/^DC Solar Cable|^DC Cable|^MC4/i, 'DC cabling'],
  [/^AC Cable/i, 'AC cabling'],
  [/^AC Distribution Board|^AC Circuit Breaker|^DC Circuit Breaker|Protection|Combiner/i, 'Protection'],
  [/^Cable Tray/i, 'Cable management'],
  [/^Earthing|^Accessories/i, 'Earthing and accessories'],
  [/^Installation/i, 'Installation'],
  [/^Transportation/i, 'Transport'],
  [/^Travel|Personnel/i, 'Site logistics'],
];

const ORDER = SCOPE_ITEMS.map(([, item]) => item);
const PLURAL = { pcs: ['pc', 'pcs'], pc: ['pc', 'pcs'], roll: ['roll', 'rolls'], pair: ['pair', 'pairs'], lot: ['lot', 'lots'], set: ['set', 'sets'] };
function qtyText(qty, unit) {
  const q = Number.isInteger(qty) ? qty : Math.round(qty * 100) / 100;
  const u = PLURAL[unit] ? PLURAL[unit][q === 1 ? 0 : 1] : unit || '';
  return `${q.toLocaleString('en-US')} ${u}`.trim();
}

/**
 * Customer-facing scope: one row per item, in A1's order, with a plain description and the
 * quantity - and NO price or rate anywhere (A6 3.2: "No unit prices on the customer copy"; BOQ
 * descriptions such as "Earthing works - 100 EGP per design kWp" are never copied through).
 */
/** Internal BOQ wording that must never reach a customer document (client retest 18 Dec 2026). */
const INTERNAL_PLACEHOLDER = /NOT AVAILABLE|quote required|manual entry required|price book/i;

function scopeRows(boqLines, eng = {}, { legacy = false } = {}) {
  // F-04 to F-06: only supplied, visible lines; typed lines print their customer text and nothing else.
  // `legacy` re-renders a snapshot issued before this rule exactly as it was issued (T-17).
  const printed = legacy
    ? boqLines || []
    : customerLines(boqLines).map(l => (l.source === 'manual' || l.customerDescription ? { ...l, component: l.component.replace(/\s*\(manual\)$/i, ''), description: '', typedText: lineText(l) } : l));
  const items = new Map();
  for (const l of printed) {
    const hit = SCOPE_ITEMS.find(([rx]) => rx.test(l.component));
    const item = hit ? hit[1] : l.component;
    const e = items.get(item) || { item, lines: [] };
    e.lines.push(l);
    items.set(item, e);
  }
  const byComponent = (e, rx) => e.lines.find(l => rx.test(l.component));
  const describeGenerated = e => {
    const first = e.lines[0];
    switch (e.item) {
      case 'PV modules':
        return [eng.moduleBrand, first.description].filter(Boolean).join(' ') + (eng.moduleW ? `, ${eng.moduleW} Wp` : '');
      case 'Inverter':
        return eng.inverterModel ? `${[eng.inverterBrand, eng.inverterModel].filter(Boolean).join(' ')}, ${eng.inverterKw} kW` : first.description;
      case 'Mounting structure':
        return `${String(first.description || eng.structure || '').replace(/\s+mounting$/i, '')} mounting`.trim();
      case 'DC cabling': {
        const dc = byComponent(e, /DC/i);
        return `Solar DC cable${dc && dc.description ? ` ${dc.description}` : ''}${byComponent(e, /MC4/i) ? ', with MC4 connectors' : ''}`;
      }
      case 'AC cabling':
        // Parallel-run sizing: "AC feeder 3 x 185 mm2 ..." (the BOQ description now also carries the
        // route length, which does not belong in the customer scope). Older revisions: as before.
        if (eng.acFeeder) return `AC feeder ${eng.acFeeder} copper${eng.acFeederRuns > 1 ? ` (${eng.acFeederRuns} parallel runs of ${eng.acFeederCable} mm2)` : ''} to the main distribution board, with cable lugs`;
        return `${first.description ? `${first.description} mm2 ` : ''}copper feeder to the main distribution board`;
      case 'Protection': {
        const adb = byComponent(e, /Distribution Board/i);
        const brk = byComponent(e, /^AC Circuit Breaker/i) || byComponent(e, /Breaker/i);
        // The DC Circuit Breaker line (completed by the engineer) - named only when it is actually supplied.
        const dc = e.lines.find(l => /^DC Circuit Breaker/i.test(l.component) && l.qty > 0);
        // Board size only when it is a real (priced) size - never an internal placeholder.
        const adbText = adb && (adb.unitPrice != null && adb.description && !INTERNAL_PLACEHOLDER.test(adb.description) && !/^AC distribution board$/i.test(adb.description) ? `AC distribution board ${adb.description}` : 'AC distribution board');
        return [adbText, brk && brk !== dc && !/^DC Circuit Breaker/i.test(brk.component) && brk.description, dc && `${qtyText(dc.qty, dc.unit)} DC circuit breaker${dc.qty === 1 ? '' : 's'}`]
          .filter(Boolean)
          .join(' and ');
      }
      case 'Cable management':
        return 'Galvanised cable tray';
      case 'Earthing and accessories':
        return 'Earthing works and system accessories';
      case 'Installation':
        return 'Installation, testing and commissioning by Reservia crew';
      case 'Transport':
        return 'Delivery to site';
      case 'Site logistics':
        return 'Travel, accommodation and site personnel';
      default:
        // Other engines' lines: the description only if it carries no price wording or internal placeholder.
        return /EGP|price|rate/i.test(first.description || '') || INTERNAL_PLACEHOLDER.test(first.description || '') ? '' : first.description || '';
    }
  };
  // A typed line adds its own customer text; the generated wording never reads it.
  const describe = e => {
    const generated = e.lines.filter(l => !l.typedText);
    const typed = e.lines.filter(l => l.typedText).map(l => l.typedText);
    return [...new Set([generated.length ? describeGenerated({ ...e, lines: generated }) : '', ...typed].filter(Boolean))].join('; ');
  };
  const quantity = e => {
    if (['Earthing and accessories', 'Installation', 'Transport', 'Site logistics'].includes(e.item)) return '1 lot';
    if (e.item === 'Protection') return '1 set';
    const main = e.item === 'DC cabling' ? byComponent(e, /DC/i) || e.lines[0] : e.lines[0];
    return main.qty != null ? qtyText(main.qty, main.unit) : '-';
  };
  return [...items.values()]
    .sort((a, b) => (ORDER.indexOf(a.item) === -1 ? 99 : ORDER.indexOf(a.item)) - (ORDER.indexOf(b.item) === -1 ? 99 : ORDER.indexOf(b.item)))
    .map(e => [e.item, describe(e).slice(0, 160), quantity(e)]);
}

/**
 * The customer wording of one optional or excluded line. An engineered PV line takes the scope-of-supply
 * wording: its BOQ description can carry fares, crew numbers or rates.
 */
function offerText(line, pv, eng) {
  if (!pv || line.source === 'manual' || line.customerDescription) return lineText(line);
  const [row] = scopeRows([{ ...line, classification: undefined, showToCustomer: undefined }], eng || {});
  if (!row) return lineText(line);
  const [item, description] = row;
  return description && description !== item ? `${item}: ${description}` : item;
}

const article = n => (/^(8|11|18)/.test(String(n)) ? 'an' : 'a');
const escalationWords = label => (label ? label.replace(/^\+(\S+) per year$/, 'a $1 yearly').replace(/^Flat tariff$/, 'a flat').replace(/^\+/, 'a ') : 'the headline');

class Writer {
  constructor(doc) {
    this.doc = doc;
    this.y = PAGE.top;
  }

  ensure(h) {
    if (this.y + h > PAGE.h - PAGE.bottom) {
      this.doc.addPage();
      this.y = PAGE.top;
    }
  }

  title(text, sub) {
    this.ensure(60);
    this.doc.fillColor(GREEN).font('Helvetica-Bold').fontSize(22).text(text, PAGE.left, this.y, { width: CONTENT_W });
    this.y = this.doc.y + 2;
    if (sub) {
      this.doc.fillColor(GREY).font('Helvetica').fontSize(12).text(sub, PAGE.left, this.y, { width: CONTENT_W });
      this.y = this.doc.y + 10;
    }
  }

  heading(text) {
    this.ensure(40);
    this.y += 6;
    this.doc.fillColor(GREEN).font('Helvetica-Bold').fontSize(14).text(text, PAGE.left, this.y, { width: CONTENT_W });
    this.y = this.doc.y + 6;
  }

  subheading(text) {
    this.ensure(28);
    this.doc.fillColor('#2e7d6b').font('Helvetica-Bold').fontSize(10.5).text(text, PAGE.left, this.y, { width: CONTENT_W });
    this.y = this.doc.y + 4;
  }

  para(text, { size = 9.5, color = '#222', italic = false } = {}) {
    if (!text) return;
    this.doc.font(italic ? 'Helvetica-Oblique' : 'Helvetica').fontSize(size);
    const h = this.doc.heightOfString(text, { width: CONTENT_W });
    this.ensure(h + 4);
    this.doc.fillColor(color).text(text, PAGE.left, this.y, { width: CONTENT_W });
    this.y = this.doc.y + 6;
  }

  bullets(list, { numbered = false } = {}) {
    list.forEach((t, i) => {
      const mark = numbered ? `${i + 1}.` : '•';
      this.doc.font('Helvetica').fontSize(9.5);
      const h = this.doc.heightOfString(t, { width: CONTENT_W - 18 });
      this.ensure(h + 4);
      this.doc.fillColor('#222').text(mark, PAGE.left + 2, this.y, { width: 14 });
      this.doc.text(t, PAGE.left + 18, this.y, { width: CONTENT_W - 18 });
      this.y = this.doc.y + 4;
    });
    this.y += 2;
  }

  /**
   * columns: [{ header, width (fraction), align }]. rows: arrays of cell text. `boldRows`: indexes of
   * rows drawn bold on a light fill (totals). Repeats the header on a new page.
   */
  table(columns, rows, { boldRows = [], size = 9, headerAlignFromCols = true } = {}) {
    const doc = this.doc;
    const widths = columns.map(c => c.width * CONTENT_W);
    const pad = 4;
    const drawHeader = () => {
      doc.font('Helvetica-Bold').fontSize(size);
      const h = Math.max(...columns.map((c, i) => doc.heightOfString(c.header || '', { width: widths[i] - pad * 2 }))) + pad * 2;
      this.ensure(h + 18);
      doc.rect(PAGE.left, this.y, CONTENT_W, h).fill(NAVY);
      let x = PAGE.left;
      columns.forEach((c, i) => {
        doc.fillColor('white').text(c.header || '', x + pad, this.y + pad, { width: widths[i] - pad * 2, align: headerAlignFromCols ? c.align || 'left' : 'left' });
        x += widths[i];
      });
      this.y += h;
    };
    drawHeader();
    rows.forEach((row, r) => {
      const bold = boldRows.includes(r);
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size);
      const h = Math.max(...row.map((cell, i) => doc.heightOfString(String(cell ?? ''), { width: widths[i] - pad * 2 }))) + pad * 2;
      if (this.y + h > PAGE.h - PAGE.bottom) {
        doc.addPage();
        this.y = PAGE.top;
        drawHeader();
        doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size);
      }
      if (bold) doc.rect(PAGE.left, this.y, CONTENT_W, h).fill(LIGHT);
      let x = PAGE.left;
      row.forEach((cell, i) => {
        doc.fillColor('#1f2933').text(String(cell ?? ''), x + pad, this.y + pad, { width: widths[i] - pad * 2, align: columns[i].align || 'left' });
        x += widths[i];
      });
      doc.lineWidth(0.5).strokeColor('#9aa7b3');
      doc.rect(PAGE.left, this.y, CONTENT_W, h).stroke();
      x = PAGE.left;
      for (let i = 0; i < widths.length - 1; i++) {
        x += widths[i];
        doc.moveTo(x, this.y).lineTo(x, this.y + h).stroke();
      }
      this.y += h;
    });
    this.y += 8;
  }

  /** Cumulative cash position of each scenario over the years (A1 section 4 chart). */
  chart(series, capex) {
    const doc = this.doc;
    const h = 190;
    this.ensure(h + 30);
    const x0 = PAGE.left + 46;
    const y0 = this.y + 16;
    const w = CONTENT_W - 70;
    const ih = h - 40;
    doc.fillColor(NAVY).font('Helvetica').fontSize(9).text('Cumulative savings against the system price (incl. VAT)', PAGE.left, this.y, { width: CONTENT_W, align: 'center' });
    const all = series.flatMap(s => s.points);
    const maxV = Math.max(...all, 0);
    const minV = Math.min(...all, -capex);
    const toX = n => x0 + (n / 25) * w;
    const toY = v => y0 + ih - ((v - minV) / (maxV - minV || 1)) * ih;
    // grid + axes
    doc.lineWidth(0.4).strokeColor('#d5dde5');
    const step = niceStep((maxV - minV) / 6);
    for (let v = Math.ceil(minV / step) * step; v <= maxV; v += step) {
      doc.moveTo(x0, toY(v)).lineTo(x0 + w, toY(v)).stroke();
      doc.fillColor(GREY).fontSize(7).text((v / 1e6).toFixed(Math.abs(step) < 1e6 ? 1 : 0), x0 - 40, toY(v) - 3, { width: 36, align: 'right' });
    }
    doc.lineWidth(0.8).strokeColor(NAVY).moveTo(x0, toY(0)).lineTo(x0 + w, toY(0)).stroke();
    for (let n = 0; n <= 25; n += 5) doc.fillColor(GREY).fontSize(7).text(String(n), toX(n) - 10, y0 + ih + 4, { width: 20, align: 'center' });
    doc.fillColor(GREY).fontSize(7.5).text('Year', x0, y0 + ih + 14, { width: w, align: 'center' });
    doc.save().rotate(-90, { origin: [PAGE.left + 4, y0 + ih / 2] }).fillColor(GREY).fontSize(7.5).text('Cash position (EGP million)', PAGE.left - 50, y0 + ih / 2 - 4, { width: 110, align: 'center' }).restore();
    // series
    const styles = [
      { color: '#0f6f6a', dash: null },
      { color: AMBER, dash: null },
      { color: '#8a96a3', dash: [3, 3] },
      { color: '#6b4fa0', dash: [1, 2] },
    ];
    series.forEach((s, i) => {
      const st = styles[i % styles.length];
      doc.lineWidth(1.4).strokeColor(st.color);
      if (st.dash) doc.dash(st.dash[0], { space: st.dash[1] });
      else doc.undash();
      s.points.forEach((v, n) => (n === 0 ? doc.moveTo(toX(n), toY(v)) : doc.lineTo(toX(n), toY(v))));
      doc.stroke();
      doc.undash();
      // legend
      const ly = y0 + 4 + i * 11;
      doc.lineWidth(1.4).strokeColor(st.color).moveTo(x0 + 8, ly + 3).lineTo(x0 + 24, ly + 3).stroke();
      doc.fillColor('#333').fontSize(7).text(s.label, x0 + 28, ly, { width: 200 });
    });
    this.y = y0 + ih + 30;
  }

  signatures(company) {
    const doc = this.doc;
    this.ensure(150);
    const half = CONTENT_W / 2;
    doc.rect(PAGE.left, this.y, CONTENT_W, 20).fill(NAVY);
    doc.fillColor('white').font('Helvetica-Bold').fontSize(9.5).text(`For ${company.name.replace(/ LLC$/, '')}`, PAGE.left + 6, this.y + 6, { width: half - 12 });
    doc.text('For the Customer', PAGE.left + half + 6, this.y + 6, { width: half - 12 });
    const top = this.y + 20;
    doc.lineWidth(0.5).strokeColor('#9aa7b3').rect(PAGE.left, top, CONTENT_W, 110).stroke();
    doc.moveTo(PAGE.left + half, top).lineTo(PAGE.left + half, top + 110).stroke();
    doc.fillColor('#222').font('Helvetica').fontSize(9);
    const lines = (title, x) => ['Name:', `Title: ${title}`, 'Signature and stamp:', 'Date:'].forEach((t, i) => doc.text(t, x + 6, top + 50 + i * 14, { width: half - 12 }));
    lines(company.signatoryTitle || '', PAGE.left);
    lines('', PAGE.left + half);
    this.y = top + 120;
  }
}

function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(Math.abs(raw) || 1));
  const n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

function frame(doc, { company, mailbox, proposalNumber, pageNo, draft, internal }) {
  // Header
  try {
    doc.image(LOGO, PAGE.left, 26, { height: 74 });
  } catch {
    doc.fillColor(GREEN).font('Helvetica-Bold').fontSize(20).text('Reservia', PAGE.left, 50);
  }
  doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(11).text(company.name, PAGE.left, 54, { width: CONTENT_W, align: 'right' });
  doc.fillColor(GREY).font('Helvetica').fontSize(8).text(company.registry, PAGE.left, 68, { width: CONTENT_W, align: 'right' });
  doc.fillColor('#0f6f6a').fontSize(8).text(company.website, PAGE.left, 79, { width: CONTENT_W, align: 'right' });
  doc.rect(PAGE.left, 112, CONTENT_W, 5).fill(NAVY);
  doc.rect(PAGE.left, 117, CONTENT_W, 2.5).fill(AMBER);
  if (internal) doc.fillColor('#b42318').font('Helvetica-Bold').fontSize(8).text('INTERNAL COPY - NOT FOR THE CUSTOMER', PAGE.left, 124, { width: CONTENT_W, align: 'right' });
  // Footer
  const fy = PAGE.h - 70;
  doc.lineWidth(1).strokeColor(AMBER).moveTo(PAGE.left, fy).lineTo(PAGE.left + CONTENT_W, fy).stroke();
  doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(8).text(company.slogan, PAGE.left, fy + 6, { width: CONTENT_W, align: 'center' });
  doc.fillColor(GREY).font('Helvetica').fontSize(7).text(`${company.address} | ${company.phones}`, PAGE.left, fy + 18, { width: CONTENT_W, align: 'center' });
  doc.text(`${mailbox} | Proposal ${proposalNumber} | Page ${pageNo}`, PAGE.left, fy + 29, { width: CONTENT_W, align: 'center' });
  // Watermark
  if (draft) {
    doc.save();
    doc.rotate(-35, { origin: [PAGE.w / 2, PAGE.h / 2] });
    doc.fillColor('#c0392b').opacity(0.13).font('Helvetica-Bold').fontSize(64).text('DRAFT, NOT FOR ISSUE', 0, PAGE.h / 2 - 40, { width: PAGE.w, align: 'center' });
    doc.restore();
    doc.opacity(1);
  }
}

/**
 * Renders a proposal. `data` (proposalService.buildProposalData) carries everything as plain values:
 *   { proposalNumber, dealNumber, issueDate, validUntil, customerName, site, category, title, approvedBy,
 *     pricing, feasibility, engineering, boqLines, approvals, settings, preparedBy, smallDeal }
 * @returns {Promise<Buffer>}
 */
function renderProposalPdf(data, { copy = 'customer', draft = false } = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margins: { top: PAGE.top, bottom: 20, left: PAGE.left, right: PAGE.right }, bufferPages: true, info: { Title: `Proposal ${data.proposalNumber}`, Author: data.settings.company.name, Subject: data.title } });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    try {
      writeBody(new Writer(doc), data, copy === 'internal');
      const range = doc.bufferedPageRange();
      for (let i = range.start; i < range.start + range.count; i++) {
        doc.switchToPage(i);
        frame(doc, { company: data.settings.company, mailbox: data.settings.senderMailbox, proposalNumber: data.proposalNumber, pageNo: i + 1, draft, internal: copy === 'internal' });
      }
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

function writeBody(w, d, internal) {
  const { settings: s } = d;
  w.title(internal ? 'Commercial Proposal - internal copy' : 'Commercial Proposal', d.title);
  if (d.budgetOffer) {
    w.heading('Budget offer');
    w.para(d.budgetOffer, { size: 10.5 });
  }
  w.table(
    [{ header: 'Item', width: 0.3 }, { header: 'Detail', width: 0.7 }],
    [
      ['Customer', d.customerName],
      ['Site', d.site],
      ['Proposal No.', d.proposalNumber],
      ['Commercial deal No.', d.dealNumber || '-'],
      ['Date', dateText(d.issueDate)],
      ['Valid until', `${dateText(d.validUntil)} (${s.validityDays} days)`],
      ['Prepared by', d.preparedBy],
      ['Approved for issue', d.approvedBy || 'Pending approvals'],
    ]
  );

  // Option comparison - Developer Note Rev 01, P1 (17 Dec 2026): every option ticked "Include in
  // proposal" is printed - this table on the first price page (Recommended highlighted), then one
  // full section per option. A single-option proposal is unchanged from before this feature.
  const multi = !!(d.comparisonTable && d.comparisonTable.length > 1 && d.options && d.options.length > 1);
  if (multi) {
    const recommendedIdx = d.comparisonTable.findIndex(o => o.isRecommended);
    w.heading('Option comparison');
    if (d.pv === false) scopeComparison(w, d, recommendedIdx);
    else w.table(
      [
        { header: 'Option', width: 0.15 },
        { header: 'Capacity', width: 0.08, align: 'right' },
        { header: 'Battery', width: 0.08, align: 'right' },
        { header: 'Yearly generation', width: 0.1, align: 'right' },
        { header: 'Price excl. VAT', width: 0.12, align: 'right' },
        { header: 'Price incl. VAT', width: 0.12, align: 'right' },
        { header: 'Price per kWp excl. VAT', width: 0.1, align: 'right' },
        { header: 'Payback', width: 0.08, align: 'right' },
        { header: 'Warranty', width: 0.17 },
      ],
      d.comparisonTable.map(o => [
        `${o.key}. ${o.name}${o.isRecommended ? ' (Recommended)' : ''}`,
        o.capacityKwp != null ? `${o.capacityKwp} kWp` : '-',
        o.batteryKwh != null ? `${kwh(o.batteryKwh)} kWh` : '-',
        o.yearlyGenerationKwh != null ? `${kwh(o.yearlyGenerationKwh)} kWh` : '-',
        egpText(o.netPrice),
        egpText(o.finalPrice),
        o.pricePerKwpExclVat != null ? egpText(o.pricePerKwpExclVat) : '-',
        o.paybackLabel || (o.paybackYears != null ? `${Number(o.paybackYears).toFixed(1)} years` : '-'),
        o.warrantyHeadline || 'See Delivery and warranty',
      ]),
      { boldRows: recommendedIdx >= 0 ? [recommendedIdx] : [], size: 7.5 }
    );
    // Client retest 18 Dec 2026: the O&M rows per option, when any option carries an O&M section -
    // a separate annual service fee, not part of the system prices above.
    if (d.comparisonTable.some(o => o.omIncluded)) {
      w.subheading('O&M (annual service) per option - separate from the system price');
      w.table(
        [
          { header: 'Option', width: 0.25 },
          { header: 'O&M included', width: 0.12 },
          { header: 'O&M tier', width: 0.13 },
          { header: 'Duration', width: 0.12, align: 'right' },
          { header: 'Yearly fee excl. VAT', width: 0.18, align: 'right' },
          { header: 'Contract value excl. VAT', width: 0.2, align: 'right' },
        ],
        d.comparisonTable.map(o => [
          `${o.key}. ${o.name}${o.isRecommended ? ' (Recommended)' : ''}`,
          o.omIncluded ? 'Yes' : 'No',
          o.omIncluded ? o.omTier || '-' : '-',
          o.omIncluded && o.omTermYears ? `${o.omTermYears} year${o.omTermYears > 1 ? 's' : ''}` : '-',
          o.omIncluded ? egpText(o.omYearlyFee) : '-',
          o.omIncluded ? egpText(o.omContractValue) : '-',
        ]),
        { boldRows: recommendedIdx >= 0 ? [recommendedIdx] : [], size: 7.5 }
      );
      const esc = d.comparisonTable.find(o => o.omIncluded && o.omEscalationPct != null);
      if (esc) w.para(`The yearly O&M fee is fixed within each term; renewal fees rise by ${Number((esc.omEscalationPct * 100).toFixed(1))}% a year.`, { size: 8.5, color: '#555' });
    }
    if (internal) {
      w.heading('Option comparison - internal (GP / EBITDA / approval tier)');
      w.table(
        [{ header: 'Option', width: 0.2 }, { header: 'COGS', width: 0.14, align: 'right' }, { header: 'GP %', width: 0.1, align: 'right' }, { header: 'EBITDA %', width: 0.1, align: 'right' }, { header: 'Approval tier', width: 0.2 }, { header: 'Why', width: 0.26 }],
        d.options.map(o => [
          `${o.key}. ${o.name}${o.isRecommended ? ' (Recommended)' : ''}`,
          egpText(o.pricing?.cogs),
          pct(o.pricing?.grossProfitPct),
          pct(o.pricing?.ebitdaPctOfNet),
          o.approvalTier?.tier || '-',
          o.approvalTier?.reasons?.length ? o.approvalTier.reasons.join('; ') : '-',
        ])
      );
      if (d.optionTier) w.para(`${d.optionTier.text}. One approval covers the whole option set (${d.optionTier.tier}).`, { size: 8.5, color: '#b42318' });
    }
    w.para('Each option is detailed below with its own scope, price and feasibility. Delivery, warranty and terms apply to every option.');
  }

  const sections = multi ? d.options : [{ ...d, paymentTerms: d.paymentTerms || d.settings.paymentTerms }];
  sections.forEach((od, i) => {
    if (multi) {
      if (i > 0) {
        w.doc.addPage();
        w.y = PAGE.top;
      }
      w.title(`Option ${od.key}: ${od.name}${od.isRecommended ? ' (Recommended)' : ''}`, od.title);
    }
    if (od.pv === false) writeScopeOption(w, d, od, multi ? `${od.key}.` : '');
    else writeOptionSections(w, d, od, multi ? `${od.key}.` : '');
  });

  // Shared closing sections (numbered after the option sections of a single-option proposal).
  const single = sections[0];
  // A lighting or water heating offer never carries the PV delivery, warranty or grid paragraphs.
  const scoped = d.pv === false;
  const n0 = multi ? 1 : scoped ? single.nextSection || 6 : single.feasibility && single.feasibility.headline ? 6 : 5;
  if (multi) {
    w.doc.addPage();
    w.y = PAGE.top;
  }
  // One O&M statement: the project's own replaces the general PV O&M sentence.
  const omSold = sections.some(od => od.om?.sold);
  w.heading(`${n0}. ${scoped ? 'Delivery' : 'Delivery and warranty'}`);
  w.bullets(scoped ? [d.scopeTexts.delivery] : s.deliveryWarranty.filter(t => !omSold || !/^operation and maintenance/i.test(t)));
  w.heading(`${n0 + 1}. Terms and conditions`);
  w.bullets(scoped ? d.scopeTexts.terms.map(t => t.replace('{validityDays}', s.validityDays)) : s.terms, { numbered: true });
  w.y += 6;
  w.signatures(s.company);

  if (internal) {
    sections.forEach(od => writeInternalOption(w, od, multi ? `Option ${od.key} (${od.name}) - ` : ''));
    w.heading('Internal: approval log');
    w.table(
      [{ header: 'Stage', width: 0.3 }, { header: 'Status', width: 0.14 }, { header: 'By', width: 0.22 }, { header: 'Date', width: 0.16 }, { header: 'Note', width: 0.18 }],
      (d.approvals || []).map(a => [a.stage, a.status, a.by || '-', a.at ? dateText(a.at) : '-', a.note || ''])
    );
    if (d.releaseOverride) w.para(`Release override: ${d.releaseOverride}`, { color: '#b42318' });
  }
}

/**
 * Summary, scope, technical design, feasibility and price of ONE option (`od` - proposalService.js
 * #buildOptionData). `prefix` numbers the sections per option ("B.1") on a multi-option proposal;
 * a single-option proposal keeps 1-5 exactly as before.
 */
function writeOptionSections(w, d, od, prefix) {
  const { pricing: p, feasibility: f, engineering: e } = od;
  const s = d.settings;
  const h = f && f.headline;
  const num = k => `${prefix}${k}${prefix ? '' : '.'}`;
  const others = od.scopes || [];

  // 1. Summary
  w.heading(`${num(1)} Summary`);
  if (h) {
    const coverage = f.year1CoverageOfConsumption != null ? ` and cover about ${Math.round(f.year1CoverageOfConsumption * 100)}% of the site's annual electricity consumption of ${kwh(f.annualConsumptionKwh)} kWh` : '';
    w.para(
      `Reservia proposes ${article(e.designKwp)} ${e.designKwp} kWp ${od.systemNoun} that will generate about ${kwh(h.year1GenerationKwh)} kWh in its first year${coverage}. ` +
        `At today's tariff of EGP ${f.assumptions.tariffEgpPerKwh.toFixed(2)} per kWh and ${escalationWords(h.label)} tariff escalation, the system pays for itself in ${h.paybackLabel} ` +
        `and saves about EGP ${(h.lifetimeSavings / 1e6).toFixed(1)} million over 25 years.`
    );
  } else {
    w.para(`Reservia proposes ${e.designKwp ? `${article(e.designKwp)} ${e.designKwp} kWp ` : 'a '}${od.systemNoun}, supply and installation, as detailed below.`);
  }
  for (const o of others) w.para(`The offer also includes a ${o.noun}${o.headline ? `: ${o.headline}` : ''}.`);
  const summaryRows = [
    ...subtotalRows(od).map(([label, t]) => [`${label} subtotal, excl. VAT`, egpText(t.netExclVat)]),
    ['Total system price, excl. VAT', egpText(p.netExclVat)],
    [`VAT ${pct(p.vatPct, 0).replace('.0', '')}`, egpText(p.vatAmt)],
    ['Total system price, incl. VAT', egpText(p.grossInclVat)],
  ];
  if (p.perKwpExclVat) summaryRows.push(['Price per kWp, excl. VAT', egpText(p.perKwpExclVat)]);
  if (h) summaryRows.push(['Simple payback', h.paybackLabel], ['Return on investment (IRR, 25 years)', pct(h.irr)]);
  w.table([{ header: '', width: 0.5 }, { header: 'Value', width: 0.5, align: 'right' }], summaryRows, { boldRows: h ? [summaryRows.length - 1] : [] });

  // 2. Scope
  w.heading(`${num(2)} Scope of supply and installation`);
  if (others.length) w.subheading('Solar PV system');
  w.table([{ header: 'Item', width: 0.24 }, { header: 'Description', width: 0.58 }, { header: 'Qty', width: 0.18, align: 'right' }], scopeRows(od.pvLines || od.boqLines, e, { legacy: !d.outputVersion }));
  w.para(`${others.length ? 'Solar PV system: ' : ''}${s.inclusions} ${s.exclusions}`);
  // LI-42 / WI-42: the PV lines left to the client (the other scopes list theirs under exclusions).
  const byClient = d.outputVersion ? byClientTexts(od.pvLines || od.boqLines) : [];
  if (byClient.length) w.para(`Not included, by the client: ${byClient.join('; ')}.`);
  for (const o of others) {
    w.subheading(o.name);
    scopeTable(w, o);
    performanceTables(w, o);
    exclusionLists(w, o);
  }
  excludedScope(w, od.offer);

  // 3. Technical design
  if (e.designKwp) {
    w.heading(`${num(3)} Technical design`);
    const rows = [['Design capacity', `${Number(e.designKwp).toFixed(1)} kWp DC`, 'Sized to cover the annual consumption from the bills provided']];
    if (e.moduleCount) rows.push(['Module count', String(e.moduleCount), e.moduleW ? `ceil(${(e.designKwp * 1000).toLocaleString('en-US')} W / ${e.moduleW} W)` : '']);
    if (e.inverterKw) rows.push(['Inverter', `${e.inverterKw} kW AC`, `Price Book selection; DC/AC ratio ${e.dcAcRatio != null ? e.dcAcRatio.toFixed(2) : '-'}`]);
    if (e.batteryKwh) rows.push(['Battery storage', `${kwh(e.batteryKwh)} kWh`, 'Price Book selection']);
    if (e.structure) rows.push(['Mounting structure', e.structure, '']);
    if (e.acFeeder) rows.push(['AC feeder', `AC feeder: ${e.acFeeder}`, `${e.acFeederRuns > 1 ? `${e.acFeederRuns} parallel runs of ${e.acFeederCable} mm2` : `${e.acFeederCable} mm2`}, sized to the AC breaker after derating and grouping factor`]);
    if (f && h) {
      rows.push(['Specific yield', `${kwh(f.assumptions.yieldKwhPerKwp)} kWh per kWp per year`, f.assumptions.yieldBasis || 'Reference value; site-specific simulation on request']);
      rows.push(['Year-1 generation', `${kwh(h.year1GenerationKwh)} kWh`, `${e.designKwp} kWp x ${kwh(f.assumptions.yieldKwhPerKwp)}`]);
      rows.push(['Degradation', `${pct(f.assumptions.degradationPct)} per year`, 'Industry reference (NREL ATB 2024)']);
      if (f.year1CoverageOfConsumption != null) rows.push(['Coverage of consumption', pct(f.year1CoverageOfConsumption, 0), `${kwh(h.year1GenerationKwh)} / ${kwh(f.annualConsumptionKwh)} kWh`]);
      if (f.performance && f.performance.performanceRatio != null) rows.push(['Performance ratio', pct(f.performance.performanceRatio), `IEC 61724-1: yield / in-plane irradiation (${kwh(f.performance.annualIrradiationKwhPerM2)} kWh/m2)`]);
    }
    w.table([{ header: 'Parameter', width: 0.26 }, { header: 'Value', width: 0.3 }, { header: 'Basis', width: 0.44 }], rows);
  }

  // 4. Feasibility
  if (h) {
    w.heading(`${num(4)} Customer feasibility`);
    w.para(
      `The feasibility compares what you pay for the system today (the total price incl. VAT) with the electricity bills it avoids over 25 years. ` +
        `${f.assumptions.omIncludedInEpc ? 'O&M is included in the Reservia offer, so nothing is deducted for it. ' : ''}` +
        `The headline case uses ${escalationWords(h.label)} tariff escalation; ${f.sensitivities.length} sensitivities are shown.` +
        `${h.inverterReplacement ? ` The case includes an inverter replacement in year ${h.inverterReplacement.year} (EGP ${egp(h.inverterReplacement.costEgp)}, today's price).` : ''}`
    );
    const scen = [h, ...f.sensitivities];
    w.table(
      [{ header: 'Scenario', width: 0.31 }, { header: 'Simple payback', width: 0.17, align: 'right' }, { header: 'IRR (25 yr)', width: 0.12, align: 'right' }, { header: `NPV at ${pct(f.assumptions.discountRate, 0).replace('.0', '')}`, width: 0.18, align: 'right' }, { header: '25-year savings', width: 0.22, align: 'right' }],
      scen.map((sc, i) => [`${i === 0 ? 'Headline' : 'Sensitivity'}: ${sc.label || ''}`, sc.paybackLabel, pct(sc.irr), egpText(sc.npv), egpText(sc.lifetimeSavings)])
    );
    w.chart(
      scen.map((sc, i) => ({ label: `${i === 0 ? 'Headline' : 'Sensitivity'}: ${sc.label || ''}`, points: [-f.priceBasis.capex, ...sc.years.map(y => y.cumulative)] })),
      f.priceBasis.capex
    );
    const tariffBasis =
      f.assumptions.tariffSource === 'bill'
        ? 'from your bills: annual bill / annual kWh'
        : f.assumptions.tariffSource === 'default'
          ? 'reference value - no bills were provided'
          : f.assumptions.tariffNote || 'as agreed with you';
    w.table(
      [{ header: 'Basis', width: 0.38 }, { header: 'Value', width: 0.62 }],
      [
        ['Capital cost (year 0)', `${egpText(f.priceBasis.capex)} (total price incl. VAT)`],
        ['Tariff, year 1', `EGP ${f.assumptions.tariffEgpPerKwh.toFixed(2)} per kWh - ${tariffBasis}`],
        ['Year-1 savings', egpText(h.year1Savings)],
        ['Solution cost per kWh over 25 years', `EGP ${(h.simpleCostPerKwh ?? h.levelisedCostPerKwh ?? 0).toFixed(2)} (price / 25-year generation, undiscounted)`],
        ['Discounted payback', h.discountedPaybackLabel || '-'],
        ['Discount rate for NPV', pct(f.assumptions.discountRate, 0).replace('.0', '')],
      ]
    );
    w.subheading('Year by year (headline case)');
    const keep = [1, 2, 3, 4, 5, 10, 15, 20, 25];
    const rows = [['0', '', '', '', egp(-f.priceBasis.capex)]];
    for (const y of h.years.filter(r => keep.includes(r.n) || r.inverterReplacement)) {
      rows.push([String(y.n), kwh(y.generationKwh), y.tariff.toFixed(2), `${egp(y.savings)}${y.inverterReplacement ? ` (-${egp(y.inverterReplacement)} inverter)` : ''}`, egp(y.cumulative)]);
    }
    w.table(
      [{ header: 'Year', width: 0.12 }, { header: 'Generation (kWh)', width: 0.2, align: 'right' }, { header: 'Tariff (EGP/kWh)', width: 0.18, align: 'right' }, { header: 'Savings (EGP)', width: 0.26, align: 'right' }, { header: 'Cumulative (EGP)', width: 0.24, align: 'right' }],
      rows
    );
    w.para(
      `Years not listed are omitted for brevity; the full table is available on request. Generation declines ${pct(f.assumptions.degradationPct)} a year. The tariff path is an assumption, not a forecast; your actual savings follow the tariff the utility charges.`,
      { italic: true, size: 8.5, color: GREY }
    );
  }

  // 5. Price and payment
  w.heading(`${prefix ? num(h ? 5 : 4) : `${h ? 5 : 4}.`} Price and payment`);
  w.table(
    [{ header: '', width: 0.72 }, { header: 'EGP', width: 0.28, align: 'right' }],
    [
      ...subtotalRows(od).map(([label, t]) => [`${label} subtotal, excl. VAT`, egp(t.netExclVat)]),
      ['Supply, installation, testing and commissioning, excl. VAT', egp(p.netExclVat)],
      [`VAT ${pct(p.vatPct, 0).replace('.0', '')}`, egp(p.vatAmt)],
      ['Total, incl. VAT', egp(p.grossInclVat)],
    ],
    { boldRows: [2 + subtotalRows(od).length] }
  );
  optionalPricing(w, od.offer);
  unitPrices(w, others);
  for (const o of others) warrantyPara(w, `${o.name} warranty`, o.warranty);
  // Client retest 18 Dec 2026: this option's warranty - the equipment it contains, with its brand.
  if (od.warrantyItems && od.warrantyItems.length) w.para(`Warranty: ${od.warrantyItems.map(i => `${i.label}${i.brand ? ` (${i.brand})` : ''} - ${i.text}`).join('; ')}.`);
  const terms = od.paymentTerms || s.paymentTerms;
  w.para(`Payment terms: ${od.smallDeal ? terms.small : terms.standard} Prices are in Egyptian pounds and valid until ${dateText(d.validUntil)}. ${s.priceNote}`);
  // Developer Note Rev 01, M4: the O&M (annual service) section - a SEPARATE annual fee under the EPC
  // price, never added into the EPC net above.
  const om = od.omOffer;
  if (om) {
    w.subheading(`O&M (annual service) - ${om.tier.charAt(0).toUpperCase()}${om.tier.slice(1)}, ${om.termYears} year${om.termYears > 1 ? 's' : ''}, optional`);
    w.table(
      [{ header: '', width: 0.72 }, { header: 'EGP', width: 0.28, align: 'right' }],
      [
        [`Yearly fee, excl. VAT (${om.kwp} kWp x EGP ${egp(om.ratePerKwpYear)} per kWp a year${om.segmentLabel ? `, ${om.segmentLabel.toLowerCase()} rate` : ''}${om.minimumFeeApplied ? `; minimum annual fee of EGP ${egp(om.minimumFee)} applied` : ''})`, egp(om.yearlyFee)],
        [`Contract value over ${om.termYears} year${om.termYears > 1 ? 's' : ''}`, egp(om.contractValue)],
      ]
    );
    if (om.escalationPct != null) w.para(`The yearly O&M fee is fixed for this term; renewal fees rise by ${Number((om.escalationPct * 100).toFixed(1))}% a year.`, { size: 8.5, color: '#555' });
    w.para('The O&M fee is separate from the system price above and is not included in it.', { size: 8.5, italic: true, color: '#555' });
  }
  if (others.length) omParagraph(w, od.om);
}

/** PR-02: one subtotal per scope of a combined project; nothing for a single scope. */
function subtotalRows(od) {
  return od.pvTotals ? [['Solar PV', od.pvTotals], ...od.scopes.map(s => [s.name, s.totals])] : [];
}

function scopeTable(w, o) {
  w.table([{ header: 'Section', width: 0.28 }, { header: 'What is included', width: 0.72 }], o.rows.length ? o.rows : [['-', 'To be confirmed']]);
}

function performanceTables(w, o) {
  if (o.performance.length) w.table([{ header: 'Performance', width: 0.34 }, { header: 'Value', width: 0.66 }], o.performance);
  if (o.savings) {
    w.subheading('Savings');
    w.table(
      [{ header: '', width: 0.45 }, { header: 'Value', width: 0.55 }],
      [
        ['Tariff or fuel price used', o.savings.tariffText],
        ['Price date', Number.isNaN(Date.parse(o.savings.date)) ? o.savings.date : dateText(o.savings.date)],
        ['Price source', o.savings.source],
        ['Estimated saving a year', egpText(o.savings.yearlySavingEgp)],
      ]
    );
    w.para('The saving uses your current heater, its efficiency and the price above. It is an estimate, not a forecast.', { italic: true, size: 8.5, color: GREY });
  }
}

function exclusionLists(w, o) {
  if (o.exclusions.length) {
    w.para('Not included:');
    w.bullets(o.exclusions);
  }
  if (o.clientDuties.length) {
    w.para('To be provided by you:');
    w.bullets(o.clientDuties);
  }
}

function excludedScope(w, offer) {
  if (!offer?.excluded.length) return;
  w.subheading('Excluded Scope');
  w.para('Not offered in this proposal:');
  w.bullets(offer.excluded);
}

/** The one place a customer copy shows a price per line: the items that can be added. */
function optionalPricing(w, offer) {
  if (!offer?.items.length) return;
  w.subheading('Optional Items & Separate Pricing');
  w.table(
    [{ header: 'Description', width: 0.6 }, { header: 'Qty', width: 0.16, align: 'right' }, { header: 'Price excl. VAT, EGP', width: 0.24, align: 'right' }],
    offer.items.map(i => [i.description, i.qty, egp(i.price)])
  );
  w.subheading('Commercial Summary');
  const { base, optional, withAllOptions } = offer.totals;
  w.table(
    [{ header: 'EGP', width: 0.37 }, { header: 'Excl. VAT', width: 0.21, align: 'right' }, { header: 'VAT', width: 0.18, align: 'right' }, { header: 'Incl. VAT', width: 0.24, align: 'right' }],
    [['Base Proposal Price', base], ['Optional Items Total', optional], ['Total with All Optional Items', withAllOptions]].map(([label, t]) => [label, egp(t?.netExclVat), egp(t?.vatAmt), egp(t?.grossInclVat)]),
    { boldRows: [0] }
  );
  w.para('Optional items are not included in the base proposal price unless explicitly selected and agreed.', { size: 8.5, italic: true, color: '#555' });
}

function unitPrices(w, described) {
  const rows = described.filter(o => o.unitPrice).map(o => [o.unitPrice.label, egp(o.unitPrice.value)]);
  if (rows.length) w.table([{ header: '', width: 0.72 }, { header: 'EGP', width: 0.28, align: 'right' }], rows);
}

function warrantyPara(w, label, rows) {
  if (rows.length) w.para(`${label}: ${rows.map(([what, text]) => `${what} - ${text}`).join('; ')}.`);
}

/** The one O&M statement of a lighting / water heating scope. */
function omParagraph(w, om) {
  if (!om) return;
  w.subheading('Operation and maintenance');
  const s = om.sold;
  if (!s) return w.para(`Warranty visits in the first year: ${om.warrantyVisits}.`);
  w.table(
    [{ header: '', width: 0.55 }, { header: 'Value', width: 0.45 }],
    [
      ['Term', `${s.years} year${s.years === 1 ? '' : 's'}`],
      ...(s.visitsPerYear ? [['Service visits a year', String(s.visitsPerYear)]] : []),
      ...(s.repairHours ? [['Repair time', `within ${s.repairHours} hours`]] : []),
      ['Yearly price, excl. VAT', egpText(s.yearlyPrice)],
    ]
  );
  w.para('The O&M price is separate from the price above and is not included in it.', { size: 8.5, italic: true, color: '#555' });
}

/** Section 7: the comparison of lighting / water heating options - no PV columns. */
function scopeComparison(w, d, recommendedIdx) {
  w.table(
    [
      { header: 'Option', width: 0.16 },
      { header: 'Size', width: 0.22 },
      { header: 'Price excl. VAT', width: 0.14, align: 'right' },
      { header: 'Price incl. VAT', width: 0.14, align: 'right' },
      { header: 'Unit price excl. VAT', width: 0.13, align: 'right' },
      { header: 'Warranty', width: 0.21 },
    ],
    d.comparisonTable.map(o => [
      `${o.key}. ${o.name}${o.isRecommended ? ' (Recommended)' : ''}`,
      o.size || '-',
      egpText(o.netPrice),
      egpText(o.finalPrice),
      o.unitPrice ? egpText(o.unitPrice.value) : '-',
      o.warrantyHeadline || '-',
    ]),
    { boldRows: recommendedIdx >= 0 ? [recommendedIdx] : [], size: 7.5 }
  );
}

/** Summary, scope, performance, exclusions and price of ONE lighting / water heating option. */
function writeScopeOption(w, d, od, prefix) {
  const p = od.pricing;
  let n = 1;
  const heading = text => {
    w.heading(`${prefix}${n}${prefix ? '' : '.'} ${text}`);
    n += 1;
  };
  const single = od.scopes.length === 1;
  const installs = od.scopes.some(o => o.installs);

  heading('Summary');
  for (const o of od.scopes) w.para(`Reservia proposes a ${o.noun}${o.headline ? `: ${o.headline}` : ''}, supply${o.installs ? ' and installation' : ''} as detailed below.`);
  const vatRow = [`VAT ${pct(p.vatPct, 0).replace('.0', '')}`, egpText(p.vatAmt)];
  w.table(
    [{ header: '', width: 0.5 }, { header: 'Value', width: 0.5, align: 'right' }],
    [
      ...(single ? [] : od.scopes.map(o => [`${o.name} subtotal, excl. VAT`, egpText(o.totals.netExclVat)])),
      ['Total price, excl. VAT', egpText(p.netExclVat)],
      vatRow,
      ['Total price, incl. VAT', egpText(p.grossInclVat)],
      ...od.scopes.filter(o => o.unitPrice).map(o => [o.unitPrice.label, egpText(o.unitPrice.value)]),
    ]
  );

  heading('Scope of supply');
  for (const o of od.scopes) {
    if (!single) w.subheading(o.name);
    scopeTable(w, o);
  }
  if (od.scopes.some(o => o.performance.length || o.savings)) {
    heading('Performance');
    for (const o of od.scopes) performanceTables(w, o);
  }
  heading('Exclusions and client duties');
  for (const o of od.scopes) {
    if (!single) w.subheading(o.name);
    exclusionLists(w, o);
  }
  excludedScope(w, od.offer);

  heading('Price and payment');
  w.table(
    [{ header: '', width: 0.72 }, { header: 'EGP', width: 0.28, align: 'right' }],
    [
      [`Supply${installs ? ' and installation' : ''}, excl. VAT`, egp(p.netExclVat)],
      [vatRow[0], egp(p.vatAmt)],
      ['Total, incl. VAT', egp(p.grossInclVat)],
    ],
    { boldRows: [2] }
  );
  optionalPricing(w, od.offer);
  for (const o of od.scopes) warrantyPara(w, single ? 'Warranty' : `${o.name} warranty`, o.warranty);
  const terms = od.paymentTerms || d.settings.paymentTerms;
  w.para(`Payment terms: ${od.smallDeal ? terms.small : terms.standard} Prices are in Egyptian pounds and valid until ${dateText(d.validUntil)}. ${d.scopeTexts.priceNote}`);
  omParagraph(w, od.om);
  od.nextSection = n;
}

/** Internal copy: the priced BOQ and the pricing stack of ONE option. */
function writeInternalOption(w, od, label) {
  const p = od.pricing;
  w.doc.addPage();
  w.y = PAGE.top;
  w.heading(`Internal: ${label}BOQ with prices`);
  // Cost and FINAL selling figures per line (selling = after the line's category addition and
  // discount - the same stored values the BOQ tab, the export and the price summary show), so the
  // selling column adds up to the net price below.
  const lineSelling = (od.boqLines || []).some(l => typeof l.lineSellingTotal === 'number');
  const all = od.boqLines || [];
  const base = all.filter(inBase);
  const others = all.filter(l => !inBase(l));
  const sumBase = value => base.reduce((t, l) => t + (value(l) || 0), 0);
  const totalLabel = text => (others.length ? `${text}, included lines` : text);
  const componentOf = l => (inBase(l) ? l.component : `${l.component} (${classificationOf(l) === 'optional' ? 'Optional' : 'Excluded'})`);
  w.table(
    lineSelling
      ? [{ header: '#', width: 0.04 }, { header: 'Component', width: 0.15 }, { header: 'Description', width: 0.16 }, { header: 'Qty', width: 0.07, align: 'right' }, { header: 'Unit cost', width: 0.09, align: 'right' }, { header: 'Line cost', width: 0.11, align: 'right' }, { header: 'Final line total', width: 0.12, align: 'right' }, { header: 'After cat. addition', width: 0.12, align: 'right' }, { header: 'After discount', width: 0.14, align: 'right' }]
      : [{ header: '#', width: 0.06 }, { header: 'Component', width: 0.22 }, { header: 'Description', width: 0.32 }, { header: 'Qty', width: 0.1, align: 'right' }, { header: 'Unit cost', width: 0.14, align: 'right' }, { header: 'Line cost', width: 0.16, align: 'right' }],
    (od.boqLines || [])
      .map(l => {
        const row = [String(l.lineNo ?? l.no ?? ''), componentOf(l), l.description || '', l.qty != null ? `${Math.round(l.qty * 100) / 100} ${l.unit || ''}` : '-', egp2(l.unitPrice), egp2(l.total)];
        return lineSelling ? [...row, egp2(finalLineTotalOf(l)), egp2(lineAfterCategoryAddition(l)), egp2(l.lineSellingTotal)] : row;
      })
      .concat([lineSelling ? ['', totalLabel('BOQ total (cost / net selling, excl. VAT)'), '', '', '', egp2(p.cogs), egp2(sumBase(finalLineTotalOf)), egp2(sumBase(lineAfterCategoryAddition)), egp2(p.netExclVat)] : ['', totalLabel('BOQ total (COGS)'), '', '', '', egp2(p.cogs)]]),
    { boldRows: [(od.boqLines || []).length], size: lineSelling ? 7 : 8 }
  );
  w.heading(`Internal: ${label}pricing stack`);
  w.table(
    [{ header: 'Line', width: 0.55 }, { header: 'Rate', width: 0.15, align: 'right' }, { header: 'EGP', width: 0.3, align: 'right' }],
    // Config v13 order (GP, Bonus and EBITDA Pricing): GP = net - COGS; the bonus and the incentive
    // are a % of GP (v13) or of the markup pool (a revision priced with the v12 method); EBITDA =
    // GP - overhead - contingency - bonus - incentive. INTERNAL copy only - the customer copy shows
    // the net, VAT and final price and nothing of this.
    (() => {
      const basis = p.pricingMethod === 'gp' ? 'of GP' : 'of the markup pool';
      return [
        ['COGS (BOQ)', '', egp(p.cogs)],
        ['Gross profit (net - COGS)', pct(p.grossProfitPct), egp(p.grossProfit)],
        [`Sales bonus (${basis})`, pct(p.salesBonusPct), egp(p.salesBonusAmt)],
        [`Engineering incentive (${basis})`, pct(p.engineeringIncentivePct), egp(p.engineeringIncentiveAmt)],
        ['Overhead (of COGS)', pct(p.overheadPct), egp(p.overheadAmt)],
        ['Contingency (of COGS)', pct(p.contingencyPct), egp(p.contingencyAmt)],
        ['EBITDA (% of net)', pct(p.ebitdaPctOfNet), egp(p.ebitda)],
        ['EBITDA (% of GP)', pct(p.ebitdaPctOfGp), ''],
        ['Category addition (in the price)', pct(p.categoryAdditionPct), egp(p.categoryAdditionAmt)],
        ['Discount (in the price)', pct(p.discountPct), egp(p.discountAmt ? -p.discountAmt : 0)],
        ['Net price, excl. VAT', '', egp(p.netExclVat)],
        ['VAT', pct(p.vatPct), egp(p.vatAmt)],
        ['Final price, incl. VAT', '', egp(p.grossInclVat)],
      ];
    })(),
    { boldRows: [1, 6, 10, 12] }
  );
  for (const o of od.scopes || []) {
    if (!o.shares.length) continue;
    w.heading(`Internal: ${label}${o.name} - cost by section`);
    w.table(
      [{ header: 'Section', width: 0.6 }, { header: 'Cost EGP', width: 0.2, align: 'right' }, { header: 'Share', width: 0.2, align: 'right' }],
      o.shares.map(([name, cost, share]) => [name, egp2(cost), pct(share)])
    );
    if (o.unitPrice) w.para(`${o.unitPrice.label}: EGP ${egp(o.unitPrice.value)}.`, { size: 8.5 });
  }
  if (od.approvalTier) w.para(`Approval tier for this option alone: ${od.approvalTier.tier}${od.approvalTier.reasons?.length ? ` (${od.approvalTier.reasons.join('; ')})` : ''}.`, { size: 8.5 });
}

// Developer Note Rev 01, M10: the O&M proposal (omProposalPdf.js) prints on the same letterhead.
module.exports = { renderProposalPdf, scopeRows, offerText, qtyText, Writer, frame, egpText, dateText, PAGE };
