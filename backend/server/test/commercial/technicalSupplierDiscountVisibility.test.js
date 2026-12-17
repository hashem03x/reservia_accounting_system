const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  shapeRevisionForRole, projectTabAccess, assertPricingWriteAllowed, PROJECT_TAB_MATRIX,
  canViewSupplierDiscount, costBoqLine,
} = require('../../utils/commercial/dealEnginePermissions');
const { priceLines } = require('../../services/commercial/commercialPricingService');
const revisionService = require('../../services/commercial/revisionService');

// 17 Dec 2026 (MD): the Technical Engineer can SEE the supplier discount % applied to each BOQ line
// (next to the category addition % and discount % it already sees) and - second 17 Dec change -
// EDIT it per line (line pricing). Nothing else opens: no selling price, margin, GP, discount amount
// or list figures. Pure tests (no DB): the redaction runs on a plain revision object, and the write
// guards are probed before any database read (a 501-line request is refused for its size right
// AFTER the permission checks, so "too many lines" proves the permission gate was passed).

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

/** 501 supplier-discount changes: refused for their number ("Too many lines") only once every permission check has passed. */
const tooManySupplierDiscountChanges = () => Array.from({ length: 501 }, (_, i) => ({ component: `Line ${i}`, supplierDiscountPct: 0.1 }));

test('Technical may EDIT a BOQ line\'s supplier discount (line pricing) - the permission gate lets it through', async () => {
  assert.equal(projectTabAccess(['technical'], 'boqSupplierDiscount'), 'edit');
  assert.equal(projectTabAccess(['technical'], 'boqSelling'), 'hidden', 'still no selling access');
  await assert.rejects(
    () => revisionService.setLinePricing('000000000000000000000000', tooManySupplierDiscountChanges(), { roles: ['technical'] }),
    err => {
      assert.doesNotMatch(err.message, /supplier discount is for/);
      assert.match(err.message, /Too many lines/);
      return true;
    }
  );
  // The MD keeps the same right.
  await assert.rejects(
    () => revisionService.setLinePricing('000000000000000000000000', tooManySupplierDiscountChanges(), { roles: ['md'] }),
    /Too many lines/
  );
  // The revision-level override (pricingOverrides.supplierDiscountPct) stays refused for Technical -
  // the per-line edit is the supported path.
  assert.throws(() => assertPricingWriteAllowed(['technical'], { supplierDiscountPct: 0.1 }), /read-only for this role/);
});

test('roles without supplier-discount edit are still refused the write (Sales, BDM, S&C Director, Marketing, Procurement, Member)', async () => {
  // Sales, BDM and the S&C Director have boqMarkup edit, so they reach the supplier-discount check.
  for (const role of ['sales', 'bdm', 'commercial_director']) {
    await assert.rejects(
      () => revisionService.setLinePricing('000000000000000000000000', [{ component: 'PV Modules', supplierDiscountPct: 0.1 }], { roles: [role] }),
      /supplier discount is for the MD or the Technical Engineer/,
      role
    );
  }
  // Marketing / Procurement / Member fail the earlier boqMarkup check.
  for (const role of ['marketing', 'procurement', 'member']) {
    await assert.rejects(
      () => revisionService.setLinePricing('000000000000000000000000', [{ component: 'PV Modules', supplierDiscountPct: 0.1 }], { roles: [role] }),
      /category addition or discount is for/,
      role
    );
  }
});

test('every other role keeps exactly the supplier-discount access it had (boqSelling visibility) - only Technical changes', () => {
  assert.equal(PROJECT_TAB_MATRIX.boqSupplierDiscount.technical, 'edit');
  assert.equal(PROJECT_TAB_MATRIX.boqSupplierDiscount.md, 'edit');
  for (const [role, level] of Object.entries({ sales: 'view', bdm: 'view', commercial_director: 'view', marketing: 'view', procurement: 'hidden', member: 'hidden' })) {
    assert.equal(PROJECT_TAB_MATRIX.boqSupplierDiscount[role], level, role);
  }
  for (const role of Object.keys(PROJECT_TAB_MATRIX.boqSelling)) {
    const expected = role === 'technical' ? 'edit' : PROJECT_TAB_MATRIX.boqSelling[role];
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
