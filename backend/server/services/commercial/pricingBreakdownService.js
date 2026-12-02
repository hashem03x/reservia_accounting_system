'use strict';

const ApiError = require('../../utils/apiError');
const CommercialRevision = require('../../models/commercial/commercialRevisionModel');
const { priceLines, pickLevers } = require('./commercialPricingService');

// Deal Engine BOQ "Pricing" tab (2 Dec 2026) - the MD ONLY. The full pricing breakdown of a revision:
// per line the supplier offers, the selected supplier, unit cost, line cost, markup, category
// addition, discount, Final Line Total, selling total, gross profit and margin; and the whole
// project's pricing stack. Served by its own endpoint (GET /commercial/revisions/:id/pricing-breakdown),
// refused for every other role - including a platform administrator without an explicit Deal
// Engine `md` membership (routes/commercial/revisionRoute.js requireCommercialRole('md') + the
// check below). Nothing here is added to any other response.
//
// The per-line figures are recomputed from the stored lines with the SAME priceLines() the BOQ was
// priced with (commercialPricingService.js) and the revision's own stored levers, so they always
// match the BOQ tab, the price summary, the exports and the proposal:
//   category addition = line cost x addition %, discount = line cost x discount % (both before markup)
//   Final Line Total  = line cost + category addition - discount
//   markup            = line cost x (markup factor - 1)     (overhead, contingency, profit, bonus, incentive)
//   selling           = Final Line Total + markup
//   line GP           = selling - line cost - the line's share of the sales bonus and engineering
//                       incentive (the revision GP = net - COGS - bonus - incentive, summed per line)

const r2 = n => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 100) / 100 : null);

function assertMdOnly(roles) {
  if (!(roles || []).includes('md')) throw new ApiError('The pricing breakdown is for the Managing Director (MD) only.', 403);
}

async function pricingBreakdown(revisionId, { roles }) {
  assertMdOnly(roles);
  const revision = await CommercialRevision.findById(revisionId).lean();
  if (!revision) throw new ApiError('Revision not found.', 404);
  const pricing = revision.pricing || {};
  const levers = pickLevers(pricing);
  const pool = (levers.overheadPct || 0) + (levers.contingencyPct || 0) + (levers.profitPct || 0);
  const bonusShare = pool * ((levers.salesBonusPct || 0) + (levers.engineeringIncentivePct || 0));
  const lines = revision.boqLines || [];
  const priced = priceLines(lines, levers);

  const out = lines.map((l, i) => {
    const p = priced[i];
    const costed = typeof l.total === 'number' && Number.isFinite(l.total);
    const cmp = l.supplierComparison || null;
    const grossProfit = costed ? p.lineSellingTotal - p.cost - p.cost * bonusShare : null;
    return {
      lineNo: l.lineNo ?? null,
      component: l.component,
      description: l.description || '',
      unit: l.unit,
      qty: l.qty ?? null,
      supplierOffers: cmp && Array.isArray(cmp.offers)
        ? cmp.offers.map(o => ({ supplierCode: o.supplierCode, supplierName: o.supplierName || null, unitPrice: o.unitPrice, valid: !!o.valid, validUntil: o.validUntil || null, issues: o.issues || [] }))
        : [],
      bestSupplier: cmp && cmp.best ? { supplierCode: cmp.best.supplierCode, supplierName: cmp.best.supplierName || null, unitPrice: cmp.best.unitPrice } : null,
      selectedSupplier: l.supplierCode ? { supplierCode: l.supplierCode, supplierName: l.supplierName || null, status: cmp?.status || null } : null,
      priceSource: l.priceSource || null,
      unitCost: l.unitPrice ?? null,
      lineCost: costed ? r2(l.total) : null,
      markupAmt: costed ? r2(p.markupAmt) : null,
      categoryAdditionPct: p.categoryAdditionPct,
      categoryAdditionAmt: costed ? r2(p.categoryAdditionAmt) : null,
      discountPct: p.discountPct,
      discountAmt: costed ? r2(p.discountAmt) : null,
      finalLineTotal: costed ? r2(p.finalLineTotal) : null,
      sellingTotal: costed ? r2(p.lineSellingTotal) : null,
      grossProfit: costed ? r2(grossProfit) : null,
      grossProfitPct: costed && p.lineSellingTotal ? grossProfit / p.lineSellingTotal : null,
      belowCost: costed ? p.belowCost : false,
    };
  });

  const sum = key => r2(out.reduce((s, l) => s + (l[key] || 0), 0));
  return {
    revision: { id: String(revision._id), revisionNumber: revision.revisionNumber, status: revision.status, calculatedAt: revision.updatedAt || revision.createdAt },
    lines: out,
    totals: {
      lineCost: sum('lineCost'),
      markupAmt: sum('markupAmt'),
      categoryAdditionAmt: sum('categoryAdditionAmt'),
      discountAmt: sum('discountAmt'),
      finalLineTotal: sum('finalLineTotal'),
      sellingTotal: sum('sellingTotal'),
      grossProfit: sum('grossProfit'),
      unpricedLines: out.filter(l => l.lineCost == null).map(l => l.component),
    },
    // The project's whole stack, as stored on the revision (the same figures as the price summary).
    project: {
      cogs: pricing.cogs ?? null,
      overheadPct: pricing.overheadPct ?? null, overheadAmt: pricing.overheadAmt ?? null,
      contingencyPct: pricing.contingencyPct ?? null, contingencyAmt: pricing.contingencyAmt ?? null,
      profitPct: pricing.profitPct ?? null, profitAmt: pricing.profitAmt ?? null,
      poolAmt: pricing.poolAmt ?? null,
      salesBonusPct: pricing.salesBonusPct ?? null, salesBonusAmt: pricing.salesBonusAmt ?? null,
      engineeringIncentivePct: pricing.engineeringIncentivePct ?? null, engineeringIncentiveAmt: pricing.engineeringIncentiveAmt ?? null,
      basePrice: pricing.basePrice ?? null,
      categoryAdditionPct: pricing.categoryAdditionPct ?? null, categoryAdditionAmt: pricing.categoryAdditionAmt ?? null,
      discountPct: pricing.discountPct ?? null, discountAmt: pricing.discountAmt ?? null,
      finalLinesTotal: pricing.finalLinesTotal ?? (pricing.cogs != null ? pricing.cogs + (pricing.categoryAdditionAmt || 0) - (pricing.discountAmt || 0) : null),
      netExclVat: pricing.netExclVat ?? null,
      vatPct: pricing.vatPct ?? null, vatAmt: pricing.vatAmt ?? null,
      grossInclVat: pricing.grossInclVat ?? null,
      perKwpExclVat: pricing.perKwpExclVat ?? null, perKwpInclVat: pricing.perKwpInclVat ?? null, designKwp: pricing.designKwp ?? null,
      grossProfit: pricing.grossProfit ?? null, grossProfitPct: pricing.grossProfitPct ?? null,
      operatingProfit: pricing.operatingProfit ?? null, operatingProfitPct: pricing.operatingProfitPct ?? null,
    },
  };
}

module.exports = { pricingBreakdown, assertMdOnly };
