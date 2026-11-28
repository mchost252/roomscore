jest.mock('../config/database', () => ({
  prisma: {
    friend: {
      findUnique: jest.fn(),
      delete: jest.fn(),
    },
    notification: {
      deleteMany: jest.fn(),
    },
  },
}));

jest.mock('../services/notificationService', () => ({}));
jest.mock('../services/pushNotificationService', () => ({}));
jest.mock('../services/trophyService', () => ({ evaluateAndUnlock: jest.fn() }));
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const { prisma } = require('../config/database');
const friendsRouter = require('../routes/friends');

function getWithdrawHandler() {
  const layer = friendsRouter.stack.find(entry =>
    entry.route?.path === '/requests/:requestId' && entry.route.methods.delete,
  );
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

function createResponse() {
  return {
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
  };
}

describe('friend request withdrawal', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('withdraws only the caller’s pending request and notifies the recipient', async () => {
    prisma.friend.findUnique.mockResolvedValue({
      id: 'request-1',
      fromUserId: 'sender-1',
      toUserId: 'recipient-1',
      status: 'pending',
    });
    const emit = jest.fn();
    const response = createResponse();

    await getWithdrawHandler()({
      user: { id: 'sender-1' },
      params: { requestId: 'request-1' },
      app: { get: () => ({ to: () => ({ emit }) }) },
    }, response, jest.fn());

    expect(prisma.friend.delete).toHaveBeenCalledWith({ where: { id: 'request-1' } });
    expect(prisma.notification.deleteMany).toHaveBeenCalledWith({
      where: { entityId: 'request-1', type: 'friend_request' },
    });
    expect(emit).toHaveBeenCalledWith('friend:request_cancelled', {
      requestId: 'request-1',
      senderId: 'sender-1',
    });
    expect(response.json).toHaveBeenCalledWith({ success: true, requestId: 'request-1' });
  });

  test('prevents a recipient from withdrawing another user’s request', async () => {
    prisma.friend.findUnique.mockResolvedValue({
      id: 'request-1',
      fromUserId: 'sender-1',
      toUserId: 'recipient-1',
      status: 'pending',
    });
    const response = createResponse();

    await getWithdrawHandler()({
      user: { id: 'recipient-1' },
      params: { requestId: 'request-1' },
      app: { get: jest.fn() },
    }, response, jest.fn());

    expect(response.status).toHaveBeenCalledWith(403);
    expect(prisma.friend.delete).not.toHaveBeenCalled();
    expect(prisma.notification.deleteMany).not.toHaveBeenCalled();
  });
});
