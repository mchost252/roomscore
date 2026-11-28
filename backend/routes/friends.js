const express = require('express');
const router = express.Router();
const { protect } = require('../middleware/auth');
const { prisma } = require('../config/database');
const NotificationService = require('../services/notificationService');
const PushNotificationService = require('../services/pushNotificationService');
const logger = require('../utils/logger');
const { isBlocked, blockedResponse } = require('../utils/blocking');
const rateLimit = require('express-rate-limit');

const userSearchRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  keyGenerator: req => req.user.id,
  standardHeaders: true,
  legacyHeaders: false,
});

const containsUserId = (deletedFor, userId) =>
  Boolean(deletedFor?.split(',').some(id => id.trim() === userId));

// @route   POST /api/friends/request
// @desc    Send friend request
// @access  Private
router.post('/request', protect, async (req, res, next) => {
  try {
    const {
      recipientId,
      message: requestMessage,
      source: requestedSource,
    } = req.body;
    const requesterId = req.user.id;
    const requestText = typeof requestMessage === 'string' ? requestMessage.trim() : '';
    const source = ['search', 'room', 'invite', 'message'].includes(requestedSource)
      ? requestedSource
      : requestText ? 'message' : 'search';

    if (requesterId === recipientId) {
      return res.status(400).json({ success: false, message: 'Cannot send friend request to yourself' });
    }
    if (await isBlocked(requesterId, recipientId)) return blockedResponse(res);

    // Check if recipient exists
    const recipient = await prisma.user.findUnique({
      where: { id: recipientId }
    });
    if (!recipient) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    // Check if friendship already exists (in either direction)
    const existing = await prisma.friend.findFirst({
      where: {
        OR: [
          { fromUserId: requesterId, toUserId: recipientId },
          { fromUserId: recipientId, toUserId: requesterId }
        ]
      }
    });

    let friendRequest;
    let messageAttachedToExisting = false;

    if (existing) {
      if (existing.status === 'accepted') {
        return res.json({ success: true, friendRequest: { ...existing, _id: existing.id } });
      }

      if (existing.status === 'pending') {
        if (existing.fromUserId === requesterId) {
          if (requestText) {
            if (
              existing.firstMessageSentAt ||
              (existing.source === 'message' && existing.message)
            ) {
              if (existing.message === requestText) {
                return res.json({ success: true, friendRequest: { ...existing, _id: existing.id } });
              }
              return res.status(403).json({
                success: false,
                code: 'PENDING_LIMIT',
                message: 'Waiting for acceptance',
              });
            }
            const firstMessageSentAt = new Date();
            const claimed = await prisma.friend.updateMany({
              where: {
                id: existing.id,
                status: 'pending',
                firstMessageSentAt: null,
              },
              data: { message: requestText, firstMessageSentAt },
            });
            if (claimed.count !== 1) {
              const latest = await prisma.friend.findUnique({ where: { id: existing.id } });
              if (latest?.message === requestText) {
                return res.json({ success: true, friendRequest: { ...latest, _id: latest.id } });
              }
              return res.status(403).json({
                success: false,
                code: 'PENDING_LIMIT',
                message: 'Waiting for acceptance',
              });
            }
            friendRequest = { ...existing, message: requestText, firstMessageSentAt };
            messageAttachedToExisting = true;
          } else {
            return res.json({ success: true, friendRequest: { ...existing, _id: existing.id } });
          }
        }

        if (existing.fromUserId !== requesterId) {
          // Simultaneous requests are an explicit mutual-intent acceptance.
          friendRequest = await prisma.friend.update({
            where: { id: existing.id },
            data: { status: 'accepted', ignoredUntil: null },
          });
          const io = req.app.get('io');
          const acceptedNotification = {
            recipientId,
            type: 'friend_request_accepted',
            title: 'Friend Request Accepted',
            message: `${req.user.username} accepted your friend request`,
            entityId: friendRequest.id,
            data: { friendId: requesterId, senderId: requesterId },
          };
          await NotificationService.createNotification(acceptedNotification);
          PushNotificationService.notifyFriendAccepted(
            recipientId,
            req.user.username,
            requesterId,
          ).catch(() => logger.error('Push notification failed for friend acceptance'));

          io?.to(`user:${requesterId}`).emit('friend:accepted', {
            requestId: friendRequest.id,
            friend: { _id: recipientId, username: recipient.username },
          });
          io?.to(`user:${recipientId}`).emit('friend:accepted', {
            requestId: friendRequest.id,
            friend: { _id: requesterId, username: req.user.username },
          });
          return res.json({ success: true, friendRequest: { ...friendRequest, _id: friendRequest.id } });
        }
      }

      if (existing.status === 'ignored' && existing.fromUserId === requesterId &&
          existing.ignoredUntil && existing.ignoredUntil > new Date()) {
        if (requestText && existing.message !== requestText) {
          return res.status(403).json({
            success: false,
            code: 'PENDING_LIMIT',
            message: 'Waiting for acceptance',
          });
        }
        // Keep the sender-facing state indistinguishable from a pending request.
        return res.json({
          success: true,
          friendRequest: { ...existing, status: 'pending', _id: existing.id },
        });
      }

      if (existing.status === 'ignored' && existing.fromUserId !== requesterId &&
          existing.ignoredUntil && existing.ignoredUntil > new Date()) {
        const pendingOutgoing = await prisma.friend.count({
          where: { fromUserId: requesterId, status: 'pending' },
        });
        if (pendingOutgoing >= 20) {
          return res.status(429).json({
            success: false,
            code: 'PENDING_REQUEST_LIMIT',
            message: 'You have too many pending requests',
          });
        }
        friendRequest = await prisma.friend.update({
          where: { id: existing.id },
          data: {
            fromUserId: requesterId,
            toUserId: recipientId,
            status: 'pending',
            message: requestText || null,
            firstMessageSentAt: requestText ? new Date() : null,
            source,
            ignoredUntil: null,
          },
        });
      }

      // Reuse a closed relationship row only after its ignore cooldown expires.
      if (!friendRequest && ['rejected', 'removed', 'ignored'].includes(existing.status)) {
        const pendingOutgoing = await prisma.friend.count({
          where: { fromUserId: requesterId, status: 'pending' },
        });
        if (pendingOutgoing >= 20) {
          return res.status(429).json({
            success: false,
            code: 'PENDING_REQUEST_LIMIT',
            message: 'You have too many pending requests',
          });
        }
        friendRequest = await prisma.friend.update({
          where: { id: existing.id },
          data: {
            fromUserId: requesterId,
            toUserId: recipientId,
            status: 'pending',
            message: requestText || null,
            firstMessageSentAt: requestText ? new Date() : null,
            source,
            ignoredUntil: null,
          },
        });
      }
    }

    // No existing friendship row – create a new one
    if (!friendRequest) {
      const pendingOutgoing = await prisma.friend.count({
        where: { fromUserId: requesterId, status: 'pending' },
      });
      if (pendingOutgoing >= 20) {
        return res.status(429).json({
          success: false,
          code: 'PENDING_REQUEST_LIMIT',
          message: 'You have too many pending requests',
        });
      }
      try {
        friendRequest = await prisma.friend.create({
          data: {
            message: requestText || null,
            fromUserId: requesterId,
            toUserId: recipientId,
            status: 'pending',
            source,
            firstMessageSentAt: requestText ? new Date() : null,
          }
        });
      } catch (createError) {
        // Handle unique constraint violation (P2002)
        if (createError.code === 'P2002') {
          const existingRequest = await prisma.friend.findFirst({
            where: {
              OR: [
                { fromUserId: requesterId, toUserId: recipientId },
                { fromUserId: recipientId, toUserId: requesterId },
              ],
            },
          });
          if (existingRequest && ['pending', 'accepted'].includes(existingRequest.status)) {
            return res.json({
              success: true,
              friendRequest: { ...existingRequest, _id: existingRequest.id },
            });
          }
          return res.status(400).json({ 
            success: false, 
            message: 'Friend request already exists or you are already friends' 
          });
        }
        throw createError;
      }
    }

    if (!messageAttachedToExisting) {
      await NotificationService.createNotification({
        recipientId,
        type: 'friend_request',
        title: 'New Friend Request',
        message: `${req.user.username} sent you a friend request`,
        entityId: friendRequest.id,
        data: {
          message: requestText || null,
          requesterId,
          friendId: requesterId,
          requestId: friendRequest.id,
        }
      });

      PushNotificationService.notifyFriendRequest(
        recipientId,
        req.user.username,
        requesterId,
        friendRequest.id
      ).catch(() => logger.error('Push notification failed for friend request'));
    }

    // Emit socket event for real-time notification
    const io = req.app.get('io');
    if (io) {
      io.to(`user:${recipientId}`).emit('friend:request', {
        request: { ...friendRequest, _id: friendRequest.id },
        requester: {
          _id: requesterId,
          username: req.user.username
        },
        message: requestText || null
      });
      
      // Also emit to SENDER to confirm request was sent (for UI update)
      io.to(`user:${requesterId}`).emit('friend:request_sent', {
        request: { ...friendRequest, _id: friendRequest.id },
        recipientId,
        recipientUsername: recipient.username
      });
    }

    res.json({ success: true, friendRequest: { ...friendRequest, _id: friendRequest.id } });
  } catch (error) {
    next(error);
  }
});

// @route   PUT /api/friends/accept/:requestId
// @desc    Accept friend request
// @access  Private
router.put('/accept/:requestId', protect, async (req, res, next) => {
  try {
    const userId = req.user.id;
    const friendRequest = await prisma.friend.findUnique({
      where: { id: req.params.requestId }
    });

    if (!friendRequest) {
      return res.status(404).json({ success: false, message: 'Friend request not found' });
    }

    // Only recipient can accept
    if (friendRequest.toUserId !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Not authorized' });
    }
    if (await isBlocked(req.user.id, friendRequest.fromUserId)) return blockedResponse(res);

    if (friendRequest.status !== 'pending') {
      return res.status(400).json({ success: false, message: 'Request already processed' });
    }

    const introMessageId = `friend-request-${friendRequest.id}`;
    const { updated, introMessage } = await prisma.$transaction(async tx => {
      const acceptedRequest = await tx.friend.update({
        where: { id: req.params.requestId },
        data: { status: 'accepted' }
      });

      const existingIntro = friendRequest.message?.trim()
        ? await tx.directMessage.findFirst({
            where: {
              fromUserId: friendRequest.fromUserId,
              toUserId: friendRequest.toUserId,
              content: friendRequest.message.trim(),
              createdAt: { gte: friendRequest.createdAt },
            },
            include: {
              fromUser: { select: { id: true, username: true } },
              toUser: { select: { id: true, username: true } },
            },
          })
        : null;
      const intro = existingIntro || (friendRequest.message?.trim()
        ? await tx.directMessage.upsert({
            where: {
              fromUserId_clientMessageId: {
                fromUserId: friendRequest.fromUserId,
                clientMessageId: introMessageId,
              },
            },
            create: {
              fromUserId: friendRequest.fromUserId,
              toUserId: friendRequest.toUserId,
              clientMessageId: introMessageId,
              content: friendRequest.message.trim(),
              status: 'sent',
              read: false,
            },
            update: {},
            include: {
              fromUser: { select: { id: true, username: true } },
              toUser: { select: { id: true, username: true } },
            },
          })
        : null);

      return { updated: acceptedRequest, introMessage: intro };
    });

    // Notify requester with in-app notification
    await NotificationService.createNotification({
      recipientId: friendRequest.fromUserId,
      type: 'friend_request_accepted',
      title: 'Friend Request Accepted',
      message: `${req.user.username} accepted your friend request`,
      entityId: updated.id,
      data: {
        friendId: req.user.id,
        senderId: req.user.id,
      }
    });

    // Send push notification
    PushNotificationService.notifyFriendAccepted(
      friendRequest.fromUserId,
      req.user.username,
      req.user.id
    ).catch(() => logger.error('Push notification failed for friend acceptance'));

    // Emit socket event (to BOTH users so UI updates instantly without navigation)
    const io = req.app.get('io');
    if (io) {
      const requester = await prisma.user.findUnique({
        where: { id: friendRequest.fromUserId },
        select: { id: true, username: true },
      }).catch(() => null);

      io.to(`user:${friendRequest.fromUserId}`).emit('notification', {
        type: 'friend_request_accepted',
        title: 'Friend Request Accepted',
        message: `${req.user.username} accepted your friend request`,
        friendId: userId
      });
      
      const payload = {
        requestId: friendRequest.id,
        friend: {
          _id: userId,
          username: req.user.username
        }
      };

      // Requester (sender of the request)
      io.to(`user:${friendRequest.fromUserId}`).emit('friend:accepted', payload);
      // Recipient (the one who accepted) also needs the event to update local caches immediately
      io.to(`user:${friendRequest.toUserId}`).emit('friend:accepted', {
        requestId: friendRequest.id,
        friend: {
          _id: friendRequest.fromUserId,
          username: requester?.username || 'Friend'
        }
      });

      if (introMessage) {
        const introPayload = {
          id: introMessage.id,
          _id: introMessage.id,
          fromUserId: introMessage.fromUserId,
          toUserId: introMessage.toUserId,
          fromUser: introMessage.fromUser,
          toUser: introMessage.toUser,
          content: introMessage.content,
          type: introMessage.type || 'user',
          status: introMessage.status || 'sent',
          createdAt: introMessage.createdAt,
        };
        io.to(`user:${friendRequest.fromUserId}`).emit('new_direct_message', introPayload);
        io.to(`user:${friendRequest.toUserId}`).emit('new_direct_message', introPayload);
      }
    }

    res.json({ success: true, friendRequest: { ...updated, _id: updated.id } });
  } catch (error) {
    next(error);
  }
});

// @route   PUT /api/friends/reject/:requestId
// @desc    Reject friend request
// @access  Private
router.put('/reject/:requestId', protect, async (req, res, next) => {
  try {
    const friendRequest = await prisma.friend.findUnique({
      where: { id: req.params.requestId }
    });

    if (!friendRequest) {
      return res.status(404).json({ success: false, message: 'Friend request not found' });
    }

    // Only recipient can reject
    if (friendRequest.toUserId !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Not authorized' });
    }

    // Ignore: set status 'ignored' with 7-day cooldown before re-sending allowed
    const ignoredUntil = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    await prisma.friend.update({
      where: { id: req.params.requestId },
      data: { status: 'ignored', ignoredUntil },
    });

    res.json({ success: true, message: 'Request ignored', ignoredUntil });
  } catch (error) {
    next(error);
  }
});

// @route   DELETE /api/friends/requests/:requestId
// @desc    Withdraw a pending friend request sent by the current user
// @access  Private
router.delete('/requests/:requestId', protect, async (req, res, next) => {
  try {
    const friendRequest = await prisma.friend.findUnique({
      where: { id: req.params.requestId },
    });
    if (!friendRequest) {
      return res.status(404).json({ success: false, message: 'Friend request not found' });
    }
    if (friendRequest.fromUserId !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Not authorized' });
    }
    if (friendRequest.status !== 'pending') {
      return res.status(409).json({ success: false, message: 'Only pending requests can be withdrawn' });
    }

    await prisma.friend.delete({ where: { id: friendRequest.id } });
    await prisma.notification.deleteMany({
      where: { entityId: friendRequest.id, type: 'friend_request' },
    });

    const io = req.app.get('io');
    io?.to(`user:${friendRequest.toUserId}`).emit('friend:request_cancelled', {
      requestId: friendRequest.id,
      senderId: req.user.id,
    });

    return res.json({ success: true, requestId: friendRequest.id });
  } catch (error) {
    return next(error);
  }
});

// @route   DELETE /api/friends/:friendId
// @desc    Remove a friend (unfriend). Also clears DM history.
// @access  Private
router.delete('/:friendId', protect, async (req, res, next) => {
  try {
    const userId = req.user.id;
    const friendId = req.params.friendId;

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
      return res.status(404).json({ success: false, message: 'Friendship not found' });
    }

    // Instead of deleting the friendship, set it to 'removed' so the other user keeps their chat history
    await prisma.friend.update({ 
      where: { id: friendship.id },
      data: {
          message: null, status: 'removed' }
    });

    // Soft delete messages for the current user ONLY
    const messages = await prisma.directMessage.findMany({
      where: {
        OR: [
          { fromUserId: userId, toUserId: friendId },
          { fromUserId: friendId, toUserId: userId }
        ]
      },
      select: { id: true, deletedFor: true }
    });

    for (const msg of messages) {
      const deletedForStr = msg.deletedFor || '';
      if (!containsUserId(deletedForStr, userId)) {
        const bothDeleted = containsUserId(deletedForStr, friendId);
        
        if (bothDeleted) {
          // Both users deleted, permanently remove
          await prisma.directMessage.delete({ where: { id: msg.id } });
        } else {
          // Only this user deleted, append to string
          const newDeletedFor = deletedForStr ? `${deletedForStr},${userId}` : userId;
          await prisma.directMessage.update({
            where: { id: msg.id },
            data: { deletedFor: newDeletedFor }
          });
        }
      }
    }

    // Emit socket events so both users update UI
    const io = req.app.get('io');
    if (io) {
      // Tell the initiator they removed someone (they lose history)
      io.to(`user:${userId}`).emit('friend:removed', { friendId, removedBy: userId });
      // Tell the receiver they were removed (they keep history)
      io.to(`user:${friendId}`).emit('friend:removed', { friendId: userId, removedBy: userId });
      // Prune DM presence subscriptions so stale subscriptions do not persist
      // after an explicit unfriend action. Best-effort and non-blocking.
      if (typeof io.pruneDmSubscriptionsBetween === 'function') {
        io.pruneDmSubscriptionsBetween(userId, friendId);
      }
    }

    res.json({ success: true, message: 'Friend removed' });
  } catch (error) {
    next(error);
  }
});

// @route   GET /api/friends/status/:friendId
// @desc    Check if a friend is online (best-effort)
// @access  Private
router.get('/status/:friendId', protect, async (req, res) => {
  try {
    const userId = req.user.id;
    const friendId = req.params.friendId;

    if (await isBlocked(userId, friendId)) {
      return res.json({ success: true, isOnline: false, message: 'Not friends' });
    }

    // Ensure users are friends
    const friendship = await prisma.friend.findFirst({
      where: {
        status: 'accepted',
        OR: [
          { fromUserId: userId, toUserId: friendId },
          { fromUserId: friendId, toUserId: userId },
        ],
      },
      select: { id: true },
    });

    if (!friendship) {
      // Return 200 with isOnline: false instead of 404 to prevent console errors
      // when checking status of a non-friend (e.g. before sending a request)
      return res.json({ success: true, isOnline: false, message: 'Not friends' });
    }

    const io = req.app.get('io');
    // We don't expose raw onlineUsers map here; use socket room presence heuristic.
    // If the friend has at least one socket joined to their personal room, they're likely online.
    let isOnline = false;

    try {
      if (io) {
        const roomName = `user:${friendId}`;
        const room = io.sockets.adapter.rooms.get(roomName);
        isOnline = !!room && room.size > 0;
      }
    } catch (_) {}

    return res.json({ success: true, isOnline });
  } catch (err) {
    logger.error('Friend status lookup failed');
    return res.status(500).json({ success: false, message: 'Failed to get friend status' });
  }
});

// @route   GET /api/friends
// @desc    Get user's friends list
// @access  Private
router.get('/', protect, async (req, res, next) => {
  try {
    const userId = req.user.id;

    const blocks = await prisma.userBlock.findMany({
      where: { OR: [{ blockerId: userId }, { blockedId: userId }] },
      select: { blockerId: true, blockedId: true },
    });
    const blockedIds = new Set(blocks.map(block =>
      block.blockerId === userId ? block.blockedId : block.blockerId,
    ));

    // Get friendships where user is either sender or receiver
    const friendships = await prisma.friend.findMany({
      where: {
        status: 'accepted',
        OR: [
          { fromUserId: userId },
          { toUserId: userId }
        ]
      },
      include: {
        fromUser: { select: { id: true, username: true, avatar: true, coverImage: true, bio: true, streak: true, longestStreak: true, totalTasksCompleted: true } },
        toUser: { select: { id: true, username: true, avatar: true, coverImage: true, bio: true, streak: true, longestStreak: true, totalTasksCompleted: true } }
      }
    });

    // Get total points for each friend from their room memberships
    const visibleFriendships = friendships.filter(f =>
      !blockedIds.has(f.fromUserId === userId ? f.toUserId : f.fromUserId),
    );
    const friendIds = visibleFriendships.map(f => f.fromUserId === userId ? f.toUserId : f.fromUserId);
    
    // Aggregate total points from RoomMember table
    const pointsData = await prisma.roomMember.groupBy({
      by: ['userId'],
      where: {
        userId: { in: friendIds }
      },
      _sum: {
        points: true
      }
    });
    
    // Create a map of userId -> totalPoints
    const pointsMap = {};
    pointsData.forEach(p => {
      pointsMap[p.userId] = p._sum.points || 0;
    });

    // Extract friend data with correct totalPoints
    const friends = visibleFriendships.map(f => {
      const friend = f.fromUserId === userId ? f.toUser : f.fromUser;
      return {
        _id: friend.id,
        username: friend.username,
        avatar: friend.avatar || null,
        coverImage: friend.coverImage || null,
        bio: friend.bio || null,
        currentStreak: friend.streak || 0,
        longestStreak: friend.longestStreak || 0,
        totalPoints: pointsMap[friend.id] || 0,
        friendsSince: f.createdAt
      };
    });

    res.json({ success: true, friends });
  } catch (error) {
    next(error);
  }
});

// @route   GET /api/friends/:friendId/profile
// @desc    Get detailed friend profile for chat dropdown
// @access  Private
router.get('/:friendId/profile', protect, async (req, res, next) => {
  try {
    const userId = req.user.id;
    const { friendId } = req.params;

    if (await isBlocked(userId, friendId)) {
      return res.status(404).json({ success: false, message: 'Not friends with this user' });
    }

    // Verify friendship exists
    const friendship = await prisma.friend.findFirst({
      where: {
        status: 'accepted',
        OR: [
          { fromUserId: userId, toUserId: friendId },
          { fromUserId: friendId, toUserId: userId },
        ],
      },
    });

    if (!friendship) {
      return res.status(404).json({ success: false, message: 'Not friends with this user' });
    }

    // Fetch friend's user data
    const friend = await prisma.user.findUnique({
      where: { id: friendId },
      select: {
        id: true, username: true, displayName: true, avatar: true, coverImage: true,
        bio: true, streak: true, longestStreak: true,
        totalTasksCompleted: true, lastActive: true, createdAt: true,
      },
    });

    if (!friend) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    // Find mutual rooms
    const myRoomIds = (await prisma.roomMember.findMany({
      where: { userId, status: 'active' },
      select: { roomId: true },
    })).map(r => r.roomId);

    const mutualMemberships = await prisma.roomMember.findMany({
      where: { userId: friendId, roomId: { in: myRoomIds }, status: 'active' },
      include: {
        room: { select: { id: true, name: true, description: true } },
      },
    });

    const mutualRooms = mutualMemberships.map(m => m.room);

    // Get mutual room member avatars (first 3 unique members across mutual rooms, excluding both users)
    const mutualRoomIds = mutualRooms.map(r => r.id);
    let mutualRoomMembers = [];
    if (mutualRoomIds.length > 0) {
      const members = await prisma.roomMember.findMany({
        where: {
          roomId: { in: mutualRoomIds },
          status: 'active',
          userId: { notIn: [userId, friendId] },
        },
        include: { user: { select: { id: true, username: true, avatar: true } } },
        take: 10,
      });
      // Deduplicate by userId
      const seen = new Set();
      mutualRoomMembers = members.filter(m => {
        if (seen.has(m.user.id)) return false;
        seen.add(m.user.id);
        return true;
      }).slice(0, 3).map(m => m.user);
    }

    // Count active shared-room tasks currently assigned to either friend.
    let tasksTogether = 0;
    if (mutualRoomIds.length > 0) {
      tasksTogether = await prisma.roomTask.count({
        where: {
          roomId: { in: mutualRoomIds },
          isActive: true,
          status: { in: ['upcoming', 'running'] },
          assignments: {
            some: {
              userId: { in: [userId, friendId] },
              status: { in: ['pending', 'accepted'] },
            },
          },
        },
      });
    }

    // Friends since
    const friendsSince = friendship.createdAt;

    res.json({
      success: true,
      profile: {
        ...friend,
        coverImage: friend.coverImage || null,
        mutualRooms,
        mutualRoomMembers,
        mutualRoomsCount: mutualRooms.length,
        tasksTogether,
        friendsSince,
      },
    });
  } catch (error) {
    next(error);
  }
});

// @route   GET /api/friends/requests
// @desc    Get pending friend requests (received)
// @access  Private
router.get('/requests', protect, async (req, res, next) => {
  try {
    const blocks = await prisma.userBlock.findMany({
      where: { OR: [{ blockerId: req.user.id }, { blockedId: req.user.id }] },
      select: { blockerId: true, blockedId: true },
    });
    const blockedIds = new Set(blocks.map(block =>
      block.blockerId === req.user.id ? block.blockedId : block.blockerId,
    ));
    const requests = await prisma.friend.findMany({
      where: {
        toUserId: req.user.id,
        status: 'pending',
      },
      include: {
        fromUser: { select: { id: true, username: true, displayName: true } }
      }
    });

    // Format for frontend compatibility
    const formattedRequests = requests
      .filter(request => !blockedIds.has(request.fromUserId))
      .map(r => ({
        ...r,
        status: 'pending',
        _id: r.id,
        requester: { ...r.fromUser, _id: r.fromUser.id }
      }));

    res.json({ success: true, requests: formattedRequests });
  } catch (error) {
    next(error);
  }
});

// @route   GET /api/friends/requests/sent
// @desc    Get pending friend requests (sent by user)
// @access  Private
router.get('/requests/sent', protect, async (req, res, next) => {
  try {
    const blocks = await prisma.userBlock.findMany({
      where: { OR: [{ blockerId: req.user.id }, { blockedId: req.user.id }] },
      select: { blockerId: true, blockedId: true },
    });
    const blockedIds = new Set(blocks.map(block =>
      block.blockerId === req.user.id ? block.blockedId : block.blockerId,
    ));
    const requests = await prisma.friend.findMany({
      where: {
        fromUserId: req.user.id,
        OR: [
          { status: 'pending' },
          { status: 'ignored', ignoredUntil: { gt: new Date() } },
        ],
      },
      include: {
        toUser: { select: { id: true, username: true, displayName: true } }
      }
    });

    // Format for frontend compatibility
    const formattedRequests = requests
      .filter(request => !blockedIds.has(request.toUserId))
      .map(r => ({
        ...r,
        status: 'pending',
        _id: r.id,
        recipientId: r.toUserId,
        recipient: r.toUser ? { ...r.toUser, _id: r.toUser.id } : null
      }));

    res.json({ success: true, requests: formattedRequests });
  } catch (error) {
    next(error);
  }
});

// @route   GET /api/friends/search
// @desc    Search users to add as friends
// @access  Private
router.get('/search', protect, userSearchRateLimit, async (req, res, next) => {
  try {
    const rawQuery = typeof req.query.q === 'string'
      ? req.query.q.trim()
      : typeof req.query.query === 'string'
        ? req.query.query.trim()
        : '';
    if (rawQuery.length < 3) {
      return res.json({ success: true, hint: 'Type at least 3 characters', users: [] });
    }

    const exactUsername = rawQuery.startsWith('@');
    const query = (exactUsername ? rawQuery.slice(1) : rawQuery).toLowerCase();
    if (query.length < 3) {
      return res.json({ success: true, hint: 'Type at least 3 characters', users: [] });
    }

    const blocked = await prisma.userBlock.findMany({
      where: { OR: [{ blockerId: req.user.id }, { blockedId: req.user.id }] },
      select: { blockerId: true, blockedId: true },
    });
    const blockedIds = new Set(blocked.map(b => b.blockerId === req.user.id ? b.blockedId : b.blockerId));

    let users;
    if (exactUsername) {
      const match = await prisma.user.findUnique({
        where: { username: query },
        select: { id: true, username: true, displayName: true },
      });
      users = match && !blockedIds.has(match.id) && match.id !== req.user.id ? [match] : [];
    } else {
      const [usernameMatches, displayNameMatches] = await Promise.all([
        prisma.user.findMany({
          where: { username: { startsWith: query } },
          select: { id: true, username: true, displayName: true },
          take: 10,
        }),
        prisma.user.findMany({
          where: { displayNameNormalized: { startsWith: query } },
          select: { id: true, username: true, displayName: true },
          take: 10,
        }),
      ]);
      const seen = new Set();
      users = [...usernameMatches, ...displayNameMatches].filter(user => {
        if (user.id === req.user.id || blockedIds.has(user.id) || seen.has(user.id)) return false;
        seen.add(user.id);
        return true;
      }).slice(0, 10);
    }

    const relationships = users.length
      ? await prisma.friend.findMany({
        where: {
          OR: [
            { fromUserId: req.user.id, toUserId: { in: users.map(user => user.id) } },
            { toUserId: req.user.id, fromUserId: { in: users.map(user => user.id) } },
          ],
        },
        select: { id: true, fromUserId: true, toUserId: true, status: true },
      })
      : [];

    res.json({
      success: true,
      users: users.map(user => ({
        id: user.id,
        _id: user.id,
        username: user.username,
        displayName: user.displayName || user.username,
        avatar: null,
        requestStatus: (() => {
          const relationship = relationships.find(item =>
            item.fromUserId === user.id || item.toUserId === user.id,
          );
          if (!relationship) return 'none';
          if (relationship.status === 'accepted') return 'accepted';
          if (relationship.status === 'pending') {
            return relationship.fromUserId === req.user.id ? 'pending_sent' : 'pending_received';
          }
          return 'none';
        })(),
        requestId: relationships.find(item =>
          item.fromUserId === user.id || item.toUserId === user.id,
        )?.id || null,
      })),
    });
  } catch (error) {
    next(error);
  }
});

// ════════════════════════════════════════════════════════════════
// FRIEND INVITE LINKS — WhatsApp-style shareable invite links
// ════════════════════════════════════════════════════════════════

const crypto = require('crypto');

const generateInviteCode = () => crypto.randomBytes(4).toString('hex'); // 8 char hex

// @route   POST /api/friends/invite-link
// @desc    Generate a shareable friend invite link
// @access  Private
router.post('/invite-link', protect, async (req, res, next) => {
  try {
    const inviterId = req.user.id;
    const { roomId, maxUses, expiresInHours } = req.body || {};
    const inviter = await prisma.user.findUnique({
      where: { id: inviterId },
      select: { id: true, username: true, avatar: true },
    });
    if (!inviter) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    // If scoped to a room, verify membership
    if (roomId) {
      const membership = await prisma.roomMember.findFirst({
        where: { roomId, userId: inviterId, status: 'active' },
      });
      if (!membership) {
        return res.status(403).json({ success: false, message: 'Not a member of this room' });
      }
    }

    if (!roomId) {
      const baseUrl = process.env.APP_BASE_URL || 'https://krios.app';
      const inviteUrl = `${baseUrl}/invite/${encodeURIComponent(inviter.username)}`;
      return res.json({
        success: true,
        invite: {
          id: null,
          code: inviter.username,
          url: inviteUrl,
          roomId: null,
          maxUses: null,
          uses: 0,
          status: 'active',
          expiresAt: null,
          inviter,
        },
      });
    }

    let code;
    let attempts = 0;
    do {
      code = generateInviteCode();
      attempts += 1;
      if (attempts > 10) {
        return res.status(500).json({ success: false, message: 'Failed to generate invite code' });
      }
    } while (await prisma.friendInvite.findUnique({ where: { code } }));

    const expiresAt = expiresInHours
      ? new Date(Date.now() + expiresInHours * 60 * 60 * 1000)
      : null;

    const invite = await prisma.friendInvite.create({
      data: {
        code,
        inviterId,
        roomId: roomId || null,
        maxUses: maxUses || null,
        expiresAt,
      },
      include: { inviter: { select: { id: true, username: true, avatar: true } } },
    });

    const baseUrl = process.env.APP_BASE_URL || 'https://krios.app';
    const inviteUrl = `${baseUrl}/invite/${code}`;

    res.json({
      success: true,
      invite: {
        id: invite.id,
        code: invite.code,
        url: inviteUrl,
        roomId: invite.roomId,
        maxUses: invite.maxUses,
        uses: invite.uses,
        status: invite.status,
        expiresAt: invite.expiresAt,
        createdAt: invite.createdAt,
        inviter: invite.inviter,
      },
    });
  } catch (error) {
    next(error);
  }
});

// @route   GET /api/friends/invite-link/:code
// @desc    Validate an invite link and return inviter info (for link preview / claim)
// @access  Public
router.get('/invite-link/:code', async (req, res, next) => {
  try {
    const { code } = req.params;

    const invite = await prisma.friendInvite.findUnique({
      where: { code },
      include: {
        inviter: { select: { id: true, username: true, avatar: true, bio: true } },
        room: { select: { id: true, name: true, isPrivate: true } },
      },
    });

    if (!invite) {
      const inviter = await prisma.user.findUnique({
        where: { username: String(code).toLowerCase() },
        select: { id: true, username: true, avatar: true, bio: true },
      });
      if (!inviter) {
        return res.status(404).json({ success: false, message: 'Invite link not found' });
      }
      return res.json({
        success: true,
        invite: {
          code: inviter.username,
          inviter,
          room: null,
          uses: 0,
          maxUses: null,
          expiresAt: null,
        },
      });
    }

    if (invite.status !== 'active') {
      return res.status(410).json({ success: false, message: 'Invite link has been revoked' });
    }

    if (invite.expiresAt && new Date(invite.expiresAt) < new Date()) {
      await prisma.friendInvite.update({
        where: { id: invite.id },
        data: { status: 'expired' },
      });
      return res.status(410).json({ success: false, message: 'Invite link has expired' });
    }

    if (invite.maxUses && invite.uses >= invite.maxUses) {
      await prisma.friendInvite.update({
        where: { id: invite.id },
        data: { status: 'expired' },
      });
      return res.status(410).json({ success: false, message: 'Invite link usage limit reached' });
    }

    res.json({
      success: true,
      invite: {
        code: invite.code,
        inviter: {
          id: invite.inviter.id,
          username: invite.inviter.username,
          avatar: invite.inviter.avatar,
          bio: invite.inviter.bio,
        },
        room: invite.room
          ? { id: invite.room.id, name: invite.room.name, isPrivate: invite.room.isPrivate }
          : null,
        uses: invite.uses,
        maxUses: invite.maxUses,
        expiresAt: invite.expiresAt,
      },
    });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/friends/accept-invite/:code
// @desc    Accept a friend invite — sends a friend request to the inviter
// @access  Private
router.post('/accept-invite/:code', protect, async (req, res, next) => {
  try {
    const inviteeId = req.user.id;
    const { code } = req.params;

    let invite = await prisma.friendInvite.findUnique({
      where: { code },
      include: { inviter: true },
    });

    if (!invite) {
      const inviter = await prisma.user.findUnique({
        where: { username: String(code).toLowerCase() },
        select: { id: true, username: true, avatar: true },
      });
      if (!inviter) {
        return res.status(404).json({ success: false, message: 'Invite link not found' });
      }
      invite = {
        id: null,
        code: inviter.username,
        inviterId: inviter.id,
        inviter,
        status: 'active',
        expiresAt: null,
        maxUses: null,
        uses: 0,
        roomId: null,
      };
    }

    if (!invite) {
      return res.status(404).json({ success: false, message: 'Invite link not found' });
    }

    if (invite.status !== 'active') {
      return res.status(410).json({ success: false, message: 'Invite link is no longer active' });
    }

    if (invite.expiresAt && new Date(invite.expiresAt) < new Date()) {
      await prisma.friendInvite.update({
        where: { id: invite.id },
        data: { status: 'expired' },
      });
      return res.status(410).json({ success: false, message: 'Invite link has expired' });
    }

    if (invite.maxUses && invite.uses >= invite.maxUses) {
      await prisma.friendInvite.update({
        where: { id: invite.id },
        data: { status: 'expired' },
      });
      return res.status(410).json({ success: false, message: 'Invite link usage limit reached' });
    }

    if (invite.inviterId === inviteeId) {
      return res.status(400).json({ success: false, message: 'Cannot invite yourself' });
    }
    if (await isBlocked(inviteeId, invite.inviterId)) return blockedResponse(res);

    // Check if already friends or request exists
    const existing = await prisma.friend.findFirst({
      where: {
        OR: [
          { fromUserId: inviteeId, toUserId: invite.inviterId },
          { fromUserId: invite.inviterId, toUserId: inviteeId },
        ],
      },
    });

    if (existing) {
      if (existing.status === 'accepted') {
        return res.status(400).json({ success: false, message: 'Already friends with this user' });
      }
      if (existing.status === 'pending') {
        if (existing.fromUserId === invite.inviterId) {
          await prisma.friend.update({
            where: { id: existing.id },
            data: { status: 'accepted', ignoredUntil: null },
          });
          return res.json({
            success: true,
            message: 'You are now friends',
            inviter: {
              id: invite.inviter.id,
              username: invite.inviter.username,
              avatar: invite.inviter.avatar,
            },
          });
        }
        return res.status(400).json({ success: false, message: 'Friend request already exists' });
      }
      if (
        existing.status === 'ignored' &&
        existing.fromUserId === inviteeId &&
        existing.ignoredUntil &&
        existing.ignoredUntil > new Date()
      ) {
        return res.json({ success: true, message: 'Friend request sent to inviter', requestStatus: 'pending' });
      }

      const pendingOutgoing = await prisma.friend.count({
        where: { fromUserId: inviteeId, status: 'pending' },
      });
      if (pendingOutgoing >= 20) {
        return res.status(429).json({
          success: false,
          code: 'PENDING_REQUEST_LIMIT',
          message: 'You have too many pending requests',
        });
      }
      // Reuse rejected/removed row
      await prisma.friend.update({
        where: { id: existing.id },
        data: {
          fromUserId: inviteeId,
          toUserId: invite.inviterId,
          status: 'pending',
          message: null,
          source: 'invite',
          ignoredUntil: null,
          firstMessageSentAt: null,
        },
      });
    } else {
      const pendingOutgoing = await prisma.friend.count({
        where: { fromUserId: inviteeId, status: 'pending' },
      });
      if (pendingOutgoing >= 20) {
        return res.status(429).json({
          success: false,
          code: 'PENDING_REQUEST_LIMIT',
          message: 'You have too many pending requests',
        });
      }
      await prisma.friend.create({
        data: {
          fromUserId: inviteeId,
          toUserId: invite.inviterId,
          status: 'pending',
          message: null,
          source: 'invite',
        },
      });
    }

    // Increment usage
    if (invite.id) {
      await prisma.friendInvite.update({
        where: { id: invite.id },
        data: { uses: { increment: 1 } },
      });
    }

    // Notify inviter
    await NotificationService.createNotification({
      recipientId: invite.inviterId,
      type: 'friend_request',
      title: 'New Friend Request',
      message: `${req.user.username} accepted your invite link`,
      entityId: code,
      data: { requesterId: inviteeId, friendId: inviteeId, inviteCode: code },
    }).catch(error => logger.error('Failed to notify inviter about invite request', {
      error: error?.message,
    }));

    res.json({
      success: true,
      message: 'Friend request sent to inviter',
      inviter: {
        id: invite.inviter.id,
        username: invite.inviter.username,
        avatar: invite.inviter.avatar,
      },
    });
  } catch (error) {
    next(error);
  }
});

// @route   DELETE /api/friends/invite-link/:id
// @desc    Revoke an invite link
// @access  Private
router.delete('/invite-link/:id', protect, async (req, res, next) => {
  try {
    const invite = await prisma.friendInvite.findUnique({ where: { id: req.params.id } });

    if (!invite) {
      return res.status(404).json({ success: false, message: 'Invite link not found' });
    }

    if (invite.inviterId !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Not authorized' });
    }

    await prisma.friendInvite.update({
      where: { id: req.params.id },
      data: { status: 'revoked' },
    });

    res.json({ success: true, message: 'Invite link revoked' });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/friends/block/:userId
// @desc    Block a user (deletes existing request/friendship, prevents contact)
// @access  Private
router.post('/block/:userId', protect, async (req, res, next) => {
  try {
    const blockerId = req.user.id;
    const blockedId = req.params.userId;

    if (blockerId === blockedId) {
      return res.status(400).json({ success: false, message: 'Cannot block yourself' });
    }

    // Verify blocked user exists
    const blockedUser = await prisma.user.findUnique({ where: { id: blockedId } });
    if (!blockedUser) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    // Check if already blocked
    const existing = await prisma.userBlock.findUnique({
      where: { blockerId_blockedId: { blockerId, blockedId } },
    });
    if (existing) {
      return res.status(400).json({ success: false, message: 'User already blocked' });
    }

    await prisma.$transaction(async transaction => {
      await transaction.friend.deleteMany({
        where: {
          OR: [
            { fromUserId: blockerId, toUserId: blockedId },
            { fromUserId: blockedId, toUserId: blockerId },
          ],
        },
      });
      await transaction.friendship.deleteMany({
        where: {
          OR: [
            { userAId: blockerId, userBId: blockedId },
            { userAId: blockedId, userBId: blockerId },
          ],
        },
      });
      await transaction.userBlock.create({
        data: { blockerId, blockedId },
      });
    });

    const io = req.app.get('io');
    if (io) {
      io.to(`user:${blockerId}`).emit('user:blocked', {
        userId: blockerId,
        blockedUserId: blockedId,
      });
      if (typeof io.pruneDmSubscriptionsBetween === 'function') {
        io.pruneDmSubscriptionsBetween(blockerId, blockedId);
      }
    }

    res.json({ success: true, message: 'User blocked' });
  } catch (error) {
    next(error);
  }
});

// @route   DELETE /api/friends/unblock/:userId
// @desc    Unblock a user
// @access  Private
router.delete('/unblock/:userId', protect, async (req, res, next) => {
  try {
    const blockerId = req.user.id;
    const blockedId = req.params.userId;

    const block = await prisma.userBlock.findUnique({
      where: { blockerId_blockedId: { blockerId, blockedId } },
    });
    if (!block) {
      return res.status(404).json({ success: false, message: 'Block not found' });
    }

    await prisma.userBlock.delete({
      where: { blockerId_blockedId: { blockerId, blockedId } },
    });

    res.json({ success: true, message: 'User unblocked' });
  } catch (error) {
    next(error);
  }
});

// @route   GET /api/friends/blocked
// @desc    List blocked users
// @access  Private
router.get('/blocked', protect, async (req, res, next) => {
  try {
    const userId = req.user.id;

    const blocks = await prisma.userBlock.findMany({
      where: { blockerId: userId },
      include: { blocked: { select: { id: true, username: true, avatar: true } } },
    });

    res.json({
      success: true,
      blocked: blocks.map(b => b.blocked),
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
