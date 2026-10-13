jest.mock('../config/database', () => ({
  prisma: {
    room: { findMany: jest.fn() },
    roomMember: { findMany: jest.fn() },
    taskCompletion: { findMany: jest.fn() },
    conversationPreference: { findMany: jest.fn() },
    chatMessage: { groupBy: jest.fn() },
  },
}));

jest.mock('../middleware/auth', () => {
  const pass = (_req, _res, next) => next();
  return {
    protect: (req, _res, next) => {
      req.user = { id: 'pending-user' };
      next();
    },
    isRoomOwner: pass,
    isRoomAdmin: pass,
    isRoomMember: pass,
    getActiveRoomMemberIds: jest.fn(),
  };
});

jest.mock('../middleware/validation', () => ({
  validate: () => (_req, _res, next) => next(),
  createRoomSchema: {},
  updateRoomSchema: {},
  updateRoomDpSchema: {},
  updateMemberRoleSchema: {},
  joinRoomSchema: {},
  sendMessageSchema: {},
}));
jest.mock('../services/notificationService', () => ({}));
jest.mock('../services/pushNotificationService', () => ({}));
jest.mock('../services/trophyService', () => ({ evaluateAndUnlock: jest.fn() }));
jest.mock('../utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
}));

const express = require('express');
const request = require('supertest');
const { prisma } = require('../config/database');
const roomsRouter = require('../routes/rooms');

describe('pending room list privacy', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prisma.roomMember.findMany.mockResolvedValue([{ roomId: 'room-1' }]);
    prisma.room.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{
        id: 'room-1',
        name: 'Pending room',
        description: 'Room details',
        ownerId: 'room-owner-id',
        owner: { id: 'room-owner-id', username: 'Room Owner' },
        isPrivate: true,
        isActive: true,
        roomDp: null,
        coverImage: null,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-02T00:00:00.000Z'),
        joinCode: 'PRIVATE-CODE',
        members: [
          { id: 'pending-membership', userId: 'pending-user', status: 'pending' },
          {
            id: 'active-membership',
            userId: 'active-user',
            status: 'active',
            user: { id: 'active-user', username: 'Active Member' },
          },
        ],
        tasks: [{ id: 'task-1', title: 'Private task' }],
        chatMessages: [{
          content: 'Private conversation',
          createdAt: new Date('2026-01-02T00:00:00.000Z'),
          mediaUrl: null,
          mediaType: null,
          mediaName: null,
          userId: 'active-user',
          user: { username: 'Active Member' },
        }],
      }]);
    prisma.taskCompletion.findMany.mockResolvedValue([]);
    prisma.conversationPreference.findMany.mockResolvedValue([]);
  });

  test('returns only the pending room card without member, task, or chat data', async () => {
    const app = express();
    app.use('/api/rooms', roomsRouter);

    const response = await request(app).get('/api/rooms');

    expect(response.status).toBe(200);
    expect(response.body.rooms).toHaveLength(1);
    const [room] = response.body.rooms;
    expect(room).toMatchObject({
      id: 'room-1',
      name: 'Pending room',
      viewerMembershipStatus: 'pending',
      userRole: 'pending',
      lastMessage: null,
      unreadCount: 0,
      members: [],
      tasks: [],
    });
    expect(room).not.toHaveProperty('joinCode');
    expect(room.description).toBeUndefined();
    expect(room.owner.username).toBeUndefined();
    expect(JSON.stringify(room)).not.toContain('Private conversation');
    expect(JSON.stringify(room)).not.toContain('Active Member');
    expect(JSON.stringify(room)).not.toContain('Private task');
    expect(JSON.stringify(room)).not.toContain('PRIVATE-CODE');
  });
});
