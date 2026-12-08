const asyncHandler = require('express-async-handler');
const { setFileHeaders } = require('../../utils/contentDisposition');
const sandboxExport = require('../../services/commercial/sandboxExportService');

// MD Project Sandbox - export. Same file-response convention as the real BOQ export
// (revisionController.js#exportBoq) - every file is generated fresh from the simulation's stored
// `lastResult`, never from client-sent state, and carries the mandatory simulation watermark.

exports.exportXlsx = asyncHandler(async (req, res) => {
  const file = await sandboxExport.buildXlsx(req.params.id, req.user._id);
  setFileHeaders(res, { fileName: file.fileName, contentType: file.contentType, size: file.buffer.length });
  res.status(200).end(file.buffer);
});

exports.exportSummaryPdf = asyncHandler(async (req, res) => {
  const file = await sandboxExport.buildSummaryPdf(req.params.id, req.user._id);
  setFileHeaders(res, { fileName: file.fileName, contentType: file.contentType, size: file.buffer.length });
  res.status(200).end(file.buffer);
});
