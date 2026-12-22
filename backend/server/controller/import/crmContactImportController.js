const fs = require('fs').promises;
const asyncHandler = require('express-async-handler');
const ApiError = require('../../utils/apiError');
const apiResponse = require('../../utils/apiResponse');
const exportToCsv = require('../../utils/exportToCsv');
const schema = require('../../utils/validators/import/crmContactImportSchema');
const { parseFile, suggestMapping, previewContactImport, commitContactImport, importHistory } = require('../../services/crm/contactImportService');

// Reservia CRM Contacts tab (Developer Request, 22 Dec 2026, section 3). Three steps, each its own
// request (the frontend re-uploads the SAME selected file every step - this codebase never trusts a
// file to persist on disk between requests, see middleware/uploadImageMiddleware.js's own comment on
// why uploads land in an ephemeral temp dir):
//   1. POST .../parse   - raw headers + a sample of rows + a best-guess column mapping.
//   2. POST .../preview - the chosen mapping applied, every row validated, duplicates flagged.
//   3. POST .../commit  - re-validates independently, then writes (request: never trust a client's
//      "this was valid in preview" claim - matches services/csvImport/csvImportRunner.js's own rule).

const cleanupTempFile = req => fs.unlink(req.file.path).catch(() => {});

function parseMappingBody(req) {
  if (!req.body.mapping) throw new ApiError('A column mapping is required.', 400);
  try {
    const mapping = typeof req.body.mapping === 'string' ? JSON.parse(req.body.mapping) : req.body.mapping;
    if (!mapping || typeof mapping !== 'object') throw new Error('not an object');
    return mapping;
  } catch {
    throw new ApiError('The column mapping could not be read - it must be valid JSON.', 400);
  }
}

exports.sampleCrmContacts = asyncHandler(async (req, res) => {
  await exportToCsv(res, 'reservia-crm-contacts-template.csv', schema.headers, [schema.exampleRow]);
});

exports.formatGuide = require('../../utils/csvImport/formatGuide').formatGuideHandler(schema, 'reservia-crm-contacts-format-guide.csv');

exports.parseCrmContacts = asyncHandler(async (req, res, next) => {
  if (!req.file) return next(new ApiError('Please upload a .csv or .xlsx file.', 400));
  try {
    const { headers, rows } = await parseFile(req.file);
    res.status(200).json(
      apiResponse('File parsed successfully', true, {
        headers,
        totalRows: rows.length,
        sampleRows: rows.slice(0, 10),
        suggestedMapping: suggestMapping(headers),
      })
    );
  } finally {
    await cleanupTempFile(req);
  }
});

exports.previewCrmContacts = asyncHandler(async (req, res, next) => {
  if (!req.file) return next(new ApiError('Please upload a .csv or .xlsx file.', 400));
  try {
    const mapping = parseMappingBody(req);
    const result = await previewContactImport(req.file, mapping);
    res.status(200).json(apiResponse('Preview generated successfully', true, result));
  } finally {
    await cleanupTempFile(req);
  }
});

exports.commitCrmContacts = asyncHandler(async (req, res, next) => {
  if (!req.file) return next(new ApiError('Please upload a .csv or .xlsx file.', 400));
  try {
    const mapping = parseMappingBody(req);
    const duplicateResolution = ['skip', 'merge', 'update'].includes(req.body.duplicateResolution) ? req.body.duplicateResolution : 'skip';
    const { created, updated, skipped, failed, totalRows } = await commitContactImport(req.file, mapping, {
      duplicateResolution,
      userId: req.user._id,
      fileName: req.file.originalname,
    });
    if (created.length === 0 && updated.length === 0 && skipped.length === 0) {
      return next(new ApiError('No contacts could be imported - every row failed validation.', 400, { validationErrors: failed }));
    }
    const status = failed.length > 0 ? 207 : 201;
    res.status(status).json(apiResponse('Contacts imported.', true, { created, updated, skipped, failed, totalRows }));
  } finally {
    await cleanupTempFile(req);
  }
});

// request section 3: "Import log showing how many rows were added, updated or rejected" - the
// history of past commits (preview never writes a log entry - see contactImportService.js).
exports.importHistory = asyncHandler(async (req, res) => {
  const history = await importHistory(50);
  res.status(200).json(apiResponse('Import history', true, history));
});
