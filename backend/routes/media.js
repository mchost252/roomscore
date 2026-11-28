const express = require('express');
const router = express.Router();
const { protect } = require('../middleware/auth');
const { acknowledgeMediaReceived } = require('../services/mediaRetentionService');

router.post('/received', protect, async (req, res, next) => {
  try {
    const messageId = typeof req.body?.messageId === 'string' ? req.body.messageId.trim() : '';
    if (!messageId) {
      return res.status(400).json({ success: false, message: 'messageId is required' });
    }
    const acknowledged = await acknowledgeMediaReceived(req.user.id, messageId);
    if (!acknowledged) {
      return res.status(404).json({ success: false, message: 'Attachment receipt not found' });
    }
    return res.json({ success: true });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
