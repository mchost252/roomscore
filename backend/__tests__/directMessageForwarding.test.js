jest.mock('../config/database', () => ({
  prisma: {
    directMessage: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      count: jest.fn(),
    },
    chatMessage: { findUnique: jest.fn() },
    roomMember: { findUnique: jest.fn() },
    room: { findUnique: jest.fn() },
    user: { findUnique: jest.fn() },
    friend: {
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    conversationPreference: { findUnique: jest.fn() },
  },
}));

jest.mock('../middleware/auth', () => ({
  protect: (req, _res, next) => {
    req.user = { id: 'sender-1', username: 'Sender' };
    next();
  },
}));

jest.mock('../utils/blocking', () => ({
  isBlocked: jest.fn().mockResolvedValue(false),
  blockedResponse: jest.fn(),
}));
jest.mock('../services/notificationService', () => ({
  createNotification: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../services/pushNotificationService', () => ({
  notifyDirectMessage: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../services/trophyService', () => ({
  evaluateAndUnlock: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../services/mediaRetentionService', () => ({
  registerMessageMedia: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../services/scheduledMessageService', () => ({
  deliverScheduledMessage: jest.fn(),
}));
jest.mock('../utils/logger', () => ({
  error: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
}));

const express = require('express');
const request = require('supertest');
const { prisma } = require('../config/database');
const directMessagesRouter = require('../routes/directMessages');

function createApp() {
  const app = express();
  app.use(express.json());
  const socketRoom = { emit: jest.fn() };
  app.set('io', {
    to: jest.fn(() => socketRoom),
    isUserOnline: jest.fn(() => true),
  });
  app.use('/api/direct-messages', directMessagesRouter);
  return app;
}

function source(overrides = {}) {
  return {
    content: 'Original message',
    mediaUrl: null,
    mediaType: null,
    mediaName: null,
    mediaSize: null,
    fromUserId: 'source-sender',
    toUserId: 'sender-1',
    kind: 'text',
    payload: null,
    linkPreview: null,
    habitShare: null,
    forwardCount: 0,
    deletedFor: null,
    status: 'seen',
    ...overrides,
  };
}

describe('WhatsApp-style direct-message forwarding', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prisma.chatMessage.findUnique.mockResolvedValue(null);
    prisma.directMessage.findUnique.mockResolvedValue(null);
    prisma.user.findUnique.mockResolvedValue({ id: 'destination-1', username: 'Destination' });
    prisma.friend.findFirst.mockResolvedValue({
      id: 'friendship-1',
      fromUserId: 'sender-1',
      toUserId: 'destination-1',
      status: 'accepted',
    });
    prisma.conversationPreference.findUnique.mockResolvedValue({ muted: true });
    prisma.directMessage.create.mockImplementation(async ({ data }) => ({
      ...data,
      id: 'forwarded-message-1',
      createdAt: new Date(),
      fromUser: { id: 'sender-1', username: 'Sender' },
      toUser: { id: 'destination-1', username: 'Destination' },
    }));
  });

  test('validates direct message bodies before any database work', async () => {
    const response = await request(createApp())
      .post('/api/direct-messages/destination-1')
      .send({ message: 'x'.repeat(2001) });

    expect(response.status).toBe(400);
    expect(prisma.directMessage.findFirst).not.toHaveBeenCalled();
    expect(prisma.directMessage.create).not.toHaveBeenCalled();
  });

  test('scopes the source lookup to messages the forwarding user participated in', async () => {
    prisma.directMessage.findFirst.mockResolvedValue(null);

    const response = await request(createApp())
      .post('/api/direct-messages/destination-1')
      .send({ forwardId: 'private-message' });

    expect(response.status).toBe(404);
    expect(prisma.directMessage.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        id: 'private-message',
        OR: [
          { fromUserId: 'sender-1' },
          { toUserId: 'sender-1' },
        ],
      },
    }));
    expect(prisma.directMessage.create).not.toHaveBeenCalled();
  });

  test.each([
    ['deleted for the user', { deletedFor: 'another-user,sender-1' }],
    ['still scheduled', { status: 'scheduled' }],
    ['failed before delivery', { status: 'failed' }],
  ])('does not forward a source that is %s', async (_label, overrides) => {
    prisma.directMessage.findFirst.mockResolvedValue(source(overrides));

    const response = await request(createApp())
      .post('/api/direct-messages/destination-1')
      .send({ forwardId: 'unavailable-message' });

    expect(response.status).toBe(404);
    expect(prisma.directMessage.create).not.toHaveBeenCalled();
  });

  test('copies content metadata without original sender or chat attribution', async () => {
    const payload = { taskId: 'task-1', title: 'Ship beta' };
    const linkPreview = { url: 'https://example.com', title: 'Example' };
    prisma.directMessage.findFirst.mockResolvedValue(source({
      content: '',
      kind: 'task',
      payload,
      linkPreview,
      forwardCount: 4,
    }));

    const response = await request(createApp())
      .post('/api/direct-messages/destination-1')
      .send({ forwardId: 'received-message' });

    expect(response.status).toBe(200);
    const createData = prisma.directMessage.create.mock.calls[0][0].data;
    expect(createData).toEqual(expect.objectContaining({
      fromUserId: 'sender-1',
      toUserId: 'destination-1',
      content: '',
      kind: 'task',
      payload,
      linkPreview,
      forwarded: true,
      forwardCount: 5,
    }));
    expect(createData).not.toHaveProperty('sourceMessageId');
    expect(createData).not.toHaveProperty('sourceSenderId');
    expect(response.body.message).not.toHaveProperty('sourceMessageId');
  });

  test('labels a forwarded copy even when the user authored the source', async () => {
    prisma.directMessage.findFirst.mockResolvedValue(source({
      fromUserId: 'sender-1',
      toUserId: 'someone-else',
    }));

    const response = await request(createApp())
      .post('/api/direct-messages/destination-1')
      .send({ forwardId: 'own-message' });

    expect(response.status).toBe(200);
    expect(prisma.directMessage.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        forwarded: true,
        forwardCount: 1,
      }),
    }));
  });
});
