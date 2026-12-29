const asyncHandler = require('express-async-handler');
const apiResponse = require('../../utils/apiResponse');
const service = require('../../services/commercial/gpAdjustmentService');

// Roles always come from the authenticated user's own Commercial memberships (commercialAccess.js).
const ctx = req => ({ user: req.user, userId: req.user._id, roles: req.commercialRoles });
const send = (res, message, data) => res.status(200).json(apiResponse(message, true, data));

exports.getAdjustment = asyncHandler(async (req, res) => send(res, 'GP adjustment', await service.getAdjustment(req.params.id, ctx(req))));

exports.preview = asyncHandler(async (req, res) => send(res, 'GP preview', await service.previewAdjustment(req.params.id, req.body || {}, ctx(req))));

exports.submit = asyncHandler(async (req, res) => {
  const result = await service.submitAdjustment(req.params.id, req.body || {}, ctx(req));
  send(res, result.applied ? 'The GP adjustment was applied.' : 'Sent to the Managing Director for approval.', result);
});

exports.decide = asyncHandler(async (req, res) => {
  const result = await service.decideRequest(req.params.requestId, req.body || {}, ctx(req));
  send(res, result.request.status === 'approved' ? 'The GP request was approved and applied.' : 'The GP request was rejected.', result);
});

exports.withdraw = asyncHandler(async (req, res) => send(res, 'The GP request was withdrawn.', await service.withdrawRequest(req.params.requestId, ctx(req))));
