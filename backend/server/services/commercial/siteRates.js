'use strict';

// Region Management (18 Dec 2026) - which Rates Matrix rows price a project's site: installation by
// region, transport by the distance band of the project's area (Near / Medium / Far from Cairo), or
// at the Cairo row for Cairo and Giza. The engines keep reading INSTALL_RATES_BY_REGION[region] and
// TRANSPORT_RATES_BY_REGION[region]; applySiteRates() puts the resolved rows under the project's
// region, so the region name is no longer the transport pricing key.
//
// Transport, in order (MD decisions of 18 Dec 2026):
//  1. 'cairo' regions (Cairo, Giza): the Cairo row, no travel fares.
//  2. 'distance' regions: the band's rates once the MD has entered them in the Rates Matrix.
//  3. Until then, an ORIGINAL region keeps its own transport row (no price changes before the band
//     rates exist); a region ADDED on 18 Dec 2026 has no row and cannot be calculated - a clear
//     message, never a zero or a borrowed rate.
// The band comes from the area's distance; with no area chosen, from the band every area of the
// region shares (else the area must be chosen).

const { regionDefinition, locate, regionAreas, GREATER_CAIRO, canonicalRegion } = require('../../utils/commercial/regions');

const WHERE_RATES = 'Pricing Config -> Rates Matrix -> Transport by distance band';

/**
 * @param shape  ratesMatrix.toEngineCatalogShape() of the version in force
 * @param opts   { region, area, settings } - settings = the effective Deal Engine engine settings
 * @returns { region, area, distanceKm, band, bandSource, transportBasis, local, installRow,
 *   installSource, installFrom, transportRow, transportSource, travelFareEgp, problem, note }
 */
function resolveSiteRates(shape, { region, area = null, settings = null } = {}) {
  const key = canonicalRegion(region) || region;
  const def = regionDefinition(key);
  if (!def) return { region: key, unknown: true, problem: null };
  const where = locate(key, area, settings);
  const cairo = def.transportBasis === 'cairo';
  const out = {
    region: key,
    area: where.area,
    distanceKm: where.distanceKm,
    band: cairo ? null : where.band,
    bandSource: cairo ? null : where.bandSource,
    transportBasis: def.transportBasis,
    local: cairo,
    installRow: null,
    installSource: null,
    installFrom: null,
    transportRow: null,
    transportSource: null,
    travelFareEgp: null,
    problem: null,
    note: null,
  };

  const ins = shape.INSTALL_RATES_BY_REGION && shape.INSTALL_RATES_BY_REGION[key];
  if (ins) {
    out.installRow = ins;
    out.installFrom = (shape.INSTALL_SEEDED_FROM && shape.INSTALL_SEEDED_FROM[key]) || null;
    out.installSource = out.installFrom ? 'row-used-today' : 'region';
  }

  const byRegion = shape.TRANSPORT_RATES_BY_REGION || {};
  if (cairo) {
    out.transportRow = byRegion[GREATER_CAIRO] || null;
    out.transportSource = out.transportRow ? 'cairo' : null;
    if (!out.transportRow) out.problem = `The Cairo transport row is missing from the Rates Matrix - ${key} is priced at Cairo rates.`;
    return out;
  }

  const bandRow = out.band && shape.TRANSPORT_RATES_BY_BAND ? shape.TRANSPORT_RATES_BY_BAND[out.band] : null;
  if (bandRow) {
    out.transportRow = bandRow;
    out.transportSource = 'band';
    out.travelFareEgp = shape.TRAVEL_FARE_BY_BAND && shape.TRAVEL_FARE_BY_BAND[out.band] != null ? shape.TRAVEL_FARE_BY_BAND[out.band] : null;
    return out;
  }
  if (byRegion[key]) {
    out.transportRow = byRegion[key];
    out.transportSource = 'region';
    out.note = out.band
      ? `${out.band} band transport rates are not entered yet - ${key}'s own Rates Matrix row is used.`
      : `${key}'s own Rates Matrix row is used (choose the area to price by distance band).`;
    return out;
  }
  if (!out.band) {
    const names = regionAreas(key, settings).map(a => a.name).join(', ');
    out.problem = `Choose the project's area in ${key} (${names}): its areas are in different distance bands${where.bandsInRegion && where.bandsInRegion.length ? ` (${where.bandsInRegion.join(', ')})` : ''}, and the band decides the transport rate. Edit the project to set it.`;
  } else {
    out.problem = `No ${out.band} band transport rates yet: ${key} is priced by distance band (${out.area ? `${out.area}, ` : ''}${out.distanceKm != null ? `${out.distanceKm} km, ` : ''}${out.band}). Enter the Near / Medium / Far rates on ${WHERE_RATES}.`;
  }
  return out;
}

/** The catalog shape with the resolved rows under the project's region (a copy - the input is not changed). */
function applySiteRates(shape, site) {
  if (!site || site.unknown) return shape;
  const install = { ...(shape.INSTALL_RATES_BY_REGION || {}) };
  const transport = { ...(shape.TRANSPORT_RATES_BY_REGION || {}) };
  if (site.installRow) install[site.region] = site.installRow;
  if (site.transportRow) transport[site.region] = site.transportRow;
  else delete transport[site.region];
  return { ...shape, INSTALL_RATES_BY_REGION: install, TRANSPORT_RATES_BY_REGION: transport };
}

/** What the revision records about the site pricing it was calculated with (no rate rows). */
function siteSummary(site) {
  if (!site || site.unknown) return null;
  return {
    region: site.region,
    area: site.area,
    distanceKm: site.distanceKm,
    band: site.band,
    transportBasis: site.transportBasis,
    transportSource: site.transportSource,
    installSource: site.installSource,
    installFrom: site.installFrom,
    travelFareEgp: site.travelFareEgp,
    note: site.note,
  };
}

/** The BOQ transport line's description: where the rate came from. */
function transportDescription(site) {
  if (!site || site.unknown || !site.transportRow) return null;
  const place = site.area ? `${site.region} - ${site.area}` : site.region;
  if (site.transportSource === 'cairo') return `${place} - Cairo rates`;
  if (site.transportSource === 'band') return `${place} - ${site.band} band${site.distanceKm != null ? ` (${site.distanceKm} km from Cairo)` : ''}`;
  return `${place} - Rates matrix row`;
}

module.exports = { resolveSiteRates, applySiteRates, siteSummary, transportDescription };
