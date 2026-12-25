'use strict';

// Lighting and water heating revisions built from the real engines (spec 3.4 and 4.5 style inputs),
// with test prices only.
const { scopeSettings } = require('../../../utils/commercial/scopeDefaults');
const lighting = require('../../../services/commercial/lightingEngine');
const water = require('../../../services/commercial/waterHeatingEngine');
const { proposalSettings } = require('../../../services/commercial/dealEngineSettings');
const { buildProposalData } = require('../../../services/commercial/proposalService');

const REGION = { name: 'Cairo - 10th of Ramadan', distanceKm: 150, sun: { value: 3.4, entered: true } };

const LIGHT = { key: 'solar-light|acme|s56', brand: 'Acme', model: 'S56', attrs: { lumens: 5600, panelWp: 105, batteryWh: 256, batteryChemistry: 'LiFePO4', warrantyYears: 3, batteryWarrantyYears: 2 } };
const COLLECTOR = { key: 'collector|sunco|fp20', brand: 'Sunco', model: 'FP20', attrs: { collectorM2: 2, collectorType: 'flat plate', emptyWeightKg: 40 } };

/** Engine lines as the BOQ stores them: a made-up unit price on every line. */
const priced = (lines, extra = {}) =>
  lines.map((l, i) => {
    const qty = l.qty ?? 1;
    const unitPrice = l.byClient || l.zeroCostReason ? 0 : 100;
    return { ...l, ...extra, lineNo: i + 1, qty, unitPrice, total: qty * unitPrice, lineSellingTotal: qty * unitPrice * 1.6, source: 'auto', supplierName: 'Secret Supplier Co', internalNote: l.internalNote || 'quote of 12 Dec from the supplier' };
  });

const pricingOf = lines => {
  const cogs = lines.reduce((t, l) => t + l.total, 0);
  const netExclVat = Math.round(cogs / 0.62);
  return { pricingMethod: 'gp', cogs, netExclVat, vatPct: 0.14, vatAmt: netExclVat * 0.14, grossInclVat: netExclVat * 1.14, grossProfit: netExclVat - cogs, grossProfitPct: 0.38 };
};

const lightingInput = { areaType: 'internal_road', lengthM: 1000, widthM: 6, lightingClass: 'P3', poleSpacingM: 35, distanceKm: 150, lightKey: LIGHT.key };
const waterInput = { buildingType: 'Hotel', systemType: 'central', rooms: 100, distanceKm: 150, existingHeaterType: 'electric', tariffPrice: 2.5, tariffDate: '2026-12-01', tariffSource: 'Client electricity bill' };

function engineRevision(category, inputExtra = {}) {
  const isWater = category === 'Solar Water Heating';
  const engine = isWater ? water : lighting;
  const input = { ...(isWater ? waterInput : lightingInput), ...inputExtra };
  const out = engine.calculate(input, { settings: scopeSettings(null), light: LIGHT, unit: COLLECTOR, region: REGION });
  const boqLines = priced(out.lines);
  return {
    engine: out,
    revision: {
      revisionNumber: 1, engineeringMode: 'engineered', engineeringInput: input, engineeringResult: out.result,
      engineeringWarnings: out.warnings.map(w => ({ ...w, scopeKey: isWater ? 'water_heating' : 'lighting' })),
      boqLines, pricing: pricingOf(boqLines), stage1: {}, stage2: {}, md: {},
    },
  };
}

const items = new Map([[LIGHT.key, { key: LIGHT.key, category: 'Solar Light', attrs: LIGHT.attrs }]]);

const projectOf = (category, extra = {}) => ({ category, customer: { name: 'Nile Factory' }, region: REGION.name, country: 'Egypt', dealNumber: 'DEAL-2026-010', ...extra });

const dataOf = (project, revision, extra = {}) =>
  buildProposalData({ project, revision, proposalNumber: 'DEAL-2026-010-P01', issueDate: new Date('2026-12-20T09:00:00Z'), settings: proposalSettings(null), items, ...extra });

module.exports = { engineRevision, priced, pricingOf, projectOf, dataOf, items, LIGHT };
