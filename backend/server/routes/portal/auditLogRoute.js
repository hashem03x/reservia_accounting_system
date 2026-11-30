const { Router } = require('express');
const asyncHandler = require('express-async-handler');
const authController = require('../../controller/user/authController');
const auditService = require('../../services/system/auditService');
const apiResponse = require('../../utils/apiResponse');

// GET /api/v1/audit-log - the generic audit trail (models/system/auditLogModel.js), read-only, for
// the MD (an active `md` membership in any business system) and platform administrators.
const router = Router();
router.use(authController.protect);

router.get(
  '/',
  asyncHandler(async (req, res) => {
    auditService.assertCanReadAuditLog(req.user);
    const { module, entity, entityId, action, user, from, to, page, limit } = req.query;
    res.status(200).json(apiResponse('Audit log', true, await auditService.list({ module, entity, entityId, action, user, from, to, page, limit })));
  })
);

module.exports = router;
