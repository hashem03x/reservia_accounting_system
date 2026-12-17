const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  shapeRevisionForRole, projectTabAccess, assertPricingWriteAllowed, PROJECT_TAB_MATRIX,
  canViewSupplierDiscount, costBoqLine,
} = require('../../utils/commercial/dealEnginePermissions');
const { priceLines } = require('../../services/commercial/commercialPricingService');
const revisionService = require('../../services/commercial/revisionService');

// 17 Dec 2026 (MD): the Technical Engineer can SEE the supplier discount % applied to each BOQ line
// (next to the category addition % and discount % it already sees) - view only, nothing else opens.
// Pure tests (no DB): the redaction runs on a plain revision object, and the write guard refuses
// before any database read.

const LEVERS = { overheadPct: 0.34, contingencyPct: 0.02, profitPct: 0.1, salesBonusPct: 0.08, engineeringIncentivePct: 0.02, categoryAdditionPct: 0, discountPct: 0, supplierDiscountPct: 0.05, pricingMethod: 'gp' };

/** Two BOQ lines priced by the REAL per-line pricing (priceLines) - one with its own supplier discount override, one inheriting the configuration's 5%. */
function pricedRevision() {
  const lines = [
    { component: 'PV Modules', qty: 10, unitPrice: 1000, total: 10000, categoryAdditionPct: 0.1, discountPct: 0.02, supplierDiscountPct: 0.08, supplierDiscountSource: 'override' },
    { component: 'Inverter', qty: 1, unitPrice: 20000, total: 20000, categoryAdditionPct: 0.05, discountPct: 0 },
  ];
  const priced = priceLines(lines, LEVERS);
  const boqLines = lines.map((l, i) => ({
    ...l,
    supplierDiscountPct: priced[i].supplierDiscountPct,
    supplierDiscountSource: l.supplierDiscountSource ?? null,
    supplierDiscountAmt: priced[i].supplierDiscountAmt,
    listUnitPrice: l.unitPrice,
    listTotal: priced[i].listCost,
    netTotal: priced[i].cost,
    finalLineTotal: priced[i].finalLineTotal,
    unitSellingPrice: priced[i].unitSellingPrice,
    lineSellingTotal: priced[i].lineSellingTotal,
    lineMargin: priced[i].lineMargin,
    lineMarginPct: priced[i].lineMarginPct,
    belowCost: priced[i].belowCost,
  }));
  const pricing = { categoryAdditionPct: 0.1, discountPct: 0.02, supplierDiscountPct: 0.05, netExclVat: 99999, grossInclVat: 113998, grossProfitPct: 0.36, ebitdaPct: 0.2, overheadPct: 0.34, cogs: 28000 };
  return {
    _id: 'r1', revisionNumber: 1, boqLines, boqTotal: 30000, pricing,
    feasibility: { paybackYears: 4 }, pricingConfigApplied: { levers: LEVERS },
    options: [{ key: 'A', name: 'Essential', isRecommended: true, boqLines, pricing, feasibility: { paybackYears: 4 } }],
  };
}

test('the Technical Engineer sees the supplier discount % actually applied on every BOQ line (own override and inherited default)', () => {
  const out = shapeRevisionForRole(pricedRevision(), ['technical']);
  const [modules, inverter] = out.boqLines;
  assert.equal(modules.supplierDiscountPct, 0.08, 'the line override is the applied value');
  assert.equal(modules.supplierDiscountSource, 'override');
  assert.equal(inverter.supplierDiscountPct, 0.05, 'a line without its own value shows the configuration default it was priced with');
  assert.equal(inverter.supplierDiscountSource, null);
  // Same on each option (DE-CR-OPT-01 runs the identical redaction per option).
  assert.equal(out.options[0].boqLines[0].supplierDiscountPct, 0.08);
  assert.equal(out.options[0].boqLines[1].supplierDiscountPct, 0.05);
  // And the revision-level default, next to the category addition % and discount %.
  assert.deepEqual(out.pricing, { categoryAdditionPct: 0.1, discountPct: 0.02, supplierDiscountPct: 0.05 });
});

test('the Technical Engineer still sees Category Addition % and Discount %, and costs', () => {
  const out = shapeRevisionForRole(pricedRevision(), ['technical']);
  const l = out.boqLines[0];
  assert.equal(l.categoryAdditionPct, 0.1);
  assert.equal(l.discountPct, 0.02);
  assert.equal(l.unitPrice, 1000);
  assert.equal(typeof l.netTotal, 'number');
});

test('the Technical Engineer still gets NO selling price, margin, GP, EBITDA, feasibility, discount amount or list figures', () => {
  const out = shapeRevisionForRole(pricedRevision(), ['technical']);
  for (const l of [...out.boqLines, ...out.options[0].boqLines]) {
    for (const k of ['unitSellingPrice', 'lineSellingTotal', 'lineMargin', 'lineMarginPct', 'belowCost', 'supplierDiscountAmt', 'listUnitPrice', 'listTotal']) {
      assert.equal(k in l, false, `${l.component}: ${k} must stay hidden from Technical`);
    }
  }
  for (const p of [out.pricing, out.options[0].pricing]) {
    for (const k of ['netExclVat', 'grossInclVat', 'grossProfitPct', 'ebitdaPct', 'overheadPct', 'cogs']) assert.equal(k in p, false, `pricing.${k}`);
  }
  assert.equal(out.feasibility, undefined);
  assert.equal(out.pricingConfigApplied, undefined);
});

test('Technical may not WRITE a supplier discount - line pricing and pricing overrides both refuse', async () => {
  assert.equal(projectTabAccess(['technical'], 'boqSupplierDiscount'), 'view');
  assert.equal(projectTabAccess(['technical'], 'boqSelling'), 'hidden', 'the write gate (boqSelling edit) is unchanged');
  await assert.rejects(
    () => revisionService.setLinePricing('000000000000000000000000', [{ component: 'PV Modules', supplierDiscountPct: 0.1 }], { roles: ['technical'] }),
    /supplier discount is for the MD/
  );
  assert.throws(() => assertPricingWriteAllowed(['technical'], { supplierDiscountPct: 0.1 }), /read-only for this role/);
});

test('every other role keeps exactly the supplier-discount visibility it had (boqSelling) - only Technical changes', () => {
  for (const role of Object.keys(PROJECT_TAB_MATRIX.boqSelling)) {
    const expected = role === 'technical' ? 'view' : PROJECT_TAB_MATRIX.boqSelling[role];
    assert.equal(PROJECT_TAB_MATRIX.boqSupplierDiscount[role], expected, role);
  }
  // Selling roles keep everything (unchanged path).
  const md = shapeRevisionForRole(pricedRevision(), ['md']);
  assert.equal(md.boqLines[0].supplierDiscountAmt > 0, true);
  assert.equal(typeof md.boqLines[0].listTotal, 'number');
  assert.equal(typeof md.pricing.netExclVat, 'number');
  // No cost access: nothing about the supplier discount (unchanged).
  for (const role of ['procurement', 'member']) {
    const out = shapeRevisionForRole(pricedRevision(), [role]);
    for (const l of out.boqLines || []) assert.equal('supplierDiscountPct' in l, false, role);
    assert.equal(canViewSupplierDiscount([role]), false, role);
  }
  // costBoqLine without roles (any old caller) still strips every supplier-discount field.
  const bare = costBoqLine(pricedRevision().boqLines[0]);
  assert.equal('supplierDiscountPct' in bare, false);
});
