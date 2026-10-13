jest.mock('../config/database', () => ({
  prisma: {
    room: { findUnique: jest.fn() },
    roomMember: { findFirst: jest.fn() },
    chatMessage: { findMany: jest.fn() },
    userBlock: { findFirst: jest.fn(), findMany: jest.fn() },
    directMessage: { findMany: jest.fn(), updateMany: jest.fn() },
    friend: { findMany: jest.fn() },
  },
}));

jest.mock('../utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));

jest.mock('../services/notificationService', () => ({}));
jest.mock('../services/pushNotificationService', () => ({}));

const { prisma } = require('../config/database');
const registerSocketHandlers = require('../socket/socketHandler');

function createSocket(userId = 'user-1') {
  const handlers = new Map();
  const joinedRooms = new Set();
  const rooms = new Set();
  const socket = {
    id: `socket-${userId}`,
    userId,
    username: userId,
    avatar: null,
    rooms,
    on: jest.fn((event, handler) => handlers.set(event, handler)),
    emit: jest.fn(),
    join: jest.fn((roomId) => {
      joinedRooms.add(roomId);
      rooms.add(roomId);
    }),
    leave: jest.fn((roomId) => {
      joinedRooms.delete(roomId);
      rooms.delete(roomId);
    }),
    to: jest.fn(() => ({ emit: jest.fn() })),
  };
  return { socket, handlers, joinedRooms };
}

function connectSocket(socket) {
  let onConnection;
  const emitted = [];
  const io = {
    use: jest.fn(),
    on: jest.fn((event, handler) => {
      if (event === 'connection') onConnection = handler;
    }),
    in: jest.fn((roomName) => ({
      socketsLeave: jest.fn((roomId) => {
        if (roomName === `user:${socket.userId}`) socket.leave(roomId);
      }),
    })),
    to: jest.fn((room) => ({
      emit: jest.fn((event, payload) => emitted.push({ room, event, payload })),
    })),
  };
  registerSocketHandlers(io);
  onConnection(socket);
  return { io, emitted };
}

describe('socket room joins', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prisma.friend.findMany.mockResolvedValue([]);
    prisma.userBlock.findMany.mockResolvedValue([]);
  });

  test.each(['join_room', 'room:join'])('%s rejects non-members', async (event) => {
    prisma.room.findUnique.mockResolvedValue({ ownerId: 'owner-1' });
    prisma.roomMember.findFirst.mockResolvedValue(null);
    const { socket, handlers, joinedRooms } = createSocket();
    connectSocket(socket);

    await handlers.get(event)('private-room');

    expect(joinedRooms.has('private-room')).toBe(false);
    expect(socket.emit).not.toHaveBeenCalledWith(
      'room:online_users',
      expect.objectContaining({ roomId: 'private-room' }),
    );
  });

  test.each(['join_room', 'room:join'])('%s permits active members', async (event) => {
    prisma.room.findUnique.mockResolvedValue({ ownerId: 'owner-1' });
    prisma.roomMember.findFirst.mockResolvedValue({ id: 'membership-1' });
    const { socket, handlers, joinedRooms } = createSocket();
    connectSocket(socket);

    await handlers.get(event)('member-room');

    expect(joinedRooms.has('member-room')).toBe(true);
    expect(socket.emit).toHaveBeenCalledWith(
      'room:online_users',
      expect.objectContaining({ roomId: 'member-room', users: ['user-1'] }),
    );
  });

  test('revokes room-channel access and presence after membership removal', async () => {
    prisma.room.findUnique.mockResolvedValue({ ownerId: 'owner-1' });
    prisma.roomMember.findFirst.mockResolvedValue({ id: 'membership-1' });
    const { socket, handlers } = createSocket();
    const { io, emitted } = connectSocket(socket);

    await handlers.get('room:join')('private-room');
    expect(socket.rooms.has('private-room')).toBe(true);

    await io.revokeRoomAccess('private-room', socket.userId);

    expect(socket.rooms.has('private-room')).toBe(false);
    expect(emitted).toContainEqual({
      room: 'private-room',
      event: 'user:offline',
      payload: { userId: socket.userId },
    });
    const callback = jest.fn();
    await handlers.get('room:getOnlineUsers')('private-room', callback);
    expect(callback).toHaveBeenCalledWith({
      success: false,
      message: 'Room access denied',
    });
  });

  test('does not broadcast room typing for a socket that has not joined the room', () => {
    const { socket, handlers } = createSocket();
    connectSocket(socket);

    handlers.get('chat:typing')({ roomId: 'private-room', isTyping: true });

    expect(socket.to).not.toHaveBeenCalled();
  });

  test('broadcasts room typing only for a joined room and valid state', () => {
    const { socket, handlers } = createSocket();
    connectSocket(socket);
    socket.rooms.add('member-room');

    handlers.get('chat:typing')({ roomId: 'member-room', isTyping: true });

    expect(socket.to).toHaveBeenCalledWith('member-room');
  });

  test('denies room presence lookups unless the socket joined the room', async () => {
    const { socket, handlers } = createSocket();
    connectSocket(socket);
    const callback = jest.fn();

    await handlers.get('room:getOnlineUsers')('private-room', callback);

    expect(prisma.room.findUnique).not.toHaveBeenCalled();
    expect(callback).toHaveBeenCalledWith({
      success: false,
      message: 'Room access denied',
    });
  });

  test('checks current membership before returning room presence', async () => {
    prisma.room.findUnique.mockResolvedValue({ ownerId: 'owner-1' });
    prisma.roomMember.findFirst.mockResolvedValue({ id: 'membership-1' });
    const { socket, handlers } = createSocket();
    connectSocket(socket);
    socket.rooms.add('member-room');
    const callback = jest.fn();

    await handlers.get('room:getOnlineUsers')('member-room', callback);

    expect(prisma.roomMember.findFirst).toHaveBeenCalledWith({
      where: { roomId: 'member-room', userId: 'user-1', status: 'active' },
      select: { id: true },
    });
    expect(callback).toHaveBeenCalledWith({
      success: true,
      roomId: 'member-room',
      users: ['user-1'],
    });
  });

  test('does not broadcast message acknowledgements outside a joined room', async () => {
    const { socket, handlers } = createSocket();
    connectSocket(socket);
    const broadcast = jest.fn();
    socket.to.mockReturnValue({ emit: broadcast });

    await handlers.get('message:ack')({
      messageId: 'message-1',
      roomId: 'private-room',
      status: 'delivered',
    });

    expect(prisma.room.findUnique).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
  });

  test('does not acknowledge room messages after membership has been revoked', async () => {
    prisma.room.findUnique.mockResolvedValue({ ownerId: 'owner-1' });
    prisma.roomMember.findFirst.mockResolvedValue(null);
    const { socket, handlers } = createSocket();
    connectSocket(socket);
    socket.rooms.add('member-room');
    const broadcast = jest.fn();
    socket.to.mockReturnValue({ emit: broadcast });

    await handlers.get('message:ack')({
      messageId: 'message-1',
      roomId: 'member-room',
      status: 'read',
    });

    expect(prisma.chatMessage.findMany).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
  });

  test('broadcasts acknowledgements only for valid messages in an authorized room', async () => {
    prisma.room.findUnique.mockResolvedValue({ ownerId: 'owner-1' });
    prisma.roomMember.findFirst.mockResolvedValue({ id: 'membership-1' });
    prisma.chatMessage.findMany.mockResolvedValue([
      { id: 'message-1', userId: 'sender-1' },
      { id: 'own-message', userId: 'user-1' },
    ]);
    const { socket, handlers } = createSocket();
    connectSocket(socket);
    socket.rooms.add('member-room');
    const broadcast = jest.fn();
    socket.to.mockReturnValue({ emit: broadcast });

    await handlers.get('message:batch_ack')({
      messageIds: ['message-1', 'own-message', 'not-in-room'],
      roomId: 'member-room',
      status: 'delivered',
    });

    expect(prisma.chatMessage.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['message-1', 'own-message', 'not-in-room'] }, roomId: 'member-room' },
      select: { id: true, userId: true },
    });
    expect(broadcast).toHaveBeenCalledWith('message:batch_status', {
      messageIds: ['message-1'],
      userId: 'user-1',
      status: 'delivered',
    });
  });

  test('persists DM delivery only for messages addressed to the authenticated recipient', async () => {
    prisma.userBlock.findFirst.mockResolvedValue(null);
    prisma.directMessage.findMany.mockResolvedValue([{ id: 'message-1' }]);
    prisma.directMessage.updateMany.mockResolvedValue({ count: 1 });
    const { socket, handlers } = createSocket();
    connectSocket(socket);
    const broadcast = jest.fn();
    socket.to.mockReturnValue({ emit: broadcast });

    await handlers.get('dm:confirm_delivery')({
      senderId: 'sender-1',
      messageIds: ['message-1'],
    });

    expect(prisma.directMessage.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['message-1'] },
        fromUserId: 'sender-1',
        toUserId: 'user-1',
        read: false,
        deliveredAt: null,
      },
      select: { id: true },
    });
    expect(prisma.directMessage.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['message-1'] },
        fromUserId: 'sender-1',
        toUserId: 'user-1',
        read: false,
        deliveredAt: null,
      },
      data: { deliveredAt: expect.any(Date) },
    });
    expect(broadcast).toHaveBeenCalledWith(
      'dm:delivered',
      expect.objectContaining({
        messageIds: ['message-1'],
        deliveredAt: expect.any(String),
      }),
    );
  });

  test('does not emit DM read receipts when the sender has no unread messages for this user', async () => {
    prisma.friend.findMany.mockResolvedValue([
      { fromUserId: 'sender-1', status: 'accepted' },
    ]);
    prisma.userBlock.findFirst.mockResolvedValue(null);
    prisma.directMessage.updateMany.mockResolvedValue({ count: 0 });
    const { socket, handlers } = createSocket();
    connectSocket(socket);
    const broadcast = jest.fn();
    socket.to.mockReturnValue({ emit: broadcast });

    await handlers.get('dm:read')({ senderId: 'sender-1', messageIds: ['unknown-message'] });

    expect(prisma.directMessage.updateMany).toHaveBeenCalledWith({
      where: { fromUserId: 'sender-1', toUserId: 'user-1', read: false },
      data: { read: true },
    });
    expect(broadcast).not.toHaveBeenCalled();
  });

  test('emits DM read receipts only after unread messages are persisted as read', async () => {
    prisma.friend.findMany.mockResolvedValue([
      { fromUserId: 'sender-1', status: 'accepted' },
    ]);
    prisma.userBlock.findFirst.mockResolvedValue(null);
    prisma.directMessage.updateMany.mockResolvedValue({ count: 1 });
    const { socket, handlers } = createSocket();
    connectSocket(socket);
    const broadcast = jest.fn();
    socket.to.mockReturnValue({ emit: broadcast });

    await handlers.get('dm:read')({ senderId: 'sender-1', messageIds: ['message-1'] });

    expect(broadcast).toHaveBeenCalledWith(
      'dm:read',
      expect.objectContaining({ readBy: 'user-1', readAt: expect.any(String) }),
    );
  });

  test('does not mark messages read for a user outside the conversation', async () => {
    prisma.friend.findMany.mockResolvedValue([]);
    prisma.userBlock.findFirst.mockResolvedValue(null);
    const { socket, handlers } = createSocket();
    connectSocket(socket);
    const broadcast = jest.fn();
    socket.to.mockReturnValue({ emit: broadcast });

    await handlers.get('dm:read')({ senderId: 'unrelated-user' });

    expect(prisma.directMessage.updateMany).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
  });

  test('does not return status or subscribe to an unrelated user', async () => {
    prisma.friend.findMany.mockResolvedValue([]);
    prisma.userBlock.findFirst.mockResolvedValue(null);
    const { socket, handlers } = createSocket();
    connectSocket(socket);

    await handlers.get('user:checkStatus')('unrelated-user');
    await handlers.get('dm:subscribe')('unrelated-user');

    expect(socket.emit).not.toHaveBeenCalledWith(
      'user:status',
      expect.objectContaining({ userId: 'unrelated-user' }),
    );
  });

  test('returns presence only for an accepted, unblocked friend', async () => {
    prisma.friend.findMany.mockResolvedValue([
      { fromUserId: 'user-1', status: 'accepted' },
    ]);
    prisma.userBlock.findFirst.mockResolvedValue(null);
    const { socket, handlers } = createSocket();
    connectSocket(socket);

    await handlers.get('user:checkStatus')('friend-1');
    await handlers.get('dm:subscribe')('friend-1');

    expect(socket.emit).toHaveBeenCalledWith(
      'user:status',
      expect.objectContaining({ userId: 'friend-1', isOnline: false }),
    );
  });

  test('does not disclose presence when either user has blocked the other', async () => {
    prisma.friend.findMany.mockResolvedValue([
      { fromUserId: 'user-1', status: 'accepted' },
    ]);
    prisma.userBlock.findFirst.mockResolvedValue({ id: 'block-1' });
    const { socket, handlers } = createSocket();
    connectSocket(socket);

    await handlers.get('user:checkStatus')('friend-1');
    await handlers.get('dm:subscribe')('friend-1');

    expect(socket.emit).not.toHaveBeenCalledWith(
      'user:status',
      expect.objectContaining({ userId: 'friend-1' }),
    );
  });

  test.each(['friendship removal', 'blocking'])(
    'revokes stale DM presence subscriptions after %s',
    async (revocation) => {
      prisma.friend.findMany.mockResolvedValue([
        { fromUserId: 'subscriber-1', toUserId: 'target-1', status: 'accepted' },
      ]);
      prisma.userBlock.findFirst.mockResolvedValue(null);

      const subscriber = createSocket('subscriber-1');
      const { handlers } = subscriber;
      connectSocket(subscriber.socket);
      await handlers.get('dm:subscribe')('target-1');

      const target = createSocket('target-1');
      const { emitted } = connectSocket(target.socket);
      await new Promise((resolve) => setImmediate(resolve));
      expect(emitted).toContainEqual({
        room: 'user:subscriber-1',
        event: 'user:status',
        payload: { userId: 'target-1', isOnline: true },
      });

      if (revocation === 'friendship removal') {
        prisma.friend.findMany.mockResolvedValue([]);
      } else {
        prisma.userBlock.findMany.mockResolvedValue([
          { blockerId: 'target-1', blockedId: 'subscriber-1' },
        ]);
      }
      await target.handlers.get('disconnect')();

      expect(emitted).not.toContainEqual({
        room: 'user:subscriber-1',
        event: 'user:status',
        payload: { userId: 'target-1', isOnline: false },
      });
    },
  );

  test('rejects DM typing outside an allowed, unblocked conversation', async () => {
    prisma.friend.findMany.mockResolvedValue([]);
    prisma.userBlock.findFirst.mockResolvedValue(null);
    const { socket, handlers } = createSocket();
    connectSocket(socket);
    const broadcast = jest.fn();
    socket.to.mockReturnValue({ emit: broadcast });

    await handlers.get('dm:typing')({ recipientId: 'unrelated-user', isTyping: true });
    expect(broadcast).not.toHaveBeenCalled();

    prisma.friend.findMany.mockResolvedValue([
      { fromUserId: 'user-1', status: 'pending' },
    ]);
    await handlers.get('dm:typing')({ recipientId: 'request-recipient', isTyping: true });

    expect(broadcast).toHaveBeenCalledWith(
      'dm:typing',
      expect.objectContaining({ userId: 'user-1', isTyping: true }),
    );
  });
});
