jest.mock('../config/database', () => ({
  prisma: {
    focusSession: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
    },
    $transaction: jest.fn(),
  },
}));

jest.mock('../middleware/auth', () => ({
  protect: (_req, _res, next) => next(),
}));
jest.mock('../utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
}));
jest.mock('../utils/streak', () => ({
  recordDailyActivity: jest.fn().mockResolvedValue({ changed: false, streak: 0 }),
}));
jest.mock('../services/trophyService', () => ({
  evaluateAndUnlock: jest.fn().mockResolvedValue([]),
}));

const { prisma } = require('../config/database');
const focusRouter = require('../routes/focus');

function getHandler(path) {
  const layer = focusRouter.stack.find(entry => entry.route?.path === path);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

function createResponse() {
  return {
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
  };
}

describe('focus session security', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('does not disclose a session owned by another user when client IDs collide', async () => {
    prisma.focusSession.findUnique.mockResolvedValue({
      id: 'client-session-id',
      userId: 'another-user',
    });
    const response = createResponse();

    await getHandler('/focus-sessions')(
      {
        user: { id: 'authenticated-user' },
        body: { clientId: 'client-session-id', durationMinutes: 25 },
      },
      response,
      jest.fn(),
    );

    expect(response.status).toHaveBeenCalledWith(409);
    expect(prisma.focusSession.create).not.toHaveBeenCalled();
  });

  test('rejects durations outside the client-supported range before writing', async () => {
    const response = createResponse();

    await getHandler('/focus-sessions')(
      {
        user: { id: 'authenticated-user' },
        body: { durationMinutes: 1000 },
      },
      response,
      jest.fn(),
    );

    expect(response.status).toHaveBeenCalledWith(400);
    expect(prisma.focusSession.findUnique).not.toHaveBeenCalled();
    expect(prisma.focusSession.create).not.toHaveBeenCalled();
  });

  test('awards completion XP only once when completion requests race', async () => {
    const activeSession = {
      id: 'session-1',
      userId: 'authenticated-user',
      status: 'ACTIVE',
      durationMinutes: 25,
      startedAt: new Date('2026-10-13T10:00:00Z'),
    };
    const completedSession = {
      ...activeSession,
      status: 'COMPLETED',
      reward: 25,
      completedAt: new Date('2026-10-13T10:25:00Z'),
    };
    const tx = {
      focusSession: {
        findFirst: jest.fn()
          .mockResolvedValueOnce(activeSession)
          .mockResolvedValueOnce(completedSession)
          .mockResolvedValueOnce(completedSession),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      user: {
        update: jest.fn().mockResolvedValue({}),
      },
    };
    prisma.$transaction.mockImplementation(callback => callback(tx));
    const request = {
      params: { id: 'session-1' },
      body: { completedAt: '2026-10-13T10:25:00.000Z' },
      user: { id: 'authenticated-user', timezone: 'UTC', streak: 0 },
      app: { get: jest.fn(() => null) },
    };
    const firstResponse = createResponse();
    const secondResponse = createResponse();
    const handler = getHandler('/focus-sessions/:id/complete');

    await handler(request, firstResponse, jest.fn());
    await handler(request, secondResponse, jest.fn());

    expect(tx.focusSession.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.user.update).toHaveBeenCalledTimes(1);
    expect(secondResponse.json).toHaveBeenCalledWith(expect.objectContaining({
      success: true,
      reward: 25,
      alreadyCompleted: true,
    }));
  });
});
