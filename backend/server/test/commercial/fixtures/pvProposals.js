'use strict';

// PV proposal inputs with every line priced and a quantity above 0 (DE-CR-CAT-01 T-17). Their printed
// text is recorded in pvProposalText.json, captured from the code as it was before the change request.
const PDFDocument = require('pdfkit');
const { proposalSettings } = require('../../../services/commercial/dealEngineSettings');
const { buildProposalData } = require('../../../services/commercial/proposalService');
const { renderProposalPdf } = require('../../../services/commercial/proposalPdf');

async function pdfText(data, copy = 'customer') {
  const seen = [];
  const orig = PDFDocument.prototype.text;
  PDFDocument.prototype.text = function (t, ...rest) {
    if (t != null) seen.push(String(t));
    return orig.call(this, t, ...rest);
  };
  try {
    await renderProposalPdf(data, { copy });
  } finally {
    PDFDocument.prototype.text = orig;
  }
  return seen;
}

const line = (lineNo, component, description, qty, unit, unitPrice) => ({ lineNo, component, description, qty, unit, unitPrice, total: qty * unitPrice, source: 'auto' });

const COMMON = [
  line(1, 'PV Modules', 'JA Solar 585 Wp mono', 103, 'pcs', 3900),
  line(2, 'Mounting Structure', 'Hangar Roof mounting', 60, 'kWp', 1800),
  line(3, 'DC Solar Cable', '1x6 mm2', 420, 'm', 45),
  line(4, 'MC4 Connectors', 'MC4 pair', 12, 'pair', 90),
  line(5, 'AC Cable', '3x35', 80, 'm', 900),
  line(6, 'AC Distribution Board', '80x60', 1, 'pcs', 20000),
  line(7, 'AC Circuit Breaker', '100 A MCCB', 1, 'pcs', 6000),
  line(8, 'DC Circuit Breaker', 'DC breaker', 4, 'pcs', 750),
  line(9, 'Cable Tray', 'HDG tray', 40, 'm', 300),
  line(10, 'Earthing', 'Earthing works - 100 EGP per design kWp', 60, 'kWp', 100),
  line(11, 'Accessories', 'Accessories', 60, 'kWp', 150),
  line(12, 'Installation', 'Installation - 900 EGP per kWp', 60, 'kWp', 900),
  line(13, 'Transportation', 'Transport', 60, 'kWp', 200),
  line(14, 'Travel and Personnel', 'Site travel', 1, 'lot', 8000),
];
const INVERTER = line(15, 'Solar Inverters', 'Huawei SUN2000-50KTL', 1, 'pcs', 180000);
const BATTERY = line(16, 'Battery Bank', 'LiFePO4 rack 5 kWh', 8, 'pcs', 60000);

const sum = lines => lines.reduce((t, l) => t + l.total, 0);
const pricingFor = lines => {
  const cogs = sum(lines);
  const netExclVat = Math.round(cogs * 1.25);
  return {
    pricingMethod: 'gp', cogs, netExclVat, vatPct: 0.14, vatAmt: netExclVat * 0.14, grossInclVat: netExclVat * 1.14, perKwpExclVat: netExclVat / 60.3, perKwpInclVat: (netExclVat * 1.14) / 60.3, designKwp: 60.3,
    grossProfit: netExclVat - cogs, grossProfitPct: (netExclVat - cogs) / netExclVat, salesBonusPct: 0.08, salesBonusAmt: 1000, engineeringIncentivePct: 0.02, engineeringIncentiveAmt: 250,
    overheadPct: 0.1, overheadAmt: 100, contingencyPct: 0.02, contingencyAmt: 20, ebitda: 5000, ebitdaPctOfNet: 0.1, ebitdaPctOfGp: 0.5, categoryAdditionPct: 0, categoryAdditionAmt: 0, discountPct: 0, discountAmt: 0,
  };
};

const scenario = (label, k) => ({
  label, paybackLabel: `${k} years`, paybackYears: k, year1GenerationKwh: 104000, lifetimeSavings: 21000000, irr: 0.27, npv: 4200000, year1Savings: 230000, simpleCostPerKwh: 0.9, discountedPaybackLabel: '6 years',
  inverterReplacement: { year: 12, costEgp: 180000 },
  years: Array.from({ length: 25 }, (_, i) => ({ n: i + 1, generationKwh: 104000 - i * 400, tariff: 2.2 + i * 0.1, savings: 230000 + i * 1000, cumulative: -3000000 + (i + 1) * 260000 })),
});
const feasibility = {
  headline: scenario('+10% per year', 4.3),
  sensitivities: [scenario('Flat tariff', 6.1)],
  annualConsumptionKwh: 155000,
  year1CoverageOfConsumption: 0.67,
  performance: { performanceRatio: 0.81, annualIrradiationKwhPerM2: 2140 },
  priceBasis: { capex: 3000000 },
  assumptions: { tariffEgpPerKwh: 2.2, yieldKwhPerKwp: 1734, yieldBasis: null, degradationPct: 0.005, discountRate: 0.2, tariffSource: 'bill', omIncludedInEpc: true },
};

const acCable = { sizingVersion: 2, protectionOk: true, parallelRuns: 2, cableSize: '3x35', phaseSizeMm2: 35 };
const engineering = {
  onGrid: { designKwp: 60.3, module: { pmaxW: 585, brand: 'JA Solar' }, inverter: { ratedKw: 50, model: 'SUN2000-50KTL', brand: 'Huawei' }, dcAcRatio: 1.21, acCable },
  offGrid: { designKwp: 60.3, module: { pmaxW: 585, brand: 'JA Solar' }, inverter: { ratedKw: 50, model: 'SUN2000-50KTL', brand: 'Huawei' }, dcAcRatio: 1.2, battery: { usableCapacityKwh: 36 } },
  hybrid: { designKwp: 60.3, module: { pmaxW: 585, brand: 'JA Solar' }, inverter: { ratedKw: 50, model: 'SUN2000-50KTL', brand: 'Huawei' }, dcAcRatio: 1.2, battery: { nameplateCapacityKwh: 40 } },
};

function option(key, name, isRecommended, er, lines, extra = {}) {
  return { key, name, isRecommended, includeInProposal: true, engineeringInput: { kWp: 60, structureType: 'Hangar Roof' }, engineeringResult: er, boqLines: lines, pricing: pricingFor(lines), feasibility, ...extra };
}

const approvals = { stage1: { status: 'Approved' }, stage2: { status: 'Approved' }, md: {} };

function revisions() {
  const onGrid = [...COMMON, INVERTER];
  const storage = [...COMMON, INVERTER, BATTERY];
  const single = (er, lines, extra) => ({ revisionNumber: 2, engineeringInput: { kWp: 60, structureType: 'Hangar Roof' }, engineeringResult: er, boqLines: lines, pricing: pricingFor(lines), feasibility, ...approvals, ...extra });
  const a = option('A', 'Essential', false, engineering.onGrid, onGrid);
  const b = option('B', 'Recommended', true, engineering.hybrid, storage);
  return {
    'On-Grid C&I': single(engineering.onGrid, onGrid, { omSection: { enabled: true, tier: 'standard', termYears: 3 } }),
    'Off-Grid': single(engineering.offGrid, storage),
    Hybrid: single(engineering.hybrid, storage),
    Options: { ...single(engineering.onGrid, onGrid), options: [a, b], optionSetActive: true },
  };
}

function proposalData(kind, omPolicy) {
  const category = kind === 'Options' ? 'On-Grid C&I' : kind;
  const project = { category, customer: { name: 'Delta Foods' }, region: 'Cairo - 10th of Ramadan', country: 'Egypt', dealNumber: 'DEAL-2026-001' };
  return buildProposalData({ project, revision: revisions()[kind], proposalNumber: 'DEAL-2026-001-P01', issueDate: new Date('2026-12-20T09:00:00Z'), settings: proposalSettings(null), omPolicy });
}

const KINDS = ['On-Grid C&I', 'Off-Grid', 'Hybrid', 'Options'];

module.exports = { pdfText, proposalData, revisions, KINDS, COMMON, INVERTER, BATTERY, line, pricingFor };
