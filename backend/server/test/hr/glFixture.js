// Test helper (not a test file): creates payroll Chart of Accounts accounts (reusing any with the
// same code) and saves an HR > ERP link mapping of database references for `month`, through the
// real settings path (hrCore.saveSettings -> hrGlMapping.validateGlPatch). Returns the saved gl.

/** [mapping key, code, name, type] - test-only accounts; production uses its own chart. */
const STANDARD_ACCOUNTS = [
  ['sal', '5100', 'Salaries and wages', 'expense'], ['allow', '5110', 'Allowances', 'expense'], ['ot', '5120', 'Overtime', 'expense'],
  ['site', '5130', 'Site and travel allowances', 'expense'], ['reimb', '5140', 'Travel reimbursements', 'expense'], ['insEr', '5150', 'Social insurance, employer', 'expense'],
  ['insPay', '2310', 'Social insurance payable', 'liability'], ['taxPay', '2320', 'Income tax payable', 'liability'], ['net', '2330', 'Salaries payable', 'liability'],
  ['martyrsPay', '2340', 'Martyrs Fund payable', 'liability'],
];

async function mapPayrollAccounts(month, { ctx = { user: null, role: 'md' }, accounts = STANDARD_ACCOUNTS, categories = {} } = {}) {
  const ChartOfAccount = require('../../models/accounting/chartOfAccountModel');
  const hrCore = require('../../services/hr/hrCore');
  const gl = {};
  for (const [key, code, name, type] of accounts) {
    const account = (await ChartOfAccount.findOne({ code })) || (await ChartOfAccount.create({ code, name, type }));
    gl[key] = { account: String(account._id), category: categories[key] || null };
  }
  await hrCore.saveSettings({ gl }, month, ctx);
  return (await hrCore.settingsFor(month)).values.gl;
}

module.exports = { STANDARD_ACCOUNTS, mapPayrollAccounts };
