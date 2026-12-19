const asyncHandler = require('express-async-handler');
const ApiError = require('../../utils/apiError');
const apiResponse = require('../../utils/apiResponse');
const { setFileHeaders } = require('../../utils/contentDisposition');
const { decodeUploadName } = require('../../utils/uploadFileName');
const { hasActiveErpMembership } = require('../../utils/systemAccess');
const attachmentService = require('../../services/files/attachmentService');
const WorkflowInstance = require('../../models/workflow/workflowInstanceModel');
const engine = require('../../services/workflow/workflowEngine');
const queries = require('../../services/workflow/workflowQueryService');
const definitions = require('../../services/workflow/workflowDefinitionService');
const access = require('../../services/workflow/workflowAccess');
const { STAGE_ACTIONS, ASSIGNABLE_ROLES } = require('../../services/workflow/workflowConstants');

const ok = (res, message, data, status = 200, pagination) => res.status(status).json(apiResponse(message, true, data, pagination));

exports.requireErp = (req, res, next) => (hasActiveErpMembership(req.user) ? next() : next(new ApiError('You do not have access to the ERP system. Contact your administrator.', 403)));
exports.requireAdmin = (req, res, next) => (access.isWorkflowAdmin(req.user) ? next() : next(new ApiError('Only an administrator can manage workflows.', 403)));

// ---- settings (administrators)
exports.listModules = asyncHandler(async (req, res) => ok(res, 'Workflow modules', { modules: await definitions.listModules(), roles: ASSIGNABLE_ROLES, actions: STAGE_ACTIONS }));
exports.assignableUsers = asyncHandler(async (req, res) => ok(res, 'Users', await definitions.assignableUsers()));
exports.createDefinition = asyncHandler(async (req, res) => ok(res, 'Workflow version created', await definitions.createVersion(req.body || {}, req.user), 201));
exports.getDefinition = asyncHandler(async (req, res) => ok(res, 'Workflow version', await definitions.getVersion(req.params.id)));
exports.updateDefinition = asyncHandler(async (req, res) => {
  const { name, description, stages, updatedAt } = req.body || {};
  await definitions.updateVersion(req.params.id, { name, description, stages, updatedAt }, req.user);
  ok(res, 'Workflow version saved', await definitions.getVersion(req.params.id));
});
exports.activateDefinition = asyncHandler(async (req, res) => {
  await definitions.activateVersion(req.params.id, req.user);
  ok(res, 'Workflow activated', await definitions.getVersion(req.params.id));
});
exports.deactivateDefinition = asyncHandler(async (req, res) => {
  await definitions.deactivateVersion(req.params.id, req.user);
  ok(res, 'Workflow deactivated', await definitions.getVersion(req.params.id));
});
exports.deleteDefinition = asyncHandler(async (req, res) => {
  await definitions.deleteVersion(req.params.id, req.user);
  ok(res, 'Workflow version deleted');
});
exports.migrate = asyncHandler(async (req, res) => {
  const { instanceIds, dryRun } = req.body || {};
  ok(res, dryRun ? 'Migration preview' : 'Documents moved', await engine.migrate(req.params.id, { instanceIds, dryRun: dryRun === true }, req.user));
});

// ---- documents
exports.entryPoints = asyncHandler(async (req, res) => ok(res, 'Workflow entry points', await queries.entryPoints(req.user)));
exports.summary = asyncHandler(async (req, res) => ok(res, 'Workflow summary', await queries.summary(req.user)));
exports.list = asyncHandler(async (req, res) => {
  const { data, pagination } = await queries.list(req.query, req.user);
  ok(res, 'Workflow documents', data, 200, pagination);
});
exports.detail = asyncHandler(async (req, res) => ok(res, 'Workflow document', await queries.detail(req.params.id, req.user)));
exports.byDocument = asyncHandler(async (req, res) => ok(res, 'Workflow document', await queries.byDocument(req.params.module, req.params.documentId, req.user)));
exports.history = asyncHandler(async (req, res) => ok(res, 'Workflow history', await queries.history(req.params.id, { stage: req.query.stage }, req.user)));

exports.start = asyncHandler(async (req, res) => {
  const { module: moduleKey, data, action, comment, requestId } = req.body || {};
  const instance = await engine.start({ module: moduleKey, data, action, comment, requestId }, req.user);
  ok(res, 'Document saved', await queries.detail(instance._id, req.user), 201);
});
exports.adopt = asyncHandler(async (req, res) => {
  const instance = await engine.adopt(req.body?.module, req.body?.documentId, req.user);
  ok(res, 'Document added to the workflow', await queries.detail(instance._id, req.user), 201);
});
exports.act = asyncHandler(async (req, res) => {
  const { comment, toStage, assignee, revision, requestId, data } = req.body || {};
  const instance = await engine.act(req.params.id, req.params.action, { user: req.user, comment, toStage, assignee, revision, requestId, data });
  ok(res, 'Done', await queries.detail(instance._id, req.user));
});

// ---- supporting files (kept with the document; who may add or remove them is who may edit it now)
async function editable(req) {
  const { instance, definition } = await queries.loadVisible(req.params.id, req.user);
  const verdict = access.evaluateActions(req.user, instance, definition).edit;
  if (verdict !== true) throw new ApiError(verdict.message, verdict.status);
  return { instance, definition };
}
const touch = instance => WorkflowInstance.updateOne({ _id: instance._id }, { $set: { lastActivityAt: new Date() } });

exports.listAttachments = asyncHandler(async (req, res) => {
  const { instance } = await queries.loadVisible(req.params.id, req.user);
  const data = await attachmentService.listAttachments('workflow-instances', instance._id);
  res.status(200).json({ results: data.length, data, limits: { maxBytes: attachmentService.maxBytes(), maxFiles: attachmentService.maxFiles() } });
});
// Runs before the upload is parsed, so a file from somebody who may not attach is never read.
exports.guardEditable = asyncHandler(async (req, res, next) => {
  await editable(req);
  next();
});
exports.uploadAttachments = asyncHandler(async (req, res) => {
  const { instance, definition } = await editable(req);
  const files = (req.files || []).map(f => ({ ...f, originalname: decodeUploadName(f.originalname) }));
  const data = await attachmentService.uploadAttachments({ ownerKey: 'workflow-instances', ownerId: instance._id, files, userId: req.user._id });
  await engine.log(instance, definition, { action: 'attachment_added', user: req.user, from: instance.currentStage, to: instance.currentStage, metadata: { files: files.map(f => f.originalname) } });
  await touch(instance);
  ok(res, 'Attachment uploaded', data, 201);
});
async function ownFile(req, instance) {
  const { attachment } = await attachmentService.getAttachment(req.params.attachmentId);
  if (attachment.ownerType !== 'WorkflowInstance' || String(attachment.owner) !== String(instance._id)) throw new ApiError('Attachment not found.', 404);
  return attachment;
}
exports.downloadAttachment = asyncHandler(async (req, res) => {
  const { instance } = await queries.loadVisible(req.params.id, req.user);
  const attachment = await ownFile(req, instance);
  const { stream, size } = await attachmentService.openFile(attachment);
  setFileHeaders(res, { fileName: attachment.originalName, contentType: attachment.contentType, size, inline: req.query.inline === '1' || req.query.inline === 'true' });
  stream.on('error', err => (res.headersSent ? res.destroy(err) : res.status(500).json({ success: false, message: 'Could not read the attachment.' })));
  stream.pipe(res);
});
exports.deleteAttachment = asyncHandler(async (req, res) => {
  const { instance, definition } = await editable(req);
  const attachment = await ownFile(req, instance);
  await attachmentService.deleteAttachment(attachment);
  await engine.log(instance, definition, { action: 'attachment_removed', user: req.user, from: instance.currentStage, to: instance.currentStage, metadata: { files: [attachment.originalName] } });
  await touch(instance);
  ok(res, 'Attachment removed', { _id: attachment._id });
});
