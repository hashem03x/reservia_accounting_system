const mongoose = require('mongoose');
const ApiError = require('../utils/apiError');

// Deal Engine (2 Dec 2026): an ARCHIVED project is frozen - no recalculation, BOQ or pricing change,
// approval, proposal, purchase requisition, document upload or ERP link until the MD restores it
// (services/commercial/projectLifecycleService.js). Reads stay allowed (the archived view). Put on the
// individual mutating routes, after requireCommercialAccess.
//
//   requireActiveProject('project')   - :id / :projectId is a CommercialProject id
//   requireActiveProject('revision')  - :id / :revisionId is a CommercialRevision id

const isId = v => mongoose.Types.ObjectId.isValid(String(v || ''));

module.exports = source => async (req, res, next) => {
  try {
    if (req.method === 'GET') return next();
    const db = mongoose.connection.db;
    let projectId = null;
    if (source === 'project') projectId = req.params.projectId || req.params.id;
    else {
      const revisionId = req.params.revisionId || req.params.id;
      if (!isId(revisionId)) return next();
      const rev = await db.collection('commercialrevisions').findOne({ _id: new mongoose.Types.ObjectId(String(revisionId)) }, { projection: { project: 1 } });
      projectId = rev?.project;
    }
    if (!isId(projectId)) return next(); // the handler reports the missing record itself
    const p = await db.collection('commercialprojects').findOne({ _id: new mongoose.Types.ObjectId(String(projectId)) }, { projection: { archived: 1, dealNumber: 1, projectCode: 1 } });
    if (p && p.archived) {
      return next(new ApiError(`Deal ${p.dealNumber || p.projectCode} is archived - it cannot be changed, approved, proposed or converted. The MD can restore it from the archived projects.`, 409));
    }
    return next();
  } catch (err) {
    return next(err);
  }
};
