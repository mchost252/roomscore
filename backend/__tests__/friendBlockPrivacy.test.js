jest.mock('../config/database', () => ({
  prisma: {
    friend: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
    },
    userBlock: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
    },
    roomMember: {
      findMany: jest.fn(),
      groupBy: jest.fn(),
    },
    roomTask: {
      count: jest.fn(),
    },
    user: {
      findUnique: jest.fn(),
    },
  },
}));

jest.mock('../services/notificationService', () => ({}));
jest.mock('../services/pushNotificationService', () => ({}));
jest.mock('../services/trophyService', () => ({
  evaluateAndUnlock: jest.fn().mockResolvedValue([]),
}));
jest.mock('../utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
}));

const { prisma } = require('../config/database');
const router = require('../routes/friends');

function getHandler(path, method = 'get') {
  const layer = router.stack.find(entry =>
    entry.route?.path === path && entry.route.methods[method],
  );
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

describe('friend block privacy', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prisma.roomMember.groupBy.mockResolvedValue([]);
  });

  test('does not include blocked users in the friends list', async () => {
    prisma.userBlock.findMany.mockResolvedValue([
      { blockerId: 'blocked-user', blockedId: 'viewer' },
    ]);
    prisma.friend.findMany.mockResolvedValue([
      {
        fromUserId: 'viewer',
        toUserId: 'blocked-user',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        fromUser: { id: 'viewer' },
        toUser: { id: 'blocked-user', username: 'Blocked user' },
      },
    ]);

    const response = { json: jest.fn() };
    await getHandler('/')(
      { user: { id: 'viewer' } },
      response,
      jest.fn(),
    );

    expect(response.json).toHaveBeenCalledWith({ success: true, friends: [] });
    expect(prisma.roomMember.groupBy).toHaveBeenCalledWith({
      by: ['userId'],
      where: { userId: { in: [] } },
      _sum: { points: true },
    });
  });

  test('does not return profile details for a blocked user', async () => {
    prisma.userBlock.findFirst.mockResolvedValue({ id: 'block-1' });
    const response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };

    await getHandler('/:friendId/profile')(
      { user: { id: 'viewer' }, params: { friendId: 'blocked-user' } },
      response,
      jest.fn(),
    );

    expect(prisma.friend.findFirst).not.toHaveBeenCalled();
    expect(response.status).toHaveBeenCalledWith(404);
    expect(response.json).toHaveBeenCalledWith({
      success: false,
      message: 'Not friends with this user',
    });
  });

  test('reports blocked users as offline without exposing relationship state', async () => {
    prisma.userBlock.findFirst.mockResolvedValue({ id: 'block-1' });
    const response = { json: jest.fn() };

    await getHandler('/status/:friendId')(
      { user: { id: 'viewer' }, params: { friendId: 'blocked-user' } },
      response,
    );

    expect(prisma.friend.findFirst).not.toHaveBeenCalled();
    expect(response.json).toHaveBeenCalledWith({
      success: true,
      isOnline: false,
      message: 'Not friends',
    });
  });

  test.each([
    ['/requests', 'blocked-user'],
    ['/requests/sent', 'blocked-user'],
  ])('hides blocked users from %s', async (path, blockedUserId) => {
    prisma.userBlock.findMany.mockResolvedValue([
      { blockerId: 'viewer', blockedId: blockedUserId },
    ]);
    prisma.friend.findMany.mockResolvedValue([
      {
        id: 'request-1',
        fromUserId: path === '/requests' ? blockedUserId : 'viewer',
        toUserId: path === '/requests' ? 'viewer' : blockedUserId,
        fromUser: { id: 'blocked-user', username: 'Blocked user', email: 'hidden@example.com' },
        toUser: { id: 'blocked-user', username: 'Blocked user', email: 'hidden@example.com' },
      },
    ]);
    const response = { json: jest.fn() };

    await getHandler(path)(
      { user: { id: 'viewer' } },
      response,
      jest.fn(),
    );

    expect(response.json).toHaveBeenCalledWith({ success: true, requests: [] });
  });
});
