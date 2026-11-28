jest.mock('../config/database', () => ({
  prisma: {
    friend: { findUnique: jest.fn() },
    user: { findUnique: jest.fn() },
    $transaction: jest.fn(),
  },
}));

jest.mock('../middleware/auth', () => ({
  protect: (req, _res, next) => {
    req.user = { id: 'recipient-1', username: 'Recipient' };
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
  notifyFriendAccepted: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const express = require('express');
const request = require('supertest');
const { prisma } = require('../config/database');
const friendsRouter = require('../routes/friends');

function createApp() {
  const app = express();
  app.use(express.json());
  const socketRoom = { to: jest.fn(), emit: jest.fn() };
  socketRoom.to.mockReturnValue(socketRoom);
  app.set('io', { to: jest.fn(() => socketRoom) });
  app.set('testSocketRoom', socketRoom);
  app.use('/api/friends', friendsRouter);
  return app;
}

describe('friend request introductory message', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('persists and broadcasts the request message when accepted', async () => {
    const requestRow = {
      id: 'request-1',
      fromUserId: 'sender-1',
      toUserId: 'recipient-1',
      status: 'pending',
      message: 'Hi, I would like to connect.',
    };
    const accepted = { ...requestRow, status: 'accepted' };
    const introMessage = {
      id: 'intro-1',
      fromUserId: 'sender-1',
      toUserId: 'recipient-1',
      content: requestRow.message,
      type: 'user',
      status: 'sent',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      fromUser: { id: 'sender-1', username: 'Sender' },
      toUser: { id: 'recipient-1', username: 'Recipient' },
    };
    const transaction = {
      friend: { update: jest.fn().mockResolvedValue(accepted) },
      directMessage: {
        findFirst: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockResolvedValue(introMessage),
      },
    };
    prisma.friend.findUnique.mockResolvedValue(requestRow);
    prisma.$transaction.mockImplementation(callback => callback(transaction));
    prisma.user.findUnique.mockResolvedValue({ id: 'sender-1', username: 'Sender' });

    const app = createApp();
    const io = app.get('io');
    const socketRoom = app.get('testSocketRoom');
    const response = await request(app).put('/api/friends/accept/request-1');

    expect(response.status).toBe(200);
    expect(transaction.directMessage.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        fromUserId_clientMessageId: {
          fromUserId: 'sender-1',
          clientMessageId: 'friend-request-request-1',
        },
      },
      create: expect.objectContaining({
        fromUserId: 'sender-1',
        toUserId: 'recipient-1',
        content: requestRow.message,
      }),
    }));
    expect(io.to).toHaveBeenCalledWith('user:sender-1');
    expect(io.to).toHaveBeenCalledWith('user:recipient-1');
    expect(socketRoom.emit).toHaveBeenCalledWith(
      'new_direct_message',
      expect.objectContaining({ id: 'intro-1', content: requestRow.message }),
    );
  });
});
