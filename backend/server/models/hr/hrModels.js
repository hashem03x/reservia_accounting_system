'use strict';

const mongoose = require('mongoose');

// Reservia HR Portal (HR Portal Developer Spec section 4). One model per table of the spec, mapped
// one to one to the reference prototype's collections so its example data loads unchanged (field
// names follow the prototype: hire, end, cstart, cend, probEnd, paym, ...).
//
// Built inside the existing portal (one login, one database, systemMemberships role 'HR') instead of
// the spec's PostgreSQL schema - the project brief requires the existing architecture; see the
// delivery report. Every collection is prefixed `hr`.
//
// Pay fields (basic, transport, incentive, commission, other, insurable wage override) never sit in
// clear: they are one AES-256-GCM box per employee (`payBox`, services/hr/hrCrypto.js), as are the
// frozen payroll lines. National ID and bank account numbers are deliberately NOT fields (spec
// section 10: "Not stored").

const { Schema } = mongoose;
const ref = name => ({ type: Schema.Types.ObjectId, ref: name });
const audit = { createdBy: ref('User'), updatedBy: ref('User') };
const opts = { timestamps: true, minimize: false };
const exampleFields = { example: { type: Boolean, default: false }, key: { type: String, default: null } };

const docEntry = new Schema({ st: { type: String, enum: ['pending', 'ok', 'na'] }, date: String, exp: String, loc: String }, { _id: false });

const employeeSchema = new Schema(
  {
    code: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true },
    role: { type: String, default: '' }, // job title
    dept: { type: String, default: 'Admin' },
    status: { type: String, enum: ['Active', 'Probation', 'Left'], default: 'Probation' },
    type: { type: String, default: 'Full time' },
    hire: { type: String, required: true }, // YYYY-MM-DD
    end: { type: String, default: '' },
    city: { type: String, default: '' },
    mgr: { type: String, default: '' }, // "Reports to" as printed (the MD is not an employee record)
    mgrId: ref('HrEmployee'),
    user: ref('User'), // the portal login of this person, when they have one (line-manager scope)
    phone: String,
    email: String,
    emg: String,
    emgp: String,
    file: String, // personnel file location
    nat: { type: String, default: 'Egyptian' },
    sin: String, // social insurance number
    // HR Portal D5: no social insurance REGISTRATION was recorded for anyone (only the number) -
    // the date the registration itself was filed, on the employee record (not only in Documents).
    sinRegDate: String, // YYYY-MM-DD
    edu: String,
    // Contract (one current contract; earlier versions kept in `contractHistory`).
    cno: String,
    offerDate: String,
    cstart: String,
    cend: String,
    probEnd: String,
    paym: { type: String, default: 'Bank transfer' },
    // Kept for older readers; the payroll uses insCategory (HR.pdf, 1 Dec 2026). insured = category is not 'none'.
    insured: { type: Boolean, default: true },
    // 'employee' (default) | 'owner' (second category, Law 148 art. 2 - 25% paid by the person) | 'none'.
    // Absent on records saved before it existed: read from `insured` (payrollEngine.insuranceCategoryOf).
    insCategory: { type: String, enum: ['employee', 'owner', 'none'], default: undefined },
    insStart: String, // YYYY-MM-DD, insurance start date; blank = the joining date
    insNote: String, // why someone with category 'none' is not insured
    // Per-employee owner-insurance rate override (0-100), e.g. a specific owner's agreed rate that
    // differs from the global HrSettings.ownerInsRate every other 'owner'-category employee uses.
    // Unset (null/undefined) = use the global rate. Only meaningful when insCategory === 'owner'.
    ownerInsRateOverride: { type: Number, min: 0, max: 100, default: null },
    // Salary-tax personal exemption eligibility; absent = 'standard'. 'disability' raises it, 'none' removes it.
    taxExemption: { type: String, enum: ['standard', 'disability', 'none'], default: undefined },
    signedFile: String,
    payBox: { type: String, default: null }, // encrypted { basic, transport, incentive, commission, other, insBase, insWages: [{ from, base }] }
    contractHistory: [{ at: Date, by: ref('User'), cno: String, cstart: String, cend: String, payBox: String, _id: false }],
    docs: { type: Map, of: docEntry, default: {} },
    exit: { last: String, reason: String, steps: { type: Map, of: Boolean, default: {} } },
    ...exampleFields,
    ...audit,
  },
  opts
);
employeeSchema.index({ code: 1 }, { unique: true });

const attendanceSchema = new Schema(
  {
    employee: { ...ref('HrEmployee'), required: true },
    month: { type: String, required: true },
    // DD -> { s, in, out, n, src }. src: manual | form | device (the device API comes in Phase 3).
    days: { type: Schema.Types.Mixed, default: {} },
    approval: { at: Date, by: ref('User'), byName: String },
    // HR Portal D11: the full audit trail already exists in HrAudit (who, when, action) - this is
    // the SAME information mirrored onto the record itself, so the Timesheets view can show it
    // inline without a separate audit-log query. Overwritten by each new reopen - HrAudit keeps
    // the full history; this is only "who/when/why most recently", same convention as `approval`
    // just above.
    lastReopen: { at: Date, by: ref('User'), byName: String, reason: String },
    ...exampleFields,
    ...audit,
  },
  opts
);
attendanceSchema.index({ employee: 1, month: 1 }, { unique: true });

const visitSchema = new Schema(
  {
    employee: { ...ref('HrEmployee'), required: true },
    date: { type: String, required: true },
    city: String,
    site: String,
    purpose: String,
    status: { type: String, enum: ['Planned', 'Done', 'Cancelled'], default: 'Planned' },
    days: { type: Number, default: 1 },
    nights: { type: Number, default: 0 },
    transport: Number,
    accom: Number,
    meals: Number,
    mealsProvided: { type: Boolean, default: false },
    ref: String, // CRM lead or project reference
    notes: String,
    report: String, // HR-F04, due within 24 hours of return
    form: ref('HrForm'),
    ...exampleFields,
    ...audit,
  },
  opts
);
visitSchema.index({ date: 1 });

const expenseSchema = new Schema(
  {
    employee: { ...ref('HrEmployee'), required: true },
    date: String,
    type: String,
    amount: { type: Number, required: true },
    payMonth: String,
    ref: String,
    desc: String,
    receipt: { type: Boolean, default: false },
    receiptFile: String,
    receiptOverride: { type: Boolean, default: false }, // MD let it through without a receipt
    status: { type: String, enum: ['Pending', 'Approved', 'Rejected'], default: 'Pending' },
    by: String, // decided by (name)
    decidedBy: ref('User'),
    decided: String,
    note: String,
    created: String,
    ...exampleFields,
    ...audit,
  },
  opts
);

const formSchema = new Schema(
  {
    ft: { type: String, enum: ['leave', 'ot', 'visit'], required: true }, // HR-F01, F02, F03 (F04-F06 live on their records)
    employee: { ...ref('HrEmployee'), required: true },
    status: { type: String, enum: ['Pending', 'Approved', 'Rejected'], default: 'Pending' },
    // leave
    ltype: String, from: String, to: String, days: Number, cover: String, phone: String,
    // overtime
    odate: String, kind: String, hours: Number, site: String,
    // visit (from / days / site shared above)
    city: String, purpose: String, nights: Number, back: String, transport: String, stay: String, meals: String, ref: String,
    reason: String,
    exception: { type: Boolean, default: false }, // an overtime request dated in the past
    // HR Portal D1: a leave request that would exceed the remaining balance is blocked at send
    // time unless the MD overrides it with a mandatory reason - stamped here, on the record
    // itself, not only in the generic audit log (same convention as Deal Engine's
    // commercialRevisionModel.js#policyOverride).
    balanceOverride: { type: Boolean, default: false },
    balanceOverrideReason: String,
    balanceOverrideBy: ref('User'),
    balanceOverrideByName: String,
    balanceOverrideAt: String,
    by: String, // decided by (name)
    decidedBy: ref('User'),
    decided: String,
    dnote: String,
    created: String,
    visit: ref('HrVisit'),
    ...exampleFields,
    ...audit,
  },
  opts
);

const targetSchema = new Schema(
  { employee: { ...ref('HrEmployee'), required: true }, month: { type: String, required: true }, pct: { type: Number, required: true }, setBy: ref('User'), setByName: String, ...exampleFields },
  opts
);
targetSchema.index({ employee: 1, month: 1 }, { unique: true });

const adjustmentSchema = new Schema(
  { employee: { ...ref('HrEmployee'), required: true }, month: { type: String, required: true }, label: String, type: { type: String, enum: ['add', 'ded'] }, amount: Number, taxable: { type: Boolean, default: true },
    // The Chart of Accounts account chosen for this adjustment. Not stored = the HR > ERP link mapping decides.
    // accountKey: the HR > ERP link mapping key it was chosen under (keys can share one account).
    account: ref('ChartOfAccount'), accountKey: String, ...audit },
  opts
);

const payrollRunSchema = new Schema(
  {
    month: { type: String, required: true },
    status: { type: String, enum: ['draft', 'review', 'approved', 'closed'], default: 'draft' },
    log: [{ s: String, by: ref('User'), byName: String, at: Date, note: String, _id: false }],
    // Go-live F9/F10/D7: set when the MD who approved this run is the same person who submitted
    // it - a queryable field for the payroll register to show (not just buried in `log[].note`),
    // alongside the mandatory reason services/hr/hrPayrollService.js#approve requires in that case.
    selfApproved: { type: Boolean, default: false },
    rowsBox: { type: String, default: null }, // encrypted frozen payroll_lines, written on close
    closedAt: Date,
    version: { type: Number, default: 0 }, // incremented on every close; payslip PDFs keep each version
    // HR Salary & Budget Overhaul (6 Dec 2026, requirement 6 - "record the rule versions used for
    // every payroll"): the EXACT HrSettings version (tax brackets, exemption, insurance rates,
    // taxMethod, every other configurable rule) resolved by settingsFor() and actually used to
    // compute `rowsBox`, stamped at close time. The frozen rows already preserve the COMPUTED
    // figures; this preserves the provable POINTER to which rule snapshot produced them - even if a
    // later HrSettings version is saved with an effectiveMonth that is now <= this closed month
    // (e.g. a backfilled correction), this stamp is the closed run's own permanent record and is
    // never re-resolved. null on a run closed before this field existed (historical reads unaffected).
    rulesVersion: { id: { type: Schema.Types.ObjectId, ref: 'HrSettings', default: null }, effectiveMonth: String, at: Date, byName: String },
    // ERP posting (one per payroll month). postDate is the accounting date the user chose
    // ("YYYY-MM-DD", the Journal Entry's date) - kept apart from the payroll month itself.
    erp: {
      at: Date, by: ref('User'), byName: String, ok: Boolean, status: Number, reference: String, error: String, attempts: { type: Number, default: 0 }, version: Number,
      postDate: String, journalEntry: { type: Schema.Types.ObjectId, ref: 'JournalEntry' }, expenses: [{ type: Schema.Types.ObjectId, ref: 'Expense' }],
      repairedAt: Date, repairNote: String,
    },
    ...audit,
  },
  opts
);
payrollRunSchema.index({ month: 1 }, { unique: true });

const payslipFileSchema = new Schema(
  { month: String, employee: ref('HrEmployee'), code: String, version: Number, pdf: Buffer, sha256: String, createdBy: ref('User') },
  { timestamps: true }
);
payslipFileSchema.index({ month: 1, employee: 1, version: 1 }, { unique: true });

const emailLogSchema = new Schema(
  { month: String, employee: ref('HrEmployee'), to: String, status: { type: String, enum: ['sent', 'failed'] }, error: String, by: ref('User'), byName: String },
  { timestamps: true }
);

const trainingSchema = new Schema(
  { employee: { ...ref('HrEmployee'), required: true }, kind: String, course: String, provider: String, date: String, hours: Number, exp: String, cost: Number, cert: Boolean, certificateFile: String, ...exampleFields, ...audit },
  opts
);

const assetSchema = new Schema(
  { employee: { ...ref('HrEmployee'), required: true }, type: String, desc: String, serial: String, issued: String, returned: String, cond: String, value: Number, note: String, ...exampleFields, ...audit },
  opts
);

const performanceSchema = new Schema(
  { employee: { ...ref('HrEmployee'), required: true }, cycle: String, date: String, by: String, goals: [{ t: String, w: Number, s: Number, _id: false }], rating: Number, note: String, ...exampleFields, ...audit },
  opts
);

const candidateSchema = new Schema(
  { name: { type: String, required: true }, role: String, dept: String, stage: { type: String, default: 'Applied' }, src: String, phone: String, email: String, offer: Number, start: String, notes: String, employee: ref('HrEmployee'), ...exampleFields, ...audit },
  opts
);

// Settings (spec section 5): versioned - a change keeps the old values with the month they applied
// from, so a reopened month recalculates with the rates of its own time.
// `chosen`: dated-rule keys a user set themselves (payrollEngine.choiceTag / choiceStands).
const settingsSchema = new Schema({ effectiveMonth: { type: String, required: true }, values: { type: Schema.Types.Mixed, default: {} }, chosen: { type: [String], default: [] }, note: String, by: ref('User'), byName: String }, { timestamps: true, minimize: false });
settingsSchema.index({ effectiveMonth: 1, createdAt: 1 });

// HR Salary & Budget Overhaul (6 Dec 2026, Part 2) - a company-wide or department salary budget for
// one calendar year. Versioned the same way Settings is: a correction never edits an already-saved
// budget in place - it deactivates it (isActive: false) and inserts a new document that points back
// at it (supersedes), so the full history of what a department's budget WAS at any point is never
// lost. `getActiveBudget` always reads the one with isActive: true for (scope, department, year).
const hrBudgetSchema = new Schema(
  {
    scope: { type: String, enum: ['company', 'department'], required: true },
    department: { type: String, default: null }, // one of DEPTS; null (and only null) for scope 'company'
    year: { type: Number, required: true },
    annualAmount: { type: Number, required: true, min: 0 },
    note: String,
    isActive: { type: Boolean, default: true },
    supersedes: { type: Schema.Types.ObjectId, ref: 'HrBudget', default: null },
    ...audit,
  },
  opts
);
hrBudgetSchema.index({ scope: 1, department: 1, year: 1, isActive: 1 });

// HR > ERP link account mapping (2 Dec 2026): ONE global mapping for every payroll month - never
// month-versioned (it used to live inside the month's Settings version, so a month before the one
// it was saved in fell back to an older mapping and had to be mapped again). key 'erpMapping'.
const erpConfigSchema = new Schema({ key: { type: String, required: true }, gl: { type: Schema.Types.Mixed, default: {} }, by: ref('User'), byName: String, migratedFrom: String }, { timestamps: true, minimize: false });
erpConfigSchema.index({ key: 1 }, { unique: true });

// Audit log (spec section 10): every write - who, when, before and after. Pay values inside
// before/after are boxed the same way as on the record.
const auditSchema = new Schema(
  { table: String, rowId: String, action: String, before: Schema.Types.Mixed, after: Schema.Types.Mixed, user: ref('User'), userName: String, note: String },
  { timestamps: { createdAt: 'at', updatedAt: false } }
);
auditSchema.index({ table: 1, rowId: 1, at: -1 });

const model = (name, schema, collection) => mongoose.models[name] || mongoose.model(name, schema, collection);

module.exports = {
  HrEmployee: model('HrEmployee', employeeSchema, 'hremployees'),
  HrAttendance: model('HrAttendance', attendanceSchema, 'hrattendances'),
  HrVisit: model('HrVisit', visitSchema, 'hrvisits'),
  HrExpense: model('HrExpense', expenseSchema, 'hrexpenses'),
  HrForm: model('HrForm', formSchema, 'hrforms'),
  HrTarget: model('HrTarget', targetSchema, 'hrtargets'),
  HrAdjustment: model('HrAdjustment', adjustmentSchema, 'hradjustments'),
  HrPayrollRun: model('HrPayrollRun', payrollRunSchema, 'hrpayrollruns'),
  HrPayslipFile: model('HrPayslipFile', payslipFileSchema, 'hrpayslipfiles'),
  HrEmailLog: model('HrEmailLog', emailLogSchema, 'hremaillogs'),
  HrTraining: model('HrTraining', trainingSchema, 'hrtrainings'),
  HrAsset: model('HrAsset', assetSchema, 'hrassets'),
  HrPerformance: model('HrPerformance', performanceSchema, 'hrperformances'),
  HrCandidate: model('HrCandidate', candidateSchema, 'hrcandidates'),
  HrSettings: model('HrSettings', settingsSchema, 'hrsettings'),
  HrBudget: model('HrBudget', hrBudgetSchema, 'hrbudgets'),
  HrErpConfig: model('HrErpConfig', erpConfigSchema, 'hrerpconfigs'),
  HrAudit: model('HrAudit', auditSchema, 'hraudits'),
};
