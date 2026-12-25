const mongoose = require('mongoose');
const ApiError = require('../../utils/apiError');
const CommercialSandboxSimulation = require('../../models/commercial/commercialSandboxSimulationModel');
const { calculateDeal } = require('./revisionService');
const { getNextSimulationCode } = require('./sandboxCodeService');
const categoryRegistry = require('../../utils/commercial/categoryRegistry');
const { resolveProjectRegion, canonicalCountry, COMMERCIAL_COUNTRIES } = require('../../utils/commercial/regions');

// MD Project Sandbox (Deal Engine simulation feature, 8 Dec 2026) - a private BOQ/pricing
// simulation environment. Calls ONLY `revisionService.calculateDeal` (the shared calculation
// core - see its own header comment) and reads/writes ONLY CommercialSandboxSimulation. On
// purpose, this file never imports projectCodeService, dealNumberService, dealEngineLeadService,
// wonToErpService, createPrService, approvalService, CommercialProject or CommercialRevision -
// that absence IS the isolation guarantee (see test/commercial/sandboxService.test.js, which
// asserts those collections and Counter sequences are untouched by every function below).

const SUMMARY_FIELDS = 'simCode name category country region status lastCalculatedAt createdAt updatedAt lastResult.boqTotal lastResult.pricing.cogs lastResult.pricing.netExclVat lastResult.pricing.grossProfit lastResult.pricing.grossProfitPct lastResult.pricing.designKwp scenarios';

function assertCategory(category) {
  if (!categoryRegistry.isKnown(category)) throw new ApiError(`Category must be one of: ${categoryRegistry.names({ activeOnly: true }).join(', ')}.`, 400);
}

function assertOwnerId(id) {
  if (!mongoose.isValidObjectId(id)) throw new ApiError('Simulation not found.', 404);
}

/** Only the owning MD may ever see or touch their own simulation - never another MD's. */
async function loadOwned(id, userId) {
  assertOwnerId(id);
  const sim = await CommercialSandboxSimulation.findOne({ _id: id, createdBy: userId });
  if (!sim) throw new ApiError('Simulation not found.', 404);
  return sim;
}

async function createSimulation({ name, category, country, region }, userId) {
  assertCategory(category);
  const trimmedName = String(name || '').trim().slice(0, 200) || `${category} simulation`;
  let resolvedCountry = null;
  let resolvedRegion = null;
  if (country) {
    resolvedCountry = canonicalCountry(country);
    if (!resolvedCountry) throw new ApiError(`Country "${country}" is not a Deal Engine country. Choose one of: ${COMMERCIAL_COUNTRIES.join(', ')}.`, 400);
    const r = resolveProjectRegion(resolvedCountry, region);
    if (r.error) throw new ApiError(r.error, 400);
    resolvedRegion = r.region;
  }
  const simCode = await getNextSimulationCode();
  return CommercialSandboxSimulation.create({ simCode, name: trimmedName, createdBy: userId, category, country: resolvedCountry, region: resolvedRegion });
}

async function listSimulations(userId) {
  return CommercialSandboxSimulation.find({ createdBy: userId }).select(SUMMARY_FIELDS).sort({ updatedAt: -1 }).lean();
}

async function getSimulation(id, userId) {
  return (await loadOwned(id, userId)).toObject();
}

async function renameSimulation(id, userId, name) {
  const trimmed = String(name || '').trim().slice(0, 200);
  if (!trimmed) throw new ApiError('Give the simulation a name.', 400);
  const sim = await loadOwned(id, userId);
  sim.name = trimmed;
  await sim.save();
  return sim;
}

async function deleteSimulation(id, userId) {
  const sim = await loadOwned(id, userId);
  await sim.deleteOne();
  return { simCode: sim.simCode };
}

async function duplicateSimulation(id, userId, name) {
  const source = await loadOwned(id, userId);
  const simCode = await getNextSimulationCode();
  return CommercialSandboxSimulation.create({
    simCode,
    name: String(name || '').trim().slice(0, 200) || `${source.name} (copy)`,
    createdBy: userId,
    category: source.category,
    country: source.country,
    region: source.region,
    engineeringInput: source.engineeringInput,
    pricingOverrides: source.pricingOverrides,
    lastResult: source.lastResult,
    lastCalculatedAt: source.lastCalculatedAt,
    status: source.status,
    // Scenarios are the whole point of duplicating ("fork this and try something different") -
    // carried forward as a fresh copy, never a shared reference to the source's array.
    scenarios: (source.scenarios || []).map(s => ({ name: s.name, engineeringInput: s.engineeringInput, pricingOverrides: s.pricingOverrides, result: s.result, createdAt: s.createdAt })),
  });
}

/**
 * Recalculates the simulation through the EXACT SAME calculation core a real Deal Engine project
 * uses - calculateDeal() - and stores the inputs and the result on the simulation. Nothing else is
 * touched: no Price Book write, no project/revision created, no approval/ERP side effect.
 */
async function calculateSimulation(id, userId, { engineeringInput, pricingOverrides, country, region } = {}) {
  const sim = await loadOwned(id, userId);
  if (engineeringInput !== undefined) sim.engineeringInput = engineeringInput;
  if (pricingOverrides !== undefined) sim.pricingOverrides = pricingOverrides;
  if (country !== undefined) {
    const resolvedCountry = country ? canonicalCountry(country) : null;
    if (country && !resolvedCountry) throw new ApiError(`Country "${country}" is not a Deal Engine country. Choose one of: ${COMMERCIAL_COUNTRIES.join(', ')}.`, 400);
    sim.country = resolvedCountry;
  }
  if (region !== undefined) sim.region = region || null;
  if (sim.country) {
    const r = resolveProjectRegion(sim.country, sim.region);
    if (r.error) throw new ApiError(r.error, 400);
    sim.region = r.region;
  }

  const result = await calculateDeal({
    category: sim.category,
    country: sim.country,
    region: sim.region,
    engineeringInput: sim.engineeringInput,
    pricingOverrides: sim.pricingOverrides,
    userId,
  });

  sim.lastResult = result;
  sim.lastCalculatedAt = new Date();
  sim.status = 'calculated';
  sim.markModified('engineeringInput');
  sim.markModified('pricingOverrides');
  sim.markModified('lastResult');
  await sim.save();
  return sim;
}

/** Snapshots the simulation's CURRENT inputs/result as a named, frozen scenario - compare, don't lose. */
async function addScenario(id, userId, name) {
  const sim = await loadOwned(id, userId);
  if (!sim.lastResult) throw new ApiError('Calculate the simulation before saving it as a scenario.', 400);
  const trimmed = String(name || '').trim().slice(0, 120) || `Scenario ${sim.scenarios.length + 1}`;
  sim.scenarios.push({ name: trimmed, engineeringInput: sim.engineeringInput, pricingOverrides: sim.pricingOverrides, result: sim.lastResult });
  await sim.save();
  return sim;
}

async function removeScenario(id, userId, scenarioId) {
  const sim = await loadOwned(id, userId);
  const before = sim.scenarios.length;
  sim.scenarios = sim.scenarios.filter(s => String(s._id) !== String(scenarioId));
  if (sim.scenarios.length === before) throw new ApiError('Scenario not found.', 404);
  await sim.save();
  return sim;
}

/** The comparison table (spec 2.6): every saved scenario PLUS the simulation's current live state. */
async function compareScenarios(id, userId) {
  const sim = await loadOwned(id, userId);
  const rowOf = (name, result) => ({
    name,
    kWp: result?.pricing?.designKwp ?? null,
    boqTotal: result?.boqTotal ?? null,
    cogs: result?.pricing?.cogs ?? null,
    sellingPrice: result?.pricing?.netExclVat ?? null,
    grossProfit: result?.pricing?.grossProfit ?? null,
    grossProfitPct: result?.pricing?.grossProfitPct ?? null,
    lineCount: result?.boqLines?.length ?? null,
  });
  const rows = sim.scenarios.map(s => rowOf(s.name, s.result));
  if (sim.lastResult) rows.push(rowOf('Current', sim.lastResult));
  return { simCode: sim.simCode, name: sim.name, rows };
}

module.exports = { createSimulation, listSimulations, getSimulation, renameSimulation, deleteSimulation, duplicateSimulation, calculateSimulation, addScenario, removeScenario, compareScenarios };
