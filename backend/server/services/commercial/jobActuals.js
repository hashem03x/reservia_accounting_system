'use strict';

// DE-CR-CAT-01 Rev 03, PB-09 - the real person-days, crane days and trips of a finished job beside the
// estimate the BOQ made, so the rates and the engine defaults can be corrected from real work.
const CommercialProject = require('../../models/commercial/commercialProjectModel');
const CommercialRevision = require('../../models/commercial/commercialRevisionModel');
const ApiError = require('../../utils/apiError');
const { isSupplied } = require('../../utils/commercial/boqLineRules');

const FIELDS = ['personDays', 'craneDays', 'trips'];
const LABELS = { personDays: ['Person-days', 'person-day'], craneDays: ['Crane days', 'day'], trips: ['Trips', 'trip'] };
const round2 = n => Math.round((n + Number.EPSILON) * 100) / 100;

function estimateFrom(lines) {
  const out = { personDays: 0, craneDays: 0, trips: 0 };
  for (const l of (lines || []).filter(isSupplied)) {
    if (l.unit === 'person-day' || l.unit === 'person-night') out.personDays += l.qty;
    else if (l.unit === 'trip' || l.unit === 'round trip') out.trips += l.qty;
    else if (l.unit === 'day' && /crane/i.test(l.component)) out.craneDays += l.qty;
  }
  return Object.fromEntries(FIELDS.map(k => [k, round2(out[k])]));
}

async function save(projectId, body, { userId = null, userName = null } = {}) {
  const project = await CommercialProject.findById(projectId);
  if (!project) throw new ApiError('Deal Engine project not found.', 404);
  const actual = {};
  for (const k of FIELDS) {
    const v = body?.[k];
    if (v === undefined || v === null || v === '') continue;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw new ApiError(`${k} must be a number of 0 or more.`, 400);
    actual[k] = n;
  }
  if (!Object.keys(actual).length) throw new ApiError('Enter the person-days, crane days or trips of the job.', 400);
  const revision = project.currentRevision ? await CommercialRevision.findById(project.currentRevision).select('boqLines').lean() : null;
  const record = { actual, estimated: estimateFrom(revision?.boqLines), at: new Date(), by: userId, byName: userName };
  await CommercialProject.updateOne({ _id: project._id }, { $set: { jobActuals: record } });
  return record;
}

/** Average of the last `count` recorded jobs, estimate beside actual. A figure nobody entered is left out. */
async function averages(count = 5) {
  const projects = await CommercialProject.find({ 'jobActuals.at': { $ne: null } }).sort({ 'jobActuals.at': -1 }).limit(count).select('jobActuals').lean();
  const mean = (side, key) => {
    const values = projects.map(p => (p.jobActuals.actual[key] === undefined ? undefined : p.jobActuals[side]?.[key])).filter(v => typeof v === 'number');
    return values.length ? round2(values.reduce((s, v) => s + v, 0) / values.length) : null;
  };
  const items = FIELDS.flatMap(k => ['estimated', 'actual'].map(side => ({ key: `${k}_${side}`, label: `${LABELS[k][0]} (${side})`, value: mean(side, k), unit: LABELS[k][1] })));
  return { jobs: projects.length, items: items.filter(i => i.value !== null) };
}

module.exports = { save, averages, estimateFrom };
