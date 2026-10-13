const express = require('express');
const router = express.Router();
const { protect } = require('../middleware/auth');
const { prisma } = require('../config/database');
const NotificationService = require('../services/notificationService');
const PushNotificationService = require('../services/pushNotificationService');
const logger = require('../utils/logger');
const { isBlocked, blockedResponse } = require('../utils/blocking');

const containsUserId = (deletedFor, userId) =>
  Boolean(deletedFor?.split(',').some(id => id.trim() === userId));

// @route   POST /api/friends/request
// @desc    Send friend request
// @access  Private
router.post('/request', protect, async (req, res, next) => {
  try {
    const { recipientId, message: requestMessage } = req.body;
    const requesterId = req.user.id;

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

    if (existing) {
      if (existing.status === 'accepted') {
        return res.status(400).json({ success: false, message: 'Already friends with this user' });
      }

      if (existing.status === 'pending') {
        // Check if the request is FROM current user or TO current user
        if (existing.fromUserId === requesterId) {
          return res.status(400).json({ success: false, message: 'Friend request already sent' });
        } else {
          return res.status(400).json({ success: false, message: 'This user already sent you a friend request. Check your pending requests!' });
        }
      }

      // For rejected or removed relationships, reuse the same row as a fresh pending request
      if (existing.status === 'rejected' || existing.status === 'removed') {
        friendRequest = await prisma.friend.update({
          where: { id: existing.id },
          data: {
            fromUserId: requesterId,
            toUserId: recipientId,
            status: 'pending',
            message: requestMessage || null,
          },
        });
      }
    }

    // No existing friendship row – create a new one
    if (!friendRequest) {
      try {
        friendRequest = await prisma.friend.create({
          data: {
            message: requestMessage || null,
            fromUserId: requesterId,
            toUserId: recipientId,
            status: 'pending'
          }
        });
      } catch (createError) {
        // Handle unique constraint violation (P2002)
        if (createError.code === 'P2002') {
          return res.status(400).json({ 
            success: false, 
            message: 'Friend request already exists or you are already friends' 
          });
        }
        throw createError;
      }
    }

    // Send in-app notification
    await NotificationService.createNotification({
      recipientId,
      type: 'friend_request',
      title: 'New Friend Request',
      message: `${req.user.username} sent you a friend request`,
      entityId: friendRequest.id,
      data: {
        message: requestMessage || null,
        requesterId,
        friendId: requesterId,
        requestId: friendRequest.id,
      }
    });

    // Send push notification
    PushNotificationService.notifyFriendRequest(
      recipientId,
      req.user.username,
      requesterId
    ).catch(() => logger.error('Push notification failed for friend request'));

    // Emit socket event for real-time notification
    const io = req.app.get('io');
    if (io) {
      io.to(`user:${recipientId}`).emit('friend:request', {
        request: { ...friendRequest, _id: friendRequest.id },
        requester: {
          _id: requesterId,
          username: req.user.username
        },
        message: requestMessage || null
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

    const updated = await prisma.friend.update({
      where: { id: req.params.requestId },
      data: { status: 'accepted' }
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

    await prisma.friend.update({
      where: { id: req.params.requestId },
      data: { status: 'rejected' }
    });

    res.json({ success: true, message: 'Friend request rejected' });
  } catch (error) {
    next(error);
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
        try { io.pruneDmSubscriptionsBetween(userId, friendId); } catch (e) { /* best-effort */ }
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
    const friendIds = friendships.map(f => f.fromUserId === userId ? f.toUserId : f.fromUserId);
    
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
    const friends = friendships.map(f => {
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
        id: true, username: true, avatar: true, coverImage: true,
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
    const requests = await prisma.friend.findMany({
      where: {
        toUserId: req.user.id,
        status: 'pending'
      },
      include: {
        fromUser: { select: { id: true, username: true, email: true } }
      }
    });

    // Format for frontend compatibility
    const formattedRequests = requests.map(r => ({
      ...r,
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
    const requests = await prisma.friend.findMany({
      where: {
        fromUserId: req.user.id,
        status: 'pending'
      },
      include: {
        toUser: { select: { id: true, username: true, email: true } }
      }
    });

    // Format for frontend compatibility
    const formattedRequests = requests.map(r => ({
      ...r,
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
router.get('/search', protect, async (req, res, next) => {
  try {
    const { query } = req.query;

    if (!query || query.trim().length < 2) {
      return res.json({ success: true, users: [] });
    }

    // Case-insensitive search using lowercase comparison
    const users = await prisma.user.findMany({
      where: {
        id: { not: req.user.id },
        username: { contains: query }
      },
      select: {
        id: true,
        username: true,
        streak: true,
        totalTasksCompleted: true
      },
      take: 10
    });
    
    // Filter case-insensitively in JS (SQLite doesn't support mode: 'insensitive')
    const filteredUsers = users.filter(u => 
      u.username.toLowerCase().includes(query.toLowerCase())
    );
    const blocked = await prisma.userBlock.findMany({
      where: { OR: [{ blockerId: req.user.id }, { blockedId: req.user.id }] },
      select: { blockerId: true, blockedId: true },
    });
    const blockedIds = new Set(blocked.map(b => b.blockerId === req.user.id ? b.blockedId : b.blockerId));

    // Format for frontend compatibility (use filteredUsers for case-insensitive results)
    const formattedUsers = filteredUsers.filter(u => !blockedIds.has(u.id)).map(u => ({
      ...u,
      _id: u.id,
      totalPoints: u.totalTasksCompleted || 0,
      currentStreak: u.streak || 0
    }));

    res.json({ success: true, users: formattedUsers });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
