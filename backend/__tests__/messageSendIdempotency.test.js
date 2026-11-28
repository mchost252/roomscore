jest.mock('../config/database', () => ({
  prisma: {
    directMessage: {
      findUnique: jest.fn(),
      count: jest.fn(),
      create: jest.fn(),
    },
    chatMessage: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
    },
    user: { findUnique: jest.fn() },
    friend: {
      findFirst: jest.fn(),
      count: jest.fn(),
      update: jest.fn(),
      create: jest.fn(),
    },
    conversationPreference: {
      findUnique: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
    },
    $transaction: jest.fn(),
  },
}));

jest.mock('../middleware/auth', () => {
  const protect = (req, _res, next) => {
    req.user = { id: 'sender-1', username: 'Sender' };
    next();
  };
  return {
    protect,
    isRoomOwner: protect,
    isRoomAdmin: protect,
    isRoomMember: (req, _res, next) => {
      req.room = {
        id: 'room-1',
        ownerId: 'sender-1',
        chatRetentionDays: 3,
        members: [{ userId: 'sender-1', status: 'active', role: 'member' }],
      };
      next();
    },
    getActiveRoomMemberIds: jest.fn(() => ['sender-1']),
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

jest.mock('../utils/blocking', () => ({
  isBlocked: jest.fn().mockResolvedValue(false),
  blockedResponse: jest.fn(),
}));
jest.mock('../services/notificationService', () => ({
  createNotification: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../services/pushNotificationService', () => ({
  notifyFriendAccepted: jest.fn().mockResolvedValue(undefined),
  notifyDirectMessage: jest.fn().mockResolvedValue(undefined),
  notifyNewChat: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../services/trophyService', () => ({
  evaluateAndUnlock: jest.fn().mockResolvedValue(null),
}));
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const express = require('express');
const request = require('supertest');
const { prisma } = require('../config/database');
const NotificationService = require('../services/notificationService');
const PushNotificationService = require('../services/pushNotificationService');
const { getActiveRoomMemberIds } = require('../middleware/auth');
const directMessagesRouter = require('../routes/directMessages');
const roomsRouter = require('../routes/rooms');

function createApp() {
  const app = express();
  app.use(express.json());
  const socketRoom = { to: jest.fn(), emit: jest.fn() };
  socketRoom.to.mockReturnValue(socketRoom);
  app.set('io', { to: jest.fn(() => socketRoom), isUserOnline: () => true });
  app.set('testSocketRoom', socketRoom);
  app.use('/api/direct-messages', directMessagesRouter);
  app.use('/api/rooms', roomsRouter);
  return app;
}

describe('message send idempotency', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getActiveRoomMemberIds.mockReturnValue(['sender-1']);
  });

  test('returns the existing direct message for a repeated client message id', async () => {
    prisma.directMessage.findUnique.mockResolvedValue({
      id: 'dm-server-1',
      content: 'hello',
      fromUserId: 'sender-1',
      toUserId: 'friend-1',
      fromUser: { id: 'sender-1', username: 'Sender' },
      toUser: { id: 'friend-1', username: 'Friend' },
      replyToId: null,
      replyToText: null,
    });

    const response = await request(createApp())
      .post('/api/direct-messages/friend-1')
      .send({ message: 'hello', clientMessageId: 'local-message-1' });

    expect(response.status).toBe(200);
    expect(response.body.message.id).toBe('dm-server-1');
    expect(prisma.directMessage.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        fromUserId_clientMessageId: {
          fromUserId: 'sender-1',
          clientMessageId: 'local-message-1',
        },
      },
    }));
    expect(prisma.directMessage.create).not.toHaveBeenCalled();
  });

  test('rejects a sender idempotency key reused for another recipient', async () => {
    prisma.directMessage.findUnique.mockResolvedValue({
      id: 'dm-for-other-recipient',
      content: 'private message',
      fromUserId: 'sender-1',
      toUserId: 'other-recipient',
      fromUser: { id: 'sender-1', username: 'Sender' },
      toUser: { id: 'other-recipient', username: 'Other' },
      replyToId: null,
      replyToText: null,
    });

    const response = await request(createApp())
      .post('/api/direct-messages/friend-1')
      .send({ message: 'hello', clientMessageId: 'reused-key' });

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    expect(response.body).not.toHaveProperty('message.id');
    expect(prisma.directMessage.create).not.toHaveBeenCalled();
  });

  test('recovers a concurrent direct-message insert after the unique constraint rejects it', async () => {
    const existing = {
      id: 'dm-server-2',
      content: 'hello',
      fromUserId: 'sender-1',
      toUserId: 'friend-1',
      fromUser: { id: 'sender-1', username: 'Sender' },
      toUser: { id: 'friend-1', username: 'Friend' },
      replyToId: null,
      replyToText: null,
    };
    prisma.directMessage.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(existing);
    prisma.directMessage.create.mockRejectedValue(Object.assign(new Error('unique conflict'), { code: 'P2002' }));
    prisma.user.findUnique.mockResolvedValue({ id: 'friend-1', username: 'Friend' });
    prisma.friend.findFirst.mockResolvedValue({ status: 'accepted' });

    const response = await request(createApp())
      .post('/api/direct-messages/friend-1')
      .send({ message: 'hello', clientMessageId: 'local-message-race' });

    expect(response.status).toBe(200);
    expect(response.body.message.id).toBe('dm-server-2');
    expect(prisma.directMessage.create).toHaveBeenCalledTimes(1);
    expect(prisma.directMessage.findUnique).toHaveBeenCalledTimes(2);
  });

  test('allows only one concurrent introductory message while a request is pending', async () => {
    let introClaimed = false;
    const now = new Date();
    const transaction = {
      friend: {
        updateMany: jest.fn(async () => {
          if (introClaimed) return { count: 0 };
          introClaimed = true;
          return { count: 1 };
        }),
      },
      directMessage: {
        create: jest.fn(async ({ data }) => ({
          ...data,
          id: 'intro-message-1',
          createdAt: now,
          fromUser: { id: 'sender-1', username: 'Sender' },
          toUser: { id: 'friend-1', username: 'Friend' },
        })),
      },
    };
    prisma.$transaction.mockImplementation(callback => callback(transaction));
    prisma.directMessage.findUnique.mockResolvedValue(null);
    prisma.directMessage.count.mockResolvedValue(0);
    prisma.friend.findFirst.mockResolvedValue({
      id: 'request-1',
      fromUserId: 'sender-1',
      toUserId: 'friend-1',
      status: 'pending',
      createdAt: now,
    });
    prisma.friend.count.mockResolvedValue(0);
    prisma.user.findUnique.mockResolvedValue({ id: 'friend-1', username: 'Friend' });
    prisma.conversationPreference.findUnique.mockResolvedValue(null);

    const app = createApp();
    const send = clientMessageId => request(app)
      .post('/api/direct-messages/friend-1')
      .send({ message: 'hello', clientMessageId });
    const responses = await Promise.all([
      send('intro-message-a'),
      send('intro-message-b'),
    ]);

    expect(responses.map(response => response.status).sort()).toEqual([200, 403]);
    expect(transaction.friend.updateMany).toHaveBeenCalledTimes(2);
    expect(transaction.directMessage.create).toHaveBeenCalledTimes(1);
    expect(responses.find(response => response.status === 403).body.code).toBe('PENDING_LIMIT');
    expect(app.get('testSocketRoom').emit).toHaveBeenCalledWith(
      'friend:request',
      expect.objectContaining({
        message: 'hello',
        request: expect.objectContaining({ message: 'hello' }),
      }),
    );
  });

  test('rejects a second introductory message when the request already has its first message', async () => {
    const now = new Date();
    prisma.user.findUnique.mockResolvedValue({ id: 'friend-1', username: 'Friend' });
    prisma.friend.findFirst.mockResolvedValue({
      id: 'request-with-intro',
      fromUserId: 'sender-1',
      toUserId: 'friend-1',
      status: 'pending',
      createdAt: now,
      firstMessageSentAt: now,
      message: 'First message',
    });

    const response = await request(createApp())
      .post('/api/direct-messages/friend-1')
      .send({ message: 'Another message', clientMessageId: 'second-intro' });

    expect(response.status).toBe(403);
    expect(response.body.code).toBe('PENDING_LIMIT');
    expect(prisma.directMessage.count).not.toHaveBeenCalled();
    expect(prisma.directMessage.create).not.toHaveBeenCalled();
  });

  test('requires explicit acceptance before the recipient can send a DM', async () => {
    const now = new Date();
    const pendingRequest = {
      id: 'request-1',
      fromUserId: 'friend-1',
      toUserId: 'sender-1',
      status: 'pending',
      createdAt: now,
    };
    prisma.user.findUnique.mockResolvedValue({ id: 'friend-1', username: 'Friend' });
    prisma.friend.findFirst.mockResolvedValue(pendingRequest);

    const response = await request(createApp())
      .post('/api/direct-messages/friend-1')
      .send({ message: 'hello' });

    expect(response.status).toBe(403);
    expect(response.body.code).toBe('WAITING_FOR_YOU_TO_ACCEPT');
    expect(prisma.friend.update).not.toHaveBeenCalled();
    expect(prisma.directMessage.create).not.toHaveBeenCalled();
    expect(NotificationService.createNotification).not.toHaveBeenCalled();
    expect(PushNotificationService.notifyFriendAccepted).not.toHaveBeenCalled();
  });

  test('returns the existing room message for a repeated client message id', async () => {
    prisma.chatMessage.findUnique.mockResolvedValue({
      id: 'room-server-1',
      roomId: 'room-1',
      userId: 'sender-1',
      content: 'hello room',
      type: 'user',
      createdAt: new Date(),
      user: { id: 'sender-1', username: 'Sender', avatar: null },
      replyToId: null,
      replyToText: null,
    });

    const response = await request(createApp())
      .post('/api/rooms/room-1/chat')
      .send({ message: 'hello room', clientMessageId: 'local-room-1' });

    expect(response.status).toBe(200);
    expect(response.body.message.id).toBe('room-server-1');
    expect(prisma.chatMessage.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        roomId_userId_clientMessageId: {
          roomId: 'room-1',
          userId: 'sender-1',
          clientMessageId: 'local-room-1',
        },
      },
    }));
    expect(prisma.chatMessage.create).not.toHaveBeenCalled();
  });

  test('recovers a concurrent room-message insert after the unique constraint rejects it', async () => {
    const existing = {
      id: 'room-server-2',
      roomId: 'room-1',
      userId: 'sender-1',
      content: 'hello room',
      type: 'user',
      createdAt: new Date(),
      user: { id: 'sender-1', username: 'Sender', avatar: null },
      replyToId: null,
      replyToText: null,
    };
    prisma.chatMessage.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(existing);
    prisma.chatMessage.create.mockRejectedValue(Object.assign(new Error('unique conflict'), { code: 'P2002' }));

    const response = await request(createApp())
      .post('/api/rooms/room-1/chat')
      .send({ message: 'hello room', clientMessageId: 'local-room-race' });

    expect(response.status).toBe(200);
    expect(response.body.message.id).toBe('room-server-2');
    expect(prisma.chatMessage.create).toHaveBeenCalledTimes(1);
    expect(prisma.chatMessage.findUnique).toHaveBeenCalledTimes(2);
  });

  test('derives room reply previews from the retained parent and caps expiry at that parent', async () => {
    const parentExpiry = new Date(Date.now() + 60 * 60 * 1000);
    prisma.chatMessage.findFirst.mockResolvedValue({
      content: 'trusted parent text',
      mediaType: null,
      mediaName: null,
      createdAt: new Date(),
      expiresAt: parentExpiry,
    });
    prisma.chatMessage.create.mockImplementation(({ data }) => Promise.resolve({
      ...data,
      id: 'reply-1',
      createdAt: data.createdAt,
      user: { id: 'sender-1', username: 'Sender', avatar: null },
    }));

    const response = await request(createApp())
      .post('/api/rooms/room-1/chat')
      .send({
        message: 'reply',
        replyToId: 'parent-1',
        replyToText: 'forged quoted text',
      });

    expect(response.status).toBe(201);
    expect(prisma.chatMessage.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        replyToText: 'trusted parent text',
        expiresAt: parentExpiry,
      }),
    }));
  });

  test('recovers when concurrent first contact already created the pending friendship', async () => {
    const now = new Date();
    const friendship = {
      id: 'request-race',
      fromUserId: 'sender-1',
      toUserId: 'friend-1',
      status: 'pending',
      source: 'message',
      message: null,
      firstMessageSentAt: null,
      createdAt: now,
    };
    prisma.friend.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(friendship);
    prisma.friend.create.mockRejectedValue(Object.assign(new Error('friendship exists'), { code: 'P2002' }));
    prisma.directMessage.count.mockResolvedValue(0);
    prisma.user.findUnique.mockResolvedValue({ id: 'friend-1', username: 'Friend' });
    const transaction = {
      friend: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      directMessage: {
        create: jest.fn(async ({ data }) => ({
          ...data,
          id: 'intro-after-race',
          createdAt: now,
          fromUser: { id: 'sender-1', username: 'Sender' },
          toUser: { id: 'friend-1', username: 'Friend' },
        })),
      },
    };
    prisma.$transaction.mockImplementation(callback => callback(transaction));

    const response = await request(createApp())
      .post('/api/direct-messages/friend-1')
      .send({ message: 'hello', clientMessageId: 'first-contact-race' });

    expect(response.status).toBe(200);
    expect(response.body.message.id).toBe('intro-after-race');
    expect(transaction.directMessage.create).toHaveBeenCalledTimes(1);
  });

  test('uses the same privacy-preserving forward contract for room destinations', async () => {
    const payload = { taskId: 'task-1', title: 'Ship beta' };
    const linkPreview = { url: 'https://example.com', title: 'Example' };
    prisma.chatMessage.findUnique.mockResolvedValue(null);
    prisma.directMessage.findUnique.mockResolvedValue({
      content: '',
      mediaUrl: null,
      mediaType: null,
      mediaName: null,
      mediaSize: null,
      fromUserId: 'sender-1',
      toUserId: 'source-recipient',
      kind: 'task',
      payload,
      linkPreview,
      habitShare: null,
      forwardCount: 4,
      deletedFor: null,
      status: 'seen',
    });
    prisma.chatMessage.create.mockImplementation(({ data }) => Promise.resolve({
      ...data,
      id: 'room-forward-1',
      user: { id: 'sender-1', username: 'Sender', displayName: null, avatar: null },
    }));

    const response = await request(createApp())
      .post('/api/rooms/room-1/chat')
      .send({ forwardId: 'own-dm-message' });

    expect(response.status).toBe(201);
    const createData = prisma.chatMessage.create.mock.calls[0][0].data;
    expect(createData).toEqual(expect.objectContaining({
      roomId: 'room-1',
      userId: 'sender-1',
      content: '',
      kind: 'task',
      payload,
      linkPreview,
      forwarded: true,
      forwardCount: 5,
    }));
    expect(createData).not.toHaveProperty('sourceMessageId');
    expect(createData).not.toHaveProperty('sourceSenderId');
  });

  test('does not forward an unavailable DM into a room', async () => {
    prisma.chatMessage.findUnique.mockResolvedValue(null);
    prisma.directMessage.findUnique.mockResolvedValue({
      content: 'Not sent yet',
      mediaUrl: null,
      mediaType: null,
      mediaName: null,
      mediaSize: null,
      fromUserId: 'sender-1',
      toUserId: 'source-recipient',
      kind: 'text',
      payload: null,
      linkPreview: null,
      habitShare: null,
      forwardCount: 0,
      deletedFor: null,
      status: 'scheduled',
    });

    const response = await request(createApp())
      .post('/api/rooms/room-1/chat')
      .send({ forwardId: 'scheduled-message' });

    expect(response.status).toBe(404);
    expect(prisma.chatMessage.create).not.toHaveBeenCalled();
  });

  test('fans room messages out to user channels and persists notifications for online members', async () => {
    getActiveRoomMemberIds.mockReturnValue(['sender-1', 'member-1']);
    prisma.chatMessage.create.mockImplementation(({ data }) => Promise.resolve({
      ...data,
      id: 'room-message-1',
      user: { id: 'sender-1', username: 'Sender', displayName: null, avatar: null },
    }));
    const app = createApp();

    const response = await request(app)
      .post('/api/rooms/room-1/chat')
      .send({ message: 'Hello room' });
    await new Promise(resolve => setImmediate(resolve));

    expect(response.status).toBe(201);
    expect(app.get('io').to).toHaveBeenCalledWith([
      'room-1',
      'user:sender-1',
      'user:member-1',
    ]);
    expect(NotificationService.createNotification).toHaveBeenCalledWith(expect.objectContaining({
      recipientId: 'member-1',
      type: 'room_chat_message',
      entityId: 'room-message-1',
    }));
    expect(PushNotificationService.notifyNewChat).not.toHaveBeenCalled();
  });
});
