const ApiError = require('../../utils/apiError');
const CommercialRevision = require('../../models/commercial/commercialRevisionModel');
const CommercialApproval = require('../../models/commercial/commercialApprovalModel');
const CommercialProject = require('../../models/commercial/commercialProjectModel');
const User = require('../../models/userModel');
const { roleLabel, canSeePricing } = require('../../utils/commercial/dealEnginePermissions');
const { fingerprints, changedParts } = require('../../utils/commercial/approvalFingerprint');
const auditService = require('../system/auditService');
const { getOptions } = require('./revisionOptions');
const { unpricedLines, isQuoted, inBase } = require('../../utils/commercial/boqLineRules');
const { gpApprovalProblem } = require('../../utils/commercial/gpRule');

// Reservia Deal Engine - the approval workflow. Everything is enforced HERE (server side, from the
// authenticated user's own Commercial roles) - the Approvals tab only reflects it.
//
// WORKFLOW 2 (26 Nov 2026, MD instruction) - strict, sequential, three stages:
//   Stage 1  Technical Approval            -> 'technical'
//   Stage 2  Sales / BDM Approval          -> 'sales' (on a deal they own - existing rule), 'bdm'
//   Stage 3  Final Commercial Approval     -> 'commercial_director' or 'md' (the MD only when the
//                                             deal is above the MD value threshold - existing rule)
//   Fully Approved = all three Approved, in that order -> APPROVED FOR ISSUE.
// Stage 3 is stored in the revision's `md` field (and API stage "MD"/"STAGE3") so existing data and
// links keep working.
//
// Rules: no stage before the previous one is Approved; only the stage's roles; one person decides
// at most one stage of a revision (segregation of duties - existing policy); a rejection needs a
// reason; a decision is one atomic conditional update (a duplicate or concurrent request finds the
// stage already decided and gets a 409, never a second record). A recalculation resets only the
// approvals whose underlying data changed (invalidateForChanges) - technical -> all three, customer
// inputs -> Stages 2-3, prices -> Stage 3 - and a fully approved revision that changes stops being
// approved. Every decision and reset is an append-only CommercialApproval record.
//
// WORKFLOW 1 (legacy): revisions priced before workflow 2 keep the earlier 2-stage + MD rules until
// their next recalculation, which resets their sign-offs and moves them to workflow 2.
//
// WORKFLOW 3 (30 Nov 2026 developer requirements, Part C - current for every new calculation):
//   Stage 1  Technical                    -> Sales Engineer OR Technical Engineer, one signature
//                                            (a Sales Engineer only on a deal they own)
//   Stage 2  Commercial                   -> BOTH the BDM AND the S&C Director (two signatures)
//   MD sign-off (stored in `md`)          -> the MD only, and only when needed: net above EGP 1.5M
//                                            excl. VAT, a BOQ line discounted below cost, or gross
//                                            profit below the GP floor (decision D-7). The MD never
//                                            signs Stage 1 or 2.
//   Fully approved = Stage 1 and Stage 2 Approved (+ MD when needed). One person signs at most one
//   stage of a revision. ANY change to a signed revision (engineering, BOQ line, category addition,
//   discount, price) resets all its sign-offs. Revisions on workflow 2 keep its rules until their
//   next recalculation, which resets their sign-offs and moves them to workflow 3.

const STAGE_FIELD = { STAGE1: 'stage1', STAGE2: 'stage2', MD: 'md' };
const STAGE_ORDER = ['STAGE1', 'STAGE2', 'MD'];

const STAGE_ROLES_V2 = { STAGE1: ['technical'], STAGE2: ['sales', 'bdm'], MD: ['commercial_director', 'md'] };
const STAGE_LABEL_V2 = { STAGE1: 'Stage 1 - Technical Approval', STAGE2: 'Stage 2 - Sales / BDM Approval', MD: 'Stage 3 - Final Commercial Approval' };

const STAGE_ROLES_V3 = { STAGE1: ['sales', 'technical'], STAGE2: ['bdm', 'commercial_director'], MD: ['md'] };
const STAGE_LABEL_V3 = { STAGE1: 'Stage 1 - Technical', STAGE2: 'Stage 2 - Commercial (BDM and S&C Director)', MD: 'MD sign-off' };
// Stage 2 of workflow 3 is complete only when EVERY one of these roles has approved.
const STAGE2_SIGNERS_V3 = ['bdm', 'commercial_director'];
const CURRENT_WORKFLOW = 3;

// Legacy (workflow 1) routing - unchanged.
const STAGE_ROLES = { STAGE1: ['sales', 'technical', 'bdm'], STAGE2: ['commercial_director'], MD: ['md'] };
const STAGE_LABEL = { STAGE1: 'Stage 1', STAGE2: 'Stage 2', MD: 'MD sign-off' };

// isV2: the sequential STAGE1 -> STAGE2 -> MD structure (workflows 2 and 3); isV3: the 30 Nov rules.
const isV2 = revision => revision.approvalWorkflow === 2 || revision.approvalWorkflow === 3;
const isV3 = revision => revision.approvalWorkflow === 3;
const rolesFor = (revision, stage) => (isV3(revision) ? STAGE_ROLES_V3 : isV2(revision) ? STAGE_ROLES_V2 : STAGE_ROLES)[stage];
const labelFor = (revision, stage) => (isV3(revision) ? STAGE_LABEL_V3 : isV2(revision) ? STAGE_LABEL_V2 : STAGE_LABEL)[stage];
const stageRoleLabel = (revision, stage) => rolesFor(revision, stage).map(roleLabel).join(isV3(revision) && stage === 'STAGE2' ? ' and ' : ' or ');

const GP_FLOOR_DEFAULT = 0.15; // ASSUMPTION per the brief section 9 - confirm with Ahmed
const MD_THRESHOLD_EGP_DEFAULT = 1500000; // brief section 9 / CRM rule

function computeMdRequired(netExclVat, mdThreshold = MD_THRESHOLD_EGP_DEFAULT) {
  return netExclVat > mdThreshold;
}

/**
 * Workflow 3: why this revision needs the MD's sign-off ([] = it does not). Net above the threshold
 * (Part C), a BOQ line discounted below its cost (Part A3; lines flagged `belowCost` by the pricing),
 * or gross profit below the GP floor (decision D-7: an explicit MD override instead of a dead end).
 */
/** One option's gross margin under the current definition (net - COGS) / net - never net of the sales bonus. */
function gpPctOfOption(opt) {
  // eslint-disable-next-line global-require
  return opt?.pricing ? require('./commercialPricingService').withGrossProfit(opt.pricing).grossProfitPct ?? null : null;
}

/**
 * The revision's gross margin for approval-tier purposes. Deal Engine Change Request DE-CR-OPT-01
 * (14 Dec 2026), Part 1 section 5: "the approval tier must be determined by the option with the
 * LOWEST GP%" - when the revision holds more than one option, this is the minimum across all of
 * them; a revision with 0-1 options is exactly the figure this function always returned (no change).
 */
function gpPctOf(revision) {
  const opts = getOptions(revision);
  if (opts.length <= 1) return gpPctOfOption(opts[0] || revision);
  const values = opts.map(gpPctOfOption).filter(v => v != null);
  return values.length ? Math.min(...values) : null;
}

// DE-CR-CAT-01 5.3: the floor the revision was priced under (35% for lighting, water heating and
// basic mode); an engineered PV revision has none stored and keeps 15%.
const gpFloorOf = opt => opt?.pricingConfigApplied?.levers?.gpFloorPct ?? GP_FLOOR_DEFAULT;
const belowGpFloor = (gpPct, floor) => require('./commercialPricingService').isBelowGpFloor(gpPct, floor); // eslint-disable-line global-require
const isBelowFloor = opt => gpPctOfOption(opt) != null && belowGpFloor(gpPctOfOption(opt), gpFloorOf(opt));
const pctText = v => `${Math.round(v * 10000) / 100}%`;

function optionsOf(revision) {
  const opts = getOptions(revision);
  return opts.length ? opts : [revision];
}

function mdSignoffReasons(revision) {
  const reasons = [];
  const opts = getOptions(revision);
  const threshold = revision.mdThresholdOverride ?? MD_THRESHOLD_EGP_DEFAULT;
  // Part 1 section 5: MD sign-off is required when ANY option's net price exceeds the threshold, or
  // ANY option has a line discounted below cost - not just the option a user happens to be viewing.
  const overThreshold = opts.filter(o => computeMdRequired(o.pricing?.netExclVat ?? 0, threshold));
  if (overThreshold.length) {
    const label = opts.length > 1 ? `Option${overThreshold.length > 1 ? 's' : ''} ${overThreshold.map(o => o.key).join(', ')}: n` : 'N';
    reasons.push(`${label}et price above EGP ${threshold.toLocaleString('en-US')} excl. VAT`);
  }
  for (const opt of opts) {
    const below = (opt.boqLines || []).filter(l => l && l.belowCost === true);
    if (below.length) reasons.push(`${opts.length > 1 ? `Option ${opt.key}: d` : 'D'}iscount below cost on: ${below.map(l => l.component).join(', ')}`);
  }
  const low = optionsOf(revision).find(isBelowFloor);
  if (low) reasons.push(`Gross profit below the ${pctText(gpFloorOf(low))} floor${opts.length > 1 ? ' (lowest-GP option)' : ''}`);
  // D10: a Stage 1 / Stage 2 signature given above the signer's own net approval limit.
  const overLimit = [];
  if (revision.stage1 && revision.stage1.status === 'Approved' && revision.stage1.aboveOwnLimitEgp != null) overLimit.push({ name: revision.stage1.approverName, limit: revision.stage1.aboveOwnLimitEgp });
  for (const s of (revision.stage2 && revision.stage2.signatures) || []) if (s.status === 'Approved' && s.aboveOwnLimitEgp != null) overLimit.push({ name: s.approverName, limit: s.aboveOwnLimitEgp });
  for (const o of overLimit) reasons.push(`Net price above ${o.name || 'the signer'}'s approval limit of EGP ${Number(o.limit).toLocaleString('en-US')}`);
  return reasons;
}

/**
 * Developer Note Rev 01, P6 (17 Dec 2026): one approval for the whole option set. The tier is taken
 * from the LOWEST-GP option (gpPctOf), and the MD sign-off still applies when ANY option needs it
 * (mdSignoffReasons - stricter, never relaxed). Per option: its GP, whether it alone would need the
 * MD, and why. null for a revision with 0-1 options (nothing to explain).
 */
function optionTierSummary(revision) {
  const opts = getOptions(revision);
  if (opts.length <= 1) return null;
  const threshold = revision.mdThresholdOverride ?? MD_THRESHOLD_EGP_DEFAULT;
  const perOption = opts.map(o => {
    const gpPct = gpPctOfOption(o);
    const reasons = [];
    if (computeMdRequired(o.pricing?.netExclVat ?? 0, threshold)) reasons.push(`net price above EGP ${threshold.toLocaleString('en-US')} excl. VAT`);
    if ((o.boqLines || []).some(l => l && l.belowCost === true)) reasons.push('a BOQ line discounted below cost');
    if (isBelowFloor(o)) reasons.push(`gross profit below the ${pctText(gpFloorOf(o))} floor`);
    return { key: o.key, name: o.name || o.key, isRecommended: !!o.isRecommended, gpPct, mdRequired: reasons.length > 0, reasons, tier: reasons.length ? 'Stage 1 + Stage 2 + MD sign-off' : 'Stage 1 + Stage 2' };
  });
  const priced = perOption.filter(p => p.gpPct != null);
  const setter = priced.length ? priced.reduce((low, p) => (p.gpPct < low.gpPct ? p : low)) : null;
  const mdRequired = mdSignoffReasons(revision).length > 0;
  return {
    optionCount: opts.length,
    setBy: setter ? { key: setter.key, name: setter.name, gpPct: setter.gpPct } : null,
    text: setter ? `Tier set by option ${setter.key}, GP ${(setter.gpPct * 100).toFixed(1)}%` : 'Tier set by the lowest-GP option (no option is priced yet)',
    tier: mdRequired ? 'Stage 1 + Stage 2 + MD sign-off' : 'Stage 1 + Stage 2',
    note: `One approval covers all ${opts.length} options. Any change to any option resets it.`,
    perOption,
  };
}

/**
 * Developer Note Rev 01, P1: the Opportunity Executive Review - for a deal above the MD threshold
 * (EGP 1.5M by default, any option), the options side by side with the figures the MD signs on.
 * Selling roles only (it carries prices, GP and EBITDA); null otherwise or for a single option.
 */
function executiveReview(revision, roles, { project = null, omPolicy = null } = {}) {
  const opts = getOptions(revision);
  if (opts.length <= 1 || !canSeePricing(roles)) return null;
  const threshold = revision.mdThresholdOverride ?? MD_THRESHOLD_EGP_DEFAULT;
  if (!opts.some(o => computeMdRequired(o.pricing?.netExclVat ?? 0, threshold))) return null;
  // eslint-disable-next-line global-require
  const { optionCapacity } = require('./revisionOptions');
  // eslint-disable-next-line global-require
  const { withGrossProfit } = require('./commercialPricingService');
  const tiers = optionTierSummary(revision);
  return {
    thresholdEgp: threshold,
    tierText: tiers?.text || null,
    options: opts.map(o => {
      const p = o.pricing ? withGrossProfit(o.pricing) : {};
      const h = o.feasibility?.headline || null;
      const t = tiers?.perOption.find(x => x.key === o.key);
      return {
        key: o.key, name: o.name || o.key, isRecommended: !!o.isRecommended, includeInProposal: o.includeInProposal !== false,
        ...optionCapacity(o),
        yearlyGenerationKwh: h?.year1GenerationKwh ?? null,
        netExclVat: p.netExclVat ?? null, grossInclVat: p.grossInclVat ?? null, perKwpExclVat: p.perKwpExclVat ?? null,
        paybackLabel: h?.paybackLabel ?? null, cogs: p.cogs ?? null, grossProfitPct: p.grossProfitPct ?? null, ebitdaPctOfNet: p.ebitdaPctOfNet ?? null,
        tier: t?.tier || null, mdReasons: t?.reasons || [],
        // Client retest 18 Dec 2026: the option's O&M section (same omOfferFor as the BOQ card and the
        // proposal) - a separate annual fee, not part of the EPC price, COGS or GP above.
        ...omReviewFields(o, project, omPolicy),
      };
    }),
  };
}

/** The O&M columns of one Executive Review row (all null/false when the option has no O&M section). */
function omReviewFields(option, project, omPolicy) {
  // eslint-disable-next-line global-require
  const { omComparisonFields } = require('./proposalService');
  if (!omPolicy) return omComparisonFields(null);
  // eslint-disable-next-line global-require
  return omComparisonFields(require('./omSection').omOfferFor(option, project, omPolicy));
}

/** optionTierSummary for a role: GP figures for the selling roles only (pricing confidentiality). */
function optionTierSummaryForRole(revision, roles) {
  const summary = optionTierSummary(revision);
  if (!summary || canSeePricing(roles)) return summary;
  return {
    ...summary,
    setBy: summary.setBy ? { key: summary.setBy.key, name: summary.setBy.name } : null,
    text: summary.setBy ? `Tier set by option ${summary.setBy.key} (lowest gross profit)` : summary.text,
    perOption: summary.perOption.map(({ gpPct, reasons, ...rest }) => rest),
  };
}

/** Workflow 3, Stage 2: the roles that have approved so far, and the ones still missing. */
function stage2Progress(revision) {
  const sigs = (revision.stage2 && revision.stage2.signatures) || [];
  const approved = STAGE2_SIGNERS_V3.filter(r => sigs.some(s => s.role === r && s.status === 'Approved'));
  return { approved, missing: STAGE2_SIGNERS_V3.filter(r => !approved.includes(r)), signatures: sigs };
}

/**
 * F-03: every line that blocks approval, release and the proposal - blank cost, or a cost of 0 with no
 * reason - across every option. Each entry's `message` names the line. Used by proposalService too.
 */
function unpricedRevisionLines(revision, options = getOptions(revision)) {
  return options.flatMap(o => unpricedLines(o.boqLines).map(u => ({
    ...u,
    optionKey: o.key || 'A',
    optionName: o.name || null,
    message: options.length > 1 ? `Option ${o.key}: ${u.message}` : u.message,
  })));
}

/** T-04: in basic mode a typed line also needs who does it - a supplier, a Price Book item or own work. */
function missingSupplierLines(revision) {
  return optionsOf(revision).filter(o => o.engineeringMode === 'basic').flatMap(o => (o.boqLines || [])
    .filter(l => l.source === 'manual' && isQuoted(l) && !l.materialItemKey && !l.ownWork && !l.supplierNameTyped && !l.supplierName && !l.supplierCode)
    .map(l => ({ component: l.component, message: `"${l.component}" has no supplier` })));
}

/** Every priced line was made optional or excluded: there is nothing to sell at the base price. */
function noBaseOffer(option) {
  const lines = option.boqLines || [];
  return lines.some(l => !inBase(l)) && !lines.some(l => inBase(l) && l.total > 0);
}

/** Options priced below the GP that needs the MD's own approval first, without a valid one. */
function gpApprovalProblems(revision) {
  const opts = optionsOf(revision);
  return opts.map(o => ({ key: o.key, problem: gpApprovalProblem(o) })).filter(x => x.problem).map(x => (opts.length > 1 ? `Option ${x.key}: ${x.problem}` : x.problem));
}

/** Why an approval can not be given yet (text), or null. */
function approvalBlockedByLines(revision) {
  if (revision.engineeringMode === 'basic' && !(revision.boqLines || []).length) return 'The BOQ has no lines.';
  const lines = unpricedRevisionLines(revision);
  const unsupplied = missingSupplierLines(revision);
  const why = [];
  if (lines.length) why.push(`${lines.map(l => l.message).join('; ')}. Price ${lines.length > 1 ? 'these lines' : 'this line'}, set the quantity to 0, or give the reason for a true 0.`);
  if (unsupplied.length) why.push(`${unsupplied.map(l => l.message).join('; ')}. Choose the supplier, or mark it as own work.`);
  if (optionsOf(revision).some(noBaseOffer)) why.push('No priced line is Included, so there is no base offer. Include at least one priced line.');
  why.push(...gpApprovalProblems(revision));
  return why.length ? why.join(' ') : null;
}

/**
 * The lines that stop a NEW release. F-03 / T-26: a revision already released keeps it while its
 * sign-offs stand; anything that resets them stores NOT RELEASED, which ends the protection.
 */
function releaseBlockingLines(revision) {
  return revision.releaseStatus === 'APPROVED FOR ISSUE' ? [] : unpricedRevisionLines(revision);
}

function computeReleaseStatus(revision) {
  if (revision.status === 'Draft') return 'NOT RELEASED';
  if (releaseBlockingLines(revision).length || gpApprovalProblems(revision).length) return 'NOT RELEASED';
  if (isV3(revision)) {
    const s1 = revision.stage1?.status === 'Approved';
    const s2 = revision.stage2?.status === 'Approved';
    const md = !mdSignoffReasons(revision).length || revision.md?.status === 'Approved';
    return s1 && s2 && md ? 'APPROVED FOR ISSUE' : 'NOT RELEASED';
  }
  const gpOk = optionsOf(revision).every(o => !belowGpFloor(gpPctOfOption(o) ?? 0, gpFloorOf(o)));
  if (isV2(revision)) {
    return STAGE_ORDER.every(s => revision[STAGE_FIELD[s]]?.status === 'Approved') && gpOk ? 'APPROVED FOR ISSUE' : 'NOT RELEASED';
  }
  const stage1Ok = revision.stage1.status === 'Approved' && gpOk;
  const stage2Ok = revision.stage2.status === 'Approved';
  const mdOk = !revision.mdRequired || revision.md.status === 'Approved';
  return stage1Ok && stage2Ok && mdOk ? 'APPROVED FOR ISSUE' : 'NOT RELEASED';
}

/** The deal's place in the workflow, in words (also recorded before/after on every audit record). */
function workflowStatus(revision) {
  if (revision.status === 'Draft') return 'Draft - recalculation required';
  if (!isV2(revision)) {
    if (revision.stage1.status === 'Rejected' || revision.stage2.status === 'Rejected' || revision.md.status === 'Rejected') return 'Rejected (earlier workflow)';
    return revision.releaseStatus === 'APPROVED FOR ISSUE' ? 'Fully Approved' : 'Awaiting approval (earlier workflow)';
  }
  const [s1, s2, s3] = STAGE_ORDER.map(s => revision[STAGE_FIELD[s]]?.status);
  if (isV3(revision)) {
    if (s1 === 'Rejected') return 'Returned for technical revisions';
    if (s1 !== 'Approved') return 'Awaiting Stage 1 (Sales or Technical Engineer)';
    if (s2 === 'Rejected') return 'Returned for revisions (Stage 2)';
    if (s2 !== 'Approved') {
      const { missing } = stage2Progress(revision);
      return `Awaiting Stage 2 (${missing.map(roleLabel).join(' and ')})`;
    }
    if (mdSignoffReasons(revision).length) {
      if (s3 === 'Rejected') return 'Returned for revisions (MD)';
      if (s3 !== 'Approved') return 'Awaiting MD sign-off';
    }
    return 'Fully Approved';
  }
  if (s1 === 'Rejected') return 'Returned for technical revisions';
  if (s1 !== 'Approved') return 'Awaiting Technical Approval';
  if (s2 === 'Rejected') return 'Returned for revisions (Sales / BDM)';
  if (s2 !== 'Approved') return 'Awaiting Sales / BDM Approval';
  if (s3 === 'Rejected') return 'Returned for revisions (Final Commercial)';
  if (s3 !== 'Approved') return 'Awaiting Final Commercial Approval';
  return 'Fully Approved';
}

/** Keeps the project's list-view rollups in step with its current revision (QA U5). */
async function syncProjectRollups(revision) {
  await CommercialProject.updateOne(
    { _id: revision.project, currentRevision: revision._id },
    {
      $set: {
        engineeringApprovalRollup: revision.stage1.status === 'Approved' ? 'APPROVED' : 'PENDING',
        commercialApprovalRollup: revision.releaseStatus === 'APPROVED FOR ISSUE' ? 'APPROVED' : 'PENDING',
      },
    }
  );
}

/** The "Waiting on" line: the next sign-off this revision needs, or null when fully approved. */
function waitingOn(revision) {
  if (revision.status === 'Draft') return 'Recalculation (the revision is in Draft)';
  for (const stage of STAGE_ORDER) {
    if (!isV2(revision) && stage === 'MD' && !revision.mdRequired) continue;
    if (isV3(revision) && stage === 'MD' && !mdSignoffReasons(revision).length) continue;
    if (revision[STAGE_FIELD[stage]].status !== 'Approved') {
      if (isV3(revision) && stage === 'STAGE2') return `${labelFor(revision, stage)} - ${stage2Progress(revision).missing.map(roleLabel).join(' and ')}`;
      return `${labelFor(revision, stage)} - ${stageRoleLabel(revision, stage)}`;
    }
  }
  return null;
}

/**
 * Why `user` (with these Commercial roles) can NOT decide `stage` of `revision` right now, or null if
 * they can. One function for the decision itself and for the Approvals tab's buttons, so the two
 * can never disagree. `ownerId` is the deal owner (for the Sales Engineer rule).
 */
function refusal(revision, stage, { userId, roles = [], ownerId = null }) {
  const no = (reason, code) => ({ reason, code });
  if (!STAGE_FIELD[stage]) return no(`Unknown approval stage "${stage}".`, 400);
  const allowed = rolesFor(revision, stage);
  const actingRole = roles.find(r => allowed.includes(r));
  if (!actingRole) return no(`${labelFor(revision, stage)} can only be signed by ${stageRoleLabel(revision, stage)}.`, 403);
  if (!revision.isCurrent) return no('This revision has been superseded and is read-only.', 400);
  if (revision.status === 'Draft') return no(`This revision is in Draft (${revision.invalidationReason || 'its inputs changed'}). Recalculate it on the Engineering Input tab before signing.`, 400);
  const field = STAGE_FIELD[stage];
  if (revision[field].status !== 'Pending') return no(`${labelFor(revision, stage)} has already been decided (${revision[field].status}). Change the pricing or inputs to reopen it.`, 409);
  if (isV3(revision) && stage === 'STAGE2') {
    const sigs = revision.stage2.signatures || [];
    if (sigs.some(s => s.role === actingRole)) return no(`${roleLabel(actingRole)} has already signed Stage 2 of this revision - it now needs ${stage2Progress(revision).missing.map(roleLabel).join(' and ')}.`, 409);
    if (sigs.some(s => String(s.approver) === String(userId))) return no('You already signed Stage 2 of this revision - the other signature must come from a different person.', 403);
  }
  if (isV3(revision) && stage === 'MD' && !mdSignoffReasons(revision).length) {
    return no('MD sign-off is not required for this revision (net not above EGP 1.5M, no discount below cost, gross profit not below the floor).', 400);
  }
  const idx = STAGE_ORDER.indexOf(stage);
  for (const prev of STAGE_ORDER.slice(0, idx)) {
    if (!isV2(revision) && prev === 'MD') continue;
    if (revision[STAGE_FIELD[prev]].status !== 'Approved') return no(`${labelFor(revision, stage)} cannot be decided until ${labelFor(revision, prev)} is Approved.`, 400);
  }
  // Sales Engineer: only on a deal they own (existing policy; BDM is not owner-scoped).
  const ownerStage = isV3(revision) ? 'STAGE1' : isV2(revision) ? 'STAGE2' : 'STAGE1';
  if (stage === ownerStage && actingRole === 'sales' && !roles.some(r => r !== 'sales' && allowed.includes(r))) {
    if (!ownerId || String(ownerId) !== String(userId)) return no(`You can only sign ${labelFor(revision, stage)} on a deal you own. This deal has a different owner (or none set).`, 403);
  }
  // Segregation of duties: one person, one stage per revision (no exception).
  for (const other of STAGE_ORDER) {
    if (other === stage) continue;
    const o = revision[STAGE_FIELD[other]];
    const signedOther = (o?.approver && String(o.approver._id || o.approver) === String(userId) && o.status !== 'Pending')
      || (o?.signatures || []).some(s => String(s.approver) === String(userId));
    if (signedOther) {
      return no(`You already signed ${labelFor(revision, other)} of this revision - ${labelFor(revision, stage)} must be signed by a different person.`, 403);
    }
  }
  if (isV2(revision) && !isV3(revision) && stage === 'MD') {
    const mdRequired = computeMdRequired(revision.pricing?.netExclVat ?? 0, revision.mdThresholdOverride ?? MD_THRESHOLD_EGP_DEFAULT);
    if (mdRequired && !roles.includes('md')) return no('This deal is above the MD approval threshold - the final commercial approval must be given by the MD.', 403);
  }
  if (!isV2(revision) && stage === 'MD') {
    const mdRequired = computeMdRequired(revision.pricing.netExclVat, revision.mdThresholdOverride ?? MD_THRESHOLD_EGP_DEFAULT);
    if (!mdRequired) return no('MD sign-off is not required for this revision (net price is not above the MD threshold).', 400);
  }
  return null;
}

/**
 * Stage 2 (commercial): a manual BOQ supplier choice whose offer is no longer valid must be replaced or
 * reset to Best Price first (boqSupplierSelection.js) - the line is only priced at Best Price meanwhile.
 */
function supplierSelectionProblems(revision) {
  // eslint-disable-next-line global-require
  // Developer Note Rev 01: every option of the set (one approval covers them all).
  const opts = getOptions(revision);
  // eslint-disable-next-line global-require
  const { selectionBlockers } = require('./boqSupplierSelection');
  if (opts.length <= 1) return selectionBlockers(revision.boqLines);
  return opts.flatMap(o => selectionBlockers(o.boqLines).map(p => `Option ${o.key}: ${p}`));
}

/** boqService.js#verifyAcCableSizing - a no-op ({ ok: true }) for categories without an AC feeder. */
async function acCableSizingCheck(revision, project) {
  if (!project) return { applicable: false, ok: true, problems: [] };
  // eslint-disable-next-line global-require
  return require('./boqService').verifyAcCableSizing(revision, project);
}

/** Why the user can NOT decide the stage now (text), or null. */
function cannotDecideReason(revision, stage, ctx) {
  return refusal(revision, stage, ctx)?.reason || null;
}

function actingRoleFor(revision, stage, roles) {
  const allowed = rolesFor(revision, stage);
  // The most senior matching role is recorded (md before commercial_director).
  return ['md', 'commercial_director', 'bdm', 'sales', 'technical'].find(r => roles.includes(r) && allowed.includes(r)) || null;
}

/** An audit record (append-only). */
async function audit(revision, { stage, action, status, userId, userName, role, note, workflowBefore, workflowAfter }) {
  return CommercialApproval.create({
    revision: revision._id,
    project: revision.project?._id || revision.project,
    stage, status, action,
    approver: userId,
    approverName: userName || null,
    approverRole: role || null,
    decidedAt: new Date(),
    note: String(note || '').slice(0, 1000),
    revisionNumber: revision.revisionNumber,
    calculatedAt: revision.lastCalculatedAt || null,
    basis: revision.approvalBasis || null,
    workflowBefore, workflowAfter,
    workflowVersion: revision.approvalWorkflow || 1,
    valueSnapshot: { netExclVat: revision.pricing?.netExclVat ?? null, grossProfitPct: gpPctOf(revision) },
  });
}

/**
 * Decides one stage. `roles` = the authenticated user's active Commercial roles (never a value from
 * the request). `expectedCalculatedAt` (optional) = the calculation the approver was looking at; if
 * the revision was recalculated since, the decision is refused (409) instead of approving figures the
 * approver never saw.
 */
async function setStageStatus(revisionId, rawStage, status, { userId, userRole, roles, note = '', expectedCalculatedAt = null } = {}) {
  const stage = String(rawStage || '').toUpperCase() === 'STAGE3' ? 'MD' : String(rawStage || '').toUpperCase();
  const userRoles = Array.isArray(roles) && roles.length ? roles : userRole ? [userRole] : [];
  if (!STAGE_FIELD[stage]) throw new ApiError(`Unknown approval stage "${rawStage}"`, 400);
  if (!['Approved', 'Rejected'].includes(status)) throw new ApiError('Status must be Approved or Rejected.', 400);

  const revision = await CommercialRevision.findById(revisionId);
  if (!revision) throw new ApiError('Deal Engine revision not found.', 404);
  const project = await CommercialProject.findById(revision.project).select('owner category country region area').lean();
  const ownerId = project?.owner?._id || project?.owner || null;

  const refused = refusal(revision, stage, { userId, roles: userRoles, ownerId });
  if (refused) throw new ApiError(refused.reason, refused.code);
  // AC cable sizing (On-Grid / Utility): a failed, stale or BOQ-inconsistent sizing never reaches
  // Stage 1 - checked here on the server, whatever the screen shows (returning the deal stays possible).
  if (stage === 'STAGE1' && status === 'Approved') {
    const sizing = await acCableSizingCheck(revision, project);
    if (!sizing.ok) throw new ApiError(`Stage 1 cannot be approved - AC cable sizing: ${sizing.problems.join(' ')}`, 400, { acCableSizing: sizing });
  }
  // F-03 / T-19: nothing is approved while a line has no price or an unexplained 0.
  if (status === 'Approved') {
    const why = approvalBlockedByLines(revision);
    if (why) throw new ApiError(`${labelFor(revision, stage)} cannot be approved: ${why}`, 400, { unpricedLines: unpricedRevisionLines(revision) });
  }
  // Stage 2 (Sales / BDM) and the final commercial approval sign the price - not with an invalid supplier choice.
  if ((stage === 'STAGE2' || stage === 'MD') && status === 'Approved') {
    const problems = supplierSelectionProblems(revision);
    if (problems.length) throw new ApiError(`${labelFor(revision, stage)} cannot be approved - BOQ supplier selection: ${problems.join(' ')}`, 400, { supplierSelection: problems });
  }
  if (status === 'Rejected' && isV2(revision) && !String(note || '').trim()) {
    throw new ApiError('Give the reason for returning the deal (it is recorded and shown to the team).', 400);
  }
  if (expectedCalculatedAt && revision.lastCalculatedAt && new Date(expectedCalculatedAt).getTime() !== new Date(revision.lastCalculatedAt).getTime()) {
    throw new ApiError('This revision was recalculated after you opened it - refresh and review the new figures before deciding.', 409);
  }
  if (isV2(revision) && !isV3(revision) && stage === 'MD' && status === 'Approved' && belowGpFloor(gpPctOf(revision) ?? 0, GP_FLOOR_DEFAULT)) {
    throw new ApiError(`Gross profit is below the ${GP_FLOOR_DEFAULT * 100}% floor - the deal cannot be finally approved. Return it for revisions.`, 400);
  }

  const field = STAGE_FIELD[stage];
  const role = actingRoleFor(revision, stage, userRoles);
  const approver = await User.findById(userId).select('name email').lean();
  const approverName = approver?.name || null;
  const decidedAt = new Date();
  const workflowBefore = workflowStatus(revision);
  const before = { status: revision[field]?.status || 'Pending', signatures: (revision[field]?.signatures || []).map(s => ({ role: s.role, status: s.status, approverName: s.approverName })) };

  // D10: the signer's own net approval limit (blank unless the MD set one) - signing above it is
  // allowed but adds an MD sign-off reason.
  let aboveOwnLimitEgp = null;
  if (status === 'Approved' && (stage === 'STAGE1' || stage === 'STAGE2')) {
    // eslint-disable-next-line global-require
    const pricingConfigService = require('./pricingConfigService');
    const mine = pricingConfigService.personalLimitsFor(await pricingConfigService.getEffectiveConfig(revision.project?._id || revision.project), userId);
    if (mine && mine.netApprovalLimitEgp != null && (revision.pricing?.netExclVat ?? 0) > mine.netApprovalLimitEgp) aboveOwnLimitEgp = mine.netApprovalLimitEgp;
  }

  // The decision as it will be stored, applied to a copy to compute the resulting statuses.
  let decided = {
    status, approver: userId, approverName, approverRole: role, decidedAt, note: String(note || '').slice(0, 1000),
    requiresReapproval: false, revisionNumber: revision.revisionNumber, calculatedAt: revision.lastCalculatedAt || null, basis: revision.approvalBasis || null,
    aboveOwnLimitEgp: stage === 'STAGE1' ? aboveOwnLimitEgp : null,
  };
  if (isV3(revision) && stage === 'STAGE2') {
    // Two signatures: this one is added; the stage is Approved once every signer role approved,
    // Rejected as soon as either returns it, otherwise still Pending (waiting for the other).
    const sig = { role, status, approver: userId, approverName, decidedAt, note: String(note || '').slice(0, 1000), aboveOwnLimitEgp };
    const signatures = [...(revision.stage2.signatures || []).map(s => (s.toObject ? s.toObject() : s)), sig];
    const allApproved = STAGE2_SIGNERS_V3.every(r => signatures.some(s => s.role === r && s.status === 'Approved'));
    const stageStatus = status === 'Rejected' ? 'Rejected' : allApproved ? 'Approved' : 'Pending';
    decided = { ...decided, status: stageStatus, signatures, ...(stageStatus === 'Pending' ? { requiresReapproval: !!revision.stage2.requiresReapproval } : {}) };
  }
  revision[field] = decided;
  if (!isV2(revision)) revision.mdRequired = computeMdRequired(revision.pricing.netExclVat, revision.mdThresholdOverride ?? MD_THRESHOLD_EGP_DEFAULT);
  const releaseStatus = computeReleaseStatus(revision);
  const set = { [field]: decided, releaseStatus };
  if (!isV2(revision)) set.mdRequired = revision.mdRequired;
  // Fully approved by this decision (workflow 3: Stage 2 or MD can be the last step).
  if (isV3(revision) && status === 'Approved' && releaseStatus === 'APPROVED FOR ISSUE') {
    set.finalApproval = { approvedAt: decidedAt, by: userId, byName: approverName, byRole: role, revisionNumber: revision.revisionNumber, calculatedAt: revision.lastCalculatedAt || null, basis: revision.approvalBasis || null };
  } else if (isV2(revision) && !isV3(revision) && stage === 'MD' && status === 'Approved') {
    set.finalApproval = { approvedAt: decidedAt, by: userId, byName: approverName, byRole: role, revisionNumber: revision.revisionNumber, calculatedAt: revision.lastCalculatedAt || null, basis: revision.approvalBasis || null };
  }

  // Atomic: only if the stage is still Pending, the earlier stages still Approved and the revision
  // was not recalculated meanwhile - a duplicate/concurrent request matches nothing.
  const guard = { _id: revision._id, isCurrent: true, status: { $ne: 'Draft' }, [`${field}.status`]: 'Pending' };
  // Workflow 3, Stage 2: the same role can't add a second signature (a concurrent duplicate matches nothing).
  if (isV3(revision) && stage === 'STAGE2') guard['stage2.signatures.role'] = { $ne: role };
  for (const prev of STAGE_ORDER.slice(0, STAGE_ORDER.indexOf(stage))) if (isV2(revision) || prev !== 'MD') guard[`${STAGE_FIELD[prev]}.status`] = 'Approved';
  guard.lastCalculatedAt = revision.lastCalculatedAt ?? null;
  const updated = await CommercialRevision.findOneAndUpdate(guard, { $set: set }, { new: true });
  if (!updated) throw new ApiError(`${labelFor(revision, stage)} was just decided by someone else, or the revision changed - refresh and try again.`, 409);

  await audit(updated, { stage, action: status, status, userId, userName: approverName, role, note, workflowBefore, workflowAfter: workflowStatus(updated) });
  await auditService.record({
    user: approver ? { _id: userId, name: approver.name, email: approver.email } : { _id: userId }, role, module: 'COMMERCIAL', entity: 'CommercialRevision', entityId: updated._id,
    entityLabel: `revision ${updated.revisionNumber}`, action: `approval.${stage.toLowerCase()}.${status.toLowerCase()}`,
    before: { ...before, workflow: workflowBefore }, after: { status: updated[field].status, signatures: (updated[field].signatures || []).map(s => ({ role: s.role, status: s.status, approverName: s.approverName })), workflow: workflowStatus(updated) }, reason: note || null,
  });
  await syncProjectRollups(updated);
  return updated;
}

/**
 * Re-approval after a recalculation (workflow 2): resets the approvals whose underlying data changed
 * - technical -> all three stages; customer inputs -> Stages 2 and 3; prices -> Stage 3 - and keeps
 * the others. A Rejected stage whose data changed goes back to Pending (the correction is
 * resubmitted). An Approved stage that is reset is flagged "Requires Reapproval". Mutates `revision`
 * (the caller saves it); returns the audit rows to append after the save.
 */
function invalidateForChanges(revision, beforeBasis, afterBasis, { userId = null, userName = null, role = null } = {}) {
  const changed = changedParts(beforeBasis, afterBasis);
  const toReset = new Set();
  // Workflow 3 (Part C): any change to a signed revision resets ALL its sign-offs.
  if (isV3(revision) && (changed.technical || changed.customer || changed.commercial)) STAGE_ORDER.forEach(s => toReset.add(s));
  if (changed.technical) STAGE_ORDER.forEach(s => toReset.add(s));
  if (changed.customer) ['STAGE2', 'MD'].forEach(s => toReset.add(s));
  if (changed.commercial) toReset.add('MD');
  const what = [changed.technical && 'engineering / BOQ quantities', changed.customer && 'customer inputs', changed.commercial && 'prices'].filter(Boolean).join(', ');
  const rows = [];
  const workflowBefore = workflowStatus(revision);
  for (const stage of STAGE_ORDER) {
    if (!toReset.has(stage)) continue;
    const field = STAGE_FIELD[stage];
    const cur = revision[field];
    if (!cur || (cur.status === 'Pending' && !(cur.signatures || []).length)) continue;
    rows.push({ stage, previous: cur.status });
    revision[field] = {
      status: 'Pending', approver: null, approverName: null, approverRole: null, decidedAt: null,
      note: `Reset: ${what} changed after this stage was ${cur.status.toLowerCase()} (revision ${revision.revisionNumber}).`,
      requiresReapproval: cur.status === 'Approved' || !!cur.requiresReapproval,
      revisionNumber: null, calculatedAt: null, basis: null,
    };
  }
  if (rows.length && toReset.has('MD')) revision.finalApproval = { approvedAt: null, by: null, byName: null, byRole: null, revisionNumber: null, calculatedAt: null, basis: null };
  revision.releaseStatus = computeReleaseStatus(revision);
  const workflowAfter = workflowStatus(revision);
  return rows.map(r => ({ stage: r.stage, action: 'Reset', status: 'Pending', userId, userName, role, note: `Reset from ${r.previous}: ${what} changed.`, workflowBefore, workflowAfter }));
}

/** Appends the reset rows produced by invalidateForChanges (after the revision is saved). */
async function recordResets(revision, rows) {
  for (const r of rows) {
    if (!r.userId) continue; // system resets without an actor are reflected on the stage itself
    // eslint-disable-next-line no-await-in-loop
    await audit(revision, r);
  }
}

/** The approval history of a revision (oldest first). */
async function getApprovalLog(revisionId) {
  return CommercialApproval.find({ revision: revisionId }).sort({ createdAt: 1 }).populate({ path: 'approver', select: 'name' });
}

/**
 * The Approvals tab: the three stages with status / approver / date / reason / revision, whether THIS
 * user may act on each (same rules as setStageStatus), and the deal's whole approval timeline across
 * its revisions (decisions, resets, revisions created).
 */
/** The Pricing Config O&M policy, loaded only when an Executive Review will be shown. */
async function omPolicyForReview(revision, roles) {
  if (getOptions(revision).length <= 1 || !canSeePricing(roles)) return null;
  // eslint-disable-next-line global-require
  const config = await require('./pricingConfigService').getActiveConfig();
  // eslint-disable-next-line global-require
  return require('./dealEngineSettings').engineSettings(config).om;
}

async function getWorkflowView(revisionId, { userId, roles = [] }) {
  const revision = await CommercialRevision.findById(revisionId);
  if (!revision) throw new ApiError('Deal Engine revision not found.', 404);
  const project = await CommercialProject.findById(revision.project).select('owner category subCategory country region area').lean();
  const ownerId = project?.owner?._id || project?.owner || null;
  // Same server check as setStageStatus, so the Approve button and the decision always agree.
  const stage1Sizing = revision.stage1?.status === 'Pending' && revision.isCurrent ? await acCableSizingCheck(revision, project) : null;
  const mdReasons = isV3(revision) ? mdSignoffReasons(revision) : [];
  const stages = STAGE_ORDER.filter(s => s !== 'MD' || (isV3(revision) ? mdReasons.length || revision.md.status !== 'Pending' : isV2(revision) || revision.mdRequired || revision.md.status !== 'Pending')).map((stage, i) => {
    const st = revision[STAGE_FIELD[stage]] || {};
    const why = cannotDecideReason(revision, stage, { userId, roles, ownerId });
    const selectionProblems = (stage === 'STAGE2' || stage === 'MD') && st.status === 'Pending' && revision.isCurrent ? supplierSelectionProblems(revision) : [];
    const lineBlock = st.status === 'Pending' && revision.isCurrent ? approvalBlockedByLines(revision) : null;
    const approveBlockedReason = lineBlock || (stage === 'STAGE1' && stage1Sizing && !stage1Sizing.ok
      ? `AC cable sizing: ${stage1Sizing.problems.join(' ')}`
      : selectionProblems.length
        ? `BOQ supplier selection: ${selectionProblems.join(' ')}`
        : null);
    return {
      approveBlockedReason,
      key: stage,
      apiStage: stage === 'MD' ? 'STAGE3' : stage,
      number: i + 1,
      label: labelFor(revision, stage),
      approvers: stageRoleLabel(revision, stage),
      status: st.status || 'Pending',
      displayStatus: st.status === 'Pending' && st.requiresReapproval ? 'Requires Reapproval' : st.status || 'Pending',
      approverName: st.approverName || null,
      approverRole: st.approverRole ? roleLabel(st.approverRole) : null,
      decidedAt: st.decidedAt || null,
      note: st.note || '',
      revisionNumber: st.revisionNumber ?? null,
      canAct: !why,
      // Workflow 3: Stage 2's two signatures and who is still missing; why the MD must sign.
      ...(isV3(revision) && stage === 'STAGE2' ? { signatures: (st.signatures || []).map(s => ({ role: s.role, roleLabel: roleLabel(s.role), status: s.status, approverName: s.approverName, decidedAt: s.decidedAt, note: s.note })), missingSigners: stage2Progress(revision).missing.map(roleLabel) } : {}),
      ...(isV3(revision) && stage === 'MD' ? { reasons: mdReasons } : {}),
      // Only explained to someone holding the stage's role (others just see it read-only).
      cannotActReason: why && rolesFor(revision, stage).some(r => roles.includes(r)) ? why : null,
    };
  });
  const revisions = await CommercialRevision.find({ project: revision.project }).select('revisionNumber createdAt isCurrent').sort({ revisionNumber: 1 }).lean();
  const records = await CommercialApproval.find({ revision: { $in: revisions.map(r => r._id) } }).sort({ createdAt: 1 }).lean();
  // eslint-disable-next-line global-require
  const gpRequests = await require('./gpAdjustmentService').listGpRequests(revision._id, { userId, roles });
  const timeline = [
    ...revisions.map(r => ({ at: r.createdAt, kind: 'revision', revisionNumber: r.revisionNumber, text: `Revision ${r.revisionNumber} created${r.isCurrent ? ' (current)' : ''}` })),
    ...records.map(a => ({
      at: a.decidedAt || a.createdAt, kind: 'approval', stage: a.stage, stageLabel: (a.workflowVersion === 3 ? STAGE_LABEL_V3 : a.workflowVersion === 2 ? STAGE_LABEL_V2 : STAGE_LABEL)[a.stage] || a.stage,
      action: a.action || a.status, revisionNumber: a.revisionNumber ?? revisions.find(r => String(r._id) === String(a.revision))?.revisionNumber ?? null,
      byName: a.approverName || null, byRole: a.approverRole ? roleLabel(a.approverRole) : null, note: a.note || '', workflowBefore: a.workflowBefore, workflowAfter: a.workflowAfter,
    })),
  ].sort((a, b) => new Date(a.at) - new Date(b.at));
  return {
    revisionId: revision._id,
    revisionNumber: revision.revisionNumber,
    isCurrent: revision.isCurrent,
    workflowVersion: revision.approvalWorkflow || 1,
    mdSignoffReasons: mdReasons,
    // P6: which option set the tier (lowest GP) - GP shown to the selling roles only.
    optionTier: optionTierSummaryForRole(revision, roles),
    executiveReview: executiveReview(revision, roles, { project, omPolicy: await omPolicyForReview(revision, roles) }),
    workflowStatus: workflowStatus(revision),
    fullyApproved: revision.releaseStatus === 'APPROVED FOR ISSUE',
    finalApproval: revision.finalApproval?.approvedAt ? { approvedAt: revision.finalApproval.approvedAt, byName: revision.finalApproval.byName, byRole: roleLabel(revision.finalApproval.byRole), revisionNumber: revision.finalApproval.revisionNumber, calculatedAt: revision.finalApproval.calculatedAt } : null,
    stages,
    timeline,
    gpRequests,
  };
}

/**
 * Approval tasks (1 Dec 2026): every approval stage waiting for THIS user right now, across the open
 * deals' current revisions - read from the stored approval state, decided by the very same
 * `refusal()` rule the decision itself and the Approvals tab's buttons use (stage roles, sequence,
 * Draft, already decided, Sales Engineer = own deals only, segregation of duties, MD sign-off only
 * when required). So a task is listed exactly when the user could sign it, and it leaves the list
 * once the stage is approved, returned, reset by a recalculation (Draft) or the deal is closed.
 * The approval workflow itself is unchanged. No price, cost, gross profit, supplier or commission
 * figure is returned to anyone (the MD-only reasons say why the MD must sign, as the Approvals tab does).
 *
 * The MD also gets the pending overall GP requests (kind 'gp', with their GP and prices).
 *
 * @returns {Promise<Array>} newest first
 */
async function listApprovalTasks({ userId, roles = [] }) {
  if (!roles.length) return [];
  const projects = await CommercialProject.find({ archived: false, outcome: { $nin: ['Won', 'Lost'] }, currentRevision: { $ne: null } })
    .select('name projectCode dealNumber category customer owner currentRevision')
    .populate({ path: 'customer', select: 'name' })
    .lean();
  if (!projects.length) return [];
  const byRevision = new Map(projects.map(p => [String(p.currentRevision), p]));
  const revisions = await CommercialRevision.find({ _id: { $in: [...byRevision.keys()] }, isCurrent: true, status: { $ne: 'Draft' } })
    .select('project revisionNumber status isCurrent approvalWorkflow stage1 stage2 md mdRequired mdThresholdOverride pricing.netExclVat pricing.cogs pricing.grossProfitPct boqLines.component boqLines.belowCost pricingConfigApplied.levers engineeringMode lastCalculatedAt releaseStatus')
    .lean();
  const tasks = [];
  for (const revision of revisions) {
    const project = byRevision.get(String(revision._id));
    if (!project) continue;
    const ownerId = project.owner?._id || project.owner || null;
    for (const stage of STAGE_ORDER) {
      if (!revision[STAGE_FIELD[stage]]) continue;
      if (refusal(revision, stage, { userId, roles, ownerId })) continue;
      // When the stage became the user's to sign: the calculation, or the previous stage's last decision.
      const prior = STAGE_ORDER.slice(0, STAGE_ORDER.indexOf(stage)).map(s => revision[STAGE_FIELD[s]]).filter(Boolean);
      const times = [revision.lastCalculatedAt, ...prior.map(p => p.decidedAt), ...prior.flatMap(p => (p.signatures || []).map(s => s.decidedAt))].filter(Boolean).map(d => new Date(d).getTime());
      const st = revision[STAGE_FIELD[stage]];
      const actingRole = actingRoleFor(revision, stage, roles);
      tasks.push({
        projectId: project._id,
        revisionId: revision._id,
        revisionNumber: revision.revisionNumber,
        dealNumber: project.dealNumber || null,
        projectCode: project.projectCode || null,
        projectName: project.name,
        customerName: project.customer?.name || null,
        category: project.category,
        stage,
        apiStage: stage === 'MD' ? 'STAGE3' : stage,
        stageLabel: labelFor(revision, stage),
        requestedAction: stage === 'MD' ? 'MD sign-off: approve or return for revisions' : `${labelFor(revision, stage)}: approve or return for revisions`,
        assignedRole: actingRole,
        assignedRoleLabel: actingRole ? roleLabel(actingRole) : null,
        stageApprovers: stageRoleLabel(revision, stage),
        submittedAt: times.length ? new Date(Math.max(...times)) : null,
        status: st.requiresReapproval ? 'Requires Reapproval' : st.status || 'Pending',
        workflowStatus: workflowStatus(revision),
        ...(isV3(revision) && stage === 'STAGE2' ? { stage2Missing: stage2Progress(revision).missing.map(roleLabel) } : {}),
        ...(isV3(revision) && stage === 'MD' ? { mdReasons: mdSignoffReasons(revision) } : {}),
      });
    }
  }
  // eslint-disable-next-line global-require
  tasks.push(...await require('./gpAdjustmentService').listGpTasks({ userId, roles, projects }));
  return tasks.sort((a, b) => (b.submittedAt ? new Date(b.submittedAt).getTime() : 0) - (a.submittedAt ? new Date(a.submittedAt).getTime() : 0));
}

module.exports = {
  listApprovalTasks,
  setStageStatus,
  getApprovalLog,
  getWorkflowView,
  invalidateForChanges,
  recordResets,
  cannotDecideReason,
  computeMdRequired,
  unpricedRevisionLines,
  releaseBlockingLines,
  approvalBlockedByLines,
  missingSupplierLines,
  computeReleaseStatus,
  syncProjectRollups,
  waitingOn,
  workflowStatus,
  fingerprints,
  gpPctOf,
  STAGE_ROLES,
  STAGE_ROLES_V2,
  STAGE_ROLES_V3,
  STAGE2_SIGNERS_V3,
  CURRENT_WORKFLOW,
  mdSignoffReasons,
  optionTierSummary,
  optionTierSummaryForRole,
  executiveReview,
  stage2Progress,
  GP_FLOOR_DEFAULT,
  MD_THRESHOLD_EGP_DEFAULT,
};
