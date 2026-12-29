'use strict';

const { classificationOf, isOffered } = require('./boqLineRules');

const round2 = v => Math.round((v + Number.EPSILON) * 100) / 100;

/**
 * Selling totals of one option: the base price as stored, the optional lines at their own selling
 * price, and both together. The one place they are added up - screens, PDF and export read this.
 */
function offerTotals(option) {
  const p = option?.pricing || {};
  const lines = option?.boqLines || [];
  const vatPct = p.vatPct || 0;
  const amounts = net => {
    const vatAmt = round2(net * vatPct);
    return { netExclVat: net, vatAmt, grossInclVat: round2(net + vatAmt) };
  };
  const optional = amounts(round2(lines.filter(isOffered).reduce((s, l) => s + (l.lineSellingTotal || 0), 0)));
  const base = p.netExclVat == null ? null : { netExclVat: round2(p.netExclVat), vatAmt: round2(p.vatAmt), grossInclVat: round2(p.grossInclVat) };
  const sum = key => round2(base[key] + optional[key]);
  const count = c => lines.filter(l => classificationOf(l) === c).length;
  return {
    base,
    optional,
    withAllOptions: base && { netExclVat: sum('netExclVat'), vatAmt: sum('vatAmt'), grossInclVat: sum('grossInclVat') },
    counts: { included: count('included'), optional: count('optional'), excluded: count('excluded') },
  };
}

module.exports = { offerTotals };
