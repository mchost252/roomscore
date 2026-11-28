jest.mock('../config/database', () => ({
  prisma: {
    conversationPreference: { upsert: jest.fn() },
  },
}));
jest.mock('../middleware/auth', () => ({
  protect: (req, res, next) => {
    req.user = { id: 'user-1', username: 'Emma' };
    next();
  },
  isRoomMember: (req, res, next) => {
    req.room = { id: req.params.id, name: 'Room' };
    next();
  },
  isRoomOwner: (req, res, next) => next(),
  isRoomAdmin: (req, res, next) => next(),
  getActiveRoomMemberIds: jest.fn(() => []),
}));
jest.mock('../middleware/validation', () => ({
  validate: () => (req, res, next) => next(),
  createRoomSchema: {}, updateRoomSchema: {}, updateRoomDpSchema: {},
  updateMemberRoleSchema: {}, joinRoomSchema: {}, sendMessageSchema: {},
}));
jest.mock('../services/notificationService', () => ({}));
jest.mock('../services/pushNotificationService', () => ({}));
jest.mock('../services/trophyService', () => ({ evaluateAndUnlock: jest.fn() }));
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const express = require('express');
const request = require('supertest');
const { prisma } = require('../config/database');
const roomsRouter = require('../routes/rooms');

test('persists a room pin under the viewer preference key', async () => {
  prisma.conversationPreference.upsert.mockResolvedValue({ pinned: true, muted: false });
  const app = express();
  app.use(express.json());
  app.use('/api/rooms', roomsRouter);

  const response = await request(app)
    .put('/api/rooms/room-1/preferences')
    .send({ pinned: true });

  expect(response.status).toBe(200);
  expect(prisma.conversationPreference.upsert).toHaveBeenCalledWith(expect.objectContaining({
    where: { userId_friendId: { userId: 'user-1', friendId: 'room:room-1' } },
    update: { pinned: true },
  }));
  expect(response.body.preference).toEqual({ pinned: true, muted: false });
});
