const express = require('express');
const router = express.Router();
const moment = require('moment-timezone');
const { protect } = require('../middleware/auth');
const { prisma } = require('../config/database');
const { evaluateAndUnlock } = require('../services/trophyService');
const logger = require('../utils/logger');
const { calculateTaskXp } = require('../utils/xp');
const { getLocalDayKey, recordDailyActivity } = require('../utils/streak');

function fireTrophyCheck(userId) {
  if (!userId) return;
  evaluateAndUnlock(userId).catch(() =>
    logger.error('Trophy evaluation failed'),
  );
}

// @route   GET /api/personal-tasks
// @desc    Get user's personal tasks
// @access  Private
router.get('/', protect, async (req, res, next) => {
  try {
    const tasks = await prisma.personalTask.findMany({
      where: {
        userId: req.user.id
      },
      orderBy: {
        createdAt: 'desc'
      }
    });

    res.json({ success: true, tasks });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/personal-tasks
// @desc    Create personal task
// @access  Private
router.post('/', protect, async (req, res, next) => {
  try {
    const { id, title, description, taskType, daysOfWeek, allDay, dueDate, priority, bucket, reminderOffsetMinutes } = req.body;

    if (!title || title.trim().length === 0) {
      return res.status(400).json({ success: false, message: 'Title is required' });
    }

    const taskId = typeof id === 'string' && id.trim() ? id.trim() : undefined;
    if (taskId) {
      const existing = await prisma.personalTask.findFirst({
        where: { id: taskId, userId: req.user.id },
      });
      if (existing) {
        return res.json({ success: true, task: existing });
      }
    }

    const task = await prisma.personalTask.create({
      data: {
        ...(taskId ? { id: taskId } : {}),
        userId: req.user.id,
        title: title.trim(),
        description: description?.trim(),
        taskType: taskType || 'daily',
        daysOfWeek: Array.isArray(daysOfWeek) ? daysOfWeek.join(',') : null,
        allDay: allDay === true,
        priority: priority || 'medium',
        bucket: bucket || null,
        dueDate: dueDate ? new Date(dueDate) : null,
        reminderOffsetMinutes: Number.isInteger(reminderOffsetMinutes) && reminderOffsetMinutes >= 0
          ? reminderOffsetMinutes
          : null
      }
    });

    const io = req.app.get('io');
    io?.to(`user:${req.user.id}`).emit('personal_task:created', { task });

    res.json({ success: true, task });
  } catch (error) {
    next(error);
  }
});

// @route   PUT /api/personal-tasks/:taskId
// @desc    Update personal task
// @access  Private
router.put('/:taskId', protect, async (req, res, next) => {
  try {
    const task = await prisma.personalTask.findFirst({
      where: { id: req.params.taskId, userId: req.user.id }
    });

    if (!task) {
      return res.status(404).json({ success: false, message: 'Task not found' });
    }

    const { title, description, taskType, daysOfWeek, allDay, dueDate, priority, bucket, reminderOffsetMinutes } = req.body;

    const updatedTask = await prisma.personalTask.update({
      where: { id: req.params.taskId },
      data: {
        ...(title !== undefined && { title: title.trim() }),
        ...(description !== undefined && { description: description.trim() }),
        ...(taskType !== undefined && { taskType }),
        ...(daysOfWeek !== undefined && { daysOfWeek: Array.isArray(daysOfWeek) ? daysOfWeek.join(',') : null }),
        ...(allDay !== undefined && { allDay: allDay === true }),
        ...(priority !== undefined && { priority }),
        ...(bucket !== undefined && { bucket }),
        ...(dueDate !== undefined && { dueDate: dueDate ? new Date(dueDate) : null }),
        ...(reminderOffsetMinutes !== undefined && {
          reminderOffsetMinutes: Number.isInteger(reminderOffsetMinutes) && reminderOffsetMinutes >= 0
            ? reminderOffsetMinutes
            : null,
        })
      }
    });

    const io = req.app.get('io');
    io?.to(`user:${req.user.id}`).emit('personal_task:updated', { task: updatedTask });

    res.json({ success: true, task: updatedTask });
  } catch (error) {
    next(error);
  }
});

// @route   DELETE /api/personal-tasks/:taskId
// @desc    Delete personal task
// @access  Private
router.delete('/:taskId', protect, async (req, res, next) => {
  try {
    const task = await prisma.personalTask.findFirst({
      where: { id: req.params.taskId, userId: req.user.id }
    });

    if (!task) {
      return res.status(404).json({ success: false, message: 'Task not found' });
    }

    await prisma.personalTask.delete({
      where: { id: req.params.taskId }
    });

    const io = req.app.get('io');
    io?.to(`user:${req.user.id}`).emit('personal_task:deleted', { taskId: req.params.taskId });

    res.json({ success: true, message: 'Task deleted' });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/personal-tasks/:taskId/complete
// @desc    Complete personal task
// @access  Private
router.post('/:taskId/complete', protect, async (req, res, next) => {
  try {
    const task = await prisma.personalTask.findFirst({
      where: { id: req.params.taskId, userId: req.user.id }
    });

    if (!task) {
      return res.status(404).json({ success: false, message: 'Task not found' });
    }

    const configuredTimezone = req.user.timezone || 'UTC';
    const timezone = moment.tz.zone(configuredTimezone) ? configuredTimezone : 'UTC';
    const occurredAt = new Date();
    const todayKey = getLocalDayKey(occurredAt, timezone);
    const completedKey = task.completedAt
      ? getLocalDayKey(new Date(task.completedAt), timezone)
      : null;
    const repeats = task.taskType === 'daily' || task.taskType === 'custom';
    if (task.isCompleted && (!repeats || completedKey === todayKey)) {
      return res.status(400).json({ success: false, message: 'Task already completed today' });
    }

    const localDayStart = moment.tz(occurredAt, timezone).startOf('day').toDate();
    const completionWhere = {
      id: task.id,
      userId: req.user.id,
      OR: repeats
        ? [
          { isCompleted: false },
          { isCompleted: true, completedAt: null },
          { isCompleted: true, completedAt: { lt: localDayStart } },
        ]
        : [{ isCompleted: false }],
    };
    const updatedTask = await prisma.$transaction(async transaction => {
      const claim = await transaction.personalTask.updateMany({
        where: completionWhere,
        data: { isCompleted: true, completedAt: occurredAt },
      });
      if (claim.count !== 1) return null;

      await transaction.user.update({
        where: { id: req.user.id },
        data: {
          totalTasksCompleted: { increment: 1 },
          xp: { increment: calculateTaskXp(task.points, task.priority) },
        },
      });

      return transaction.personalTask.findFirst({
        where: { id: task.id, userId: req.user.id },
      });
    });

    if (!updatedTask) {
      const currentTask = await prisma.personalTask.findFirst({
        where: { id: task.id, userId: req.user.id },
      });
      if (!currentTask) {
        return res.status(404).json({ success: false, message: 'Task not found' });
      }
      const currentCompletedKey = currentTask.completedAt
        ? getLocalDayKey(new Date(currentTask.completedAt), timezone)
        : null;
      if (currentTask.isCompleted && (!repeats || currentCompletedKey === todayKey)) {
        return res.status(400).json({ success: false, message: 'Task already completed today' });
      }
      return res.status(409).json({ success: false, message: 'Task changed while completing; please retry' });
    }

    const streakResult = await recordDailyActivity({
      userId: req.user.id,
      timezone,
      occurredAt,
    });

    const io = req.app.get('io');
    io?.to(`user:${req.user.id}`).emit('personal_task:updated', { task: updatedTask });
    if (streakResult?.changed) {
      io?.to(`user:${req.user.id}`).emit('streak:updated', {
        userId: req.user.id,
        streak: streakResult.streak,
        longestStreak: streakResult.longestStreak,
        streakChanged: true,
        activityDate: streakResult.activityDate,
        activityType: 'personal_task',
        taskId: updatedTask.id,
        taskTitle: updatedTask.title,
      });
    }

    fireTrophyCheck(req.user.id);

    res.json({
      success: true,
      task: updatedTask,
      streak: streakResult?.streak ?? req.user.streak ?? 0,
      streakChanged: streakResult?.changed === true,
    });
  } catch (error) {
    next(error);
  }
});

router.post('/:taskId/uncomplete', protect, async (req, res, next) => {
  try {
    const task = await prisma.personalTask.findFirst({
      where: { id: req.params.taskId, userId: req.user.id },
    });

    if (!task) {
      return res.status(404).json({ success: false, message: 'Task not found' });
    }

    const updatedTask = await prisma.personalTask.update({
      where: { id: task.id },
      data: { isCompleted: false, completedAt: null },
    });

    if (task.isCompleted) {
      await prisma.user.update({
        where: { id: req.user.id },
        data: {
          totalTasksCompleted: { decrement: 1 },
          xp: { decrement: calculateTaskXp(task.points, task.priority) },
        },
      });
    }

    const io = req.app.get('io');
    io?.to(`user:${req.user.id}`).emit('personal_task:updated', { task: updatedTask });
    res.json({ success: true, task: updatedTask });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
