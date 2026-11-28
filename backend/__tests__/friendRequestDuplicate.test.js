jest.mock('../config/database', () => ({
  prisma: {
    user: { findUnique: jest.fn() },
    friend: {
      findFirst: jest.fn(),
      count: jest.fn(),
      create: jest.fn(),
    },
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
  createNotification: jest.fn(),
}));
jest.mock('../services/pushNotificationService', () => ({
  notifyFriendRequest: jest.fn(),
}));
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const express = require('express');
const request = require('supertest');
const { prisma } = require('../config/database');
const friendsRouter = require('../routes/friends');

describe('friend request duplicate taps', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('returns the existing pending request after a concurrent create wins', async () => {
    const existingRequest = {
      id: 'request-1',
      fromUserId: 'sender-1',
      toUserId: 'recipient-1',
      status: 'pending',
    };
    prisma.user.findUnique.mockResolvedValue({ id: 'recipient-1', username: 'Recipient' });
    prisma.friend.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(existingRequest);
    prisma.friend.count.mockResolvedValue(0);
    prisma.friend.create.mockRejectedValue(Object.assign(new Error('unique constraint'), {
      code: 'P2002',
    }));

    const app = express();
    app.use(express.json());
    app.use('/api/friends', friendsRouter);
    const response = await request(app)
      .post('/api/friends/request')
      .send({ recipientId: 'recipient-1', source: 'room' });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      success: true,
      friendRequest: { ...existingRequest, _id: 'request-1' },
    });
    expect(prisma.friend.findFirst).toHaveBeenCalledTimes(2);
  });
});
