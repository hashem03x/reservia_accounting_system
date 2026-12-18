const { Schema, model } = require('mongoose');

// Reservia Commercial - per-country Rates Matrix (On_Grid.xlsx `Material Price List`!A104:F123,
// the only rates table any of the three workbooks define). One document per country, versioned by
// `effectiveDate` so a future rate change never alters a past revision's already-resolved numbers
// (every revision stores the exact install/transport rate it used - see commercialRevisionModel.js
// - so this collection only needs to answer "what does this region/band cost TODAY").
const ratesConfigSchema = new Schema(
  {
    country: { type: String, required: true, trim: true },
    regions: { type: [String], required: true },
    // Each array below is parallel to `regions`, one row of 5 size-band values per region (bands:
    // <=15, >15-30, >30-50, >50-100, >100 kWp - the Rates Matrix's own header labels).
    installRatesEgpPerKwpByRegion: { type: [[Number]], required: true },
    transportRatesEgpByRegion: { type: [[Number]], required: true },
    // Region Management (18 Dec 2026): transport by DISTANCE BAND from Cairo, 5 size-band values each
    // (same size bands as above). Empty until the MD enters them (MD decision: no rates are derived
    // from the per-region rows). A band with rates prices every distance-based region in it; until
    // then an original region keeps its own row above and an added region cannot be calculated.
    transportRatesEgpByBand: {
      Near: { type: [Number], default: undefined },
      Medium: { type: [Number], default: undefined },
      Far: { type: [Number], default: undefined },
    },
    // Travel fare per crew member (EGP) by distance band, for the site travel line. Blank = the
    // project's own fare (or the 1,200 default) as before.
    travelFareEgpByBand: {
      Near: { type: Number, default: null },
      Medium: { type: Number, default: null },
      Far: { type: Number, default: null },
    },
    mountingStructureRatesEgpPerKwp: {
      Rooftop: { type: Number, required: true },
      'Ground Mounted': { type: Number, required: true },
      'Hangar Roof': { type: Number, required: true },
    },
    earthingRateEgpPerKwp: { type: Number, required: true, default: 100 },
    accessoriesRateEgpPerKwp: { type: Number, required: true, default: 85 },
    dcCableRouteMPerKwp: { type: Number, required: true, default: 8 },
    // AC cable-breaker protection coordination (IEC 60364-433, In <= Iz): the fraction of a cable's
    // table ampacity (catalogData/onGridCatalog.js#AC_CABLE_AMPACITY_A) it can be trusted for once
    // installation conditions (grouping, ambient temperature, conduit vs free air) are accounted
    // for. 0.8 is the default validated by the 2026 engineering review that found a 60 kW
    // inverter's table-selected 3x35mm2 AC cable left behind a 125 A breaker unprotected - see
    // onGridEngine.js#sizeAcCable. Configurable per country/revision like every other rate here,
    // never hardcoded in the engine itself.
    acCableDeratingFactor: { type: Number, required: true, default: 0.8, min: 0.1, max: 1 },
    effectiveDate: { type: Date, required: true, default: Date.now },
    // Where this version came from: the db:seed-commercial-materials script, the reference matrix
    // loaded from the Pricing Config page, or rates entered on that page. Optional - documents
    // created before this field read as 'seed'.
    source: { type: String, enum: ['seed', 'reference', 'manual', 'workbook'], default: 'manual' },
    note: { type: String, trim: true, maxlength: 500, default: '' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

ratesConfigSchema.index({ country: 1, effectiveDate: -1 });

module.exports = model('CommercialRatesConfig', ratesConfigSchema);
