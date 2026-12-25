'use strict';

// DE-CR-CAT-01 Rev 03, 3.7 / 4.8 - the yearly O&M from visits, labour, transport and reserves. Priced
// from the same rates as the BOQ, sold at the category's target GP, never below the minimum yearly fee.
const categoryRegistry = require('../../utils/commercial/categoryRegistry');
const { isSupplied } = require('../../utils/commercial/boqLineRules');
const { SCOPE_CATEGORY, applyContingency } = require('./scopeEngine');

const round2 = n => Math.round((n + Number.EPSILON) * 100) / 100;
const pct = v => `${Math.round(v * 1000) / 10}%`;
const sumOrNull = values => (values.length && values.every(v => v !== null) ? round2(values.reduce((s, v) => s + v, 0)) : null);

/**
 * `oms` = [{ scopeKey, om }] from the engines; `lines` = the BOQ; `lineEdits` carries a typed yearly
 * unit price ({ om: true }); `netOf(scopeKey)` = that scope's installation net.
 */
function buildOm({ oms, lines, lineEdits = [], netOf, category, scopes }) {
  if (!oms || !oms.length) return undefined;
  const out = { lines: [], tasks: [], visitsPerYear: oms[0].om.visitsPerYear, years: Math.max(...oms.map(o => o.om.years || 0)), repairHours: oms[0].om.repairHours, warnings: [] };
  const perScope = [];
  for (const { scopeKey, om } of oms) {
    const scopeCategory = scopeKey === 'main' ? category : SCOPE_CATEGORY[scopeKey];
    const def = categoryRegistry.get(scopeCategory);
    const taken = new Set(out.lines.map(l => l.component));
    const omLines = om.lines.map(l => {
      const line = { ...l };
      const typed = lineEdits.find(e => e.om && e.component === line.component && (e.scopeKey || 'main') === scopeKey);
      if (typed && typeof typed.unitPrice === 'number') {
        Object.assign(line, { unitPrice: typed.unitPrice, total: typeof line.qty === 'number' ? round2(line.qty * typed.unitPrice) : null, source: 'override', flag: null });
      }
      if (taken.has(line.component)) line.component = `${line.component} (${scopeKey.replace('_', ' ')})`;
      return line;
    });
    applyContingency(omLines, lines);
    for (const line of omLines) {
      delete line.contingency;
      delete line.placeholder;
    }
    out.lines.push(...omLines);
    out.tasks.push(...om.tasks);

    const supplied = omLines.filter(isSupplied);
    const unpriced = supplied.filter(l => typeof l.total !== 'number');
    const cost = unpriced.length ? null : round2(supplied.reduce((s, l) => s + l.total, 0));
    if (unpriced.length) out.warnings.push({ code: 'om_unpriced', message: `Yearly O&M has no price yet: ${unpriced.map(l => l.component).join(', ')}.` });
    let price = cost > 0 ? round2(cost / (1 - def.targetGpPct)) : null;
    if (price !== null && def.minYearlyOmFeeEgp) price = Math.max(price, def.minYearlyOmFeeEgp);
    perScope.push({ cost, price });

    const net = netOf(scopeKey);
    const range = scopes[def.boqTemplate === 'water_heating' ? 'waterHeating' : 'lighting'].om;
    const share = price !== null && net > 0 ? price / net : null;
    if (share !== null && (share < range.priceShareMin - 1e-9 || share > range.priceShareMax + 1e-9)) {
      out.warnings.push({ code: 'om_share', selling: true, message: `The yearly O&M price is ${pct(share)} of the installation price (usual range ${pct(range.priceShareMin)} to ${pct(range.priceShareMax)}).` });
    }
  }
  out.yearlyCost = sumOrNull(perScope.map(s => s.cost));
  out.yearlyPrice = sumOrNull(perScope.map(s => s.price));
  const net = sumOrNull(oms.map(o => netOf(o.scopeKey) ?? null));
  out.shareOfInstallation = out.yearlyPrice !== null && net > 0 ? Math.round((out.yearlyPrice / net) * 10000) / 10000 : null;
  return out;
}

module.exports = { buildOm };
