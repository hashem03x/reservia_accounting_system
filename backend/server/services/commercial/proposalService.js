const crypto = require('crypto');
const ApiError = require('../../utils/apiError');
const CommercialRevision = require('../../models/commercial/commercialRevisionModel');
const CommercialProposal = require('../../models/commercial/commercialProposalModel');
const CommercialProject = require('../../models/commercial/commercialProjectModel');
const { ensureDealIdentifiers, proposalNumberFor } = require('./dealNumberService');
const pricingConfigService = require('./pricingConfigService');
const { proposalSettings, engineSettings, paymentTermsFor } = require('./dealEngineSettings');
const { renderProposalPdf } = require('./proposalPdf');
const attachments = require('../files/attachmentService');
const supplierPricing = require('./supplierPricing');

/**
 * Developer Note Rev 01, P1: the supplier-price release rule checked on EVERY option printed on the
 * proposal (not only Option A) - each problem prefixed with its option when there are several.
 */
function releaseBlockers(revision) {
  // eslint-disable-next-line global-require
  const opts = require('./revisionOptions').proposalOptions(revision);
  if (opts.length <= 1) return supplierPricing.releaseBlockers(opts[0] || revision);
  return opts.flatMap(o => supplierPricing.releaseBlockers(o).map(r => `Option ${o.key} (${o.name}): ${r}`));
}

/**
 * Client retest 18 Dec 2026 (missing BOQ prices): every BOQ line of every option printed on the
 * proposal that has no price - quantity not 0 and no unit price or total (an engineer-entered 0 x 0
 * means "not needed" and is priced). A customer proposal is never produced with such a line; the
 * engineer prices it on the BOQ tab first. Never filled in with a guessed price.
 */
function unpricedProposalLines(revision) {
  // eslint-disable-next-line global-require
  const opts = require('./revisionOptions').proposalOptions(revision);
  const list = opts.length ? opts : [revision];
  const out = [];
  for (const o of list) {
    for (const l of o.boqLines || []) {
      if (l.qty === 0) continue;
      if (l.unitPrice == null || l.total == null) out.push({ optionKey: o.key || 'A', optionName: o.name || null, component: l.component, description: l.description || null });
    }
  }
  return out;
}

function assertNoUnpricedLines(revision, what) {
  const missing = unpricedProposalLines(revision);
  if (!missing.length) return;
  const multi = (require('./revisionOptions').proposalOptions(revision) || []).length > 1; // eslint-disable-line global-require
  const names = missing.map(m => (multi ? `Option ${m.optionKey}: ${m.component}` : m.component));
  throw new ApiError(
    `${what} cannot be produced: ${missing.length} BOQ line${missing.length > 1 ? 's have' : ' has'} no price (${names.join(', ')}). Price ${missing.length > 1 ? 'them' : 'it'} on the BOQ tab (quantity 0 and price 0 if not needed) and recalculate.`,
    400,
    { unpricedLines: missing }
  );
}

const WARRANTY_LABELS = { modules: 'Modules', inverter: 'Inverter', battery: 'Battery', workmanship: 'Workmanship' };
const EQUIPMENT_LINES = {
  modules: l => /PV Modules/i.test(l.component || ''),
  inverter: l => /inverter/i.test(l.component || ''),
  battery: l => /batter/i.test(l.component || ''),
};

/**
 * Client retest 18 Dec 2026 (warranty text): the warranty of ONE option, from the equipment it actually
 * contains (BOQ lines with a quantity) and the configured text per equipment category
 * (Pricing Config > Proposal). The brand printed is the selected one; no duration is ever made up -
 * equipment present with no configured text is returned in `gaps` and left off the printed text.
 * An option's own warrantyHeadline (if set) still wins; with no line at all the general short form is used.
 */
function optionWarranty(option, settings, engineering = {}) {
  const lines = (option.boqLines || []).filter(l => l && l.qty !== 0);
  const byEq = settings.warrantyByEquipment || {};
  const brands = { modules: engineering.moduleBrand || null, inverter: engineering.inverterBrand || null };
  const items = [];
  const gaps = [];
  for (const key of ['modules', 'inverter', 'battery']) {
    if (!lines.some(EQUIPMENT_LINES[key])) continue;
    const textFor = String(byEq[key] || '').trim();
    if (!textFor) { gaps.push(key); continue; }
    items.push({ key, label: WARRANTY_LABELS[key], brand: brands[key] || null, text: textFor });
  }
  const work = String(byEq.workmanship || '').trim();
  if (work && lines.length) items.push({ key: 'workmanship', label: WARRANTY_LABELS.workmanship, brand: null, text: work });
  const built = items.map(i => `${i.label}${i.brand ? ` (${i.brand})` : ''}: ${i.text}`).join('; ');
  return { items, gaps, headline: option.warrantyHeadline || built || settings.warrantySummary || null };
}

/** Every option printed on the proposal whose equipment has no configured warranty text. */
function warrantyGapsOf(revision, settings) {
  // eslint-disable-next-line global-require
  const opts = require('./revisionOptions').proposalOptions(revision);
  const list = opts.length ? opts : [revision];
  return list.flatMap(o => optionWarranty(o, settings).gaps.map(g => ({ optionKey: o.key || 'A', optionName: o.name || null, equipment: WARRANTY_LABELS[g] })));
}

/**
 * BOQ lines as a proposal keeps them: without the supplier offer comparison (every supplier's purchase
 * price) - a proposal is a customer document; its snapshot keeps the line prices it was issued with.
 */
function withoutSupplierOffers(lines) {
  return (lines || []).map(l => {
    const o = l && typeof l.toObject === 'function' ? l.toObject() : { ...l };
    delete o.supplierComparison;
    return o;
  });
}
const { acFeederSpec } = require('./onGridEngine');

// C20: who may release a proposal past the supplier-price rule ("unless the Commercial Director
// overrides with a note"); the MD, who signs above the Director, may too.
const RELEASE_OVERRIDE_ROLES = ['commercial_director', 'md'];

// Reservia Deal Engine - issuing a proposal freezes a snapshot of the revision's current
// boqLines/pricing/feasibility, exactly mirroring services/crm/quotationService.js's
// "compute once, store, never recompute on read" guarantee. A later Price Book price change or a
// further edit to the revision can never retroactively alter a proposal already issued.
//
// Deal Engine Changes Required (12 Nov 2026), C12-C17 / Spec Part 2 section 3.3:
//   - the proposal is a PDF on the Reservia letterhead (proposalPdf.js);
//   - preview is available before approvals, watermarked DRAFT, NOT FOR ISSUE on every page (C14);
//   - issue numbers it DEAL-YYYY-NNN-P01, P02..., freezes the document data, stores the customer PDF
//     with its sha256 hash, the issuer and the time; a re-issue is a new number, the old PDF stays (C15);
//   - two prints: customer copy (no unit prices) and internal copy (priced BOQ, pricing stack,
//     approval log) (C16);
//   - the issued PDF is attached to the CRM lead, and the lead moves to Proposal sent if the stage
//     rules allow it (C17).

const STAGE_TEXT = { stage1: 'Sales and Technical (Stage 1)', stage2: 'Sales and Commercial Director (Stage 2)', md: 'Managing Director' };

function systemWords(project, revision) {
  const ei = revision.engineeringInput || {};
  const mount = /ground/i.test(ei.structureType || '') ? 'ground-mounted' : 'rooftop';
  switch (project.category) {
    case 'Off-Grid':
      return { title: 'off-grid solar PV system with battery storage, supply and installation', noun: 'off-grid solar PV system' };
    case 'Hybrid':
      return { title: 'hybrid solar PV system with hybrid inverter and lithium battery storage, supply and installation', noun: 'hybrid solar PV system' };
    case 'Agriculture Pumping':
      return { title: 'solar water pumping system, supply and installation', noun: 'solar water pumping system' };
    case 'Utility Scale':
      return { title: 'utility-scale solar PV plant, supply and installation', noun: 'solar PV plant' };
    default:
      return { title: 'grid-connected solar PV system, supply and installation', noun: `${mount} solar PV system` };
  }
}

/**
 * Deal Engine Change Request DE-CR-OPT-01 (14 Dec 2026), Part 1 section 6: one option's worth of
 * everything the proposal PDF prints - the exact same fields buildProposalData always computed from
 * `revision` directly, now computed from one OPTION (same field names: pricing/boqLines/
 * feasibility/engineeringResult/engineeringInput/ruleVersion - see revisionOptions.js).
 */
function buildOptionData({ project, option, words, settings }) {
  // eslint-disable-next-line global-require
  const p = option.pricing ? require('./commercialPricingService').withGrossProfit(option.pricing) : {};
  const er = option.engineeringResult || {};
  const ei = option.engineeringInput || {};
  // eslint-disable-next-line global-require
  const capacity = require('./revisionOptions').optionCapacity(option);
  const designKwp = capacity.designKwp;
  const lines = option.boqLines || [];
  const moduleLine = lines.find(l => /^PV Modules/i.test(l.component));
  const batteryLine = lines.find(l => /batter/i.test(l.component));
  const smallMax = settings.paymentTerms.smallDealMaxNetEgp;
  return {
    key: option.key || 'A',
    name: option.name || null,
    isRecommended: !!option.isRecommended,
    title: `${designKwp ? `${designKwp} kWp ` : ''}${words.title}`,
    systemNoun: words.noun,
    pricing: p,
    feasibility: option.feasibility || null,
    engineering: {
      designKwp,
      moduleCount: moduleLine ? moduleLine.qty : null,
      moduleW: er.module && er.module.pmaxW ? er.module.pmaxW : er.pv && er.pv.selectedCapacityKwp && er.pv.modulesRequired ? Math.round((er.pv.selectedCapacityKwp * 1000) / er.pv.modulesRequired) : null,
      inverterKw: er.inverter ? er.inverter.ratedKw : null,
      inverterModel: er.inverter ? er.inverter.model : null,
      inverterBrand: er.inverter ? er.inverter.brand || null : null,
      moduleBrand: er.module ? er.module.brand || null : null,
      dcAcRatio: er.dcAcRatio ?? null,
      structure: ei.structureType || null,
      acFeeder: er.acCable && er.acCable.protectionOk !== false && er.acCable.sizingVersion ? acFeederSpec(er.acCable) : null,
      acFeederRuns: er.acCable && er.acCable.sizingVersion ? er.acCable.parallelRuns ?? null : null,
      acFeederCable: er.acCable && er.acCable.sizingVersion ? er.acCable.cableSize ?? null : null,
      batteryKwh: capacity.batteryKwh,
    },
    boqLines: withoutSupplierOffers(lines),
    // Developer Note Rev 01, P1 + client retest 18 Dec 2026: the warranty of THIS option - per equipment
    // it contains, with the selected brand (optionWarranty); the comparison table prints the headline.
    ...(w => ({ warrantyHeadline: w.headline, warrantyItems: w.items, warrantyGaps: w.gaps }))(optionWarranty(option, settings, {
      moduleBrand: er.module ? er.module.brand || null : null,
      inverterBrand: er.inverter ? er.inverter.brand || null : null,
    })),
    smallDeal: smallMax != null && p.netExclVat != null && p.netExclVat <= smallMax,
    ruleVersion: option.ruleVersion || null,
    // Client retest 18 Dec 2026: the category's terms (C&I 70/20/10), unless the option overrides them.
    paymentTerms: option.paymentTermsOverride || paymentTermsFor(settings, option.category || project.category),
  };
}

/**
 * The customer-facing comparison-table row for one option (Part 1 section 6's table): no unit
 * prices, no GP, no EBITDA, no margins - only what the spec explicitly lists as customer-safe.
 */
function comparisonRow(optionData) {
  const h = optionData.feasibility?.headline || null;
  return {
    key: optionData.key,
    name: optionData.name,
    isRecommended: optionData.isRecommended,
    capacityKwp: optionData.engineering?.designKwp ?? null,
    batteryKwh: optionData.engineering?.batteryKwh ?? null,
    yearlyGenerationKwh: h?.year1GenerationKwh ?? null,
    netPrice: optionData.pricing?.netExclVat ?? null,
    finalPrice: optionData.pricing?.grossInclVat ?? null,
    pricePerKwp: optionData.pricing?.perKwpInclVat ?? null,
    pricePerKwpExclVat: optionData.pricing?.perKwpExclVat ?? null,
    paybackYears: h?.paybackYears ?? null,
    paybackLabel: h?.paybackLabel ?? null,
    warrantyHeadline: optionData.warrantyHeadline || null,
    // Client retest 18 Dec 2026: the O&M rows of the comparison - the option's own O&M section, kept
    // SEPARATE from the EPC price above (never added into netPrice / finalPrice).
    ...omComparisonFields(optionData.omOffer),
  };
}

/** The O&M columns of one comparison row: included or not, tier, term, yearly fee, contract value. */
function omComparisonFields(om) {
  if (!om || om.incomplete) return { omIncluded: false, omTier: null, omTermYears: null, omYearlyFee: null, omContractValue: null, omEscalationPct: null };
  return {
    omIncluded: true,
    omTier: om.tier ? om.tier.charAt(0).toUpperCase() + om.tier.slice(1) : null,
    omTermYears: om.termYears ?? null,
    omYearlyFee: om.yearlyFee ?? null,
    omContractValue: om.contractValue ?? null,
    omEscalationPct: om.escalationPct ?? null,
  };
}

function approvalsOf(revision) {
  return ['stage1', 'stage2', 'md']
    .filter(k => k !== 'md' || revision.mdRequired)
    .map(k => {
      const st = revision[k] || {};
      return { key: k, stage: STAGE_TEXT[k], status: st.status || 'Pending', by: st.approverName || null, at: st.decidedAt || null, note: st.note || '' };
    });
}

/**
 * Every value the PDF prints, as plain data - computed once from the project, revision and proposal
 * settings. Stored on an issued proposal so its internal copy re-renders identically later.
 *
 * Deal Engine Change Request DE-CR-OPT-01 (14 Dec 2026): when the revision holds more than one
 * option, `comparisonTable` (customer-safe) and `options` (full per-option data, for the internal
 * copy's GP/EBITDA breakdown) are added. Every top-level field that existed before this change
 * (title/pricing/feasibility/engineering/boqLines/smallDeal/ruleVersion) is still populated, from
 * the RECOMMENDED option (or the sole option on a single-option revision, byte-identical to before)
 * - so nothing that already reads `data.pricing` etc. directly needs to change.
 */
function buildProposalData({ project, revision, proposalNumber, issueDate, settings, omPolicy = null }) {
  const approvals = approvalsOf(revision);
  const validUntil = new Date(issueDate.getTime() + settings.validityDays * 86400000);
  // eslint-disable-next-line global-require
  const { proposalOptions } = require('./revisionOptions');
  // Developer Note Rev 01, P1: every option ticked "Include in proposal" is printed (the comparison
  // table, then one section per option); the internal copy adds GP %, EBITDA % and the approval
  // tier per option (approvalService.optionTierSummary - the same rule the Approvals tab shows).
  const rawOptions = proposalOptions(revision);
  // eslint-disable-next-line global-require
  const tier = require('./approvalService').optionTierSummary(revision);
  const optionData = rawOptions.map(option => {
    const od = buildOptionData({ project, option, words: systemWords({ category: option.category || project.category }, option), settings });
    const t = tier && tier.perOption.find(x => x.key === od.key);
    if (t) od.approvalTier = { tier: t.tier, mdRequired: t.mdRequired, reasons: t.reasons };
    // Developer Note Rev 01, M4: the option's O&M section - a separate annual fee under the EPC price.
    if (omPolicy) {
      // eslint-disable-next-line global-require
      const offer = require('./omSection').omOfferFor(option, project, omPolicy);
      if (offer && !offer.incomplete) od.omOffer = offer;
    }
    return od;
  });
  const primary = optionData.find(o => o.isRecommended) || optionData[0];

  const data = {
    proposalNumber,
    dealNumber: project.dealNumber || null,
    issueDate,
    validUntil,
    customerName: project.customer?.name || '-',
    site: [project.region, project.country].filter(Boolean).join(', '),
    category: project.category,
    preparedBy: `${settings.company.name.replace(/ LLC$/, '')}, Sales and Technical team`,
    approvedBy: approvals.filter(a => a.status === 'Approved').map(a => a.stage).join('; ') || null,
    approvals,
    settings,
    revisionNumber: revision.revisionNumber,
    // Legacy single-option mirror (unchanged for every revision with 0-1 options).
    title: primary.title,
    systemNoun: primary.systemNoun,
    pricing: primary.pricing,
    feasibility: primary.feasibility,
    engineering: primary.engineering,
    boqLines: primary.boqLines,
    smallDeal: primary.smallDeal,
    ruleVersion: primary.ruleVersion,
    paymentTerms: primary.paymentTerms,
  };
  // M4: a single-option proposal prints the O&M section from the top-level data.
  if (primary.omOffer) data.omOffer = primary.omOffer;
  if (optionData.length > 1) {
    data.comparisonTable = optionData.map(comparisonRow);
    data.options = optionData;
    data.optionTier = tier ? { text: tier.text, tier: tier.tier, note: tier.note } : null;
  }
  return data;
}

async function loadForDocument(revisionId) {
  const revision = await CommercialRevision.findById(revisionId);
  if (!revision) throw new ApiError('Deal Engine revision not found.', 404);
  const project = await CommercialProject.findById(revision.project).populate('customer', 'name');
  if (!project) throw new ApiError('Deal Engine project not found.', 404);
  if (!revision.pricing || revision.pricing.netExclVat == null) throw new ApiError('Calculate the revision before producing a proposal.', 400);
  return { revision, project };
}

/** C14 / C16: a preview of the NEXT proposal, before (or after) approvals - always watermarked DRAFT. */
async function previewProposal(revisionId, { copy = 'customer' } = {}) {
  const { revision, project } = await loadForDocument(revisionId);
  // The customer copy is never generated with an unpriced line; the internal copy may be previewed.
  if (copy !== 'internal') assertNoUnpricedLines(revision, 'The customer proposal');
  if (await ensureDealIdentifiers(project)) await project.save();
  const config = await pricingConfigService.getEffectiveConfig(project._id);
  const settings = proposalSettings(config);
  const data = buildProposalData({ project, revision, proposalNumber: project.proposalNumber || `${project.dealNumber}-P01`, issueDate: new Date(), settings, omPolicy: engineSettings(config).om });
  return { pdf: await renderProposalPdf(data, { copy, draft: true }), proposalNumber: data.proposalNumber };
}

/**
 * C17: the issued PDF on the CRM lead, and the lead to Proposal sent when the stage rules allow that
 * move (same rule as sending a CRM quotation: never skips a stage - otherwise the timeline says why).
 */
async function attachToLead(project, proposal, buffer, { userId, crmRole }) {
  if (!project.crmLead) return { attached: false };
  // eslint-disable-next-line global-require
  const Lead = require('../../models/crm/leadModel');
  // eslint-disable-next-line global-require
  const Activity = require('../../models/crm/activityModel');
  const lead = await Lead.findById(project.crmLead);
  if (!lead) return { attached: false };
  const att = await attachments.storeGeneratedFile({ ownerKey: 'crm-leads', ownerId: lead._id, buffer, name: `${proposal.proposalNumber}.pdf`, contentType: 'application/pdf', userId });
  let stageNote = '';
  if (!['proposal_sent', 'negotiation', 'won', 'lost'].includes(lead.stage)) {
    // eslint-disable-next-line global-require
    const { evaluateStageTransition, STAGE_LABELS } = require('../../utils/crm/stageRules');
    // eslint-disable-next-line global-require
    const leadService = require('../crm/leadService');
    const role = crmRole || 'sales';
    const followUpAt = lead.followUpAt || new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
    const violations = evaluateStageTransition({ from: lead.stage, to: 'proposal_sent', role, followUpAt, mdApproved: lead.mdApproved, governorate: lead.governorate });
    if (violations.length === 0) {
      await leadService.changeStage(lead._id, { to: 'proposal_sent', followUpAt }, { userId, role });
      stageNote = ' The lead moved to Proposal sent.';
    } else {
      stageNote = ` The lead stays at "${STAGE_LABELS[lead.stage]}" - ${violations.map(v => v.message).join(' ')}`;
    }
  }
  await Activity.create({
    lead: lead._id,
    type: 'proposal',
    body: `Proposal ${proposal.proposalNumber} issued from the Deal Engine (PDF attached, SHA-256 ${proposal.pdfHash.slice(0, 16)}...).${stageNote}`,
    author: userId || null,
  });
  return { attached: true, attachmentId: att._id };
}

async function issueProposal(revisionId, { userId, userName = null, crmRole = null, commercialRole = null, releaseOverrideNote = null } = {}) {
  const revision = await CommercialRevision.findById(revisionId);
  if (!revision) throw new ApiError('Deal Engine revision not found.', 404);
  if (!revision.isCurrent) throw new ApiError('Only the current revision can be issued as a proposal.', 400);
  if (revision.status === 'Draft') {
    throw new ApiError('This revision is in Draft - recalculate it and re-approve it before issuing a proposal.', 400);
  }
  // A failed AC cable sizing is never saved (revisionService.js#computeAndSave) - refused here too.
  if (revision.engineeringResult?.acCable?.protectionOk === false) {
    throw new ApiError(`This revision's AC cable sizing failed (${revision.engineeringResult.acCable.error || revision.engineeringResult.acCable.flag}) - recalculate it before issuing a proposal.`, 400);
  }
  if (revision.releaseStatus !== 'APPROVED FOR ISSUE') {
    throw new ApiError('This revision is NOT RELEASED - every required approval stage must be Approved before a proposal can be issued.', 400);
  }

  // Client retest 18 Dec 2026: an unpriced BOQ line blocks the release - no override.
  assertNoUnpricedLines(revision, 'The proposal');

  // C20 - stale Reference prices and non-Approved suppliers block the release, unless overridden.
  const blockers = releaseBlockers(revision);
  let releaseOverride = null;
  if (blockers.length) {
    const note = String(releaseOverrideNote || '').trim();
    if (!note) {
      throw new ApiError(`This proposal cannot be released yet: ${blockers.join(' ')} Upload current supplier prices and recalculate, or the Commercial Director can override with a note.`, 400, { releaseBlocked: true, reasons: blockers });
    }
    if (!RELEASE_OVERRIDE_ROLES.includes(commercialRole)) throw new ApiError('Only the Commercial Director (or the MD) can release a proposal past the supplier price rule.', 403);
    if (note.length < 5) throw new ApiError('Give a reason for the override (at least 5 characters).', 400);
    releaseOverride = `${userName || 'User'} (${commercialRole}) overrode: ${blockers.join(' ')} Note: ${note.slice(0, 500)}`;
  }

  const project = await CommercialProject.findById(revision.project).populate('customer', 'name');
  if (!project) throw new ApiError('Deal Engine project not found.', 404);
  if (await ensureDealIdentifiers(project)) await project.save();

  const version = (await CommercialProposal.countDocuments({ project: revision.project })) + 1;
  const proposalNumber = proposalNumberFor(project.dealNumber, version);
  const config = await pricingConfigService.getEffectiveConfig(project._id);
  const settings = proposalSettings(config);
  const issueDate = new Date();
  const data = buildProposalData({ project, revision, proposalNumber, issueDate, settings, omPolicy: engineSettings(config).om });
  if (releaseOverride) data.releaseOverride = releaseOverride;
  const pdf = await renderProposalPdf(data, { copy: 'customer', draft: false });
  const pdfHash = crypto.createHash('sha256').update(pdf).digest('hex');
  const stored = await attachments.storeGeneratedFile({ ownerKey: 'commercial-projects', ownerId: project._id, buffer: pdf, name: `${proposalNumber}.pdf`, contentType: 'application/pdf', userId });

  let proposal;
  try {
    proposal = await CommercialProposal.create({
      revision: revision._id,
      project: revision.project,
      version,
      proposalNumber,
      issuedAt: issueDate,
      validUntil: data.validUntil,
      boqLinesSnapshot: withoutSupplierOffers(revision.boqLines),
      pricingSnapshot: revision.pricing,
      feasibilitySnapshot: revision.feasibility,
      documentSnapshot: JSON.parse(JSON.stringify(data)),
      pdfAttachmentId: stored._id,
      pdfHash,
      pdfSize: pdf.length,
      releaseOverride: releaseOverride || null,
      issuedBy: userId,
    });
  } catch (err) {
    await attachments.deleteAttachment(stored).catch(() => {});
    if (err?.code === 11000) throw new ApiError('Another proposal was issued for this project at the same moment - reload and try again.', 409);
    throw err;
  }
  await CommercialProject.updateOne({ _id: project._id }, { $set: { proposalNumber: proposalNumberFor(project.dealNumber, version + 1) } });

  // C17 - never fails the issue: a problem is recorded on the proposal instead.
  try {
    const lead = await attachToLead(project, proposal, pdf, { userId, crmRole });
    if (lead.attached) await CommercialProposal.updateOne({ _id: proposal._id }, { $set: { leadAttachmentId: lead.attachmentId } });
  } catch (err) {
    console.error(`[Deal Engine] proposal ${proposalNumber}: CRM lead attachment failed: ${err.message}`);
    await CommercialProposal.updateOne({ _id: proposal._id }, { $set: { leadAttachmentError: String(err.message).slice(0, 300) } });
  }
  return CommercialProposal.findById(proposal._id).select('-documentSnapshot');
}

/** C15 / C16: an issued proposal's PDF - the stored customer copy, or the internal copy re-rendered from the frozen data. */
async function getProposalPdf(proposalId, { copy = 'customer' } = {}) {
  const proposal = await CommercialProposal.findById(proposalId);
  if (!proposal) throw new ApiError('Proposal not found.', 404);
  if (copy === 'internal') {
    if (!proposal.documentSnapshot) throw new ApiError('This proposal was issued before internal copies were stored - only its figures are available.', 404);
    const data = { ...proposal.documentSnapshot, issueDate: new Date(proposal.documentSnapshot.issueDate), validUntil: new Date(proposal.documentSnapshot.validUntil) };
    return { pdf: await renderProposalPdf(data, { copy: 'internal', draft: false }), proposal };
  }
  if (!proposal.pdfAttachmentId) throw new ApiError('This proposal was issued before PDFs were stored.', 404);
  const { attachment } = await attachments.getAttachment(proposal.pdfAttachmentId);
  const pdf = await attachments.readFileBuffer(attachment.file);
  const hash = crypto.createHash('sha256').update(pdf).digest('hex');
  if (proposal.pdfHash && hash !== proposal.pdfHash) throw new ApiError('The stored PDF does not match its recorded hash - contact the administrator.', 500);
  return { pdf, proposal };
}

async function listProposalsForProject(projectId) {
  return CommercialProposal.find({ project: projectId }).select('-documentSnapshot').populate('issuedBy', 'name').sort({ version: -1 });
}

/** C20 preview: what would block the release of this revision right now (shown on the Proposal tab). */
async function releaseCheck(revisionId) {
  const revision = await CommercialRevision.findById(revisionId).lean();
  if (!revision) throw new ApiError('Deal Engine revision not found.', 404);
  const settings = proposalSettings(await pricingConfigService.getActiveConfig());
  return { blockers: releaseBlockers(revision), unpricedLines: unpricedProposalLines(revision), warrantyGaps: warrantyGapsOf(revision, settings), priceChangedSinceCalculation: !!revision.priceChangedSinceCalculation, priceChangedItems: revision.priceChangedItems || [] };
}

module.exports = { releaseCheck, unpricedProposalLines, issueProposal, previewProposal, getProposalPdf, listProposalsForProject, buildProposalData, withoutSupplierOffers, systemWords, buildOptionData, comparisonRow, omComparisonFields, optionWarranty, warrantyGapsOf };
