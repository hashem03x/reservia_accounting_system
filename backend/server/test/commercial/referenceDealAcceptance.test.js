const { test } = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../../services/commercial/onGridEngine');
const catalog = require('../../services/commercial/catalogData/onGridCatalog');
const { applyManualOverrides, priceBoq, computeFeasibility } = require('../../services/commercial/boqService');
const { BRIEF_DEFAULT_LEVERS } = require('../../services/commercial/commercialPricingService');

// QA report section 8 acceptance, run through the REAL engine -> pricing -> feasibility chain.
// Inputs (ONG-000003): 80 kWp, Jinko JKM475M-7RL3, Huawei inverter auto-selected, hangar roof, 20 m AC
// cable at the 1,195 EGP/m reference override, Cairo - 10th of Ramadan, standard levers.
//
// Two scenarios:
//  1. Live Price Book data (R74 prices) - what a fresh project calculates today.
//  2. The reference workbook's BOQ lines (Deal Engine reference / brief section 8: materials
//     1,154,265, COGS 1,191,565) - reproduced by feeding the engine the reference's own price data
//     and the three lines whose RULE differs between R74 and the reference (tray, MC4, distribution
//     board - see the reconciliation table in the implementation report). The QA: "exactly 1,762,669
//     once the module and cable lines match the reference".

const JINKO = catalog.PV_MODULES.find(m => m.model === 'JKM475M-7RL3');
const BASE = { kWp: 80, inverterCandidates: catalog.GRID_INVERTERS, structureType: 'Hangar Roof', acLengthM: 20, acPricePerMOverride: 1195, country: 'Egypt', region: 'Cairo - 10th of Ramadan' };

function run(input, cat = catalog, overrides = {}) {
  const { boq, design } = engine.runOnGridDesign(input, cat);
  const lines = applyManualOverrides(boq.lines, overrides);
  const boqTotal = lines.reduce((s, l) => s + (l.total || 0), 0);
  const pricing = priceBoq({ boqTotal, kWp: boq.designKwp, vatPct: 0.14, levers: BRIEF_DEFAULT_LEVERS });
  const { feasibility } = computeFeasibility({ category: 'On-Grid C&I', engineeringInput: {}, pricing, boqTotal, kWp: boq.designKwp });
  return { lines, boqTotal, pricing, feasibility, design };
}

// 2 Dec 2026 (MD instruction): the category addition (19%) is now taken on COGS, before markup, so the
// standard-lever multiplier is net = COGS x (1.2431 markup + 0.19) = 1.4331 (it was 1.479290 when the
// addition was on the marked-up base) and GP 30.22% (net - COGS) (was 30.84%). Quantities and costs are unchanged.
test('acceptance (live R74 prices): 169 modules, price per kWp = net / 80, GP 30.22% (net - COGS), feasibility capex = final price incl VAT', () => {
  const r = run({ ...BASE, module: JINKO });
  const pv = r.lines.find(l => l.component === 'PV Modules');
  assert.equal(pv.qty, 169);
  assert.equal(r.pricing.designKwp, 80);
  assert.ok(Math.abs(r.pricing.perKwpExclVat - r.pricing.netExclVat / 80) < 1e-9);
  // 2 Dec 2026 (MD): gross profit = net - COGS (the sales bonus and the engineering incentive are no longer deducted): the reference deal 28.61% -> 30.22%; operating profit unchanged.
  assert.ok(Math.abs(r.pricing.grossProfitPct - 0.3022) < 0.0005, `GP ${r.pricing.grossProfitPct}`);
  assert.equal(r.feasibility.priceBasis.capex, r.pricing.grossInclVat);
  // Net = COGS x 1.4331 (the stack's fixed multiplier at standard levers: 1.2431 markup + 19% of COGS)
  assert.ok(Math.abs(r.pricing.netExclVat / r.boqTotal - 1.4331) < 1e-12);
});

// 2026 engineering review correction (see onGridEngine.test.js's cable-breaker coordination
// tests): this scenario's 100 kW inverter needs a 200 A breaker, which the Price Book's own AC
// cable table cannot protect at any size (largest is 3x95, 179 A x 0.8 derating = 143.2 A) - so
// sizeAcCable now correctly returns `cableSize: null` here instead of the reference document's
// own 3x50mm2/23,900 EGP figure, which carried the exact same undersized-cable defect the task
// asked to fix. The materials/COGS/net/perKwp/payback figures below are the reference brief
// section 8 numbers MINUS that one no-longer-priced AC Cable line (23,900 EGP) and its knock-on
// effect through the pricing/feasibility stack - every other line is untouched. If brief section 8
// is a contractually-cited document anywhere, its own AC cable figure should be re-reviewed by
// Engineering/Finance; this test was not re-derived from a corrected reference document, only from
// the corrected engine run.
test('acceptance (reference BOQ lines): materials 1,130,365, COGS 1,167,665 -> net 1,673,380.71, GP 30.22% (net - COGS), 20,917.26/kWp, payback 4.1002 y at 10% (category addition on COGS; AC Cable now unpriced - see comment above)', () => {
  const refModule = { ...JINKO, pricePerWatt: 4085 / 475 }; // reference Price Book: 4,085 EGP per module
  const refCatalog = { ...catalog, ACCESSORIES_RATE_EGP_PER_KWP: 150 }; // brief 3.1 / reference Rates: 150 EGP/kWp
  const r = run(
    { ...BASE, module: refModule, dcCableBrand: 'HIS', siteCosts: { crew: 4, days: 5 } }, // reference: HIS 4 mm2 at 51; crew 4 x 5 days personnel allowance
    refCatalog,
    {
      // Lines whose RULE differs between the R74 sheet and the reference build (not prices):
      'Cable Tray': { qty: 8, unitPrice: 397.5, notes: 'reference: ceil(kWp/10) rolls' },
      'MC4 Connectors': { qty: 85, unitPrice: 90, notes: 'reference: ceil(modules/2) pairs' },
      'AC Distribution Board': { qty: 1, unitPrice: 4400, notes: 'reference: board up to 80 kWp' },
    }
  );
  assert.equal(r.lines.find(l => l.component === 'AC Cable').total, null);
  assert.match(r.lines.find(l => l.component === 'AC Cable').flag, /NO CABLE IN THE PRICE BOOK PROTECTS A 200 A BREAKER/);
  const materials = r.lines.filter(l => !['Installation', 'Transportation', 'Travel & Accommodation', 'Site Personnel Allowance'].includes(l.component)).reduce((s, l) => s + (l.total || 0), 0);
  assert.equal(Math.round(materials), 1130365);
  assert.equal(Math.round(r.boqTotal), 1167665);
  assert.ok(Math.abs(r.pricing.netExclVat - 1673380.71) <= 0.01, `net ${r.pricing.netExclVat}`);
  assert.ok(Math.abs(r.pricing.perKwpExclVat - 20917.26) <= 0.01);
  // 2 Dec 2026 (MD): gross profit = net - COGS (the sales bonus and the engineering incentive are no longer deducted): the reference deal 28.61% -> 30.22%; operating profit unchanged.
  assert.ok(Math.abs(r.pricing.grossProfitPct - 0.3022) < 0.0001);
  assert.ok(Math.abs(r.feasibility.headline.paybackYears - 4.1002) < 0.0001, `payback ${r.feasibility.headline.paybackYears}`);
  assert.equal(r.lines.find(l => l.component === 'DC Solar Cable').total, 32640); // 640 m x 51
  assert.equal(r.lines.find(l => l.component === 'Site Personnel Allowance').total, 6000);
  assert.equal(r.lines.find(l => l.component === 'Travel & Accommodation'), undefined, 'Greater Cairo has no travel, hotel or per diem (brief 3.2)');
});

test('site costs outside Greater Cairo: fares + ceil(crew/2) x days hotel nights + per diem, plus personnel (brief 3.2)', () => {
  const s = engine.computeSiteCosts({ region: 'Minya - Sohag - Assiut', crew: 4, days: 5 });
  assert.equal(s.fares, 4800);
  assert.equal(s.roomNights, 10);
  assert.equal(s.hotels, 18000);
  assert.equal(s.perDiem, 5000);
  assert.equal(s.travel, 27800);
  assert.equal(s.personnel, 6000);
  assert.equal(engine.computeSiteCosts({ region: 'Minya - Sohag - Assiut' }).travel, 0, 'no crew/days entered -> no site-cost lines (unchanged pricing)');
});

test('a region outside the Rates matrix is refused, never priced at zero', () => {
  assert.throws(() => run({ ...BASE, module: JINKO, region: 'Cairo' }), /not in the installation Rates matrix/);
});
