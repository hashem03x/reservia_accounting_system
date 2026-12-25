'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// DE-CR-CAT-01 Rev 03, F-03 to F-07 on the proposal and the BOQ export (T-17, T-19 to T-21). PV
// proposals with every line priced must print exactly what they printed before the change; the text in
// fixtures/pvProposalText.json was captured from the earlier code. Database tests: local only.

const sendEmailPath = require.resolve('../../utils/sendEmail');
require.cache[sendEmailPath] = { id: sendEmailPath, filename: sendEmailPath, loaded: true, exports: async () => {} };

const { pdfText, proposalData, KINDS, COMMON, INVERTER, line, pricingFor } = require('./fixtures/pvProposals');
const golden = require('./fixtures/pvProposalText.json');
const { OM_DEFAULTS } = require('../../utils/commercial/omPolicy');
const { scopeRows } = require('../../services/commercial/proposalPdf');
const proposalService = require('../../services/commercial/proposalService');

// What an issued proposal keeps (documentSnapshot), with its dates read back as getProposalPdf does.
const snapshotOf = data => {
  const s = JSON.parse(JSON.stringify(data));
  return { ...s, issueDate: new Date(s.issueDate), validUntil: new Date(s.validUntil) };
};

test('T-17: On-Grid, Off-Grid, Hybrid and option proposals with every line priced print the same text as before', async () => {
  for (const kind of KINDS) {
    for (const copy of ['customer', 'internal']) {
      assert.deepEqual(await pdfText(proposalData(kind, OM_DEFAULTS), copy), golden[kind][copy], `${kind} ${copy}`);
    }
  }
});

test('T-17: a proposal issued before the change re-renders as issued, zero lines included', async () => {
  for (const kind of KINDS) {
    const old = snapshotOf(proposalData(kind, OM_DEFAULTS));
    delete old.outputVersion;
    assert.deepEqual(await pdfText(old, 'internal'), golden[kind].internal, kind);
  }
  const old = snapshotOf(proposalData('On-Grid C&I', OM_DEFAULTS));
  delete old.outputVersion;
  old.boqLines.find(l => l.component === 'Transportation').qty = 0;
  assert.ok((await pdfText(old)).join(' | ').includes('| Transport | Delivery to site |'));
});

test('T-20 / F-04, F-05: no row for a quantity of 0, a blank quantity, a by-client or a hidden line', () => {
  const zero = (component, extra = {}) => ({ ...line(20, component, 'x', 1, 'lot', 100), qty: 0, total: 0, ...extra });
  const lines = [
    ...COMMON.filter(l => !['Installation', 'Transportation', 'DC Circuit Breaker', 'MC4 Connectors'].includes(l.component)), INVERTER,
    zero('Installation'), zero('Transportation'), zero('MC4 Connectors'), zero('DC Circuit Breaker'),
    { ...line(21, 'Crane', 'x', 1, 'day', 500), showToCustomer: false }, { ...line(22, 'Foundations', 'x', 1, 'lot', 0), byClient: true }, { ...zero('Spare'), qty: null, total: null },
  ];
  const rows = scopeRows(lines, {});
  const table = JSON.stringify(rows);
  assert.ok(!/Installation|Transport|Crane|Foundations|Spare|MC4/.test(table), table);
  assert.ok(rows.every(r => !/^0 /.test(r[2])), 'no "0 pcs" / "0 m" / "0 kWp"');
});

test('F-06: a typed line prints its customer description, never the old description, internal note or Manual tag', () => {
  const typed = { component: 'Surge protection (manual)', description: 'Quote of 12 Dec from ElSewedy', internalNote: 'ask for discount', unit: 'pcs', qty: 2, unitPrice: 5, total: 10, source: 'manual' };
  const generator = { ...typed, component: 'Backup (manual)', customerDescription: 'Standby generator, 20 kVA' };
  const rows = scopeRows([typed, generator], {});
  const table = JSON.stringify(rows);
  assert.ok(!/ElSewedy|discount|manual/i.test(table), table);
  assert.ok(table.includes('Standby generator, 20 kVA'));
  assert.equal(rows.find(r => r[0] === 'Protection')[1], 'Surge protection');
});

test('F-03: a blank cost or a 0 cost without a reason blocks and is named; a reason or quantity 0 does not', () => {
  const l = (component, extra) => ({ component, unit: 'pc', qty: 1, unitPrice: 5, total: 5, ...extra });
  const revision = { boqLines: [l('Ok'), l('Blank', { unitPrice: null, total: null }), l('Zero', { unitPrice: 0, total: 0 }), l('Shared', { unitPrice: 0, total: 0, zeroCostReason: 'Shared with PV' }), l('Unused', { qty: 0, unitPrice: null, total: null })] };
  const found = proposalService.unpricedProposalLines(revision);
  assert.deepEqual(found.map(f => [f.component, f.message]), [['Blank', '"Blank" has no price'], ['Zero', '"Zero" has a cost of 0 and no reason']]);
  assert.deepEqual(proposalService.unpricedProposalLines({ boqLines: [], omBuild: { years: 2, yearlyPrice: null } }).map(f => f.component), ['O&M yearly price']);
});

// ------------------------------------------------------------------ database

const DB_URI = process.env.TEST_DB_URI;
const maybeTest = DB_URI ? test : test.skip;
let User, CommercialProject, CommercialRevision, seq = 0;

before(async () => {
  if (!DB_URI) return;
  if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(DB_URI)) throw new Error(`Refusing to run against a non-local database: ${DB_URI}`);
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  User = require('../../models/userModel');
  CommercialProject = require('../../models/commercial/commercialProjectModel');
  CommercialRevision = require('../../models/commercial/commercialRevisionModel');
  await Promise.all([User.init(), CommercialProject.init(), CommercialRevision.init()]);
});
after(async () => {
  if (!DB_URI) return;
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

async function seed(category, revisionFields, projectFields = {}) {
  seq += 1;
  const customer = await User.create({ name: 'Nile Factory', email: `p${seq}.${Date.now()}@reservia.test`, password: 'x', type: 'online', role: 'operator' });
  const project = await CommercialProject.create({ projectCode: `TST-00090${seq}`, name: 'Proposal deal', customer: customer._id, country: 'Egypt', region: 'Cairo - 10th of Ramadan', category, dealNumber: `DEAL-2026-9${seq}0`, ...projectFields });
  const revision = await CommercialRevision.create({ project: project._id, revisionNumber: 1, isCurrent: true, ...revisionFields });
  return { project, revision };
}

const lightLine = (lineNo, section, component, extra = {}) => ({
  lineNo, section, component, customerDescription: component, unit: 'pc', qty: 47, unitPrice: 100, total: 4700, source: 'manual', internalNote: 'Quote from Secret Supplier', supplierName: 'Secret Supplier', brandModel: 'Acme S56', ...extra,
});
const basic = lines => ({ engineeringMode: 'basic', boqLines: lines, pricing: pricingFor(lines.map(l => ({ total: l.total || 0 }))) });

const textOfPreview = async id => {
  const seen = [];
  const PDFDocument = require('pdfkit');
  const orig = PDFDocument.prototype.text;
  PDFDocument.prototype.text = function (t, ...rest) { if (t != null) seen.push(String(t)); return orig.call(this, t, ...rest); };
  try {
    const { pdf } = await proposalService.previewProposal(id);
    assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
  } finally {
    PDFDocument.prototype.text = orig;
  }
  return seen.join(' | ');
};

const refused = rx => e => e.statusCode === 400 && rx.test(e.message);
const approved = { status: 'Approved' };
const released = { status: 'Calculated', releaseStatus: 'APPROVED FOR ISSUE', stage1: approved, stage2: approved };
const dcBreaker = over => ({ lineNo: 2, component: 'DC Circuit Breaker', unit: 'pcs', qty: 2, unitPrice: null, total: null, ...over });
async function seedPv(extra, revisionFields = {}) {
  const lines = [...COMMON.filter(l => l.component !== 'DC Circuit Breaker'), INVERTER, extra];
  return (await seed('On-Grid C&I', { status: 'Calculated', ...revisionFields, boqLines: lines, pricing: pricingFor(lines.filter(l => l.total)) })).revision;
}
const issue = async revision => {
  const user = await User.create({ name: 'MD', email: `md.${Date.now()}.${(seq += 1)}@reservia.test`, password: 'x', type: 'online', role: 'operator' });
  return proposalService.issueProposal(revision._id, { userId: user._id, commercialRole: 'md', releaseOverrideNote: 'Lines without a price source' });
};

maybeTest('a blank price stops the customer preview and the issue, released or not; the internal preview renders', async () => {
  const rx = /no price \(DC Circuit Breaker\)/;
  for (const fields of [{}, released]) {
    const revision = await seedPv(dcBreaker(), fields);
    await assert.rejects(proposalService.previewProposal(revision._id), refused(rx));
    await assert.rejects(issue(revision), refused(rx));
    assert.ok((await proposalService.previewProposal(revision._id, { copy: 'internal' })).pdf.length > 1000);
    assert.deepEqual((await proposalService.releaseCheck(revision._id)).unpricedLines.map(u => [u.component, u.status]), [['DC Circuit Breaker', 'price_needed']]);
  }
});

maybeTest('F-03 / T-26: a cost of 0 with no reason previews; it stops the issue unless the release already stands', async () => {
  const zero = dcBreaker({ unitPrice: 0, total: 0 });
  const open = await seedPv(zero);
  assert.ok((await textOfPreview(open._id)).includes('DRAFT, NOT FOR ISSUE'));
  await assert.rejects(issue(open), refused(/"DC Circuit Breaker" has a cost of 0 and no reason/));
  assert.equal((await proposalService.releaseCheck(open._id)).unpricedLines.length, 1);

  const live = await seedPv(zero, released);
  assert.ok((await issue(live)).pdfHash);
  assert.deepEqual((await proposalService.releaseCheck(live._id)).unpricedLines, []);
});

maybeTest('T-20: a line of quantity 0 never blocks the preview or the issue', async () => {
  const revision = await seedPv(dcBreaker({ qty: 0 }), released);
  await textOfPreview(revision._id);
  assert.ok((await issue(revision)).pdfHash);
});

maybeTest('an unfinished revision is refused with a clear message', async () => {
  const empty = await seed('Solar Water Heating', { engineeringMode: 'basic' });
  await assert.rejects(proposalService.previewProposal(empty.revision._id), refused(/no price yet/));
  await assert.rejects(proposalService.previewProposal(new mongoose.Types.ObjectId()), e => e.statusCode === 404);
  const good = await seed('Solar Lighting', basic([lightLine(1, 'lights', 'Solar light')]));
  await textOfPreview(good.revision._id);
  assert.equal((await proposalService.releaseCheck(good.revision._id)).budgetOffer, true);
});

maybeTest('release check: selling subtotals per scope, never cost or gross profit', async () => {
  const lines = [{ lineNo: 1, component: 'PV Modules', unit: 'pcs', qty: 1, unitPrice: 1, total: 1 }, lightLine(2, 'lights', 'Solar light', { scopeKey: 'lighting' })];
  const totals = (key, category, net) => ({ key, category, cogs: 50, netExclVat: net, vatAmt: 1, grossInclVat: net + 1, grossProfit: 9 });
  const { revision } = await seed('On-Grid C&I', { boqLines: lines, pricing: pricingFor(lines), scopeTotals: [totals('main', 'On-Grid C&I', 100), totals('lighting', 'Solar Lighting', 40)] });
  const check = await proposalService.releaseCheck(revision._id);
  assert.deepEqual(check.scopeTotals, [
    { key: 'main', category: 'On-Grid C&I', netExclVat: 100, vatAmt: 1, grossInclVat: 101 },
    { key: 'lighting', category: 'Solar Lighting', netExclVat: 40, vatAmt: 1, grossInclVat: 41 },
  ]);
  assert.equal(check.budgetOffer, false);
});

maybeTest('BOQ export: internal users see section, status and notes; the customer variant has no price, supplier or note', async () => {
  const boqExport = require('../../services/commercial/boqExportService');
  const { revision } = await seed('Solar Lighting', basic([lightLine(1, 'lights', 'Solar light'), lightLine(2, 'labour', 'Civil crew', { unit: 'person-day', unitPrice: null, total: null }), lightLine(3, 'poles', 'Hidden bracket', { showToCustomer: false })]));
  const internal = (await boqExport.buildCsv(revision._id, { roles: ['md'] })).buffer.toString('utf8');
  for (const t of ['Section', 'Status', 'Internal Note', 'Light equipment', 'Price needed', 'Priced', 'Quote from Secret Supplier']) assert.ok(internal.includes(t), t);

  const customer = (await boqExport.buildCsv(revision._id, { roles: ['md'], customer: true })).buffer.toString('utf8');
  assert.ok(customer.includes('Budget offer') && customer.includes('Solar light (47 pcs)') && customer.includes('Installation by our crew'));
  assert.ok(!/Secret|Quote|Hidden|Civil crew|person-day|100|4700|manual/i.test(customer), customer);
  const xlsx = await boqExport.buildXlsx(revision._id, { roles: ['md'], customer: true });
  assert.match(xlsx.fileName, /^Scope_/);
});

test('F-06: a typed line grouped with generated PV lines adds its customer text, never its old description', () => {
  const typed = { component: 'DC Cable spare (manual)', description: 'Bought from ElSewedy on credit', customerDescription: 'Spare DC cable', unit: 'm', qty: 20, unitPrice: 5, total: 100, source: 'manual' };
  const row = scopeRows([typed, ...COMMON], {}).find(r => r[0] === 'DC cabling');
  assert.equal(row[1], 'Solar DC cable 1x6 mm2, with MC4 connectors; Spare DC cable');
  assert.ok(!JSON.stringify(scopeRows([typed], {})).includes('ElSewedy'));
});

test('by-client lines of a PV proposal are named as not included; a by-client line of quantity 0 is not', async () => {
  const data = proposalData('Hybrid', OM_DEFAULTS);
  const byClient = (component, qty) => ({ ...line(30, component, 'x', 1, 'lot', 0), qty, byClient: true, customerDescription: component });
  data.boqLines = [...data.boqLines, byClient('Cable trench', 1), byClient('Crane hire', 0)];
  const text = (await pdfText(data)).join(' | ');
  assert.ok(text.includes('Not included, by the client: Cable trench.'));
  assert.ok(!text.includes('Crane hire'));
});
