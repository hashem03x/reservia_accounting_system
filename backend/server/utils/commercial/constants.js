// Reservia Commercial - shared enums, mirrors the convention in utils/crm/constants.js.

const categoryRegistry = require('./categoryRegistry');

// 'Hybrid' (30 Nov 2026): a first-class system type next to On-Grid and Off-Grid (project code HYB).
// The BUILT-IN names only: the live list, settings included, is categoryRegistry.names() (DE-CR-CAT-01 C-02).
const CATEGORIES = categoryRegistry.BUILT_IN.map(c => c.name);
// The CRM lead's system type (utils/crm/constants.js SYSTEM_TYPES) -> the Deal Engine category it opens as.
const SYSTEM_TYPE_TO_CATEGORY = { on_grid: 'On-Grid C&I', off_grid: 'Off-Grid', hybrid: 'Hybrid' };

/** The system type (on_grid / off_grid / hybrid) of a Deal Engine category, or null for the others. */
function systemTypeOfCategory(category) {
  if (category === 'On-Grid C&I' || category === 'Utility Scale') return 'on_grid';
  if (category === 'Off-Grid') return 'off_grid';
  if (category === 'Hybrid') return 'hybrid';
  return null;
}
const SCOPES = ['Supply & Installation', 'Supply Only', 'Installation Only'];
// systemsRegistry.js's COMMERCIAL.roles - repeated here as a plain array for validators that
// can't import the registry's richer shape.
const ROLES = ['md', 'commercial_director', 'sales', 'technical', 'procurement', 'member'];
const APPROVAL_STAGES = ['STAGE1', 'STAGE2', 'MD'];
const APPROVAL_STATUSES = ['Pending', 'Approved', 'Rejected'];
const BOQ_LINE_SOURCES = ['auto', 'manual', 'override'];
const PROPOSAL_VALIDITY_DAYS = 14;

module.exports = { CATEGORIES, SYSTEM_TYPE_TO_CATEGORY, systemTypeOfCategory, SCOPES, ROLES, APPROVAL_STAGES, APPROVAL_STATUSES, BOQ_LINE_SOURCES, PROPOSAL_VALIDITY_DAYS };
