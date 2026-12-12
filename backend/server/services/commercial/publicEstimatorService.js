const { calculateDeal } = require('./revisionService');
const { buildEngineeringInput } = require('../../utils/commercial/publicEstimatorInput');

// Public Project Estimator ("Estimate Your Solar Project", Reservia website) - Part 3/4 of the Deal
// Engine simulation initiative. Calls ONLY `revisionService.calculateDeal` (the exact same pure,
// side-effect-free function the MD Sandbox already calls - see its own header comment) and returns
// ONLY the strict allow-list below. Never imports projectCodeService, dealNumberService,
// approvalService, CommercialProject, CommercialRevision, Lead, or any model at all - there is
// nothing here to persist, so there is nothing to isolate by storage; the isolation is "this file
// never writes anywhere."
//
// `calculateDeal()`'s raw result carries COGS, list COGS, supplier discount amounts, overhead/
// contingency/profit amounts, sales bonus, engineering incentive, EBITDA, per-kWp margins, the
// markup multiplier and the pricing method (commercialPricingService.js#priceCommercialRevision) -
// none of that is customer information and NONE of it is forwarded. Raw BOQ lines likewise carry
// supplier codes/names and unit prices - only `component`/`description`/`qty`/`unit` are picked.

function round2(n) {
  return typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

/** component/description/qty/unit only - never unitPrice/total/supplierCode/supplierName/materialItemKey. */
function publicEquipmentSummary(boqLines) {
  return (boqLines || [])
    .filter(l => l.qty != null && l.component)
    .map(l => ({ component: l.component, description: l.description ? String(l.description).slice(0, 200) : null, qty: Math.round(l.qty * 100) / 100, unit: l.unit || null }));
}

/** Customer-facing savings/payback content only - never the `internalCostView` cost-side check (onGridFeasibility.js explicitly labels it "not the customer case"). */
function publicFeasibility(category, feasibility) {
  if (!feasibility) return null;
  if (category === 'On-Grid C&I') {
    return {
      type: 'on-grid',
      annualConsumptionKwh: feasibility.annualConsumptionKwh ?? null,
      yearlyGenerationCoveragePct: typeof feasibility.year1CoverageOfConsumption === 'number' ? round2(feasibility.year1CoverageOfConsumption * 100) : null,
      paybackYears: feasibility.headline?.paybackYears ?? null,
      paybackLabel: feasibility.headline?.paybackLabel ?? null,
      tariffEgpPerKwh: feasibility.assumptions?.tariffEgpPerKwh ?? null,
      yieldKwhPerKwp: feasibility.assumptions?.yieldKwhPerKwp ?? null,
    };
  }
  if (category === 'Hybrid') {
    return {
      type: 'hybrid',
      status: feasibility.status ?? null,
      paybackYears: feasibility.payback?.years ?? null,
      annualSavingsEgp: typeof feasibility.payback?.annualSavings === 'number' ? round2(feasibility.payback.annualSavings) : null,
    };
  }
  return null;
}

/** Off-Grid's diesel-vs-solar comparison - uses the customer's own full invoice (incl VAT) as capex, never the raw BOQ cost. */
function publicDieselComparison(dieselComparison) {
  if (!dieselComparison?.headline) return null;
  const h = dieselComparison.headline;
  return {
    paybackYears: typeof h.payback === 'number' ? round2(h.payback) : null,
    paybackLabel: h.written ?? null,
    twentyFiveYearNetSavingsEgp: typeof h.twentyFiveYearNetSavings === 'number' ? round2(h.twentyFiveYearNetSavings) : null,
  };
}

function toPublicEstimate(category, result) {
  const p = result.pricing || {};
  return {
    category,
    systemCapacityKwp: typeof p.designKwp === 'number' ? Math.round(p.designKwp * 100) / 100 : null,
    equipment: publicEquipmentSummary(result.boqLines),
    estimatedPriceExclVatEgp: round2(p.netExclVat),
    vatPct: typeof p.vatPct === 'number' ? p.vatPct : null,
    estimatedTotalPriceInclVatEgp: round2(p.grossInclVat),
    feasibility: publicFeasibility(category, result.feasibility),
    dieselComparison: publicDieselComparison(result.dieselComparison),
  };
}

/**
 * @param {{ category: string, governorate: string, customerInput: object }} request
 * @returns {Promise<object>} the public-safe estimate (see toPublicEstimate above)
 */
async function estimate({ category, governorate, customerInput }) {
  const { country, region, engineeringInput } = await buildEngineeringInput(category, customerInput, governorate);
  const result = await calculateDeal({ category, country, region, engineeringInput });
  return toPublicEstimate(category, result);
}

module.exports = { estimate, toPublicEstimate };
