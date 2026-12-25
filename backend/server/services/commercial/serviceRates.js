'use strict';

// DE-CR-CAT-01 Rev 03, PB-07 / 6.1 - reading and saving the labour, plant, civil, transport and service
// rates (models/commercial/serviceRatesModel.js). A save is a new version; earlier revisions keep the
// unit prices they were calculated with. A rate nobody entered resolves to null, never to 0.
const ApiError = require('../../utils/apiError');
const ServiceRates = require('../../models/commercial/serviceRatesModel');
const { RATE_KEYS } = require('../../utils/commercial/serviceRateKeys');
const { canonicalRegion, EGYPT_REGIONS, DISTANCE_BANDS } = require('../../utils/commercial/regions');

const NOT_ENTERED = 'Rate not entered';

async function getActive(country = 'Egypt', at = new Date()) {
  return ServiceRates.findOne({ country, effectiveDate: { $lte: at } }).sort({ effectiveDate: -1, createdAt: -1 }).lean();
}

/**
 * Picks one rate from a loaded version: the region's own rate first, then the one for every region.
 * A rate by distance band needs the project's band; an expired rate is returned with `expired: true`
 * (the line then shows "Price outdated", it does not lose its price).
 */
function pick(version, key, { region = null, band = null, at = new Date() } = {}) {
  const def = RATE_KEYS[key];
  if (!def) throw new Error(`Unknown service rate "${key}"`);
  const blank = note => ({ key, unitPrice: null, validUntil: null, expired: false, note });
  if (def.byBand && !band) return blank(`${def.en}: choose the project's area - this rate depends on the distance band.`);
  const own = canonicalRegion(region) || region;
  const rows = ((version && version.rates) || []).filter(r => r.key === key && (!def.byBand || r.band === band));
  const row = rows.find(r => r.region && r.region === own) || rows.find(r => !r.region);
  if (!row) return blank(`${NOT_ENTERED}: ${def.en}${def.byBand ? ` (${band})` : ''}`);
  const validUntil = row.validUntil ? new Date(row.validUntil) : null;
  return { key, unitPrice: row.value, validUntil, expired: !!validUntil && validUntil.getTime() < at.getTime(), note: null };
}

/** A resolver bound to one version and site, so a calculation reads the database once. */
async function resolverFor({ country = 'Egypt', region = null, band = null, at = new Date() } = {}) {
  const version = await getActive(country, at);
  return Object.assign(key => pick(version, key, { region, band, at }), { versionId: version ? version._id : null, effectiveDate: version ? version.effectiveDate : null });
}

function cleanRates(list) {
  if (!Array.isArray(list)) throw new ApiError('The rates must be a list.', 400);
  if (list.length > 2000) throw new ApiError('Too many rates in one version.', 400);
  const seen = new Set();
  const out = [];
  for (const r of list) {
    const def = r && RATE_KEYS[r.key];
    if (!def) throw new ApiError(`"${r && r.key}" is not a rate.`, 400);
    if (r.value === null || r.value === undefined || r.value === '') continue; // blank = not entered
    const value = Number(r.value);
    if (!Number.isFinite(value) || value < 0 || value > 1e7) throw new ApiError(`${def.en}: enter a rate between 0 and 10,000,000.`, 400);
    // A zero rate would price work at nothing without anybody giving a reason (F-03).
    if (value === 0) throw new ApiError(`${def.en}: a rate of 0 is not accepted - leave it blank until it is known.`, 400);
    const region = r.region ? canonicalRegion(r.region) : null;
    if (r.region && !EGYPT_REGIONS.includes(region)) throw new ApiError(`${def.en}: unknown region "${r.region}".`, 400);
    const band = def.byBand ? r.band || null : null;
    if (def.byBand && !DISTANCE_BANDS.includes(band)) throw new ApiError(`${def.en}: choose the distance band (${DISTANCE_BANDS.join(', ')}).`, 400);
    const validUntil = r.validUntil ? new Date(r.validUntil) : null;
    if (validUntil && Number.isNaN(validUntil.getTime())) throw new ApiError(`${def.en}: the valid-until date is not a date.`, 400);
    const id = [r.key, region, band].join('|');
    if (seen.has(id)) throw new ApiError(`${def.en}${region ? `, ${region}` : ''}${band ? `, ${band}` : ''} is listed twice.`, 400);
    seen.add(id);
    out.push({ key: r.key, region, band, value, validUntil });
  }
  return out;
}

/** Saves a new version (always the full list of rates). */
async function saveVersion(country, { rates, note } = {}, user = null) {
  const reason = String(note || '').trim().slice(0, 500);
  if (!reason) throw new ApiError('A reason is required to save the rates.', 400);
  const doc = await ServiceRates.create({ country, rates: cleanRates(rates), note: reason, effectiveDate: new Date(), createdBy: user ? user._id : null, createdByName: user ? user.name || null : null });
  return doc.toObject();
}

/** What the rates page shows: every rate that can be entered, the version in force and the recent ones. */
async function getView(country = 'Egypt') {
  const [current, history] = await Promise.all([
    getActive(country),
    ServiceRates.find({ country }).sort({ effectiveDate: -1, createdAt: -1 }).limit(20).select('effectiveDate note createdByName').lean(),
  ]);
  return { country, keys: Object.entries(RATE_KEYS).map(([key, d]) => ({ key, ...d })), bands: DISTANCE_BANDS, regions: EGYPT_REGIONS, current, history };
}

module.exports = { getActive, pick, resolverFor, saveVersion, getView, cleanRates, NOT_ENTERED };
