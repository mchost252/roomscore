jest.mock('../config/database', () => ({
  prisma: {
    chatMessage: { findFirst: jest.fn(), findMany: jest.fn() },
    chatMessageRead: { findMany: jest.fn(), createMany: jest.fn(), upsert: jest.fn() },
    chatMessageDelivery: { findMany: jest.fn(), createMany: jest.fn(), upsert: jest.fn() },
    notification: { findMany: jest.fn(), updateMany: jest.fn() },
    user: { findUnique: jest.fn() },
  },
}));

jest.mock('../middleware/auth', () => ({
  protect: (req, _res, next) => {
    req.user = { id: 'sender-1' };
    next();
  },
  isRoomOwner: (req, _res, next) => next(),
  isRoomAdmin: (req, _res, next) => next(),
  isRoomMember: (req, _res, next) => {
    req.room = {
      id: 'room-1',
      ownerId: 'owner-1',
      chatRetentionDays: 5,
      members: [
        {
          userId: 'sender-1',
          status: 'active',
          user: { id: 'sender-1', username: 'sender', displayName: 'Sender' },
        },
        {
          userId: 'member-1',
          status: 'active',
          user: { id: 'member-1', username: 'member', displayName: 'Member' },
        },
      ],
    };
    next();
  },
  getActiveRoomMemberIds: jest.fn(() => []),
}));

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
  app.use('/api/rooms', roomsRouter);
  return app;
}

describe('room message receipt details', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prisma.chatMessage.findFirst.mockResolvedValue({
      id: 'message-1',
      userId: 'sender-1',
      createdAt: new Date(),
    });
    prisma.chatMessageRead.findMany.mockResolvedValue([
      { userId: 'member-1', readAt: new Date('2026-01-01T10:00:00Z') },
    ]);
    prisma.chatMessageDelivery.findMany.mockResolvedValue([
      { userId: 'owner-1', deliveredAt: new Date('2026-01-01T09:00:00Z') },
    ]);
    prisma.user.findUnique.mockResolvedValue({
      id: 'owner-1',
      username: 'owner',
      displayName: 'Room Owner',
      avatar: null,
    });
  });

  test('returns receipts for active members and includes an owner without a membership row', async () => {
    const response = await request(createApp())
      .get('/api/rooms/room-1/chat/message-1/info');

    expect(response.status).toBe(200);
    expect(response.body.receipts).toEqual(expect.arrayContaining([
      expect.objectContaining({ userId: 'member-1', status: 'seen' }),
      expect.objectContaining({ userId: 'owner-1', status: 'delivered', displayName: 'Room Owner' }),
    ]));
    expect(response.body.receipts).toHaveLength(2);
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: 'owner-1' },
      select: { id: true, username: true, displayName: true, avatar: true },
    });
  });

  test('does not expose receipts to a room member who did not send the message', async () => {
    prisma.chatMessage.findFirst.mockResolvedValue({
      id: 'message-1',
      userId: 'another-sender',
      createdAt: new Date(),
    });

    const response = await request(createApp())
      .get('/api/rooms/room-1/chat/message-1/info');

    expect(response.status).toBe(403);
    expect(prisma.chatMessageRead.findMany).not.toHaveBeenCalled();
    expect(prisma.chatMessageDelivery.findMany).not.toHaveBeenCalled();
  });

  test('marks all unread user messages in bulk without a 200-message cap', async () => {
    prisma.chatMessage.findFirst.mockResolvedValueOnce({
      id: 'last-message',
      userId: 'member-1',
      createdAt: new Date('2026-01-02T10:00:00Z'),
    });
    prisma.chatMessage.findMany.mockResolvedValue([
      { id: 'older-message' },
      { id: 'last-message' },
    ]);
    prisma.chatMessageDelivery.findMany.mockResolvedValue([]);
    prisma.notification.findMany.mockResolvedValue([]);

    const response = await request(createApp())
      .post('/api/rooms/room-1/chat/read')
      .send({ messageId: 'last-message' });

    expect(response.status).toBe(200);
    expect(response.body.marked).toBe(2);
    expect(prisma.chatMessage.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        type: 'user',
        AND: [{
          OR: [
            { expiresAt: { gt: expect.any(Date) } },
            { expiresAt: null, createdAt: { gte: expect.any(Date) } },
          ],
        }],
      }),
      select: { id: true },
    }));
    expect(prisma.chatMessage.findMany.mock.calls[0][0]).not.toHaveProperty('take');
    expect(prisma.chatMessageRead.createMany).toHaveBeenCalledWith({
      data: [
        { messageId: 'older-message', roomId: 'room-1', userId: 'sender-1' },
        { messageId: 'last-message', roomId: 'room-1', userId: 'sender-1' },
      ],
    });
    expect(prisma.chatMessageRead.upsert).not.toHaveBeenCalled();
    expect(prisma.chatMessageDelivery.createMany).toHaveBeenCalledWith({
      data: [
        { messageId: 'older-message', roomId: 'room-1', userId: 'sender-1' },
        { messageId: 'last-message', roomId: 'room-1', userId: 'sender-1' },
      ],
    });
  });

  test('records delivery for retained messages using alternative expiry branches', async () => {
    prisma.chatMessage.findMany.mockResolvedValue([
      { id: 'snapshot-expiry-message' },
      { id: 'legacy-expiry-message' },
    ]);
    prisma.chatMessageDelivery.findMany.mockResolvedValue([]);

    const response = await request(createApp())
      .post('/api/rooms/room-1/chat/delivered')
      .send({ messageIds: ['snapshot-expiry-message', 'legacy-expiry-message'] });

    expect(response.status).toBe(200);
    expect(response.body.delivered).toBe(2);
    expect(prisma.chatMessage.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        AND: [{
          OR: [
            { expiresAt: { gt: expect.any(Date) } },
            { expiresAt: null, createdAt: { gte: expect.any(Date) } },
          ],
        }],
      }),
      select: { id: true },
    }));
    expect(prisma.chatMessageDelivery.createMany).toHaveBeenCalledWith({
      data: [
        { messageId: 'snapshot-expiry-message', roomId: 'room-1', userId: 'sender-1' },
        { messageId: 'legacy-expiry-message', roomId: 'room-1', userId: 'sender-1' },
      ],
    });
  });
});
