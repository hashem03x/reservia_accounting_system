'use strict';

const ApiError = require('../../utils/apiError');
const CommercialRevision = require('../../models/commercial/commercialRevisionModel');
const { unpricedLines, classificationOf, inBase } = require('../../utils/commercial/boqLineRules');
const { priceLines, pricingLeversOf, markupMultiplier, grossProfitOf, withGrossProfit } = require('./commercialPricingService');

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
//   line GP           = selling - line cost (2 Dec 2026: the sales bonus and the engineering
//                       incentive are not deducted - commercialPricingService.js#grossProfitOf)

const r2 = n => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 100) / 100 : null);

function assertMdOnly(roles) {
  if (!(roles || []).includes('md')) throw new ApiError('The pricing breakdown is for the Managing Director (MD) only.', 403);
}

async function pricingBreakdown(revisionId, { roles }) {
  assertMdOnly(roles);
  const revision = await CommercialRevision.findById(revisionId).lean();
  if (!revision) throw new ApiError('Revision not found.', 404);
  const pricing = withGrossProfit(revision.pricing || {}) || {};
  // The revision's own levers and pricing method (a v12 revision keeps its pool method).
  const levers = pricingLeversOf(pricing);
  const lines = revision.boqLines || [];
  const priced = priceLines(lines, levers);

  const out = lines.map((l, i) => {
    const kind = classificationOf(l);
    const excluded = kind === 'excluded';
    // An optional line keeps the standard markup, not an adjusted one: its stored selling figures are the truth.
    const p = kind === 'optional' && typeof l.lineSellingTotal === 'number'
      ? { ...priced[i], lineSellingTotal: l.lineSellingTotal, markupAmt: l.lineSellingTotal - priced[i].finalLineTotal, belowCost: !!l.belowCost }
      : priced[i];
    const costed = typeof l.total === 'number' && Number.isFinite(l.total);
    const cmp = l.supplierComparison || null;
    const sells = costed && !excluded;
    const gp = sells ? grossProfitOf({ netExclVat: p.lineSellingTotal, cogs: p.cost }) : { grossProfit: null, grossProfitPct: null };
    return {
      lineNo: l.lineNo ?? null,
      component: l.component,
      classification: kind,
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
      // 4 Dec 2026 ("Supplier Discount & Net COGS Pricing"): lineCost is the NET cost (after the
      // supplier discount) - the same basis category addition, discount, markup and Final Line Total
      // already use below, so the row stays internally consistent. listCost (gross, pre-discount) is
      // broken out separately for transparency; the two are equal when there's no supplier discount.
      lineCost: costed ? r2(p.cost) : null,
      listCost: costed ? r2(p.listCost) : null,
      supplierDiscountPct: p.supplierDiscountPct ?? 0,
      supplierDiscountAmt: costed ? r2(p.supplierDiscountAmt) : null,
      markupAmt: sells ? r2(p.markupAmt) : null,
      categoryAdditionPct: p.categoryAdditionPct,
      categoryAdditionAmt: costed ? r2(p.categoryAdditionAmt) : null,
      discountPct: p.discountPct,
      discountAmt: costed ? r2(p.discountAmt) : null,
      finalLineTotal: costed ? r2(p.finalLineTotal) : null,
      sellingTotal: sells ? r2(p.lineSellingTotal) : null,
      grossProfit: sells ? r2(gp.grossProfit) : null,
      grossProfitPct: sells ? gp.grossProfitPct : null,
      belowCost: sells ? p.belowCost : false,
    };
  });

  const sumOf = (list, key) => r2(list.reduce((s, l) => s + (l[key] || 0), 0));
  // The totals reconcile to revision.pricing: included lines only. The others are shown beside them.
  const sum = key => sumOf(out.filter(inBase), key);
  const optional = out.filter(l => l.classification === 'optional');
  const excluded = out.filter(l => l.classification === 'excluded');
  return {
    revision: { id: String(revision._id), revisionNumber: revision.revisionNumber, status: revision.status, calculatedAt: revision.updatedAt || revision.createdAt },
    lines: out,
    totals: {
      lineCost: sum('lineCost'),
      listCost: sum('listCost'),
      supplierDiscountAmt: sum('supplierDiscountAmt'),
      markupAmt: sum('markupAmt'),
      categoryAdditionAmt: sum('categoryAdditionAmt'),
      discountAmt: sum('discountAmt'),
      finalLineTotal: sum('finalLineTotal'),
      sellingTotal: sum('sellingTotal'),
      grossProfit: sum('grossProfit'),
      // F-03: the same rule as approval and release - a 0 cost without a reason counts too.
      unpricedLines: unpricedLines(lines).map(l => l.component),
      ...(optional.length ? { optional: { lines: optional.length, lineCost: sumOf(optional, 'lineCost'), sellingTotal: sumOf(optional, 'sellingTotal'), grossProfit: sumOf(optional, 'grossProfit') } } : {}),
      ...(excluded.length ? { excluded: { lines: excluded.length, lineCost: sumOf(excluded, 'lineCost') } } : {}),
    },
    // The project summary (Config v13 order): COGS, GP, sales bonus, engineering incentive, overhead,
    // contingency, EBITDA, net, VAT, final, per kWp - as stored on the revision, GP and EBITDA under
    // the current definitions (withGrossProfit). The pricing method says which basis the bonus is on.
    project: {
      pricingMethod: pricing.pricingMethod || 'pool',
      markupMultiplier: (() => { try { return markupMultiplier(levers, levers.pricingMethod); } catch { return null; } })(),
      cogs: pricing.cogs ?? null,
      listCogs: pricing.listCogs ?? null,
      supplierDiscountPct: pricing.supplierDiscountPct ?? null, supplierDiscountAmt: pricing.supplierDiscountAmt ?? null,
      grossProfit: pricing.grossProfit ?? null, grossProfitPct: pricing.grossProfitPct ?? null,
      salesBonusPct: pricing.salesBonusPct ?? null, salesBonusAmt: pricing.salesBonusAmt ?? null,
      engineeringIncentivePct: pricing.engineeringIncentivePct ?? null, engineeringIncentiveAmt: pricing.engineeringIncentiveAmt ?? null,
      overheadPct: pricing.overheadPct ?? null, overheadAmt: pricing.overheadAmt ?? null,
      contingencyPct: pricing.contingencyPct ?? null, contingencyAmt: pricing.contingencyAmt ?? null,
      profitPct: pricing.profitPct ?? null, profitAmt: pricing.profitAmt ?? null,
      ebitda: pricing.ebitda ?? null, ebitdaPctOfGp: pricing.ebitdaPctOfGp ?? null, ebitdaPctOfNet: pricing.ebitdaPctOfNet ?? null,
      categoryAdditionPct: pricing.categoryAdditionPct ?? null, categoryAdditionAmt: pricing.categoryAdditionAmt ?? null,
      discountPct: pricing.discountPct ?? null, discountAmt: pricing.discountAmt ?? null,
      netExclVat: pricing.netExclVat ?? null,
      vatPct: pricing.vatPct ?? null, vatAmt: pricing.vatAmt ?? null,
      grossInclVat: pricing.grossInclVat ?? null,
      perKwpExclVat: pricing.perKwpExclVat ?? null, perKwpInclVat: pricing.perKwpInclVat ?? null, designKwp: pricing.designKwp ?? null,
    },
  };
}

module.exports = { pricingBreakdown, assertMdOnly };
