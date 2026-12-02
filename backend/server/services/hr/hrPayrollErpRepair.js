'use strict';

const mongoose = require('mongoose');
const ApiError = require('../../utils/apiError');
const ACC = require('../accounting/hrPayrollAccountingService');

// Repairs a payroll month that was ALREADY posted to the ERP before 2 Dec 2026's fix (its entry was
// dated the day it was posted and created no expenses) - IN PLACE, never a second posting:
//
//   - the existing payroll Journal Entry is kept: same _id, same number, same lines and amounts;
//     only its accounting date is set to the chosen post date (when one is given);
//   - one liability-type ERP Expense per liability line of that entry is created, linked to it and
//     dated like it (they post nothing of their own - the entry already recognizes them);
//   - the payroll run records the post date, the entry and the expenses.
//
// Everything runs in one transaction; a second run changes nothing (idempotent). Refuses - and
// changes nothing - when the month has no posting, more than one payroll entry, an unbalanced or
// reversed entry, a liability line it cannot assign, or an expense that disagrees with the entry.

const r2 = n => Math.round((n + Number.EPSILON) * 100) / 100;

/** Everything about the month's posting the repair needs, read-only. */
async function inspect(month, { session } = {}) {
  const db = mongoose.connection.db;
  const M = require('../../models/hr/hrModels'); // eslint-disable-line global-require
  const run = await M.HrPayrollRun.findOne({ month }).session(session || null).lean();
  if (!run) throw new ApiError(`There is no payroll run for ${month}.`, 404);
  if (!run.erp?.ok) throw new ApiError(`${month} has not been posted to the ERP - nothing to repair (post it from HR > ERP link).`, 409);
  const jeCol = db.collection('journalentries');
  const entries = await jeCol.find({ $or: [{ sourceType: ACC.SOURCE_TYPE, sourceId: ACC.sourceIdOf(month) }, { description: `HR Payroll - ${month}` }] }, { session }).toArray();
  if (entries.length !== 1) throw new ApiError(`Expected exactly one payroll journal entry for ${month}, found ${entries.length}${entries.length ? ` (#${entries.map(e => e.entryNumber).join(', #')})` : ''}. Nothing was changed.`, 409);
  const entry = entries[0];
  if (entry.accountingAction !== ACC.ACCOUNTING_ACTION || String(entry.sourceId) !== String(ACC.sourceIdOf(month))) throw new ApiError(`Journal entry #${entry.entryNumber} is not the automatic payroll posting of ${month}. Nothing was changed.`, 409);
  if (String(entry.entryNumber) !== String(run.erp.reference)) throw new ApiError(`The run says journal entry #${run.erp.reference}, the ledger has #${entry.entryNumber}. Nothing was changed.`, 409);
  if (entry.status !== 'posted' || entry.reversedBy || entry.reversedByEntry) throw new ApiError(`Journal entry #${entry.entryNumber} is ${entry.status}${entry.reversedByEntry ? ' and reversed' : ''}. Nothing was changed.`, 409);
  const debit = r2(entry.lines.reduce((s, l) => s + (l.debit || 0), 0));
  const credit = r2(entry.lines.reduce((s, l) => s + (l.credit || 0), 0));
  if (debit !== credit) throw new ApiError(`Journal entry #${entry.entryNumber} is not balanced (${debit} / ${credit}). Nothing was changed.`, 409);
  const accounts = await db.collection('chartofaccounts').find({ _id: { $in: entry.lines.map(l => l.account) } }, { session }).toArray();
  const accountsById = new Map(accounts.map(a => [String(a._id), a]));
  const { gl } = await require('./hrGlMapping').getGlobalGl({ session }); // eslint-disable-line global-require
  const items = ACC.liabilityAmountsFromEntry(entry, gl, accountsById);
  const liabilityCredits = r2(entry.lines.filter(l => accountsById.get(String(l.account))?.type === 'liability').reduce((s, l) => s + (l.credit || 0) - (l.debit || 0), 0));
  if (r2(items.reduce((s, i) => s + i.amount, 0)) !== liabilityCredits) throw new ApiError('The liability lines could not all be assigned to a payroll liability. Nothing was changed.', 409);
  const expenses = await db.collection('expenses').find({ $or: [{ journalEntry: entry._id }, { payrollMonth: month }] }, { session }).toArray();
  const others = await jeCol.countDocuments({ sourceType: ACC.SOURCE_TYPE, sourceId: ACC.sourceIdOf(month) }, { session });
  return { run, entry, debit, credit, items, gl, accountsById, expenses, payrollEntriesForMonth: others };
}

/**
 * Plans (dryRun) or applies the repair of `month`. `postDate` "YYYY-MM-DD" re-dates the entry and dates
 * the expenses; without it the entry keeps its date. Returns the plan / result with every record id.
 */
async function repairPayrollPosting(month, { postDate = null, dryRun = true, actor = 'System repair (repairHrPayrollErpPosting)', log = () => {} } = {}) {
  const pre = await inspect(month);
  const { entry, items, gl } = pre;
  const newDate = postDate ? ACC.parsePostDate(postDate) : entry.date;
  const redate = new Date(entry.date).getTime() !== newDate.getTime();
  const plan = await ACC.createPayrollLiabilityExpenses({ month, entry, items, gl, date: newDate, dryRun: true });
  const report = {
    month,
    journalEntry: { id: String(entry._id), number: entry.entryNumber, dateBefore: new Date(entry.date).toISOString(), dateAfter: newDate.toISOString(), redate, lines: entry.lines.length, debit: pre.debit, credit: pre.credit },
    liabilities: items.map(i => ({ key: i.key, label: i.label, account: `${pre.accountsById.get(String(i.account))?.code} ${pre.accountsById.get(String(i.account))?.name}`, amount: i.amount })),
    expensesExisting: plan.existing.map(x => ({ id: String(x._id), key: x.payrollKey, amount: x.amount })),
    expensesToCreate: plan.created.map(x => ({ key: x.payrollKey, reference: x.reference, amount: x.amount, liabilityAccount: String(x.liabilityAccount), expenseAccount: String(x.expenseAccount), category: x.category ? String(x.category) : null, date: x.date.toISOString() })),
    unrelatedExpensesOnEntry: pre.expenses.filter(x => !x.payrollMonth).map(x => String(x._id)),
    dryRun,
  };
  if (report.unrelatedExpensesOnEntry.length) throw new ApiError(`Expenses not created by the payroll are linked to entry #${entry.entryNumber}: ${report.unrelatedExpensesOnEntry.join(', ')}. Nothing was changed.`, 409);
  log(report);
  if (dryRun) return report;

  const M = require('../../models/hr/hrModels'); // eslint-disable-line global-require
  const auditService = require('../system/auditService'); // eslint-disable-line global-require
  const { assertPeriodsOpen } = require('../accounting/accountingPeriodService'); // eslint-disable-line global-require
  const session = await mongoose.startSession();
  let created = [];
  try {
    await session.withTransaction(async () => {
      const cur = await inspect(month, { session });
      if (String(cur.entry._id) !== String(entry._id)) throw new ApiError('The payroll entry changed while repairing. Nothing was changed.', 409);
      const jeCol = mongoose.connection.db.collection('journalentries');
      if (redate) {
        await assertPeriodsOpen([cur.entry.date, newDate], session);
        // Only the date - the lines, amounts, number and identity of the posted entry are untouched.
        const res = await jeCol.updateOne({ _id: entry._id, date: cur.entry.date, status: 'posted' }, { $set: { date: newDate, updatedAt: new Date() } }, { session });
        if (res.modifiedCount !== 1) throw new ApiError('The payroll entry could not be re-dated (it changed meanwhile). Nothing was changed.', 409);
        await auditService.record({ user: null, module: 'ERP', entity: 'JournalEntry', entityId: entry._id, entityLabel: `#${entry.entryNumber}`, action: 'journalEntry.payrollRepair.redate', before: { date: cur.entry.date }, after: { date: newDate }, reason: `Payroll ${month} posting repair: accounting date set to the payroll post date (${actor}).` }, { session });
      }
      const out = await ACC.createPayrollLiabilityExpenses({ month, entry: cur.entry, items: cur.items, gl: cur.gl, date: newDate, session });
      created = out.created;
      const expenseIds = [...out.existing, ...out.created].map(x => x._id);
      for (const x of out.created) {
        // eslint-disable-next-line no-await-in-loop
        await auditService.record({ user: null, module: 'ERP', entity: 'Expense', entityId: x._id, entityLabel: x.reference, action: 'expense.payrollRepair.create', before: null, after: { amount: x.amount, liabilityAccount: String(x.liabilityAccount), journalEntry: String(entry._id), payrollMonth: month, payrollKey: x.payrollKey }, reason: `Payroll ${month} posting repair (${actor}).` }, { session });
      }
      const erpSet = { 'erp.postDate': ACC.dateText(newDate), 'erp.journalEntry': entry._id, 'erp.expenses': expenseIds };
      const changed = redate || out.created.length || cur.run.erp.postDate !== ACC.dateText(newDate) || String(cur.run.erp.journalEntry || '') !== String(entry._id) || (cur.run.erp.expenses || []).length !== expenseIds.length;
      if (changed) {
        await M.HrPayrollRun.updateOne({ month }, { $set: { ...erpSet, 'erp.repairedAt': new Date(), 'erp.repairNote': `Repaired in place (${actor}): post date ${ACC.dateText(newDate)}, ${out.created.length} liability expense(s) created.` } }, { session });
        await M.HrAudit.create([{ table: 'payroll_runs', rowId: month, action: 'erp-repair', before: { postDate: cur.run.erp.postDate || null, entryDate: cur.entry.date, expenses: (cur.run.erp.expenses || []).map(String) }, after: { postDate: ACC.dateText(newDate), journalEntry: String(entry._id), entryNumber: entry.entryNumber, expenses: expenseIds.map(String) }, user: null, userName: actor, note: 'repairHrPayrollErpPosting' }], { session });
      }
    });
  } finally {
    await session.endSession();
  }

  // Verification, read back after the commit.
  const post = await inspect(month);
  const expenses = post.expenses.filter(x => x.payrollMonth === month);
  const verification = {
    sameEntry: String(post.entry._id) === String(entry._id) && post.entry.entryNumber === entry.entryNumber,
    linesUnchanged: post.entry.lines.length === entry.lines.length && post.entry.lines.every((l, i) => String(l.account) === String(entry.lines[i].account) && l.debit === entry.lines[i].debit && l.credit === entry.lines[i].credit),
    balanced: post.debit === post.credit,
    debit: post.debit,
    credit: post.credit,
    entryDate: new Date(post.entry.date).toISOString(),
    payrollEntriesForMonth: post.payrollEntriesForMonth,
    expenses: expenses.map(x => ({ id: String(x._id), key: x.payrollKey, amount: x.amount, date: x.date.toISOString(), journalEntry: String(x.journalEntry) })),
    expensesTotal: r2(expenses.reduce((s, x) => s + x.amount, 0)),
    liabilitiesTotal: r2(post.items.reduce((s, i) => s + i.amount, 0)),
    created: created.map(x => String(x._id)),
  };
  verification.ok = verification.sameEntry && verification.linesUnchanged && verification.balanced && verification.payrollEntriesForMonth === 1 && verification.expensesTotal === verification.liabilitiesTotal && expenses.every(x => String(x.journalEntry) === String(entry._id));
  return { ...report, dryRun: false, verification };
}

module.exports = { inspect, repairPayrollPosting };
