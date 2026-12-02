'use strict';

const mongoose = require('mongoose');
const ApiError = require('../../utils/apiError');
const { postAutomaticJournalEntry, deterministicSourceId } = require('./accountingEventService');

// Go-live Developer Pack F14: "Payroll does not reach the ERP... Post the closed HR month inside
// the platform to mapped ERP accounts and return the journal number to HR." Replaces the old
// hrPayrollService.js#postToErp external-HTTP call (a plain fetch to a configurable `cfg.erpUrl`
// with a custom payload shape and a static bearer token) - there was never a real receiver for
// that contract, so every post either failed outright or, worse, could have been silently
// "succeeded" against any endpoint that happened to answer 2xx with an id-like field, without ever
// creating a real accounting record. This posts a REAL JournalEntry in this same platform's own
// Chart of Accounts, through the same postAutomaticJournalEntry engine every other automatic
// posting (Purchase Orders, Sales Orders, Expenses, Fixed Assets) already uses - same idempotency
// guarantee (one entry per HR payroll month, safe to call again), same "never fabricate a missing
// account" guarantee (throws a clear, named error instead of guessing or skipping a line).
//
// services/hr/payrollEngine.js#erpJournal() builds the payload this consumes; each line carries
// its mapping `key` (cfg.gl). The mapping (HR > ERP link, services/hr/hrGlMapping.js) holds
// database references - {account: ChartOfAccount id, category: ExpenseCategory id} - chosen from
// the real records, so nothing here parses text or looks anything up by name or code. (Until
// 2 Dec 2026 the mapping was free text such as "5100 Salaries and wages", and the prototype's
// placeholder codes were never accounts of the platform's chart: "account 5100 was not found".)

/**
 * Posts (or returns the already-posted) JournalEntry for one HR payroll month's journal payload
 * ({lines: [{key, debit, credit, memo}], ...}) through the month's mapping `gl`. Idempotent per
 * month - calling this again for a month that was already posted returns the SAME entry rather
 * than creating a second one (the (sourceType, sourceId, accountingAction) guarantee).
 *
 * Every mapping the journal uses is checked against the live records BEFORE anything is written:
 * unmapped, still-legacy-text, deleted, inactive or wrong-type accounts and deleted/inactive
 * expense categories are all reported together, each by its mapping key, and nothing is posted.
 */
async function postHrPayrollJournal(month, payload, { session, gl } = {}) {
  if (!payload?.lines?.length) throw new ApiError('This payroll month has nothing to post - recompute it first.', 400);
  // eslint-disable-next-line global-require
  const { describeGl } = require('../hr/hrGlMapping');

  const run = async activeSession => {
    const mapping = new Map((await describeGl(gl, { session: activeSession })).map(d => [d.key, d]));
    const used = [...new Set(payload.lines.map(l => l.key))];
    const failures = [];
    const oldText = [];
    for (const key of used) {
      const d = mapping.get(key);
      if (!d) failures.push(`${key || '(no mapping key)'}: not a payroll mapping.`);
      else {
        // Keys still on the pre-reference text format are listed together (one clause, not ten).
        if (d.legacy && !d.account) oldText.push(`${key} "${d.legacy}"`);
        else if (d.accountError) failures.push(`${key} (${d.label}): ${d.accountError}`);
        if (d.categoryError) failures.push(`${key} (${d.label}): ${d.categoryError}`);
      }
    }
    if (oldText.length) failures.unshift(`Still the old text mapping, select the Chart of Accounts account for: ${oldText.join(', ')}.`);
    if (failures.length) {
      throw new ApiError(`ERP account mapping incomplete - ${failures.join(' ')} Fix it on HR > ERP link. Nothing was posted.`, 400);
    }

    const lines = payload.lines.map(line => {
      const d = mapping.get(line.key);
      return {
        account: new mongoose.Types.ObjectId(d.account.id),
        debit: line.debit || 0,
        credit: line.credit || 0,
        description: line.memo || undefined,
        ...(d.category ? { expenseCategory: new mongoose.Types.ObjectId(d.category.id) } : {}),
      };
    });

    return postAutomaticJournalEntry({
      accountingAction: 'HR_PAYROLL_POST',
      sourceType: 'HR_PAYROLL',
      sourceId: deterministicSourceId(`hr-payroll-${month}`),
      date: new Date(),
      description: `HR Payroll - ${month}`,
      lines,
      session: activeSession,
    });
  };

  // A caller already inside its own transaction passes `session` straight through (never opens a
  // second, nested one); otherwise this opens its own - posting a multi-line journal entry is
  // exactly the kind of multi-document write that must never partially apply.
  if (session) return run(session);
  const newSession = await mongoose.startSession();
  try {
    let entry;
    await newSession.withTransaction(async () => {
      entry = await run(newSession);
    });
    return entry;
  } finally {
    await newSession.endSession();
  }
}

module.exports = { postHrPayrollJournal };
