'use strict';

// DE-CR-CAT-01 Rev 03, 6.1 - every rate Reservia can enter, with its unit. Codes only, no figures:
// the change request asks for blank rates ("Do not put in numbers of your own").
// `byBand`: the rate is entered per distance band (Near / Medium / Far).
const RATE_KEYS = Object.freeze({
  // People, EGP per person-day
  engineer: { group: 'people', unit: 'person-day', en: 'Engineer' },
  supervisor: { group: 'people', unit: 'person-day', en: 'Site supervisor' },
  mason: { group: 'people', unit: 'person-day', en: 'Mason' },
  helper: { group: 'people', unit: 'person-day', en: 'Helper' },
  fitter: { group: 'people', unit: 'person-day', en: 'Fitter' },
  electrician: { group: 'people', unit: 'person-day', en: 'Electrician' },
  plumber: { group: 'people', unit: 'person-day', en: 'Plumber' },
  commissioning_technician: { group: 'people', unit: 'person-day', en: 'Commissioning technician' },
  service_technician: { group: 'people', unit: 'person-day', en: 'Service technician' },
  // Lifting and tools, EGP per day
  crane: { group: 'lifting', unit: 'day', en: 'Crane or lifting truck with driver' },
  digger: { group: 'lifting', unit: 'day', en: 'Digger or auger' },
  rock_breaker: { group: 'lifting', unit: 'day', en: 'Rock breaker' },
  generator: { group: 'lifting', unit: 'day', en: 'Generator' },
  scaffold: { group: 'lifting', unit: 'day', en: 'Scaffold and roof safety set' },
  small_tools: { group: 'lifting', unit: 'day', en: 'Small tools' },
  // Civil works
  excavation: { group: 'civil', unit: 'm³', en: 'Excavation' },
  concrete: { group: 'civil', unit: 'm³', en: 'Concrete' },
  reinforcing_steel: { group: 'civil', unit: 'kg', en: 'Reinforcing steel' },
  formwork_backfill: { group: 'civil', unit: 'pole', en: 'Formwork and backfill' },
  surface_asphalt: { group: 'civil', unit: 'm²', en: 'Surface repair, asphalt' },
  surface_tiles: { group: 'civil', unit: 'm²', en: 'Surface repair, tiles' },
  surface_concrete: { group: 'civil', unit: 'm²', en: 'Surface repair, concrete' },
  roof_base: { group: 'civil', unit: 'base', en: 'Roof base and waterproofing' },
  // Transport and stay
  truck: { group: 'transport', unit: 'trip', en: 'Truck', byBand: true },
  loading: { group: 'transport', unit: 'trip', en: 'Loading or unloading' },
  vehicle: { group: 'transport', unit: 'day', en: 'Vehicle on site' },
  crew_travel: { group: 'transport', unit: 'round trip', en: 'Crew travel', byBand: true },
  accommodation: { group: 'transport', unit: 'person-night', en: 'Accommodation and meals' },
  guarded_store: { group: 'transport', unit: 'week', en: 'Guarded store' },
  // Testing and handover
  survey_visit: { group: 'handover', unit: 'visit', en: 'Survey visit' },
  water_test: { group: 'handover', unit: 'lot', en: 'Water test' },
  night_test: { group: 'handover', unit: 'lot', en: 'Night test' },
  pressure_test: { group: 'handover', unit: 'lot', en: 'Pressure test and filling' },
  handover: { group: 'handover', unit: 'lot', en: 'Handover file and training' },
  // Service
  cleaning_materials: { group: 'service', unit: 'light-visit', en: 'Cleaning materials' },
  scale_removal: { group: 'service', unit: 'lot', en: 'Scale removal, per tank' },
  repair_callout: { group: 'service', unit: 'visit', en: 'Repair call-out', byBand: true },
});

module.exports = { RATE_KEYS };
