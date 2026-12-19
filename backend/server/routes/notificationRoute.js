const express = require('express');
const asyncHandler = require('express-async-handler');
const authController = require('../controller/user/authController');
const apiResponse = require('../utils/apiResponse');
const service = require('../services/system/notificationService');

// /api/v1/notifications - the signed-in user's own internal notifications, and nobody else's.
const router = express.Router();
router.use(authController.protect);

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { rows, total, unread, page, pages } = await service.listFor(req.user._id, { unread: req.query.unread === '1', page: req.query.page, limit: req.query.limit });
    res.status(200).json({ ...apiResponse('Notifications', true, rows, { currentPage: page, numberOfPages: pages, total }), unread });
  })
);
router.post(
  '/read',
  asyncHandler(async (req, res) => {
    res.status(200).json({ ...apiResponse('Notifications marked as read', true), unread: await service.markRead(req.user._id, { ids: req.body?.ids, all: req.body?.all === true }) });
  })
);

module.exports = router;
