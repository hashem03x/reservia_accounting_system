const ApiError = require('../apiError');
const priceBook = require('../../services/commercial/priceBookLookup');
const offGridEngine = require('../../services/commercial/offGridEngine');

// Public Project Estimator (Part 3/4 of the Deal Engine simulation initiative, Dec 2026) - catalog
// item picks the real internal Engineering Input forms always ask a human to make manually
// (On-Grid/Off-Grid/Hybrid's PV module - resolvePvModule throws "Choose the PV module" with no
// model/key at all; Off-Grid's battery and inverter - resolveOffGridInput throws "Select the X from
// the Price Book" with no auto-selection path whatsoever). An anonymous public visitor can never be
// shown the internal Price Book to pick from (that would leak the supplier catalog itself), so this
// module picks FOR them - the cheapest technically valid item for the quantity it would actually
// take, using the real engines' own exported pure sizing functions (offGridEngine.js#sizeBattery/
// sizeInverter) so the comparison is genuine "lowest valid total cost," never a second formula. This
// mirrors the SAME philosophy already approved elsewhere in the Deal Engine (On-Grid's automatic
// cheapest-valid-inverter selection, Hybrid's resolveBatteryPick/resolveInverterPick) - applied here
// to the one spot (Off-Grid) where the real system has no auto-select today, only a manual one.
// Never modifies boqService.js/offGridEngine.js; only calls their existing exports extra times.

/**
 * The cheapest valid PV module in the live Price Book, by EGP/Watt - used for On-Grid, Off-Grid and
 * Hybrid alike. Module cost scales ~linearly with wattage (modulesRequired = ceil(requiredW /
 * pmaxW)), so ranking by the module's own stored `pricePerWatt` (the same figure
 * assertUsablePvModulePrice validates) is a faithful "lowest valid price" proxy without re-running
 * the sizing formula per candidate.
 */
async function pickCheapestPvModuleKey() {
  const items = await priceBook.getItemsByCategory('PV Modules');
  const modules = priceBook.toPvModuleShape(items);
  const valid = modules.filter(m => typeof m.pricePerWatt === 'number' && Number.isFinite(m.pricePerWatt) && m.pricePerWatt > 0 && m.pmaxW > 0);
  if (!valid.length) throw new ApiError('No PV module in the Price Book has a usable price yet - try again shortly.', 503);
  valid.sort((a, b) => a.pricePerWatt - b.pricePerWatt);
  return valid[0].key;
}

/**
 * The cheapest valid "Lithium Batteries"-category item for an Off-Grid night-energy requirement,
 * by total cost at the quantity it would actually take (offGridEngine.js#sizeBattery, called once
 * per real candidate - never a second battery-sizing formula).
 */
async function pickCheapestOffGridBatteryKey({ nightWh, autonomyNights, depthOfDischarge, systemEfficiency }) {
  const items = await priceBook.getItemsByCategory('Lithium Batteries');
  let best = null;
  let bestCost = Infinity;
  for (const it of items) {
    const voltageV = it.attrs?.voltageV ?? it.n1;
    const capacityAh = it.attrs?.capacityAh ?? it.n2;
    if (!(typeof it.unitPrice === 'number' && Number.isFinite(it.unitPrice) && it.unitPrice > 0)) continue;
    if (!(voltageV > 0 && capacityAh > 0)) continue;
    const sized = offGridEngine.sizeBattery({ nightWh, autonomyNights, depthOfDischarge, systemEfficiency, batteryUnitVoltage: voltageV, batteryUnitAh: capacityAh });
    const totalCost = sized.unitsRequired * it.unitPrice;
    if (totalCost < bestCost) { bestCost = totalCost; best = it; }
  }
  if (!best) throw new ApiError('No battery in the Price Book has a usable price and specification yet - try again shortly.', 503);
  return best.key;
}

/**
 * The cheapest valid "Off-Grid Inverter"-category item for a required AC load / PV input, by total
 * cost at the quantity it would actually take (offGridEngine.js#sizeInverter, same convention as
 * the battery picker above).
 */
async function pickCheapestOffGridInverterKey({ connectedW, simultaneityFactor, safetyMargin, installedPvW, maxPvInputW }) {
  const items = await priceBook.getItemsByCategory('Off-Grid Inverter');
  let best = null;
  let bestCost = Infinity;
  for (const it of items) {
    const ratedKw = it.attrs?.ratedKw ?? it.n1;
    if (!(typeof it.unitPrice === 'number' && Number.isFinite(it.unitPrice) && it.unitPrice > 0)) continue;
    if (!(ratedKw > 0)) continue;
    const sized = offGridEngine.sizeInverter({ connectedW, simultaneityFactor, safetyMargin, installedPvW, inverterAcRatingW: ratedKw * 1000, maxPvInputW });
    const totalCost = sized.unitsRequired * it.unitPrice;
    if (totalCost < bestCost) { bestCost = totalCost; best = it; }
  }
  if (!best) throw new ApiError('No inverter in the Price Book has a usable price and specification yet - try again shortly.', 503);
  return best.key;
}

module.exports = { pickCheapestPvModuleKey, pickCheapestOffGridBatteryKey, pickCheapestOffGridInverterKey };
