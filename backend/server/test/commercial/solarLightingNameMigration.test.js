const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// DE-CR-CAT-01 Rev 03, C-01: the optional rename script reports by default and never touches codes or revisions (LOCAL Mongo).
const DB_URI = process.env.TEST_DB_URI;
const maybeTest = DB_URI ? test : test.skip;
const quiet = async fn => { const { log } = console; console.log = () => {}; try { return await fn(); } finally { console.log = log; } };
let migrate;

before(async () => {
  if (!DB_URI) return;
  await mongoose.connect(DB_URI);
  await mongoose.connection.dropDatabase();
  ({ migrateSolarLightingName: migrate } = require('../../scripts/migrateSolarLightingName'));
});
after(async () => {
  if (!DB_URI) return;
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

maybeTest('C-01: report changes nothing; --yes renames open records only and is repeatable', async () => {
  const db = mongoose.connection;
  const Project = require('../../models/commercial/commercialProjectModel');
  const Revision = require('../../models/commercial/commercialRevisionModel');
  const Lead = require('../../models/crm/leadModel');
  const at = new Date('2026-01-01');
  await db.collection(Project.collection.name).insertMany([{ projectCode: 'STL-000001', category: 'Street Lighting', updatedAt: at }, { projectCode: 'ONG-000001', category: 'On-Grid C&I' }]);
  await db.collection(Revision.collection.name).insertOne({ category: 'Street Lighting' });
  await db.collection(Lead.collection.name).insertOne({ refCode: 'L-1', category: 'Street Lighting' });

  const report = await quiet(() => migrate({ apply: false, connect: false }));
  assert.equal(report.changed.dealProjects.length, 1);
  assert.equal(await Project.countDocuments({ category: 'Street Lighting' }), 1);

  await quiet(() => migrate({ apply: true, connect: false }));
  const project = await Project.findOne({ projectCode: 'STL-000001' }).lean();
  assert.equal(project.category, 'Solar Lighting');
  assert.equal(project.updatedAt.getTime(), at.getTime());
  assert.equal(await Project.countDocuments({ category: 'On-Grid C&I' }), 1);
  assert.equal(await Lead.countDocuments({ category: 'Solar Lighting' }), 1);
  assert.equal(await Revision.countDocuments({ category: 'Street Lighting' }), 1);

  const again = await quiet(() => migrate({ apply: true, connect: false }));
  assert.deepEqual(again.changed, { dealProjects: [], sandboxSimulations: [], crmLeads: [] });
});
