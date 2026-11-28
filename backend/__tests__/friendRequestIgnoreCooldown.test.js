jest.mock('../config/database', () => ({
  prisma: {
    userBlock: { findMany: jest.fn() },
    user: { findMany: jest.fn(), findUnique: jest.fn() },
    friendInvite: { findUnique: jest.fn() },
    friend: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      count: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      create: jest.fn(),
    },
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
  notifyFriendRequest: jest.fn().mockResolvedValue(undefined),
  notifyFriendAccepted: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../services/trophyService', () => ({ evaluateAndUnlock: jest.fn() }));
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const { prisma } = require('../config/database');
const { isBlocked, blockedResponse } = require('../utils/blocking');
const NotificationService = require('../services/notificationService');
const PushNotificationService = require('../services/pushNotificationService');
const friendsRouter = require('../routes/friends');
const usersRouter = require('../routes/users');

function getHandler(router, path, method) {
  const layer = router.stack.find(entry => entry.route?.path === path && entry.route.methods[method]);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

function createResponse() {
  return {
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
  };
}

describe('ignored friend request cooldown', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('does not keep ignored requests in the receiver Requests inbox', async () => {
    const response = createResponse();
    prisma.userBlock.findMany.mockResolvedValue([]);
    prisma.friend.findMany.mockResolvedValue([]);

    await getHandler(friendsRouter, '/requests', 'get')({
      user: { id: 'receiver-1' },
    }, response, jest.fn());

    expect(prisma.friend.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { toUserId: 'receiver-1', status: 'pending' },
    }));
    expect(response.json).toHaveBeenCalledWith({ success: true, requests: [] });
  });

  test('shows an ignored request as pending only to its original sender in search', async () => {
    const response = createResponse();
    const ignoredRequest = {
      id: 'request-1',
      fromUserId: 'sender-1',
      toUserId: 'receiver-1',
      status: 'ignored',
      ignoredUntil: new Date(Date.now() + 24 * 60 * 60 * 1000),
    };
    prisma.userBlock.findMany.mockResolvedValue([]);
    prisma.user.findMany
      .mockResolvedValueOnce([{ id: 'receiver-1', username: 'receiver_name', displayName: 'Receiver' }])
      .mockResolvedValueOnce([{ id: 'receiver-1', username: 'receiver_name', displayName: 'Receiver' }])
      .mockResolvedValueOnce([{ id: 'sender-1', username: 'sender_name', displayName: 'Sender' }])
      .mockResolvedValueOnce([{ id: 'sender-1', username: 'sender_name', displayName: 'Sender' }]);
    prisma.friend.findMany
      .mockResolvedValueOnce([ignoredRequest])
      .mockResolvedValueOnce([ignoredRequest]);

    await getHandler(usersRouter, '/search', 'get')({
      user: { id: 'sender-1' },
      query: { q: 'sen' },
    }, response, jest.fn());
    expect(response.json.mock.calls[0][0].users[0].requestStatus).toBe('pending_sent');

    response.json.mockClear();
    await getHandler(usersRouter, '/search', 'get')({
      user: { id: 'receiver-1' },
      query: { q: 'sen' },
    }, response, jest.fn());
    expect(response.json.mock.calls[0][0].users[0].requestStatus).toBe('none');
  });

  test('allows the ignored-request recipient to initiate a new request in reverse', async () => {
    const existing = {
      id: 'request-1',
      fromUserId: 'sender-1',
      toUserId: 'receiver-1',
      status: 'ignored',
      ignoredUntil: new Date(Date.now() + 24 * 60 * 60 * 1000),
    };
    const reversed = {
      ...existing,
      fromUserId: 'receiver-1',
      toUserId: 'sender-1',
      status: 'pending',
      ignoredUntil: null,
    };
    const response = createResponse();
    const emit = jest.fn();
    prisma.friend.findFirst.mockResolvedValue(existing);
    prisma.friend.count.mockResolvedValue(0);
    prisma.friend.update.mockResolvedValue(reversed);
    prisma.user.findUnique.mockResolvedValue({ id: 'sender-1', username: 'Sender' });

    await getHandler(friendsRouter, '/request', 'post')({
      body: { recipientId: 'sender-1', source: 'search' },
      user: { id: 'receiver-1', username: 'Receiver' },
      app: { get: () => ({ to: () => ({ emit }) }) },
    }, response, jest.fn());

    expect(prisma.friend.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'request-1' },
      data: expect.objectContaining({
        fromUserId: 'receiver-1',
        toUserId: 'sender-1',
        status: 'pending',
        ignoredUntil: null,
      }),
    }));
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({
      success: true,
      friendRequest: expect.objectContaining({ status: 'pending' }),
    }));
  });

  test('attaches the introductory message to an existing friend request only once', async () => {
    const existing = {
      id: 'request-1',
      fromUserId: 'sender-1',
      toUserId: 'receiver-1',
      status: 'pending',
      message: null,
      firstMessageSentAt: null,
    };
    const response = createResponse();
    const emit = jest.fn();
    const io = { to: jest.fn(() => ({ emit })) };
    prisma.user.findUnique.mockResolvedValue({ id: 'receiver-1', username: 'Receiver' });
    prisma.friend.findFirst.mockResolvedValue(existing);
    prisma.friend.updateMany.mockResolvedValue({ count: 1 });

    await getHandler(friendsRouter, '/request', 'post')({
      body: { recipientId: 'receiver-1', message: 'Hello', source: 'message' },
      user: { id: 'sender-1', username: 'Sender' },
      app: { get: () => io },
    }, response, jest.fn());

    expect(prisma.friend.updateMany).toHaveBeenCalledWith({
      where: { id: 'request-1', status: 'pending', firstMessageSentAt: null },
      data: { message: 'Hello', firstMessageSentAt: expect.any(Date) },
    });
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({
      success: true,
      friendRequest: expect.objectContaining({ message: 'Hello' }),
    }));
    expect(emit).toHaveBeenCalledWith('friend:request', expect.objectContaining({
      message: 'Hello',
    }));
    expect(NotificationService.createNotification).not.toHaveBeenCalled();
    expect(PushNotificationService.notifyFriendRequest).not.toHaveBeenCalled();
  });

  test('marks a message-based friend request as having used its introductory message', async () => {
    const requestRow = {
      id: 'request-2',
      fromUserId: 'sender-1',
      toUserId: 'receiver-1',
      status: 'pending',
      message: 'Hello',
      firstMessageSentAt: new Date(),
    };
    const response = createResponse();
    prisma.user.findUnique.mockResolvedValue({ id: 'receiver-1', username: 'Receiver' });
    prisma.friend.findFirst.mockResolvedValue(null);
    prisma.friend.count.mockResolvedValue(0);
    prisma.friend.create.mockResolvedValue(requestRow);

    await getHandler(friendsRouter, '/request', 'post')({
      body: { recipientId: 'receiver-1', message: 'Hello', source: 'message' },
      user: { id: 'sender-1', username: 'Sender' },
      app: { get: () => null },
    }, response, jest.fn());

    expect(prisma.friend.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        message: 'Hello',
        firstMessageSentAt: expect.any(Date),
      }),
    });
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({
      success: true,
      friendRequest: expect.objectContaining({ firstMessageSentAt: expect.any(Date) }),
    }));
  });

  test('does not allow an invite to create a request across a block', async () => {
    prisma.friendInvite.findUnique.mockResolvedValue({
      id: 'invite-1',
      inviterId: 'inviter-1',
      inviter: { id: 'inviter-1', username: 'Inviter', avatar: null },
      status: 'active',
      expiresAt: null,
      maxUses: null,
      uses: 0,
      roomId: null,
    });
    isBlocked.mockResolvedValue(true);
    const response = createResponse();

    await getHandler(friendsRouter, '/accept-invite/:code', 'post')({
      params: { code: 'invite-1' },
      user: { id: 'invitee-1', username: 'Invitee' },
    }, response, jest.fn());

    expect(isBlocked).toHaveBeenCalledWith('invitee-1', 'inviter-1');
    expect(blockedResponse).toHaveBeenCalledWith(response);
    expect(prisma.friend.findFirst).not.toHaveBeenCalled();
    expect(prisma.friend.create).not.toHaveBeenCalled();
  });

  test('enforces the outgoing pending-request cap for invites', async () => {
    isBlocked.mockResolvedValue(false);
    prisma.friendInvite.findUnique.mockResolvedValue({
      id: 'invite-1',
      inviterId: 'inviter-1',
      inviter: { id: 'inviter-1', username: 'Inviter', avatar: null },
      status: 'active',
      expiresAt: null,
      maxUses: null,
      uses: 0,
      roomId: null,
    });
    prisma.friend.findFirst.mockResolvedValue(null);
    prisma.friend.count.mockResolvedValue(20);
    const response = createResponse();

    await getHandler(friendsRouter, '/accept-invite/:code', 'post')({
      params: { code: 'invite-1' },
      user: { id: 'invitee-1', username: 'Invitee' },
    }, response, jest.fn());

    expect(response.status).toHaveBeenCalledWith(429);
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({
      success: false,
      code: 'PENDING_REQUEST_LIMIT',
    }));
    expect(prisma.friend.create).not.toHaveBeenCalled();
  });

  test('mutual requests accept the friendship and notify both users with their friend identity', async () => {
    isBlocked.mockResolvedValue(false);
    const pendingRequest = {
      id: 'request-1',
      fromUserId: 'original-sender',
      toUserId: 'current-sender',
      status: 'pending',
    };
    const acceptedRequest = { ...pendingRequest, status: 'accepted' };
    const response = createResponse();
    const emit = jest.fn();
    const io = { to: jest.fn(() => ({ emit })) };
    prisma.user.findUnique.mockResolvedValue({
      id: 'original-sender',
      username: 'original_user',
    });
    prisma.friend.findFirst.mockResolvedValue(pendingRequest);
    prisma.friend.update.mockResolvedValue(acceptedRequest);

    await getHandler(friendsRouter, '/request', 'post')({
      body: { recipientId: 'original-sender', source: 'room' },
      user: { id: 'current-sender', username: 'current_user' },
      app: { get: () => io },
    }, response, jest.fn());

    expect(NotificationService.createNotification).toHaveBeenCalledWith(expect.objectContaining({
      recipientId: 'original-sender',
      type: 'friend_request_accepted',
      entityId: 'request-1',
      data: { friendId: 'current-sender', senderId: 'current-sender' },
    }));
    expect(PushNotificationService.notifyFriendAccepted).toHaveBeenCalledWith(
      'original-sender',
      'current_user',
      'current-sender',
    );
    expect(emit).toHaveBeenCalledWith('friend:accepted', {
      requestId: 'request-1',
      friend: { _id: 'original-sender', username: 'original_user' },
    });
    expect(emit).toHaveBeenCalledWith('friend:accepted', {
      requestId: 'request-1',
      friend: { _id: 'current-sender', username: 'current_user' },
    });
    expect(response.json).toHaveBeenCalledWith({
      success: true,
      friendRequest: { ...acceptedRequest, _id: 'request-1' },
    });
  });
});
