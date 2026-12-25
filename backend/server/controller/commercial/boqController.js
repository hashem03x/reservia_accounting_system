// DE-CR-CAT-01 Rev 03 - the project-level BOQ and engineering endpoints: basic-mode lines, the BOQ
// template, import, engine preview and clashes, engineering status and job actuals.
const asyncHandler = require('express-async-handler');
const multer = require('multer');
const xlsx = require('xlsx');
const CommercialProject = require('../../models/commercial/commercialProjectModel');
const CommercialRevision = require('../../models/commercial/commercialRevisionModel');
const ApiError = require('../../utils/apiError');
const apiResponse = require('../../utils/apiResponse');
const categoryRegistry = require('../../utils/commercial/categoryRegistry');
const { scopeSettings } = require('../../utils/commercial/scopeDefaults');
const { waitingOn } = require('../../services/commercial/approvalService');
const revisionService = require('../../services/commercial/revisionService');
const scopeEngine = require('../../services/commercial/scopeEngine');
const jobActuals = require('../../services/commercial/jobActuals');
const pricingConfigService = require('../../services/commercial/pricingConfigService');
const dealEngineSettings = require('../../services/commercial/dealEngineSettings');
const { buildOm } = require('../../services/commercial/omBuild');
const {
  shapeRevisionForRole, shapeProjectForRole, assertEngineeringInputWriteAllowed, canSeeCosts,
  PROJECT_TAB_MATRIX, widestLevel,
} = require('../../utils/commercial/dealEnginePermissions');

// The endpoints are gated on the role before the input is read: an empty input has no key to judge.
exports.requireEngineeringEditor = (req, res, next) => next(widestLevel(PROJECT_TAB_MATRIX.engineeringInputDesign, req.commercialRoles) === 'edit'
  ? undefined : new ApiError('The engineering calculation is for the roles that edit the engineering input.', 403));

/** Scopes, and lines added from the project, belong to option A. */
exports.optionAOnly = (req, res, next) => {
  const key = String(req.query?.option || req.body?.optionKey || 'A').trim().toUpperCase();
  return next(key === 'A' ? undefined : new ApiError(`Not available for option ${key.slice(0, 1)} - this works on option A only.`, 400));
};

const actor = req => ({ roles: req.commercialRoles, userId: req.user._id, userName: req.user.name || null });

async function projectFor(id) {
  await categoryRegistry.load();
  const project = await CommercialProject.findById(id);
  if (!project) throw new ApiError('Deal Engine project not found.', 404);
  return project;
}

function shaped(revision, roles) {
  if (!revision) return null;
  const data = revision.toObject();
  data.waitingOn = waitingOn(revision);
  return shapeRevisionForRole(data, roles);
}

exports.addManualLine = asyncHandler(async (req, res) => {
  const { revision, created } = await revisionService.addProjectLines(req.params.id, [req.body || {}], { ...actor(req), single: true });
  res.status(created ? 201 : 200).json(apiResponse('BOQ line added.', true, shaped(revision, req.commercialRoles)));
});

exports.addBulkLines = asyncHandler(async (req, res) => {
  const lines = req.body?.lines;
  if (!Array.isArray(lines) || !lines.length) throw new ApiError('Send the lines to add: { lines: [...] }.', 400);
  if (lines.length > 200) throw new ApiError('At most 200 lines can be loaded at once.', 400);
  const { added, rejected, revision, created } = await revisionService.addProjectLines(req.params.id, lines, actor(req));
  const message = `${added} line(s) added${rejected.length ? `, ${rejected.length} rejected` : ''}.`;
  res.status(created ? 201 : 200).json(apiResponse(message, true, { added, rejected, revision: shaped(revision, req.commercialRoles) }));
});

const COLUMNS = {
  section: ['section'],
  component: ['component', 'item', 'item name', 'name'],
  customerDescription: ['customer description', 'description'],
  brandModel: ['brand and model', 'brand/model', 'brand', 'model'],
  unit: ['unit'],
  qty: ['qty', 'quantity'],
  unitPrice: ['unit cost', 'unitcost', 'cost', 'unit price'],
  vatBasis: ['vat basis', 'vat'],
  supplierNameTyped: ['supplier'],
  quoteDate: ['quote date'],
  quoteValidUntil: ['valid until', 'quote valid until'],
  zeroCostReason: ['zero cost reason', 'reason for zero'],
  internalNote: ['internal note', 'note'],
};

function parsedLine(row, sections) {
  const cells = Object.fromEntries(Object.entries(row).map(([k, v]) => [String(k).trim().toLowerCase(), v]));
  const line = {};
  for (const [field, names] of Object.entries(COLUMNS)) {
    const name = names.find(n => cells[n] !== undefined && cells[n] !== '');
    if (name === undefined) continue;
    const v = cells[name];
    line[field] = v instanceof Date ? v.toISOString().slice(0, 10) : typeof v === 'string' ? v.trim() : v;
  }
  if (line.section) {
    const wanted = String(line.section).toLowerCase();
    line.section = sections.find(s => [s.key, s.en, s.ar].some(x => x.toLowerCase() === wanted))?.key || line.section;
  }
  if (line.vatBasis) {
    const v = String(line.vatBasis).toLowerCase();
    line.vatBasis = v.startsWith('incl') ? 'incl' : v.startsWith('excl') ? 'excl' : v.replace(/\s+/g, '_');
  }
  return line;
}

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } }).single('file');
exports.receiveLineFile = (req, res, next) => upload(req, res, err => next(err ? new ApiError(err.code === 'LIMIT_FILE_SIZE' ? 'The file is larger than 2 MB.' : 'Send one csv or xlsx file in the field "file".', 400) : undefined));

/** B-09: reads a csv / xlsx file into lines and says what is wrong with each row. Saves nothing. */
exports.parseLines = asyncHandler(async (req, res) => {
  const project = await projectFor(req.params.id);
  const current = await CommercialRevision.findOne({ project: project._id, isCurrent: true }).select('engineeringMode').lean();
  revisionService.assertMayEditLines(req.commercialRoles, current ? current.engineeringMode === 'basic' : true);
  if (!req.file) throw new ApiError('Send one csv or xlsx file in the field "file".', 400);
  let rows;
  try {
    const isCsv = /\.csv$/i.test(req.file.originalname);
    const book = isCsv ? xlsx.read(req.file.buffer.toString('utf8').replace(/^\uFEFF/, ''), { type: 'string', raw: true }) : xlsx.read(req.file.buffer, { type: 'buffer', cellDates: true });
    rows = xlsx.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { defval: '' });
  } catch {
    throw new ApiError('The file could not be read - send a csv or xlsx file.', 400);
  }
  if (!rows.length) throw new ApiError('The file has no rows under its header.', 400);
  if (rows.length > 200) throw new ApiError('At most 200 lines can be loaded at once.', 400);
  const sections = categoryRegistry.sectionsFor(project.category);
  const check = await revisionService.lineChecker({ project, category: project.category, basic: true, roles: req.commercialRoles });
  const accepted = [];
  const out = [];
  for (const [i, row] of rows.entries()) {
    const line = parsedLine(row, sections);
    const errors = [];
    try {
      const clean = await check(line, { manualLines: accepted }); // eslint-disable-line no-await-in-loop
      accepted.push(clean);
    } catch (err) {
      if (!err.operational) throw err;
      errors.push(err.message);
    }
    out.push({ row: i + 2, line, errors });
  }
  res.status(200).json(apiResponse('File read', true, { rows: out }));
});

async function siteContext(project) {
  const config = await pricingConfigService.getEffectiveConfig(project._id);
  return { scopes: scopeSettings(config), areaSettings: dealEngineSettings.engineSettings(config) };
}

/** "Load the BOQ template": the category's full line list with today's rate where one is entered. */
exports.getBoqTemplate = asyncHandler(async (req, res) => {
  if (widestLevel(PROJECT_TAB_MATRIX.boqLines, req.commercialRoles) === 'hidden') throw new ApiError('You do not have access to the BOQ of this deal.', 403);
  const project = await projectFor(req.params.id);
  const engine = scopeEngine.engineFor(project.category);
  let lines = [];
  if (engine) {
    const { areaSettings } = await siteContext(project);
    const { locate } = require('../../utils/commercial/regions'); // eslint-disable-line global-require
    const rates = await scopeEngine.ratesFor(project, locate(project.region, project.area || null, areaSettings));
    const showCosts = canSeeCosts(req.commercialRoles);
    lines = engine.TEMPLATE.map(t => {
      const parts = t.rateMix || (t.rateKey ? [{ rateKey: t.rateKey, perUnit: 1 }] : null);
      const found = parts ? parts.map(p => ({ ...rates(p.rateKey), perUnit: p.perUnit })) : [];
      const priced = found.length && found.every(r => r.unitPrice !== null);
      const note = found.some(r => r.unitPrice === null) ? 'Rate not entered' : found.some(r => r.expired) ? 'Price outdated' : null;
      return {
        templateCode: t.templateCode, section: t.section, component: t.component, customerDescription: t.customerDescription, unit: t.unit, rateKey: t.rateKey || null,
        unitCost: showCosts && priced ? Math.round(found.reduce((s, r) => s + r.unitPrice * r.perUnit, 0) * 100) / 100 : null, note,
      };
    });
  }
  res.status(200).json(apiResponse('BOQ template', true, { sections: categoryRegistry.sectionsFor(project.category), lines }));
});

/** The category and engine input of one preview / clash request. */
function scopeRequest(project, body) {
  const key = body?.scopeKey && body.scopeKey !== 'main' ? body.scopeKey : null;
  if (key && !scopeEngine.SCOPE_CATEGORY[key]) throw new ApiError('The scope must be lighting or water_heating.', 400);
  const category = key ? scopeEngine.SCOPE_CATEGORY[key] : categoryRegistry.canonical(body?.category || project.category);
  if (!body?.engineeringInput || typeof body.engineeringInput !== 'object') throw new ApiError('Send the engineering input.', 400);
  return { key, category, input: body.engineeringInput };
}

async function calculate(project, { key, category, input }) {
  const context = await siteContext(project);
  const built = await scopeEngine.buildScope(category, input, { project, ...context, combinedWithPv: !!key && categoryRegistry.isPv(project.category), scopeKey: key, strict: false });
  scopeEngine.applyContingency(built.lines);
  return { ...built, scopes: context.scopes };
}

exports.previewEngineering = asyncHandler(async (req, res) => {
  const project = await projectFor(req.params.id);
  assertEngineeringInputWriteAllowed(req.commercialRoles, req.body?.engineeringInput);
  const request = scopeRequest(project, req.body);
  const built = await calculate(project, request);
  const om = built.om ? buildOm({ oms: [{ scopeKey: request.key || 'main', om: built.om }], lines: built.lines, netOf: () => null, category: request.category, scopes: built.scopes }) : null;
  const lines = built.lines.map(({ contingency, placeholder, ...line }) => line);
  const data = shapeRevisionForRole({ boqLines: lines, engineeringResult: built.result, engineeringWarnings: built.warnings, ...(om ? { omBuild: om } : {}) }, req.commercialRoles);
  res.status(200).json(apiResponse('Preview - nothing was saved.', true, { result: data.engineeringResult, warnings: data.engineeringWarnings, errors: built.errors, lines: data.boqLines, om: data.omBuild || null }));
});

/** B-16: the sections where typed lines and calculated lines would both be on the BOQ. */
exports.findClashes = asyncHandler(async (req, res) => {
  const project = await projectFor(req.params.id);
  assertEngineeringInputWriteAllowed(req.commercialRoles, req.body?.engineeringInput);
  const request = scopeRequest(project, req.body);
  const revision = await CommercialRevision.findOne({ project: project._id, isCurrent: true }).lean();
  const manual = (revision?.boqLines || []).filter(l => l.source === 'manual' && (l.scopeKey || 'main') === (request.key || 'main'));
  let pairs = [];
  if (manual.length) {
    // PV sections are not comparable with engine sections; only the two engines have them.
    const built = scopeEngine.engineFor(request.category) ? await calculate(project, request) : { lines: [] };
    const generated = built.lines.filter(l => typeof l.qty === 'number' && l.qty > 0);
    const costs = canSeeCosts(req.commercialRoles);
    const brief = l => ({ component: l.component, qty: l.qty, unit: l.unit, ...(costs ? { total: l.total } : {}) });
    pairs = [...new Set(manual.map(l => l.section || 'other'))]
      .map(section => ({
        section,
        manual: manual.filter(l => (l.section || 'other') === section).map(l => ({ _id: l.manualLineId, manualLineId: l.manualLineId, ...brief(l) })),
        generated: generated.filter(l => l.section === section).map(brief),
      }))
      .filter(p => p.generated.length);
  }
  res.status(200).json(apiResponse('Clashes', true, { pairs }));
});

const STATUSES = ['Not started', 'In progress', 'Complete', 'Not needed'];

/** Every error the engines still report on the stored inputs, completion-only ones included. */
async function engineeringErrors(project, revision) {
  const main = revision.category || project.category;
  const requests = [];
  if (scopeEngine.engineFor(main)) requests.push({ key: null, category: main, input: revision.engineeringInput });
  for (const s of revision.extraScopes || []) requests.push({ key: s.key, category: s.category, input: s.engineeringInput });
  const errors = [];
  for (const request of requests) errors.push(...(await calculate(project, request)).errors); // eslint-disable-line no-await-in-loop
  return errors;
}

exports.setEngineeringStatus = asyncHandler(async (req, res) => {
  const project = await projectFor(req.params.id);
  if (project.outcome === 'Won') throw new ApiError(`Deal ${project.dealNumber || ''} is Won - the engineering status can no longer change.`, 400);
  const { status } = req.body || {};
  const reason = String(req.body?.reason || '').trim().slice(0, 500);
  if (!STATUSES.includes(status)) throw new ApiError(`Status must be one of: ${STATUSES.join(', ')}.`, 400);
  const engineer = req.commercialRoles.some(r => r === 'technical' || r === 'md');
  if (status === 'Not needed') {
    if (!engineer) throw new ApiError('Only an engineer or the MD can mark engineering as not needed.', 403);
    if (!reason) throw new ApiError('Give the reason why engineering is not needed.', 400);
  } else if (widestLevel(PROJECT_TAB_MATRIX.engineeringInputDesign, req.commercialRoles) !== 'edit') {
    throw new ApiError('The engineering status is set by the engineer or the MD.', 403);
  }
  if (status === 'Complete') {
    const revision = await CommercialRevision.findOne({ project: project._id, isCurrent: true }).lean();
    if (!revision || revision.engineeringMode === 'basic' || revision.status === 'Draft') throw new ApiError('Calculate the engineering first, or mark it "Not needed".', 400);
    const errors = await engineeringErrors(project, revision);
    if (errors.length) throw new ApiError(`Engineering cannot be marked complete: ${errors.map(e => `${e.field}: ${e.message}`).join(' ')}`, 400, { errors });
  }
  const from = project.engineeringStatus || null;
  Object.assign(project, { engineeringStatus: status, engineeringStatusReason: reason || undefined, engineeringStatusBy: req.user._id, engineeringStatusByName: req.user.name || null, engineeringStatusAt: new Date() });
  project.editHistory.push({ at: new Date(), by: req.user._id, byName: req.user.name || null, changes: [{ field: 'engineeringStatus', from, to: status }], kind: 'edit' });
  await project.save();
  res.status(200).json(apiResponse(`Engineering status: ${status}.`, true, shapeProjectForRole(project.toObject(), req.commercialRoles)));
});

exports.saveJobActuals = asyncHandler(async (req, res) => {
  if (!req.commercialRoles.some(r => ['md', 'commercial_director', 'technical'].includes(r))) throw new ApiError('Job actuals are entered by the engineer, the S&C Director or the MD.', 403);
  const data = await jobActuals.save(req.params.id, req.body, actor(req));
  res.status(200).json(apiResponse('Job actuals saved.', true, data));
});
