const express = require('express');
const router = express.Router();
const { protect } = require('../middleware/auth');
const { prisma } = require('../config/database');
const NotificationService = require('../services/notificationService');
const PushNotificationService = require('../services/pushNotificationService');
const logger = require('../utils/logger');
const { evaluateAndUnlock } = require('../services/trophyService');
const { isBlocked, blockedResponse } = require('../utils/blocking');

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

router.use(protect, async (req, res, next) => {
  const parts = req.path.split('/').filter(Boolean);
  const friendId = parts[0] === 'read'
    ? parts[1]
    : (parts[0] === 'conversations' ? parts[1] : (parts[0] === 'message' ? null : parts[0]));
  if (!friendId || friendId === 'unread-count') return next();
  if (friendId && await isBlocked(req.user.id, friendId)) return blockedResponse(res);
  next();
});

function fireTrophyCheck(userId) {
  if (!userId) return;
  evaluateAndUnlock(userId).catch(() =>
    logger.error('Trophy evaluation failed'),
  );
}

function hasDeletedFor(deletedFor, userId) {
  return Boolean(deletedFor && deletedFor.split(',').map(id => id.trim()).includes(userId));
}

function addDeletedFor(deletedFor, userId) {
  return hasDeletedFor(deletedFor, userId)
    ? deletedFor
    : [deletedFor, userId].filter(Boolean).join(',');
}

function parseNotificationData(value) {
  if (value && typeof value === 'object') return value;
  if (typeof value !== 'string') return {};
  try { return JSON.parse(value); } catch { return {}; }
}

async function markConversationNotificationsRead(userId, friendId) {
  const rows = await prisma.notification.findMany({
    where: { userId, type: 'direct_message', read: false },
    select: { id: true, data: true },
  });
  const ids = rows
    .filter(row => {
      const data = parseNotificationData(row.data);
      return data.senderId === friendId || data.friendId === friendId;
    })
    .map(row => row.id);
  if (ids.length === 0) return 0;
  await prisma.notification.updateMany({
    where: { id: { in: ids } },
    data: { read: true, readAt: new Date() },
  });
  return ids.length;
}

// @route   GET /api/direct-messages/conversations
// @desc    Get user's conversations (list of friends with last message)
// @access  Private
// COMPATIBLE: Works with both SQLite and PostgreSQL
router.get('/conversations', protect, async (req, res, next) => {
  try {
    const userId = req.user.id;

    // Get all accepted friendships
    // Get all friendships (both accepted and pending)
    const friendships = await prisma.friend.findMany({
      where: {
        OR: [
          { fromUserId: userId },
          { toUserId: userId }
        ]
      },
      include: {
        fromUser: { select: { id: true, username: true, avatar: true, coverImage: true } },
        toUser: { select: { id: true, username: true, avatar: true, coverImage: true } }
      }
    });
    const blocks = await prisma.userBlock.findMany({
      where: { OR: [{ blockerId: userId }, { blockedId: userId }] },
      select: { blockerId: true, blockedId: true },
    });
    const blockedIds = new Set(blocks.map(b => b.blockerId === userId ? b.blockedId : b.blockerId));
    const visibleFriendships = friendships.filter(f => !blockedIds.has(f.fromUserId === userId ? f.toUserId : f.fromUserId));

    // Separate friendships
    const acceptedFriendships = visibleFriendships.filter(f => f.status === 'accepted' || f.status === 'removed');
    const pendingRequests = visibleFriendships.filter(f => f.status === 'pending');

    // Build list of all counterpart user ids (accepted+removed+pending) so we can compute last message/unread uniformly
    const acceptedIds = acceptedFriendships.map(f => (f.fromUserId === userId ? f.toUserId : f.fromUserId));
    const pendingIds = pendingRequests.map(f => (f.fromUserId === userId ? f.toUserId : f.fromUserId));
    const allCounterpartIds = Array.from(new Set([...acceptedIds, ...pendingIds]));
    const preferences = allCounterpartIds.length > 0
      ? await prisma.conversationPreference.findMany({
          where: { userId, friendId: { in: allCounterpartIds } },
        })
      : [];
    const preferenceByFriendId = new Map(preferences.map(preference => [preference.friendId, preference]));

    // Fetch the latest message per counterpart and unread counts in two targeted queries,
    // instead of pulling up to 200 messages and processing them in JS.
    const lastMessageMap = new Map();
    const unreadCountMap = new Map();

    if (allCounterpartIds.length > 0) {
      // One query per counterpart for the latest message (parallelised).
      // This is bounded by the number of friends (typically small) and each query
      // uses the indexed (fromUserId, toUserId, createdAt) path — far cheaper than
      // a single cross-user scan with take:200.
      const [latestMessages, unreadGroups] = await Promise.all([
        // Latest message per friend: fetch 1 row per counterpart in parallel
        Promise.all(
          allCounterpartIds.map(otherId =>
            prisma.directMessage.findFirst({
              where: {
                AND: [
                  {
                    OR: [
                      { fromUserId: userId, toUserId: otherId },
                      { toUserId: userId, fromUserId: otherId },
                    ],
                  },
                  {
                    OR: [
                      { deletedFor: null },
                      { NOT: { deletedFor: { contains: userId } } },
                    ],
                  },
                ],
              },
              orderBy: { createdAt: 'desc' },
            }).then(msg => ({ otherId, msg }))
          )
        ),
        // Unread count per friend: one aggregation query for all counterparts at once
        prisma.directMessage.groupBy({
          by: ['fromUserId'],
          where: {
            fromUserId: { in: allCounterpartIds },
            toUserId: userId,
            read: false,
            OR: [
              { deletedFor: null },
              { NOT: { deletedFor: { contains: userId } } },
            ],
          },
          _count: { id: true },
        }),
      ]);

      for (const { otherId, msg } of latestMessages) {
        if (msg) lastMessageMap.set(otherId, msg);
      }
      for (const group of unreadGroups) {
        unreadCountMap.set(group.fromUserId, group._count.id);
      }
    }

    // Add pending requests as conversations with request status (lastMessage comes from DM if available)
    const pendingConversations = pendingRequests.map(req => {
      const otherUserId = req.fromUserId === userId ? req.toUserId : req.fromUserId;
      const otherUser = req.fromUserId === userId ? req.toUser : req.fromUser;
      const isSentByMe = req.fromUserId === userId;
      const lastMessage = lastMessageMap.get(otherUserId);
      const unreadCount = unreadCountMap.get(otherUserId) || (isSentByMe ? 0 : 1);
      const preference = preferenceByFriendId.get(otherUserId);

      return {
        friend: { ...otherUser, _id: otherUser.id },
        lastMessage: lastMessage ? { ...lastMessage, _id: lastMessage.id, message: lastMessage.content } : null,
        unreadCount,
        isPinned: preference?.pinned || false,
        isMuted: preference?.muted || false,
        requestStatus: isSentByMe ? 'pending_sent' : 'pending_received',
        requestId: req.id,
        requestMessage: req.message || null
      };
    });

    // Build conversations from accepted friendships
    const acceptedConversations = acceptedFriendships.map(friendship => {
      const friendId = friendship.fromUserId === userId ? friendship.toUserId : friendship.fromUserId;
      const friendData = friendship.fromUserId === userId ? friendship.toUser : friendship.fromUser;
      const lastMessage = lastMessageMap.get(friendId);
      const unreadCount = unreadCountMap.get(friendId) || 0;
      const preference = preferenceByFriendId.get(friendId);

      return {
        friend: { ...friendData, _id: friendData.id },
        lastMessage: lastMessage ? { 
          ...lastMessage, 
          _id: lastMessage.id, 
          message: lastMessage.content 
        } : null,
        unreadCount,
        isPinned: preference?.pinned || false,
        isMuted: preference?.muted || false,
        // Preserve friendship status so clients can distinguish 'accepted' vs 'removed'
        requestStatus: friendship.status
      };
    });

    // Combine accepted and pending conversations
    let conversations = [...acceptedConversations, ...pendingConversations];

    // Calculate total unread
    const totalUnread = conversations.reduce((sum, c) => sum + c.unreadCount, 0);

    // Pinned conversations always lead; the rest remain newest-first.
    conversations.sort((a, b) => {
      if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
      const aTime = a.lastMessage?.createdAt || 0;
      const bTime = b.lastMessage?.createdAt || 0;
      return new Date(bTime) - new Date(aTime);
    });

    res.json({ success: true, conversations, totalUnread });
  } catch (error) {
    next(error);
  }
});

// @route   PUT /api/direct-messages/conversations/:friendId/preferences
// @desc    Update the current user's direct-message preferences for one friend
// @access  Private
router.put('/conversations/:friendId/preferences', protect, async (req, res, next) => {
  try {
    const userId = req.user.id;
    const { friendId } = req.params;
    const { pinned, muted } = req.body;

    if (pinned === undefined && muted === undefined) {
      return res.status(400).json({ success: false, message: 'Provide a pin or mute preference' });
    }
    if ((pinned !== undefined && typeof pinned !== 'boolean') || (muted !== undefined && typeof muted !== 'boolean')) {
      return res.status(400).json({ success: false, message: 'Conversation preferences must be boolean values' });
    }

    const friendship = await prisma.friend.findFirst({
      where: {
        status: { in: ['accepted', 'pending', 'removed'] },
        OR: [
          { fromUserId: userId, toUserId: friendId },
          { fromUserId: friendId, toUserId: userId },
        ],
      },
      select: { id: true },
    });
    if (!friendship) {
      return res.status(404).json({ success: false, message: 'Conversation not found' });
    }

    const preference = await prisma.conversationPreference.upsert({
      where: { userId_friendId: { userId, friendId } },
      create: { userId, friendId, ...(pinned !== undefined ? { pinned } : {}), ...(muted !== undefined ? { muted } : {}) },
      update: { ...(pinned !== undefined ? { pinned } : {}), ...(muted !== undefined ? { muted } : {}) },
    });

    res.json({ success: true, preference });
  } catch (error) {
    next(error);
  }
});

// @route   GET /api/direct-messages/unread-count
// @desc    Get total unread message count across all conversations
// @access  Private
router.get('/unread-count', protect, async (req, res, next) => {
  try {
    const userId = req.user.id;

    const unreadCount = await prisma.directMessage.count({
      where: {
        toUserId: userId,
        read: false,
        OR: [
          { deletedFor: null },
          { NOT: { deletedFor: { contains: userId } } }
        ]
      }
    });

    res.json({ success: true, unreadCount });
  } catch (error) {
    next(error);
  }
});

// @route   GET /api/direct-messages/:friendId
// @desc    Get messages with a specific friend (supports Delta Sync with last_id)
// @access  Private
router.get('/:friendId', protect, async (req, res, next) => {
  try {
    const userId = req.user.id;
    const friendId = req.params.friendId;
    const { last_id, limit = 100 } = req.query;
    const pageSize = Math.min(Math.max(parseInt(limit, 10) || 100, 1), 100);

    // Verify relationship exists (accepted OR pending OR removed)
    const friendship = await prisma.friend.findFirst({
      where: {
        status: { in: ['accepted', 'pending', 'removed'] },
        OR: [
          { fromUserId: userId, toUserId: friendId },
          { fromUserId: friendId, toUserId: userId }
        ]
      }
    });

    if (!friendship) {
      return res.status(403).json({ success: false, message: 'Not friends with this user' });
    }

    // Build where clause - Delta Sync support + deletedFor filtering
    const whereClause = {
      AND: [
        {
          OR: [
            { fromUserId: userId, toUserId: friendId },
            { fromUserId: friendId, toUserId: userId }
          ]
        },
        {
          OR: [
            { deletedFor: null },
            { NOT: { deletedFor: { contains: userId } } }
          ]
        }
      ]
    };

    // DELTA SYNC: If last_id provided, only fetch messages after that
    let isDeltaSync = false;
    if (last_id) {
      const lastMessage = await prisma.directMessage.findUnique({
        where: { id: String(last_id) },
        select: { createdAt: true }
      });
      
      if (lastMessage) {
        whereClause.AND.push({ createdAt: { gt: lastMessage.createdAt } });
        isDeltaSync = true;
        console.log(`[Delta Sync] DM ${friendId}: Fetching messages after ${last_id}`);
      }
    }

    // Get messages using the properly built whereClause (includes delta sync + deletedFor filter)
    const messages = await prisma.directMessage.findMany({
      where: whereClause,
      include: {
        fromUser: { select: { id: true, username: true } },
        toUser: { select: { id: true, username: true } }
      },
      // An initial load must return the latest window, not the oldest history.
      // Delta requests continue forward from the supplied message.
      orderBy: { createdAt: isDeltaSync ? 'asc' : 'desc' },
      take: pageSize
    });

    if (!isDeltaSync) messages.reverse();

    // Mark messages from friend as read (idempotent) only if relationship is accepted.
    // While pending/removed, we avoid toggling read state to reduce UI thrash.
    if (friendship.status === 'accepted') {
      const result = await prisma.directMessage.updateMany({
        where: {
          fromUserId: friendId,
          toUserId: userId,
          read: false
        },
        data: { read: true }
      });

      const markedNotifications = await markConversationNotificationsRead(userId, friendId);
      const io = req.app.get('io');
      if (io && result.count > 0) {
        io.to(`user:${friendId}`).emit('dm:read', {
          readBy: userId,
          readAt: new Date().toISOString()
        });
      }
      if (io && markedNotifications > 0) {
        io.to(`user:${userId}`).emit(
          'notification:counts',
          await NotificationService.getUnreadSummary(userId),
        );
      }
    }

    // Format for frontend
    const formattedMessages = messages.map(m => ({
      ...m,
      _id: m.id,
      message: m.content,
      sender: { ...m.fromUser, _id: m.fromUser.id },
      recipient: { ...m.toUser, _id: m.toUser.id },
      isRead: m.read,
      replyTo: m.replyToText ? { _id: m.replyToId, message: m.replyToText } : null,
      reactions: parseReactions(m.reactions)
    }));

    res.json({ 
      success: true, 
      messages: formattedMessages,
      deltaSync: isDeltaSync,
      syncFrom: last_id || null
    });
  } catch (error) {
    next(error);
  }
});

// @route   PUT /api/direct-messages/read/:friendId
// @desc    Mark all messages from friend as read
// @access  Private
router.put('/read/:friendId', protect, async (req, res, next) => {
  try {
    const userId = req.user.id;
    const friendId = req.params.friendId;

    const friendship = await prisma.friend.findFirst({
      where: {
        status: { in: ['accepted', 'pending', 'removed'] },
        OR: [
          { fromUserId: userId, toUserId: friendId },
          { fromUserId: friendId, toUserId: userId },
        ],
      },
      select: { id: true },
    });
    if (!friendship) {
      return res.status(403).json({ success: false, message: 'Not friends with this user' });
    }

    const result = await prisma.directMessage.updateMany({
      where: {
        fromUserId: friendId,
        toUserId: userId,
        read: false
      },
      data: { read: true }
    });

    const markedNotifications = result.count > 0
      ? await markConversationNotificationsRead(userId, friendId)
      : 0;

    // Notify sender via socket
    const io = req.app.get('io');
    if (io && result.count > 0) {
      io.to(`user:${friendId}`).emit('dm:read', {
        readBy: userId,
        readAt: new Date().toISOString()
      });
    }
    if (io && markedNotifications > 0) {
      io.to(`user:${userId}`).emit(
        'notification:counts',
        await NotificationService.getUnreadSummary(userId),
      );
    }

    res.json({ success: true, markedRead: result.count });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/direct-messages/delivered
// @desc    Ack that the caller's device received these messages. Distinct from
//          `read`, which means the recipient opened the conversation.
// @access  Private (conversation participant)
router.post('/delivered', protect, async (req, res, next) => {
  try {
    const userId = req.user.id;
    const ids = Array.isArray(req.body?.messageIds) ? req.body.messageIds : [];
    const clean = [...new Set(ids.filter(id => typeof id === 'string' && id.length > 0))].slice(0, 200);
    if (clean.length === 0) {
      return res.status(400).json({ success: false, message: 'messageIds is required' });
    }

    const messages = await prisma.directMessage.findMany({
      where: {
        id: { in: clean },
        toUserId: userId,
        read: false,
        deliveredAt: null,
      },
      select: { id: true, fromUserId: true },
    });
    if (messages.length === 0) {
      return res.json({ success: true, delivered: 0 });
    }

    const senderIds = [...new Set(messages.map(message => message.fromUserId))];
    const blocks = await prisma.userBlock.findMany({
      where: {
        OR: [
          { blockerId: userId, blockedId: { in: senderIds } },
          { blockedId: userId, blockerId: { in: senderIds } },
        ],
      },
      select: { blockerId: true, blockedId: true },
    });
    const blockedIds = new Set(blocks.map(block =>
      block.blockerId === userId ? block.blockedId : block.blockerId,
    ));
    const eligibleMessages = messages.filter(message => !blockedIds.has(message.fromUserId));
    if (eligibleMessages.length === 0) {
      return res.json({ success: true, delivered: 0 });
    }

    // Only persist and acknowledge messages addressed to this user from
    // unblocked senders. Delivery is idempotent and cannot be forged by ID.
    const deliveredAt = new Date();
    const eligibleIds = eligibleMessages.map(message => message.id);
    const result = await prisma.directMessage.updateMany({
      where: {
        id: { in: eligibleIds },
        toUserId: userId,
        read: false,
        deliveredAt: null,
      },
      data: { deliveredAt },
    });

    if (result.count > 0) {
      const bySender = new Map();
      eligibleMessages.forEach(message => {
        if (!bySender.has(message.fromUserId)) bySender.set(message.fromUserId, []);
        bySender.get(message.fromUserId).push(message.id);
      });

      const io = req.app.get('io');
      bySender.forEach((messageIds, senderId) => {
        io?.to(`user:${senderId}`).emit('dm:delivered', {
          messageIds,
          by: userId,
          deliveredAt: deliveredAt.toISOString(),
        });
      });
    }

    return res.json({ success: true, delivered: result.count });
  } catch (error) {
    next(error);
  }
});

// @route   DELETE /api/direct-messages/message/:messageId?scope=me|everyone
// @desc    Hide one direct message for the current user or permanently delete a sent message
// @access  Private (conversation participant; sender only for everyone)
// Matches WhatsApp: a sent message can only be retracted for everyone within
// two days. Without a window, someone can delete evidence long after the fact.
const DELETE_EVERYONE_WINDOW_MS = 2 * 24 * 60 * 60 * 1000;

router.delete('/message/:messageId', protect, async (req, res, next) => {
  try {
    const userId = req.user.id;
    const scope = req.query.scope === 'everyone' ? 'everyone' : 'me';
    const message = await prisma.directMessage.findUnique({
      where: { id: req.params.messageId },
      select: { id: true, fromUserId: true, toUserId: true, deletedFor: true, createdAt: true },
    });

    if (!message || (message.fromUserId !== userId && message.toUserId !== userId)) {
      return res.status(404).json({ success: false, message: 'Message not found' });
    }

    if (scope === 'everyone' && message.fromUserId !== userId) {
      return res.status(403).json({ success: false, message: 'Only the sender can delete this message for everyone' });
    }
    if (scope === 'everyone' && Date.now() - new Date(message.createdAt).getTime() > DELETE_EVERYONE_WINDOW_MS) {
      return res.status(403).json({
        success: false,
        code: 'DELETE_WINDOW_PASSED',
        message: 'You can only delete a message for everyone within 2 days of sending it',
        deleteWindowExpiresAt: new Date(new Date(message.createdAt).getTime() + DELETE_EVERYONE_WINDOW_MS).toISOString()
      });
    }

    const io = req.app.get('io');
    if (scope === 'everyone') {
      await prisma.directMessage.delete({ where: { id: message.id } });
      const payload = { messageId: message.id, scope: 'everyone' };
      io?.to(`user:${message.fromUserId}`).emit('dm:message_deleted', payload);
      io?.to(`user:${message.toUserId}`).emit('dm:message_deleted', payload);
    } else {
      await prisma.directMessage.update({
        where: { id: message.id },
        data: { deletedFor: addDeletedFor(message.deletedFor, userId) },
      });
      // Send the current user's other devices the same local-hide instruction.
      io?.to(`user:${userId}`).emit('dm:message_deleted', { messageId: message.id, scope: 'me', userId });
    }

    return res.json({ success: true, messageId: message.id, scope });
  } catch (error) {
    next(error);
  }
});

// @route   DELETE /api/direct-messages/:friendId
// @desc    Clear direct message history with a specific friend (soft delete for current user only)
// @access  Private
router.delete('/:friendId', protect, async (req, res, next) => {
  try {
    const userId = req.user.id;
    const friendId = req.params.friendId;

    // Verify friendship exists
    const friendship = await prisma.friend.findFirst({
      where: {
        status: 'accepted',
        OR: [
          { fromUserId: userId, toUserId: friendId },
          { fromUserId: friendId, toUserId: userId }
        ]
      }
    });

    if (!friendship) {
      return res.status(403).json({ success: false, message: 'Not friends with this user' });
    }

    // Soft delete: append current userId into deletedFor string (comma-separated).
    // This way the other user still sees their messages. If both users deleted, we hard delete.
    const messages = await prisma.directMessage.findMany({
      where: {
        OR: [
          { fromUserId: userId, toUserId: friendId },
          { fromUserId: friendId, toUserId: userId }
        ]
      },
      select: { id: true, deletedFor: true }
    });

    // Update each message to add current user to deletedFor
    // If both users have deleted, permanently remove the message from DB
    let updatedCount = 0;
    let permanentlyDeletedCount = 0;
    
    const hasId = (csv, id) => {
      if (!csv) return false;
      return csv.split(',').map(s => s.trim()).filter(Boolean).includes(id);
    };

    for (const msg of messages) {
      const deletedForStr = msg.deletedFor || '';
      const alreadyDeletedByMe = hasId(deletedForStr, userId);
      if (alreadyDeletedByMe) continue;

      const alreadyDeletedByOther = hasId(deletedForStr, friendId);
      if (alreadyDeletedByOther) {
        await prisma.directMessage.delete({ where: { id: msg.id } });
        permanentlyDeletedCount++;
        continue;
      }

      const newDeletedFor = deletedForStr ? `${deletedForStr},${userId}` : userId;
      await prisma.directMessage.update({
        where: { id: msg.id },
        data: { deletedFor: newDeletedFor }
      });
      updatedCount++;
    }

    logger.info('Direct-message history cleared for current user');
    res.json({ 
      success: true, 
      deleted: updatedCount + permanentlyDeletedCount, 
      message: 'Chat history cleared for you' 
    });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/direct-messages/:friendId
// @desc    Send message to friend
// @access  Private
router.post('/:friendId', protect, async (req, res, next) => {
  try {
    const { message, replyTo, mediaUrl, mediaType, mediaName, mediaSize, forwardId } = req.body;
    const userId = req.user.id;
    const friendId = req.params.friendId;

    if (userId === friendId) {
      return res.status(400).json({ success: false, message: 'You cannot message yourself' });
    }

    // Forwarding: the server resolves the source and copies its body and media, so
    // the client only sends the id. `forwarded` is derived from the source's
    // owner, so it can be neither forged nor stripped. Your own message forwarded
    // stays unlabelled, because it is still yours.
    let text = typeof message === 'string' ? message.trim() : '';
    let finalMediaUrl = mediaUrl || null;
    let finalMediaType = mediaType || null;
    let finalMediaName = mediaName || null;
    let finalMediaSize = typeof mediaSize === 'number' ? mediaSize : null;
    let isForwarded = false;

    if (forwardId) {
      // Attachment and forwardId are mutually exclusive: a forward takes its body
      // and media from the source, so a simultaneously supplied attachment would
      // be silently discarded. Reject rather than quietly drop one of them.
      if (mediaUrl) {
        return res.status(400).json({
          success: false,
          message: 'Cannot forward and attach a new file in the same message',
        });
      }

      // The source may have come from a room or another DM, so both are checked.
      const [roomSource, dmSource] = await Promise.all([
        prisma.chatMessage.findUnique({
          where: { id: forwardId },
          select: {
            content: true, mediaUrl: true, mediaType: true,
            mediaName: true, mediaSize: true, userId: true, roomId: true,
          },
        }),
        prisma.directMessage.findUnique({
          where: { id: forwardId },
          // fromUserId, not senderId: that field does not exist on the model, and
          // the typo made every forward sourced from a DM throw at this query.
          select: {
            content: true, mediaUrl: true, mediaType: true,
            mediaName: true, mediaSize: true, fromUserId: true,
          },
        }),
      ]);

      const source = roomSource || dmSource;
      if (!source) {
        return res.status(404).json({ success: false, message: 'Message to forward was not found.' });
      }

      // A room message may only be forwarded out by someone who can actually read
      // that room. Without this, a former member holding an old message id could
      // pull room content into a DM, bypassing the read restriction entirely.
      if (roomSource) {
        const [membership, roomOwner] = await Promise.all([
          prisma.roomMember.findUnique({
            where: { roomId_userId: { roomId: roomSource.roomId, userId } },
            select: { status: true },
          }),
          prisma.room.findUnique({
            where: { id: roomSource.roomId },
            select: { ownerId: true },
          }),
        ]);
        const isMember = membership?.status === 'active' || roomOwner?.ownerId === userId;
        if (!isMember) {
          return res.status(403).json({
            success: false,
            message: 'You cannot forward messages from a room you are not a member of',
          });
        }
      }

      const ownerId = roomSource ? roomSource.userId : dmSource.fromUserId;
      text = source.content || '';
      finalMediaUrl = source.mediaUrl;
      finalMediaType = source.mediaType;
      finalMediaName = source.mediaName;
      finalMediaSize = source.mediaSize;
      isForwarded = ownerId !== userId;

      // Track how often a message has travelled. Nothing reads this yet; it exists
      // so a "Forwarded many times" label can be added later without a migration.
      const counter = roomSource ? prisma.chatMessage : prisma.directMessage;
      await counter.update({
        where: { id: forwardId },
        data: { forwardCount: { increment: 1 } },
      }).catch(() => { /* counting is best-effort and must never fail a forward */ });
    }

    // Text is optional only when the message carries a photo or document.
    if (text.length === 0 && !finalMediaUrl) {
      return res.status(400).json({ success: false, message: 'Message cannot be empty' });
    }
    if (finalMediaUrl && !finalMediaType) {
      return res.status(400).json({ success: false, message: 'Attachment type is required' });
    }

    const recipient = await prisma.user.findUnique({
      where: { id: friendId },
      select: { id: true, username: true },
    });
    if (!recipient) {
      return res.status(404).json({ success: false, message: 'Recipient not found' });
    }

    // Find relationship row if it exists (either direction)
    let friendship = await prisma.friend.findFirst({
      where: {
        OR: [
          { fromUserId: userId, toUserId: friendId },
          { fromUserId: friendId, toUserId: userId }
        ]
      }
    });

    // WhatsApp-style message requests:
    // - If accepted: send normally
    // - If pending: requester can send up to 2 messages, recipient cannot send until accepted
    // - If removed/rejected/no row: create/convert to pending and allow requester to send up to 2
    const MAX_PENDING_MESSAGES = 2;
    const now = new Date();

    // Helper: ensure pending request exists where current user is requester
    const ensurePendingFromMe = async () => {
      if (friendship && friendship.status === 'pending') {
        if (friendship.fromUserId !== userId) {
          return { ok: false, error: 'WAITING_FOR_YOU_TO_ACCEPT' };
        }
        return { ok: true };
      }

      if (friendship && (friendship.status === 'removed' || friendship.status === 'rejected')) {
        friendship = await prisma.friend.update({
          where: { id: friendship.id },
          data: { fromUserId: userId, toUserId: friendId, status: 'pending', message: null }
        });
      }

      if (!friendship) {
        friendship = await prisma.friend.create({
          data: { fromUserId: userId, toUserId: friendId, status: 'pending', message: null }
        });
      }

      // Emit request events (recipient sees banner, sender gets confirmation)
      const io = req.app.get('io');
      if (io) {
        io.to(`user:${friendId}`).emit('friend:request', {
          request: { ...friendship, _id: friendship.id },
          requester: { _id: userId, username: req.user.username },
          message: null
        });
        const recipient = await prisma.user.findUnique({
          where: { id: friendId },
          select: { username: true }
        }).catch(() => null);

        io.to(`user:${userId}`).emit('friend:request_sent', {
          request: { ...friendship, _id: friendship.id },
          recipientId: friendId,
          recipientUsername: recipient?.username || 'User'
        });
      }

      return { ok: true };
    };

    // Accepted: OK
    if (friendship?.status === 'accepted') {
      // continue
    } else {
      const ensured = await ensurePendingFromMe();
      if (!ensured.ok) {
        return res.status(403).json({ success: false, code: ensured.error });
      }

      // Enforce 2-message limit for requester during pending
      const since = friendship.updatedAt || friendship.createdAt;
      const sentCount = await prisma.directMessage.count({
        where: {
          fromUserId: userId,
          toUserId: friendId,
          createdAt: { gte: since }
        }
      });
      if (sentCount >= MAX_PENDING_MESSAGES) {
        return res.status(403).json({ success: false, code: 'PENDING_LIMIT', message: 'Waiting for acceptance' });
      }
    }

    // Resolve the quoted message so replies to attachments carry a label too.
    let replyToText = null;
    let replyToMediaType = null;
    let replyToMediaName = null;
    if (replyTo) {
      const replyMsg = await prisma.directMessage.findFirst({
        where: {
          id: replyTo,
          OR: [
            { fromUserId: userId, toUserId: friendId },
            { fromUserId: friendId, toUserId: userId },
          ],
        },
        select: { content: true, mediaType: true, mediaName: true }
      });
      replyToText = replyMsg?.content?.substring(0, 100) || null; // Limit to 100 chars
      replyToMediaType = replyMsg?.mediaType || null;
      replyToMediaName = replyMsg?.mediaName || null;
    }

    const dm = await prisma.directMessage.create({
      data: {
        fromUserId: userId,
        toUserId: friendId,
        content: text,
        forwarded: isForwarded,
        read: false,
        replyToId: replyTo || null,
        replyToText: replyToText,
        replyToMediaType: replyToMediaType,
        replyToMediaName: replyToMediaName,
        mediaUrl: finalMediaUrl,
        mediaType: finalMediaType,
        mediaName: finalMediaName,
        mediaSize: finalMediaSize
      },
      include: {
        fromUser: { select: { id: true, username: true } },
        toUser: { select: { id: true, username: true } }
      }
    });

    // Format for frontend
    const formattedDm = {
      ...dm,
      _id: dm.id,
      message: dm.content,
      sender: { ...dm.fromUser, _id: dm.fromUser.id },
      recipient: { ...dm.toUser, _id: dm.toUser.id },
      replyTo: replyToText ? { _id: replyTo, message: replyToText } : null
    };

    // Emit socket event
    const io = req.app.get('io');
    if (io) {
      io.to(`user:${friendId}`).emit('new_direct_message', formattedDm);
    }

    const preference = await prisma.conversationPreference.findUnique({
      where: { userId_friendId: { userId: friendId, friendId: userId } },
      select: { muted: true },
    });

    if (!preference?.muted) {
      const attachmentLabel = mediaType === 'image' ? 'Sent a photo' : 'Sent a document';
      const preview = text.length > 50
        ? `${text.substring(0, 50)}...`
        : (text || attachmentLabel);
      await NotificationService.createNotification({
        recipientId: friendId,
        type: 'direct_message',
        title: `Message from ${req.user.username}`,
        message: preview,
        entityId: dm.id,
        data: {
          messageId: dm.id,
          friendId: userId,
          senderId: userId,
          senderUsername: req.user.username,
        },
      });

      PushNotificationService.notifyDirectMessage(
        friendId,
        req.user.username,
        preview,
        userId,
        dm.id,
      ).catch(() => logger.error('Push notification failed for direct message'));
    }

    fireTrophyCheck(userId);

    res.json({ success: true, message: formattedDm });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
