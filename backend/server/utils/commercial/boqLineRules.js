'use strict';

// DE-CR-CAT-01 Rev 03, F-03 to F-07 - the ONE place that decides what a BOQ line's price means and
// what a customer may see of it. Every check (Fully priced, approval, release, proposal, export)
// calls this file, so two screens can never disagree about the same line. Pure: no database.
//
//   quantity 0            not supplied: never printed, never priced, never blocks anything (F-05, F-07)
//   marked "by client"    the client does it: zero cost, printed as an exclusion (LI-42 / WI-42)
//   blank cost            "Price needed": allowed while drafting, blocks approval and release (F-03)
//   cost of 0             allowed only with a typed reason, else it blocks like a blank cost (F-03)
//
// 29 Dec 2026 - every line is Included (also when nothing is stored), Optional or Excluded:
//   included   part of the base offer: its cost, price and GP count
//   optional   priced and printed on its own; never in the base price, cost or GP
//   excluded   not offered: printed under the exclusions, counts nowhere and never blocks anything

const STATUS = Object.freeze({
  NOT_SUPPLIED: 'not_supplied',
  BY_CLIENT: 'by_client',
  PRICE_NEEDED: 'price_needed',
  ZERO_NEEDS_REASON: 'zero_needs_reason',
  ZERO_WITH_REASON: 'zero_with_reason',
  OUTDATED: 'outdated',
  PRICED: 'priced',
  EXCLUDED: 'excluded',
});

const CLASSIFICATIONS = Object.freeze(['included', 'optional', 'excluded']);
const classificationOf = line => (line && (line.classification === 'optional' || line.classification === 'excluded') ? line.classification : 'included');
/** Counts in the base offer: totals, COGS, GP, VAT, payback, budget and purchase requests. */
const inBase = line => !!line && classificationOf(line) === 'included';
const isOptional = line => classificationOf(line) === 'optional';
const isExcluded = line => classificationOf(line) === 'excluded';

const isNumber = v => typeof v === 'number' && Number.isFinite(v);
const hasText = v => typeof v === 'string' && v.trim() !== '';

const hasSupply = line => !!line && isNumber(line.qty) && line.qty > 0 && line.byClient !== true;
/** A line the base offer really supplies: Included, a quantity above 0 and not left to the client. */
const isSupplied = line => hasSupply(line) && inBase(line);
/** A line the customer may add at its own price. */
const isOffered = line => hasSupply(line) && isOptional(line);
/** A line whose price a customer can see, in the base or as an option: its supplier and quote must be valid. */
const isQuoted = line => isSupplied(line) || isOffered(line);

/** True when the line's price has passed its validity (a typed quote date, or the Price Book's own flag). */
function isOutdated(line, now = new Date()) {
  if (line.quoteValidUntil && new Date(line.quoteValidUntil).getTime() < now.getTime()) return true;
  return (line.priceFlags || []).includes('RECHECK PRICE');
}

function lineStatus(line, now = new Date()) {
  if (!line) return STATUS.NOT_SUPPLIED;
  if (isExcluded(line)) return STATUS.EXCLUDED;
  if (line.byClient === true) return STATUS.BY_CLIENT;
  if (line.qty === 0) return STATUS.NOT_SUPPLIED;
  // A blank quantity is an engine placeholder nobody completed: not "zero", still to be priced.
  if (!isNumber(line.qty) || !isNumber(line.unitPrice) || !isNumber(line.total)) return STATUS.PRICE_NEEDED;
  if (line.unitPrice === 0 || line.total === 0) return hasText(line.zeroCostReason) ? STATUS.ZERO_WITH_REASON : STATUS.ZERO_NEEDS_REASON;
  return isOutdated(line, now) ? STATUS.OUTDATED : STATUS.PRICED;
}

const BLOCKING = [STATUS.PRICE_NEEDED, STATUS.ZERO_NEEDS_REASON];

/** The lines that stop "Fully priced", approval and release: [{ component, status, message }]. */
function unpricedLines(lines, now = new Date()) {
  return (lines || [])
    .map(line => ({ line, status: lineStatus(line, now) }))
    .filter(x => BLOCKING.includes(x.status))
    .map(({ line, status }) => ({
      component: line.component,
      description: line.customerDescription || line.description || null,
      status,
      message: status === STATUS.PRICE_NEEDED ? `"${line.component}" has no price` : `"${line.component}" has a cost of 0 and no reason`,
    }));
}

const isFullyPriced = lines => (lines || []).some(isSupplied) && unpricedLines(lines).length === 0;

/** Lines that may appear on a customer copy (F-04, F-05; "Show to customer: No" keeps the cost, hides the line). */
const customerLines = lines => (lines || []).filter(l => isSupplied(l) && l.showToCustomer !== false);

/**
 * The customer-facing text of a line (F-06). A manual line saved before the two text fields existed
 * has only `description`, which was used for internal wording such as a supplier's quote date - so it
 * falls back to the item NAME, never to that text. The internal note is never read here.
 */
function customerText(line) {
  if (hasText(line.customerDescription)) return line.customerDescription.trim();
  if (line.source === 'manual') return String(line.component || '').replace(/\s*\(manual\)$/i, '').trim();
  return String(line.description || line.component || '').trim();
}

/** Optional lines a customer copy prices separately, and excluded lines it names under the exclusions. */
const optionalLines = lines => (lines || []).filter(l => isOffered(l) && l.showToCustomer !== false);
const excludedLines = lines => (lines || []).filter(l => isExcluded(l) && l.qty !== 0 && l.showToCustomer !== false);

module.exports = { CLASSIFICATIONS, classificationOf, inBase, isOptional, isExcluded, isOffered, isQuoted, optionalLines, excludedLines, STATUS, lineStatus, unpricedLines, isFullyPriced, isSupplied, isOutdated, customerLines, customerText };
