jest.mock('../config/database', () => ({
  prisma: {
    user: {
      findUnique: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    directMessage: {
      count: jest.fn(),
    },
    friend: {
      count: jest.fn(),
    },
    notification: {
      groupBy: jest.fn(),
      count: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      updateMany: jest.fn(),
    },
    pushDevice: {
      findMany: jest.fn(),
      delete: jest.fn(),
    },
  },
}));

jest.mock('../socket/io', () => ({ getIO: jest.fn() }));
jest.mock('web-push', () => ({
  setVapidDetails: jest.fn(),
  sendNotification: jest.fn(),
}));
jest.mock('../utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
}));

const { prisma } = require('../config/database');
const NotificationService = require('../services/notificationService');
process.env.VAPID_PUBLIC_KEY = 'test-public-key';
process.env.VAPID_PRIVATE_KEY = 'test-private-key';
const PushNotificationService = require('../services/pushNotificationService');
const {
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_TYPES,
  buildNotificationDedupeKey,
  getNotificationMetadata,
} = require('../utils/notificationContract');
const { getLocalDayKey, recordDailyActivity } = require('../utils/streak');

describe('notification delivery policy', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prisma.notification.groupBy.mockResolvedValue([]);
    prisma.notification.count.mockResolvedValue(0);
    prisma.notification.findUnique.mockResolvedValue(null);
    prisma.directMessage.count.mockResolvedValue(0);
    prisma.friend.count.mockResolvedValue(0);
  });

  test('uses stable metadata and dedupe keys for canonical events', () => {
    expect(getNotificationMetadata(NOTIFICATION_TYPES.DIRECT_MESSAGE)).toEqual({
      category: NOTIFICATION_CATEGORIES.MESSAGES,
      priority: 'high',
    });
    expect(buildNotificationDedupeKey({
      type: NOTIFICATION_TYPES.REACTION_RECEIVED,
      recipientId: 'user-1',
      entityId: 'message-1',
      occurrence: 'event-1',
    })).toBe('reaction_received:user-1:message-1:event-1');
  });

  test('merges stored preferences with safe defaults', () => {
    const preferences = NotificationService.parsePreferences(JSON.stringify({
      enabled: false,
      categories: { messages: false },
      quietHours: { enabled: true, start: '23:00' },
    }));

    expect(preferences.enabled).toBe(false);
    expect(preferences.categories.messages).toBe(false);
    expect(preferences.categories.rooms).toBe(true);
    expect(preferences.roomPrivacy).toEqual({
      inviteOnly: false,
      invitePromptSeen: false,
      invitePromptVersion: 0,
    });
    expect(preferences.quietHours).toEqual({
      enabled: true,
      start: '23:00',
      end: '07:00',
      timezone: 'UTC',
    });
  });

  test('handles quiet hours that cross midnight', () => {
    const preferences = {
      quietHours: { enabled: true, start: '22:00', end: '07:00', timezone: 'UTC' },
    };

    expect(NotificationService.isWithinQuietHours(preferences, new Date('2026-09-11T23:30:00Z'))).toBe(true);
    expect(NotificationService.isWithinQuietHours(preferences, new Date('2026-09-11T06:30:00Z'))).toBe(true);
    expect(NotificationService.isWithinQuietHours(preferences, new Date('2026-09-11T12:00:00Z'))).toBe(false);
  });

  test('blocks disabled categories and quiet-hour push delivery', async () => {
    prisma.user.findUnique.mockResolvedValue({
      notificationPreferences: JSON.stringify({
        enabled: true,
        categories: { messages: false },
        quietHours: { enabled: true, start: '00:00', end: '23:59', timezone: 'UTC' },
      }),
    });

    await expect(
      NotificationService.shouldDeliver('user-1', NOTIFICATION_TYPES.DIRECT_MESSAGE, 'realtime'),
    ).resolves.toBe(false);
    await expect(
      NotificationService.shouldDeliver('user-1', NOTIFICATION_TYPES.SYSTEM, 'push'),
    ).resolves.toBe(false);
  });

  test('allows enabled realtime delivery during quiet hours', async () => {
    prisma.user.findUnique.mockResolvedValue({
      notificationPreferences: JSON.stringify({
        enabled: true,
        quietHours: { enabled: true, start: '00:00', end: '23:59', timezone: 'UTC' },
      }),
    });

    await expect(
      NotificationService.shouldDeliver('user-1', NOTIFICATION_TYPES.SYSTEM, 'realtime'),
    ).resolves.toBe(true);
  });

  test('delivers registered Expo native tokens through the push sender', async () => {
    prisma.user.findUnique.mockResolvedValue({
      notificationPreferences: JSON.stringify({ enabled: true }),
    });
    prisma.pushDevice.findMany.mockResolvedValue([{
      id: 'device-1',
      platform: 'android',
      token: 'ExponentPushToken[test-token]',
      subscription: null,
    }]);
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue({ data: { status: 'ok', id: 'ticket-1' } }),
    });

    await expect(PushNotificationService.sendToUser('user-1', {
      title: 'Test',
      body: 'Test notification',
      data: { type: 'system' },
    })).resolves.toEqual({ success: true });

    expect(global.fetch).toHaveBeenCalledWith(
      'https://exp.host/--/api/v2/push/send',
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('ExponentPushToken[test-token]'),
      }),
    );
    expect(JSON.parse(global.fetch.mock.calls[0][1].body)).toEqual(expect.objectContaining({
      channelId: 'krios-default',
      sound: 'default',
    }));
  });

  test('rejects Expo error tickets and disables devices that are no longer registered', async () => {
    prisma.user.findUnique.mockResolvedValue({
      notificationPreferences: JSON.stringify({ enabled: true }),
    });
    prisma.pushDevice.findMany.mockResolvedValue([{
      id: 'device-1',
      platform: 'android',
      token: 'ExponentPushToken[expired-token]',
      subscription: null,
    }]);
    prisma.pushDevice.delete.mockResolvedValue({});
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue({
        data: {
          status: 'error',
          message: 'The push token is not registered',
          details: { error: 'DeviceNotRegistered' },
        },
      }),
    });

    await expect(PushNotificationService.sendToUser('user-1', {
      title: 'Test',
      body: 'Test notification',
      data: { type: 'system' },
    })).resolves.toEqual({ success: false, reason: 'Delivery failed' });
    expect(prisma.pushDevice.delete).toHaveBeenCalledWith({ where: { id: 'device-1' } });
  });

  test('counts a direct message and its notification only once', async () => {
    prisma.notification.groupBy.mockResolvedValue([
      { category: 'messages', _count: { id: 1 } },
    ]);
    prisma.notification.count
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(0);
    prisma.directMessage.count.mockResolvedValue(1);

    await expect(NotificationService.getUnreadSummary('user-1')).resolves.toEqual({
      total: 1,
      notifications: 0,
      messages: 1,
      friendRequests: 0,
      rooms: 0,
    });
  });

  test('uses the user timezone for streak calendar days', () => {
    expect(getLocalDayKey(new Date('2026-01-02T02:00:00.000Z'), 'America/New_York'))
      .toBe('2026-01-01');
  });

  test('increments a consecutive streak once for the local day', async () => {
    prisma.user.findUnique.mockResolvedValue({
      streak: 4,
      longestStreak: 4,
      lastStreakDate: new Date('2026-01-01T12:00:00.000Z'),
    });
    prisma.user.updateMany.mockResolvedValue({ count: 1 });

    await expect(recordDailyActivity({
      userId: 'user-1',
      timezone: 'America/New_York',
      occurredAt: new Date('2026-01-02T14:00:00.000Z'),
    })).resolves.toEqual(expect.objectContaining({
      changed: true,
      streak: 5,
      longestStreak: 5,
      activityDate: '2026-01-02',
    }));
  });

  test('routes room activity notification types to the correct categories', () => {
    expect(getNotificationMetadata('room_chat_message').category).toBe('rooms');
    expect(getNotificationMetadata('room_thread_message').category).toBe('tasks');
    expect(getNotificationMetadata('room_disbanded').category).toBe('rooms');
  });
});
