jest.mock('../config/database', () => ({
  prisma: {
    friend: { findFirst: jest.fn() },
    directMessage: { findFirst: jest.fn(), create: jest.fn() },
    directChatTag: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      count: jest.fn(),
      create: jest.fn(),
      delete: jest.fn(),
    },
    $transaction: jest.fn(),
  },
}));

jest.mock('../middleware/auth', () => ({
  protect: (req, res, next) => {
    req.user = { id: 'user-b', username: 'Emma' };
    next();
  },
}));
jest.mock('../utils/blocking', () => ({
  isBlocked: jest.fn().mockResolvedValue(false),
  blockedResponse: jest.fn(),
}));
jest.mock('../services/notificationService', () => ({}));
jest.mock('../services/pushNotificationService', () => ({}));
jest.mock('../services/trophyService', () => ({ evaluateAndUnlock: jest.fn() }));
jest.mock('../utils/logger', () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }));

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

describe('shared direct-chat tags', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prisma.friend.findFirst.mockResolvedValue({ id: 'friendship-1' });
    prisma.directMessage.findFirst.mockResolvedValue({ id: 'message-1' });
    prisma.$transaction.mockImplementation(callback => callback({
      directChatTag: {
        count: prisma.directChatTag.count,
        create: prisma.directChatTag.create,
      },
      directMessage: { create: prisma.directMessage.create },
    }));
  });

  test('lists tags using a canonical user pair', async () => {
    prisma.directChatTag.findMany.mockResolvedValue([]);

    const response = await request(createApp()).get('/api/direct-messages/tags/user-a');

    expect(response.status).toBe(200);
    expect(prisma.directChatTag.findMany).toHaveBeenCalledWith({
      where: { userAId: 'user-a', userBId: 'user-b' },
      orderBy: { createdAt: 'asc' },
    });
  });

  test('rejects a fourth tag', async () => {
    prisma.directChatTag.count.mockResolvedValue(3);

    const response = await request(createApp())
      .post('/api/direct-messages/tags/user-a')
      .send({ label: 'Final cut', type: 'deadline' });

    expect(response.status).toBe(409);
    expect(response.body.message).toBe('Tag limit reached. Unpin one first.');
    expect(prisma.directChatTag.create).not.toHaveBeenCalled();
  });

  test('creates a source-linked tag and emits to both users', async () => {
    const tag = {
      id: 'tag-1',
      userAId: 'user-a',
      userBId: 'user-b',
      label: 'Final cut',
      type: 'deadline',
    };
    prisma.directChatTag.count.mockResolvedValue(1);
    prisma.directChatTag.create.mockResolvedValue(tag);
    prisma.directMessage.create.mockResolvedValue({
      id: 'system-1',
      fromUserId: 'user-b',
      toUserId: 'user-a',
      content: 'Emma pinned a tag: Final cut',
      fromUser: { id: 'user-b', username: 'Emma' },
      toUser: { id: 'user-a', username: 'Ari' },
    });
    const app = createApp();

    const response = await request(app)
      .post('/api/direct-messages/tags/user-a')
      .send({ label: 'Final cut', type: 'deadline', sourceMessageId: 'message-1' });

    expect(response.status).toBe(201);
    expect(prisma.directChatTag.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userAId: 'user-a',
        userBId: 'user-b',
        pinnedById: 'user-b',
        pinnedByName: 'Emma',
        sourceMessageId: 'message-1',
      }),
    });
    expect(app.get('io').to).toHaveBeenCalledWith('user:user-a');
    expect(app.get('io').to).toHaveBeenCalledWith('user:user-b');
  });
});
