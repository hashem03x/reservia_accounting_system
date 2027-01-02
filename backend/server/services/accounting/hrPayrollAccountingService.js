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
// the real records, so nothing here parses text or looks anything up by name or code.
//
// 2 Dec 2026 (payroll ERP posting fix):
//   - the entry is dated with the POST DATE the user chooses ("YYYY-MM-DD"), never today;
//   - what the entry leaves on each mapped payable account (social insurance, income tax, Martyrs
//     Fund, net salaries payable; adjustments chosen on that account included) also becomes one
//     liability-type ERP Expense, linked to this entry - the entry already recognizes it, so the
//     expense posts nothing of its own; it is paid later through Expenses > Add payment (Dr that
//     liability account / Cr cash), like every liability expense.

const ACCOUNTING_ACTION = 'HR_PAYROLL_POST';
const SOURCE_TYPE = 'HR_PAYROLL';
const sourceIdOf = month => deterministicSourceId(`hr-payroll-${month}`);

/** The liability mapping keys that become ERP Expenses, in journal order, with their labels. */
const LIABILITY_EXPENSE_KEYS = [
  { key: 'insPay', label: 'Social insurance payable', expenseKey: 'insEr' },
  { key: 'taxPay', label: 'Income tax payable', expenseKey: 'sal' },
  { key: 'martyrsPay', label: 'Martyrs Fund payable', expenseKey: 'sal' },
  { key: 'net', label: 'Net salaries payable', expenseKey: 'sal' },
];

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * "YYYY-MM-DD" -> the accounting Date (UTC midnight of that calendar day - the convention every other
 * ERP date uses, shown as the same day in Cairo). Required: posting never falls back to today.
 */
function parsePostDate(value) {
  const m = DATE_RE.exec(String(value || '').trim());
  if (!m) throw new ApiError('Choose the post date (the accounting date of the payroll journal entry).', 400);
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) throw new ApiError(`${value} is not a valid date.`, 400);
  return d;
}
const dateText = d => new Date(d).toISOString().slice(0, 10);

/** The posted payroll entry of a month, or null - the one-entry-per-month key. */
function findPayrollEntry(month, { session } = {}) {
  // eslint-disable-next-line global-require
  const JournalEntry = require('../../models/accounting/journalEntryModel');
  return JournalEntry.findOne({ sourceType: SOURCE_TYPE, sourceId: sourceIdOf(month), accountingAction: ACCOUNTING_ACTION }).session(session || null);
}

/** Checks every mapping the journal uses against the live records; throws one clear error listing them all. */
async function assertMappingUsable(payload, gl, session) {
  // eslint-disable-next-line global-require
  const { describeGl, describeAdjustmentAccounts, carriesCategory } = require('../hr/hrGlMapping');
  const chosen = await describeAdjustmentAccounts(payload.lines.filter(l => l.accountId).map(l => l.accountId), { session, gl });
  const mapping = new Map((await describeGl(gl, { session })).map(d => [d.key, d]));
  const used = [...new Set(payload.lines.map(l => l.key))];
  // A key whose every line carries its own account (chosen on the adjustment) needs no mapped account.
  const needsAccount = new Set(payload.lines.filter(l => !l.accountId).map(l => l.key));
  // A mapped category is checked only where a line will carry it (a chosen account: its own key's).
  const needsCategory = new Set(payload.lines.filter(l => !l.accountId || carriesCategory(chosen.get(String(l.accountId)).account)).map(l => l.accountKey || l.key));
  const failures = [];
  const oldText = [];
  for (const key of new Set([...used, ...needsCategory])) {
    const d = mapping.get(key);
    if (!d) failures.push(`${key || '(no mapping key)'}: not a payroll mapping.`);
    else {
      // Keys still on the pre-reference text format are listed together (one clause, not ten).
      if (!needsAccount.has(key)) { /* nothing posts through this mapping's account */ }
      else if (d.legacy && !d.account) oldText.push(`${key} "${d.legacy}"`);
      else if (d.accountError) failures.push(`${key} (${d.label}): ${d.accountError}`);
      if (needsCategory.has(key) && d.categoryError) failures.push(`${key} (${d.label}): ${d.categoryError}`);
    }
  }
  if (oldText.length) failures.unshift(`Still the old text mapping, select the Chart of Accounts account for: ${oldText.join(', ')}.`);
  if (failures.length) {
    throw new ApiError(`ERP account mapping incomplete - ${failures.join(' ')} Fix it on HR > ERP link. Nothing was posted.`, 400);
  }
  // Never replaced by the mapped account: an adjustment account that can not be used stops the posting.
  const refused = [...chosen.values()].map(x => x.error).filter(Boolean);
  if (refused.length) {
    throw new ApiError(`${refused.join(' ')} Make the account usable again, or choose another one for the adjustment (approved month: send it back to HR; closed month: the MD reopens it). Nothing was posted.`, 400);
  }
  // Adjustments chosen on a payable's account can not take it below nothing: there is no negative expense.
  const below = payableAmounts(payload, gl).filter(x => x.chosen < 0 && x.amount < 0)
    .map(x => `${x.label}: payroll puts ${x.payroll} on its account and the adjustments chosen on it take ${-x.chosen}.`);
  if (below.length) {
    throw new ApiError(`${below.join(' ')} Choose another account for the adjustment, or lower it. Nothing was posted.`, 400);
  }
  return { mapping, chosen };
}

/**
 * The payable key a line on a chosen account counts for: the one mapped to that account (several: the
 * line's accountKey if it is one of them, else the first), or none.
 */
function payableOfChosen(line, gl) {
  const keys = LIABILITY_EXPENSE_KEYS.map(s => s.key).filter(k => gl[k]?.account && String(gl[k].account) === String(line.accountId));
  return keys.includes(line.accountKey) ? line.accountKey : keys[0];
}

/** Per liability key: the payroll's own amount, the chosen-account lines on its account, and their sum. */
function payableAmounts(payload, gl) {
  const owed = lines => round2(lines.reduce((t, l) => t + (l.credit || 0) - (l.debit || 0), 0));
  return LIABILITY_EXPENSE_KEYS.map(s => {
    const payroll = owed(payload.lines.filter(l => !l.accountId && l.key === s.key));
    const chosen = owed(payload.lines.filter(l => l.accountId && payableOfChosen(l, gl) === s.key));
    return { ...s, account: gl[s.key]?.account || null, payroll, chosen, amount: round2(payroll + chosen) };
  });
}

/** Liability amounts per key from a journal payload (lines carry their mapping key). */
function liabilityAmountsFromPayload(payload, gl) {
  return payableAmounts(payload, gl).filter(x => x.amount > 0);
}

/**
 * Liability amounts per key from an ALREADY-POSTED entry (its lines carry no key): each credit line on
 * a mapped liability account. Refuses when two liability keys share one account (the lines could not
 * be told apart) or a credit line on a liability account matches no mapping.
 */
function liabilityAmountsFromEntry(entry, gl, accountsById) {
  const byAccount = new Map();
  for (const s of LIABILITY_EXPENSE_KEYS) {
    const acc = gl[s.key]?.account;
    if (!acc) continue;
    if (byAccount.has(String(acc))) throw new ApiError(`${s.key} and ${byAccount.get(String(acc)).key} are mapped to the same account, so the entry's lines cannot be assigned. Nothing was changed.`, 409);
    byAccount.set(String(acc), s);
  }
  const sums = new Map();
  for (const line of entry.lines) {
    const id = String(line.account?._id || line.account);
    const acc = accountsById.get(id);
    if (!acc || acc.type !== 'liability') continue;
    const s = byAccount.get(id);
    if (!s) throw new ApiError(`Journal entry #${entry.entryNumber}: liability account ${acc.code} ${acc.name} is not one of the mapped payroll liabilities. Nothing was changed.`, 409);
    sums.set(s.key, round2((sums.get(s.key) || 0) + (line.credit || 0) - (line.debit || 0)));
  }
  return LIABILITY_EXPENSE_KEYS.filter(s => (sums.get(s.key) || 0) > 0).map(s => ({ ...s, account: gl[s.key].account, amount: sums.get(s.key) }));
}

function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * The expense account and category a payroll liability expense is recorded under: the mapping of its
 * expense side (Salaries and wages; employer insurance for social insurance), else the entry's first
 * debit account. Every liability expense of a payroll month is linked to that month's entry.
 */
function expenseSideOf(item, gl, entry) {
  const side = gl[item.expenseKey] || {};
  const firstDebit = entry.lines.find(l => (l.debit || 0) > 0);
  return {
    expenseAccount: side.account || gl.sal?.account || (firstDebit && (firstDebit.account?._id || firstDebit.account)) || null,
    category: side.category || gl.sal?.category || null,
  };
}

/**
 * Creates (idempotently) one liability-type Expense per liability amount, linked to `entry`, dated
 * `date`. An expense already there for (month, key) is kept - never duplicated - and must carry the
 * same amount and the same entry, else this refuses (a manual inconsistency to look at, not overwrite).
 * Posts NO journal entry: the payroll entry already recognizes these amounts.
 */
async function createPayrollLiabilityExpenses({ month, entry, items, gl, date, userId, session, dryRun = false }) {
  // eslint-disable-next-line global-require
  const Expense = require('../../models/expense/expenseModel');
  const created = [];
  const existing = [];
  for (const item of items) {
    // eslint-disable-next-line no-await-in-loop
    const found = await Expense.collection.findOne({ payrollMonth: month, payrollKey: item.key }, { session: session || undefined });
    if (found) {
      if (round2(found.amount) !== item.amount || String(found.journalEntry) !== String(entry._id)) {
        throw new ApiError(`The ${item.label} expense of ${month} already exists with ${found.amount} on another entry (${found.journalEntry}) - expected ${item.amount} on #${entry.entryNumber}. Nothing was changed.`, 409);
      }
      existing.push(found);
      continue;
    }
    const { expenseAccount, category } = expenseSideOf(item, gl, entry);
    if (!expenseAccount || !item.account) throw new ApiError(`${item.label}: no mapped account to record the expense on. Nothing was changed.`, 400);
    const doc = {
      expenseType: 'liability',
      expenseAccount: new mongoose.Types.ObjectId(String(expenseAccount)),
      liabilityAccount: new mongoose.Types.ObjectId(String(item.account)),
      category: category ? new mongoose.Types.ObjectId(String(category)) : null,
      amount: item.amount,
      vatPercentage: 0,
      vatAmount: 0,
      totalAmount: item.amount,
      grossAmount: item.amount,
      withholdingTaxCode: null,
      withholdingTaxPercentage: 0,
      withholdingTaxAmount: 0,
      paidAmount: 0,
      paymentStatus: 'unpaid',
      date,
      reference: `HR Payroll ${month} - ${item.label}`,
      notes: `Payroll ${month}: ${item.label}, recognized by journal entry #${entry.entryNumber}. Pay it here (debits the liability account, credits the payment account).`,
      journalEntry: entry._id,
      payments: [],
      payrollMonth: month,
      payrollKey: item.key,
      createdBy: userId || undefined,
    };
    if (dryRun) {
      created.push({ ...doc, _id: null });
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const [expense] = await Expense.create([doc], { session });
    created.push(expense.toObject());
  }
  return { created, existing };
}

/**
 * Posts the JournalEntry for one HR payroll month's journal payload ({lines: [{key, debit, credit,
 * memo}], ...}) through the mapping `gl`, dated `postDate`, plus its liability expenses - all inside
 * ONE transaction (the caller's `session`, or its own). Never called for a month that already has an
 * entry (hrPayrollService.js#postToErp refuses first); the (sourceType, sourceId, accountingAction)
 * unique index is the database backstop against a concurrent duplicate.
 *
 * Every mapping the journal uses is checked against the live records BEFORE anything is written:
 * unmapped, still-legacy-text, deleted, inactive or wrong-type accounts and deleted/inactive
 * expense categories are all reported together, each by its mapping key, and nothing is posted.
 */
async function postHrPayrollJournal(month, payload, { session, gl, postDate, userId } = {}) {
  if (!payload?.lines?.length) throw new ApiError('This payroll month has nothing to post - recompute it first.', 400);
  const date = postDate instanceof Date ? postDate : parsePostDate(postDate);

  const run = async activeSession => {
    const { mapping, chosen } = await assertMappingUsable(payload, gl, activeSession);
    // eslint-disable-next-line global-require
    const { carriesCategory } = require('../hr/hrGlMapping');
    const lines = payload.lines.map(line => {
      const d = mapping.get(line.key);
      const category = !line.accountId || carriesCategory(chosen.get(String(line.accountId)).account) ? (mapping.get(line.accountKey) || d).category : null;
      return {
        account: new mongoose.Types.ObjectId(line.accountId || d.account.id),
        debit: line.debit || 0,
        credit: line.credit || 0,
        description: line.memo || undefined,
        ...(category ? { expenseCategory: new mongoose.Types.ObjectId(category.id) } : {}),
      };
    });

    const entry = await postAutomaticJournalEntry({
      accountingAction: ACCOUNTING_ACTION,
      sourceType: SOURCE_TYPE,
      sourceId: sourceIdOf(month),
      date,
      description: `HR Payroll - ${month}`,
      lines,
      session: activeSession,
    });
    const { created, existing } = await createPayrollLiabilityExpenses({ month, entry, items: liabilityAmountsFromPayload(payload, gl), gl, date, userId, session: activeSession });
    return { entry, expenses: [...existing, ...created] };
  };

  // A caller already inside its own transaction passes `session` straight through (never opens a
  // second, nested one); otherwise this opens its own - the entry and its expenses must never
  // partially apply.
  if (session) return run(session);
  const newSession = await mongoose.startSession();
  try {
    let out;
    await newSession.withTransaction(async () => {
      out = await run(newSession);
    });
    return out;
  } finally {
    await newSession.endSession();
  }
}

module.exports = {
  ACCOUNTING_ACTION, SOURCE_TYPE, LIABILITY_EXPENSE_KEYS, sourceIdOf, parsePostDate, dateText, findPayrollEntry,
  postHrPayrollJournal, createPayrollLiabilityExpenses, liabilityAmountsFromPayload, liabilityAmountsFromEntry,
};
