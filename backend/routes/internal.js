const express = require('express');
const crypto = require('crypto');
const Joi = require('joi');
const router = express.Router();
const { prisma } = require('../config/database');

/**
 * Internal API — High-level actions triggered by the AI Agent
 * Protected by INTERNAL_SECRET header.
 */

const authenticateInternal = (req, res, next) => {
  const secret = req.headers['x-internal-secret'];
  const expectedSecret = process.env.INTERNAL_SECRET;
  if (!expectedSecret) {
    return res.status(503).json({ error: 'Internal API is not configured' });
  }
  if (typeof secret !== 'string') {
    return res.status(401).json({ error: 'Unauthorized internal access' });
  }
  const supplied = Buffer.from(secret);
  const expected = Buffer.from(expectedSecret);
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
    return res.status(401).json({ error: 'Unauthorized internal access' });
  }
  next();
};

const deployTaskSchema = Joi.object({
  roomId: Joi.string().min(1).max(191).required(),
  userId: Joi.string().min(1).max(191).required(),
  title: Joi.string().trim().min(1).max(100).required(),
  description: Joi.string().max(500).allow('', null),
  points: Joi.number().integer().min(1).max(10).default(10),
}).required();

router.post('/tasks/deploy', authenticateInternal, async (req, res, next) => {
  const { error, value } = deployTaskSchema.validate(req.body, { abortEarly: false, stripUnknown: true });
  if (error) {
    return res.status(400).json({
      success: false,
      message: 'Validation error',
      errors: error.details.map(detail => ({
        field: detail.path.join('.'),
        message: detail.message,
      })),
    });
  }
  const { roomId, userId, title, description, points } = value;

  try {
    const task = await prisma.roomTask.create({
      data: {
        roomId,
        title: title.toUpperCase(),
        description: description || '',
        points: points || 10,
        createdBy: userId,
        isActive: true,
      },
    });

    // Emit socket event so mobile apps see it instantly
    const io = req.app.get('io');
    if (io) {
      io.to(roomId).emit('task:created', {
        roomId,
        task: { ...task, _id: task.id }
      });
    }

    res.json({ success: true, task });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
