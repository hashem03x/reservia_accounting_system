const { test } = require('node:test');
const assert = require('node:assert/strict');
const PDFDocument = require('pdfkit');

// Deal Engine Change Request DE-CR-OPT-01 (14 Dec 2026), Part 1 section 6 - the proposal's option
// comparison table. Pure (no database): buildProposalData/renderProposalPdf take plain data, same
// technique as pricingV13.test.js's own PDF-text-capture test (monkey-patch PDFDocument#text).

const boqService = require('../../services/commercial/boqService');
const P = require('../../services/commercial/commercialPricingService');
const { proposalSettings } = require('../../services/commercial/dealEngineSettings');
const { buildProposalData } = require('../../services/commercial/proposalService');
const { renderProposalPdf } = require('../../services/commercial/proposalPdf');

const V13 = { overheadPct: 0.1, contingencyPct: 0.02, profitPct: 0.1, salesBonusPct: 0.08, engineeringIncentivePct: 0.02, categoryAdditionPct: 0, discountPct: 0, supplierDiscountPct: 0, pricingMethod: 'gp' };

function priceSimpleOption(key, name, isRecommended, cogs, kWp) {
  const lines = [{ component: 'PV Modules', description: 'x', qty: 10, unit: 'pcs', unitPrice: cogs / 10, total: cogs }];
  const priced = P.priceLines(lines, V13);
  const boqLines = lines.map((l, i) => ({ ...l, ...priced[i] }));
  const pricing = boqService.priceBoq({ boqTotal: cogs, kWp, vatPct: 0.14, levers: V13, lines: boqLines });
  // Feasibility deliberately omitted: the full feasibility section's rendering (section 4, pre-
  // existing, untouched by this change) needs many more fields than this comparison-table test
  // cares about; the comparison table degrades to "-" for generation/payback when feasibility is
  // absent (comparisonRow's optional chaining), which is exactly what this fixture exercises.
  return { key, name, isRecommended, category: 'On-Grid C&I', engineeringInput: { kWp }, engineeringResult: {}, boqLines, boqTotal: cogs, pricing, feasibility: null };
}

async function renderAndCapture(data, copy) {
  const seen = [];
  const orig = PDFDocument.prototype.text;
  PDFDocument.prototype.text = function (t, ...rest) { if (t != null) seen.push(String(t)); return orig.call(this, t, ...rest); };
  try {
    await renderProposalPdf(data, { copy });
  } finally {
    PDFDocument.prototype.text = orig;
  }
  return seen.join(' | ');
}

test('buildProposalData: a single-option (legacy) revision produces NO comparisonTable/options - byte-identical shape to before Options existed', () => {
  const option = priceSimpleOption('A', 'Essential', true, 100000, 50);
  const revision = { revisionNumber: 1, boqLines: option.boqLines, pricing: option.pricing, feasibility: option.feasibility, engineeringResult: {}, engineeringInput: option.engineeringInput, stage1: {}, stage2: {}, md: {} };
  const data = buildProposalData({ project: { category: 'On-Grid C&I', region: 'Cairo', country: 'Egypt', dealNumber: 'DEAL-1' }, revision, proposalNumber: 'P-1', issueDate: new Date(), settings: proposalSettings({}) });
  assert.equal(data.comparisonTable, undefined);
  assert.equal(data.options, undefined);
  assert.equal(data.pricing.netExclVat, option.pricing.netExclVat, 'the legacy mirror still carries the one option\'s pricing');
});

test('buildProposalData: a 3-option revision produces a comparisonTable (customer-safe) and an options array (full data)', () => {
  const a = priceSimpleOption('A', 'Essential', false, 100000, 50);
  const b = priceSimpleOption('B', 'Recommended', true, 150000, 70);
  const c = priceSimpleOption('C', 'Plus', false, 200000, 90);
  const revision = { revisionNumber: 1, options: [a, b, c], boqLines: a.boqLines, pricing: a.pricing, feasibility: a.feasibility, engineeringResult: {}, engineeringInput: a.engineeringInput, stage1: {}, stage2: {}, md: {} };
  const data = buildProposalData({ project: { category: 'On-Grid C&I', region: 'Cairo', country: 'Egypt', dealNumber: 'DEAL-2' }, revision, proposalNumber: 'P-2', issueDate: new Date(), settings: proposalSettings({}) });
  assert.equal(data.comparisonTable.length, 3);
  assert.deepEqual(data.comparisonTable.map(r => r.name), ['Essential', 'Recommended', 'Plus']);
  assert.equal(data.comparisonTable.find(r => r.name === 'Recommended').isRecommended, true);
  // Customer-safe row: no GP/EBITDA/unit-price fields at all (not even present as keys).
  for (const row of data.comparisonTable) {
    assert.equal('grossProfitPct' in row, false);
    assert.equal('ebitda' in row, false);
    assert.equal(row.netPrice, data.options.find(o => o.key === row.key).pricing.netExclVat);
  }
  // The legacy top-level mirror follows the RECOMMENDED option (B), not A.
  assert.equal(data.pricing.netExclVat, b.pricing.netExclVat, 'top-level mirror = Recommended option, for every reader that still reads data.pricing directly');
  assert.equal(data.title.startsWith('70 kWp'), true);
});

test('customer proposal: the comparison table shows capacity/price/payback and highlights Recommended, but no GP/EBITDA/COGS anywhere; internal copy shows GP% and EBITDA% per option', async () => {
  const a = priceSimpleOption('A', 'Essential', false, 100000, 50);
  const b = priceSimpleOption('B', 'Recommended', true, 150000, 70);
  const revision = { revisionNumber: 1, options: [a, b], boqLines: a.boqLines, pricing: a.pricing, feasibility: a.feasibility, engineeringResult: {}, engineeringInput: a.engineeringInput, stage1: {}, stage2: {}, md: {} };
  const data = buildProposalData({ project: { category: 'On-Grid C&I', region: 'Cairo', country: 'Egypt', dealNumber: 'DEAL-3' }, revision, proposalNumber: 'P-3', issueDate: new Date(), settings: proposalSettings({}) });

  const customer = await renderAndCapture(data, 'customer');
  assert.ok(customer.includes('Option comparison'), 'the comparison table section is present');
  assert.ok(customer.includes('Essential'), 'option A is named');
  assert.ok(customer.includes('Recommended (Recommended)') || customer.includes('Recommended'), 'option B is named');
  assert.ok(!customer.includes('Gross profit'), 'customer copy: no GP anywhere, including the comparison table');
  assert.ok(!customer.includes('EBITDA'), 'customer copy: no EBITDA anywhere');
  assert.ok(!customer.includes('COGS'), 'customer copy: no COGS anywhere');
  assert.ok(!customer.includes('Option comparison - internal'), 'the internal GP/EBITDA breakdown section never renders on the customer copy');

  const internal = await renderAndCapture(data, 'internal');
  assert.ok(internal.includes('Option comparison - internal'), 'internal copy gets the GP/EBITDA breakdown section');
  // Developer Note Rev 01: the column reads "GP %" (the note's wording); the per-option pricing stack still says "Gross profit".
  assert.ok(internal.includes('GP %'), 'internal copy: GP% column header present');
  assert.ok(internal.includes('EBITDA %'), 'internal copy: EBITDA% column header present');
});

// ------------------------------------------------------------------ Developer Note Rev 01, P1 (17 Dec 2026)

test('P1: every option ticked "Include in proposal" gets its own section with scope and price; an unticked one is left out; the comparison has price per kWp and warranty', async () => {
  const a = priceSimpleOption('A', 'Essential', false, 100000, 50);
  const b = priceSimpleOption('B', 'Recommended', true, 150000, 70);
  const c = { ...priceSimpleOption('C', 'Plus', false, 210000, 95), includeInProposal: false };
  const revision = { revisionNumber: 1, options: [a, b, c], boqLines: a.boqLines, pricing: a.pricing, feasibility: null, engineeringResult: {}, engineeringInput: a.engineeringInput, stage1: {}, stage2: {}, md: {} };
  const data = buildProposalData({ project: { category: 'On-Grid C&I', region: 'Cairo', country: 'Egypt', dealNumber: 'DEAL-4' }, revision, proposalNumber: 'P-4', issueDate: new Date(), settings: proposalSettings({}) });
  assert.deepEqual(data.comparisonTable.map(r => r.key), ['A', 'B'], 'C is not ticked for the proposal');
  assert.equal(data.comparisonTable[1].pricePerKwpExclVat, b.pricing.perKwpExclVat);
  assert.ok(data.comparisonTable.every(r => r.warrantyHeadline), 'the warranty column comes from the proposal settings');
  assert.ok(data.options.every(o => o.approvalTier && o.approvalTier.tier), 'each option carries its approval tier (internal copy)');

  const customer = await renderAndCapture(data, 'customer');
  assert.ok(customer.includes('Option A: Essential'), 'a section for option A');
  assert.ok(customer.includes('Option B: Recommended (Recommended)'), 'a section for option B, marked Recommended');
  assert.ok(!customer.includes('Option C'), 'the unticked option is not printed');
  assert.ok(customer.includes('A.2 Scope of supply and installation') && customer.includes('B.2 Scope of supply and installation'), 'scope per option');
  assert.ok(customer.includes('Price per kWp excl. VAT') && customer.includes('Warranty'), 'comparison columns');
  for (const t of ['Gross profit', 'EBITDA', 'COGS', 'Approval tier', 'GP %']) assert.ok(!customer.includes(t), `customer copy: no "${t}"`);

  const internal = await renderAndCapture(data, 'internal');
  assert.ok(internal.includes('Approval tier'), 'internal comparison has the approval tier per option');
  assert.ok(internal.includes('Internal: Option A (Essential) - BOQ with prices') && internal.includes('Internal: Option B (Recommended) - pricing stack'), 'internal BOQ and pricing stack per option');
});
