'use strict';

const PDFDocument = require('pdfkit');
const { Writer, frame, egpText, dateText, PAGE } = require('./proposalPdf');
const { TIER_LABELS, SEGMENT_LABELS } = require('../../utils/commercial/omPolicy');

// Developer Note Rev 01, M10 (17 Dec 2026) - the O&M proposal: its own template on the same
// letterhead as the solar proposal (proposalPdf.js frame/Writer). Scope by tier, visit calendar,
// response times, exclusions, yearly fee, escalation, term, payment (quarterly in advance) and
// renewal terms. Every figure comes from the contract's stored price (omContractService) and the O&M
// policy on the pricing configuration; nothing is computed or assumed here. The escalation is the
// policy's fixed yearly percentage (A7, 10% set by the MD on 17 Dec 2026): the fee is fixed within the
// term and escalates from the first renewal; it prints "to be agreed" only if the policy has none.

/** A7: the fixed yearly escalation, as printed. The yearly fee above is fixed for the term. */
function escalationText(pct) {
  if (pct == null) return 'To be agreed';
  const p = `${Number((pct * 100).toFixed(1))}%`;
  return `${p} a year. The yearly fee is fixed for this term; renewal fees rise by ${p} a year.`;
}

const EXCLUSIONS = [
  'Replacement equipment and spare parts other than the cover stated for the tier.',
  'Damage from misuse, third-party works, theft, fire, flood or other force majeure.',
  'Civil, structural or roof works, and grid-side faults.',
  'Visits requested outside the visit calendar, charged at the rates in force.',
];

function omProposalData(contract, { settings, policy, customerName }) {
  const p = contract.pricing || {};
  const scope = policy.scope?.[contract.tier] || {};
  return {
    code: contract.code,
    dealNumber: contract.dealNumber,
    name: contract.name,
    customerName,
    issueDate: contract.issuedAt || new Date(),
    tier: contract.tier,
    tierLabel: TIER_LABELS[contract.tier] || contract.tier,
    segmentLabel: SEGMENT_LABELS[contract.segment] || contract.segment,
    termYears: contract.termYears,
    sites: (contract.sites || []).map(s => ({ name: s.name, kwp: s.kwp, inverterBrand: s.inverterBrand, commissioningYear: s.commissioningYear, builtByReservia: s.builtByReservia })),
    scopeText: scope.text || '-',
    visitsPerYear: scope.visitsPerYear ?? null,
    cleaningsPerYear: scope.cleaningsPerYear ?? null,
    responseHours: scope.responseHours ?? null,
    yearlyFee: p.yearlyFee ?? null,
    pricePerKwpYear: p.pricePerKwpYear ?? null,
    contractValue: p.contractValue ?? null,
    minimumFeeApplied: !!(p.tierPrice && p.yearlyFee != null && p.yearlyFee === p.minimumFee && p.markupPrice < p.minimumFee),
    escalationPct: policy.escalationPct,
    paymentTerms: policy.paymentTerms,
    renewalReminderDays: policy.renewalReminderDays,
    approvedBy: contract.approval?.approvedByName || null,
    settings,
  };
}

function renderOmProposalPdf(d, { draft = false } = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margins: { top: PAGE.top, bottom: 20, left: PAGE.left, right: PAGE.right }, bufferPages: true, info: { Title: `O&M proposal ${d.dealNumber}`, Author: d.settings.company.name } });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    try {
      const w = new Writer(doc);
      w.title('Operation and Maintenance Proposal', d.name);
      w.table([{ header: 'Item', width: 0.3 }, { header: 'Detail', width: 0.7 }], [
        ['Customer', d.customerName || '-'],
        ['O&M contract No.', `${d.dealNumber} (${d.code})`],
        ['Date', dateText(d.issueDate)],
        ['Service tier', `${d.tierLabel} - ${d.segmentLabel}`],
        ['Term', `${d.termYears} year${d.termYears > 1 ? 's' : ''}`],
        ['Approved for issue', d.approvedBy || 'Pending approval'],
      ]);
      w.heading('1. Systems covered');
      w.table(
        [{ header: 'Site', width: 0.36 }, { header: 'Size', width: 0.14, align: 'right' }, { header: 'Inverter', width: 0.2 }, { header: 'Commissioned', width: 0.14, align: 'right' }, { header: 'Built by', width: 0.16 }],
        d.sites.map(s => [s.name, `${s.kwp} kWp`, s.inverterBrand || '-', s.commissioningYear ? String(s.commissioningYear) : '-', s.builtByReservia ? 'Reservia' : 'Third party'])
      );
      w.heading(`2. Scope - ${d.tierLabel}`);
      w.para(d.scopeText);
      w.heading('3. Visit calendar and response times');
      w.bullets([
        `Inspection visits: ${d.visitsPerYear ?? '-'} a year, spread evenly over the year.`,
        `Cleanings: ${d.cleaningsPerYear ?? '-'} a year.`,
        d.responseHours ? `Response time: within ${d.responseHours} hours of a reported fault.` : 'Response time: next scheduled visit (remote monitoring alerts are reviewed on working days).',
      ]);
      w.heading('4. Exclusions');
      w.bullets(EXCLUSIONS);
      w.heading('5. Fee, escalation, term and payment');
      w.table([{ header: 'Item', width: 0.4 }, { header: 'Detail', width: 0.6 }], [
        ['Yearly fee (excl. VAT)', egpText(d.yearlyFee)],
        ['Price per kWp a year', egpText(d.pricePerKwpYear)],
        ['Contract value (yearly fee x term)', egpText(d.contractValue)],
        ['Yearly escalation', escalationText(d.escalationPct)],
        ['Payment', d.paymentTerms],
        ['Renewal', `Renewal terms are offered ${d.renewalReminderDays} days before expiry; the contract ends at the end of the term unless renewed in writing.`],
      ]);
      if (d.minimumFeeApplied) w.para('The minimum annual fee for this site applies.', { size: 8.5, italic: true, color: '#555' });
      w.para('This O&M fee is separate from, and never included in, any solar system (EPC) price.', { size: 8.5, italic: true, color: '#555' });
      w.signatures(d.settings.company);
      const range = doc.bufferedPageRange();
      for (let i = range.start; i < range.start + range.count; i++) {
        doc.switchToPage(i);
        frame(doc, { company: d.settings.company, mailbox: d.settings.senderMailbox, proposalNumber: d.dealNumber, pageNo: i + 1, draft, internal: false });
      }
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

module.exports = { omProposalData, renderOmProposalPdf };
