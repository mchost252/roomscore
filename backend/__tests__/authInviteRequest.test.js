jest.mock('passport', () => ({ authenticate: jest.fn(() => (_req, _res, next) => next()) }));
jest.mock('bcryptjs', () => ({
  genSalt: jest.fn().mockResolvedValue('salt'),
  hash: jest.fn().mockResolvedValue('hashed-password'),
  compare: jest.fn(),
}));
jest.mock('../config/database', () => ({
  prisma: {
    user: {
      findFirst: jest.fn(),
      create: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    friend: { create: jest.fn() },
  },
}));
jest.mock('../middleware/auth', () => ({ protect: (_req, _res, next) => next() }));
jest.mock('../middleware/validation', () => ({
  validate: () => (_req, _res, next) => next(),
  registerSchema: {},
  loginSchema: {},
  updateProfileSchema: {},
}));
jest.mock('../utils/jwt', () => ({
  sendTokenResponse: (_user, status, res) => res.status(status).json({ success: true }),
  verifyRefreshToken: jest.fn(),
  generateToken: jest.fn(),
}));
jest.mock('../utils/deletedAccountEmail', () => ({
  isEmailBlocked: jest.fn().mockResolvedValue(false),
  hashEmail: jest.fn(),
  blockedResponseBody: jest.fn(),
}));
jest.mock('../services/locationService', () => ({ updateUserLocation: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../services/cloudinaryService', () => ({}));
jest.mock('../utils/streak', () => ({ getStreakStatus: jest.fn() }));
jest.mock('../services/notificationService', () => ({ createNotification: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../services/pushNotificationService', () => ({ notifyFriendRequest: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const express = require('express');
const request = require('supertest');
const { prisma } = require('../config/database');
const NotificationService = require('../services/notificationService');
const PushNotificationService = require('../services/pushNotificationService');
const authRoutes = require('../routes/auth');

function createApp(io) {
  const app = express();
  app.use(express.json());
  app.set('io', io);
  app.use('/auth', authRoutes);
  return app;
}

describe('invite signup friend requests', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prisma.user.findFirst.mockResolvedValue(null);
    prisma.user.create.mockResolvedValue({
      id: 'new-user',
      username: 'new_user',
      email: 'new@example.com',
    });
    prisma.user.findUnique.mockResolvedValue({ id: 'inviter-user' });
    prisma.user.update.mockResolvedValue({ id: 'new-user' });
    prisma.friend.create.mockResolvedValue({
      id: 'invite-request',
      fromUserId: 'new-user',
      toUserId: 'inviter-user',
      status: 'pending',
      source: 'invite',
    });
  });

  test('notifies an online inviter through the friend-request socket event', async () => {
    const room = { emit: jest.fn() };
    const io = {
      to: jest.fn(() => room),
      isUserOnline: jest.fn(() => true),
    };

    const response = await request(createApp(io)).post('/auth/register').send({
      email: 'new@example.com',
      password: 'password',
      username: 'new_user',
      inviterUsername: 'inviter',
    });

    expect(response.status).toBe(201);
    expect(prisma.friend.create).toHaveBeenCalledWith({
      data: {
        fromUserId: 'new-user',
        toUserId: 'inviter-user',
        source: 'invite',
        status: 'pending',
      },
    });
    expect(io.to).toHaveBeenCalledWith('user:inviter-user');
    expect(room.emit).toHaveBeenCalledWith('friend:request', expect.objectContaining({
      request: expect.objectContaining({ id: 'invite-request', source: 'invite' }),
      requester: { _id: 'new-user', username: 'new_user' },
    }));
    expect(NotificationService.createNotification).not.toHaveBeenCalled();
    expect(PushNotificationService.notifyFriendRequest).not.toHaveBeenCalled();
  });

  test('sends an offline inviter a notification and push', async () => {
    const io = {
      to: jest.fn(() => ({ emit: jest.fn() })),
      isUserOnline: jest.fn(() => false),
    };

    const response = await request(createApp(io)).post('/auth/register').send({
      email: 'new@example.com',
      password: 'password',
      username: 'new_user',
      inviterUsername: 'inviter',
    });

    expect(response.status).toBe(201);
    expect(NotificationService.createNotification).toHaveBeenCalledWith(expect.objectContaining({
      recipientId: 'inviter-user',
      type: 'friend_request',
      entityId: 'invite-request',
    }));
    expect(PushNotificationService.notifyFriendRequest).toHaveBeenCalledWith(
      'inviter-user',
      'new_user',
      'new-user',
      'invite-request',
    );
  });
});
