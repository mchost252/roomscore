jest.mock('../config/database', () => ({ prisma: {} }));
jest.mock('../middleware/auth', () => ({
  protect: (_req, _res, next) => next(),
}));
jest.mock('../services/trophyService', () => ({
  evaluateAndUnlock: jest.fn().mockResolvedValue([]),
}));
jest.mock('../utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
}));
jest.mock('../utils/streak', () => ({
  getLocalDayKey: jest.fn(),
  recordDailyActivity: jest.fn().mockResolvedValue({
    changed: true,
    streak: 3,
    longestStreak: 3,
    activityDate: '2026-01-03',
  }),
}));

const { recordDailyActivity } = require('../utils/streak');
const activityRouter = require('../routes/activity');

function getCheckInHandler() {
  const layer = activityRouter.stack.find(entry => entry.route?.path === '/check-in');
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

function createResponse() {
  return {
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
  };
}

describe('manual streak check-in', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('records the client timestamp so an offline check-in keeps its original day', async () => {
    const response = createResponse();
    const occurredAt = '2026-01-03T19:30:00.000Z';

    await getCheckInHandler()({
      body: { occurredAt },
      user: { id: 'user-1', timezone: 'America/New_York' },
      app: { get: jest.fn(() => null) },
    }, response, jest.fn());

    expect(recordDailyActivity).toHaveBeenCalledWith({
      userId: 'user-1',
      timezone: 'America/New_York',
      occurredAt: new Date(occurredAt),
    });
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
  });

  test('rejects invalid check-in timestamps without writing activity', async () => {
    const response = createResponse();

    await getCheckInHandler()({
      body: { occurredAt: 'not-a-date' },
      user: { id: 'user-1', timezone: 'UTC' },
      app: { get: jest.fn(() => null) },
    }, response, jest.fn());

    expect(response.status).toHaveBeenCalledWith(400);
    expect(recordDailyActivity).not.toHaveBeenCalled();
  });
});
