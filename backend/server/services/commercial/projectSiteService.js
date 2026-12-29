'use strict';

// Region Management (18 Dec 2026) - a project's region or area change is a pricing-impacting event:
// the current revision was already invalidated by the edit (status Draft, every sign-off reset -
// revisionService.js#invalidateCurrentRevision); this re-prices it straight away, every option of an
// option set included, with the new region's installation row, distance-band transport and yield.
// The figures before and after go into the project's history entry. If the repricing cannot run
// (e.g. the band rates are not entered yet), the revision stays Draft with the reason and the history
// says so - never the old prices presented as current.

const CommercialRevision = require('../../models/commercial/commercialRevisionModel');
const CommercialProject = require('../../models/commercial/commercialProjectModel');
const revisionService = require('./revisionService');
const revisionOptions = require('./revisionOptions');
const { withGrossProfit } = require('./commercialPricingService');
const { inBase } = require('../../utils/commercial/boqLineRules');

const lineTotal = (lines, component) => {
  const hit = (lines || []).filter(l => inBase(l) && l.component === component && l.total != null);
  return hit.length ? Math.round(hit.reduce((s, l) => s + Number(l.total || 0), 0) * 100) / 100 : null;
};

/** The figures a region change can move, for one option (or the revision without an option set). */
function figures(source) {
  if (!source) return null;
  const pricing = source.pricing ? withGrossProfit(source.pricing) : null;
  return {
    netExclVat: pricing?.netExclVat ?? null,
    cogs: pricing?.cogs ?? null,
    grossProfitPct: pricing?.grossProfitPct ?? null,
    installation: lineTotal(source.boqLines, 'Installation') ?? lineTotal(source.boqLines, 'Installation & Testing'),
    transport: lineTotal(source.boqLines, 'Transportation'),
    travel: lineTotal(source.boqLines, 'Travel & Accommodation'),
    band: source.regionPricing?.band ?? null,
    transportSource: source.regionPricing?.transportSource ?? null,
    yieldKwhPerKwp: source.feasibility?.assumptions?.yieldKwhPerKwp ?? null,
  };
}

function snapshot(revision) {
  const plain = typeof revision.toObject === 'function' ? revision.toObject() : revision;
  const opts = revisionOptions.getOptions(plain);
  if (plain.optionSetActive && opts.length) return opts.map(o => ({ key: o.key, name: o.name || null, data: figures(o) }));
  return [{ key: null, name: null, data: figures(plain) }];
}

/**
 * Re-prices the project's current revision after a region/area change. Returns the repricing record
 * stored on the history entry: { status: 'repriced' | 'failed' | 'skipped', options: [{ key, name,
 * before, after }], error?, revisionNumber }.
 */
async function repriceAfterSiteChange(projectId, { userId = null, roles = [], invalidatedRevision = null } = {}) {
  const project = await CommercialProject.findById(projectId);
  if (!project || !project.currentRevision) return { status: 'skipped', reason: 'No revision to reprice yet.' };
  if (project.outcome === 'Won') return { status: 'skipped', reason: 'The deal is Won - its revision is locked; create a new revision to reprice.' };
  const revId = project.currentRevision._id || project.currentRevision;
  // The figures as they were BEFORE the change (the invalidated revision still holds them).
  const beforeDoc = invalidatedRevision || (await CommercialRevision.findById(revId));
  const before = snapshot(beforeDoc);
  const revisionNumber = beforeDoc.revisionNumber ?? null;
  try {
    const fresh = await CommercialRevision.findById(revId);
    const keys = fresh.optionSetActive && fresh.options?.length ? fresh.options.map(o => o.key) : [];
    const mirror = keys.length ? revisionOptions.mirrorKey(fresh) : null;
    // The stored top level (the mirror option, or the only calculation) first, then every other option.
    let revision = await revisionService.recomputeCurrentRevision(revId, null, { userId, roles });
    for (const key of keys.filter(k => k !== mirror)) revision = await revisionService.recomputeOption(revId, key, null, { userId, roles });
    const after = snapshot(await CommercialRevision.findById(revId));
    return {
      status: 'repriced',
      revisionNumber,
      options: before.map(b => ({ key: b.key, name: b.name, before: b.data, after: (after.find(a => a.key === b.key) || {}).data || null })),
    };
  } catch (err) {
    // Whatever was recalculated before the failure, the revision as a whole is not priced for the new
    // site: back to Draft with the reason (approvals and issue stay blocked).
    const reason = `Region changed - automatic repricing failed: ${err.message}`.slice(0, 500);
    await CommercialRevision.updateOne({ _id: revId }, { $set: { status: 'Draft', invalidatedAt: new Date(), invalidationReason: reason, releaseStatus: 'NOT RELEASED' } });
    return { status: 'failed', revisionNumber, error: err.message, options: before.map(b => ({ key: b.key, name: b.name, before: b.data, after: null })) };
  }
}

module.exports = { repriceAfterSiteChange, figures };
