jest.mock('../config/database', () => ({
  prisma: {
    user: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
    },
    userBlock: {
      findMany: jest.fn(),
    },
    friend: {
      findMany: jest.fn(),
    },
  },
}));

jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const { prisma } = require('../config/database');
const usersRouter = require('../routes/users');

function getSearchHandler() {
  const layer = usersRouter.stack.find(entry =>
    entry.route?.path === '/search' && entry.route.methods.get,
  );
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

describe('user search relationship state', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prisma.userBlock.findMany.mockResolvedValue([]);
  });

  test('returns only public profile fields and the incoming request state', async () => {
    prisma.user.findMany
      .mockResolvedValueOnce([{ id: 'alice-id', username: 'alice', displayName: 'Alice' }])
      .mockResolvedValueOnce([]);
    prisma.friend.findMany.mockResolvedValue([{
      id: 'request-1',
      fromUserId: 'alice-id',
      toUserId: 'viewer-id',
      status: 'pending',
      ignoredUntil: null,
    }]);
    const response = { json: jest.fn() };

    await getSearchHandler()(
      { query: { q: 'ali' }, user: { id: 'viewer-id' } },
      response,
      jest.fn(),
    );

    expect(response.json).toHaveBeenCalledWith({
      success: true,
      users: [{
        id: 'alice-id',
        _id: 'alice-id',
        username: 'alice',
        displayName: 'Alice',
        requestStatus: 'pending_received',
        requestId: 'request-1',
      }],
    });
  });

  test('keeps an ignored request in the sender-facing pending state during cooldown', async () => {
    prisma.user.findMany
      .mockResolvedValueOnce([{ id: 'alice-id', username: 'alice', displayName: 'Alice' }])
      .mockResolvedValueOnce([]);
    prisma.friend.findMany.mockResolvedValue([{
      id: 'request-1',
      fromUserId: 'viewer-id',
      toUserId: 'alice-id',
      status: 'ignored',
      ignoredUntil: new Date(Date.now() + 60_000),
    }]);
    const response = { json: jest.fn() };

    await getSearchHandler()(
      { query: { q: 'ali' }, user: { id: 'viewer-id' } },
      response,
      jest.fn(),
    );

    expect(response.json.mock.calls[0][0].users[0]).toMatchObject({
      requestStatus: 'pending_sent',
      requestId: 'request-1',
    });
  });
});
