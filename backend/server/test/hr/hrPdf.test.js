'use strict';

// Payslip PDF rounding (hrPdf.js#slipRows): "Total earnings"/"Net pay" must be the SUM of the
// already-rounded (whole-EGP) line items printed above them, never a fresh rounding of the raw
// r.earn/r.net figure - otherwise the printed line items can foot to a different total than the
// printed total, exactly like the register PDF already avoids (registerTable sums the displayed
// cells). Pure - no database, no PDF rendering (slipRows only builds the row data, not the PDF).

const test = require('node:test');
const assert = require('node:assert/strict');
const { slipRows, taxableRows } = require('../../services/hr/hrPdf');

const cfg = { insEmp: 11, martyrsFundPct: 0, otDay: 1.35, otNight: 1.7, otFri: 2, otSat: 1.5, otHol: 3 };

function row(overrides = {}) {
  return Object.assign(
    {
      t: { emp: 30, late: 0 },
      basic: 1000.4,
      transport: 500.4,
      incentive: 0,
      other: 0,
      comm: 0,
      tgt: 0,
      otD: 0,
      otN: 0,
      otF: 0,
      otS: 0,
      otH: 0,
      hr: 0,
      absDed: 0,
      unpaidDays: 0,
      lateDed: 0,
      insBase: 1500.8,
      insEmp: 165.09,
      martyrsAmt: 0,
      tax: 0,
      // Deliberately the TRUE unrounded figures - a stale/independently-computed r.earn/r.net
      // must never be what gets printed; only the sum of the rows above it may be.
      earn: 1500.8,
      net: 1335.71,
    },
    overrides
  );
}

test('Total earnings is the sum of the already-rounded earnings line items, not a fresh rounding of r.earn', () => {
  const r = row();
  const rows = slipRows(r, '2026-09', cfg, {});
  // Basic 1000.4 -> 1000, Transport 500.4 -> 500 (each individually rounds down); their sum is
  // 1500, NOT round(1500.8) = 1501, which is what the old code printed.
  const basicLine = rows.find(x => x[0].startsWith('Basic'));
  const transportLine = rows.find(x => x[0] === 'Transportation allowance');
  assert.equal(basicLine[1], '1,000');
  assert.equal(transportLine[1], '500');
  const totalLine = rows.find(x => x[0] === 'Total earnings');
  assert.equal(totalLine[1], '1,500', 'total must foot to the sum of the printed lines, not round(r.earn)');
});

test('Net pay is (summed rounded earnings) - (summed rounded deductions), not a fresh rounding of r.net', () => {
  const r = row();
  const rows = slipRows(r, '2026-09', cfg, {});
  // Insurance 165.09 -> 165 (rounds down). Net = 1500 (earnings) - 165 (insurance) = 1335,
  // NOT round(1335.71) = 1336, which is what the old code printed.
  const insLine = rows.find(x => x[0].startsWith('Social insurance'));
  assert.equal(insLine[1], '-165');
  const netLine = rows.find(x => x[0] === 'Net pay (EGP)');
  assert.equal(netLine[1], '1,335', 'net pay must foot to earnings-sum minus deductions-sum, not round(r.net)');
});

test('every earnings and deduction component (adjustments, visits, overtime) is folded into the printed total/net, in whichever direction it applies', () => {
  const r = row({ incentive: 300, otD: 2, hr: 100 });
  const extras = {
    visits: [{ v: { date: '2026-09-05', city: 'Cairo' }, allow: 250, pd: 0, tr: 50 }],
    adjustments: [
      { type: 'add', label: 'Bonus', amount: 100.6, taxable: true },
      { type: 'ded', label: 'Advance recovery', amount: 75.4 },
    ],
  };
  const rows = slipRows(r, '2026-09', cfg, extras);
  // Earnings: 1000 (basic) + 500 (transport) + 300 (incentive) + overtime 100*2*1.35=270 (exact) +
  // visit 250 + visit transport 50 + bonus 100.6->101 = 2471.
  const total = rows.find(x => x[0] === 'Total earnings');
  assert.equal(total[1], '2,471');
  // Deductions: insurance 165 + advance recovery 75.4->75 = 240. Net = 2471 - 240 = 2231.
  const net = rows.find(x => x[0] === 'Net pay (EGP)');
  assert.equal(net[1], '2,231');
});

const labels = rows => rows.map(x => x[0]);

test('a part month shows the paid days the engine returned', () => {
  const r = row({ t: { emp: 12, late: 0 }, payDays: 11, partMonth: true });
  assert.ok(labels(slipRows(r, '2026-12', cfg, {})).includes('Basic gross salary (part month, 11 of 30 days)'));
  // partMonth decides, not the calendar: 30 paid days of a 31-day month is still a full month when the engine says so.
  const full = row({ t: { emp: 30, late: 0 }, payDays: 30, partMonth: false });
  assert.ok(labels(slipRows(full, '2026-12', cfg, {})).includes('Basic gross salary'));
  // Leaving on the 30th is a part month by date but is paid in full, so the label must not say '30 of 30 days'.
  const left30 = row({ t: { emp: 30, late: 0 }, payDays: 30, partMonth: true });
  assert.ok(labels(slipRows(left30, '2026-12', cfg, {})).includes('Basic gross salary'));
});

test('taxable pay lines list only nonzero parts, foot to their total and show the insurance deducted', () => {
  const r = row({
    siteTaxed: 6200,
    taxTrace: {
      method: 'prorated',
      periodTaxableEarnings: 43300,
      insuranceDeducted: 1650,
      components: { fixed: 37200, absence: -100, late: 0, overtime: 0, commission: 0, additions: 0, site: 6200, reimbursements: 0 },
    },
  });
  assert.deepEqual(taxableRows(r, { ...cfg, perDiemTaxable: false }), [
    ['Taxable pay this month', '', 'sec'],
    ['Fixed pay including fixed allowances', '37,200'],
    ['Absence', '-100'],
    ['Site allowance', '6,200'],
    ['Total taxable pay', '43,300', 'tot'],
    ['Insurance deducted for tax', '-1,650'],
  ]);
});

test('the visit line says the per diem is not taxed only when the allowance is', () => {
  const extras = { visits: [{ v: { date: '2026-12-22', city: 'Aswan', days: 3, nights: 3 }, allow: 6200, pd: 750 }] };
  const line = (r, c) => slipRows(r, '2026-12', c, extras).find(x => x[0].startsWith('Site visit'));
  const taxedCfg = { ...cfg, perDiemTaxable: false };
  assert.match(line(row({ siteTaxed: 6200 }), taxedCfg)[0], /allowance and untaxed per diem$/);
  assert.match(line(row({ siteTaxed: 0 }), taxedCfg)[0], /allowance and per diem$/);
  assert.equal(line(row({ siteTaxed: 6200 }), taxedCfg)[1], '6,950', 'the amount paid is unchanged');
});

test('a row frozen before the new fields renders as before', () => {
  const r = row({ t: { emp: 12, late: 0 }, taxTrace: { periodTaxableEarnings: 100, brackets: [] } });
  const extras = { visits: [{ v: { date: '2026-12-22', city: 'Aswan' }, allow: 100, pd: 250 }] };
  const names = labels(slipRows(r, '2026-12', { ...cfg, perDiemTaxable: false }, extras));
  assert.ok(names.includes('Basic gross salary (part month, 12 of 31 days)'));
  assert.ok(names.includes('Site visit 2026-12-22, Aswan (1 d, 0 n): allowance and per diem'));
  assert.deepEqual(taxableRows(r, cfg), []);
});
