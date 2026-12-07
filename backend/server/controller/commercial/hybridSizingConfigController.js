const asyncHandler = require('express-async-handler');
const apiResponse = require('../../utils/apiResponse');
const hybridSizingConfig = require('../../services/commercial/hybridSizingConfigService');

// Hybrid Sizing and Feasibility Rules (6 Dec 2026 completion) - global configuration, read by any
// Deal Engine member (requireCommercialAccess, applied router-wide), managed by the MD only. The
// MD-only gate for every write is enforced in hybridSizingConfigService.js itself (assertCanManage),
// never only here or only on the frontend - the service refuses even if this layer is bypassed.

exports.getGlobalConfig = asyncHandler(async (req, res) => {
  const config = await hybridSizingConfig.getActiveConfig();
  res.status(200).json(apiResponse('Hybrid sizing and feasibility rules', true, { ...config, canManage: hybridSizingConfig.canManageHybridRules(req.user) }));
});
exports.updateGlobalConfig = asyncHandler(async (req, res) => {
  const body = req.body || {};
  const config = await hybridSizingConfig.updateConfig(body, { user: req.user, userId: req.user._id, userName: req.user.name || null, note: body.note });
  console.info(`[Commercial] Hybrid sizing rules v${config.version} saved by user ${req.user._id}`);
  res.status(200).json(apiResponse('Hybrid sizing and feasibility rules saved. New calculations use it; existing revisions keep the rules they were sized with.', true, config));
});
exports.getGlobalHistory = asyncHandler(async (req, res) => {
  res.status(200).json(apiResponse('Hybrid sizing rules history', true, await hybridSizingConfig.history()));
});

/* ---------- Project-specific Hybrid Rules (6 Dec 2026 completion) ----------
 * The same rules, scoped to ONE project: global defaults, with only this project's OWN overrides on
 * top. Read: any Deal Engine member. Write: MD only - enforced in the service, not just here. */
exports.getProjectConfig = asyncHandler(async (req, res) => {
  const view = await hybridSizingConfig.getProjectConfigView(req.params.id);
  res.status(200).json(apiResponse('Project Hybrid sizing rules', true, { ...view, canManage: hybridSizingConfig.canManageHybridRules(req.user) && !view.project.archived }));
});
exports.updateProjectConfig = asyncHandler(async (req, res) => {
  const body = req.body || {};
  await hybridSizingConfig.updateProjectConfig(req.params.id, body, { user: req.user, userId: req.user._id, userName: req.user.name || null, note: body.note });
  const view = await hybridSizingConfig.getProjectConfigView(req.params.id);
  console.info(`[Commercial] project ${req.params.id} Hybrid sizing rules v${view.scope?.projectVersion} saved by user ${req.user._id}`);
  res.status(200).json(apiResponse('Project Hybrid sizing rules saved. This project only - new calculations use it; existing revisions keep their own frozen snapshot.', true, view));
});
exports.resetProjectConfig = asyncHandler(async (req, res) => {
  const body = req.body || {};
  await hybridSizingConfig.resetProjectConfig(req.params.id, { ruleKeys: body.all === true ? null : body.ruleKeys, note: body.note, user: req.user, userId: req.user._id, userName: req.user.name || null });
  res.status(200).json(apiResponse(body.all === true ? 'Project Hybrid sizing rules reset to the global defaults.' : 'Rule reset to the global default.', true, await hybridSizingConfig.getProjectConfigView(req.params.id)));
});
exports.getProjectHistory = asyncHandler(async (req, res) => {
  res.status(200).json(apiResponse('Project Hybrid sizing rules history', true, await hybridSizingConfig.getProjectHistory(req.params.id, Number(req.query.limit) || 50)));
});
