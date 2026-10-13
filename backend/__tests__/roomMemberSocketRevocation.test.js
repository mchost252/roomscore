jest.mock('../config/database', () => ({
  prisma: {
    user: { findUnique: jest.fn() },
    roomMember: { deleteMany: jest.fn() },
    taskCompletion: { deleteMany: jest.fn() },
    userRoomProgress: { deleteMany: jest.fn() },
    chatMessage: { create: jest.fn() },
  },
}));

jest.mock('../services/notificationService', () => ({
  createNotification: jest.fn(),
}));

jest.mock('../services/pushNotificationService', () => ({
  notifyMemberRemoved: jest.fn(),
}));

jest.mock('../services/trophyService', () => ({
  evaluateAndUnlock: jest.fn().mockResolvedValue([]),
}));

jest.mock('../utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
}));

const { prisma } = require('../config/database');
const NotificationService = require('../services/notificationService');
const PushNotificationService = require('../services/pushNotificationService');
const router = require('../routes/rooms');

describe('room member socket revocation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prisma.user.findUnique.mockResolvedValue({ id: 'member-1', username: 'member' });
    prisma.roomMember.deleteMany.mockResolvedValue({ count: 1 });
    prisma.taskCompletion.deleteMany.mockResolvedValue({ count: 0 });
    prisma.userRoomProgress.deleteMany.mockResolvedValue({ count: 0 });
    prisma.chatMessage.create.mockResolvedValue({ id: 'system-message' });
    NotificationService.createNotification.mockResolvedValue({ id: 'notification-1' });
    PushNotificationService.notifyMemberRemoved.mockResolvedValue({ success: true });
  });

  test("removes all of the kicked member's sockets from the room channel", async () => {
    const socketsLeave = jest.fn();
    const emit = jest.fn();
    const io = {
      in: jest.fn(() => ({ socketsLeave })),
      to: jest.fn(() => ({ emit })),
    };
    const layer = router.stack.find(
      entry => entry.route?.path === '/:id/members/:userId' && entry.route.methods.delete,
    );
    const handler = layer.route.stack[layer.route.stack.length - 1].handle;
    const response = { json: jest.fn() };
    const request = {
      params: { id: 'room-1', userId: 'member-1' },
      room: {
        id: 'room-1',
        name: 'Room',
        ownerId: 'owner-1',
        members: [{ userId: 'member-1', role: 'member', status: 'active' }],
      },
      roomRole: 'owner',
      user: { id: 'owner-1', username: 'owner' },
      app: { get: jest.fn(() => io) },
    };

    await handler(request, response, jest.fn());

    expect(socketsLeave).toHaveBeenCalledWith('room-1');
    expect(io.in).toHaveBeenCalledWith('user:member-1');
    expect(response.json).toHaveBeenCalledWith({
      success: true,
      message: 'Member removed successfully',
    });
  });

  test("revokes a leaving member's room sockets before completing the leave", async () => {
    const revokeRoomAccess = jest.fn().mockResolvedValue(undefined);
    const io = {
      revokeRoomAccess,
      to: jest.fn(() => ({ emit: jest.fn() })),
    };
    const layer = router.stack.find(
      entry => entry.route?.path === '/:id/leave' && entry.route.methods.delete,
    );
    const handler = layer.route.stack[layer.route.stack.length - 1].handle;
    const response = { json: jest.fn() };
    const request = {
      params: { id: 'room-1' },
      room: {
        id: 'room-1',
        name: 'Room',
        ownerId: 'owner-1',
        members: [{ userId: 'member-1', role: 'member', status: 'active' }],
      },
      user: { id: 'member-1', username: 'member' },
      app: { get: jest.fn(() => io) },
    };

    await handler(request, response, jest.fn());

    expect(revokeRoomAccess).toHaveBeenCalledWith('room-1', 'member-1');
    expect(response.json).toHaveBeenCalledWith({
      success: true,
      message: 'Left room successfully',
    });
  });
});
