const { prisma } = require('../config/database');
const NotificationService = require('./notificationService');
const PushNotificationService = require('./pushNotificationService');
const logger = require('../utils/logger');

const REMINDER_INTERVALS = {
  gentle: 6 * 60 * 60 * 1000,
  balanced: 4 * 60 * 60 * 1000,
  minimal: 10 * 60 * 60 * 1000,
};

function getRadarPreferences(preferences) {
  const radar = preferences?.radar || {};
  return {
    mode: ['gentle', 'balanced', 'minimal', 'off'].includes(radar.mode) ? radar.mode : 'gentle',
  };
}

function nextSurfaceAt(mode, now) {
  return new Date(now.getTime() + (REMINDER_INTERVALS[mode] || REMINDER_INTERVALS.gentle));
}

async function surfaceDueRadar() {
  const now = new Date();
  try {
    const dueItems = await prisma.radarItem.findMany({
      where: {
        remindAfter: { lte: now },
        OR: [{ status: 'active' }, { status: 'snoozed' }],
      },
      include: { user: { select: { timezone: true, notificationPreferences: true } } },
      take: 100,
    });

    for (const item of dueItems) {
      const preferences = NotificationService.parsePreferences(item.user.notificationPreferences);
      const radarPreferences = getRadarPreferences(preferences);
      if (radarPreferences.mode === 'off' || !preferences.enabled || preferences.categories.system === false) continue;
      if (NotificationService.isWithinQuietHours(preferences, now)) continue;

      const nextAt = nextSurfaceAt(radarPreferences.mode, now);
      const notification = await NotificationService.createNotification({
        recipientId: item.userId,
        type: 'radar_reminder',
        title: 'Still on your Radar',
        message: `You wanted to keep “${item.title}” in mind.`,
        data: { radarItemId: item.id, intentionId: item.intentionId || undefined },
        entityId: item.id,
        occurrence: now.toISOString().slice(0, 13),
      });

      await prisma.radarItem.update({
        where: { id: item.id },
        data: { status: 'active', lastSurfacedAt: now, remindAfter: nextAt },
      });

      if (notification) {
        await PushNotificationService.sendToUser(item.userId, {
          title: 'Still on your Radar',
          body: `You wanted to keep “${item.title}” in mind.`,
          data: { type: 'radar_reminder', radarItemId: item.id },
          tag: `radar-${item.id}`,
        });
      }
    }
    return dueItems.length;
  } catch (error) {
    logger.error('Radar reminder sweep failed:', error);
    return 0;
  }
}

let interval = null;
function startRadarReminderService() {
  if (interval) return;
  setTimeout(() => surfaceDueRadar().catch(() => {}), 30_000);
  interval = setInterval(() => surfaceDueRadar().catch(() => {}), 15 * 60 * 1000);
  logger.info('Radar reminder service started (every 15 minutes)');
}

function stopRadarReminderService() {
  if (interval) clearInterval(interval);
  interval = null;
}

module.exports = { surfaceDueRadar, startRadarReminderService, stopRadarReminderService };
