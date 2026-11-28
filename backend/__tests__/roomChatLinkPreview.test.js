// Room link previews end to end: the Joi schema must let `linkPreview`
// through (stripUnknown used to drop it before the handler ran), the POST
// must persist it, and both POST and GET must echo it back to clients.

jest.mock('../config/database', () => ({
  prisma: {
    directMessage: {
      findUnique: jest.fn(),
      create: jest.fn(),
    },
    chatMessage: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
    },
    user: { findUnique: jest.fn() },
    friend: { findFirst: jest.fn() },
  },
}));

jest.mock('../middleware/auth', () => {
  const protect = (req, _res, next) => {
    req.user = { id: 'sender-1', username: 'Sender' };
    next();
  };
  return {
    protect,
    isRoomOwner: protect,
    isRoomAdmin: protect,
    isRoomMember: (req, _res, next) => {
      req.room = {
        id: 'room-1',
        ownerId: 'sender-1',
        chatRetentionDays: 5,
        members: [{ userId: 'sender-1', status: 'active', role: 'member' }],
      };
      next();
    },
    // The GET route filters "seen by everyone" against this list.
    getActiveRoomMemberIds: jest.fn(() => []),
  };
});

// validation is intentionally NOT mocked: the regression under test is the
// real stripUnknown/schema interaction that used to delete linkPreview.
jest.mock('../utils/blocking', () => ({
  isBlocked: jest.fn().mockResolvedValue(false),
  blockedResponse: jest.fn(),
}));
jest.mock('../services/notificationService', () => ({}));
jest.mock('../services/pushNotificationService', () => ({}));
jest.mock('../services/trophyService', () => ({ evaluateAndUnlock: jest.fn() }));
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const express = require('express');
const request = require('supertest');
const { prisma } = require('../config/database');
const roomsRouter = require('../routes/rooms');

function createApp() {
  const app = express();
  app.use(express.json());
  app.set('io', { to: jest.fn(() => ({ emit: jest.fn() })) });
  app.use('/api/rooms', roomsRouter);
  return app;
}

const preview = {
  url: 'https://example.com/post',
  title: 'Example post',
  description: 'A link worth sharing',
  image: 'https://example.com/og.png',
};

describe('room chat link previews', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('persists linkPreview on the created room message and echoes it back', async () => {
    prisma.chatMessage.create.mockImplementation(({ data }) => Promise.resolve({
      ...data,
      id: 'chat-lp-1',
      createdAt: new Date(),
      user: { id: 'sender-1', username: 'Sender', avatar: null },
    }));

    const response = await request(createApp())
      .post('/api/rooms/room-1/chat')
      .send({ message: 'see https://example.com/post', linkPreview: preview });

    expect(response.status).toBe(201);
    expect(prisma.chatMessage.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ linkPreview: preview }),
    }));
    expect(response.body.message.linkPreview).toEqual(preview);
  });

  test('stores null linkPreview when none is supplied', async () => {
    prisma.chatMessage.create.mockImplementation(({ data }) => Promise.resolve({
      ...data,
      id: 'chat-lp-2',
      createdAt: new Date(),
      user: { id: 'sender-1', username: 'Sender', avatar: null },
    }));

    const response = await request(createApp())
      .post('/api/rooms/room-1/chat')
      .send({ message: 'plain message' });

    expect(response.status).toBe(201);
    expect(prisma.chatMessage.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ linkPreview: null }),
    }));
  });

  test('rejects a linkPreview without a url instead of storing a broken card', async () => {
    const response = await request(createApp())
      .post('/api/rooms/room-1/chat')
      .send({ message: 'hi', linkPreview: { title: 'missing url' } });

    expect(response.status).toBe(400);
    expect(prisma.chatMessage.create).not.toHaveBeenCalled();
  });

  test('history reads return the stored linkPreview for other members', async () => {
    prisma.chatMessage.findMany.mockResolvedValue([{
      id: 'chat-lp-3',
      roomId: 'room-1',
      userId: 'sender-2',
      content: 'see https://example.com/post',
      type: 'user',
      createdAt: new Date(),
      expiresAt: null,
      deletedFor: null,
      linkPreview: preview,
      habitShare: null,
      reactions: null,
      user: { id: 'sender-2', username: 'Poster', avatar: null },
      reads: [{ userId: 'sender-2' }],
      deliveries: [],
    }]);

    const response = await request(createApp())
      .get('/api/rooms/room-1/chat');

    expect(response.status).toBe(200);
    const messages = response.body.messages || response.body.data?.messages;
    expect(messages).toHaveLength(1);
    expect(messages[0].linkPreview).toEqual(preview);
  });
});
