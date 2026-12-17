// Developer Note Rev 01, L5 (17 Dec 2026): the lead's size travels to the Deal Engine project as its
// estimated capacity and is shown next to the design kWp; a gap above 30% (either way) is flagged so
// a wrong estimate - or a design that drifted from what the customer asked for - is visible.
// Pure: both figures come from stored data (the project's estimatedKwp, the revision's own result);
// when either is missing there is no gap, never an assumed one.

const GAP_FLAG_PCT = 0.3;

/** { estimatedKwp, designKwp, gapPct, flag } - gapPct = (design - estimate) / estimate, 4 decimals; null without both figures. */
function capacityGap(estimatedKwp, designKwp) {
  const est = Number(estimatedKwp);
  const design = Number(designKwp);
  const out = { estimatedKwp: est > 0 ? est : null, designKwp: design > 0 ? design : null, gapPct: null, flag: false, thresholdPct: GAP_FLAG_PCT };
  if (!(est > 0) || !(design > 0)) return out;
  out.gapPct = Math.round(((design - est) / est) * 10000) / 10000;
  out.flag = Math.abs(out.gapPct) > GAP_FLAG_PCT + 1e-9;
  return out;
}

module.exports = { capacityGap, GAP_FLAG_PCT };
