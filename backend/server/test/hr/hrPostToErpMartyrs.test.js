const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// HR "Post to ERP" with the Martyrs Fund (30 Nov 2026): 0.05% of gross wages is taken out of Net
// salaries payable and appears as its own row ("Martyrs Fund payable") in the month's journal, and
// the posted ERP journal entry carries the same row. Runs ONLY against a local MongoDB (127.0.0.1 /
// localhost, via TEST_DB_URI) - any other URI is refused, so it can never touch the real database.

const DB_URI = process.env.TEST_DB_URI || '';
const LOCAL = /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(DB_URI);
const maybeTest = LOCAL ? test : test.skip;

let JournalEntry, ChartOfAccount, User, M, hrCore, hrService, hrPayrollService;

before(async () => {
  if (!LOCAL) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  ChartOfAccount = require('../../models/accounting/chartOfAccountModel');
  JournalEntry = require('../../models/accounting/journalEntryModel');
  User = require('../../models/userModel');
  process.env.HR_PAY_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  M = require('../../models/hr/hrModels');
  hrCore = require('../../services/hr/hrCore');
  hrService = require('../../services/hr/hrService');
  hrPayrollService = require('../../services/hr/hrPayrollService');
  await Promise.all([ChartOfAccount.init(), JournalEntry.init(), User.init()]);
});

after(async () => {
  if (!LOCAL) return;
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

const r2 = n => Math.round(n * 100) / 100;

maybeTest('Post to ERP: 0.05% Martyrs Fund is taken from Salaries payable and posted as its own journal row', async () => {
  const md = await User.create({ name: 'Mona MD', email: `mona.${Date.now()}@reservia.test`, password: 'x', type: 'online', systemMemberships: [{ system: 'HR', role: 'md', isActive: true }] });
  const ctx = { user: md, role: 'md' };
  const month = hrCore.todayCairo().slice(0, 7);
  await hrService.loadExampleTeam(ctx);
  await M.HrPayrollRun.create({ month, status: 'approved', version: 1, log: [] });
  await ChartOfAccount.create([
    ['5100', 'Salaries and wages', 'expense'], ['5110', 'Allowances', 'expense'], ['5120', 'Overtime', 'expense'],
    ['5130', 'Site and travel allowances', 'expense'], ['5140', 'Travel reimbursements', 'expense'], ['5150', 'Social insurance, employer', 'expense'],
    ['2310', 'Social insurance payable', 'liability'], ['2320', 'Income tax payable', 'liability'], ['2330', 'Salaries payable', 'liability'], ['2340', 'Martyrs Fund payable', 'liability'],
  ].map(([code, name, type]) => ({ code, name, type })));
  // HR > ERP link: the mapping is database references to those accounts.
  await require('./glFixture').mapPayrollAccounts(month, { ctx });

  // Each employee: 0.05% of gross wages (fixed + overtime + commission + site + additions).
  const { rows } = await hrPayrollService.payRows(month);
  assert.ok(rows.length > 0);
  for (const r of rows) {
    const base = r.fixed + r.otPay + r.comm + r.site + r.addTx + r.addNo;
    assert.ok(Math.abs(r.martyrsBase - base) < 1e-6, `${r.code} base`);
    assert.ok(Math.abs(r.martyrsAmt - base * 0.0005) < 1e-6, `${r.code} 0.05% of ${base}`);
  }
  const levy = r2(rows.reduce((s, r) => s + r.martyrsAmt, 0));
  assert.ok(levy > 0);

  // The month's journal (the HR "Journal for month" table / CSV) has the row, and Salaries payable is net of it.
  const j = await hrPayrollService.journal(month, ctx);
  const martyrs = j.lines.find(l => l.memo === 'Martyrs Fund payable');
  assert.ok(martyrs, 'Martyrs Fund payable row present');
  assert.equal(martyrs.account, '2340 Martyrs Fund payable');
  assert.equal(martyrs.credit, levy);
  const net = j.lines.find(l => l.memo === 'Net salaries payable');
  const dr = j.lines.reduce((s, l) => s + l.debit, 0);
  const otherCredits = j.lines.filter(l => l !== net && l !== martyrs).reduce((s, l) => s + l.credit, 0);
  assert.equal(net.credit, r2(dr - otherCredits - levy), 'the levy is consumed from Net salaries payable');

  // Post to ERP: a real, balanced journal entry carrying the same row.
  const res = await hrPayrollService.postToErp(month, ctx);
  assert.equal(res.ok, true, res.error);
  const entry = await JournalEntry.findOne({ entryNumber: Number(res.reference) }).lean();
  assert.ok(entry);
  assert.equal(entry.totalDebit, entry.totalCredit);
  const martyrsAccount = await ChartOfAccount.findOne({ code: '2340' }).lean();
  const salariesPayable = await ChartOfAccount.findOne({ code: '2330' }).lean();
  const lineFor = acc => entry.lines.filter(l => String(l.account?._id || l.account) === String(acc._id)).reduce((s, l) => s + (l.credit || 0), 0);
  assert.equal(r2(lineFor(martyrsAccount)), levy, 'posted Martyrs Fund payable');
  assert.equal(r2(lineFor(salariesPayable)), net.credit, 'posted Salaries payable is net of the levy');
});
