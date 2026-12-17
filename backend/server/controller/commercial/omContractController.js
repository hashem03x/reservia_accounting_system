const asyncHandler = require('express-async-handler');
const apiResponse = require('../../utils/apiResponse');
const omContractService = require('../../services/commercial/omContractService');
const { omProposalData, renderOmProposalPdf } = require('../../services/commercial/omProposalPdf');
const { getActiveConfig } = require('../../services/commercial/pricingConfigService');
const { canSeePricing } = require('../../utils/commercial/dealEnginePermissions');
const { COST_LINE_TYPES, OM_TIERS, OM_TERMS, OM_SEGMENTS, TIER_LABELS, SEGMENT_LABELS } = require('../../utils/commercial/omPolicy');

// Developer Note Rev 01, Part A (DE-CR-OM-01) - O&M contracts. Mounted at /api/v1/commercial/om-contracts
// behind the Deal Engine's own access check; every write checks the role again in the service, and O&M
// price / cost / GP figures go to the selling roles only (same confidentiality rule as EPC).

const ctx = req => ({ user: req.user, roles: req.commercialRoles || [] });
const shape = (req, c) => omContractService.shapeForRole(c, canSeePricing(req.commercialRoles));

exports.policy = asyncHandler(async (req, res) => {
  const { policy, leversSource } = await omContractService.pricingContext();
  const selling = canSeePricing(req.commercialRoles);
  res.status(200).json(apiResponse('O&M policy', true, {
    tiers: OM_TIERS.map(t => ({ value: t, label: TIER_LABELS[t], scope: policy.scope[t] })),
    segments: OM_SEGMENTS.map(s => ({ value: s, label: SEGMENT_LABELS[s] })),
    terms: OM_TERMS,
    costLineTypes: Object.entries(COST_LINE_TYPES).map(([value, v]) => ({ value, ...v })),
    ...(selling ? { ratesEgpPerKwpYear: policy.ratesEgpPerKwpYear, minimumFeeEgp: policy.minimumFeeEgp, leversSource, escalationPct: policy.escalationPct } : {}),
    paymentTerms: policy.paymentTerms,
    renewalReminderDays: policy.renewalReminderDays,
  }));
});

exports.list = asyncHandler(async (req, res) => {
  const rows = await omContractService.list(req.query);
  res.status(200).json(apiResponse('O&M contracts', true, rows.map(r => shape(req, r))));
});

exports.get = asyncHandler(async (req, res) => {
  res.status(200).json(apiResponse('O&M contract', true, shape(req, await omContractService.get(req.params.id))));
});

exports.createStandalone = asyncHandler(async (req, res) => {
  const c = await omContractService.createStandalone(req.body, ctx(req));
  res.status(201).json(apiResponse(`O&M project ${c.code} created`, true, shape(req, c)));
});

exports.createFromProject = asyncHandler(async (req, res) => {
  const c = await omContractService.createFromProject(req.params.projectId, req.body, ctx(req));
  res.status(201).json(apiResponse(`O&M contract ${c.dealNumber} added - the EPC project is unchanged`, true, shape(req, c)));
});

exports.update = asyncHandler(async (req, res) => {
  res.status(200).json(apiResponse('O&M contract saved', true, shape(req, await omContractService.update(req.params.id, req.body, ctx(req)))));
});

exports.approve = asyncHandler(async (req, res) => {
  res.status(200).json(apiResponse('O&M contract approved', true, shape(req, await omContractService.approve(req.params.id, req.body, ctx(req)))));
});

exports.issue = asyncHandler(async (req, res) => {
  res.status(200).json(apiResponse('O&M proposal issued', true, shape(req, await omContractService.issue(req.params.id, ctx(req)))));
});

exports.won = asyncHandler(async (req, res) => {
  res.status(200).json(apiResponse('O&M contract Won - service contract created', true, shape(req, await omContractService.markWon(req.params.id, req.body, ctx(req)))));
});

exports.lost = asyncHandler(async (req, res) => {
  res.status(200).json(apiResponse('O&M contract marked Lost', true, shape(req, await omContractService.markLost(req.params.id, req.body, ctx(req)))));
});

exports.pdf = asyncHandler(async (req, res) => {
  if (!canSeePricing(req.commercialRoles)) {
    res.status(403).json({ status: 'fail', message: 'The O&M proposal carries the fee - it is for the selling roles.' });
    return;
  }
  const contract = await omContractService.get(req.params.id);
  const config = await getActiveConfig();
  const data = omProposalData(contract, { settings: config.proposal, policy: config.engine.om, customerName: contract.customer?.name });
  const buffer = await renderOmProposalPdf(data, { draft: !['Issued', 'Won'].includes(contract.status) });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${contract.dealNumber}.pdf"`);
  res.status(200).send(buffer);
});

exports.customerProjects = asyncHandler(async (req, res) => {
  res.status(200).json(apiResponse('Customer projects', true, await omContractService.customerProjects(req.params.customerId)));
});

exports.renewals = asyncHandler(async (req, res) => {
  res.status(200).json(apiResponse('O&M renewals due', true, await omContractService.renewalsDue(req.query.on)));
});

exports.summary = asyncHandler(async (req, res) => {
  if (!canSeePricing(req.commercialRoles)) {
    res.status(403).json({ status: 'fail', message: 'O&M revenue is selling information.' });
    return;
  }
  res.status(200).json(apiResponse('O&M revenue', true, await omContractService.omSummary()));
});
