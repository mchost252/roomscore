const jwt = require('jsonwebtoken');
const { prisma } = require('../config/database');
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
    logger.warn('Presence subscriber authorization failed:', error.message);
  }
}

module.exports = (io) => {
  // Helper to get users in a specific room (no DB query!)
  const getRoomOnlineUsers = (roomId) => {
    const users = roomPresence.get(roomId);
    return users ? Array.from(users.keys()) : [];
  };

  io.revokeRoomAccess = async (roomId, userId) => {
    await io.in(`user:${userId}`).socketsLeave(roomId);
    const users = roomPresence.get(roomId);
    if (!users?.delete(userId)) return;
    if (users.size === 0) roomPresence.delete(roomId);
    io.to(roomId).emit('user:offline', { userId });
  };

  // Best-effort prune of DM presence subscriptions between two users. Routes
  // that mutate relationship state (blocks, unfriend) should call this so
  // stale subscriptions are removed immediately rather than waiting until the
  // next presence emission which re-checks visibility.
  io.pruneDmSubscriptionsBetween = (userA, userB) => {
    try {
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
    } catch (err) {
      // Best-effort: do not throw from relationship-change routes
      logger.warn('pruneDmSubscriptionsBetween failed', err.message);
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
          logger.debug(`Socket JWT expired for a connection attempt. Client should refresh.`);
        } else {
          logger.warn(`Socket JWT verification failed: ${jwtError.message}`);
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
            logger.info(`User ${decoded.id} not found, retrying... (${retries - 1} attempts left)`);
            await new Promise(resolve => setTimeout(resolve, delay));
            delay = Math.min(delay * 1.5, 2000); // Cap at 2 seconds
            retries--;
          } else {
            break; // Last retry, exit loop
          }
        } catch (dbError) {
          logger.error('Database error during socket auth:', dbError.message);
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
        logger.warn(`Socket auth failed: User ${decoded.id} not found after retries`);
        return next(new Error('User not found or inactive'));
      }
      
      // NOTE: Prisma User model does not include `isActive`.
      // Treat users as active unless an explicit `isActive === false` field exists.
      if (user.isActive === false) {
        logger.warn(`Socket auth failed: User ${decoded.id} is inactive`);
        return next(new Error('User not found or inactive'));
      }

      socket.userId = user.id;
      socket.username = user.username;
      socket.avatar = user.avatar || null;
      next();
    } catch (error) {
      logger.error('Socket auth error:', error);
      next(new Error('Authentication error'));
    }
  });

  io.on('connection', (socket) => {
    logger.info(`User connected: ${socket.username} (${socket.userId})`);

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
      .catch((error) => logger.warn('Online friends lookup failed:', error.message));

    // Handle explicit request for online users (useful for reconnection)
    socket.on('users:getOnline', () => {
      getVisibleOnlineUserIds(socket.userId)
        .then((userIds) => socket.emit('users:online', userIds))
        .catch((error) => logger.warn('Online friends refresh failed:', error.message));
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

    // Handle request for a friend's online status without exposing arbitrary IDs.
    socket.on('user:checkStatus', async (userId) => {
      try {
        const friendships = await getDirectPeerState(userId);
        if (!friendships?.some((friendship) => friendship.status === 'accepted')) return;
        socket.emit('user:status', { userId, isOnline: onlineUsers.has(userId) });
      } catch (error) {
        logger.warn('Friend status lookup failed:', error.message);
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
        logger.warn('Friend presence subscription failed:', error.message);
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
        const room = await prisma.room.findUnique({ where: { id: roomId }, select: { ownerId: true } });
        const membership = await prisma.roomMember.findFirst({
          where: { roomId, userId: socket.userId, status: 'active' },
          select: { id: true },
        });
        if (!room || (room.ownerId !== socket.userId && !membership)) return;
        socket.join(roomId);
        logger.info(`User ${socket.username} joined room: ${roomId}`);
        if (!roomPresence.has(roomId)) roomPresence.set(roomId, new Map());
        const roomUsers = roomPresence.get(roomId);
        const wasOnline = roomUsers.has(socket.userId);
        if (!wasOnline) roomUsers.set(socket.userId, new Set());
        roomUsers.get(socket.userId).add(socket.id);
        const roomOnlineUsers = getRoomOnlineUsers(roomId);
        socket.emit('room:online_users', { roomId, users: roomOnlineUsers });
        if (!wasOnline) {
          socket.to(roomId).emit('user:online', {
            userId: socket.userId,
            username: socket.username
          });
        }
      } catch (error) {
        logger.warn('Room join failed:', error.message);
      }
    };
    socket.on('join_room', joinRoom);
    socket.on('room:join', joinRoom);

    // Leave room
    socket.on('room:leave', (roomId) => {
      socket.leave(roomId);
      logger.info(`User ${socket.username} left room: ${roomId}`);
      
      // Keep the user online in this room while another device remains joined.
      if (removeRoomSocket(roomId, socket)) {
        socket.to(roomId).emit('user:offline', {
          userId: socket.userId,
          username: socket.username
        });
      }
    });

    // Presence is room-scoped data. Require both a current membership and an
    // authenticated room-channel subscription before returning it.
    socket.on('room:getOnlineUsers', async (roomId, callback) => {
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

        const users = getRoomOnlineUsers(roomId);
        if (typeof callback === 'function') {
          callback({ success: true, roomId, users });
        } else {
          socket.emit('room:online_users', { roomId, users });
        }
      } catch (error) {
        logger.warn('Room presence lookup failed:', error.message);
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
        userId: socket.userId,
        username: socket.username,
        avatar: socket.avatar,
        isTyping
      });
    });

    // Room-chat reactions are transient UI events. Broadcast them to every
    // member currently in the room; clients keep the reaction state for the
    // open conversation and can reconcile it with the message history later.
    socket.on('chat:reaction', ({ roomId, messageId, emoji, action }) => {
      if (!roomId || !messageId || !emoji || !['add', 'remove'].includes(action) || !socket.rooms.has(roomId)) return;
      (async () => {
        const room = await prisma.room.findUnique({ where: { id: roomId }, select: { ownerId: true } });
        const membership = await prisma.roomMember.findFirst({
          where: { roomId, userId: socket.userId, status: 'active' },
          select: { id: true },
        });
        if (!room || (room.ownerId !== socket.userId && !membership)) return;
        const message = await prisma.chatMessage.findFirst({ where: { id: messageId, roomId }, select: { reactions: true, userId: true } });
        if (!message) return;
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
          }).catch(error => logger.warn('Reaction push failed:', error.message));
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
      })().catch((error) => logger.error('[chat:reaction] persistence failed:', error.message));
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
        logger.warn('Direct-message typing authorization failed:', error.message);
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
        }).catch(error => logger.warn('Reaction push failed:', error.message));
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
            read: false
          },
          data: { read: true }
        });
        if (result.count === 0) return;

        socket.to(`user:${senderId}`).emit('dm:read', {
          readBy: socket.userId,
          readAt: new Date().toISOString()
        });
      } catch (error) {
        logger.error('[dm:read] DB persist failed:', error.message);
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
            deliveredAt: null,
          },
          select: { id: true },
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
            deliveredAt: null,
          },
          data: { deliveredAt },
        });
        if (result.count === 0) return;

        socket.to(`user:${senderId}`).emit('dm:delivered', {
          messageIds: deliveredIds,
          deliveredAt: deliveredAt.toISOString(),
        });
      } catch (error) {
        logger.warn('Direct message delivery acknowledgement failed:', error.message);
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

    // Acknowledge only messages in a room the user currently belongs to.
    socket.on('message:ack', async ({ messageId, roomId, status } = {}) => {
      try {
        const authorizedMessageIds = await authorizeRoomAcknowledgement(roomId, [messageId], status);
        if (authorizedMessageIds.length !== 1) return;

        logger.info(`[ACK] ${socket.username}: ${messageId} - ${status}`);
        socket.to(roomId).emit('message:status', {
          messageId,
          userId: socket.userId,
          status,
        });
      } catch (error) {
        logger.warn('Room message acknowledgement failed:', error.message);
      }
    });

    // Batch ACK for multiple messages (more efficient)
    socket.on('message:batch_ack', async ({ messageIds, roomId, status } = {}) => {
      try {
        const authorizedMessageIds = await authorizeRoomAcknowledgement(roomId, messageIds, status);
        if (authorizedMessageIds.length === 0) return;

        logger.info(`[ACK] ${socket.username}: Batch ${authorizedMessageIds.length} messages - ${status}`);
        socket.to(roomId).emit('message:batch_status', {
          messageIds: authorizedMessageIds,
          userId: socket.userId,
          status,
        });
      } catch (error) {
        logger.warn('Room batch acknowledgement failed:', error.message);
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

        logger.info(`[Sync] ${socket.username}: Room ${roomId} sync from ${lastReadMessageId || 'beginning'}`);

        // Send any missed messages since lastReadMessageId
        // Client should handle fetching from server
        socket.emit('room:synced', {
          roomId,
          acknowledgedAt: new Date().toISOString()
        });
      } catch (error) {
        logger.warn('Room sync authorization failed:', error.message);
      }
    });

    // Handle disconnect
    socket.on('disconnect', async () => {
      logger.info(`User disconnected: ${socket.username} (${socket.userId})`);
      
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
          io.to(roomId).emit('user:offline', {
            userId: socket.userId,
            username: socket.username
          });
        }
      }
    });

    // Error handling
    socket.on('error', (error) => {
      logger.error(`Socket error for user ${socket.username}:`, error);
    });
  });

  return io;
};
