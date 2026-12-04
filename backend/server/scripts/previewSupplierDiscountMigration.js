/**
 * "Supplier Discount & Net COGS Pricing" (4 Dec 2026) - existing-project migration, PHASE 1 ONLY.
 *
 * READ-ONLY. This script never calls .save(), .updateOne(), updateConfig(), or any other write.
 * It connects to the real database (dbSafety.js guards, same as every other migration script),
 * loads every project's CURRENT revision, and reports what batch re-pricing with the new
 * supplier-discount-aware engine WOULD produce - without saving anything, to anything.
 *
 * There is deliberately no "--apply"/execute mode in this file. Phase 2 (actual execution) is a
 * separate script to be written and run only after the MD has reviewed this report and approved it
 * in writing. Do not add a write path to this file without that approval.
 *
 * Usage:
 *   node server/scripts/previewSupplierDiscountMigration.js                 # human-readable report to stdout
 *   node server/scripts/previewSupplierDiscountMigration.js --json out.json # also write the full detail as JSON
 *
 * ---- What "migrating" an existing revision means here ----
 * Every existing revision's stored `pricing.supplierDiscountPct` is already 0 (the field did not
 * exist before this feature; pricingConfigService.js#normalize backfills it to 0 on read). This
 * script re-prices each current revision's STORED BOQ lines with the SAME engine function the
 * "Re-price the current revision" button uses (commercialPricingService.priceCommercialRevision,
 * fed the stored boqLines - identical math to revisionService.js#applyPricingConfig), using each
 * line's OWN supplierDiscountPct (0 unless an MD has already entered one on that revision) and the
 * revision's own stored levers and VAT. Mathematically, for every project that has not yet had a
 * supplier discount entered on any line, New === Old exactly (0% supplier discount changes nothing -
 * N = L). The report below exists to PROVE that with real numbers, line by line, rather than assert
 * it - and to separately flag the one thing that genuinely needs a judgment call: old `discountPct`
 * values that might have been someone's stand-in for a supplier discount before this feature existed.
 *
 * ---- Old ambiguous "Discount %" values ----
 * `discountPct` has been the CUSTOMER discount (sales authority, capped by salesLimits.discountMaxPct,
 * taken on COGS per the 2 Dec 2026 rule) in this schema the whole time - there has never been a
 * separate supplier-discount field until now, so there is no historical field that unambiguously
 * meant "this stands in for a supplier discount". Per the task's explicit instruction ("leave
 * ambiguous cases at 0% and report them, never guess"), this script does NOT attempt to reclassify
 * any existing discountPct value into a supplier discount - every project with a non-zero
 * discountPct is listed in its own section below for the MD to inspect and decide, and is otherwise
 * left untouched (supplier discount stays 0%, exactly as it is today).
 */
'use strict';

const mongoose = require('mongoose');
const fs = require('fs');
const { loadEnv, assertDbUriConfigured, assertSafeDatabaseName, assertNotLeopardDatabase, SafetyError } = require('./lib/dbSafety');

const r2 = n => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 100) / 100 : null);
const pct = v => (typeof v === 'number' && Number.isFinite(v) ? `${Math.round(v * 1000) / 10}%` : '-');
const money = n => (typeof n === 'number' && Number.isFinite(n) ? n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '-');

async function previewSupplierDiscountMigration({ connect = true, log = console.log, jsonOutPath = null } = {}) {
  if (connect) {
    loadEnv();
    assertDbUriConfigured();
    log('Connecting to database (read-only)...');
    await mongoose.connect(process.env.DB_URI, { autoIndex: false, autoCreate: false });
    const dbName = assertSafeDatabaseName(mongoose.connection);
    log(`Connected (db: ${dbName}). This script performs NO writes.`);
    await assertNotLeopardDatabase(mongoose.connection);
  }

  // CommercialProject auto-populates its User refs (customer/createdBy/designerUser/owner/
  // projectManager) on every find - the User model must be registered before that runs.
  // eslint-disable-next-line global-require
  require('../models/userModel');
  // eslint-disable-next-line global-require
  const CommercialProject = require('../models/commercial/commercialProjectModel');
  // eslint-disable-next-line global-require
  const CommercialRevision = require('../models/commercial/commercialRevisionModel');
  // eslint-disable-next-line global-require
  const CommercialProposal = require('../models/commercial/commercialProposalModel');
  // eslint-disable-next-line global-require
  const { priceCommercialRevision, pricingLeversOf } = require('../services/commercial/commercialPricingService');

  const projects = await CommercialProject.find({}).select('projectCode name category outcome dealNumber').lean();
  const issuedRevisionIds = new Set((await CommercialProposal.find({}).select('revision').lean()).map(p => String(p.revision)));

  const rows = []; // per-project before/after summary
  const detail = {}; // projectCode -> per-line detail
  const excluded = [];
  const needsReview = []; // non-zero legacy discountPct, flagged for manual MD review
  const reconciliationDiscrepancies = [];
  let pregoSection = null;

  for (const project of projects) {
    // eslint-disable-next-line no-await-in-loop
    const revision = await CommercialRevision.findOne({ project: project._id, isCurrent: true }).lean();
    if (!revision) {
      excluded.push({ projectCode: project.projectCode, name: project.name, reason: 'No current revision (no BOQ priced yet).' });
      continue;
    }
    if (!revision.pricing || revision.pricing.netExclVat == null || !(revision.boqLines || []).length) {
      excluded.push({ projectCode: project.projectCode, name: project.name, reason: 'Current revision has no priced BOQ.' });
      continue;
    }
    const isWon = project.outcome === 'Won';
    const isIssued = issuedRevisionIds.has(String(revision._id));
    const isSignedOff = revision.approvalWorkflow === 3;
    if (isWon || isIssued) {
      excluded.push({
        projectCode: project.projectCode, name: project.name,
        reason: isWon ? 'Deal is Won - revision is locked.' : 'Revision already issued to the customer (has a proposal) - never changes.',
        revisionNumber: revision.revisionNumber,
      });
      continue;
    }

    const oldPricing = revision.pricing;
    const legacyDiscountPct = oldPricing.discountPct || 0;
    if (legacyDiscountPct > 1e-9) {
      needsReview.push({
        projectCode: project.projectCode, name: project.name, dealNumber: project.dealNumber || null,
        existingDiscountPct: legacyDiscountPct, existingDiscountAmt: r2(oldPricing.discountAmt),
        note: 'Has a non-zero customer Discount % already. Left exactly as-is (still the customer discount) - ' +
          'no historical field distinguishes whether any part of this was ever meant as a supplier concession, ' +
          'so nothing is reclassified. MD review only if this project is suspected of conflating the two.',
      });
    }

    // Re-price the STORED boqLines with the SAME engine function applyPricingConfig/the "Re-price
    // the current revision" button uses - each line's own (today, always 0) supplierDiscountPct.
    const levers = pricingLeversOf(oldPricing);
    const newPricing = priceCommercialRevision({
      kWp: oldPricing.designKwp ?? null, vatPct: oldPricing.vatPct ?? 0,
      ...levers, lines: revision.boqLines,
    });

    const lineRows = revision.boqLines.map(l => {
      const oldCost = typeof l.total === 'number' ? l.total : null;
      const sd = typeof l.supplierDiscountPct === 'number' ? l.supplierDiscountPct : (levers.supplierDiscountPct || 0);
      const newNet = oldCost == null ? null : oldCost * (1 - sd);
      return {
        component: l.component, lineNo: l.lineNo ?? null,
        oldListCost: r2(oldCost), supplierDiscountPct: sd, newNetCost: r2(newNet),
        changed: oldCost != null && Math.abs((oldCost - (newNet ?? oldCost))) > 0.005,
      };
    });
    const changedLines = lineRows.filter(l => l.changed);

    const cogsDelta = Math.abs((oldPricing.cogs ?? 0) - (newPricing.cogs ?? 0));
    const netDelta = Math.abs((oldPricing.netExclVat ?? 0) - (newPricing.netExclVat ?? 0));
    if (cogsDelta > 0.5 || netDelta > 0.5) {
      // Expected to be ~0 for every project with no supplier discount entered yet. A real gap here
      // means the stored pricing and a fresh priceLines() computation over the stored boqLines
      // disagree for some OTHER reason (e.g. a config/rule change since this revision was last
      // priced) - exactly the Prego situation; reported, never silently “fixed”.
      reconciliationDiscrepancies.push({
        projectCode: project.projectCode, name: project.name, dealNumber: project.dealNumber || null,
        oldCogs: r2(oldPricing.cogs), recomputedCogs: r2(newPricing.cogs), cogsDelta: r2(cogsDelta),
        oldNetExclVat: r2(oldPricing.netExclVat), recomputedNetExclVat: r2(newPricing.netExclVat), netDelta: r2(netDelta),
      });
    }

    if (project.projectCode === 'ONG-000001') {
      pregoSection = buildPregoSection(project, revision, oldPricing, newPricing);
    }

    const category = changedLines.length > 0 ? 'changed' : (cogsDelta > 0.5 || netDelta > 0.5 ? 'reconciliation-discrepancy' : 'ready-no-change');
    rows.push({
      projectCode: project.projectCode, name: project.name, dealNumber: project.dealNumber || null, category: project.category,
      revisionNumber: revision.revisionNumber, isSignedOff, migrationCategory: category,
      changedLinesCount: changedLines.length,
      old: { cogs: r2(oldPricing.cogs), netExclVat: r2(oldPricing.netExclVat), grossProfit: r2(oldPricing.grossProfit), grossProfitPct: oldPricing.grossProfitPct ?? null },
      new: { cogs: r2(newPricing.cogs), netExclVat: r2(newPricing.netExclVat), grossProfit: r2(newPricing.grossProfit), grossProfitPct: newPricing.grossProfitPct ?? null },
    });
    detail[project.projectCode] = lineRows;
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    totals: {
      projectsScanned: projects.length,
      included: rows.length,
      excluded: excluded.length,
      needsReview: needsReview.length,
      reconciliationDiscrepancies: reconciliationDiscrepancies.length,
      projectsWithAnyLineChange: rows.filter(r => r.changedLinesCount > 0).length,
    },
    rows, excluded, needsReview, reconciliationDiscrepancies, prego: pregoSection,
  };

  printReport(log, summary, detail);

  if (jsonOutPath) {
    fs.writeFileSync(jsonOutPath, JSON.stringify({ ...summary, detail }, null, 2));
    log(`\nFull detail written to ${jsonOutPath}`);
  }

  log('\n=== NOTHING WAS SAVED. This is a read-only preview (Phase 1). Execution requires a separate, explicitly MD-approved Phase 2 run. ===');
  return summary;
}

function buildPregoSection(project, revision, oldPricing, newPricing) {
  return {
    projectCode: project.projectCode, dealNumber: project.dealNumber || null, revisionNumber: revision.revisionNumber,
    supplierDiscountPctOnThisRevision: revision.boqLines.some(l => (l.supplierDiscountPct || 0) > 0) ? 'non-zero on at least one line' : '0% on every line',
    storedPricingSummary: `Stored pricing figures: COGS ${money(oldPricing.cogs)}, net excl. VAT ${money(oldPricing.netExclVat)}.`,
    recomputedPricingSummary: `Fresh recomputation with today's engine over the same stored lines: COGS ${money(newPricing.cogs)}, net excl. VAT ${money(newPricing.netExclVat)}.`,
    explanation:
      'Prego\'s reported 150,117 EGP gap between the old pricing summary and the BOQ line totals (investigated earlier in this engagement via a read-only query against the real database) is NOT related to the supplier-discount feature - Prego\'s own supplier discount is 0% on every line. ' +
      'It is the exact, expected consequence of a PRIOR, already-MD-approved rule change: Config v13 (2 Dec 2026) moved the category addition and the customer discount from being taken "on the marked-up price" to being taken "on COGS alone". ' +
      'Prego\'s current revision was priced BEFORE that 2 Dec 2026 rule change and has never been recalculated since, so its stored pricing summary still reflects the pre-v13 basis while a fresh recomputation (or the BOQ line totals, which are live) reflects the post-v13 basis - hence the gap. ' +
      'This script does not alter Prego\'s stored pricing. If Prego is included in the Phase 2 batch, this is the figure that will move (independently of anything to do with supplier discounts) - call it out to the MD explicitly before approving Prego in the batch.',
  };
}

function printReport(log, summary, detail) {
  log('\n================ Supplier Discount Migration - Phase 1 Preview ================');
  log(`Generated: ${summary.generatedAt}`);
  log(`Projects scanned: ${summary.totals.projectsScanned}`);
  log(`  Included (current revision, safe to preview):  ${summary.totals.included}`);
  log(`  Excluded (Won / issued to customer / no BOQ):   ${summary.totals.excluded}`);
  log(`  Needs manual review (non-zero legacy Discount%): ${summary.totals.needsReview}`);
  log(`  Reconciliation discrepancies found:             ${summary.totals.reconciliationDiscrepancies}`);
  log(`  Projects where any BOQ line actually changes:   ${summary.totals.projectsWithAnyLineChange}`);

  log('\n--- Per-project before/after (Old -> New: COGS, Net Price, GP, GP%) ---');
  for (const r of summary.rows) {
    log(
      `[${r.migrationCategory}] ${r.projectCode} "${r.name}" rev.${r.revisionNumber}${r.isSignedOff ? ' (signed off)' : ''}: ` +
      `COGS ${money(r.old.cogs)} -> ${money(r.new.cogs)} | Net ${money(r.old.netExclVat)} -> ${money(r.new.netExclVat)} | ` +
      `GP ${money(r.old.grossProfit)} (${pct(r.old.grossProfitPct)}) -> ${money(r.new.grossProfit)} (${pct(r.new.grossProfitPct)}) | changed lines: ${r.changedLinesCount}`
    );
  }

  if (summary.excluded.length) {
    log('\n--- Excluded (never touched, listed for visibility only) ---');
    for (const e of summary.excluded) log(`  - ${e.projectCode || '(no code)'} "${e.name}": ${e.reason}`);
  }

  if (summary.needsReview.length) {
    log('\n--- Needs manual review: existing non-zero customer Discount % (left unchanged, not reclassified) ---');
    for (const n of summary.needsReview) log(`  - ${n.projectCode} "${n.name}": discountPct ${pct(n.existingDiscountPct)} (${money(n.existingDiscountAmt)}) - ${n.note}`);
  }

  if (summary.reconciliationDiscrepancies.length) {
    log('\n--- Reconciliation discrepancies (stored pricing vs. a fresh recomputation over the same lines) ---');
    for (const d of summary.reconciliationDiscrepancies) {
      log(`  - ${d.projectCode} "${d.name}": COGS ${money(d.oldCogs)} -> ${money(d.recomputedCogs)} (delta ${money(d.cogsDelta)}); Net ${money(d.oldNetExclVat)} -> ${money(d.recomputedNetExclVat)} (delta ${money(d.netDelta)})`);
    }
  }

  if (summary.prego) {
    log('\n--- Prego (ONG-000001) discrepancy investigation ---');
    log(`  ${summary.prego.storedPricingSummary}`);
    log(`  ${summary.prego.recomputedPricingSummary}`);
    log(`  Supplier discount on this revision: ${summary.prego.supplierDiscountPctOnThisRevision}`);
    log(`  ${summary.prego.explanation}`);
  }

  const changedProjects = summary.rows.filter(r => r.changedLinesCount > 0);
  if (changedProjects.length) {
    log('\n--- Per-line detail for projects with at least one changed line ---');
    for (const r of changedProjects) {
      log(`  ${r.projectCode}:`);
      for (const l of detail[r.projectCode].filter(x => x.changed)) {
        log(`    - ${l.component}: list ${money(l.oldListCost)} x (1 - ${pct(l.supplierDiscountPct)}) = net ${money(l.newNetCost)}`);
      }
    }
  } else {
    log('\nNo BOQ line changes anywhere: every current revision has 0% supplier discount on every line today, so N = L everywhere and nothing moves.');
  }
}

if (require.main === module) {
  const jsonArgIdx = process.argv.indexOf('--json');
  const jsonOutPath = jsonArgIdx !== -1 ? process.argv[jsonArgIdx + 1] : null;
  previewSupplierDiscountMigration({ jsonOutPath })
    .then(() => mongoose.disconnect())
    .catch(async err => {
      console.error(err instanceof SafetyError ? err.message : `Preview failed: ${err.message}`);
      await mongoose.disconnect().catch(() => {});
      process.exitCode = 1;
    });
}

module.exports = { previewSupplierDiscountMigration };
