jest.mock('../config/database', () => ({
  prisma: {
    roomTask: { findUnique: jest.fn() },
    roomTaskAssignment: { findUnique: jest.fn() },
    roomTaskNode: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    appreciation: { groupBy: jest.fn() },
  },
}));

jest.mock('../middleware/auth', () => ({
  protect: (_req, _res, next) => next(),
  isRoomMember: (_req, _res, next) => next(),
  isRoomAdmin: (_req, _res, next) => next(),
  isRoomOwner: (_req, _res, next) => next(),
  getActiveRoomMemberIds: jest.fn(() => []),
}));

jest.mock('../middleware/validation', () => ({
  validate: () => (_req, _res, next) => next(),
  createTaskSchema: {},
  updateTaskSchema: {},
}));

jest.mock('../services/notificationService', () => ({}));
jest.mock('../services/pushNotificationService', () => ({}));
jest.mock('../services/trophyService', () => ({
  evaluateAndUnlock: jest.fn().mockResolvedValue([]),
}));
jest.mock('../services/cloudinaryService', () => ({}));
jest.mock('../utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
}));

const { prisma } = require('../config/database');
const taskRouter = require('../routes/tasks');
const appreciationRouter = require('../routes/appreciations');

function getHandler(router, path, method) {
  const layer = router.stack.find(entry =>
    entry.route?.path === path && entry.route.methods[method],
  );
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

describe('room resource authorization boundaries', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('does not update an assignment for a task in another room', async () => {
    prisma.roomTask.findUnique.mockResolvedValue({
      id: 'task-in-room-b',
      roomId: 'room-b',
    });
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const next = jest.fn();

    await getHandler(
      taskRouter,
      '/:roomId/tasks/:taskId/assign/:userId',
      'put',
    )(
      {
        params: {
          roomId: 'room-a',
          taskId: 'task-in-room-b',
          userId: 'user-1',
        },
        body: { status: 'accepted' },
      },
      response,
      next,
    );

    expect(prisma.roomTaskAssignment.findUnique).not.toHaveBeenCalled();
    expect(response.status).toHaveBeenCalledWith(404);
    expect(response.json).toHaveBeenCalledWith({
      success: false,
      message: 'Assignment not found',
    });
    expect(next).not.toHaveBeenCalled();
  });

  test('does not reveal appreciation totals for a nonmember of the room', async () => {
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };

    await getHandler(
      appreciationRouter,
      '/:roomId/user/:userId',
      'get',
    )(
      {
        params: { roomId: 'room-a', userId: 'outsider' },
        room: {
          members: [{ userId: 'member-1', status: 'active' }],
        },
      },
      response,
    );

    expect(prisma.appreciation.groupBy).not.toHaveBeenCalled();
    expect(response.status).toHaveBeenCalledWith(404);
    expect(response.json).toHaveBeenCalledWith({
      success: false,
      message: 'User is not a member of this room',
    });
  });

  test.each([
    ['put', '/:roomId/tasks/:taskId/nodes/:nodeId', 'update'],
    ['delete', '/:roomId/tasks/:taskId/nodes/:nodeId', 'delete'],
  ])('does not %s a node from another room', async (method, path, operation) => {
    prisma.roomTaskNode.findUnique.mockResolvedValue({
      id: 'node-in-room-b',
      roomId: 'room-b',
      taskId: 'task-b',
      userId: 'user-1',
      deletedFor: null,
    });
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };

    await getHandler(taskRouter, path, method)(
      {
        params: {
          roomId: 'room-a',
          taskId: 'task-b',
          nodeId: 'node-in-room-b',
        },
        query: { scope: 'everyone' },
        body: { content: 'unauthorized edit', status: 'APPROVED', vouch: true },
        user: { id: 'user-1' },
        room: { ownerId: 'room-a-owner', members: [] },
      },
      response,
      jest.fn(),
    );

    expect(prisma.roomTaskNode[operation]).not.toHaveBeenCalled();
    expect(response.status).toHaveBeenCalledWith(404);
    expect(response.json).toHaveBeenCalledWith({
      success: false,
      message: 'Node not found',
    });
  });

  test('derives task-thread reply previews and expiry from the live parent node', async () => {
    const parentExpiry = new Date(Date.now() + 60 * 60 * 1000);
    const createdNode = {
      id: 'node-reply-1',
      content: 'reply',
      type: 'MESSAGE',
      user: { id: 'user-1', username: 'Member', avatar: null },
    };
    prisma.roomTask.findUnique.mockResolvedValue({
      id: 'task-1',
      roomId: 'room-a',
      hasThread: true,
      title: 'Task',
    });
    prisma.roomTaskNode.findFirst.mockResolvedValue({
      content: 'trusted parent text',
      createdAt: new Date(),
      expiresAt: parentExpiry,
      user: { username: 'Original author' },
    });
    prisma.roomTaskNode.create.mockResolvedValue(createdNode);

    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const io = { to: jest.fn(() => ({ emit: jest.fn() })) };
    const getHandlerForCreate = getHandler(
      taskRouter,
      '/:roomId/tasks/:taskId/nodes',
      'post',
    );

    await getHandlerForCreate(
      {
        params: { roomId: 'room-a', taskId: 'task-1' },
        body: {
          type: 'MESSAGE',
          content: 'reply',
          replyToId: 'node-parent-1',
          replyToText: 'forged quote',
          replyToUsername: 'forged author',
        },
        user: { id: 'user-1', username: 'Member' },
        room: { chatRetentionDays: 3, name: 'Room' },
        app: { get: () => io },
      },
      response,
      jest.fn(),
    );

    expect(prisma.roomTaskNode.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        replyToId: 'node-parent-1',
        replyToText: 'trusted parent text',
        replyToUsername: 'Original author',
        expiresAt: parentExpiry,
      }),
    }));
    expect(response.status).toHaveBeenCalledWith(201);
  });
});
