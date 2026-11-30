const asyncHandler = require('express-async-handler');
const ApiError = require('../../utils/apiError');
const apiResponse = require('../../utils/apiResponse');
const proposalService = require('../../services/commercial/proposalService');
const { assertCanAccessProposal, assertCanIssueProposal, PRICING_ROLES } = require('../../utils/commercial/dealEnginePermissions');

// Deal Engine C12-C17. The internal copy (priced BOQ, pricing stack, approval log) is for the MD,
// the Commercial Director and Sales - checked here from the DB-loaded membership
// (req.commercialRole). Marketing stays customer-copy-only (go-live: "cannot access the internal
// proposal copy").
// Pricing confidentiality (26 Nov 2026): exactly the pricing roles - BDM no longer.
const INTERNAL_ROLES = PRICING_ROLES;
// 30 Nov 2026 (Part B3 / Part C): printing a DRAFT proposal is the BDM's (MD full; the S&C Director
// keeps it from the 23 Nov matrix). The Sales Engineer and the Marketing Coordinator may view issued
// proposals but not print drafts.
const DRAFT_PRINT_ROLES = ['md', 'bdm', 'commercial_director'];
// The Technical Engineer sees "the final issued proposal only": the customer copy of an issued
// proposal, never a draft, the internal copy or the release check.
const ISSUED_ONLY_ROLES = ['technical'];
const canSeeIssued = roles => (roles || []).some(r => ISSUED_ONLY_ROLES.includes(r));
function assertCanSeeIssuedProposal(roles) {
  try {
    assertCanAccessProposal(roles);
  } catch (e) {
    if (!canSeeIssued(roles)) throw e;
  }
}

function copyFor(req) {
  const copy = req.query.copy === 'internal' ? 'internal' : 'customer';
  // R13: widest right across every role the user holds, not just the first.
  if (copy === 'internal' && !(req.commercialRoles || []).some(r => INTERNAL_ROLES.includes(r))) {
    throw new ApiError('The internal copy (with prices and the pricing stack) is for the MD, the Commercial Director and Sales.', 403);
  }
  return copy;
}

function sendPdf(res, pdf, filename) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.status(200).send(pdf);
}

const crmRoleOf = user => (Array.isArray(user?.systemMemberships) ? user.systemMemberships.find(m => m.system === 'CRM' && m.isActive)?.role : null) || null;

// R2/R12: the whole Proposal tab is Hidden to Technical/Procurement/Member (A1/A12/A13) - a direct
// API request from one of them must be refused exactly like the UI would hide the tab.
exports.issueProposal = asyncHandler(async (req, res) => {
  assertCanIssueProposal(req.commercialRoles);
  const proposal = await proposalService.issueProposal(req.params.revisionId, {
    userId: req.user._id,
    userName: req.user.name || null,
    crmRole: crmRoleOf(req.user),
    commercialRole: req.commercialRole,
    releaseOverrideNote: req.body?.releaseOverrideNote || null,
  });
  res.status(201).json(apiResponse('Proposal issued successfully', true, proposal));
});

exports.releaseCheck = asyncHandler(async (req, res) => {
  assertCanAccessProposal(req.commercialRoles);
  res.status(200).json(apiResponse('Release check', true, await proposalService.releaseCheck(req.params.revisionId)));
});

exports.previewProposal = asyncHandler(async (req, res) => {
  assertCanAccessProposal(req.commercialRoles);
  if (!(req.commercialRoles || []).some(r => DRAFT_PRINT_ROLES.includes(r))) {
    throw new ApiError('Printing a Draft proposal is for the BDM (and the MD / S&C Director). The proposal can be viewed once it is issued.', 403);
  }
  const copy = copyFor(req);
  const { pdf, proposalNumber } = await proposalService.previewProposal(req.params.revisionId, { copy });
  sendPdf(res, pdf, `DRAFT-${proposalNumber}${copy === 'internal' ? '-internal' : ''}.pdf`);
});

exports.getProposalPdf = asyncHandler(async (req, res) => {
  assertCanSeeIssuedProposal(req.commercialRoles);
  const copy = copyFor(req);
  const { pdf, proposal } = await proposalService.getProposalPdf(req.params.id, { copy });
  sendPdf(res, pdf, `${proposal.proposalNumber}${copy === 'internal' ? '-internal' : ''}.pdf`);
});

exports.listProposalsForProject = asyncHandler(async (req, res) => {
  assertCanSeeIssuedProposal(req.commercialRoles);
  const proposals = await proposalService.listProposalsForProject(req.params.projectId);
  // Issued-only roles get the list of issued proposals without the priced snapshots (the PDF itself is
  // the customer document they may open).
  const issuedOnly = canSeeIssued(req.commercialRoles) && !(req.commercialRoles || []).some(r => r !== 'technical' && PRICING_ROLES.includes(r));
  const data = issuedOnly
    ? proposals.map(p => {
        const o = typeof p.toObject === 'function' ? p.toObject() : { ...p };
        for (const k of ['boqLinesSnapshot', 'pricingSnapshot', 'feasibilitySnapshot']) delete o[k];
        return o;
      })
    : proposals;
  res.status(200).json(apiResponse('Proposals retrieved successfully', true, data));
});
