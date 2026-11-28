const jwt = require('jsonwebtoken');
const { prisma } = require('../config/database');
const { isRoomRecordExpired } = require('../utils/roomRetention');
const logger = require('../utils/logger');
const NotificationService = require('../services/notificationService');
const PushNotificationService = require('../services/pushNotificationService');
const isSQLite = process.env.DATABASE_URL?.includes('sqlite') || process.env.DATABASE_URL?.includes('.db');

function parseReactions(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string') return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// Track online users: Map<userId, Set<socketId>>
const onlineUsers = new Map();

const ACTIVITY_PRESENCE_TTL_MS = 5000;
const activityPresence = new Map();

setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of activityPresence) {
    if (entry.expiresAt > now) continue;
    activityPresence.delete(key);
    entry.emit('stop');
  }
}, 1000).unref();

// Track room presence: Map<roomId, Map<userId, Set<socketId>>>
// This avoids querying database for online status
const roomPresence = new Map();

// DM Presence Subscriptions: Map<userId, Set<subscriberUserId>>
// Only send status updates to people who are subscribed (looking at that chat)
const dmPresenceSubscriptions = new Map();

async function notifyPresenceSubscribers(userId, isOnline, io) {
  const subscribers = dmPresenceSubscriptions.get(userId);
  if (!subscribers?.size) return;

  const subscriberIds = [...subscribers];
  try {
    const [friendships, blocks] = await Promise.all([
      prisma.friend.findMany({
        where: {
          status: 'accepted',
          OR: [
            { fromUserId: userId, toUserId: { in: subscriberIds } },
            { toUserId: userId, fromUserId: { in: subscriberIds } },
          ],
        },
        select: { fromUserId: true, toUserId: true },
      }),
      prisma.userBlock.findMany({
        where: {
          OR: [
            { blockerId: userId, blockedId: { in: subscriberIds } },
            { blockedId: userId, blockerId: { in: subscriberIds } },
          ],
        },
        select: { blockerId: true, blockedId: true },
      }),
    ]);
    const blockedIds = new Set(blocks.map((block) =>
      block.blockerId === userId ? block.blockedId : block.blockerId,
    ));
    const visibleIds = new Set(friendships.map((friendship) =>
      friendship.fromUserId === userId ? friendship.toUserId : friendship.fromUserId,
    ));

    for (const subscriberId of subscriberIds) {
      if (!visibleIds.has(subscriberId) || blockedIds.has(subscriberId)) {
        subscribers.delete(subscriberId);
        continue;
      }
      io.to(`user:${subscriberId}`).emit('user:status', { userId, isOnline });
    }
    if (subscribers.size === 0) dmPresenceSubscriptions.delete(userId);
  } catch (error) {
    logger.warn('Presence subscriber authorization failed');
  }
}

module.exports = (io) => {
  io.isUserOnline = (userId) => onlineUsers.has(userId);

  const getRoomOnlineCount = roomId => roomPresence.get(roomId)?.size || 0;
  const emitRoomOnlineCount = (roomId) => {
    io.to(roomId).emit('room:online_count', {
      roomId,
      count: getRoomOnlineCount(roomId),
    });
  };

  io.revokeRoomAccess = async (roomId, userId) => {
    await io.in(`user:${userId}`).socketsLeave(roomId);
    const users = roomPresence.get(roomId);
    if (!users?.delete(userId)) return;
    if (users.size === 0) roomPresence.delete(roomId);
    emitRoomOnlineCount(roomId);
  };

  // Best-effort prune of DM presence subscriptions between two users. Routes
  // that mutate relationship state (blocks, unfriend) should call this so
  // stale subscriptions are removed immediately rather than waiting until the
  // next presence emission which re-checks visibility.
  io.pruneDmSubscriptionsBetween = (userA, userB) => {
    const subsA = dmPresenceSubscriptions.get(userA);
    if (subsA) {
      subsA.delete(userB);
      if (subsA.size === 0) dmPresenceSubscriptions.delete(userA);
    }
    const subsB = dmPresenceSubscriptions.get(userB);
    if (subsB) {
      subsB.delete(userA);
      if (subsB.size === 0) dmPresenceSubscriptions.delete(userB);
    }
  };

  const getVisibleOnlineUserIds = async (userId) => {
    const [friendships, blocks] = await Promise.all([
      prisma.friend.findMany({
        where: {
          status: 'accepted',
          OR: [{ fromUserId: userId }, { toUserId: userId }],
        },
        select: { fromUserId: true, toUserId: true },
      }),
      prisma.userBlock.findMany({
        where: { OR: [{ blockerId: userId }, { blockedId: userId }] },
        select: { blockerId: true, blockedId: true },
      }),
    ]);
    const blockedIds = new Set(
      blocks.map((block) => block.blockerId === userId ? block.blockedId : block.blockerId),
    );
    return [...new Set(friendships
      .map((friendship) => friendship.fromUserId === userId ? friendship.toUserId : friendship.fromUserId)
      .filter((friendId) => !blockedIds.has(friendId) && onlineUsers.has(friendId)))];
  };

  const removeRoomSocket = (roomId, socket) => {
    const users = roomPresence.get(roomId);
    const sockets = users?.get(socket.userId);
    if (!sockets?.delete(socket.id) || sockets.size > 0) return false;

    users.delete(socket.userId);
    if (users.size === 0) roomPresence.delete(roomId);
    return true;
  };
  const addRoomSocket = (roomId, socket) => {
    if (!roomPresence.has(roomId)) roomPresence.set(roomId, new Map());
    const users = roomPresence.get(roomId);
    const wasOffline = !users.has(socket.userId);
    if (wasOffline) users.set(socket.userId, new Set());
    users.get(socket.userId).add(socket.id);
    return wasOffline;
  };

  // Authentication middleware for socket connections
  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth.token;
      
      if (!token) {
        logger.warn('Socket connection attempted without token');
        return next(new Error('Authentication error'));
      }

      let decoded;
      try {
        decoded = jwt.verify(token, process.env.JWT_SECRET);
      } catch (jwtError) {
        // Only log token expiration as debug to avoid log spam, as clients will auto-refresh
        if (jwtError.name === 'TokenExpiredError') {
          logger.debug('Socket JWT expired for a connection attempt');
        } else {
          logger.warn('Socket JWT verification failed');
        }
        return next(new Error('Authentication error'));
      }

      // Retry user lookup with exponential backoff for database timing issues (Neon cold start)
      let user = null;
      let retries = 5;
      let delay = 500; // Start with 500ms for Neon
      
      while (retries > 0) {
        try {
          user = await prisma.user.findUnique({
            where: { id: decoded.id }
          });
          
          if (user) {
            break; // Found user, exit loop
          }
          
          if (retries > 1) {
            // User not found yet - might be database sync delay
            logger.info(`Socket user lookup returned no result; retrying (${retries - 1} attempts left)`);
            await new Promise(resolve => setTimeout(resolve, delay));
            delay = Math.min(delay * 1.5, 2000); // Cap at 2 seconds
            retries--;
          } else {
            break; // Last retry, exit loop
          }
        } catch (dbError) {
          logger.error('Database error during socket authentication');
          if (retries > 1) {
            await new Promise(resolve => setTimeout(resolve, delay));
            delay = Math.min(delay * 1.5, 2000);
            retries--;
          } else {
            return next(new Error('Authentication error'));
          }
        }
      }

      if (!user) {
        logger.warn('Socket authentication failed: user lookup returned no result');
        return next(new Error('User not found or inactive'));
      }
      
      // NOTE: Prisma User model does not include `isActive`.
      // Treat users as active unless an explicit `isActive === false` field exists.
      if (user.isActive === false) {
        logger.warn('Socket authentication failed: inactive user');
        return next(new Error('User not found or inactive'));
      }

      socket.userId = user.id;
      socket.username = user.username;
      socket.avatar = user.avatar || null;
      next();
    } catch (error) {
      logger.error('Socket authentication failed unexpectedly');
      next(new Error('Authentication error'));
    }
  });

  io.on('connection', (socket) => {
    logger.info('Socket user connected');
    socket.data = socket.data || {};

    // Track online status
    if (!onlineUsers.has(socket.userId)) {
      onlineUsers.set(socket.userId, new Set());
    }
    onlineUsers.get(socket.userId).add(socket.id);

    // Revalidate subscriptions before disclosing a presence transition.
    void notifyPresenceSubscribers(socket.userId, true, io);

    // Join user's personal room
    socket.join(`user:${socket.userId}`);

    // Presence is visible only for accepted, unblocked friends.
    getVisibleOnlineUserIds(socket.userId)
      .then((userIds) => socket.emit('users:online', userIds))
      .catch(() => logger.warn('Online friends lookup failed'));

    // Handle explicit request for online users (useful for reconnection)
    socket.on('users:getOnline', () => {
      getVisibleOnlineUserIds(socket.userId)
        .then((userIds) => socket.emit('users:online', userIds))
        .catch(() => logger.warn('Online friends refresh failed'));
    });

    const getDirectPeerState = async (peerId) => {
      if (typeof peerId !== 'string' || !peerId || peerId === socket.userId) return null;
      const [friendships, block] = await Promise.all([
        prisma.friend.findMany({
          where: {
            OR: [
              { fromUserId: socket.userId, toUserId: peerId },
              { fromUserId: peerId, toUserId: socket.userId },
            ],
          },
          select: { fromUserId: true, status: true },
        }),
        prisma.userBlock.findFirst({
          where: {
            OR: [
              { blockerId: socket.userId, blockedId: peerId },
              { blockerId: peerId, blockedId: socket.userId },
            ],
          },
          select: { id: true },
        }),
      ]);
      if (block) return null;
      return friendships;
    };

    const activityKey = (scope, conversationId) => `${socket.userId}:${scope}:${conversationId}`;
    const emitActivityPresence = (entry, state) => {
      const isActive = state !== 'stop';
      const data = {
        scope: entry.scope,
        conversationId: entry.scope === 'dm' ? socket.userId : entry.conversationId,
        userId: socket.userId,
        username: socket.username,
        avatar: socket.avatar,
        activity: entry.activity,
        state,
        expiresAt: isActive ? entry.expiresAt : Date.now(),
      };
      const target = entry.scope === 'dm'
        ? socket.to(`user:${entry.conversationId}`)
        : socket.to(entry.conversationId);
      target.emit('chat:presence', data);

      // Web and older mobile clients still consume the existing event names.
      if (entry.scope === 'dm' && entry.activity === 'typing') {
        target.emit('dm:typing', {
          userId: socket.userId,
          username: socket.username,
          avatar: socket.avatar,
          isTyping: isActive,
        });
      } else if (entry.scope === 'dm' && entry.activity === 'recording') {
        target.emit('dm:recording', {
          userId: socket.userId,
          username: socket.username,
          avatar: socket.avatar,
          isRecording: isActive,
        });
      } else if (entry.scope === 'room' && entry.activity === 'typing') {
        target.emit('chat:typing', {
          roomId: entry.conversationId,
          userId: socket.userId,
          username: socket.username,
          avatar: socket.avatar,
          isTyping: isActive,
        });
      } else if (entry.scope === 'room' && entry.activity === 'recording') {
        target.emit('chat:recording', {
          roomId: entry.conversationId,
          userId: socket.userId,
          username: socket.username,
          avatar: socket.avatar,
          isRecording: isActive,
        });
      }
    };
    const stopActivityPresence = (scope, conversationId, activity) => {
      const key = activityKey(scope, conversationId);
      const existing = activityPresence.get(key);
      if (!existing || (activity && existing.activity !== activity)) return;
      activityPresence.delete(key);
      emitActivityPresence(existing, 'stop');
    };
    const stopAllActivityPresence = () => {
      for (const [key, entry] of activityPresence) {
        if (entry.socketId !== socket.id) continue;
        activityPresence.delete(key);
        emitActivityPresence(entry, 'stop');
      }
    };

    socket.on('chat:presence', async ({ scope, conversationId, activity, state } = {}) => {
      if (
        !['dm', 'room'].includes(scope)
        || typeof conversationId !== 'string'
        || !conversationId
        || !['typing', 'recording', 'file'].includes(activity)
        || !['start', 'heartbeat', 'stop'].includes(state)
      ) return;

      const key = activityKey(scope, conversationId);
      const existing = activityPresence.get(key);
      if (state === 'stop') {
        stopActivityPresence(scope, conversationId, activity);
        return;
      }
      if (state === 'heartbeat' && existing?.activity === activity) {
        existing.expiresAt = Date.now() + ACTIVITY_PRESENCE_TTL_MS;
        emitActivityPresence(existing, 'heartbeat');
        return;
      }

      if (scope === 'room') {
        if (!socket.rooms.has(conversationId)) return;
      } else {
        const friendships = await getDirectPeerState(conversationId);
        const canMessage = friendships?.some((friendship) =>
          friendship.status === 'accepted'
          || (friendship.status === 'pending' && friendship.fromUserId === socket.userId),
        );
        if (!canMessage) return;
      }

      if (existing) stopActivityPresence(scope, conversationId);
      const entry = {
        socketId: socket.id,
        scope,
        conversationId,
        activity,
        expiresAt: Date.now() + ACTIVITY_PRESENCE_TTL_MS,
        emit: (nextState) => emitActivityPresence(entry, nextState),
      };
      activityPresence.set(key, entry);
      emitActivityPresence(entry, 'start');
    });

    // Handle request for a friend's online status without exposing arbitrary IDs.
    socket.on('user:checkStatus', async (userId) => {
      try {
        const friendships = await getDirectPeerState(userId);
        if (!friendships?.some((friendship) => friendship.status === 'accepted')) return;
        socket.emit('user:status', { userId, isOnline: onlineUsers.has(userId) });
      } catch (error) {
        logger.warn('Friend status lookup failed');
      }
    });

    // DM Presence Subscription: Subscribe to a user's status (when opening DM chat)
    socket.on('dm:subscribe', async (targetUserId) => {
      try {
        const friendships = await getDirectPeerState(targetUserId);
        if (!friendships?.some((friendship) => friendship.status === 'accepted')) return;

        if (!dmPresenceSubscriptions.has(targetUserId)) {
          dmPresenceSubscriptions.set(targetUserId, new Set());
        }
        dmPresenceSubscriptions.get(targetUserId).add(socket.userId);

        // Immediately send current status
        const isOnline = onlineUsers.has(targetUserId);
        socket.emit('user:status', { userId: targetUserId, isOnline });
      } catch (error) {
        logger.warn('Friend presence subscription failed');
      }
    });

    // Unsubscribe from a user's status (when closing DM chat)
    socket.on('dm:unsubscribe', (targetUserId) => {
      const subs = dmPresenceSubscriptions.get(targetUserId);
      if (subs) {
        subs.delete(socket.userId);
      }
    });

    // Both event names are kept for older clients, but room membership is
    // checked before joining either room channel.
    const joinRoom = async (roomId) => {
      if (typeof roomId !== 'string' || !roomId) return;
      try {
        const room = await prisma.room.findUnique({
          where: { id: roomId },
          select: { ownerId: true, chatRetentionDays: true },
        });
        const membership = await prisma.roomMember.findFirst({
          where: { roomId, userId: socket.userId, status: 'active' },
          select: { id: true },
        });
        if (!room || (room.ownerId !== socket.userId && !membership)) return;
        socket.join(roomId);
        if (!socket.data.joinedRoomIds) socket.data.joinedRoomIds = new Set();
        socket.data.joinedRoomIds.add(roomId);
        logger.info('Authorized socket joined a room');
        if (!socket.data.presenceAway) {
          const wasOffline = addRoomSocket(roomId, socket);
          if (wasOffline) emitRoomOnlineCount(roomId);
        }
        socket.emit('room:online_count', {
          roomId,
          count: getRoomOnlineCount(roomId),
        });
      } catch (error) {
        logger.warn('Room join authorization failed');
      }
    };
    socket.on('join_room', joinRoom);
    socket.on('room:join', joinRoom);

    // Leave room
    socket.on('room:leave', (roomId) => {
      socket.leave(roomId);
      logger.info('Socket left a room');
      
      // Keep the user online in this room while another device remains joined.
      if (socket.data.joinedRoomIds) socket.data.joinedRoomIds.delete(roomId);
      if (removeRoomSocket(roomId, socket)) emitRoomOnlineCount(roomId);
    });

    socket.on('room:getOnlineCount', async (roomId, callback) => {
      if (typeof roomId !== 'string' || !roomId || !socket.rooms.has(roomId)) {
        if (typeof callback === 'function') callback({ success: false, message: 'Room access denied' });
        return;
      }
      try {
        const [room, membership] = await Promise.all([
          prisma.room.findUnique({ where: { id: roomId }, select: { ownerId: true } }),
          prisma.roomMember.findFirst({
            where: { roomId, userId: socket.userId, status: 'active' },
            select: { id: true },
          }),
        ]);
        if (!room || (room.ownerId !== socket.userId && !membership)) {
          if (typeof callback === 'function') callback({ success: false, message: 'Room access denied' });
          return;
        }

        const count = getRoomOnlineCount(roomId);
        if (typeof callback === 'function') {
          callback({ success: true, roomId, count });
        } else {
          socket.emit('room:online_count', { roomId, count });
        }
      } catch (error) {
        logger.warn('Room presence lookup failed');
        if (typeof callback === 'function') {
          callback({ success: false, message: 'Could not load room presence' });
        }
      }
    });

    // Typing indicator
    socket.on('chat:typing', (payload) => {
      const { roomId, isTyping } = payload || {};
      if (typeof roomId !== 'string' || !roomId || typeof isTyping !== 'boolean' || !socket.rooms.has(roomId)) return;
      socket.to(roomId).emit('chat:typing', {
        roomId,
        userId: socket.userId,
        username: socket.username,
        avatar: socket.avatar,
        isTyping
      });
    });

    socket.on('chat:recording', (payload) => {
      const { roomId, isRecording } = payload || {};
      if (typeof roomId !== 'string' || !roomId || typeof isRecording !== 'boolean' || !socket.rooms.has(roomId)) return;
      socket.to(roomId).emit('chat:recording', {
        roomId,
        userId: socket.userId,
        username: socket.username,
        avatar: socket.avatar,
        isRecording,
      });
    });

    // Room-chat reactions are transient UI events. Broadcast them to every
    // member currently in the room; clients keep the reaction state for the
    // open conversation and can reconcile it with the message history later.
    socket.on('chat:reaction', ({ roomId, messageId, emoji, action }) => {
      if (!roomId || !messageId || !emoji || !['add', 'remove'].includes(action) || !socket.rooms.has(roomId)) return;
      (async () => {
        const room = await prisma.room.findUnique({
          where: { id: roomId },
          select: { ownerId: true, chatRetentionDays: true },
        });
        const membership = await prisma.roomMember.findFirst({
          where: { roomId, userId: socket.userId, status: 'active' },
          select: { id: true },
        });
        if (!room || (room.ownerId !== socket.userId && !membership)) return;
        const message = await prisma.chatMessage.findFirst({
          where: { id: messageId, roomId },
          select: { reactions: true, userId: true, expiresAt: true, createdAt: true },
        });
        if (!message || isRoomRecordExpired(message, room.chatRetentionDays)) return;
        const reactions = parseReactions(message.reactions);
        const previous = reactions.find((item) => item.userId === socket.userId);
        const next = action === 'remove'
          ? reactions.filter((item) => item.userId !== socket.userId)
          : [
              ...reactions.filter((item) => item.userId !== socket.userId),
              { userId: socket.userId, emoji },
            ];
        if (action === 'remove' && !previous) return;
        if (action !== 'remove' && previous?.emoji === emoji) return;
        await prisma.chatMessage.update({
          where: { id: messageId },
          data: { reactions: isSQLite ? JSON.stringify(next) : next },
        });
        if (action === 'add' && message.userId !== socket.userId) {
          const occurrence = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
          await NotificationService.createNotification({
            recipientId: message.userId,
            type: 'reaction_received',
            title: 'New reaction',
            message: `${socket.username} reacted ${emoji} to your room message`,
            roomId,
            entityId: messageId,
            occurrence,
            data: {
              roomId,
              messageId,
              emoji,
              senderId: socket.userId,
              senderUsername: socket.username,
            },
          });
          PushNotificationService.notifyReaction(message.userId, socket.username, emoji, {
            roomId,
            messageId,
            actorId: socket.userId,
          }).catch(() => logger.warn('Reaction push failed'));
        }
        if (previous) {
          socket.to(roomId).emit('chat:reaction', {
            roomId, messageId, emoji: previous.emoji, action: 'remove', userId: socket.userId,
          });
        }
        if (action !== 'remove') {
          socket.to(roomId).emit('chat:reaction', {
            roomId, messageId, emoji, action: 'add', userId: socket.userId,
          });
        }
      })().catch(() => logger.error('[chat:reaction] persistence failed'));
    });

    // Direct-message typing is limited to allowed conversations and valid state.
    socket.on('dm:typing', async ({ recipientId, isTyping } = {}) => {
      if (typeof isTyping !== 'boolean') return;
      try {
        const friendships = await getDirectPeerState(recipientId);
        const canMessage = friendships?.some((friendship) =>
          friendship.status === 'accepted' ||
          (friendship.status === 'pending' && friendship.fromUserId === socket.userId),
        );
        if (!canMessage) return;

        socket.to(`user:${recipientId}`).emit('dm:typing', {
          userId: socket.userId,
          username: socket.username,
          avatar: socket.avatar,
          isTyping
        });
      } catch (error) {
        logger.warn('Direct-message typing authorization failed');
      }
    });

    socket.on('dm:recording', async ({ recipientId, isRecording } = {}) => {
      if (typeof isRecording !== 'boolean') return;
      try {
        const friendships = await getDirectPeerState(recipientId);
        const canMessage = friendships?.some((friendship) =>
          friendship.status === 'accepted' ||
          (friendship.status === 'pending' && friendship.fromUserId === socket.userId),
        );
        if (!canMessage) return;
        socket.to(`user:${recipientId}`).emit('dm:recording', {
          userId: socket.userId,
          username: socket.username,
          avatar: socket.avatar,
          isRecording,
        });
      } catch {
        logger.warn('Direct-message recording authorization failed');
      }
    });

    socket.on('dm:reaction', async ({ recipientId, messageId, emoji, action }) => {
      if (!recipientId || !messageId || !emoji || !['add', 'remove'].includes(action)) return;
      if (await prisma.userBlock.findFirst({
        where: {
          OR: [
            { blockerId: socket.userId, blockedId: recipientId },
            { blockerId: recipientId, blockedId: socket.userId },
          ],
        },
        select: { id: true },
      })) return;

      const message = await prisma.directMessage.findFirst({
        where: { id: messageId, OR: [{ fromUserId: socket.userId, toUserId: recipientId }, { fromUserId: recipientId, toUserId: socket.userId }] },
        select: { reactions: true, fromUserId: true, toUserId: true },
      });
      if (!message) return;
      const conversationUserId = message.fromUserId === socket.userId
        ? message.toUserId
        : message.fromUserId;
      const reactions = parseReactions(message.reactions);
      const previous = reactions.find((item) => item.userId === socket.userId);
      const next = action === 'remove'
        ? reactions.filter((item) => item.userId !== socket.userId)
        : [
            ...reactions.filter((item) => item.userId !== socket.userId),
            { userId: socket.userId, emoji },
          ];
      if (action === 'remove' && !previous) return;
      if (action !== 'remove' && previous?.emoji === emoji) return;
      await prisma.directMessage.update({
        where: { id: messageId },
        data: { reactions: isSQLite ? JSON.stringify(next) : next },
      });
      if (action === 'add' && message.fromUserId !== socket.userId) {
        const occurrence = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        await NotificationService.createNotification({
          recipientId: message.fromUserId,
          type: 'reaction_received',
          title: 'New reaction',
          message: `${socket.username} reacted ${emoji} to your message`,
          entityId: messageId,
          occurrence,
          data: {
            messageId,
            friendId: socket.userId,
            senderId: socket.userId,
            senderUsername: socket.username,
            emoji,
          },
        });
        PushNotificationService.notifyReaction(message.fromUserId, socket.username, emoji, {
          friendId: socket.userId,
          messageId,
          actorId: socket.userId,
        }).catch(() => logger.warn('Reaction push failed'));
      }
      if (previous) {
        socket.to(`user:${conversationUserId}`).emit('dm:reaction', {
          messageId, emoji: previous.emoji, action: 'remove', userId: socket.userId,
        });
      }
      if (action === 'add') {
        socket.to(`user:${conversationUserId}`).emit('dm:reaction', {
          messageId, emoji, action: 'add', userId: socket.userId,
        });
      }
    });

    // Mark messages as read only when this user has unread messages from sender.
    socket.on('dm:read', async ({ senderId } = {}) => {
      if (typeof senderId !== 'string' || !senderId || senderId === socket.userId) return;

      try {
        const friendships = await getDirectPeerState(senderId);
        if (!friendships?.some((friendship) =>
          ['accepted', 'pending', 'removed'].includes(friendship.status),
        )) return;

        const result = await prisma.directMessage.updateMany({
          where: {
            fromUserId: senderId,
            toUserId: socket.userId,
            read: false,
            status: { in: ['sending', 'sent', 'delivered'] },
          },
          data: { status: 'seen', read: true }
        });
        if (result.count === 0) return;

        socket.to(`user:${senderId}`).emit('dm:read', {
          readBy: socket.userId,
          readAt: new Date().toISOString()
        });
      } catch (error) {
        logger.error('[dm:read] database persistence failed');
      }
    });

    // Persist delivery only for messages addressed to this authenticated user.
    socket.on('dm:confirm_delivery', async ({ senderId, messageIds } = {}) => {
      if (
        typeof senderId !== 'string' ||
        !senderId ||
        senderId === socket.userId ||
        !Array.isArray(messageIds) ||
        messageIds.length === 0 ||
        messageIds.length > 100 ||
        messageIds.some((messageId) => typeof messageId !== 'string' || !messageId)
      ) return;

      try {
        const blocked = await prisma.userBlock.findFirst({
          where: {
            OR: [
              { blockerId: socket.userId, blockedId: senderId },
              { blockerId: senderId, blockedId: socket.userId },
            ],
          },
          select: { id: true },
        });
        if (blocked) return;

        const ids = [...new Set(messageIds)];
        const messages = await prisma.directMessage.findMany({
          where: {
            id: { in: ids },
            fromUserId: senderId,
            toUserId: socket.userId,
            read: false,
            status: { in: ['sending', 'sent'] },
            deliveredAt: null,
          },
          select: { id: true, clientMessageId: true },
        });
        if (messages.length === 0) return;

        const deliveredAt = new Date();
        const deliveredIds = messages.map((message) => message.id);
        const result = await prisma.directMessage.updateMany({
          where: {
            id: { in: deliveredIds },
            fromUserId: senderId,
            toUserId: socket.userId,
            read: false,
            status: { in: ['sending', 'sent'] },
            deliveredAt: null,
          },
          data: { status: 'delivered', deliveredAt },
        });
        if (result.count === 0) return;

        socket.to(`user:${senderId}`).emit('dm:delivered', {
          messageIds: deliveredIds,
          clientMessageIds: messages.map(message => message.clientMessageId).filter(Boolean),
          deliveredAt: deliveredAt.toISOString(),
        });
      } catch (error) {
        logger.warn('Direct message delivery acknowledgement failed');
      }
    });

    // Optional app heartbeat. Socket.IO transport heartbeat owns disconnect
    // detection, so older clients that do not emit this remain online.
    socket.on('ping', () => {
      if (socket.data?.presenceAway) return;
      const sockets = onlineUsers.get(socket.userId);
      const wasOffline = !sockets?.size;
      if (!sockets) onlineUsers.set(socket.userId, new Set());
      onlineUsers.get(socket.userId).add(socket.id);
      if (wasOffline) void notifyPresenceSubscribers(socket.userId, true, io);
      for (const roomId of socket.data.joinedRoomIds || []) {
        if (socket.rooms.has(roomId) && addRoomSocket(roomId, socket)) {
          emitRoomOnlineCount(roomId);
        }
      }
      socket.emit('pong');
    });

    socket.on('presence:away', () => {
      stopAllActivityPresence();
      socket.data.presenceAway = true;
      const sockets = onlineUsers.get(socket.userId);
      if (sockets) sockets.delete(socket.id);
      if (sockets?.size === 0) {
        onlineUsers.delete(socket.userId);
        void notifyPresenceSubscribers(socket.userId, false, io);
      }
      for (const roomId of socket.data.joinedRoomIds || []) {
        if (removeRoomSocket(roomId, socket)) emitRoomOnlineCount(roomId);
      }
    });

    socket.on('presence:active', () => {
      socket.data.presenceAway = false;
      if (!onlineUsers.has(socket.userId)) onlineUsers.set(socket.userId, new Set());
      const wasOffline = onlineUsers.get(socket.userId).size === 0;
      onlineUsers.get(socket.userId).add(socket.id);
      if (wasOffline) void notifyPresenceSubscribers(socket.userId, true, io);
      for (const roomId of socket.data.joinedRoomIds || []) {
        if (socket.rooms.has(roomId) && addRoomSocket(roomId, socket)) {
          emitRoomOnlineCount(roomId);
        }
      }
    });

    // Sync messages in bounded pages so reconnects do not depend on a single
    // unbounded response. `afterId` disambiguates messages with equal timestamps.
    socket.on('sync:request', async ({ since, afterId } = {}) => {
      try {
        const userId = socket.userId;
        const sinceDate = since ? new Date(since) : new Date(0);
        if (Number.isNaN(sinceDate.getTime())) {
          socket.emit('sync:error', { message: 'Invalid sync timestamp' });
          return;
        }

        const blocks = await prisma.userBlock.findMany({
          where: {
            OR: [
              { blockerId: userId },
              { blockedId: userId },
            ],
          },
          select: { blockerId: true, blockedId: true },
        });
        const blockedIds = blocks.map(block =>
          block.blockerId === userId ? block.blockedId : block.blockerId,
        );
        const cursorCondition = afterId
          ? {
              OR: [
                { createdAt: { gt: sinceDate } },
                { createdAt: sinceDate, id: { gt: String(afterId) } },
              ],
            }
          : { createdAt: { gte: sinceDate } };
        const messages = await prisma.directMessage.findMany({
          where: {
            AND: [
              cursorCondition,
              {
                OR: [
                  { fromUserId: userId, toUserId: { notIn: blockedIds } },
                  { toUserId: userId, fromUserId: { notIn: blockedIds } },
                ],
              },
              {
                OR: [
                  { deletedFor: null },
                  { NOT: { deletedFor: { contains: userId } } },
                ],
              },
              {
                OR: [
                  { fromUserId: userId },
                  {
                    toUserId: userId,
                    status: { notIn: ['scheduled', 'failed'] },
                  },
                ],
              },
            ],
          },
          include: {
            fromUser: { select: { id: true, username: true } },
            toUser: { select: { id: true, username: true } },
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: 101,
        });

        const page = messages.slice(0, 100).map(message => ({
          ...message,
          _id: message.id,
          message: message.content,
          sender: { ...message.fromUser, _id: message.fromUser.id },
          recipient: { ...message.toUser, _id: message.toUser.id },
          isRead: message.read,
        }));
        const lastMessage = page[page.length - 1];
        socket.emit('sync:delta', {
          messages: page,
          hasMore: messages.length > 100,
          since: lastMessage?.createdAt?.toISOString?.() || sinceDate.toISOString(),
          afterId: lastMessage?.id || afterId || null,
          syncedAt: new Date().toISOString(),
        });
      } catch (error) {
        logger.warn('sync:request failed', { error: error?.message });
        socket.emit('sync:error', { message: 'Unable to synchronize messages' });
      }
    });

    // ========================================
    // WHATSAPP-STYLE ACK SYSTEM (Room Messages)
    // ========================================
    
    const authorizeRoomAcknowledgement = async (roomId, messageIds, status) => {
      if (
        typeof roomId !== 'string' ||
        !roomId ||
        !socket.rooms.has(roomId) ||
        !['delivered', 'read'].includes(status) ||
        !Array.isArray(messageIds) ||
        messageIds.length === 0 ||
        messageIds.length > 100 ||
        messageIds.some((messageId) => typeof messageId !== 'string' || !messageId)
      ) return [];

      const [room, membership] = await Promise.all([
        prisma.room.findUnique({ where: { id: roomId }, select: { ownerId: true } }),
        prisma.roomMember.findFirst({
          where: { roomId, userId: socket.userId, status: 'active' },
          select: { id: true },
        }),
      ]);

      if (!room || (room.ownerId !== socket.userId && !membership)) return [];
      const messages = await prisma.chatMessage.findMany({
        where: { id: { in: [...new Set(messageIds)] }, roomId },
        select: { id: true, userId: true },
      });
      return messages.filter((message) => message.userId !== socket.userId).map((message) => message.id);
    };

    // Direct-message delivery acknowledgements are authorized by recipient ID.
    socket.on('message:ack', async ({ messageId, roomId, status } = {}) => {
      try {
        if (!roomId) {
          if (typeof messageId !== 'string' || !messageId) return;
          const message = await prisma.directMessage.findFirst({
            where: { id: messageId, toUserId: socket.userId },
            select: {
              id: true,
              fromUserId: true,
              clientMessageId: true,
              status: true,
              read: true,
            },
          });
          if (!message) return;
          const blocked = await prisma.userBlock.findFirst({
            where: {
              OR: [
                { blockerId: socket.userId, blockedId: message.fromUserId },
                { blockerId: message.fromUserId, blockedId: socket.userId },
              ],
            },
            select: { id: true },
          });
          if (blocked) return;
          const result = await prisma.directMessage.updateMany({
            where: {
              id: message.id,
              toUserId: socket.userId,
              status: { in: ['sending', 'sent'] },
              read: false,
            },
            data: { status: 'delivered', deliveredAt: new Date() },
          });
          if (result.count > 0) {
            io.to(`user:${message.fromUserId}`).emit('dm:delivered', {
              messageIds: [message.id],
              clientMessageIds: message.clientMessageId ? [message.clientMessageId] : [],
              by: socket.userId,
              deliveredAt: new Date().toISOString(),
            });
          }
          return;
        }

        const authorizedMessageIds = await authorizeRoomAcknowledgement(roomId, [messageId], status);
        if (authorizedMessageIds.length !== 1) return;

        logger.info(`[ACK] Room message acknowledgement persisted (${status})`);
        socket.to(roomId).emit('message:status', {
          messageId,
          userId: socket.userId,
          status,
        });
      } catch (error) {
        logger.warn('Room message acknowledgement failed');
      }
    });

    socket.on('message:seen', async ({ chat_id: chatId, up_to_id: upToId } = {}) => {
      try {
        if (typeof chatId !== 'string' || !chatId || typeof upToId !== 'string' || !upToId) return;
        const target = await prisma.directMessage.findFirst({
          where: {
            id: upToId,
            fromUserId: chatId,
            toUserId: socket.userId,
            status: { in: ['sending', 'sent', 'delivered', 'seen'] },
          },
          select: { createdAt: true },
        });
        if (!target) return;

        const blocked = await prisma.userBlock.findFirst({
          where: {
            OR: [
              { blockerId: socket.userId, blockedId: chatId },
              { blockerId: chatId, blockedId: socket.userId },
            ],
          },
          select: { id: true },
        });
        if (blocked) return;

        const result = await prisma.directMessage.updateMany({
          where: {
            fromUserId: chatId,
            toUserId: socket.userId,
            createdAt: { lte: target.createdAt },
            status: { in: ['sending', 'sent', 'delivered'] },
          },
          data: { status: 'seen', read: true },
        });
        if (result.count > 0) {
          io.to(`user:${chatId}`).emit('dm:read', {
            readBy: socket.userId,
            readAt: new Date().toISOString(),
          });
        }
      } catch (error) {
        logger.warn('Direct-message seen acknowledgement failed', { error: error?.message });
      }
    });

    // Batch ACK for multiple messages (more efficient)
    socket.on('message:batch_ack', async ({ messageIds, roomId, status } = {}) => {
      try {
        const authorizedMessageIds = await authorizeRoomAcknowledgement(roomId, messageIds, status);
        if (authorizedMessageIds.length === 0) return;

        logger.info(`[ACK] Batch of ${authorizedMessageIds.length} room messages (${status})`);
        socket.to(roomId).emit('message:batch_status', {
          messageIds: authorizedMessageIds,
          userId: socket.userId,
          status,
        });
      } catch (error) {
        logger.warn('Room batch acknowledgement failed');
      }
    });

    // Room message delivery confirmation (when user joins room or app comes to foreground)
    socket.on('room:sync', async ({ roomId, lastReadMessageId } = {}) => {
      if (typeof roomId !== 'string' || !roomId || !socket.rooms.has(roomId)) return;
      try {
        const [room, membership] = await Promise.all([
          prisma.room.findUnique({ where: { id: roomId }, select: { ownerId: true } }),
          prisma.roomMember.findFirst({
            where: { roomId, userId: socket.userId, status: 'active' },
            select: { id: true },
          }),
        ]);
        if (!room || (room.ownerId !== socket.userId && !membership)) return;

        logger.info('[Sync] Authorized room sync acknowledged');

        // Send any missed messages since lastReadMessageId
        // Client should handle fetching from server
        socket.emit('room:synced', {
          roomId,
          acknowledgedAt: new Date().toISOString()
        });
      } catch (error) {
        logger.warn('Room sync authorization failed');
      }
    });

    // Handle disconnect
    socket.on('disconnect', async () => {
      logger.info('Socket user disconnected');
      stopAllActivityPresence();
      
      // Remove socket from online tracking
      if (onlineUsers.has(socket.userId)) {
        onlineUsers.get(socket.userId).delete(socket.id);
        // If user has no more active sockets, they're offline
        if (onlineUsers.get(socket.userId).size === 0) {
          onlineUsers.delete(socket.userId);
          
          await notifyPresenceSubscribers(socket.userId, false, io);
        }
      }
      
      // Remove this socket from room presence; another device may still be active.
      for (const roomId of roomPresence.keys()) {
        if (removeRoomSocket(roomId, socket)) {
          emitRoomOnlineCount(roomId);
        }
      }
    });

    // Error handling
    socket.on('error', (error) => {
      logger.error('Socket event processing failed');
    });
  });

  return io;
};
