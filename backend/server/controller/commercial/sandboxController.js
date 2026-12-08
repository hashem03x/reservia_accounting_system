const asyncHandler = require('express-async-handler');
const apiResponse = require('../../utils/apiResponse');
const sandboxService = require('../../services/commercial/sandboxService');

// MD Project Sandbox - thin HTTP layer. Every route is already behind requireCommercialRole('md')
// (routes/commercial/sandboxRoute.js) - this file additionally scopes every read/write to
// req.user._id (sandboxService.js's loadOwned), so one MD's simulations are never visible to
// another, even though only MDs can reach these routes at all.

exports.createSimulation = asyncHandler(async (req, res) => {
  const sim = await sandboxService.createSimulation(req.body || {}, req.user._id);
  res.status(201).json(apiResponse('Simulation created', true, sim));
});

exports.listSimulations = asyncHandler(async (req, res) => {
  const sims = await sandboxService.listSimulations(req.user._id);
  res.status(200).json(apiResponse('Simulations', true, sims));
});

exports.getSimulation = asyncHandler(async (req, res) => {
  const sim = await sandboxService.getSimulation(req.params.id, req.user._id);
  res.status(200).json(apiResponse('Simulation', true, sim));
});

exports.renameSimulation = asyncHandler(async (req, res) => {
  const sim = await sandboxService.renameSimulation(req.params.id, req.user._id, req.body?.name);
  res.status(200).json(apiResponse('Simulation renamed', true, sim));
});

exports.deleteSimulation = asyncHandler(async (req, res) => {
  const result = await sandboxService.deleteSimulation(req.params.id, req.user._id);
  res.status(200).json(apiResponse('Simulation deleted', true, result));
});

exports.duplicateSimulation = asyncHandler(async (req, res) => {
  const sim = await sandboxService.duplicateSimulation(req.params.id, req.user._id, req.body?.name);
  res.status(201).json(apiResponse('Simulation duplicated', true, sim));
});

exports.calculateSimulation = asyncHandler(async (req, res) => {
  const sim = await sandboxService.calculateSimulation(req.params.id, req.user._id, req.body || {});
  res.status(200).json(apiResponse('Simulation calculated', true, sim));
});

exports.addScenario = asyncHandler(async (req, res) => {
  const sim = await sandboxService.addScenario(req.params.id, req.user._id, req.body?.name);
  res.status(201).json(apiResponse('Scenario saved', true, sim));
});

exports.removeScenario = asyncHandler(async (req, res) => {
  const sim = await sandboxService.removeScenario(req.params.id, req.user._id, req.params.scenarioId);
  res.status(200).json(apiResponse('Scenario removed', true, sim));
});

exports.compareScenarios = asyncHandler(async (req, res) => {
  const comparison = await sandboxService.compareScenarios(req.params.id, req.user._id);
  res.status(200).json(apiResponse('Scenario comparison', true, comparison));
});
