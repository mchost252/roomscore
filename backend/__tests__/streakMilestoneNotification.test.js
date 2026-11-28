jest.mock('../config/database', () => ({
  prisma: {
    user: {
      findUnique: jest.fn(),
      updateMany: jest.fn(),
    },
  },
}));
jest.mock('../services/pushNotificationService', () => ({
  notifyStreakMilestone: jest.fn().mockResolvedValue({ success: true }),
}));
jest.mock('../utils/logger', () => ({ warn: jest.fn() }));

const { prisma } = require('../config/database');
const PushNotificationService = require('../services/pushNotificationService');
const { recordDailyActivity } = require('../utils/streak');

describe('streak milestone notifications', () => {
  beforeEach(() => jest.clearAllMocks());

  test('dispatches once when activity reaches a milestone', async () => {
    prisma.user.findUnique.mockResolvedValue({
      username: 'Ari',
      streak: 6,
      longestStreak: 6,
      lastStreakDate: new Date('2026-11-01T10:00:00.000Z'),
    });
    prisma.user.updateMany.mockResolvedValue({ count: 1 });

    await recordDailyActivity({
      userId: 'user-1',
      timezone: 'UTC',
      occurredAt: new Date('2026-11-02T10:00:00.000Z'),
    });

    expect(PushNotificationService.notifyStreakMilestone)
      .toHaveBeenCalledWith('user-1', 'Ari', 7);
  });

  test('does not dispatch again for activity on the same day', async () => {
    prisma.user.findUnique.mockResolvedValue({
      username: 'Ari',
      streak: 7,
      longestStreak: 7,
      lastStreakDate: new Date('2026-11-02T09:00:00.000Z'),
    });

    await recordDailyActivity({
      userId: 'user-1',
      timezone: 'UTC',
      occurredAt: new Date('2026-11-02T18:00:00.000Z'),
    });

    expect(PushNotificationService.notifyStreakMilestone).not.toHaveBeenCalled();
  });
});
