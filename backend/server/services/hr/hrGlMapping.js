'use strict';

const mongoose = require('mongoose');
const ChartOfAccount = require('../../models/accounting/chartOfAccountModel');
const ExpenseCategory = require('../../models/expense/expenseCategoryModel');
const ApiError = require('../../utils/apiError');
const { ACCOUNT_CODE_COLLATION, ACCOUNT_CODE_SORT } = require('../../utils/accountCodeSort');
const { requiredPartyTypeOf } = require('../accounting/journalLinePartyService');

// HR payroll -> ERP account mapping (HR > ERP link). Each mapping key is a payroll journal line
// group (payrollEngine.js#erpJournal) and holds REAL database references, never text:
//
//   cfg.gl[key] = { account: <ChartOfAccount _id> | null, category: <ExpenseCategory _id> | null }
//
// `account` is the Chart of Accounts account the line posts to - every journal line needs one.
// `category` (expense keys only) is the Expense Category the line is analysed under - an analysis
// grouping, never an account: it does not change which account is debited (same rule as
// Expense.category, models/expense/expenseCategoryModel.js). The posted JournalEntry line carries it
// as `expenseCategory`.
//
// Mappings saved before this format were free text ("5100 Salaries and wages"); those are LEGACY:
// normalizeGl keeps the text as `legacy` (never discarded), posting refuses them by key, and
// convertLegacyGl (HR > ERP link pre-fill, scripts/migrateHrGlMapping.js) resolves them to ids.

/** Every mapping key, in journal order. kind: which Chart of Accounts types are eligible. */
const GL_SPEC = [
  { key: 'sal', label: 'Salaries and wages', group: 'salary', kind: 'expense' },
  { key: 'allow', label: 'Allowances, incentives and commission', group: 'allowances', kind: 'expense' },
  { key: 'ot', label: 'Overtime', group: 'allowances', kind: 'expense' },
  { key: 'site', label: 'Site and travel allowances', group: 'travel', kind: 'expense' },
  { key: 'reimb', label: 'Travel reimbursements', group: 'travel', kind: 'expense' },
  { key: 'insEr', label: 'Employer social insurance', group: 'employer', kind: 'expense' },
  { key: 'insPay', label: 'Social insurance payable (employee and employer)', group: 'deductions', kind: 'liability' },
  { key: 'taxPay', label: 'Income tax payable', group: 'deductions', kind: 'liability' },
  { key: 'martyrsPay', label: 'Martyrs Fund payable', group: 'deductions', kind: 'liability' },
  { key: 'net', label: 'Net salaries payable', group: 'payable', kind: 'liability' },
];
const GL_GROUPS = [
  { id: 'salary', label: 'Salary and compensation expenses' },
  { id: 'allowances', label: 'Allowances and overtime' },
  { id: 'travel', label: 'Travel and reimbursements' },
  { id: 'employer', label: 'Employer contributions' },
  { id: 'deductions', label: 'Employee deductions and liabilities' },
  { id: 'payable', label: 'Payroll payable accounts' },
];
const ELIGIBLE_TYPES = { expense: ['expense', 'cogs'], liability: ['liability'] };
const GL_KEYS = GL_SPEC.map(s => s.key);
const specOf = key => GL_SPEC.find(s => s.key === key);

/** An unmapped key (the default for every key - no account is ever assumed). */
const EMPTY = () => ({ account: null, category: null });
const DEFAULT_GL = () => Object.fromEntries(GL_KEYS.map(k => [k, EMPTY()]));

const idStr = v => (v == null || v === '' ? null : String(v._id || v));

/** One stored value -> {account, category, legacy?}. Text (the old format) is kept as `legacy`. */
function normalizeEntry(key, v) {
  if (v && typeof v === 'object') {
    const out = { account: idStr(v.account), category: specOf(key)?.kind === 'expense' ? idStr(v.category) : null };
    if (v.legacy) out.legacy = String(v.legacy);
    return out;
  }
  const text = typeof v === 'string' ? v.trim() : '';
  return text ? { account: null, category: null, legacy: text } : EMPTY();
}

/** A stored cfg.gl (any vintage) -> every key present, each {account, category[, legacy]}. */
function normalizeGl(gl) {
  return Object.fromEntries(GL_KEYS.map(k => [k, normalizeEntry(k, gl?.[k])]));
}

const isLegacyGl = gl => Object.values(gl || {}).some(v => typeof v === 'string' && v.trim());

/* ---------- legacy text -> references (migration only) ---------- */

/** Splits old mapping text: "5100 Salaries and wages" -> {code: '5100', label: 'Salaries and wages'}. */
function parseLegacy(text) {
  const raw = String(text ?? '').replace(/\s+/g, ' ').trim();
  const m = raw.match(/^(\d[\w.\-/]*)(?:\s*[-–—:|]\s*|\s+|$)(.*)$/);
  return m ? { raw, code: m[1], label: m[2].trim() } : { raw, code: '', label: raw };
}

const exactName = label => new RegExp(`^\\s*${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')}\\s*$`, 'i');

/**
 * Resolves one legacy text against the real records: the account by its exact code, else by exact
 * (case-insensitive) name among active eligible accounts when exactly one matches; for an expense
 * key, also the Expense Category of exactly that name. Never creates anything.
 */
async function convertLegacyEntry(key, text) {
  const spec = specOf(key);
  const { raw, code, label } = parseLegacy(text);
  const types = ELIGIBLE_TYPES[spec.kind];
  const out = { account: null, category: null, legacy: raw, notes: [] };
  let account = code ? await ChartOfAccount.findOne({ code }).lean() : null;
  let via = account ? 'code' : null;
  if (account && !types.includes(account.type)) {
    out.notes.push(`account ${account.code} is a ${account.type} account, not ${types.join('/')}`);
    account = null;
  }
  if (!account && label) {
    const named = await ChartOfAccount.find({ name: exactName(label), isActive: { $ne: false }, type: { $in: types } }).limit(2).lean();
    if (named.length === 1) [account, via] = [named[0], 'name'];
  }
  if (account) {
    out.account = String(account._id);
    out.notes.push(`account -> ${account.code} ${account.name} (by ${via})`);
  } else {
    out.notes.push(`no ${types.join('/')} account with ${code ? `code ${code}` : 'a code'}${label ? ` or named "${label}"` : ''} in the Chart of Accounts`);
  }
  if (spec.kind === 'expense' && label) {
    const cats = await ExpenseCategory.find({ name: exactName(label) }).limit(2).lean();
    if (cats.length === 1) {
      out.category = String(cats[0]._id);
      out.notes.push(`expense category -> ${cats[0].name}${cats[0].isActive ? '' : ' (inactive)'}`);
    } else out.notes.push(`no expense category named "${label}"`);
  }
  // Fully converted only when the account resolved; otherwise `legacy` stays so nothing is lost.
  if (out.account) delete out.legacy;
  return out;
}

/**
 * Converts a stored mapping: reference entries are kept as they are, legacy text is resolved by
 * convertLegacyEntry. Returns {gl, report: [{key, from, account, category, resolved, notes}]}.
 */
async function convertLegacyGl(gl) {
  const norm = normalizeGl(gl);
  const out = {};
  const report = [];
  for (const k of GL_KEYS) {
    const v = norm[k];
    if (!v.legacy) {
      out[k] = { account: v.account, category: v.category };
      continue;
    }
    const c = await convertLegacyEntry(k, v.legacy);
    out[k] = { account: c.account, category: c.category, ...(c.legacy ? { legacy: c.legacy } : {}) };
    report.push({ key: k, from: v.legacy, account: c.account, category: c.category, resolved: !!c.account, notes: c.notes });
  }
  return { gl: out, report };
}

/* ---------- validation and description against the live records ---------- */

const accountView = a => a && { id: String(a._id), code: a.code, name: a.name, type: a.type, isActive: a.isActive !== false };
const categoryView = c => c && { id: String(c._id), name: c.name, nameAr: c.nameAr || null, isActive: c.isActive !== false };

/**
 * Every key with its live account/category records and any problem with them:
 * [{key, label, group, kind, account, category, legacy, accountError, categoryError}].
 */
async function describeGl(gl, { session } = {}) {
  const norm = normalizeGl(gl);
  const ids = v => [...new Set(v.filter(x => x && mongoose.Types.ObjectId.isValid(x)))];
  const accIds = ids(GL_KEYS.map(k => norm[k].account));
  const catIds = ids(GL_KEYS.map(k => norm[k].category));
  const [accs, cats] = await Promise.all([
    accIds.length ? ChartOfAccount.find({ _id: { $in: accIds } }).session(session || null).lean() : [],
    catIds.length ? ExpenseCategory.find({ _id: { $in: catIds } }).session(session || null).lean() : [],
  ]);
  const accById = new Map(accs.map(a => [String(a._id), a]));
  const catById = new Map(cats.map(c => [String(c._id), c]));
  return GL_SPEC.map(spec => {
    const v = norm[spec.key];
    const a = v.account ? accById.get(v.account) : null;
    const c = v.category ? catById.get(v.category) : null;
    let accountError = null;
    if (!v.account) accountError = v.legacy ? `Still the old text mapping "${v.legacy}" - select its Chart of Accounts account.` : 'No account selected.';
    else if (!a) accountError = 'The selected account no longer exists in the Chart of Accounts.';
    else if (a.isActive === false) accountError = `Account ${a.code} ${a.name} is inactive.`;
    else if (!ELIGIBLE_TYPES[spec.kind].includes(a.type)) accountError = `Account ${a.code} ${a.name} is a ${a.type} account; this mapping needs ${ELIGIBLE_TYPES[spec.kind].join(' or ')}.`;
    let categoryError = null;
    if (v.category && !c) categoryError = 'The selected expense category no longer exists.';
    else if (c && c.isActive === false) categoryError = `Expense category "${c.name}" is inactive.`;
    return {
      key: spec.key, label: spec.label, group: spec.group, kind: spec.kind,
      account: accountView(a) || (v.account ? { id: v.account, missing: true } : null),
      category: categoryView(c) || (v.category ? { id: v.category, missing: true } : null),
      ...(v.legacy ? { legacy: v.legacy } : {}),
      accountError, categoryError,
    };
  });
}

/**
 * Validates a mapping patch from HR > ERP link and returns the full mapping to store (the current
 * mapping with the patched keys replaced). A changed account must exist, be active and of an
 * eligible type; a changed category must exist and be active. An unchanged entry is kept as it is
 * (so saving never fails over a record that was disabled later - posting reports that instead).
 */
async function validateGlPatch(patch, currentGl) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new ApiError('The account mapping must be an object.', 400);
  const cur = normalizeGl(currentGl);
  const next = Object.fromEntries(GL_KEYS.map(k => [k, { account: cur[k].account, category: cur[k].category, ...(cur[k].legacy ? { legacy: cur[k].legacy } : {}) }]));
  const errors = [];
  for (const [key, v] of Object.entries(patch)) {
    const spec = specOf(key);
    if (!spec) throw new ApiError(`Unknown GL mapping: ${key}.`, 400);
    if (typeof v === 'string' || v === null || typeof v !== 'object') {
      errors.push(`${spec.label}: select an account from the Chart of Accounts (text mappings are no longer accepted).`);
      continue;
    }
    const account = idStr(v.account);
    const category = spec.kind === 'expense' ? idStr(v.category) : null;
    if (account && !mongoose.Types.ObjectId.isValid(account)) errors.push(`${spec.label}: invalid account id.`);
    if (category && !mongoose.Types.ObjectId.isValid(category)) errors.push(`${spec.label}: invalid expense category id.`);
    if (account && account !== cur[key].account && mongoose.Types.ObjectId.isValid(account)) {
      const a = await ChartOfAccount.findById(account).lean();
      if (!a) errors.push(`${spec.label}: the selected account does not exist.`);
      else if (a.isActive === false) errors.push(`${spec.label}: account ${a.code} ${a.name} is inactive.`);
      else if (!ELIGIBLE_TYPES[spec.kind].includes(a.type)) errors.push(`${spec.label}: account ${a.code} ${a.name} is a ${a.type} account; this mapping needs ${ELIGIBLE_TYPES[spec.kind].join(' or ')}.`);
    }
    if (category && category !== cur[key].category && mongoose.Types.ObjectId.isValid(category)) {
      const c = await ExpenseCategory.findById(category).lean();
      if (!c) errors.push(`${spec.label}: the selected expense category does not exist.`);
      else if (c.isActive === false) errors.push(`${spec.label}: expense category "${c.name}" is inactive.`);
    }
    // A key that now has an account is converted; its old text is dropped. Without one, keep it.
    next[key] = { account, category, ...(!account && cur[key].legacy ? { legacy: cur[key].legacy } : {}) };
  }
  if (errors.length) throw new ApiError(errors.join(' '), 400);
  return next;
}

/* ---------- ONE global mapping for every payroll month (2 Dec 2026) ---------- */
// The mapping used to be stored inside the month-versioned HR Settings, so saving it for December
// left November (and every earlier month) on the older mapping - Finance had to map again per month.
// It now lives in ONE record (HrErpConfig, key 'erpMapping') read for every month. Until that record
// exists (before scripts/migrateHrErpMappingGlobal.js has run), the most recently SAVED mapping in
// any month's Settings is used - so nothing is ever reset by the change.
const GLOBAL_KEY = 'erpMapping';
const hrModels = () => require('../../models/hr/hrModels'); // eslint-disable-line global-require

/** The most recently saved mapping in the month Settings (reference format preferred over old text). */
async function latestSettingsGl({ session } = {}) {
  const docs = await hrModels().HrSettings.find({ 'values.gl': { $exists: true } }, { 'values.gl': 1, effectiveMonth: 1, createdAt: 1, byName: 1 })
    .sort({ createdAt: -1 }).limit(50).session(session || null).lean();
  const best = docs.find(d => !isLegacyGl(d.values.gl)) || docs[0] || null;
  return best ? { gl: best.values.gl, source: `settings ${best._id} (${best.effectiveMonth}, saved ${best.createdAt?.toISOString?.() || ''})`, at: best.createdAt, byName: best.byName || null } : null;
}

/** The global mapping {gl, source, at, byName} - never month-specific. */
async function getGlobalGl({ session } = {}) {
  const doc = await hrModels().HrErpConfig.findOne({ key: GLOBAL_KEY }).session(session || null).lean();
  if (doc) return { gl: normalizeGl(doc.gl), source: 'global', at: doc.updatedAt, byName: doc.byName || null };
  const fallback = await latestSettingsGl({ session });
  return fallback ? { ...fallback, gl: normalizeGl(fallback.gl) } : { gl: DEFAULT_GL(), source: 'none', at: null, byName: null };
}

/** Validates a patch against the global mapping and stores it (one record, upserted). */
async function saveGlobalGl(patch, { user, byName } = {}) {
  const cur = await getGlobalGl();
  const gl = await validateGlPatch(patch, cur.gl);
  await hrModels().HrErpConfig.updateOne(
    { key: GLOBAL_KEY },
    { $set: { gl, by: user?._id || null, byName: byName || null }, $setOnInsert: { key: GLOBAL_KEY, ...(cur.source !== 'global' ? { migratedFrom: cur.source } : {}) } },
    { upsert: true }
  );
  return { before: cur.gl, after: gl };
}

/* ---------- the account chosen on a payroll adjustment ---------- */

/** A line on a chosen account is analysed under the Expense Category only when that account is an expense. */
const carriesCategory = account => ELIGIBLE_TYPES.expense.includes(account?.type);

/**
 * The one rule (options, save and posting): why an account can not be used on an adjustment, or null.
 * `parents`: ids that some account names as its parentAccount (the parentGroupNameEn label is only a classification).
 * An account the HR > ERP link mapping `gl` uses may be a parent: payroll already posts on it.
 */
function adjustmentAccountError(a, parents, gl) {
  const name = `Account ${a.code} ${a.name}`;
  if (a.isActive === false) return `${name} is inactive.`;
  if (parents.has(String(a._id)) && !GL_KEYS.some(k => gl[k].account === String(a._id))) return `${name} is a parent account: choose one of its sub-accounts.`;
  const party = requiredPartyTypeOf(a);
  if (party) return `${name} is a ${party} control account: it needs a ${party} sub-account, which an adjustment does not have.`;
  return null;
}

/** The ids used as a parentAccount (an inactive child counts). */
async function parentIds({ session } = {}) {
  const ids = await ChartOfAccount.distinct('parentAccount', { parentAccount: { $ne: null } }).session(session || null);
  return new Set(ids.map(String));
}

/** The live records of the accounts chosen on adjustments: Map id -> { account, error }. */
async function describeAdjustmentAccounts(ids, { session, gl } = {}) {
  const wanted = [...new Set(ids.map(String))];
  if (!wanted.length) return new Map();
  const found = await ChartOfAccount.find({ _id: { $in: wanted.filter(id => mongoose.Types.ObjectId.isValid(id)) } }).session(session || null).lean();
  const parents = await parentIds({ session });
  const mapped = normalizeGl(gl || (await getGlobalGl({ session })).gl);
  const byId = new Map(found.map(a => [String(a._id), a]));
  return new Map(wanted.map(id => {
    const a = byId.get(id);
    const error = a ? adjustmentAccountError(a, parents, mapped) : 'The account chosen for an adjustment does not exist in the Chart of Accounts.';
    return [id, { account: accountView(a), error }];
  }));
}

/** The account chosen for a payroll adjustment, checked (any account type, adjustmentAccountError). */
async function assertAdjustmentAccount(value) {
  const id = idStr(value);
  const { error } = (await describeAdjustmentAccounts([id])).get(id);
  if (error) throw new ApiError(error, 400);
  return id;
}

/** The mapping key an adjustment's account was chosen under: a key whose mapped account is that account. */
async function assertAdjustmentAccountKey(key, account) {
  if (!account) throw new ApiError('A payroll classification needs its account: choose the account as well.', 400);
  if (!GL_KEYS.includes(key)) throw new ApiError('Unknown payroll classification.', 400);
  if ((await getGlobalGl()).gl[key].account !== String(account)) throw new ApiError(`The account chosen is not the one mapped to "${specOf(key).label}" on HR > ERP link.`, 400);
}

/**
 * Dropdown options: eligible mapping accounts (by kind) and expense categories for HR > ERP link, and
 * every account for the adjustment form (error null = it can be chosen).
 */
async function mappingOptions() {
  const [all, categories, parents, { gl }] = await Promise.all([
    ChartOfAccount.find({}, { code: 1, name: 1, nameAr: 1, type: 1, isActive: 1 }).sort(ACCOUNT_CODE_SORT).collation(ACCOUNT_CODE_COLLATION).lean(),
    ExpenseCategory.find({}, { name: 1, nameAr: 1, isActive: 1 }).sort({ name: 1 }).lean(),
    parentIds(),
    getGlobalGl(),
  ]);
  const view = a => ({ ...accountView(a), nameAr: a.nameAr || null });
  const mappingTypes = [...ELIGIBLE_TYPES.expense, ...ELIGIBLE_TYPES.liability];
  return {
    accounts: all.filter(a => mappingTypes.includes(a.type)).map(view),
    adjustmentAccounts: all.map(a => ({ ...view(a), error: adjustmentAccountError(a, parents, gl) })),
    categories: categories.map(categoryView),
    eligibleTypes: ELIGIBLE_TYPES,
  };
}

module.exports = {
  GL_SPEC, GL_GROUPS, GL_KEYS, ELIGIBLE_TYPES, DEFAULT_GL,
  normalizeGl, isLegacyGl, parseLegacy, convertLegacyGl, describeGl, validateGlPatch, mappingOptions, describeAdjustmentAccounts, assertAdjustmentAccount, assertAdjustmentAccountKey, carriesCategory,
  GLOBAL_KEY, getGlobalGl, saveGlobalGl, latestSettingsGl,
};
