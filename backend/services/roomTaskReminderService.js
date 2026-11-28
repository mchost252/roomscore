const { prisma } = require('../config/database');
const NotificationService = require('./notificationService');
const PushNotificationService = require('./pushNotificationService');
const logger = require('../utils/logger');

function currentParts(timeZone, now) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const value = (type) => parts.find((part) => part.type === type)?.value;
  return {
    time: `${value('hour')}:${value('minute')}`,
    weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(value('weekday')),
    date: `${value('year')}-${value('month')}-${value('day')}`,
  };
}

function isDueNow(task, now) {
  if (!task.groupReminderTime || !task.groupReminderTimezone) return false;
  try {
    const { time, weekday } = currentParts(task.groupReminderTimezone, now);
    if (time !== task.groupReminderTime) return false;
    if (task.taskType === 'custom') {
      const days = String(task.daysOfWeek || '').split(',').map(Number);
      return days.includes(weekday);
    }
    if (task.taskType === 'daily') return true;
    // Room task dates are stored as the organiser-selected calendar date at UTC
    // midnight. Compare calendar components, not a timestamp, so members are
    // reminded at the organiser's chosen local time.
    if (task.taskType === 'one-time' && task.dueDate) {
      const selectedDate = task.dueDate.toISOString().slice(0, 10);
      return currentParts(task.groupReminderTimezone, now).date === selectedDate;
    }
    return false;
  } catch {
    return false;
  }
}

async function sendDueRoomTaskReminders() {
  const now = new Date();
  try {
    const tasks = await prisma.roomTask.findMany({
      where: { isActive: true, groupReminderTime: { not: null } },
      include: {
        room: { select: { id: true, name: true, members: { where: { status: 'active' }, select: { userId: true } } } },
      },
      take: 200,
    });

    let sent = 0;
    for (const task of tasks) {
      if (!isDueNow(task, now)) continue;
      // One notification per matching minute, even when the interval runs twice.
      if (task.lastGroupReminderAt && now.getTime() - task.lastGroupReminderAt.getTime() < 55_000) continue;
      const recipientIds = task.room.members.map((member) => member.userId);
      if (recipientIds.length === 0) continue;

      await prisma.roomTask.update({ where: { id: task.id }, data: { lastGroupReminderAt: now } });
      await Promise.all(recipientIds.map((userId) => NotificationService.notifyTaskReminder(userId, task, task.room)));
      await PushNotificationService.sendToUsers(recipientIds, {
        title: 'Task reminder',
        body: `Don't forget to complete “${task.title}” in ${task.room.name}`,
        tag: `room-task-reminder-${task.id}`,
        data: {
          type: 'task_reminder',
          roomId: task.roomId,
          roomName: task.room.name,
          taskId: task.id,
          taskTitle: task.title,
        },
      });
      sent += recipientIds.length;
    }
    return sent;
  } catch (error) {
    logger.error('Room task reminder sweep failed');
    return 0;
  }
}

let interval = null;
function startRoomTaskReminderService() {
  if (interval) return;
  setTimeout(() => { void sendDueRoomTaskReminders(); }, 20_000);
  interval = setInterval(() => { void sendDueRoomTaskReminders(); }, 60_000);
  logger.info('Room task reminder service started (every minute)');
}

function stopRoomTaskReminderService() {
  if (interval) clearInterval(interval);
  interval = null;
}

module.exports = { sendDueRoomTaskReminders, startRoomTaskReminderService, stopRoomTaskReminderService };
