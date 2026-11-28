jest.mock('../config/database', () => ({
  prisma: {
    friend: { findFirst: jest.fn() },
    directMessage: { findMany: jest.fn(), updateMany: jest.fn() },
    notification: { findMany: jest.fn(), updateMany: jest.fn() },
    userBlock: { findMany: jest.fn() },
  },
}));

jest.mock('../middleware/auth', () => ({
  protect: (req, res, next) => {
    req.user = { id: 'reader-1' };
    next();
  },
}));

jest.mock('../utils/blocking', () => ({
  isBlocked: jest.fn().mockResolvedValue(false),
  blockedResponse: jest.fn(),
}));

jest.mock('../services/notificationService', () => ({
  getUnreadSummary: jest.fn().mockResolvedValue({ total: 0 }),
}));
jest.mock('../services/pushNotificationService', () => ({}));
jest.mock('../services/trophyService', () => ({
  evaluateAndUnlock: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../utils/logger', () => ({
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn(),
}));

const express = require('express');
const request = require('supertest');
const { prisma } = require('../config/database');
const directMessagesRouter = require('../routes/directMessages');

function createApp() {
  const app = express();
  app.use(express.json());
  app.set('io', { to: jest.fn(() => ({ emit: jest.fn() })) });
  app.use('/api/direct-messages', directMessagesRouter);
  return app;
}

describe('direct message read authorization', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prisma.notification.findMany.mockResolvedValue([]);
    prisma.directMessage.updateMany.mockResolvedValue({ count: 0 });
    prisma.directMessage.findMany.mockResolvedValue([]);
    prisma.userBlock.findMany.mockResolvedValue([]);
  });

  test('rejects read receipts when no conversation relationship exists', async () => {
    prisma.friend.findFirst.mockResolvedValue(null);

    const response = await request(createApp())
      .put('/api/direct-messages/read/unrelated-user');

    expect(response.status).toBe(403);
    expect(response.body).toEqual({
      success: false,
      message: 'Not friends with this user',
    });
    expect(prisma.directMessage.updateMany).not.toHaveBeenCalled();
  });

  test('allows read receipts for an existing conversation relationship', async () => {
    prisma.friend.findFirst.mockResolvedValue({ id: 'friendship-1' });

    const response = await request(createApp())
      .put('/api/direct-messages/read/friend-1');

    expect(response.status).toBe(200);
    expect(prisma.directMessage.updateMany).toHaveBeenCalledWith({
      where: {
        fromUserId: 'friend-1',
        toUserId: 'reader-1',
        read: false,
        status: { in: ['sending', 'sent', 'delivered'] },
      },
      data: { read: true, status: 'seen' },
    });
  });

  test('does not acknowledge delivery for messages from blocked senders', async () => {
    prisma.directMessage.findMany.mockResolvedValue([
      { id: 'blocked-message', fromUserId: 'blocked-user' },
    ]);
    prisma.userBlock.findMany.mockResolvedValue([
      { blockerId: 'reader-1', blockedId: 'blocked-user' },
    ]);
    const app = createApp();
    const io = app.get('io');

    const response = await request(app)
      .post('/api/direct-messages/delivered')
      .send({ messageIds: ['blocked-message'] });

    expect(response.status).toBe(200);
    expect(response.body.delivered).toBe(0);
    expect(prisma.directMessage.updateMany).not.toHaveBeenCalled();
    expect(io.to).not.toHaveBeenCalled();
  });

  test('persists and emits delivery only for unblocked messages addressed to this user', async () => {
    prisma.directMessage.findMany.mockResolvedValue([
      { id: 'allowed-message', fromUserId: 'sender-1' },
      { id: 'blocked-message', fromUserId: 'blocked-user' },
    ]);
    prisma.userBlock.findMany.mockResolvedValue([
      { blockerId: 'reader-1', blockedId: 'blocked-user' },
    ]);
    prisma.directMessage.updateMany.mockResolvedValue({ count: 1 });
    const app = createApp();
    const io = app.get('io');

    const response = await request(app)
      .post('/api/direct-messages/delivered')
      .send({ messageIds: ['allowed-message', 'blocked-message', 'allowed-message'] });

    expect(response.status).toBe(200);
    expect(response.body.delivered).toBe(1);
    expect(prisma.directMessage.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['allowed-message'] },
        toUserId: 'reader-1',
        read: false,
        deliveredAt: null,
        status: { in: ['sending', 'sent'] },
      },
      data: { status: 'delivered', deliveredAt: expect.any(Date) },
    });
    expect(io.to).toHaveBeenCalledTimes(1);
    expect(io.to).toHaveBeenCalledWith('user:sender-1');
  });

  test('does not let explicit seen acknowledgements mutate scheduled or failed messages', async () => {
    prisma.directMessage.findMany.mockResolvedValue([]);

    const response = await request(createApp())
      .put('/api/direct-messages/status')
      .send({ messageIds: ['future-message', 'failed-message'] });

    expect(response.status).toBe(200);
    expect(response.body.seen).toBe(0);
    expect(prisma.directMessage.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['future-message', 'failed-message'] },
        toUserId: 'reader-1',
        status: { in: ['sending', 'sent', 'delivered'] },
      },
      select: { id: true, fromUserId: true, status: true },
    });
    expect(prisma.directMessage.updateMany).not.toHaveBeenCalled();
  });

  test('hides scheduled and failed messages from recipients while retaining sender history', async () => {
    prisma.friend.findFirst.mockResolvedValue({ id: 'friendship-1', status: 'accepted' });
    prisma.directMessage.findMany.mockResolvedValue([]);

    const response = await request(createApp())
      .get('/api/direct-messages/friend-1');

    expect(response.status).toBe(200);
    expect(prisma.directMessage.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        AND: expect.arrayContaining([
          {
            OR: [
              { status: { notIn: ['scheduled', 'failed'] } },
              { fromUserId: 'reader-1' },
            ],
          },
        ]),
      }),
    }));
  });
});
