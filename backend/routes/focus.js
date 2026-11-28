const express = require('express');
const crypto = require('crypto');
const Joi = require('joi');
const router = express.Router();
const { prisma } = require('../config/database');
const { protect } = require('../middleware/auth');
const logger = require('../utils/logger');
const { recordDailyActivity } = require('../utils/streak');
const { evaluateAndUnlock } = require('../services/trophyService');

const startSessionSchema = Joi.object({
  clientId: Joi.string().max(191),
  taskId: Joi.string().max(191).allow('', null),
  taskTitle: Joi.string().max(500).allow('', null),
  mode: Joi.string().valid('deep', 'sprint', 'flow', 'custom').default('deep'),
  durationMinutes: Joi.number().integer().min(1).max(999).default(25),
  startedAt: Joi.date().iso(),
  soundUsed: Joi.string().max(100).allow('', null),
}).required();

const completionSchema = Joi.object({
  completedAt: Joi.date().iso(),
}).required();

// All routes are mounted at /api/me and require auth.

// @route   POST /api/me/focus-sessions
// @desc    Record a started focus session (mobile sends its client-generated id)
// @access  Private
router.post('/focus-sessions', protect, async (req, res, next) => {
  const { error, value } = startSessionSchema.validate(req.body, { abortEarly: false, stripUnknown: true });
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

  try {
    const {
      clientId,
      taskId,
      taskTitle,
      mode,
      durationMinutes,
      startedAt,
      soundUsed,
    } = value;
    const sessionId = clientId || crypto.randomUUID();
    const existing = await prisma.focusSession.findUnique({ where: { id: sessionId } });
    if (existing) {
      if (existing.userId !== req.user.id) {
        return res.status(409).json({ success: false, message: 'Session ID is already in use' });
      }
      return res.json({ success: true, session: { ...existing, _id: existing.id } });
    }

    const sessionData = {
      id: sessionId,
      userId: req.user.id,
      taskId: taskId || null,
      taskTitle: taskTitle || null,
      mode,
      durationMinutes,
      soundUsed: soundUsed || null,
      status: 'ACTIVE',
      startedAt: startedAt ? new Date(startedAt) : new Date(),
    };
    let node;
    try {
      node = await prisma.focusSession.create({ data: sessionData });
    } catch (error) {
      if (error.code !== 'P2002') throw error;
      const duplicate = await prisma.focusSession.findUnique({ where: { id: sessionId } });
      if (!duplicate || duplicate.userId !== req.user.id) {
        return res.status(409).json({ success: false, message: 'Session ID is already in use' });
      }
      return res.json({ success: true, session: { ...duplicate, _id: duplicate.id } });
    }
    res.status(201).json({ success: true, session: { ...node, _id: node.id } });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/me/focus-sessions/:id/complete
// @desc    Mark a focus session completed, returns XP reward
// @access  Private
router.post('/focus-sessions/:id/complete', protect, async (req, res, next) => {
  const { error, value } = completionSchema.validate(req.body, { abortEarly: false, stripUnknown: true });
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

  try {
    const { completedAt } = value;
    const completion = await prisma.$transaction(async (tx) => {
      const existing = await tx.focusSession.findFirst({
        where: { id: req.params.id, userId: req.user.id },
      });
      if (!existing) return { notFound: true };

      if (existing.status === 'COMPLETED') {
        return { node: existing, reward: existing.reward || 0, alreadyCompleted: true };
      }
      if (existing.status !== 'ACTIVE') {
        return { inactive: true };
      }

      const reward = Math.min(999, Math.max(5, Number(existing.durationMinutes) || 0));
      const claimed = await tx.focusSession.updateMany({
        where: { id: existing.id, userId: req.user.id, status: 'ACTIVE' },
        data: {
          status: 'COMPLETED',
          completedAt: completedAt ? new Date(completedAt) : new Date(),
          reward,
        },
      });
      if (claimed.count === 0) {
        const current = await tx.focusSession.findFirst({
          where: { id: existing.id, userId: req.user.id },
        });
        if (current?.status === 'COMPLETED') {
          return { node: current, reward: current.reward || 0, alreadyCompleted: true };
        }
        return { inactive: true };
      }

      const node = await tx.focusSession.findFirst({
        where: { id: existing.id, userId: req.user.id },
      });
      await tx.user.update({
        where: { id: req.user.id },
        data: {
          xp: { increment: reward },
          lastActive: new Date(),
        },
      });
      return { node, reward, alreadyCompleted: false };
    });
    if (completion.notFound) {
      return res.status(404).json({ success: false, message: 'Session not found' });
    }
    if (completion.inactive) {
      return res.status(409).json({ success: false, message: 'Session is not active' });
    }
    const { node, reward } = completion;
    if (completion.alreadyCompleted) {
      return res.json({
        success: true,
        reward,
        session: { ...node, _id: node.id },
        alreadyCompleted: true,
      });
    }

    const streakResult = await recordDailyActivity({
      userId: req.user.id,
      timezone: req.user.timezone || 'UTC',
      occurredAt: node.completedAt,
    });

    const io = req.app.get('io');
    if (streakResult?.changed) {
      io?.to(`user:${req.user.id}`).emit('streak:updated', {
        userId: req.user.id,
        streak: streakResult.streak,
        longestStreak: streakResult.longestStreak,
        streakChanged: true,
        activityDate: streakResult.activityDate,
        activityType: 'focus_session',
        sessionId: node.id,
        taskId: node.taskId,
        taskTitle: node.taskTitle,
        points: reward,
      });
    }

    evaluateAndUnlock(req.user.id).catch(() => {
      logger.error('Trophy evaluation failed');
    });

    res.json({
      success: true,
      reward,
      session: { ...node, _id: node.id },
      streak: streakResult?.streak ?? req.user.streak ?? 0,
      streakChanged: streakResult?.changed === true,
    });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/me/focus-sessions/:id/abandon
// @desc    Mark a focus session abandoned
// @access  Private
router.post('/focus-sessions/:id/abandon', protect, async (req, res, next) => {
  try {
    const { abandonedAt } = req.body;
    const existing = await prisma.focusSession.findFirst({
      where: { id: req.params.id, userId: req.user.id },
    });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Session not found' });
    }
    await prisma.focusSession.update({
      where: { id: existing.id },
      data: {
        status: 'ABANDONED',
        abandonedAt: abandonedAt ? new Date(abandonedAt) : new Date(),
      },
    });
    res.json({ success: true });
  } catch (error) {
    next(error);
  }
});

// @route   GET /api/me/focus-stats
// @desc    Aggregate focus stats for the current user
// @access  Private
router.get('/focus-stats', protect, async (req, res, next) => {
  try {
    const completed = await prisma.focusSession.findMany({
      where: { userId: req.user.id, status: 'COMPLETED' },
      orderBy: { completedAt: 'desc' },
    });

    const totalSessions = completed.length;
    const totalMinutes = completed.reduce((sum, s) => sum + (s.durationMinutes || 0), 0);
    const longestSession = completed.reduce((max, s) => Math.max(max, s.durationMinutes || 0), 0);

    // Current streak (consecutive days with completions)
    const days = new Set(
      completed.map((s) => new Date(s.completedAt || s.startedAt).toDateString()),
    );
    let currentStreak = 0;
    const today = new Date();
    for (let i = 0; i < 365; i++) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      if (days.has(d.toDateString())) {
        currentStreak++;
      } else if (i > 0) {
        break;
      }
    }

    // Weekly minutes, Mon = 0
    const weeklyData = [0, 0, 0, 0, 0, 0, 0];
    const now = new Date();
    const startOfWeek = new Date(now);
    startOfWeek.setDate(now.getDate() - ((now.getDay() + 6) % 7));
    startOfWeek.setHours(0, 0, 0, 0);
    for (const s of completed) {
      const d = new Date(s.completedAt || s.startedAt);
      if (d >= startOfWeek) {
        weeklyData[(d.getDay() + 6) % 7] += s.durationMinutes || 0;
      }
    }

    res.json({ success: true, totalSessions, totalMinutes, currentStreak, longestSession, weeklyData });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
