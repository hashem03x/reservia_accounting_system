'use strict';

const mongoose = require('mongoose');
const JournalEntry = require('../../models/accounting/journalEntryModel');
const ChartOfAccount = require('../../models/accounting/chartOfAccountModel');
const Payment = require('../../models/vendor/paymentModel');
const { CashEquivalentParentGroupName } = require('../../utils/accountingConstants');

// Reservia ERP - the Cash module's transaction list (30 Nov 2026). It used to list Payment documents
// only, so cash that moved without a Payment record never showed: a manual Journal Entry on a bank or
// cash account, a salary / liability (non-vendor) expense paid from cash, a transfer... The ledger is
// the one place every cash movement is recorded, so the list is read from it: every line of a POSTED
// (or later reversed) journal entry on a Cash & Cash Equivalents account. The payment method is the
// cash / bank account the money actually moved through (a Payment's own legacy `paymentMethod` text is
// added when it has one). Read-only; nothing here writes.

const LABELS = {
  PAYMENT: 'Payment',
  EXPENSE: 'Expense',
  FIXED_ASSET: 'Fixed asset',
  TRANSFER: 'Transfer',
  ADVANCED_PAYMENT: 'Advanced payment',
  PO: 'Purchase invoice',
  SO: 'Sales order',
};
const CATEGORY_LABEL = {
  purchase: 'Purchase payment', 'purchase-return': 'Purchase refund', sales: 'Sales receipt', 'sales-return': 'Sales refund', expense: 'Expense payment',
  transfer: 'Transfer', 'finance-charges': 'Finance charges', 'currency-transfer': 'Currency transfer', 'fixed-asset': 'Fixed asset payment',
};
const humanize = s => String(s || '').toLowerCase().replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase());

/** Every Cash & Cash Equivalents account (the same rule as the Payment Method dropdown). */
async function cashAccounts() {
  return ChartOfAccount.find({ type: 'asset', $or: [{ parentGroupNameEn: CashEquivalentParentGroupName }, { state: { $in: ['cash', 'cash-equivalent'] } }] })
    .select('code name nameAr')
    .lean();
}

/**
 * @param {object} q - { page, limit, from, to, account, direction: 'in'|'out', search }
 * @returns {{ rows, total, page, limit, totals: { inflow, outflow, net } }}
 */
async function listCashTransactions(q = {}) {
  const page = Math.max(Number(q.page) || 1, 1);
  const limit = Math.min(Math.max(Number(q.limit) || 25, 1), 200);
  const accounts = await cashAccounts();
  const byId = new Map(accounts.map(a => [String(a._id), a]));
  let ids = accounts.map(a => a._id);
  if (q.account && mongoose.Types.ObjectId.isValid(String(q.account))) ids = ids.filter(id => String(id) === String(q.account));
  if (!ids.length) return { rows: [], total: 0, page, limit, totals: { inflow: 0, outflow: 0, net: 0 }, accounts };

  const entryMatch = { status: { $in: ['posted', 'reversed'] }, 'lines.account': { $in: ids } };
  if (q.from || q.to) {
    entryMatch.date = {};
    if (q.from) entryMatch.date.$gte = new Date(q.from);
    if (q.to) {
      const to = new Date(q.to);
      to.setUTCHours(23, 59, 59, 999);
      entryMatch.date.$lte = to;
    }
  }
  const lineMatch = { 'line.account': { $in: ids } };
  if (q.direction === 'in') lineMatch['line.debit'] = { $gt: 0 };
  if (q.direction === 'out') lineMatch['line.credit'] = { $gt: 0 };

  const [res] = await JournalEntry.aggregate([
    { $match: entryMatch },
    { $unwind: { path: '$lines', includeArrayIndex: 'lineIndex' } },
    { $addFields: { line: '$lines' } },
    { $match: lineMatch },
    { $sort: { date: -1, createdAt: -1, lineIndex: 1 } },
    {
      $facet: {
        rows: [{ $skip: (page - 1) * limit }, { $limit: limit }, { $project: { entryNumber: 1, date: 1, status: 1, sourceType: 1, sourceId: 1, accountingAction: 1, description: 1, createdBy: 1, createdAt: 1, line: 1, lineIndex: 1 } }],
        total: [{ $count: 'n' }],
        sums: [{ $group: { _id: null, inflow: { $sum: { $ifNull: ['$line.debit', 0] } }, outflow: { $sum: { $ifNull: ['$line.credit', 0] } } } }],
      },
    },
  ]);
  const raw = res.rows || [];
  const paymentIds = raw.filter(r => r.sourceType === 'PAYMENT' && r.sourceId).map(r => r.sourceId);
  const userIds = [...new Set(raw.map(r => String(r.createdBy || '')).filter(Boolean))];
  const [payments, users] = await Promise.all([
    paymentIds.length
      ? Payment.find({ _id: { $in: paymentIds } })
          .select('paymentMethod paymentCategory warehouseId notes purchaseOrderId salesOrderId createdBy')
          .populate({ path: 'warehouseId', select: 'name' })
          .lean()
      : [],
    userIds.length ? mongoose.model('User').find({ _id: { $in: userIds } }).select('name').lean() : [],
  ]);
  const payOf = new Map(payments.map(p => [String(p._id), p]));
  const userOf = new Map(users.map(u => [String(u._id), u.name]));
  const r2 = n => Math.round((n || 0) * 100) / 100;

  const rows = raw.map(r => {
    const acct = byId.get(String(r.line.account)) || null;
    const pay = r.sourceType === 'PAYMENT' ? payOf.get(String(r.sourceId)) : null;
    const inflow = r2(r.line.debit);
    const outflow = r2(r.line.credit);
    const isManual = !r.sourceType && !r.accountingAction;
    return {
      _id: `${r._id}:${r.lineIndex}`,
      journalEntryId: r._id,
      entryNumber: r.entryNumber ?? null,
      date: r.date,
      status: r.status,
      direction: inflow > 0 ? 'in' : 'out',
      amount: inflow > 0 ? inflow : outflow,
      // The payment method = the cash / bank account the money moved through.
      paymentAccount: acct ? { _id: acct._id, code: acct.code, name: acct.name, nameAr: acct.nameAr || null } : null,
      legacyPaymentMethod: pay?.paymentMethod || null,
      source: isManual ? 'Journal entry' : LABELS[r.sourceType] || humanize(r.accountingAction || r.sourceType),
      category: pay?.paymentCategory ? CATEGORY_LABEL[pay.paymentCategory] || pay.paymentCategory : isManual ? 'Manual journal entry' : humanize(r.accountingAction),
      accountingAction: r.accountingAction || null,
      reference: pay?.purchaseOrderId || pay?.salesOrderId || null,
      warehouse: pay?.warehouseId?.name || null,
      description: r.line.description || r.description || pay?.notes || '',
      createdBy: userOf.get(String(r.createdBy || pay?.createdBy || '')) || null,
    };
  });
  const sums = (res.sums && res.sums[0]) || { inflow: 0, outflow: 0 };
  return {
    rows,
    total: (res.total && res.total[0] && res.total[0].n) || 0,
    page,
    limit,
    totals: { inflow: r2(sums.inflow), outflow: r2(sums.outflow), net: r2(sums.inflow - sums.outflow) },
    accounts: accounts.map(a => ({ _id: a._id, code: a.code, name: a.name })),
  };
}

module.exports = { listCashTransactions, cashAccounts };
