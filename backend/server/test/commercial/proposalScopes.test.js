'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

// DE-CR-CAT-01 Rev 03, section 7 (PR-01 to PR-06, B-15): the lighting, water heating, budget offer and
// combined proposals. Pure: revisions built from the real engines with test prices.

const { pdfText, proposalData } = require('./fixtures/pvProposals');
const { engineRevision, priced, pricingOf, projectOf, dataOf, items } = require('./fixtures/scopeDeals');

// Section 7 "Never print", plus everything PR-04 keeps off a customer copy.
const NEVER = [/kwp/i, /kwh\s*\/\s*kwp/i, /performance ratio/i, /net metering/i, /export/i, /inverter warranty/i, /PV module/i, /inverter/i,
  /\bcost/i, /gross profit/i, /\bGP\b/, /supplier/i, /\bquote\b/i, /Secret/, /\(manual\)/i, /\bManual\b(?!.*training)/, /undefined/, /\bnull\b/, /NaN/, /person-day/i, /contingency/i];
const assertClean = text => NEVER.forEach(rx => assert.ok(!rx.test(text), `customer copy must not print ${rx}: ${text.match(rx) && text.slice(Math.max(0, text.search(rx) - 80), text.search(rx) + 80)}`));

const write = async (name, data) => {
  const dir = process.env.PDF_OUT;
  if (!dir) return;
  const { renderProposalPdf } = require('../../services/commercial/proposalPdf');
  fs.writeFileSync(path.join(dir, `${name}.pdf`), await renderProposalPdf(data, { copy: 'customer' }));
  fs.writeFileSync(path.join(dir, `${name}.txt`), (await pdfText(data)).join('\n'));
};

test('lighting proposal: title, headline, sections, figures without open warnings, warranty, unit price - no PV wording', async () => {
  const { revision, engine } = engineRevision('Solar Lighting');
  const data = dataOf(projectOf('Solar Lighting'), revision);
  const text = (await pdfText(data)).join(' | ');
  await write('lighting', data);
  assertClean(text);
  assert.equal(data.title, 'Solar lighting system, supply and installation');
  assert.equal(engine.result.quantity, 30);
  assert.ok(text.includes('30 solar lights, 5,600 lumens each'));
  for (const section of ['Lights', 'Poles and foundations', 'Installation and lifting', 'Delivery', 'Testing and handover']) assert.ok(text.includes(`| ${section} |`), section);
  assert.ok(text.includes('Price per light, excl. VAT'));
  assert.equal(data.scopes[0].unitPrice.value, Math.round((revision.pricing.netExclVat / 30) * 100) / 100);
  assert.ok(text.includes('Solar light - 3 years (manufacturer); Battery - 2 years (manufacturer)'));
  assert.ok(text.includes('Moving of buried services') && text.includes('Grid cabling') && text.includes('Agreed pole positions'));
  assert.ok(text.includes('Average light level | 8.96 lux'), 'calculated and no open warning');
  assert.ok(!text.includes('Nights of autonomy'), 'the 0.8 night warning is open');
  assert.ok(!text.includes('Budget offer'));
  assert.ok(!/remote monitoring/i.test(text), 'no monitoring line in the BOQ');
  assert.ok(text.includes('Warranty visits in the first year: 2.'));

  // A typed reason closes the warnings.
  revision.engineeringWarnings.forEach(w => (w.reason = 'Accepted by the engineer'));
  const closed = (await pdfText(dataOf(projectOf('Solar Lighting'), revision))).join(' | ');
  assert.ok(closed.includes('Nights of autonomy | 0.8'));
  assert.ok(closed.includes('Dimming profile'));
  assert.ok(!closed.includes('Accepted by the engineer'));
});

test('lighting proposal: client-side work is an exclusion; a sold O&M is the one statement, with no warranty visits line', async () => {
  const { revision } = engineRevision('Solar Lighting', { responsibilities: { foundations: 'client', civilWorks: 'client' } });
  revision.boqLines.filter(l => l.templateCode === 'LB-16').forEach(l => Object.assign(l, { byClient: true, unitPrice: 0, total: 0, customerDescription: 'Pole foundations' }));
  revision.omBuild = { years: 3, visitsPerYear: 4, repairHours: 72, yearlyPrice: 42000, yearlyCost: 26000 };
  const data = dataOf(projectOf('Solar Lighting'), revision);
  const text = (await pdfText(data)).join(' | ');
  assertClean(text);
  assert.ok(text.includes('Pole foundations (by the client)'));
  assert.ok(!data.scopes[0].rows.some(r => r[1].includes('Pole foundations')), 'not in the scope table');
  assert.ok(text.includes('Service visits a year | 4') && text.includes('within 72 hours') && text.includes('EGP 42,000'));
  assert.ok(!text.includes('26,000'), 'the O&M cost never prints');
  assert.ok(!text.includes('Warranty visits in the first year'));
  assert.ok(!/remote monitoring|included during the workmanship/i.test(text));
});

test('water heating proposal: collectors and storage headline, performance, savings only with a dated sourced tariff, warranty never invented', async () => {
  const { revision, engine } = engineRevision('Solar Water Heating');
  const data = dataOf(projectOf('Solar Water Heating'), revision);
  const text = (await pdfText(data)).join(' | ');
  await write('water-heating', data);
  assertClean(text);
  const r = engine.result;
  assert.ok(text.includes(`${r.collectorAreaM2.toLocaleString('en-US')} m² of collectors, ${r.tankLitres.toLocaleString('en-US')} litres of storage`), data.scopes[0].headline);
  assert.ok(text.includes('Solar fraction') && text.includes('Heat saved per year') && text.includes('litres at 60 °C'));
  assert.ok(text.includes('Price per m² of collector, excl. VAT'));
  assert.ok(text.includes('Client electricity bill') && text.includes('1 December 2026') && text.includes('EGP 2.5 per kWh'));
  assert.ok(text.includes("Tank - According to the manufacturer's warranty certificate; Collector - According to the manufacturer's warranty certificate"));
  for (const x of ['Roof strengthening', "Changes to the building's internal pipes", 'Fuel for the backup heater', 'Water treatment', 'Approval of the roof load check']) assert.ok(text.includes(x), x);
  assert.ok(!text.includes('modules and inverter'), 'payment wording without PV equipment');

  const noDate = engineRevision('Solar Water Heating', { tariffDate: '' });
  assert.ok(!(await pdfText(dataOf(projectOf('Solar Water Heating'), noDate.revision))).join(' | ').includes('Savings'));
});

// 5.5: a client quantity priced by hand, no engineering.
function basicLighting() {
  const rows = [
    ['lights', 'Solar light, all-in-one', 'pc', 47, 5000], ['poles', 'Steel pole, 8 m', 'pc', 47, 4000], ['poles', 'Foundation', 'pc', 47, 1500], ['poles', 'Anchor bolt set', 'set', 47, 300],
    ['labour', 'Installation labour', 'pc', 47, 500], ['transport', 'Transport', 'lot', 1, 17000], ['handover', 'Night test and handover', 'lot', 1, 5000],
  ];
  const boqLines = rows.map(([section, component, unit, qty, unitPrice], i) => ({
    lineNo: i + 1, section, component: `${component} (manual)`, description: 'Supplier quote 12 Dec, do not show', internalNote: 'Ask for 5% discount', customerDescription: i < 2 ? component : undefined,
    unit, qty, unitPrice, total: qty * unitPrice, source: 'manual',
  }));
  return { revisionNumber: 1, engineeringMode: 'basic', boqLines, pricing: pricingOf(boqLines), stage1: {}, stage2: {}, md: {} };
}

test('B-15 / T-12: a basic-mode offer says "budget offer" with the survey text on page 1, and nothing internal', async () => {
  const project = projectOf('Solar Lighting', { startedBasic: true, engineeringStatus: 'Not started' });
  const data = dataOf(project, basicLighting());
  const text = await pdfText(data);
  await write('budget-lighting', data);
  const all = text.join(' | ');
  assertClean(all);
  const firstScope = text.indexOf('Summary') >= 0 ? text.indexOf('Summary') : text.findIndex(t => / Summary$/.test(t));
  assert.ok(text.indexOf('Budget offer') > 0 && text.indexOf('Budget offer') < firstScope);
  assert.ok(all.includes('This offer is based on the quantities provided by the client. Final design, quantities and price are confirmed after a site survey.'));
  assert.ok(!/do not show|discount/i.test(all));
  assert.ok(all.includes('47 solar lights'));
  assert.ok(all.includes('Solar light, all-in-one (47 pcs)'));
  assert.ok(!data.scopes[0].performance.length);

  const complete = dataOf({ ...project, engineeringStatus: 'Complete' }, basicLighting());
  assert.equal(complete.budgetOffer, undefined);
});

test('budget offer for a PV category in basic mode keeps the PV layout', async () => {
  const boqLines = [{ lineNo: 1, component: 'PV Modules', customerDescription: 'PV modules 585 Wp', unit: 'pcs', qty: 10, unitPrice: 100, total: 1000, source: 'manual' }];
  const data = dataOf(projectOf('On-Grid C&I', { startedBasic: true }), { revisionNumber: 1, engineeringMode: 'basic', boqLines, pricing: pricingOf(boqLines), stage1: {}, stage2: {}, md: {} });
  const all = (await pdfText(data)).join(' | ');
  assert.ok(all.includes('Budget offer') && all.includes('PV modules 585 Wp'));
  assert.ok(!all.includes('Technical design'));
});

test('T-16: a lighting scope on a PV project - two subtotals and one grand total; PV figures from the PV part only', async () => {
  const pvData = proposalData('On-Grid C&I');
  const { revisions } = require('./fixtures/pvProposals');
  const pv = revisions()['On-Grid C&I'];
  const { revision: light } = engineRevision('Solar Lighting', { combinedWithPv: true });
  const lightLines = priced(light.boqLines.map(l => ({ ...l, internalNote: undefined })), { scopeKey: 'lighting' });
  const lightNet = pricingOf(lightLines).netExclVat;
  const mainNet = pv.pricing.netExclVat;
  const total = { ...pv.pricing, netExclVat: mainNet + lightNet, vatAmt: (mainNet + lightNet) * 0.14, grossInclVat: (mainNet + lightNet) * 1.14 };
  const scopeTotal = (key, category, net) => ({ key, category, cogs: 123456.78, netExclVat: net, vatAmt: net * 0.14, grossInclVat: net * 1.14, grossProfit: 1, grossProfitPct: 0.3 });
  const revision = {
    ...pv, omSection: undefined, boqLines: [...pv.boqLines, ...lightLines], pricing: total,
    extraScopes: [{ key: 'lighting', category: 'Solar Lighting', engineeringInput: light.engineeringInput, engineeringResult: light.engineeringResult }],
    scopeTotals: [scopeTotal('main', 'On-Grid C&I', mainNet), scopeTotal('lighting', 'Solar Lighting', lightNet)],
  };
  const data = dataOf(projectOf('On-Grid C&I'), revision);
  const text = await pdfText(data);
  await write('combined', data);
  const all = text.join(' | ');
  const n = v => Math.round(v).toLocaleString('en-US');
  assert.ok(all.includes(`Solar PV subtotal, excl. VAT | ${n(mainNet)}`) && all.includes(`Solar lighting subtotal, excl. VAT | ${n(lightNet)}`));
  assert.ok(all.includes(n(total.netExclVat)));
  assert.equal(data.engineering.designKwp, pvData.engineering.designKwp);
  assert.equal(data.feasibility, pv.feasibility);
  assert.equal(data.pricing.perKwpExclVat, pvData.pricing.perKwpExclVat);
  assert.match(data.title, /with solar lighting, supply and installation$/);
  assert.ok(all.includes('30 solar lights'));
  assert.ok(!all.includes('123456'), 'no scope cost');
  const pvTable = text.slice(text.indexOf('Solar PV system'), text.indexOf('Solar lighting')).join(' | ');
  assert.ok(!/Solar light /.test(pvTable), 'lighting lines stay out of the PV scope table');
});

test('options of a lighting project: the comparison shows size, price and unit price, no PV columns', async () => {
  const a = engineRevision('Solar Lighting').revision;
  const b = engineRevision('Solar Lighting', { poleSpacingM: 25 }).revision;
  const revision = { ...a, optionSetActive: true, options: [{ key: 'A', name: 'Essential', ...a }, { key: 'B', name: 'Recommended', isRecommended: true, ...b }] };
  const data = dataOf(projectOf('Solar Lighting'), revision);
  const all = (await pdfText(data)).join(' | ');
  assertClean(all);
  assert.ok(all.includes('Option comparison') && all.includes('Unit price excl. VAT'));
  assert.ok(!all.includes('Payback') && !all.includes('Capacity'));
  assert.ok(data.comparisonTable.every(r => r.size && r.unitPrice));
  assert.equal(items.size, 1);
});
