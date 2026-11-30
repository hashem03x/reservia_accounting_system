'use strict';

const Tax = require('../../models/accounting/taxModel');
const ChartOfAccount = require('../../models/accounting/chartOfAccountModel');
const ApiError = require('../../utils/apiError');
const auditService = require('../system/auditService');
const { AutomaticJournalAccountCodes } = require('../../utils/accountingConstants');

// Reservia ERP - tax configuration service (VAT + Withholding Tax). See models/accounting/taxModel.js.
//
// The WHT rates documents used before this configuration existed (Purchase/Sales Orders: 0, 1, 3, 5%)
// stay valid: when no WHT rate is configured yet they are created once as the starting configuration
// ("seeded"), so nothing that worked before stops working and the MD can edit or add rates from there.

const LEGACY_WHT_RATES = [1, 3, 5];
const DEFAULT_WHT_ACCOUNT = AutomaticJournalAccountCodes.withholdingTaxPayable;
const round2 = n => Math.round(n * 100) / 100;

/** Accounting administrators: an ERP admin, a platform admin, or anyone holding the MD role (decision D-10). */
function canManageTaxes(user) {
  if (!user) return false;
  if (user.platformAdmin || user.role === 'admin') return true;
  return (user.systemMemberships || []).some(m => m.isActive && m.role === 'md');
}
function assertCanManageTaxes(user) {
  if (!canManageTaxes(user)) throw new ApiError('Only an accounting administrator or the MD can manage tax settings.', 403);
}

/** Creates the starting WHT rates (the earlier fixed list) when none is configured. Idempotent. */
async function ensureDefaults() {
  if (await Tax.exists({ type: 'WHT' })) return;
  const rows = LEGACY_WHT_RATES.map(r => ({ type: 'WHT', name: `Withholding Tax ${r}%`, code: `WHT-${r}`, ratePct: r, appliesTo: ['purchase', 'fixed_asset', 'sales', 'expense'], liabilityAccountCode: DEFAULT_WHT_ACCOUNT, notes: 'Starting configuration (the earlier fixed 1 / 3 / 5% list).' }));
  try {
    await Tax.insertMany(rows, { ordered: false });
  } catch (err) {
    if (err?.code !== 11000 && !(err?.writeErrors || []).every(e => e.code === 11000)) throw err;
  }
}

async function listTaxes({ type, activeOnly = false, appliesTo } = {}) {
  await ensureDefaults();
  const q = {};
  if (type) q.type = type;
  if (activeOnly) q.active = true;
  if (appliesTo) q.appliesTo = appliesTo;
  return Tax.find(q).sort({ type: 1, ratePct: 1, code: 1 }).lean();
}

function isEffective(tax, date = new Date()) {
  if (!tax.active) return false;
  if (tax.effectiveFrom && new Date(tax.effectiveFrom) > date) return false;
  if (tax.effectiveTo && new Date(tax.effectiveTo) < date) return false;
  return true;
}

async function validateTaxInput(input, { partial = false } = {}) {
  const out = {};
  if (!partial || input.type !== undefined) {
    if (!Tax.TAX_TYPES.includes(input.type)) throw new ApiError('Tax type must be VAT or WHT.', 400);
    out.type = input.type;
  }
  if (!partial || input.name !== undefined) {
    if (!String(input.name || '').trim()) throw new ApiError('Enter the tax name.', 400);
    out.name = String(input.name).trim();
  }
  if (!partial || input.code !== undefined) {
    const code = String(input.code || '').trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9._-]{0,29}$/.test(code)) throw new ApiError('Tax code: letters, digits, dot, dash or underscore (up to 30).', 400);
    out.code = code;
  }
  if (!partial || input.ratePct !== undefined) {
    const r = Number(input.ratePct);
    if (!Number.isFinite(r) || r < 0 || r > 100) throw new ApiError('Tax rate must be a percentage between 0 and 100.', 400);
    out.ratePct = round2(r);
  }
  if (input.active !== undefined) out.active = !!input.active;
  if (input.appliesTo !== undefined) {
    const list = Array.isArray(input.appliesTo) ? input.appliesTo : [];
    const bad = list.filter(t => !Tax.TRANSACTION_TYPES.includes(t));
    if (bad.length) throw new ApiError(`Unknown transaction type(s): ${bad.join(', ')}.`, 400);
    out.appliesTo = [...new Set(list)];
  }
  for (const k of ['effectiveFrom', 'effectiveTo']) {
    if (input[k] !== undefined) {
      if (input[k] === null || input[k] === '') out[k] = null;
      else {
        const d = new Date(input[k]);
        if (Number.isNaN(d.getTime())) throw new ApiError(`${k} is not a valid date.`, 400);
        out[k] = d;
      }
    }
  }
  if (out.effectiveFrom && out.effectiveTo && out.effectiveTo < out.effectiveFrom) throw new ApiError('The effective-to date is before the effective-from date.', 400);
  if (input.liabilityAccountCode !== undefined) {
    const code = input.liabilityAccountCode ? String(input.liabilityAccountCode).trim() : null;
    if (code) {
      const acct = await ChartOfAccount.findOne({ code }).select('code').lean();
      if (!acct) throw new ApiError(`Account ${code} is not in the Chart of Accounts.`, 400);
    }
    out.liabilityAccountCode = code;
  }
  if (input.notes !== undefined) out.notes = String(input.notes || '').slice(0, 500);
  return out;
}

async function createTax(input, user) {
  assertCanManageTaxes(user);
  const data = await validateTaxInput(input);
  if (data.type === 'WHT' && !data.liabilityAccountCode) data.liabilityAccountCode = DEFAULT_WHT_ACCOUNT;
  if (await Tax.exists({ code: data.code })) throw new ApiError(`Tax code ${data.code} already exists.`, 409);
  const tax = await Tax.create({ ...data, createdBy: user._id, updatedBy: user._id });
  await auditService.record({ user, module: 'ERP', entity: 'Tax', entityId: tax._id, entityLabel: tax.code, action: 'tax.create', before: null, after: tax.toObject() });
  return tax;
}

async function updateTax(id, input, user) {
  assertCanManageTaxes(user);
  const tax = await Tax.findById(id);
  if (!tax) throw new ApiError('Tax not found.', 404);
  const data = await validateTaxInput(input, { partial: true });
  // The code and type are what documents reference - never changed once created.
  delete data.code;
  delete data.type;
  const before = tax.toObject();
  Object.assign(tax, data, { updatedBy: user._id });
  await tax.save();
  await auditService.record({ user, module: 'ERP', entity: 'Tax', entityId: tax._id, entityLabel: tax.code, action: 'tax.update', before, after: tax.toObject() });
  return tax;
}

/**
 * The WHT to apply to a document: from an explicit tax code, else an explicit percentage (which must
 * be a configured, effective WHT rate for that transaction type - or 0), else the vendor's default.
 * Returns { code, ratePct, accountCode, source: 'code'|'percentage'|'vendor'|'none' }.
 */
async function resolveWht({ code = null, percentage, vendor = null, appliesTo = 'purchase', date = new Date() } = {}) {
  await ensureDefaults();
  const none = { code: null, ratePct: 0, accountCode: null, source: 'none' };
  // `appliesTo` may be a list: a vendor EXPENSE (1 Dec 2026) accepts a rate set for 'expense' or for
  // 'purchase' (an expense invoice is a purchase of goods or services; the rates seeded before
  // expenses had WHT carry 'purchase' only).
  const scopes = Array.isArray(appliesTo) ? appliesTo : [appliesTo];
  const usable = t => t && t.type === 'WHT' && isEffective(t, date) && (t.appliesTo || []).some(a => scopes.includes(a));
  if (code) {
    const t = await Tax.findOne({ code: String(code).trim().toUpperCase() }).lean();
    if (!usable(t)) throw new ApiError(`Withholding tax ${code} is not an active WHT rate for this transaction.`, 400);
    return { code: t.code, ratePct: t.ratePct, accountCode: t.liabilityAccountCode || DEFAULT_WHT_ACCOUNT, source: 'code' };
  }
  if (percentage !== undefined && percentage !== null && percentage !== '') {
    const p = Number(percentage);
    if (!Number.isFinite(p) || p < 0) throw new ApiError('Withholding tax percentage must be a non-negative number.', 400);
    if (p === 0) return none;
    const t = (await Tax.find({ type: 'WHT', ratePct: round2(p) }).lean()).find(usable);
    if (!t) throw new ApiError(`${p}% is not a configured, active withholding tax rate for this transaction - choose one from the tax settings.`, 400);
    return { code: t.code, ratePct: t.ratePct, accountCode: t.liabilityAccountCode || DEFAULT_WHT_ACCOUNT, source: 'percentage' };
  }
  if (vendor && vendor.whtApplicable && vendor.whtTaxCode) {
    const t = await Tax.findOne({ code: vendor.whtTaxCode }).lean();
    if (usable(t)) return { code: t.code, ratePct: t.ratePct, accountCode: t.liabilityAccountCode || DEFAULT_WHT_ACCOUNT, source: 'vendor' };
  }
  return none;
}

/** The liability account code a document's WHT posts to (its tax code's account, else the default). */
async function whtAccountCodeFor(code) {
  if (!code) return DEFAULT_WHT_ACCOUNT;
  const t = await Tax.findOne({ code }).select('liabilityAccountCode').lean();
  return (t && t.liabilityAccountCode) || DEFAULT_WHT_ACCOUNT;
}

module.exports = { listTaxes, createTax, updateTax, resolveWht, whtAccountCodeFor, ensureDefaults, canManageTaxes, assertCanManageTaxes, isEffective, LEGACY_WHT_RATES, DEFAULT_WHT_ACCOUNT };
