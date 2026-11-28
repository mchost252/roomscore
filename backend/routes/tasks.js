const express = require('express');
const router = express.Router();
const { prisma } = require('../config/database');
const NotificationService = require('../services/notificationService');
const PushNotificationService = require('../services/pushNotificationService');
const { protect, isRoomMember, isRoomAdmin, getActiveRoomMemberIds } = require('../middleware/auth');
const { validate, createTaskSchema, updateTaskSchema } = require('../middleware/validation');
const logger = require('../utils/logger');
const { calculateTaskXp } = require('../utils/xp');
const cloudinaryService = require('../services/cloudinaryService');
const { evaluateAndUnlock } = require('../services/trophyService');
const { getLocalDayKey, recordDailyActivity, shiftDayKey } = require('../utils/streak');
const {
  getRoomRecordTimestamps,
  getRoomRecordExpiryWithParent,
  isRoomRecordExpired,
  getRetainedRoomRecordFilter,
} = require('../utils/roomRetention');

// Fire-and-forget trophy evaluator. Never throws into the calling route.
function fireTrophyCheck(userId) {
  if (!userId) return;
  evaluateAndUnlock(userId).catch(() =>
    logger.error('Trophy evaluation failed'),
  );
}

// Helper to get today's date string (YYYY-MM-DD)
const getTodayString = (timezone = 'UTC') => getLocalDayKey(new Date(), timezone);
const normalizeTaskType = (type) => type === 'weekly' ? 'daily' : (type || 'daily');
const taskAppearsOnDate = (task, date, timezone = 'UTC') => {
  const dateStr = getLocalDayKey(date, timezone);
  if (task.taskType === 'one-time') return !!task.dueDate && getLocalDayKey(new Date(task.dueDate), timezone) === dateStr;
  if (task.taskType === 'custom') {
    const days = (task.daysOfWeek || '').split(',').map(Number);
    const weekday = new Intl.DateTimeFormat('en-US', { timeZone: timezone, weekday: 'short' }).format(date);
    const localWeekday = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[weekday];
    return days.includes(localWeekday);
  }
  return true;
};

const hasDeletedFor = (deletedFor, userId) =>
  Boolean(deletedFor && deletedFor.split(',').map(id => id.trim()).includes(userId));

const addDeletedFor = (deletedFor, userId) =>
  hasDeletedFor(deletedFor, userId)
    ? deletedFor
    : [deletedFor, userId].filter(Boolean).join(',');

// @route   GET /api/rooms/:roomId/tasks
// @desc    Get today's tasks for room
// @access  Private (must be member)
router.get('/:roomId/tasks', protect, isRoomMember, async (req, res, next) => {
  try {
    if (!prisma) {
      return res.status(500).json({ success: false, message: 'Database not initialized' });
    }
    
    const todayStr = getTodayString(req.user.timezone || 'UTC');

    // Get all active tasks for this room
    const allTasks = await prisma.roomTask.findMany({
      where: {
        roomId: req.params.roomId,
        isActive: true
      }
    });
    const today = new Date();
    const tasks = allTasks.filter(task => taskAppearsOnDate(task, today, req.user.timezone || 'UTC'));

    // Get completions for today (for current user)
    const userCompletions = await prisma.taskCompletion.findMany({
      where: {
        userId: req.user.id,
        roomId: req.params.roomId,
        completionDate: todayStr
      }
    });

    // Get ALL completions for today (to show who completed what)
    const allCompletions = await prisma.taskCompletion.findMany({
      where: {
        roomId: req.params.roomId,
        completionDate: todayStr
      },
      include: {
        user: { select: { id: true, username: true, avatar: true } }
      }
    });

    const completedTaskIds = new Set(userCompletions.map(c => c.taskId));

    // Get ALL task assignments for these tasks
    let allAssignments = [];
    if (tasks.length > 0) {
      allAssignments = await prisma.roomTaskAssignment.findMany({
        where: {
          taskId: { in: tasks.map(t => t.id) }
        },
        include: {
          user: { select: { id: true, username: true, avatar: true } }
        }
      });
    }

    // Mark tasks as completed and add completion info + join status
    const tasksWithStatus = tasks.map(task => {
      const taskCompletions = allCompletions.filter(c => c.taskId === task.id);
      const taskAssignments = allAssignments.filter(a => a.taskId === task.id);
      const userAssignment = taskAssignments.find(a => a.userId === req.user.id);
      
      return {
        ...task,
        taskType: normalizeTaskType(task.taskType),
        _id: task.id,
        isCompleted: completedTaskIds.has(task.id),
        completionId: userCompletions.find(c => c.taskId === task.id)?.id,
        // User's join status
        isJoined: userAssignment?.status === 'accepted',
        status: userAssignment?.status === 'accepted' ? 'accepted' : 'spectator',
        completedBy: taskCompletions.map(c => ({
          userId: c.user.id,
          _id: c.user.id,
          username: c.user.username,
          avatar: c.user.avatar,
          completedAt: c.completedAt
        })),
        assignments: taskAssignments.map(a => ({
          userId: a.user.id,
          username: a.user.username,
          avatar: a.user.avatar,
          status: a.status
        }))
      };
    });

    res.json({
      success: true,
      date: todayStr,
      count: tasksWithStatus.length,
      tasks: tasksWithStatus
    });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/rooms/:roomId/tasks
// @desc    Create a new task
// @access  Private (room owner or admin)
router.post('/:roomId/tasks', protect, isRoomAdmin, validate(createTaskSchema), async (req, res, next) => {
  try {
    const { title, description, points, taskType, frequency, daysOfWeek, dueDate, hasThread, groupReminderTime, groupReminderTimezone } = req.body;

    // Owners and room admins may manage tasks.
    const isManager = req.roomRole === 'owner' || req.roomRole === 'admin';

    if (!isManager) {
      return res.status(403).json({
        success: false,
        message: 'Only the room owner or a room admin can create tasks'
      });
    }

    // Determine taskType - support both taskType and frequency fields
    const finalTaskType = normalizeTaskType(taskType || frequency);
    if (finalTaskType === 'one-time' && !dueDate) {
      return res.status(400).json({ success: false, message: 'One-time tasks require a date' });
    }

    // Validate daysOfWeek for custom frequency
    let finalDaysOfWeek = [];
    if (finalTaskType === 'custom' && Array.isArray(daysOfWeek)) {
      finalDaysOfWeek = daysOfWeek.filter(d => d >= 0 && d <= 6);
    }

    // Convert daysOfWeek array to comma-separated string for Prisma
    let daysOfWeekString = null;
    if (finalDaysOfWeek && finalDaysOfWeek.length > 0) {
      daysOfWeekString = finalDaysOfWeek.join(',');
    }

    const task = await prisma.roomTask.create({
      data: {
        roomId: req.params.roomId,
        title,
        description: description || null,
        taskType: finalTaskType,
        daysOfWeek: daysOfWeekString,
        dueDate: finalTaskType === 'one-time' ? new Date(dueDate) : null,
        points: points || 10,
        isActive: true,
        hasThread: hasThread === true,
        groupReminderTime: groupReminderTime || null,
        groupReminderTimezone: groupReminderTime ? (groupReminderTimezone || 'UTC') : null
      }
    });

    // The creator is automatically an accepted participant. Without this the
    // person who made the task has no assignment row, so every read path
    // reports them as a spectator and the task never reaches their Home plan.
    try {
      await prisma.roomTaskAssignment.upsert({
        where: { taskId_userId: { taskId: task.id, userId: req.user.id } },
        update: { status: 'accepted' },
        create: {
          taskId: task.id,
          userId: req.user.id,
          status: 'accepted',
          assignedBy: req.user.id
        }
      });
    } catch (assignmentError) {
      logger.warn('Failed to auto-assign room creator to task');
    }

    // Get room members (exclude creator)
    const roomMembers = getActiveRoomMemberIds(req.room, req.user.id);

    // Create notifications for all members
    for (const memberId of roomMembers) {
      try {
        await NotificationService.createNotification({
          recipientId: memberId,
          type: 'room_task_created',
          title: `New Task in ${req.room.name}`,
          message: `${req.user.username} created: ${title}`,
          roomId: req.params.roomId,
          entityId: task.id,
          data: {
            roomId: req.params.roomId,
            taskId: task.id,
            taskTitle: task.title,
            roomName: req.room.name,
            senderId: req.user.id,
            senderUsername: req.user.username,
          },
        });
      } catch {
        logger.error('Task creation notification failed');
      }
    }

    // Send push notifications
    if (roomMembers.length > 0) {
      PushNotificationService.notifyNewTask(
        roomMembers,
        { ...task, roomId: req.params.roomId },
        req.room.name,
        req.user.username
      ).catch(() => logger.error('Task push notification failed'));
    }

    // Emit socket event
    const io = req.app.get('io');
    io.to(req.params.roomId).emit('task:created', {
      roomId: req.params.roomId,
      task: { ...task, _id: task.id }
    });

    logger.info('Room task created');
    res.status(201).json({
      success: true,
      task: { ...task, _id: task.id }
    });
  } catch (error) {
    next(error);
  }
});

// @route   PUT /api/rooms/:roomId/tasks/:taskId
// @desc    Update a task
// @access  Private (room owner or admin)
router.put('/:roomId/tasks/:taskId', protect, isRoomAdmin, validate(updateTaskSchema), async (req, res, next) => {
  try {
    const task = await prisma.roomTask.findUnique({
      where: { id: req.params.taskId }
    });

    if (!task || task.roomId !== req.params.roomId) {
      return res.status(404).json({
        success: false,
        message: 'Task not found'
      });
    }

    // Owners and room admins may manage tasks.
    const isManager = req.room.ownerId === req.user.id ||
      req.room.members?.some(m => m.userId === req.user.id && m.status === 'active' && m.role === 'admin');

    if (!isManager) {
      return res.status(403).json({
        success: false,
        message: 'Only the room owner or a room admin can update this task'
      });
    }

    // Update fields
    const { title, description, points, taskType, frequency, daysOfWeek, dueDate, isActive, hasThread, groupReminderTime, groupReminderTimezone } = req.body;
    const updateData = {};

    if (title) updateData.title = title;
    if (description !== undefined) updateData.description = description;
    if (points) updateData.points = points;
    const requestedType = taskType || frequency;
    if (requestedType) updateData.taskType = normalizeTaskType(requestedType);
    if (daysOfWeek !== undefined) updateData.daysOfWeek = Array.isArray(daysOfWeek) ? daysOfWeek.filter(d => d >= 0 && d <= 6).join(',') || null : null;
    if (dueDate !== undefined) updateData.dueDate = dueDate ? new Date(dueDate) : null;
    if (normalizeTaskType(requestedType || task.taskType) === 'one-time' && !(dueDate || task.dueDate)) {
      return res.status(400).json({ success: false, message: 'One-time tasks require a date' });
    }
    if (isActive !== undefined) updateData.isActive = isActive;
    if (hasThread !== undefined) updateData.hasThread = hasThread;
    if (groupReminderTime !== undefined) {
      updateData.groupReminderTime = groupReminderTime || null;
      updateData.groupReminderTimezone = groupReminderTime ? (groupReminderTimezone || 'UTC') : null;
      updateData.lastGroupReminderAt = null;
    } else if (groupReminderTimezone !== undefined) {
      updateData.groupReminderTimezone = groupReminderTimezone || null;
    }

    const updatedTask = await prisma.roomTask.update({
      where: { id: req.params.taskId },
      data: updateData
    });

    // Emit socket event
    const io = req.app.get('io');
    io.to(req.params.roomId).emit('task:updated', {
      roomId: req.params.roomId,
      task: { ...updatedTask, _id: updatedTask.id }
    });

    logger.info('Room task updated');
    res.json({
      success: true,
      task: { ...updatedTask, _id: updatedTask.id }
    });
  } catch (error) {
    next(error);
  }
});

// @route   DELETE /api/rooms/:roomId/tasks/:taskId
// @desc    Delete a task
// @access  Private (room owner or admin)
router.delete('/:roomId/tasks/:taskId', protect, isRoomAdmin, async (req, res, next) => {
  try {
    const task = await prisma.roomTask.findUnique({
      where: { id: req.params.taskId }
    });

    if (!task || task.roomId !== req.params.roomId) {
      return res.status(404).json({
        success: false,
        message: 'Task not found'
      });
    }

    // Owners and room admins may manage tasks.
    const isManager = req.roomRole === 'owner' || req.roomRole === 'admin';

    if (!isManager) {
      return res.status(403).json({
        success: false,
        message: 'Only the room owner or a room admin can delete this task'
      });
    }

    // Soft delete - set isActive to false (preserves history)
    await prisma.roomTask.update({
      where: { id: req.params.taskId },
      data: { isActive: false }
    });

    // Emit socket event
    const io = req.app.get('io');
    io.to(req.params.roomId).emit('task:deleted', {
      roomId: req.params.roomId,
      taskId: req.params.taskId
    });

    logger.info('Room task deleted');
    res.json({
      success: true,
      message: 'Task deleted successfully'
    });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/rooms/:roomId/tasks/:taskId/complete
// @desc    Mark task as complete
// @access  Private (must be member)
router.post('/:roomId/tasks/:taskId/complete', protect, isRoomMember, async (req, res, next) => {
  try {
    const task = await prisma.roomTask.findUnique({
      where: { id: req.params.taskId }
    });

    if (!task || task.roomId !== req.params.roomId) {
      return res.status(404).json({
        success: false,
        message: 'Task not found'
      });
    }

    if (!task.isActive) {
      return res.status(400).json({
        success: false,
        message: 'Task is not active'
      });
    }

    if (!taskAppearsOnDate(task, new Date(), req.user.timezone || 'UTC')) {
      return res.status(400).json({ success: false, message: 'Task is not scheduled for today' });
    }

    const todayStr = getTodayString(req.user.timezone || 'UTC');

    // Check if already completed today
    const existingCompletion = await prisma.taskCompletion.findUnique({
      where: {
        taskId_userId_completionDate: {
          taskId: req.params.taskId,
          userId: req.user.id,
          completionDate: todayStr
        }
      }
    });

    if (existingCompletion) {
      return res.status(400).json({
        success: false,
        message: 'Task already completed today'
      });
    }

    // Create completion record
    const completion = await prisma.taskCompletion.create({
      data: {
        userId: req.user.id,
        roomId: req.params.roomId,
        taskId: req.params.taskId,
        pointsAwarded: task.points,
        completionDate: todayStr
      }
    });

    // Update user stats
    await prisma.user.update({
      where: { id: req.user.id },
      data: {
        totalTasksCompleted: { increment: 1 },
        xp: { increment: calculateTaskXp(task.points, task.priority) },
        lastActive: new Date()
      }
    });

    // Update room member points
    await prisma.roomMember.updateMany({
      where: {
        roomId: req.params.roomId,
        userId: req.user.id
      },
      data: {
        points: { increment: task.points }
      }
    });

    // Update or create user room progress with proper streak logic
    const existingProgress = await prisma.userRoomProgress.findUnique({
      where: {
        userId_roomId: {
          userId: req.user.id,
          roomId: req.params.roomId
        }
      }
    });

    // Calculate streak updates using user's timezone
    const userTimezone = req.user.timezone || 'UTC';
    
    // Helper to get today's date in user's timezone
    const getUserLocalDate = (tz, date = new Date()) => getLocalDayKey(date, tz);
    
    const userTodayStr = getUserLocalDate(userTimezone);
    const userYesterdayStr = shiftDayKey(userTodayStr, -1);
    const now = new Date();

    let newStreak = 1;
    let newLongestStreak = 1;
    
    if (existingProgress) {
      const lastCompletion = existingProgress.lastCompletionDate;
      
      if (lastCompletion) {
        const lastCompletionKey = getUserLocalDate(userTimezone, new Date(lastCompletion));
        // Check if last completion was today (already completed today, no streak change)
        if (lastCompletionKey === userTodayStr) {
          newStreak = existingProgress.currentStreak;
          newLongestStreak = existingProgress.longestStreak;
        }
        // Check if last completion was yesterday (continue streak)
        else if (lastCompletionKey === userYesterdayStr) {
          newStreak = existingProgress.currentStreak + 1;
          newLongestStreak = Math.max(existingProgress.longestStreak, newStreak);
        }
        // Otherwise reset streak to 1
        else {
          newStreak = 1;
          newLongestStreak = Math.max(existingProgress.longestStreak, 1);
        }
      }
      
      await prisma.userRoomProgress.update({
        where: { id: existingProgress.id },
        data: {
          tasksCompletedToday: { increment: 1 },
          totalPoints: { increment: task.points },
          lastCompletionDate: now,
          currentStreak: newStreak,
          longestStreak: newLongestStreak
        }
      });
    } else {
      await prisma.userRoomProgress.create({
        data: {
          userId: req.user.id,
          roomId: req.params.roomId,
          tasksCompletedToday: 1,
          totalPoints: task.points,
          lastCompletionDate: now,
          currentStreak: 1,
          longestStreak: 1
        }
      });
    }
    
    const globalStreakResult = await recordDailyActivity({
      userId: req.user.id,
      timezone: userTimezone,
      occurredAt: now,
    });
    const globalStreak = globalStreakResult?.streak ?? req.user.streak ?? 0;
    const streakChanged = globalStreakResult?.changed === true;

    // Update room streak (first completion of the day updates room streak)
    const room = await prisma.room.findUnique({
      where: { id: req.params.roomId },
      select: { streak: true, longestStreak: true, lastActivityDate: true }
    });

    if (room) {
      let roomStreak = 1;
      let roomLongestStreak = room.longestStreak || 1;

      if (room.lastActivityDate) {
          const lastActivityKey = getUserLocalDate(userTimezone, new Date(room.lastActivityDate));
          if (lastActivityKey === userTodayStr) {
          // Already had activity today, keep current streak
          roomStreak = room.streak;
        } else if (lastActivityKey === userYesterdayStr) {
          // Continue room streak
          roomStreak = room.streak + 1;
          roomLongestStreak = Math.max(roomLongestStreak, roomStreak);
        } else {
          // Reset room streak
          roomStreak = 1;
        }
      }

      await prisma.room.update({
        where: { id: req.params.roomId },
        data: {
          streak: roomStreak,
          longestStreak: roomLongestStreak,
          lastActivityDate: now
        }
      });
    }

    // Get updated leaderboard
    const leaderboard = await prisma.roomMember.findMany({
      where: { roomId: req.params.roomId },
      include: {
        user: { select: { id: true, username: true, avatar: true } }
      },
      orderBy: { points: 'desc' }
    });

    // Get room members (exclude completer)
    const roomMembers = getActiveRoomMemberIds(req.room, req.user.id);

    // Create notifications
    for (const memberId of roomMembers) {
      try {
        await NotificationService.createNotification({
          recipientId: memberId,
          type: 'task_completed',
          title: `Task Completed in ${req.room.name}`,
          message: `${req.user.username} completed: ${task.title}`,
          roomId: req.params.roomId,
          entityId: completion.id,
          data: {
            roomId: req.params.roomId,
            taskId: task.id,
            taskTitle: task.title,
            completionId: completion.id,
            senderId: req.user.id,
            completedByUsername: req.user.username,
            roomName: req.room.name,
          },
        });
      } catch {
        logger.error('Task completion notification failed');
      }
    }

    // Send push notifications
    if (roomMembers.length > 0) {
      PushNotificationService.notifyTaskCompletion(
        roomMembers,
        { ...task, roomId: req.params.roomId },
        req.user.username,
        req.room.name
      ).catch(() => logger.error('Task push notification failed'));
    }

    // Emit socket events
    const io = req.app.get('io');
    if (streakChanged) {
      io?.to(`user:${req.user.id}`).emit('streak:updated', {
        userId: req.user.id,
        streak: globalStreak,
        longestStreak: globalStreakResult?.longestStreak ?? req.user.longestStreak ?? globalStreak,
        streakChanged: true,
        activityDate: globalStreakResult?.activityDate,
        activityType: 'room_task',
        roomId: req.params.roomId,
        taskId: task.id,
        taskTitle: task.title,
        points: task.points,
      });
    }
    io.to(req.params.roomId).emit('task:completed', {
      roomId: req.params.roomId,
      taskId: req.params.taskId,
      userId: req.user.id,
      username: req.user.username,
      avatar: req.user.avatar,
      points: task.points,
      taskTitle: task.title,
      streak: globalStreak,
      streakChanged,
      leaderboard: leaderboard.map(m => ({
        _id: m.id,
        oderId: m.userId,
        user: { ...m.user, _id: m.user.id },
        points: m.points,
        role: m.role
      }))
    });

    logger.info('Task completed');
    fireTrophyCheck(req.user.id);
    res.status(201).json({
      success: true,
      completion: { ...completion, _id: completion.id },
      pointsAwarded: task.points,
      taskTitle: task.title,
      streak: globalStreak,
      streakChanged,
    });
  } catch (error) {
    next(error);
  }
});

// @route   DELETE /api/rooms/:roomId/tasks/:taskId/complete
// @desc    Unmark task completion
// @access  Private (must be member)
router.delete('/:roomId/tasks/:taskId/complete', protect, isRoomMember, async (req, res, next) => {
  try {
    const todayStr = getTodayString(req.user.timezone || 'UTC');

    const completion = await prisma.taskCompletion.findUnique({
      where: {
        taskId_userId_completionDate: {
          taskId: req.params.taskId,
          userId: req.user.id,
          completionDate: todayStr
        }
      }
    });

    if (!completion) {
      return res.status(404).json({
        success: false,
        message: 'Completion not found for today'
      });
    }

    const task = await prisma.roomTask.findUnique({
      where: { id: req.params.taskId },
      select: { points: true, priority: true },
    });

    // Remove points from room member
    await prisma.roomMember.updateMany({
      where: {
        roomId: req.params.roomId,
        userId: req.user.id
      },
      data: {
        points: { decrement: completion.pointsAwarded }
      }
    });

    // Update user stats
    await prisma.user.update({
      where: { id: req.user.id },
      data: {
        totalTasksCompleted: { decrement: 1 },
        xp: { decrement: calculateTaskXp(task?.points, task?.priority) },
      }
    });

    // Decrement UserRoomProgress points and task count
    const existingProgress = await prisma.userRoomProgress.findUnique({
      where: {
        userId_roomId: {
          userId: req.user.id,
          roomId: req.params.roomId
        }
      }
    });

    if (existingProgress) {
      await prisma.userRoomProgress.update({
        where: { id: existingProgress.id },
        data: {
          totalPoints: { decrement: completion.pointsAwarded },
          tasksCompletedToday: { decrement: 1 }
        }
      });
    }

    // Delete completion
    await prisma.taskCompletion.delete({
      where: { id: completion.id }
    });

    const completionNotificationRecipients = getActiveRoomMemberIds(req.room, req.user.id);
    if (completionNotificationRecipients.length > 0) {
      await prisma.notification.deleteMany({
        where: {
          userId: { in: completionNotificationRecipients },
          type: 'task_completed',
          dedupeKey: { contains: completion.id },
        },
      });
    }

    // Get updated leaderboard
    const leaderboard = await prisma.roomMember.findMany({
      where: { roomId: req.params.roomId },
      include: {
        user: { select: { id: true, username: true, avatar: true } }
      },
      orderBy: { points: 'desc' }
    });

    // Emit socket event
    const io = req.app.get('io');
    io.to(req.params.roomId).emit('task:uncompleted', {
      roomId: req.params.roomId,
      taskId: req.params.taskId,
      userId: req.user.id,
      leaderboard: leaderboard.map(m => ({
        _id: m.id,
        userId: m.userId,
        user: { ...m.user, _id: m.user.id },
        points: m.points,
        role: m.role
      }))
    });

    logger.info('Task completion removed');
    fireTrophyCheck(req.user.id);
    res.json({
      success: true,
      message: 'Task completion removed'
    });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/rooms/:roomId/tasks/:taskId/join
// @desc    Join a task (become participant)
// @access  Private (must be room member)
router.post('/:roomId/tasks/:taskId/join', protect, isRoomMember, async (req, res, next) => {
  try {
    const task = await prisma.roomTask.findUnique({
      where: { id: req.params.taskId }
    });

    if (!task || task.roomId !== req.params.roomId) {
      return res.status(404).json({
        success: false,
        message: 'Task not found'
      });
    }

    if (!task.isActive) {
      return res.status(400).json({
        success: false,
        message: 'Task is not active'
      });
    }

    // Check if already joined (has an assignment)
    const existingAssignment = await prisma.roomTaskAssignment.findUnique({
      where: {
        taskId_userId: {
          taskId: req.params.taskId,
          userId: req.user.id
        }
      }
    });

    if (existingAssignment) {
      if (existingAssignment.status === 'accepted') {
        return res.status(400).json({
          success: false,
          message: 'Already joined this task'
        });
      }
      // Re-apply if previously rejected or pending
      if (existingAssignment.status === 'rejected') {
        return res.status(400).json({
          success: false,
          message: 'Cannot rejoin - was previously removed. Contact room owner.'
        });
      }
    }

    // Create assignment
    const assignment = await prisma.roomTaskAssignment.upsert({
      where: {
        taskId_userId: {
          taskId: req.params.taskId,
          userId: req.user.id
        }
      },
      create: {
        taskId: req.params.taskId,
        userId: req.user.id,
        status: 'accepted',
        assignedBy: req.user.id
      },
      update: {
        status: 'accepted'
      }
    });

    // Emit socket event
    const io = req.app.get('io');
    io.to(req.params.roomId).emit('task:joined', {
      roomId: req.params.roomId,
      taskId: req.params.taskId,
      userId: req.user.id,
      username: req.user.username
    });

    logger.info('User joined task');
    res.status(201).json({
      success: true,
      message: 'Joined task successfully',
      assignment: { ...assignment, _id: assignment.id }
    });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/rooms/:roomId/tasks/:taskId/leave
// @desc    Leave a task (remove participation)
// @access  Private (must be room member)
router.post('/:roomId/tasks/:taskId/leave', protect, isRoomMember, async (req, res, next) => {
  try {
    const task = await prisma.roomTask.findUnique({
      where: { id: req.params.taskId }
    });

    if (!task || task.roomId !== req.params.roomId) {
      return res.status(404).json({
        success: false,
        message: 'Task not found'
      });
    }

    // Check if joined
    const existingAssignment = await prisma.roomTaskAssignment.findUnique({
      where: {
        taskId_userId: {
          taskId: req.params.taskId,
          userId: req.user.id
        }
      }
    });

    if (!existingAssignment || existingAssignment.status !== 'accepted') {
      return res.status(400).json({
        success: false,
        message: 'Not a participant of this task'
      });
    }

    // Update assignment status to rejected (soft delete - prevents rejoin)
    await prisma.roomTaskAssignment.update({
      where: { id: existingAssignment.id },
      data: { status: 'rejected' }
    });

    // Emit socket event
    const io = req.app.get('io');
    io.to(req.params.roomId).emit('task:left', {
      roomId: req.params.roomId,
      taskId: req.params.taskId,
      userId: req.user.id,
      username: req.user.username
    });

    logger.info('User left task');
    res.json({
      success: true,
      message: 'Left task successfully'
    });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/rooms/:roomId/tasks/:taskId/assign
// @desc    Assign task to user
// @access  Private (must be member)
router.post('/:roomId/tasks/:taskId/assign', protect, isRoomMember, async (req, res, next) => {
  try {
    const { userId } = req.body;
    
    if (!userId) {
      return res.status(400).json({
        success: false,
        message: 'User ID is required'
      });
    }

    const task = await prisma.roomTask.findUnique({
      where: { id: req.params.taskId }
    });

    if (!task || task.roomId !== req.params.roomId) {
      return res.status(404).json({
        success: false,
        message: 'Task not found'
      });
    }

    // Check if user is a room member
    const roomMember = await prisma.roomMember.findUnique({
      where: {
        roomId_userId: {
          roomId: req.params.roomId,
          userId: userId
        }
      }
    });

    if (!roomMember || roomMember.status !== 'active') {
      return res.status(404).json({
        success: false,
        message: 'User is not an active member of this room'
      });
    }

    // Check if already assigned
    const existingAssignment = await prisma.roomTaskAssignment.findUnique({
      where: {
        taskId_userId: {
          taskId: req.params.taskId,
          userId: userId
        }
      }
    });

    if (existingAssignment) {
      return res.status(400).json({
        success: false,
        message: 'Task already assigned to this user'
      });
    }

    // Create assignment
    const assignment = await prisma.roomTaskAssignment.create({
      data: {
        taskId: req.params.taskId,
        userId: userId,
        assignedBy: req.user.id
      }
    });

    await NotificationService.createNotification({
      recipientId: userId,
      type: 'room_task_assigned',
      title: `Task assigned in ${req.room.name}`,
      message: `${req.user.username} assigned you: ${task.title}`,
      roomId: req.params.roomId,
      entityId: assignment.id,
      data: {
        roomId: req.params.roomId,
        taskId: task.id,
        taskTitle: task.title,
        roomName: req.room.name,
        senderId: req.user.id,
        senderUsername: req.user.username,
      },
    });
    PushNotificationService.notifyTaskAssignment(
      userId,
      req.user.username,
      task.title,
      req.room.name,
      req.params.roomId,
      task.id,
    ).catch(() => logger.error('Task assignment push failed'));

    // Emit socket event
    const io = req.app.get('io');
    io.to(req.params.roomId).emit('task:assigned', {
      roomId: req.params.roomId,
      taskId: req.params.taskId,
      userId: userId,
      assignedBy: req.user.id
    });

    res.status(201).json({
      success: true,
      assignment: { ...assignment, _id: assignment.id }
    });
  } catch (error) {
    next(error);
  }
});

// @route   PUT /api/rooms/:roomId/tasks/:taskId/assign/:userId
// @desc    Update task assignment status
// @access  Private (must be member)
router.put('/:roomId/tasks/:taskId/assign/:userId', protect, isRoomMember, async (req, res, next) => {
  try {
    const { status } = req.body;
    
    if (!status || !['pending', 'accepted', 'rejected'].includes(status)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid status. Must be pending, accepted, or rejected'
      });
    }

    const task = await prisma.roomTask.findUnique({
      where: { id: req.params.taskId }
    });
    if (!task || task.roomId !== req.params.roomId) {
      return res.status(404).json({
        success: false,
        message: 'Assignment not found'
      });
    }

    const assignment = await prisma.roomTaskAssignment.findUnique({
      where: {
        taskId_userId: {
          taskId: req.params.taskId,
          userId: req.params.userId
        }
      }
    });

    if (!assignment) {
      return res.status(404).json({
        success: false,
        message: 'Assignment not found'
      });
    }

    // The assigned user can update their status; owners/admins can update any.
    const isManager = req.room.ownerId === req.user.id ||
      req.room.members?.some(m => m.userId === req.user.id && m.status === 'active' && m.role === 'admin');
    const isAssignedUser = req.user.id === req.params.userId;

    if (!isManager && !isAssignedUser) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to update this assignment'
      });
    }

    const updatedAssignment = await prisma.roomTaskAssignment.update({
      where: { id: assignment.id },
      data: { status: status }
    });

    // Update task status if all assignments are accepted
    const allAssignments = await prisma.roomTaskAssignment.findMany({
      where: { taskId: req.params.taskId }
    });

    if (allAssignments.length > 0) {
      const allAccepted = allAssignments.every(a => a.status === 'accepted');
      const hasRunning = allAssignments.some(a => a.status === 'accepted');

      let newTaskStatus = task.status;
      if (allAccepted) {
        newTaskStatus = 'completed';
      } else if (hasRunning) {
        newTaskStatus = 'running';
      } else {
        newTaskStatus = 'upcoming';
      }

      if (newTaskStatus !== task.status) {
        await prisma.roomTask.update({
          where: { id: req.params.taskId },
          data: { status: newTaskStatus }
        });
      }
    }

    // Emit socket event
    const io = req.app.get('io');
    io.to(req.params.roomId).emit('task:assignment_updated', {
      roomId: req.params.roomId,
      taskId: req.params.taskId,
      userId: req.params.userId,
      status: status,
      taskStatus: newTaskStatus || task.status
    });

    res.json({
      success: true,
      assignment: { ...updatedAssignment, _id: updatedAssignment.id }
    });
  } catch (error) {
    next(error);
  }
});

// @route   GET /api/rooms/:roomId/tasks/calendar
// @desc    Get tasks organized by date for calendar view
// @access  Private (must be member)
router.get('/:roomId/tasks/calendar', protect, isRoomMember, async (req, res, next) => {
  try {
    const { startDate, endDate } = req.query;
    const summaryOnly = req.query.summary === 'true';
    
    if (!startDate || !endDate) {
      return res.status(400).json({
        success: false,
        message: 'Start date and end date are required'
      });
    }

    const start = new Date(`${startDate}T00:00:00.000Z`);
    const end = new Date(`${endDate}T23:59:59.999Z`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
      return res.status(400).json({
        success: false,
        message: 'A valid date range is required',
      });
    }
    if (end.getTime() - start.getTime() > 62 * 24 * 60 * 60 * 1000) {
      return res.status(400).json({
        success: false,
        message: 'Date range cannot exceed 62 days',
      });
    }

    // Get all tasks for the room
    const tasks = await prisma.roomTask.findMany({
      where: {
        roomId: req.params.roomId,
        isActive: true
      }
    });

    // Get all completions in the date range
    const completionWhere = {
      roomId: req.params.roomId,
      completionDate: {
        gte: String(startDate),
        lte: String(endDate),
      },
    };
    if (summaryOnly) completionWhere.userId = req.user.id;
    const completions = await prisma.taskCompletion.findMany({
      where: completionWhere,
      ...(summaryOnly ? {} : {
        include: {
          user: { select: { id: true, username: true, avatar: true } }
        },
      }),
    });

    // Calendar markers need counts only; avoid returning repeated task,
    // completion and assignment objects for every day in a month.
    const assignments = summaryOnly ? [] : await prisma.roomTaskAssignment.findMany({
      where: {
        taskId: { in: tasks.map(t => t.id) }
      },
      include: {
        user: { select: { id: true, username: true, avatar: true } }
      }
    });

    // Organize tasks by date
    const tasksByDate = {};
    const activityByDate = {};
    const currentDate = new Date(start);
    
    while (currentDate <= end) {
      const dateStr = currentDate.toISOString().split('T')[0];
      if (summaryOnly) {
        activityByDate[dateStr] = { taskCount: 0, completedTaskCount: 0 };
      } else {
        tasksByDate[dateStr] = [];
      }
      currentDate.setUTCDate(currentDate.getUTCDate() + 1);
    }

    const completionsByTaskAndDate = new Map();
    for (const completion of completions) {
      const key = `${completion.taskId}:${completion.completionDate}`;
      const taskCompletions = completionsByTaskAndDate.get(key) || [];
      taskCompletions.push(completion);
      completionsByTaskAndDate.set(key, taskCompletions);
    }

    const assignmentsByTask = new Map();
    for (const assignment of assignments) {
      const taskAssignments = assignmentsByTask.get(assignment.taskId) || [];
      taskAssignments.push(assignment);
      assignmentsByTask.set(assignment.taskId, taskAssignments);
    }

    // Helper to check if task should appear on a specific date
    const shouldTaskAppearOnDate = (task, date) => {
      const dateStr = date.toISOString().split('T')[0];
      const timezone = req.user.timezone || 'UTC';
      const createdDate = task.createdAt ? getLocalDayKey(task.createdAt, timezone) : null;
      if (createdDate && createdDate > dateStr) return false;
      const dayOfWeek = date.getUTCDay(); // 0 = Sunday, 1 = Monday, etc.

      const taskType = normalizeTaskType(task.taskType);
      if (taskType === 'daily') {
        return true;
      } else if (taskType === 'one-time') {
        return !!task.dueDate && getLocalDayKey(task.dueDate, timezone) === dateStr;
      } else if (taskType === 'custom' && task.daysOfWeek) {
        const days = task.daysOfWeek.split(',').map(d => parseInt(d));
        return days.includes(dayOfWeek);
      }
      return false;
    };

    // Add tasks to appropriate dates
    tasks.forEach(task => {
      const currentDate = new Date(start);
      while (currentDate <= end) {
        if (shouldTaskAppearOnDate(task, currentDate)) {
          const dateStr = currentDate.toISOString().split('T')[0];
          
          const taskCompletions = completionsByTaskAndDate.get(`${task.id}:${dateStr}`) || [];
          if (summaryOnly) {
            activityByDate[dateStr].taskCount += 1;
            if (taskCompletions.length > 0) activityByDate[dateStr].completedTaskCount += 1;
          } else {
            const taskAssignments = assignmentsByTask.get(task.id) || [];
            tasksByDate[dateStr].push({
              ...task,
              taskType: normalizeTaskType(task.taskType),
              _id: task.id,
              completions: taskCompletions.map(c => ({
                userId: c.user.id,
                username: c.user.username,
                avatar: c.user.avatar,
                completedAt: c.completedAt
              })),
              assignments: taskAssignments.map(a => ({
                userId: a.user.id,
                username: a.user.username,
                avatar: a.user.avatar,
                status: a.status,
                assignedAt: a.assignedAt
              }))
            });
          }
        }
        currentDate.setUTCDate(currentDate.getUTCDate() + 1);
      }
    });

    res.json({
      success: true,
      startDate: startDate,
      endDate: endDate,
      ...(summaryOnly ? { activityByDate } : { tasksByDate })
    });
  } catch (error) {
    next(error);
  }
});

// @route   GET /api/rooms/:roomId/tasks/:taskId/nodes
// @desc    Get all nodes for a room task (timeline/proof/messages)
// @access  Private (must be member)
router.get('/:roomId/tasks/:taskId/nodes', protect, isRoomMember, async (req, res, next) => {
  try {
    const retainedNodes = getRetainedRoomRecordFilter(
      req.params.roomId,
      req.room.chatRetentionDays,
    );
    const nodes = await prisma.roomTaskNode.findMany({
      where: {
        taskId: req.params.taskId,
        AND: [
          { OR: retainedNodes.OR },
          {
            OR: [
              { deletedFor: null },
              { NOT: { deletedFor: { contains: req.user.id } } },
            ],
          },
        ],
      },
      include: {
        user: { select: { id: true, username: true, avatar: true } }
      },
      orderBy: { createdAt: 'asc' }
    });

    res.json({
      success: true,
      count: nodes.length,
      nodes: nodes.map(n => ({
        ...n,
        _id: n.id
      }))
    });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/rooms/:roomId/tasks/:taskId/nodes
// @desc    Create a new node (PROOF, MESSAGE, SYSTEM_ALERT)
// @access  Private (must be member)
router.post('/:roomId/tasks/:taskId/nodes', protect, isRoomMember, async (req, res, next) => {
  try {
    const { type, content, mediaUrl, status, clientReferenceId, replyToId } = req.body;

    const task = await prisma.roomTask.findUnique({
      where: { id: req.params.taskId }
    });

    if (!task || task.roomId !== req.params.roomId) {
      return res.status(404).json({
        success: false,
        message: 'Task not found'
      });
    }

    // Guard: node creation only allowed when the task thread is enabled
    if (!task.hasThread) {
      return res.status(403).json({
        success: false,
        message: 'Task thread is disabled'
      });
    }

    let replyToRecord = null;
    if (replyToId) {
      if (typeof replyToId !== 'string') {
        return res.status(400).json({ success: false, message: 'Invalid task-thread reply target' });
      }
      const now = new Date();
      replyToRecord = await prisma.roomTaskNode.findFirst({
        where: {
          id: replyToId,
          taskId: task.id,
          ...getRetainedRoomRecordFilter(req.params.roomId, req.room.chatRetentionDays, now),
        },
        select: {
          content: true,
          createdAt: true,
          expiresAt: true,
          user: { select: { username: true } },
        },
      });
      if (!replyToRecord || isRoomRecordExpired(replyToRecord, req.room.chatRetentionDays, now)) {
        return res.status(404).json({ success: false, message: 'The task-thread reply target is unavailable' });
      }
    }

    // `completion` was never defined in this scope and completionId is not a
    // RoomTaskNode field, so every node create threw a ReferenceError and 500'd.
    // PROOF nodes are linked to a completion by task + author + day on read, so
    // there is nothing to write here.
    const recordTimestamps = getRoomRecordTimestamps(req.room.chatRetentionDays);
    recordTimestamps.expiresAt = getRoomRecordExpiryWithParent(
      req.room.chatRetentionDays,
      recordTimestamps.createdAt,
      replyToRecord,
    );
    const node = await prisma.roomTaskNode.create({
      data: {
      roomId: req.params.roomId,
      taskId: req.params.taskId,
      userId: req.user.id,
        ...recordTimestamps,
        type: type || 'MESSAGE',
        content: content || null,
        mediaUrl: mediaUrl || null,
        status: status || 'PENDING',
        replyToId: replyToId || null,
        replyToText: replyToRecord?.content?.slice(0, 200) || null,
        replyToUsername: replyToRecord?.user?.username || null
      },
      include: {
        user: { select: { id: true, username: true, avatar: true } }
      }
    });

    const safeNode = { ...node, _id: node.id };
    if (clientReferenceId) safeNode.clientReferenceId = clientReferenceId;

    const io = req.app.get('io');
    io.to(req.params.roomId).emit('thread:node_created', {
      roomId: req.params.roomId,
      taskId: req.params.taskId,
      node: safeNode
    });

    if (node.type !== 'SYSTEM_ALERT') {
      const recipients = getActiveRoomMemberIds(req.room, req.user.id);
      const isProof = node.type === 'PROOF';
      const title = isProof
        ? `Proof submitted in ${req.room.name}`
        : `${req.user.username} in ${task.title}`;
      const preview = String(node.content || '').trim();
      const message = preview.length > 80 ? `${preview.slice(0, 77)}...` : preview;
      Promise.allSettled(recipients.map(recipientId => NotificationService.createNotification({
        recipientId,
        type: isProof ? 'task_proof_submitted' : 'room_thread_message',
        title,
        message: message || (isProof ? 'A new proof is ready for review.' : 'Open the task thread to reply.'),
        roomId: req.params.roomId,
        entityId: node.id,
        data: {
          roomId: req.params.roomId,
          taskId: task.id,
          nodeId: node.id,
          nodeType: node.type,
          taskTitle: task.title,
          roomName: req.room.name,
          senderId: req.user.id,
          senderUsername: req.user.username,
        },
      }))).catch(() => logger.error('Task thread notification failed'));

      if (recipients.length > 0) {
        PushNotificationService.notifyRoomThread(
          recipients,
          req.user.username,
          task.title,
          req.room.name,
          req.params.roomId,
          task.id,
          node.id,
          isProof,
          req.user.id,
        ).catch(() => logger.error('Task thread push failed'));
      }
    }

    logger.info('Task node created');
    res.status(201).json({
      success: true,
      node: safeNode
    });
  } catch (error) {
    next(error);
  }
});

// @route   PUT /api/rooms/:roomId/tasks/:taskId/nodes/:nodeId
// @desc    Update node (vouch, approve, update content)
// @access  Private (must be member)
router.put('/:roomId/tasks/:taskId/nodes/:nodeId', protect, isRoomMember, async (req, res, next) => {
  try {
    const { content, status, vouch } = req.body;

    // Find existing node
    const existingNode = await prisma.roomTaskNode.findUnique({
      where: { id: req.params.nodeId }
    });

    if (
      !existingNode
      || existingNode.roomId !== req.params.roomId
      || existingNode.taskId !== req.params.taskId
      || isRoomRecordExpired(existingNode, req.room.chatRetentionDays)
    ) {
      return res.status(404).json({
        success: false,
        message: 'Node not found'
      });
    }

    const updateData = {};
    if (content !== undefined) updateData.content = content;
    if (status !== undefined) updateData.status = status;
    if (vouch === true) {
      updateData.vouchCount = { increment: 1 };
    }

    const updatedNode = await prisma.roomTaskNode.update({
      where: { id: req.params.nodeId },
      data: updateData,
      include: {
        user: { select: { id: true, username: true, avatar: true } }
      }
    });

    // Prepare safe patch object to send to clients
    const safePatch = {};
    if (content !== undefined) safePatch.content = updatedNode.content;
    if (status !== undefined) safePatch.status = updatedNode.status;
    if (vouch === true) safePatch.vouchCount = updatedNode.vouchCount;

    // Emit socket event
    const io = req.app.get('io');
    io.to(req.params.roomId).emit('thread:node_updated', {
      roomId: req.params.roomId,
      taskId: req.params.taskId,
      nodeId: req.params.nodeId,
      senderId: req.user.id,
      patch: safePatch
    });

    res.json({
      success: true,
      node: { ...updatedNode, _id: updatedNode.id }
    });
  } catch (error) {
    next(error);
  }
});

// @route   DELETE /api/rooms/:roomId/tasks/:taskId/nodes/:nodeId?scope=me|everyone
// @desc    Hide a node for the current user or delete it for every room member
// @access  Private (node owner, room owner, or room admin)
router.delete('/:roomId/tasks/:taskId/nodes/:nodeId', protect, isRoomMember, async (req, res, next) => {
  try {
    const scope = req.query.scope === 'everyone' ? 'everyone' : 'me';
    const node = await prisma.roomTaskNode.findUnique({
      where: { id: req.params.nodeId }
    });

    if (
      !node
      || node.roomId !== req.params.roomId
      || node.taskId !== req.params.taskId
      || isRoomRecordExpired(node, req.room.chatRetentionDays)
    ) {
      return res.status(404).json({
        success: false,
        message: 'Node not found'
      });
    }

    // Only node owner or room manager can permanently remove a node. Every
    // member may hide a node from their own timeline.
    const isNodeOwner = node.userId === req.user.id;
    const isRoomManager = req.room.ownerId === req.user.id ||
      req.room.members?.some(m => m.userId === req.user.id && m.status === 'active' && m.role === 'admin');

    if (scope === 'everyone' && !isNodeOwner && !isRoomManager) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to delete this node for everyone'
      });
    }

    const io = req.app.get('io');
    if (scope === 'everyone') {
      await prisma.roomTaskNode.delete({ where: { id: req.params.nodeId } });
      io.to(req.params.roomId).emit('thread:node_deleted', {
        roomId: req.params.roomId,
        taskId: req.params.taskId,
        nodeId: req.params.nodeId,
        senderId: req.user.id,
        scope: 'everyone'
      });
    } else {
      await prisma.roomTaskNode.update({
        where: { id: req.params.nodeId },
        data: { deletedFor: addDeletedFor(node.deletedFor, req.user.id) },
      });
      io.to(`user:${req.user.id}`).emit('thread:node_deleted', {
        roomId: req.params.roomId,
        taskId: req.params.taskId,
        nodeId: req.params.nodeId,
        scope: 'me',
        userId: req.user.id,
      });
    }

    res.json({
      success: true,
      message: scope === 'everyone' ? 'Node deleted for everyone' : 'Node deleted for you',
      scope,
    });
  } catch (error) {
    next(error);
  }
});

// @route   GET /api/rooms/:roomId/tasks/status
// @desc    Get tasks grouped by status
// @access  Private (must be member)
router.get('/:roomId/tasks/status', protect, isRoomMember, async (req, res, next) => {
  try {
    const tasks = await prisma.roomTask.findMany({
      where: {
        roomId: req.params.roomId,
        isActive: true
      },
      include: {
        assignments: {
          include: {
            user: { select: { id: true, username: true, avatar: true } }
          }
        },
        completions: {
          where: {
            completionDate: getTodayString(req.user.timezone || 'UTC')
          },
          include: {
            user: { select: { id: true, username: true, avatar: true } }
          }
        }
      }
    });

    // Group tasks by status
    const groupedTasks = {
      completed: [],
      running: [],
      upcoming: [],
      rejected: []
    };

    tasks.forEach(task => {
      const status = task.status || 'upcoming';
      groupedTasks[status].push({
        ...task,
        _id: task.id,
        completions: task.completions.map(c => ({
          userId: c.user.id,
          username: c.user.username,
          avatar: c.user.avatar,
          completedAt: c.completedAt
        })),
        assignments: task.assignments.map(a => ({
          userId: a.user.id,
          username: a.user.username,
          avatar: a.user.avatar,
          status: a.status,
          assignedAt: a.assignedAt
        }))
      });
    });

    res.json({
      success: true,
      tasks: groupedTasks
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
