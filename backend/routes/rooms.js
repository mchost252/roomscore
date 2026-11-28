const express = require('express');
const router = express.Router();
const { prisma, isSQLite } = require('../config/database');
const { nanoid } = require('nanoid');
const NotificationService = require('../services/notificationService');
const PushNotificationService = require('../services/pushNotificationService');
const { protect, isRoomOwner, isRoomAdmin, isRoomMember, getActiveRoomMemberIds } = require('../middleware/auth');
const { validate, createRoomSchema, updateRoomSchema, updateRoomDpSchema, updateMemberRoleSchema, joinRoomSchema, sendMessageSchema } = require('../middleware/validation');
const logger = require('../utils/logger');
const { evaluateAndUnlock } = require('../services/trophyService');
const { buildReplySnapshot } = require('../utils/replySnapshot');
const {
  getRoomRecordTimestamps,
  getRoomRecordExpiryWithParent,
  getRetainedRoomRecordFilter,
  getLegacyRetentionCutoff,
  isRoomRecordExpired,
} = require('../utils/roomRetention');
const { registerMessageMedia } = require('../services/mediaRetentionService');
const { parseJsonField, serializeJsonField } = require('../utils/jsonField');

async function createReceiptBatch(delegate, rows, whereForRow) {
  if (rows.length === 0) return;
  try {
    await delegate.createMany({ data: rows });
  } catch (error) {
    if (error?.code !== 'P2002') throw error;
    await Promise.all(rows.map(row => delegate.upsert({
      where: whereForRow(row),
      create: row,
      update: {},
    })));
  }
}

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

const roomInviteSelect = {
  id: true,
  name: true,
  description: true,
  isPrivate: true,
  requireApproval: true,
  roomDp: true,
  coverImage: true,
  isActive: true,
  status: true,
  endDate: true,
};

async function resolveRoomInviteCode(rawCode) {
  const code = String(rawCode || '').trim();
  if (!code) return null;
  const invitation = await prisma.roomInvitation.findUnique({
    where: { code },
    include: {
      room: { select: roomInviteSelect },
      inviter: { select: { id: true, username: true, avatar: true } },
    },
  });
  if (invitation) return { kind: 'personal', code, invitation, room: invitation.room };

  const room = await prisma.room.findUnique({
    where: { joinCode: code.toUpperCase() },
    select: roomInviteSelect,
  });
  return room ? { kind: 'room_link', code: code.toUpperCase(), invitation: null, room } : null;
}

function hasDeletedFor(deletedFor, userId) {
  return Boolean(deletedFor && deletedFor.split(',').map(id => id.trim()).includes(userId));
}

function addDeletedFor(deletedFor, userId) {
  return hasDeletedFor(deletedFor, userId)
    ? deletedFor
    : [deletedFor, userId].filter(Boolean).join(',');
}

function formatRoomChatMessage(chatMessage, roomId) {
  return {
    ...chatMessage,
    _id: chatMessage.id,
    roomId,
    message: chatMessage.content,
    messageType: chatMessage.type,
    type: chatMessage.type,
    userId: chatMessage.user
      ? { ...chatMessage.user, _id: chatMessage.user.id }
      : null,
    replyTo: chatMessage.replyToText
      ? { _id: chatMessage.replyToId, message: chatMessage.replyToText }
      : null,
    payload: parseJsonField(chatMessage.payload),
    linkPreview: parseJsonField(chatMessage.linkPreview),
    habitShare: parseJsonField(chatMessage.habitShare),
  };
}

function fireTrophyCheck(userId) {
  if (!userId) return;
  evaluateAndUnlock(userId).catch(() =>
    logger.error('Trophy evaluation failed'),
  );
}

// Helper to generate join code
const generateJoinCode = () => nanoid(8).toUpperCase();
const roomPreferenceKey = (roomId) => `room:${roomId}`;

const DAY_MS = 24 * 60 * 60 * 1000;
// Renewal lengths are intentionally explicit: the client sends one of these
// keys and the server owns the actual date maths.
const RENEW_DURATION_DAYS = {
  '1_week': 7,
  '2_weeks': 14,
  '1_month': 30,
};

// Helper to calculate expiry date
const calculateExpiryDate = (duration) => {
  const now = new Date();
  switch (duration) {
    case '1_week': return new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    case '2_weeks': return new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);
    case '1_month': return new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
    default: return new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
  }
};

const activeRoomWhere = () => ({
  isActive: true,
  OR: [
    { endDate: null },
    { endDate: { gt: new Date() } }
  ]
});
const normalizeRoomTaskType = (type) => type === 'weekly' ? 'daily' : (type || 'daily');

function getActiveRoomMemberCount(room) {
  const memberIds = new Set(
    (room.members || [])
      .filter(member => member.status === 'active')
      .map(member => String(member.userId)),
  );
  if (room.ownerId) memberIds.add(String(room.ownerId));
  return memberIds.size;
}

async function getRoomUnreadCounts(rooms, userId) {
  if (rooms.length === 0) return new Map();
  const now = new Date();
  const groups = await prisma.chatMessage.groupBy({
    by: ['roomId'],
    where: {
      AND: [
        {
          OR: rooms.map(room => ({
            roomId: room.id,
            OR: [
              { expiresAt: { gt: now } },
              {
                expiresAt: null,
                createdAt: { gte: getLegacyRetentionCutoff(room.chatRetentionDays, now) },
              },
            ],
          })),
        },
        { userId: { not: userId } },
        { type: 'user' },
        { reads: { none: { userId } } },
        {
          OR: [
            { deletedFor: null },
            { NOT: { deletedFor: { contains: userId } } },
          ],
        },
      ],
    },
    _count: { id: true },
  });
  return new Map(groups.map(group => [group.roomId, group._count.id]));
}

const roomTaskAppearsToday = (task) => {
  const today = new Date();
  const dateStr = today.toISOString().split('T')[0];
  if (normalizeRoomTaskType(task.taskType) === 'one-time') {
    return !!task.dueDate && new Date(task.dueDate).toISOString().split('T')[0] === dateStr;
  }
  if (normalizeRoomTaskType(task.taskType) === 'custom') {
    return (task.daysOfWeek || '').split(',').map(Number).includes(today.getDay());
  }
  return true;
};

// Helper to format room response
const formatRoomResponse = (room, viewerId = null) => ({
  ...room,
  _id: room.id, // For frontend compatibility
  isPublic: !room.isPrivate, // Frontend compatibility - convert isPrivate to isPublic
  requireApproval: room.requireApproval || false,
  isPremium: room.isPremium || false, // Room premium status
  premiumActivatedAt: room.premiumActivatedAt || null,
  coverImage: room.coverImage || null,
  roomDp: room.roomDp || null,
  owner: room.owner ? { ...room.owner, _id: room.owner.id } : { _id: room.ownerId },
  /**
   * The viewer's own membership status: 'active', 'pending', or null when they are
   * only seeing this room because they own it / discovered it. The messages screen
   * needs this to show a pending request as "Awaiting approval" instead of silently
   * dropping the room, so it is surfaced explicitly rather than inferred from the
   * filtered `members` array below.
   */
  viewerMembershipStatus: viewerId
    ? (room.members?.find(m => String(m.userId) === String(viewerId))?.status
       || (String(room.ownerId) === String(viewerId) ? 'owner' : null))
    : null,
  viewerIsPinned: Boolean(room.viewerPreference?.pinned),
  viewerIsMuted: Boolean(room.viewerPreference?.muted),
  /**
   * Latest chat line, so a room can be presented in the messages screen exactly
   * like a DM: same preview text and same recency-based ordering. Falls back to
   * null when the room has no messages yet, which the row renders as a member
   * count instead.
   */
  lastMessage: room.chatMessages?.[0]
    ? {
        content: room.chatMessages[0].content,
        createdAt: room.chatMessages[0].createdAt,
        mediaUrl: room.chatMessages[0].mediaUrl || null,
        mediaType: room.chatMessages[0].mediaType || null,
        mediaName: room.chatMessages[0].mediaName || null,
        username: room.chatMessages[0].user?.username || null,
        isOwn: viewerId ? String(room.chatMessages[0].userId) === String(viewerId) : false,
      }
    : null,
  // IMPORTANT: Only return active members (exclude pending)
  members: room.members?.filter(m => m.status === 'active').map(m => ({
    ...m,
    _id: m.id,
    userId: m.user ? { ...m.user, _id: m.user.id } : { _id: m.userId }
  })) || [],
  memberCount: getActiveRoomMemberCount(room),
  tasks: room.tasks?.filter(roomTaskAppearsToday).map(t => {
    const assignments = Array.isArray(t.assignments) ? t.assignments : [];
    const viewerAssignment = viewerId
      ? assignments.find(a => a.userId != null && String(a.userId) === String(viewerId))
        || (assignments.length === 1 && assignments[0]?.userId == null ? assignments[0] : null)
        || null
      : null;
    const { assignments: _assignments, ...task } = t;
    return {
      ...task,
      taskType: normalizeRoomTaskType(task.taskType),
      _id: task.id,
      isJoined: viewerAssignment?.status === 'accepted',
      viewerAssignmentStatus: viewerAssignment?.status || 'spectator',
    };
  }) || []
});

const formatRoomEvent = (room, viewerId = null) => {
  const formattedRoom = formatRoomResponse(room, viewerId);
  if (!room.showJoinCode) {
    delete formattedRoom.joinCode;
  }
  return { roomId: room.id, room: formattedRoom };
};

// @route   GET /api/rooms/public-invite/:code
// @desc    Public metadata for browser/deep-link previews (no member data)
// @access  Public
router.get('/public-invite/:code', async (req, res, next) => {
  try {
    const resolved = await resolveRoomInviteCode(req.params.code);
    if (!resolved) {
      return res.status(404).json({ success: false, message: 'Room invite link not found' });
    }
    if (resolved.kind === 'personal' && resolved.invitation.status !== 'pending') {
      return res.status(410).json({ success: false, message: 'Room invite link is no longer active' });
    }
    res.json({
      success: true,
      invite: {
        kind: resolved.kind,
        code: resolved.code,
        room: resolved.room,
      },
    });
  } catch (error) {
    next(error);
  }
});

// @route   GET /api/rooms/invitations/by-code/:code
// @desc    Validate a personal or multi-use room invite link
// @access  Private
router.get('/invitations/by-code/:code', protect, async (req, res, next) => {
  try {
    const resolved = await resolveRoomInviteCode(req.params.code);
    if (!resolved) {
      return res.status(404).json({ success: false, message: 'Room invite link not found' });
    }

    if (resolved.kind === 'room_link') {
      return res.json({
        success: true,
        invitation: {
          id: null,
          code: resolved.code,
          kind: 'room_link',
          room: resolved.room,
          inviter: null,
          status: 'pending',
        },
      });
    }

    const { invitation } = resolved;
    if (invitation.status !== 'pending') {
      return res.status(410).json({ success: false, message: 'Room invite link is no longer active' });
    }

    if (invitation.inviteeId !== req.user.id) {
      return res.status(403).json({ success: false, message: 'This invite is not for you' });
    }

    res.json({
      success: true,
      invitation: {
        id: invitation.id,
        code: invitation.code,
        kind: 'personal',
        room: invitation.room,
        inviter: invitation.inviter,
        status: invitation.status,
        createdAt: invitation.createdAt,
      },
    });
  } catch (error) {
    next(error);
  }
});

// @route   GET /api/rooms/invitations
// @desc    Get pending room invitations for the current user
// @access  Private
router.get('/invitations', protect, async (req, res, next) => {
  try {
    const invitations = await prisma.roomInvitation.findMany({
      where: { inviteeId: req.user.id, status: 'pending' },
      include: {
        room: { select: { id: true, name: true, roomDp: true, isActive: true, endDate: true } },
        inviter: { select: { id: true, username: true, avatar: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ success: true, invitations });
  } catch (error) {
    next(error);
  }
});

// @route   PUT /api/rooms/invitations/:invitationId/respond
// @desc    Accept or decline a room invitation
// @access  Private (invited user)
router.put('/invitations/:invitationId/respond', protect, async (req, res, next) => {
  try {
    const { response } = req.body;
    if (response !== 'accept' && response !== 'decline') {
      return res.status(400).json({ success: false, message: 'Response must be accept or decline' });
    }

    const invitation = await prisma.roomInvitation.findUnique({
      where: { id: req.params.invitationId },
      include: {
        room: { include: { members: true } },
        inviter: { select: { id: true, username: true } },
      },
    });
    if (!invitation || invitation.inviteeId !== req.user.id) {
      return res.status(404).json({ success: false, message: 'Room invitation not found' });
    }
    if (invitation.status !== 'pending') {
      return res.status(409).json({ success: false, message: 'This room invitation has already been answered' });
    }
    if (response === 'decline') {
      await prisma.roomInvitation.update({
        where: { id: invitation.id },
        data: { status: 'declined' },
      });
      return res.json({ success: true, response: 'declined' });
    }

    const now = new Date();
    if (!invitation.room.isActive || (invitation.room.endDate && invitation.room.endDate <= now)) {
      return res.status(410).json({ success: false, message: 'This room is no longer accepting members' });
    }

    const result = await prisma.$transaction(async tx => {
      const currentInvitation = await tx.roomInvitation.findUnique({ where: { id: invitation.id } });
      if (!currentInvitation || currentInvitation.status !== 'pending' || currentInvitation.inviteeId !== req.user.id) {
        throw Object.assign(new Error('This room invitation has already been answered'), { statusCode: 409 });
      }
      const existingMembership = await tx.roomMember.findUnique({
        where: { roomId_userId: { roomId: invitation.roomId, userId: req.user.id } },
      });
      if (existingMembership?.status === 'active') {
        throw Object.assign(new Error('You are already an active member of this room'), { statusCode: 409 });
      }
      if (existingMembership?.status === 'kicked') {
        throw Object.assign(new Error('You cannot rejoin this room from an invitation'), { statusCode: 403 });
      }

      const activeCount = await tx.roomMember.count({
        where: { roomId: invitation.roomId, status: 'active' },
      });
      if (activeCount >= invitation.room.maxMembers) {
        throw Object.assign(new Error('Room has reached maximum capacity'), { statusCode: 409 });
      }

      if (existingMembership) {
        await tx.roomMember.update({
          where: { id: existingMembership.id },
          data: { status: 'active', role: 'member' },
        });
      } else {
        await tx.roomMember.create({
          data: {
            roomId: invitation.roomId,
            userId: req.user.id,
            role: 'member',
            status: 'active',
            points: 0,
          },
        });
      }
      await tx.roomInvitation.update({
        where: { id: invitation.id },
        data: { status: 'accepted' },
      });
      const systemMessage = await tx.chatMessage.create({
        data: {
          roomId: invitation.roomId,
          userId: req.user.id,
          content: `${req.user.username} joined the room`,
          type: 'system',
          ...getRoomRecordTimestamps(invitation.room.chatRetentionDays),
        },
        include: { user: { select: { id: true, username: true, avatar: true } } },
      });
      return { roomId: invitation.roomId, roomName: invitation.room.name, systemMessage };
    });

    const io = req.app.get('io');
    if (io) {
      io.to(result.roomId).emit('room:membersUpdated', { roomId: result.roomId });
      io.to(result.roomId).emit('member:joined', {
        roomId: result.roomId,
        user: { id: req.user.id, _id: req.user.id, username: req.user.username, avatar: req.user.avatar },
      });
      io.to(result.roomId).emit('chat:message', {
        message: {
          ...result.systemMessage,
          _id: result.systemMessage.id,
          message: result.systemMessage.content,
          messageType: 'system',
          userId: result.systemMessage.user
            ? { ...result.systemMessage.user, _id: result.systemMessage.user.id }
            : null,
        },
      });
      io.to(`user:${req.user.id}`).emit('room:invitationUpdated', { invitationId: invitation.id, response: 'accepted' });
      io.to(`user:${invitation.inviterId}`).emit('room:invitationAccepted', {
        roomId: result.roomId,
        roomName: result.roomName,
        userId: req.user.id,
        username: req.user.username,
      });
    }
    res.json({ success: true, response: 'accepted', roomId: result.roomId, roomName: result.roomName });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    next(error);
  }
});

// @route   GET /api/rooms
// @desc    Get all rooms for current user
// @access  Private
router.get('/', protect, async (req, res, next) => {
  try {
    const { type } = req.query;
    
    if (type === 'public') {
      // Get public rooms that user is NOT a member of
      // Optimized: First get user's room IDs, then exclude them
      const t0 = Date.now();
      
      // Get IDs of rooms user is already in (faster than nested query)
      const userRoomIds = await prisma.roomMember.findMany({
        where: { userId: req.user.id },
        select: { roomId: true }
      });
      const excludeRoomIds = userRoomIds.map(r => r.roomId);
      
      // Get rooms user owns
      const ownedRooms = await prisma.room.findMany({
        where: { ownerId: req.user.id },
        select: { id: true }
      });
      const ownedRoomIds = ownedRooms.map(r => r.id);
      
      // Combine exclusions
      const allExcludeIds = [...new Set([...excludeRoomIds, ...ownedRoomIds])];
      
      const rooms = await prisma.room.findMany({
        where: {
          isPrivate: false,
          ...activeRoomWhere(),
          ...(allExcludeIds.length > 0 ? { id: { notIn: allExcludeIds } } : {})
        },
        select: {
          id: true,
          name: true,
          description: true,
          isPrivate: true,
          requireApproval: true,
          maxMembers: true,
          chatRetentionDays: true,
          isPremium: true,
          premiumActivatedAt: true,
          streak: true,
          ownerId: true,
          startDate: true,
          endDate: true,
          isActive: true,
          coverImage: true,
          roomDp: true,
          createdAt: true,
          updatedAt: true,
          owner: { select: { id: true, username: true } },
          members: {
            select: {
              id: true,
              userId: true,
              role: true,
              points: true,
              status: true,
              joinedAt: true,
              user: { select: { id: true, username: true, avatar: true } }
            }
          },
          tasks: {
            where: { isActive: true },
            select: { id: true }
          }
        },
        orderBy: { createdAt: 'desc' },
        take: 30
      });
      logger.info(`Public room discovery returned ${rooms.length} rooms in ${Date.now() - t0}ms`);
      
      return res.json({
        success: true,
        count: rooms.length,
        rooms: rooms.map(room => {
          const formattedRoom = formatRoomResponse({
            ...room,
            chatMessages: (room.chatMessages || []).filter(message =>
              !isRoomRecordExpired(message, room.chatRetentionDays),
            ).slice(0, 1),
          }, req.user.id);
          delete formattedRoom.joinCode;
          return formattedRoom;
        })
      });
    }
    
    // Get user's rooms (owned or member)
    // Parallelise the two independent ID lookups before combining.
    const t0 = Date.now();

    const [memberRoomIds, ownedRoomIds] = await Promise.all([
      // Pending is included deliberately: a user awaiting approval must see the
      // request's outcome in the messages screen, not have the room vanish.
      prisma.roomMember.findMany({
        where: { userId: req.user.id, status: { in: ['active', 'pending'] } },
        select: { roomId: true }
      }),
      prisma.room.findMany({
        where: { ownerId: req.user.id, ...activeRoomWhere() },
        select: { id: true }
      }),
    ]);
    const memberIds = memberRoomIds.map(r => r.roomId);
    const ownedIds = ownedRoomIds.map(r => r.id);
    
    // Combine and dedupe
    const allRoomIds = [...new Set([...memberIds, ...ownedIds])];
    
    if (allRoomIds.length === 0) {
      return res.json({ success: true, count: 0, rooms: [] });
    }
    
    const rooms = await prisma.room.findMany({
      where: {
        id: { in: allRoomIds },
        // Frozen rooms stay in the list during the grace window so owners can
        // renew and members can see why the room is read-only.
        OR: [
          activeRoomWhere(),
          { status: 'frozen' },
        ],
      },
      include: {
        owner: { select: { id: true, username: true } },
        members: {
          select: {
            id: true,
            userId: true,
            role: true,
            points: true,
            status: true,
            joinedAt: true,
            user: { select: { id: true, username: true, avatar: true } }
          }
        },
        tasks: {
          where: { isActive: true },
          select: {
            id: true,
            roomId: true,
            title: true,
            description: true,
            taskType: true,
            daysOfWeek: true,
            dueDate: true,
            points: true,
            isActive: true,
            createdAt: true,
            assignments: {
              where: { userId: req.user.id },
              select: { status: true, userId: true }
            }
          }
        },
        // The messages screen sorts rooms alongside 1:1 chats by recency and shows
        // the latest line as the preview, exactly like a DM row. Taking the single
        // most recent message per room is enough for both, and costs one query
        // rather than a query per room.
        //
        // Relation field is `chatMessages`, not `messages`.
        chatMessages: {
          where: {
            deletedFor: null,
            OR: [
              { expiresAt: { gt: new Date() } },
              { expiresAt: null, createdAt: { gte: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000) } },
            ],
          },
          orderBy: { createdAt: 'desc' },
          take: 50,
          select: {
            content: true,
            createdAt: true,
            expiresAt: true,
            mediaUrl: true,
            mediaType: true,
            mediaName: true,
            userId: true,
            user: { select: { username: true } }
          }
        }
      },
      orderBy: { updatedAt: 'desc' },
      take: 50
    });
    logger.info(`Room list returned ${rooms.length} rooms in ${Date.now() - t0}ms`);

    // Get today's date for task completion status
    const today = new Date();
    const todayStr = today.toISOString().split('T')[0];

    // Get all task completions for today for this user across all their rooms
    const roomIds = rooms.map(r => r.id);
    const readableRoomIds = rooms
      .filter(room => room.ownerId === req.user.id || room.members.some(
        member => member.userId === req.user.id && member.status === 'active',
      ))
      .map(room => room.id);
    const [userCompletions, roomPreferences, roomUnreadCounts] = await Promise.all([
      roomIds.length === 0
        ? Promise.resolve([])
        : prisma.taskCompletion.findMany({
          where: {
            userId: req.user.id,
            roomId: { in: roomIds },
            completionDate: todayStr
          },
          select: { taskId: true, completedAt: true }
        }),
      roomIds.length === 0
        ? Promise.resolve([])
        : prisma.conversationPreference.findMany({
          where: {
            userId: req.user.id,
            friendId: { in: roomIds.map(roomPreferenceKey) },
          },
          select: { friendId: true, pinned: true, muted: true },
        }),
      getRoomUnreadCounts(rooms.filter(room => readableRoomIds.includes(room.id)), req.user.id),
    ]);

    // Add isCompleted status to each task in each room
    const completionByTaskId = new Map(userCompletions.map(completion => [completion.taskId, completion]));
    const preferenceByRoomId = new Map(
      roomPreferences.map(preference => [preference.friendId.slice('room:'.length), preference]),
    );
    const roomsWithTaskStatus = rooms.map(room => {
      const membership = room.members.find(member => member.userId === req.user.id);
      if (membership?.status === 'pending') {
        const pendingRoom = formatRoomResponse({
          id: room.id,
          ownerId: '',
          name: room.name,
          isPrivate: room.isPrivate,
          isActive: room.isActive,
          roomDp: room.roomDp,
          coverImage: room.coverImage,
          createdAt: room.createdAt,
          updatedAt: room.updatedAt,
          members: [membership],
          tasks: [],
          chatMessages: [],
          viewerPreference: preferenceByRoomId.get(room.id),
        }, req.user.id);
        pendingRoom.userRole = 'pending';
        pendingRoom.unreadCount = 0;
        return pendingRoom;
      }

      const formatted = formatRoomResponse({
        ...room,
        chatMessages: (room.chatMessages || []).filter(message =>
          !isRoomRecordExpired(message, room.chatRetentionDays),
        ).slice(0, 1),
        viewerPreference: preferenceByRoomId.get(room.id),
      }, req.user?.id);
      formatted.unreadCount = roomUnreadCounts.get(room.id) || 0;
      formatted.userRole = room.ownerId === req.user.id
        ? 'owner'
        : membership?.status === 'pending'
          ? 'pending'
          : membership?.role || 'member';
      formatted.tasks = formatted.tasks.map(task => {
        const completion = completionByTaskId.get(task.id);
        return {
          ...task,
          isCompleted: Boolean(completion),
          completedAt: completion?.completedAt || null,
        };
      });
      return formatted;
    });

    res.json({
      success: true,
      count: roomsWithTaskStatus.length,
      rooms: roomsWithTaskStatus
    });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/rooms
// @desc    Create a new room
// @access  Private
router.post('/', protect, validate(createRoomSchema), async (req, res, next) => {
  try {
    const { name, description, isPublic, maxMembers, tasks, duration, chatRetentionDays, requireApproval, coverImage, roomDp } = req.body;

    // Calculate expiry date based on duration (max 1 month)
    const endDate = calculateExpiryDate(duration || '1_month');
    const joinCode = generateJoinCode();

    // Validate chatRetentionDays (1-5)
    const retentionDays = chatRetentionDays ? Math.min(5, Math.max(1, parseInt(chatRetentionDays))) : 3;

    const room = await prisma.room.create({
      data: {
        name,
        description: description || null,
        ownerId: req.user.id,
        joinCode,
        isPrivate: !isPublic,
        requireApproval: requireApproval === true,
        maxMembers: maxMembers || 50,
        chatRetentionDays: retentionDays,
        endDate,
        coverImage: coverImage || null,
        roomDp: roomDp || null,
        members: {
          create: {
            userId: req.user.id,
            role: 'owner',
            points: 0
          }
        },
        tasks: tasks && tasks.length > 0 ? {
          create: tasks.map(task => {
            const taskType = normalizeRoomTaskType(task.taskType || task.frequency);
            if (taskType === 'one-time' && !task.dueDate) {
              throw new Error('One-time tasks require a date');
            }
            let daysOfWeek = '';
            if (taskType === 'custom' && Array.isArray(task.daysOfWeek)) {
              const validDays = task.daysOfWeek.filter(d => d >= 0 && d <= 6);
              daysOfWeek = validDays.join(',');
            }
            return {
              title: task.title,
              description: task.description || null,
              taskType: normalizeRoomTaskType(taskType),
              daysOfWeek: daysOfWeek || null,
               dueDate: normalizeRoomTaskType(taskType) === 'one-time' && task.dueDate ? new Date(task.dueDate) : null,
              points: Math.min(10, Math.max(1, task.points || 5)), // Clamp points to 1-10
              hasThread: task.hasThread === true
            };
          })
        } : undefined
      },
      include: {
        owner: { select: { id: true, username: true } },
        members: {
          include: {
            user: { select: { id: true, username: true, avatar: true } }
          }
        },
        tasks: true
      }
    });

    // Auto-assign the room creator to every task created with the room, so
    // their own tasks are "accepted" rather than spectating.
    // NOTE: no `skipDuplicates` — Prisma does not support it on SQLite, and
    // these tasks were just created in this request so duplicates are impossible.
    if (Array.isArray(room.tasks) && room.tasks.length > 0) {
      try {
        await prisma.roomTaskAssignment.createMany({
          data: room.tasks.map(task => ({
            taskId: task.id,
            userId: req.user.id,
            status: 'accepted',
            assignedBy: req.user.id
          }))
        });
      } catch (assignmentError) {
        logger.error('Failed to auto-assign room creator to tasks');
      }
    }

    // Publish only a refresh signal. Room contents and join codes must remain
    // behind the authenticated room-list/detail routes.
    const io = req.app.get('io');
    if (io) {
      const event = { roomId: room.id };
      if (room.isPrivate) {
        io.to(`user:${req.user.id}`).emit('room:created', event);
      } else {
        io.emit('room:created', event);
      }
    }

    logger.info('Room created');
    fireTrophyCheck(req.user.id);
    res.status(201).json({
      success: true,
      room: formatRoomResponse(room, req.user?.id)
    });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/rooms/:id/renew
// @desc    Extend a room's end date and lift a freeze
// @access  Private (owner or room admin)
router.post('/:id/renew', protect, isRoomAdmin, async (req, res, next) => {
  try {
    const duration = String(req.body?.duration || '');
    const days = RENEW_DURATION_DAYS[duration];
    if (!days) {
      return res.status(400).json({
        success: false,
        message: 'Choose a renewal length: 1_week, 2_weeks or 1_month',
      });
    }

    const room = req.room;
    const now = new Date();
    const currentEnd = room.endDate ? new Date(room.endDate) : null;
    // Renewing early keeps the days the room has left; renewing during the
    // grace window restarts the clock from now.
    const base = currentEnd && currentEnd > now ? currentEnd : now;
    const endDate = new Date(base.getTime() + days * DAY_MS);

    const updated = await prisma.room.update({
      where: { id: room.id },
      data: {
        endDate,
        status: 'active',
        isActive: true,
        freezeUntil: null,
      },
    });

    const io = req.app.get('io');
    if (io) {
      io.to(room.id)
        .to(`user:${room.ownerId}`)
        .emit('room:updated', { room: updated, roomId: room.id });
    }

    logger.info('Room renewed');
    res.json({
      success: true,
      room: formatRoomResponse({
        ...updated,
        owner: room.owner,
        members: room.members,
      }, req.user.id),
    });
  } catch (error) {
    next(error);
  }
});

// @route   GET /api/rooms/:id
// @desc    Get room details
// @access  Private (must be member)
router.get('/unread-count', protect, async (req, res, next) => {
  try {
    const [memberships, ownedRooms] = await Promise.all([
      prisma.roomMember.findMany({
        where: { userId: req.user.id, status: 'active' },
        select: { roomId: true },
      }),
      prisma.room.findMany({
        where: { ownerId: req.user.id, ...activeRoomWhere() },
        select: { id: true, chatRetentionDays: true },
      }),
    ]);
    const roomIds = [...new Set([
      ...memberships.map(member => member.roomId),
      ...ownedRooms.map(room => room.id),
    ])];
    const membershipRoomIds = memberships.map(member => member.roomId);
    const membershipRooms = membershipRoomIds.length
      ? await prisma.room.findMany({
        where: { id: { in: membershipRoomIds } },
        select: { id: true, chatRetentionDays: true },
      })
      : [];
    const rooms = [...new Map([...membershipRooms, ...ownedRooms].map(room => [room.id, room])).values()];
    const counts = await getRoomUnreadCounts(rooms, req.user.id);
    const unreadCount = [...counts.values()].reduce((total, count) => total + count, 0);
    res.json({ success: true, unreadCount });
  } catch (error) {
    next(error);
  }
});

router.get('/:id', protect, isRoomMember, async (req, res, next) => {
  try {
    const room = formatRoomResponse(req.room, req.user?.id);
    const membership = req.room.members?.find(member => member.userId === req.user.id);
    room.userRole = req.room.ownerId === req.user.id
      ? 'owner'
      : membership?.status === 'pending'
        ? 'pending'
        : membership?.role || 'member';

    // Join code is owner-private unless the owner opts to reveal it to all members.
    const isOwner = req.room.ownerId === req.user.id;
    if (!isOwner && !req.room.showJoinCode) {
      delete room.joinCode;
    }

    res.json({
      success: true,
      room
    });
  } catch (error) {
    next(error);
  }
});

// @route   PUT /api/rooms/:id
// @desc    Update room
// @access  Private (owner or room admin)
router.put('/:id', protect, isRoomAdmin, validate(updateRoomSchema), async (req, res, next) => {
  try {
    const { name, description, isPublic, maxMembers, coverImage, roomDp } = req.body;

    const updateData = {};
    if (name) updateData.name = name;
    if (description !== undefined) updateData.description = description;
    if (isPublic !== undefined) updateData.isPrivate = !isPublic;
    if (maxMembers) updateData.maxMembers = maxMembers;
    if (coverImage !== undefined) updateData.coverImage = coverImage;
    if (roomDp !== undefined) updateData.roomDp = roomDp;

    const room = await prisma.room.update({
      where: { id: req.params.id },
      data: updateData,
      include: {
        owner: { select: { id: true, username: true } },
        members: {
          include: {
            user: { select: { id: true, username: true, avatar: true } }
          }
        },
        tasks: true
      }
    });

    // Emit socket event
    const io = req.app.get('io');
    const roomEvent = formatRoomEvent(room, req.user?.id);
    io.to(room.id).emit('room:updated', roomEvent);

    logger.info('Room updated');
    res.json({
      success: true,
      room: formatRoomResponse(room, req.user?.id)
    });
  } catch (error) {
    next(error);
  }
});

router.put('/:id/dp', protect, isRoomAdmin, validate(updateRoomDpSchema), async (req, res, next) => {
  try {
    const { roomDp } = req.body;

    const room = await prisma.room.update({
      where: { id: req.params.id },
      data: { roomDp },
      include: {
        owner: { select: { id: true, username: true } },
        members: {
          include: {
            user: { select: { id: true, username: true, avatar: true } }
          }
        },
        tasks: true
      }
    });

    const io = req.app.get('io');
    const roomEvent = formatRoomEvent(room, req.user?.id);
    io.to(room.id).emit('room:updated', roomEvent);

    res.json({ success: true, room: formatRoomResponse(room, req.user?.id) });
  } catch (error) {
    next(error);
  }
});

// @route   DELETE /api/rooms/:id
// @desc    Delete room
// @access  Private (owner only)
router.delete('/:id', protect, isRoomOwner, async (req, res, next) => {
  try {
    // Get all room members (exclude owner)
    const roomMembers = getActiveRoomMemberIds(req.room, req.user.id);

    // Delete the room. Because of `onDelete: Cascade` in the Prisma schema,
    // this single command safely and instantly deletes all related tasks, 
    // members, chat messages, and completions without causing a SQLite deadlock.
    await prisma.room.delete({
      where: { id: req.params.id }
    });

    await Promise.allSettled(roomMembers.map(recipientId => NotificationService.createNotification({
      recipientId,
      type: 'room_disbanded',
      title: 'Room disbanded',
      message: `${req.room.name} was disbanded by ${req.user.username}.`,
      roomId: req.params.id,
      entityId: req.params.id,
      data: {
        roomId: req.params.id,
        roomName: req.room.name,
        senderId: req.user.id,
        senderUsername: req.user.username,
      },
    })));

    // Notify members about room disbanding
    if (roomMembers.length > 0) {
      PushNotificationService.notifyRoomDisbanded(
        roomMembers,
        req.room.name,
        req.params.id
      ).catch(() => logger.error('Room push notification failed'));
    }

    // Emit socket event
    const io = req.app.get('io');
    if (io) {
      io.to(req.room.id).emit('room:deleted', { roomId: req.room.id });
    }

    logger.info('Room deleted');
    res.json({
      success: true,
      message: 'Room deleted successfully'
    });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/rooms/join
// @desc    Join a room with code
// @access  Private
router.post('/join', protect, validate(joinRoomSchema), async (req, res, next) => {
  try {
    const normalizedJoinCode = typeof req.body.joinCode === 'string'
      ? req.body.joinCode.trim().toUpperCase()
      : '';
    const requestedRoomId = typeof req.body.roomId === 'string' ? req.body.roomId.trim() : '';

    if (!normalizedJoinCode && !requestedRoomId) {
      return res.status(400).json({
        success: false,
        message: 'A valid room code is required'
      });
    }

    const room = await prisma.room.findFirst({
      where: {
        ...(requestedRoomId ? { id: requestedRoomId } : { joinCode: normalizedJoinCode }),
        isActive: true
      },
      include: {
        members: true
      }
    });

    if (!room) {
      logger.warn('Room join failed: no active room matched the supplied identifier');
      return res.status(404).json({
        success: false,
        message: 'Room not found with provided code'
      });
    }

    if (
      room.isPrivate &&
      requestedRoomId &&
      normalizedJoinCode !== room.joinCode
    ) {
      return res.status(404).json({
        success: false,
        message: 'Room not found with provided code'
      });
    }

    // Check if room has expired
    if (room.endDate && new Date() > room.endDate) {
      return res.status(400).json({
        success: false,
        message: 'This room has expired and is no longer accepting members'
      });
    }

    // Check if already a member
    const isMember = room.members.some(m => m.userId === req.user.id);
    const isOwner = room.ownerId === req.user.id;

    if (isMember || isOwner) {
      return res.status(400).json({
        success: false,
        message: 'You are already a member of this room'
      });
    }

    // Check room capacity (only count active members)
    const activeMembers = room.members.filter(m => m.status === 'active');
    if (activeMembers.length >= room.maxMembers) {
      return res.status(400).json({
        success: false,
        message: 'Room has reached maximum capacity'
      });
    }

    // Get existing members before adding new one (for notifications)
    const existingMembers = getActiveRoomMemberIds(room, req.user.id);

    // Check if room requires approval
    const needsApproval = room.requireApproval === true;
    const memberStatus = needsApproval ? 'pending' : 'active';

    // Add member (pending or active based on requireApproval)
    await prisma.roomMember.create({
      data: {
        roomId: room.id,
        userId: req.user.id,
        role: 'member',
        points: 0,
        status: memberStatus
      }
    });

    // If needs approval, notify owner and return early
    if (needsApproval) {
      // Notify room owner
      await NotificationService.createNotification({
        recipientId: room.ownerId,
        type: 'room_join_requested',
        title: `Join Request for ${room.name}`,
        message: `${req.user.username} wants to join your room`,
        roomId: room.id,
        data: {
          roomId: room.id,
          roomName: room.name,
          requesterId: req.user.id,
          requesterName: req.user.username,
          senderId: req.user.id,
          senderUsername: req.user.username,
        }
      });

      // Emit socket event to owner
      const io = req.app.get('io');
      io.to(`user:${room.ownerId}`).emit('room:joinRequest', {
        roomId: room.id,
        roomName: room.name,
        user: { id: req.user.id, _id: req.user.id, username: req.user.username, avatar: req.user.avatar }
      });

      logger.info('Room join requested; pending approval');
      return res.json({
        success: true,
        pending: true,
        message: 'Your join request has been sent. Waiting for owner approval.'
      });
    }

    // Create system message (only if approved)
    const systemMessage = await prisma.chatMessage.create({
      data: {
        roomId: room.id,
        userId: req.user.id,
        content: `${req.user.username} joined the room`,
        type: 'system',
        ...getRoomRecordTimestamps(room.chatRetentionDays),
      }
    });

    // Get updated room
    const updatedRoom = await prisma.room.findUnique({
      where: { id: room.id },
      include: {
        owner: { select: { id: true, username: true } },
        members: {
          include: {
            user: { select: { id: true, username: true, avatar: true } }
          }
        },
        tasks: true
      }
    });

    // Create notifications for existing members
    for (const memberId of existingMembers) {
      try {
        await NotificationService.createNotification({
          recipientId: memberId,
          type: 'room_joined',
          title: `New Member in ${room.name}`,
          message: `${req.user.username} joined the room`,
          roomId: room.id,
          data: {
            roomId: room.id,
            roomName: room.name,
            senderId: req.user.id,
            senderUsername: req.user.username,
          }
        });
      } catch {
        logger.error('Room join notification creation failed');
      }
    }

    // Send push notifications to existing members
    if (existingMembers.length > 0) {
      PushNotificationService.notifyMemberJoined(
        existingMembers,
        req.user.username,
        room.name,
        room.id
      ).catch(() => logger.error('Room push notification failed'));
    }

    // Emit socket event
    const io = req.app.get('io');
    io.to(room.id).emit('member:joined', {
      roomId: room.id,
      user: { id: req.user.id, _id: req.user.id, username: req.user.username, avatar: req.user.avatar }
    });

    logger.info('User joined room');
    fireTrophyCheck(req.user.id);
    res.json({
      success: true,
        room: formatRoomResponse(updatedRoom, req.user?.id)
    });
  } catch (error) {
    next(error);
  }
});

// @route   DELETE /api/rooms/:id/leave
// @desc    Leave a room
// @access  Private
router.delete('/:id/leave', protect, isRoomMember, async (req, res, next) => {
  try {
    if (req.room.ownerId === req.user.id) {
      return res.status(400).json({
        success: false,
        message: 'Room owner cannot leave. Please transfer ownership or delete the room.'
      });
    }

    // Get remaining members before removal (for notifications)
    const remainingMembers = getActiveRoomMemberIds(req.room, req.user.id);

    // Remove member
    await prisma.roomMember.deleteMany({
      where: {
        roomId: req.room.id,
        userId: req.user.id
      }
    });

    const io = req.app.get('io');
    if (io) {
      if (typeof io.revokeRoomAccess === 'function') {
        await io.revokeRoomAccess(req.room.id, req.user.id);
      } else {
        await io.in(`user:${req.user.id}`).socketsLeave(req.room.id);
      }
    }
    
    // Delete all task completions for this user in this room
    await prisma.taskCompletion.deleteMany({
      where: {
        userId: req.user.id,
        roomId: req.room.id
      }
    });
    
    // Delete user room progress
    await prisma.userRoomProgress.deleteMany({
      where: {
        userId: req.user.id,
        roomId: req.room.id
      }
    });

    // Create system message
    const systemMessage = await prisma.chatMessage.create({
      data: {
        roomId: req.room.id,
        userId: req.user.id,
        content: `${req.user.username} left the room`,
        type: 'system',
        ...getRoomRecordTimestamps(req.room.chatRetentionDays),
      }
    });

    // Create notifications for remaining members
    for (const memberId of remainingMembers) {
      try {
        await NotificationService.createNotification({
          recipientId: memberId,
          type: 'room_left',
          title: `Member Left ${req.room.name}`,
          message: `${req.user.username} left the room`,
          roomId: req.room.id,
          data: {
            roomId: req.room.id,
            roomName: req.room.name,
            senderId: req.user.id,
            senderUsername: req.user.username,
          }
        });
      } catch {
        logger.error('Room leave notification creation failed');
      }
    }

    if (remainingMembers.length > 0 && typeof PushNotificationService.notifyMemberLeft === 'function') {
      PushNotificationService.notifyMemberLeft(
        remainingMembers,
        req.user.username,
        req.room.name,
        req.room.id,
      ).catch(() => logger.error('Room push notification failed'));
    }

    // Emit socket event to room and to the user who left
    const eventData = {
      roomId: req.room.id,
      userId: req.user.id,
      username: req.user.username
    };
    
    if (io) {
      // Emit to room (for other members)
      io.to(req.room.id).emit('member:left', eventData);
      
      // IMPORTANT: Also emit to the user's personal channel
      // because they've already left the room channel
      io.to(`user:${req.user.id}`).emit('member:left', eventData);
      io.to(req.room.id).emit('room:membersUpdated', { roomId: req.room.id });
    }

    logger.info('User left room');
    res.json({
      success: true,
      message: 'Left room successfully'
    });
  } catch (error) {
    next(error);
  }
});

// @route   PUT /api/rooms/:id/preferences
// @desc    Update the current member's room-chat list preferences
// @access  Private (room member)
router.put('/:id/preferences', protect, isRoomMember, async (req, res, next) => {
  try {
    const { pinned, muted } = req.body;
    if (pinned === undefined && muted === undefined) {
      return res.status(400).json({ success: false, message: 'Provide a pin or mute preference' });
    }
    if ((pinned !== undefined && typeof pinned !== 'boolean') ||
        (muted !== undefined && typeof muted !== 'boolean')) {
      return res.status(400).json({ success: false, message: 'Room preferences must be boolean values' });
    }

    const preference = await prisma.conversationPreference.upsert({
      where: {
        userId_friendId: {
          userId: req.user.id,
          friendId: roomPreferenceKey(req.room.id),
        },
      },
      create: {
        userId: req.user.id,
        friendId: roomPreferenceKey(req.room.id),
        ...(pinned !== undefined ? { pinned } : {}),
        ...(muted !== undefined ? { muted } : {}),
      },
      update: {
        ...(pinned !== undefined ? { pinned } : {}),
        ...(muted !== undefined ? { muted } : {}),
      },
      select: { pinned: true, muted: true },
    });
    res.json({ success: true, preference });
  } catch (error) {
    next(error);
  }
});

// @route   DELETE /api/rooms/:id/members/:userId
// @desc    Remove a member from room
// @access  Private (owner, or admin for regular members)
router.delete('/:id/members/:userId', protect, isRoomAdmin, async (req, res, next) => {
  try {
    const { userId } = req.params;

    if (userId === req.user.id) {
      return res.status(400).json({
        success: false,
        message: 'Cannot remove yourself. Use leave endpoint instead.'
      });
    }

    if (userId === req.room.ownerId) {
      return res.status(400).json({
        success: false,
        message: 'The room owner cannot be removed'
      });
    }

    // Admins may only remove regular members; demoting/removing another admin
    // stays an owner-only action.
    const target = req.room.members.find(m => m.userId === userId);
    if (req.roomRole === 'admin' && target?.role === 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Only the room owner can remove an admin'
      });
    }

    const removedUser = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, username: true }
    });

    // Remove member
    await prisma.roomMember.deleteMany({
      where: {
        roomId: req.room.id,
        userId: userId
      }
    });

    const io = req.app.get('io');
    if (io) {
      if (typeof io.revokeRoomAccess === 'function') {
        await io.revokeRoomAccess(req.room.id, userId);
      } else {
        await io.in(`user:${userId}`).socketsLeave(req.room.id);
      }
    }
    
    // Delete all task completions for this user in this room
    await prisma.taskCompletion.deleteMany({
      where: {
        userId: userId,
        roomId: req.room.id
      }
    });
    
    // Delete user room progress
    await prisma.userRoomProgress.deleteMany({
      where: {
        userId: userId,
        roomId: req.room.id
      }
    });

    // Create system message
    if (removedUser) {
      await prisma.chatMessage.create({
        data: {
          roomId: req.room.id,
          userId: req.user.id,
          content: `${removedUser.username} was removed from the room`,
          type: 'system',
          ...getRoomRecordTimestamps(req.room.chatRetentionDays),
        }
      });

      await NotificationService.createNotification({
        recipientId: userId,
        type: 'room_member_removed',
        title: `Removed from ${req.room.name}`,
        message: `${req.user.username} removed you from the room.`,
        roomId: req.room.id,
        data: {
          roomId: req.room.id,
          roomName: req.room.name,
          senderId: req.user.id,
          senderUsername: req.user.username,
        },
      });
      if (typeof PushNotificationService.notifyMemberRemoved === 'function') {
        PushNotificationService.notifyMemberRemoved(
          userId,
          req.user.username,
          req.room.name,
          req.room.id,
          req.user.id,
        ).catch(() => logger.error('Member removal push failed'));
      }
    }

    // Emit socket event after revoking all of the removed member's room sockets.
    io.to(req.room.id).emit('member:kicked', {
      roomId: req.room.id,
      userId,
      oderId: userId, // legacy key — older clients still read this
      username: removedUser?.username || 'User'
    });
    io.to(req.room.id).emit('room:membersUpdated', { roomId: req.room.id });
    // Notify all of the removed user's devices after forcibly removing their
    // sockets from the room channel.
    io.to(`user:${userId}`).emit('member:kicked', {
      roomId: req.room.id,
      userId,
      username: removedUser?.username || 'User'
    });

    logger.info('Member removed from room');
    res.json({
      success: true,
      message: 'Member removed successfully'
    });
  } catch (error) {
    next(error);
  }
});

// @route   PUT /api/rooms/:id/members/:userId/role
// @desc    Promote a member to admin, or demote an admin back to member
// @access  Private (owner only; admins cannot override member roles)
router.put('/:id/members/:userId/role', protect, isRoomOwner, validate(updateMemberRoleSchema), async (req, res, next) => {
  try {
    const { userId } = req.params;
    const { role } = req.body;

    if (userId === req.room.ownerId) {
      return res.status(400).json({
        success: false,
        message: "The room owner's role cannot be changed"
      });
    }

    const member = await prisma.roomMember.findFirst({
      where: {
        roomId: req.room.id,
        userId: userId,
        status: 'active'
      }
    });

    if (!member) {
      return res.status(404).json({
        success: false,
        message: 'Member not found in this room'
      });
    }

    if (member.role === role) {
      return res.status(400).json({
        success: false,
        message: role === 'admin' ? 'Member is already an admin' : 'Member is already a regular member'
      });
    }

    await prisma.roomMember.update({
      where: { id: member.id },
      data: { role }
    });

    const targetUser = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, username: true, avatar: true }
    });

    const promoted = role === 'admin';
    const username = targetUser?.username || 'User';

    // Create system message
    await prisma.chatMessage.create({
      data: {
        roomId: req.room.id,
        userId: req.user.id,
        content: promoted
          ? `${username} is now a room admin`
          : `${username} is no longer a room admin`,
        type: 'system',
        ...getRoomRecordTimestamps(req.room.chatRetentionDays),
      }
    });

    // Notify the affected member
    await NotificationService.createNotification({
      recipientId: userId,
      type: 'room_role_changed',
      title: promoted ? `You're now an admin` : 'Admin access removed',
      message: promoted
        ? `You can now help manage ${req.room.name}`
        : `You're now a regular member of ${req.room.name}`,
      roomId: req.room.id,
      data: {
        roomId: req.room.id,
        roomName: req.room.name,
        role,
        senderId: req.user.id,
      }
    });

    // Emit socket events
    const io = req.app.get('io');
    io.to(req.room.id).emit('member:roleChanged', {
      roomId: req.room.id,
      userId,
      role,
      username
    });
    io.to(`user:${userId}`).emit('room:roleChanged', {
      roomId: req.room.id,
      roomName: req.room.name,
      userId,
      role
    });
    io.to(req.room.id).emit('room:membersUpdated', { roomId: req.room.id });

    logger.info('Room member role updated');
    res.json({
      success: true,
      message: promoted ? 'Member promoted to admin' : 'Admin demoted to member',
      member: {
        id: member.id,
        _id: member.id,
        userId: targetUser ? { ...targetUser, _id: targetUser.id } : { _id: userId },
        role
      }
    });
  } catch (error) {
    next(error);
  }
});

// @route   GET /api/rooms/:id/invitation-options
// @desc    List accepted friends and their room invitation status
// @access  Private (active room member allowed to invite)
router.get('/:id/invitation-options', protect, isRoomMember, async (req, res, next) => {
  try {
    const requesterMembership = req.room.members.find(member =>
      member.userId === req.user.id && member.status === 'active',
    );
    const canInvite = req.room.ownerId === req.user.id
      || requesterMembership?.role === 'admin'
      || req.room.membersCanInvite === true;
    if (!canInvite) {
      return res.status(403).json({ success: false, message: 'You do not have permission to invite friends to this room' });
    }

    const friendships = await prisma.friend.findMany({
      where: {
        status: 'accepted',
        OR: [
          { fromUserId: req.user.id },
          { toUserId: req.user.id },
        ],
      },
      select: { fromUserId: true, toUserId: true },
    });
    const friendIds = friendships.map(friend =>
      friend.fromUserId === req.user.id ? friend.toUserId : friend.fromUserId,
    );
    const [friends, blocks, memberships, invitations] = await Promise.all([
      friendIds.length
        ? prisma.user.findMany({
          where: { id: { in: friendIds } },
          select: { id: true, username: true, avatar: true, notificationPreferences: true },
          orderBy: { username: 'asc' },
        })
        : Promise.resolve([]),
      friendIds.length
        ? prisma.userBlock.findMany({
          where: {
            OR: [
              { blockerId: req.user.id, blockedId: { in: friendIds } },
              { blockedId: req.user.id, blockerId: { in: friendIds } },
            ],
          },
          select: { blockerId: true, blockedId: true },
        })
        : Promise.resolve([]),
      prisma.roomMember.findMany({
        where: { roomId: req.room.id, userId: { in: friendIds } },
        select: { userId: true, status: true },
      }),
      prisma.roomInvitation.findMany({
        where: { roomId: req.room.id, inviteeId: { in: friendIds } },
        select: { inviteeId: true, status: true },
      }),
    ]);
    const blockedIds = new Set(blocks.map(block =>
      block.blockerId === req.user.id ? block.blockedId : block.blockerId,
    ));
    const membershipByUser = new Map(memberships.map(member => [member.userId, member.status]));
    const invitationByUser = new Map(invitations.map(invitation => [invitation.inviteeId, invitation.status]));
    res.json({
      success: true,
      friends: friends
        .filter(friend => !blockedIds.has(friend.id))
        .map(friend => {
          const membershipStatus = membershipByUser.get(friend.id);
          const invitationStatus = invitationByUser.get(friend.id);
          const status = membershipStatus === 'active'
            ? 'member'
            : membershipStatus === 'pending'
              ? 'join_requested'
              : membershipStatus === 'kicked'
                ? 'removed'
                : invitationStatus === 'pending'
                  ? 'invited'
                  : 'available';
          const preferences = NotificationService.parsePreferences(friend.notificationPreferences);
          return {
            id: friend.id,
            username: friend.username,
            avatar: friend.avatar,
            status,
            inviteOnly: preferences.roomPrivacy.inviteOnly === true,
          };
        }),
      membersCanInvite: req.room.membersCanInvite === true,
      requireApproval: req.room.requireApproval === true,
      inviteLink: {
        code: req.room.joinCode,
        url: `${process.env.APP_BASE_URL || 'https://krios.app'}/room-invite/${req.room.joinCode}`,
      },
    });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/rooms/:id/invitations
// @desc    Invite an accepted friend to a room
// @access  Private (owner/admin or all members when enabled)
router.post('/:id/invitations', protect, isRoomMember, async (req, res, next) => {
  try {
    const { inviteeId } = req.body;
    if (typeof inviteeId !== 'string' || !inviteeId.trim() || inviteeId === req.user.id) {
      return res.status(400).json({ success: false, message: 'A valid friend must be selected' });
    }
    const requesterMembership = req.room.members.find(member =>
      member.userId === req.user.id && member.status === 'active',
    );
    const canInvite = req.room.ownerId === req.user.id
      || requesterMembership?.role === 'admin'
      || req.room.membersCanInvite === true;
    if (!canInvite) {
      return res.status(403).json({ success: false, message: 'You do not have permission to invite friends to this room' });
    }
    if (!req.room.isActive || (req.room.endDate && req.room.endDate <= new Date())) {
      return res.status(410).json({ success: false, message: 'This room is no longer accepting members' });
    }

    const friendship = await prisma.friend.findFirst({
      where: {
        status: 'accepted',
        OR: [
          { fromUserId: req.user.id, toUserId: inviteeId },
          { fromUserId: inviteeId, toUserId: req.user.id },
        ],
      },
      select: { id: true },
    });
    if (!friendship) {
      return res.status(403).json({ success: false, message: 'Only accepted friends can be invited' });
    }
    const blocked = await prisma.userBlock.findFirst({
      where: {
        OR: [
          { blockerId: req.user.id, blockedId: inviteeId },
          { blockerId: inviteeId, blockedId: req.user.id },
        ],
      },
      select: { id: true },
    });
    if (blocked) {
      return res.status(403).json({ success: false, message: 'This friend cannot be invited' });
    }
    if (req.room.ownerId === inviteeId) {
      return res.status(409).json({ success: false, message: 'This friend is already in the room' });
    }

    const [membership, activeMemberCount, invitee] = await Promise.all([
      prisma.roomMember.findUnique({
        where: { roomId_userId: { roomId: req.room.id, userId: inviteeId } },
        select: { status: true },
      }),
      prisma.roomMember.count({ where: { roomId: req.room.id, status: 'active' } }),
      prisma.user.findUnique({
        where: { id: inviteeId },
        select: { username: true, notificationPreferences: true },
      }),
    ]);
    if (!invitee) {
      return res.status(404).json({ success: false, message: 'Friend not found' });
    }
    if (membership?.status === 'active') {
      return res.status(409).json({ success: false, message: 'This friend is already in the room' });
    }
    if (membership?.status === 'pending') {
      return res.status(409).json({ success: false, message: 'This friend already has a join request waiting for approval' });
    }
    if (membership?.status === 'kicked') {
      return res.status(403).json({ success: false, message: 'A removed member cannot be invited back to this room' });
    }
    if (activeMemberCount >= req.room.maxMembers) {
      return res.status(409).json({ success: false, message: 'Room has reached maximum capacity' });
    }

    const existingInvitation = await prisma.roomInvitation.findUnique({
      where: { roomId_inviteeId: { roomId: req.room.id, inviteeId } },
    });
    const io = req.app.get('io');
    const inviteOnly = NotificationService.parsePreferences(invitee.notificationPreferences)
      .roomPrivacy.inviteOnly === true;

    if (inviteOnly) {
      if (existingInvitation?.status === 'pending') {
        return res.status(409).json({ success: false, message: 'An invitation is already pending for this friend' });
      }
      const code = nanoid(8);
      const invitation = existingInvitation
        ? await prisma.roomInvitation.update({
            where: { id: existingInvitation.id },
            data: { inviterId: req.user.id, status: 'pending', code: existingInvitation.code || code },
          })
        : await prisma.roomInvitation.create({
            data: { roomId: req.room.id, inviterId: req.user.id, inviteeId, code },
          });
      const baseUrl = process.env.APP_BASE_URL || 'https://krios.app';
      const roomInviteUrl = `${baseUrl}/room-invite/${invitation.code || code}`;

      // Send the room invite link as a DM message to the invitee (WhatsApp-style)
      try {
        const inviter = await prisma.user.findUnique({
          where: { id: req.user.id },
          select: { username: true, avatar: true },
        });
        await prisma.directMessage.create({
          data: {
            fromUserId: req.user.id,
            toUserId: inviteeId,
            content: `${inviter?.username || 'A friend'} invited you to join "${req.room.name}" on Krios.\n\n${roomInviteUrl}`,
            linkPreview: {
              url: roomInviteUrl,
              title: `${inviter?.username || 'A friend'} invited you to "${req.room.name}"`,
              description: req.room.isPrivate
                ? 'This room is private — join via this invite link.'
                : 'Open room — anyone with the link can join.',
              image: req.room.roomDp || null,
            },
            read: false,
            forwarded: false,
          },
        });
      } catch (dmErr) {
        // Never fail the invitation because a DM copy couldn't be stored
        logger.warn('Failed to store room invite DM copy:', dmErr);
      }

      await NotificationService.createNotification({
        recipientId: inviteeId,
        type: 'room_invite',
        title: 'Room Invitation',
        message: `${req.user.username} invited you to join ${req.room.name}`,
        roomId: req.room.id,
        entityId: invitation.id,
        data: {
          invitationId: invitation.id,
          roomId: req.room.id,
          roomName: req.room.name,
          inviterId: req.user.id,
          inviterName: req.user.username,
          inviteUrl: roomInviteUrl,
          code: invitation.code || code,
        },
        occurrence: invitation.updatedAt.toISOString(),
      });
      if (io) {
        io.to(`user:${inviteeId}`).emit('room:invitation', {
          invitationId: invitation.id,
          roomId: req.room.id,
          roomName: req.room.name,
          inviterId: req.user.id,
          inviterName: req.user.username,
          inviteUrl: roomInviteUrl,
          code: invitation.code || code,
        });
        io.to(`user:${req.user.id}`).emit('room:invitationSent', {
          invitationId: invitation.id,
          roomId: req.room.id,
          inviteeId,
          inviteUrl: roomInviteUrl,
          code: invitation.code || code,
        });
      }
      return res.status(201).json({
        success: true,
        status: 'invited',
        invitation: {
          ...invitation,
          code: invitation.code || code,
          inviteUrl: roomInviteUrl,
        },
      });
    }

    const needsApproval = req.room.requireApproval === true;
    const member = await prisma.roomMember.create({
      data: {
        roomId: req.room.id,
        userId: inviteeId,
        role: 'member',
        points: 0,
        status: needsApproval ? 'pending' : 'active',
      },
    });
    if (existingInvitation?.status === 'pending') {
      await prisma.roomInvitation.update({
        where: { id: existingInvitation.id },
        data: { status: 'accepted' },
      });
    }

    if (needsApproval) {
      const approverIds = [...new Set([
        req.room.ownerId,
        ...req.room.members
          .filter(roomMember => roomMember.status === 'active' && roomMember.role === 'admin')
          .map(roomMember => roomMember.userId),
      ])];
      await Promise.all(approverIds.map(approverId =>
        NotificationService.createNotification({
          recipientId: approverId,
          type: 'room_join_requested',
          title: `Join Request for ${req.room.name}`,
          message: `${invitee.username} was invited by ${req.user.username} and needs approval`,
          roomId: req.room.id,
          entityId: `${req.room.id}:${inviteeId}`,
          data: {
            roomId: req.room.id,
            roomName: req.room.name,
            requesterId: inviteeId,
            requesterName: invitee.username,
            inviterId: req.user.id,
            inviterName: req.user.username,
          },
        }),
      ));
      if (io) {
        approverIds.forEach(approverId => io.to(`user:${approverId}`).emit('room:joinRequest', {
          roomId: req.room.id,
          roomName: req.room.name,
          user: { id: inviteeId, _id: inviteeId, username: invitee.username },
        }));
        io.to(req.room.id).emit('room:membersUpdated', { roomId: req.room.id });
      }
      return res.status(201).json({ success: true, status: 'join_requested', pending: true, member });
    }

    const systemMessage = await prisma.chatMessage.create({
      data: {
        roomId: req.room.id,
        userId: inviteeId,
        content: `${invitee.username} joined the room`,
        type: 'system',
        ...getRoomRecordTimestamps(req.room.chatRetentionDays),
      },
    });
    await NotificationService.createNotification({
      recipientId: inviteeId,
      type: 'room_joined',
      title: `Added to ${req.room.name}`,
      message: `${req.user.username} added you to the room`,
      roomId: req.room.id,
      data: {
        roomId: req.room.id,
        roomName: req.room.name,
        senderId: req.user.id,
        senderUsername: req.user.username,
      },
    });
    const existingMembers = getActiveRoomMemberIds(req.room, inviteeId);
    await Promise.all(existingMembers.map(memberId =>
      NotificationService.createNotification({
        recipientId: memberId,
        type: 'room_joined',
        title: `New Member in ${req.room.name}`,
        message: `${invitee.username} joined the room`,
        roomId: req.room.id,
        data: {
          roomId: req.room.id,
          roomName: req.room.name,
          senderId: inviteeId,
          senderUsername: invitee.username,
        },
      }),
    ));
    if (existingMembers.length > 0) {
      PushNotificationService.notifyMemberJoined(
        existingMembers,
        invitee.username,
        req.room.name,
        req.room.id,
      ).catch(() => logger.error('Room push notification failed'));
    }
    if (io) {
      io.to(req.room.id).emit('member:joined', {
        roomId: req.room.id,
        user: { id: inviteeId, _id: inviteeId, username: invitee.username },
      });
      io.to(req.room.id).emit('room:membersUpdated', { roomId: req.room.id });
      io.to(req.room.id).emit('chat:message', { message: systemMessage });
      io.to(`user:${inviteeId}`).emit('room:joinApproved', {
        roomId: req.room.id,
        roomName: req.room.name,
      });
      io.to(`user:${req.user.id}`).emit('room:memberAdded', {
        roomId: req.room.id,
        userId: inviteeId,
      });
    }
    res.status(201).json({ success: true, status: 'member', member });
  } catch (error) {
    next(error);
  }
});

// @route   PUT /api/rooms/:id/invite-policy
// @desc    Set whether regular members may invite accepted friends
// @access  Private (owner only)
router.put('/:id/invite-policy', protect, isRoomOwner, async (req, res, next) => {
  try {
    if (typeof req.body.membersCanInvite !== 'boolean') {
      return res.status(400).json({ success: false, message: 'membersCanInvite must be a boolean' });
    }
    const room = await prisma.room.update({
      where: { id: req.room.id },
      data: { membersCanInvite: req.body.membersCanInvite },
    });
    const event = formatRoomEvent(room, req.user.id);
    const io = req.app.get('io');
    if (io) {
      io.to(room.id).emit('room:updated', event);
      io.to(room.id).emit('room:settingsUpdated', event);
    }
    res.json({ success: true, membersCanInvite: room.membersCanInvite, room: event.room });
  } catch (error) {
    next(error);
  }
});

// @route   PUT /api/rooms/:id/chat-lock
// @desc    Lock/unlock messaging for regular room members
// @access  Private (owner or admin)
router.put('/:id/chat-lock', protect, isRoomAdmin, async (req, res, next) => {
  try {
    if (typeof req.body.locked !== 'boolean') {
      return res.status(400).json({ success: false, message: 'locked must be a boolean' });
    }
    if (req.room.chatLocked === req.body.locked) {
      return res.json({ success: true, locked: req.room.chatLocked });
    }

    const room = await prisma.room.update({
      where: { id: req.room.id },
      data: { chatLocked: req.body.locked },
    });
    const systemMessage = await prisma.chatMessage.create({
      data: {
        roomId: room.id,
        userId: req.user.id,
        content: req.body.locked
          ? `${req.user.username} locked room chat. Only the owner and admins can send messages.`
          : `${req.user.username} unlocked room chat.`,
        type: 'system',
        ...getRoomRecordTimestamps(room.chatRetentionDays),
      },
      include: { user: { select: { id: true, username: true, avatar: true } } },
    });

    const event = {
      roomId: room.id,
      locked: room.chatLocked,
      room: formatRoomEvent(room, req.user.id).room,
    };
    const io = req.app.get('io');
    if (io) {
      io.to(room.id).emit('room:chatLockChanged', event);
      io.to(room.id).emit('room:updated', event);
      io.to(room.id).emit('room:settingsUpdated', event);
      io.to(room.id).emit('chat:message', {
        message: {
          ...systemMessage,
          _id: systemMessage.id,
          message: systemMessage.content,
          messageType: 'system',
          userId: systemMessage.user ? { ...systemMessage.user, _id: systemMessage.user.id } : null,
        },
      });
    }

    const recipients = getActiveRoomMemberIds(req.room, req.user.id);
    if (io) {
      recipients.forEach(recipientId => {
        io.to(`user:${recipientId}`).emit('room:chatLockChanged', event);
      });
    }
    const mutedPreferences = await prisma.conversationPreference.findMany({
      where: {
        userId: { in: recipients },
        friendId: roomPreferenceKey(room.id),
        muted: true,
      },
      select: { userId: true },
    });
    const mutedRecipientIds = new Set(mutedPreferences.map(preference => preference.userId));
    await Promise.all(recipients.filter(recipientId => !mutedRecipientIds.has(recipientId)).map(recipientId =>
      NotificationService.createNotification({
        recipientId,
        type: req.body.locked ? 'room_chat_locked' : 'room_chat_unlocked',
        title: req.body.locked ? 'Room chat locked' : 'Room chat unlocked',
        message: req.body.locked
          ? `${req.user.username} locked chat in ${room.name}. Only the owner and admins can send messages.`
          : `${req.user.username} reopened chat in ${room.name}.`,
        roomId: room.id,
        entityId: `${room.id}:${room.chatLocked ? 'locked' : 'unlocked'}:${room.updatedAt.toISOString()}`,
        data: { roomId: room.id, roomName: room.name, locked: room.chatLocked, actorId: req.user.id },
      }),
    ));
    res.json({ success: true, locked: room.chatLocked, room: event.room });
  } catch (error) {
    next(error);
  }
});

// @route   GET /api/rooms/:id/leaderboard
// @desc    Get room leaderboard
// @access  Private (must be member)
router.get('/:id/leaderboard', protect, isRoomMember, async (req, res, next) => {
  try {
    const leaderboard = await prisma.roomMember.findMany({
      where: { roomId: req.room.id },
      include: {
        user: { select: { id: true, username: true, avatar: true } }
      },
      orderBy: { points: 'desc' }
    });

    res.json({
      success: true,
      leaderboard: leaderboard.map(m => ({
        _id: m.id,
        oderId: m.userId,
        user: { ...m.user, _id: m.user.id },
        points: m.points,
        role: m.role
      }))
    });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/rooms/:id/chat
// @desc    Send a chat message
// @access  Private (must be member)
router.post('/:id/chat', protect, isRoomMember, validate(sendMessageSchema), async (req, res, next) => {
  try {
    const { message, replyToId, mediaUrl, mediaType, mediaName, mediaSize, forwardId, clientMessageId, habitShare, linkPreview, kind = 'text', payload } = req.body;
    if (!['text', 'task', 'focus', 'thanks'].includes(kind)) {
      return res.status(400).json({ success: false, message: 'Unsupported message kind' });
    }
    if (kind !== 'text' && (!payload || typeof payload !== 'object' || JSON.stringify(payload).length > 5000)) {
      return res.status(400).json({ success: false, message: 'Invalid card payload' });
    }
    if (kind === 'task' && (typeof payload.title !== 'string' || !payload.title.trim() || payload.title.length > 100)) {
      return res.status(400).json({ success: false, message: 'Task cards require a valid title' });
    }
    if (kind === 'focus' && payload.minutes !== 25) {
      return res.status(400).json({ success: false, message: 'Focus sprints must be 25 minutes' });
    }
    if (kind === 'thanks' && (typeof payload.message !== 'string' || !payload.message.trim() || payload.message.length > 140)) {
      return res.status(400).json({ success: false, message: 'Thanks cards require a message' });
    }
    if (clientMessageId) {
      const existing = await prisma.chatMessage.findUnique({
        where: {
          roomId_userId_clientMessageId: {
            roomId: req.params.id,
            userId: req.user.id,
            clientMessageId,
          },
        },
        include: {
          user: { select: { id: true, username: true, displayName: true, avatar: true } },
        },
      });
      if (existing) {
        if (isRoomRecordExpired(existing, req.room.chatRetentionDays)) {
          return res.status(410).json({ success: false, message: 'This room message has expired' });
        }
        return res.json({
          success: true,
          message: formatRoomChatMessage(existing, req.params.id),
        });
      }
    }

    const membership = req.room.members.find(member =>
      member.userId === req.user.id && member.status === 'active',
    );
    const canPostWhileLocked = req.room.ownerId === req.user.id || membership?.role === 'admin';
    if (req.room.chatLocked && !canPostWhileLocked) {
      return res.status(403).json({
        success: false,
        code: 'ROOM_CHAT_LOCKED',
        message: 'Room chat is locked. Only the owner and admins can send messages right now.',
      });
    }

    // Forwarding copies content without exposing the original sender/chat identity.
    // Every forwarded copy is labelled, including content authored by this user.
    let finalContent = message || '';
    let finalMediaUrl = mediaUrl || null;
    let finalMediaType = mediaType || null;
    let finalMediaName = mediaName || null;
    let finalMediaSize = typeof mediaSize === 'number' ? mediaSize : null;
    let finalKind = kind;
    let finalPayload = kind === 'text' ? null : payload;
    let finalHabitShare = habitShare || null;
    let finalLinkPreview = linkPreview || null;
    let isForwarded = false;
    let finalForwardCount = 0;

    if (forwardId) {
      // A forward takes its body and media from the source, so a simultaneously
      // supplied attachment would be silently discarded. Reject instead.
      if (mediaUrl) {
        return res.status(400).json({
          success: false,
          message: 'Cannot forward and attach a new file in the same message',
        });
      }

      // The source may be a room message or a DM, so both are checked. Resolving only
      // ChatMessage made every DM-sourced forward into a room return 404.
      const [roomSource, dmSource] = await Promise.all([
        prisma.chatMessage.findUnique({
          where: { id: forwardId },
          include: {
            room: {
              select: {
                ownerId: true,
                chatRetentionDays: true,
                members: {
                  where: { userId: req.user.id, status: 'active' },
                  select: { id: true },
                },
              },
            },
          },
        }),
        prisma.directMessage.findUnique({
          where: { id: forwardId },
          select: {
            content: true, mediaUrl: true, mediaType: true,
            mediaName: true, mediaSize: true, fromUserId: true, toUserId: true,
            kind: true, payload: true, linkPreview: true, habitShare: true,
            forwardCount: true, deletedFor: true, status: true,
          },
        }),
      ]);

      const roomSourceIsReadable = roomSource
        && roomSource.room
        && (roomSource.room.ownerId === req.user.id || roomSource.room.members.length > 0)
        && !hasDeletedFor(roomSource.deletedFor, req.user.id)
        && !isRoomRecordExpired(roomSource, roomSource.room.chatRetentionDays);
      const dmSourceIsReadable = dmSource
        && (dmSource.fromUserId === req.user.id || dmSource.toUserId === req.user.id)
        && !hasDeletedFor(dmSource.deletedFor, req.user.id)
        && !['scheduled', 'failed'].includes(dmSource.status);
      const source = roomSourceIsReadable ? roomSource : dmSourceIsReadable ? dmSource : null;
      if (!source) {
        return res.status(404).json({ success: false, message: 'Message to forward was not found.' });
      }
      finalContent = source.content || '';
      finalMediaUrl = source.mediaUrl;
      finalMediaType = source.mediaType;
      finalMediaName = source.mediaName;
      finalMediaSize = source.mediaSize;
      finalKind = roomSourceIsReadable ? roomSource.kind || 'text' : dmSource.kind || 'text';
      finalPayload = parseJsonField(source.payload);
      finalHabitShare = parseJsonField(source.habitShare);
      finalLinkPreview = parseJsonField(source.linkPreview);
      isForwarded = true;
      finalForwardCount = Math.max(0, source.forwardCount || 0) + 1;
    }

    let replyToRecord = null;
    let replySnapshot = null;
    if (replyToId) {
      const originalMsg = await prisma.chatMessage.findFirst({
        where: {
          id: replyToId,
          ...getRetainedRoomRecordFilter(req.params.id, req.room.chatRetentionDays),
        },
        select: {
          content: true,
          mediaUrl: true,
          mediaType: true,
          mediaName: true,
          habitShare: true,
          kind: true,
          payload: true,
          userId: true,
          user: { select: { username: true } },
          createdAt: true,
          expiresAt: true,
        }
      });
      if (!originalMsg || isRoomRecordExpired(originalMsg, req.room.chatRetentionDays)) {
        return res.status(404).json({ success: false, message: 'The message being replied to is unavailable' });
      }
      replyToRecord = originalMsg;
      replySnapshot = buildReplySnapshot(originalMsg, {
        id: originalMsg.userId,
        name: originalMsg.user?.username,
      });
    }

    let chatMessage;
    try {
      const recordTimestamps = getRoomRecordTimestamps(req.room.chatRetentionDays);
      recordTimestamps.expiresAt = getRoomRecordExpiryWithParent(
        req.room.chatRetentionDays,
        recordTimestamps.createdAt,
        replyToRecord,
      );
      const createRoomMessage = database => database.chatMessage.create({
        data: {
          roomId: req.params.id,
          userId: req.user.id,
          clientMessageId: clientMessageId || null,
          content: finalContent,
          type: 'user',
          kind: finalKind,
          payload: serializeJsonField(finalPayload, isSQLite),
          forwarded: isForwarded,
          forwardCount: finalForwardCount,
          replyToId: replyToId || null,
          replyToText: replySnapshot?.text || null,
          replyToMediaType: replySnapshot?.mediaType || null,
          replyToMediaName: replySnapshot?.mediaName || null,
          replyToSenderId: replySnapshot?.senderId || null,
          replyToSenderName: replySnapshot?.senderName || null,
          replyToKind: replySnapshot?.kind || null,
          replyToThumb: replySnapshot?.thumb || null,
          mediaUrl: finalMediaUrl,
          mediaType: finalMediaType,
          mediaName: finalMediaName,
          mediaSize: finalMediaSize,
          habitShare: serializeJsonField(finalHabitShare, isSQLite),
          linkPreview: serializeJsonField(finalLinkPreview, isSQLite),
          ...recordTimestamps,
        },
        include: {
          user: { select: { id: true, username: true, displayName: true, avatar: true } }
        }
      });
      if (finalMediaUrl) {
        chatMessage = await prisma.$transaction(async transaction => {
          const created = await createRoomMessage(transaction);
          await registerMessageMedia(transaction, {
            messageId: created.id,
            messageType: 'room',
            mediaUrl: finalMediaUrl,
            mediaType: finalMediaType,
            mediaSize: finalMediaSize,
            uploadedById: req.user.id,
            recipientIds: getActiveRoomMemberIds(req.room, req.user.id),
          });
          return created;
        });
      } else {
        chatMessage = await createRoomMessage(prisma);
      }
    } catch (error) {
      if (clientMessageId && error?.code === 'P2002') {
        const existing = await prisma.chatMessage.findUnique({
          where: {
            roomId_userId_clientMessageId: {
              roomId: req.params.id,
              userId: req.user.id,
              clientMessageId,
            },
          },
          include: { user: { select: { id: true, username: true, displayName: true, avatar: true } } },
        });
        if (existing) {
          if (isRoomRecordExpired(existing, req.room.chatRetentionDays)) {
            return res.status(410).json({ success: false, message: 'This room message has expired' });
          }
          return res.json({
            success: true,
            message: formatRoomChatMessage(existing, req.params.id),
          });
        }
      }
      throw error;
    }

    const formattedMessage = formatRoomChatMessage(chatMessage, req.params.id);

    // Emit socket event IMMEDIATELY (don't wait for notifications)
    const io = req.app.get('io');
    const roomMembers = getActiveRoomMemberIds(req.room, null);
    if (io) {
      const channels = [req.params.id, ...roomMembers.map(memberId => `user:${memberId}`)];
      io.to(channels).emit('chat:message', { message: formattedMessage });
    }

    // Send HTTP response IMMEDIATELY (don't wait for notifications)
    res.status(201).json({
      success: true,
      message: formattedMessage
    });

    // --- Everything below is non-blocking (fire-and-forget) ---
    // Get room members (exclude sender); muted room-chat preferences suppress
    // both the in-app notification and the push, but do not affect live chat.
    const recipients = roomMembers.filter(memberId => memberId !== req.user.id);

    // Truncate message for notification preview
    // An attachment-only message has no text to preview, so describe the
    // attachment instead of pushing a blank notification.
    const text = typeof finalContent === 'string' ? finalContent : '';
    const attachmentLabel = finalMediaType === 'image'
      ? 'Sent a photo'
      : finalMediaType === 'audio'
        ? 'Sent a voice note'
        : finalMediaType === 'video'
          ? 'Sent a video'
          : 'Sent a document';
    const cardLabel = finalKind === 'task'
      ? `Shared task: ${finalPayload?.title || 'Task'}`
      : finalKind === 'focus'
        ? 'Invited the room to a focus sprint'
        : finalKind === 'thanks'
          ? 'Sent thanks'
          : '';
    const messagePreview = text.length > 50
      ? text.substring(0, 50) + '...'
      : (text || cardLabel || (finalMediaUrl ? attachmentLabel : ''));

    const deliverRoomNotifications = async () => {
      const mutedPreferences = await prisma.conversationPreference.findMany({
        where: {
          userId: { in: recipients },
          friendId: roomPreferenceKey(req.params.id),
          muted: true,
        },
        select: { userId: true },
      });
      const mutedMemberIds = new Set(mutedPreferences.map(preference => preference.userId));
      const unmutedMembers = recipients.filter(memberId => !mutedMemberIds.has(memberId));
      const offlineMembers = io?.isUserOnline
        ? unmutedMembers.filter(memberId => !io.isUserOnline(memberId))
        : unmutedMembers;

      await Promise.allSettled(
        unmutedMembers.map(memberId =>
          NotificationService.createNotification({
            recipientId: memberId,
            type: 'room_chat_message',
            title: `${req.user.username} in ${req.room.name}`,
            message: messagePreview,
            roomId: req.params.id,
            entityId: chatMessage.id,
            data: {
              roomId: req.params.id,
              roomName: req.room.name,
              messageId: chatMessage.id,
              senderId: req.user.id,
              senderUsername: req.user.username,
            },
          })
        )
      );

      if (offlineMembers.length > 0) {
        await PushNotificationService.notifyNewChat(
          offlineMembers,
          req.user.username,
          messagePreview,
          req.room.name,
          req.params.id,
          chatMessage.id,
          req.user.id,
          finalMediaUrl,
          finalMediaType
        );
      }
    };
    deliverRoomNotifications().catch(() => logger.error('Room chat notification delivery failed'));

    fireTrophyCheck(req.user.id);
  } catch (error) {
    next(error);
  }
});

// @route   DELETE /api/rooms/:id/chat/:messageId?scope=me|everyone
// @desc    Hide one room-chat message for the current user or delete it for the room
// @access  Private (member; sender/room manager for everyone)
// Matches WhatsApp: a message can only be retracted for everyone within two
// days of sending. Unbounded retraction lets someone remove evidence long after
// the fact, so the window is enforced server-side rather than only in the UI.
const DELETE_EVERYONE_WINDOW_MS = 2 * 24 * 60 * 60 * 1000;
const isWithinDeleteWindow = (createdAt) =>
  Date.now() - new Date(createdAt).getTime() <= DELETE_EVERYONE_WINDOW_MS;

router.delete('/:id/chat/:messageId', protect, isRoomMember, async (req, res, next) => {
  try {
    const userId = req.user.id;
    const roomId = req.params.id;
    const scope = req.query.scope === 'everyone' ? 'everyone' : 'me';
    const message = await prisma.chatMessage.findFirst({
      where: {
        id: req.params.messageId,
        ...getRetainedRoomRecordFilter(roomId, req.room.chatRetentionDays),
      },
      select: { id: true, userId: true, deletedFor: true, createdAt: true, expiresAt: true },
    });

    if (!message || isRoomRecordExpired(message, req.room.chatRetentionDays)) {
      return res.status(404).json({ success: false, message: 'Message not found' });
    }

    const isRoomManager = req.room.ownerId === userId || req.room.members.some(
      member => member.userId === userId && member.status === 'active' && member.role === 'admin',
    );
    if (scope === 'everyone' && message.userId !== userId && !isRoomManager) {
      return res.status(403).json({ success: false, message: 'Only the sender or a room manager can delete this message for everyone' });
    }
    if (scope === 'everyone' && !isWithinDeleteWindow(message.createdAt)) {
      return res.status(403).json({
        success: false,
        code: 'DELETE_WINDOW_PASSED',
        message: 'You can only delete a message for everyone within 2 days of sending it',
        // Lets the client hide the option instead of failing after the tap.
        deleteWindowExpiresAt: new Date(new Date(message.createdAt).getTime() + DELETE_EVERYONE_WINDOW_MS).toISOString()
      });
    }

    const io = req.app.get('io');
    if (scope === 'everyone') {
      await prisma.chatMessage.delete({ where: { id: message.id } });
      io?.to(roomId).emit('chat:deleted', { roomId, messageId: message.id, scope: 'everyone' });
    } else {
      await prisma.chatMessage.update({
        where: { id: message.id },
        data: { deletedFor: addDeletedFor(message.deletedFor, userId) },
      });
      // A user can be active on multiple devices; keep their copies in sync
      // without hiding the message for the rest of the room.
      io?.to(`user:${userId}`).emit('chat:deleted', { roomId, messageId: message.id, scope: 'me', userId });
    }

    return res.json({ success: true, messageId: message.id, scope });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/rooms/:id/chat/read
// @desc    Record that the caller has seen messages up to (and including) messageId
// @access  Private (must be member)
router.post('/:id/chat/read', protect, isRoomMember, async (req, res, next) => {
  try {
    const roomId = req.params.id;
    const userId = req.user.id;
    const { messageId } = req.body;

    if (!messageId) {
      return res.status(400).json({ success: false, message: 'messageId is required' });
    }

    const message = await prisma.chatMessage.findFirst({
      where: {
        id: messageId,
        ...getRetainedRoomRecordFilter(roomId, req.room.chatRetentionDays),
      },
      select: { id: true, createdAt: true },
    });
    if (!message) {
      return res.status(404).json({ success: false, message: 'Message not found' });
    }

    // Mark everything up to this point, not just the one message: the client
    // only reports the newest message it has on screen.
    const unread = await prisma.chatMessage.findMany({
      where: {
        roomId,
        AND: [{ OR: getRetainedRoomRecordFilter(roomId, req.room.chatRetentionDays).OR }],
        createdAt: { lte: message.createdAt },
        NOT: { userId: userId },
        type: 'user',
        reads: { none: { userId } },
      },
      select: { id: true },
    });

    if (unread.length > 0) {
      const readReceipts = unread.map(item => ({ messageId: item.id, roomId, userId }));
      await createReceiptBatch(
        prisma.chatMessageRead,
        readReceipts,
        row => ({ messageId_userId: { messageId: row.messageId, userId: row.userId } }),
      );

      const existingDeliveries = await prisma.chatMessageDelivery.findMany({
        where: { messageId: { in: unread.map(item => item.id) }, userId },
        select: { messageId: true },
      });
      const deliveredIds = new Set(existingDeliveries.map(receipt => receipt.messageId));
      const deliveryReceipts = unread
        .filter(item => !deliveredIds.has(item.id))
        .map(item => ({ messageId: item.id, roomId, userId }));
      await createReceiptBatch(
        prisma.chatMessageDelivery,
        deliveryReceipts,
        row => ({ messageId_userId: { messageId: row.messageId, userId: row.userId } }),
      );

      // Tell the room so senders' grey ticks can turn blue without a refetch.
      const io = req.app.get('io');
      io?.to(roomId).to(`user:${userId}`).emit('chat:read', {
        roomId,
        userId,
        upToMessageId: message.id,
        count: unread.length,
      });
    }

    // The room list is based on ChatMessageRead, but the bell/app badge is
    // based on Notification. Mark the matching room-message notifications as
    // read too; otherwise opening a room leaves an apparently unrelated unread
    // notification behind forever. SQLite stores JSON as text, so filter the
    // small unread candidate set in JS instead of relying on JSON-path support.
    const unreadNotifications = await prisma.notification.findMany({
      where: { userId, type: 'room_chat_message', read: false },
      select: { id: true, data: true },
    });
    const roomNotificationIds = unreadNotifications
      .filter(notification => {
        const data = typeof notification.data === 'string'
          ? (() => { try { return JSON.parse(notification.data); } catch (_) { return {}; } })()
          : (notification.data || {});
        return String(data.roomId || '') === roomId;
      })
      .map(notification => notification.id);
    if (roomNotificationIds.length > 0) {
      await prisma.notification.updateMany({
        where: { id: { in: roomNotificationIds } },
        data: { read: true, readAt: new Date() },
      });
      const summary = await NotificationService.getUnreadSummary(userId);
      const io = req.app.get('io');
      io?.to(`user:${userId}`).emit('notification:counts', summary);
      io?.to(`user:${userId}`).emit('notification:read', { ids: roomNotificationIds });
    }

    return res.json({ success: true, marked: unread.length });
  } catch (error) {
    next(error);
  }
});

// @route   GET /api/rooms/:id/chat/:messageId/info
// @desc    Return per-member delivery and read receipts for a room message
// @access  Private (sender and active room member)
router.get('/:id/chat/:messageId/info', protect, isRoomMember, async (req, res, next) => {
  try {
    const roomId = req.params.id;
    const message = await prisma.chatMessage.findFirst({
      where: {
        id: req.params.messageId,
        ...getRetainedRoomRecordFilter(roomId, req.room.chatRetentionDays),
      },
      select: { id: true, userId: true, createdAt: true },
    });

    if (!message) {
      return res.status(404).json({ success: false, message: 'Message not found' });
    }
    if (message.userId !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Only the sender can view message info' });
    }

    const activeMembers = (req.room.members || [])
      .filter(member => member.status === 'active' && member.userId !== req.user.id)
      .map(member => ({
        userId: member.userId,
        user: member.user,
      }));
    const ownerIsListed = activeMembers.some(member => member.userId === req.room.ownerId);
    const [reads, deliveries, owner] = await Promise.all([
      prisma.chatMessageRead.findMany({
        where: { messageId: message.id },
        select: { userId: true, readAt: true },
      }),
      prisma.chatMessageDelivery.findMany({
        where: { messageId: message.id },
        select: { userId: true, deliveredAt: true },
      }),
      req.room.ownerId !== req.user.id && !ownerIsListed
        ? prisma.user.findUnique({
            where: { id: req.room.ownerId },
            select: { id: true, username: true, displayName: true, avatar: true },
          })
        : Promise.resolve(null),
    ]);
    if (owner) activeMembers.push({ userId: owner.id, user: owner });

    const readByUser = new Map(reads.map(receipt => [receipt.userId, receipt.readAt]));
    const deliveredByUser = new Map(deliveries.map(receipt => [receipt.userId, receipt.deliveredAt]));
    const receipts = activeMembers.map(member => {
      const readAt = readByUser.get(member.userId) || null;
      const deliveredAt = deliveredByUser.get(member.userId) || null;
      return {
        userId: member.userId,
        username: member.user?.username || 'Member',
        displayName: member.user?.displayName || member.user?.username || 'Member',
        avatar: member.user?.avatar || null,
        status: readAt ? 'seen' : deliveredAt ? 'delivered' : 'sent',
        readAt,
        deliveredAt,
      };
    });

    return res.json({ success: true, messageId: message.id, receipts });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/rooms/:id/chat/delivered
// @desc    Record that the caller's device received room chat messages
// @access  Private (must be an active room member)
router.post('/:id/chat/delivered', protect, isRoomMember, async (req, res, next) => {
  try {
    const roomId = req.params.id;
    const userId = req.user.id;
    const ids = Array.isArray(req.body?.messageIds)
      ? [...new Set(req.body.messageIds.filter(id => typeof id === 'string' && id.length > 0))].slice(0, 200)
      : [];
    if (ids.length === 0) {
      return res.status(400).json({ success: false, message: 'messageIds is required' });
    }

    const messages = await prisma.chatMessage.findMany({
      where: {
        id: { in: ids },
        roomId,
        AND: [{ OR: getRetainedRoomRecordFilter(roomId, req.room.chatRetentionDays).OR }],
        userId: { not: userId },
        type: 'user',
        OR: [
          { deletedFor: null },
          { NOT: { deletedFor: { contains: userId } } },
        ],
      },
      select: { id: true },
    });
    const receivedIds = messages.map(message => message.id);
    if (receivedIds.length === 0) {
      return res.json({ success: true, delivered: 0 });
    }

    const existing = await prisma.chatMessageDelivery.findMany({
      where: { messageId: { in: receivedIds }, userId },
      select: { messageId: true },
    });
    const existingIds = new Set(existing.map(delivery => delivery.messageId));
    const newIds = receivedIds.filter(id => !existingIds.has(id));
    await createReceiptBatch(
      prisma.chatMessageDelivery,
      newIds.map(messageId => ({ messageId, roomId, userId })),
      row => ({ messageId_userId: { messageId: row.messageId, userId: row.userId } }),
    );

    if (newIds.length > 0) {
      req.app.get('io')?.to(roomId).emit('chat:delivered', {
        roomId,
        userId,
        messageIds: newIds,
      });
    }
    return res.json({ success: true, delivered: receivedIds.length });
  } catch (error) {
    next(error);
  }
});

// @route   GET /api/rooms/:id/chat
// @desc    Get chat messages - supports Delta Sync (last_id for efficiency)
// @access  Private (must be member)
router.get('/:id/chat', protect, isRoomMember, async (req, res, next) => {
  try {
    const { limit = 50, before, last_id, category } = req.query;

    const retentionDays = Math.min(5, Math.max(1, req.room.chatRetentionDays || 5));
    const now = new Date();
    const retainedMessages = getRetainedRoomRecordFilter(req.params.id, retentionDays, now);
    const pageSize = Number.parseInt(String(limit), 10);
    if (!Number.isInteger(pageSize) || pageSize < 1) {
      return res.status(400).json({ success: false, message: 'limit must be a positive integer' });
    }
    if (category && !['media', 'links', 'docs'].includes(String(category))) {
      return res.status(400).json({ success: false, message: 'Invalid message category' });
    }

    const whereClause = {
      ...retainedMessages,
      OR: [
        { deletedFor: null },
        { NOT: { deletedFor: { contains: req.user.id } } },
      ],
    };
    whereClause.AND = [{ OR: retainedMessages.OR }];

    // DELTA SYNC: If last_id provided, only fetch messages after that
    if (last_id) {
      const lastMessage = await prisma.chatMessage.findFirst({
        where: {
          id: String(last_id),
          ...retainedMessages,
        },
        select: { createdAt: true }
      });
      
      if (lastMessage) {
        whereClause.createdAt = { gt: lastMessage.createdAt };
        logger.info('Room chat delta sync requested');
      }
    } else if (before) {
      // Legacy: Load older messages (pagination)
      const beforeDate = new Date(String(before));
      if (Number.isNaN(beforeDate.getTime())) {
        return res.status(400).json({ success: false, message: 'before must be a valid date' });
      }
      whereClause.createdAt = { lt: beforeDate };
    }

    if (category === 'media') {
      whereClause.AND.push({ mediaType: { in: ['image', 'video'] } });
    } else if (category === 'docs') {
      whereClause.AND.push({ mediaType: 'file' });
    } else if (category === 'links') {
      whereClause.AND.push({
        OR: [
          { content: { contains: 'http://' } },
          { content: { contains: 'https://' } },
          { content: { contains: 'www.' } },
        ],
      });
    }

    const messages = await prisma.chatMessage.findMany({
      where: whereClause,
      include: {
        user: { select: { id: true, username: true, displayName: true, avatar: true } },
        reads: { select: { userId: true } },
        deliveries: { select: { userId: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: Math.min(pageSize, 100)
    });

    // "Seen by everyone" means every OTHER active member has a read receipt.
    // The sender is excluded because they obviously read their own message, and
    // counting them made a 1:1 room read the instant it was sent.
    const activeMemberIds = getActiveRoomMemberIds(req.room, null);

    // Format and reverse for chronological order
    const formattedMessages = messages.reverse().map(m => {
      const readBy = new Set((m.reads || []).map(r => r.userId));
      const deliveredTo = new Set((m.deliveries || []).map(delivery => delivery.userId));
      const requiredReaderIds = activeMemberIds.filter(id => id !== m.userId);
      const seenByAll = requiredReaderIds.length === 0
        || requiredReaderIds.every(id => readBy.has(id));
      const deliveredToAll = requiredReaderIds.length === 0
        || requiredReaderIds.every(id => deliveredTo.has(id) || readBy.has(id));

      return {
        ...m,
        _id: m.id,
        message: m.content,
        messageType: m.type,
        // Only promote to 'read' once every member has actually seen it.
        status: seenByAll ? 'read' : deliveredToAll ? 'delivered' : 'sent',
        readByAll: seenByAll,
        readByCount: readBy.size,
        readerCount: requiredReaderIds.length,
        deliveredByAll: deliveredToAll,
        deliveredByCount: deliveredTo.size,
        userId: m.user ? { ...m.user, _id: m.user.id } : null,
        replyTo: m.replyToText ? { _id: m.replyToId, message: m.replyToText } : null,
        reactions: parseReactions(m.reactions)
      };
    });

    res.json({
      success: true,
      count: formattedMessages.length,
      messages: formattedMessages,
      retentionDays,
      deltaSync: !!last_id, // Tell client this was a delta sync
      syncFrom: last_id || null
    });
  } catch (error) {
    next(error);
  }
});

// @route   PUT /api/rooms/:id/members/:userId/approve
// @desc    Approve a pending member
// @access  Private (owner or room admin)
router.put('/:id/members/:userId/approve', protect, isRoomAdmin, async (req, res, next) => {
  try {
    const { userId } = req.params;
    
    const member = await prisma.roomMember.findFirst({
      where: {
        roomId: req.room.id,
        userId: userId,
        status: 'pending'
      }
    });

    if (!member) {
      return res.status(404).json({
        success: false,
        message: 'Pending member not found'
      });
    }

    // Update member status to active
    await prisma.roomMember.update({
      where: { id: member.id },
      data: { status: 'active' }
    });

    // Get user info
    const approvedUser = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, username: true, avatar: true }
    });

    // Create system message
    await prisma.chatMessage.create({
      data: {
        roomId: req.room.id,
        userId: userId,
        content: `${approvedUser?.username || 'User'} joined the room`,
        type: 'system',
        ...getRoomRecordTimestamps(req.room.chatRetentionDays),
      }
    });

    // Notify the approved user
    await NotificationService.createNotification({
      recipientId: userId,
      type: 'room_joined',
      title: `Welcome to ${req.room.name}!`,
      message: 'Your join request has been approved',
      roomId: req.room.id,
      data: {
        roomId: req.room.id,
        roomName: req.room.name,
        senderId: req.user.id,
      }
    });

    // Emit socket events
    const io = req.app.get('io');
    io.to(`user:${userId}`).emit('room:joinApproved', {
      roomId: req.room.id,
      roomName: req.room.name
    });
    io.to(req.room.id).emit('member:joined', {
      roomId: req.room.id,
      user: { id: userId, _id: userId, username: approvedUser?.username, avatar: approvedUser?.avatar }
    });
    io.to(req.room.id).emit('room:membersUpdated', { roomId: req.room.id });

    logger.info('Room join request approved');
    res.json({
      success: true,
      message: 'Member approved successfully'
    });
  } catch (error) {
    next(error);
  }
});

// @route   DELETE /api/rooms/:id/members/:userId/reject
// @desc    Reject a pending member
// @access  Private (owner or room admin)
router.delete('/:id/members/:userId/reject', protect, isRoomAdmin, async (req, res, next) => {
  try {
    const { userId } = req.params;
    
    const member = await prisma.roomMember.findFirst({
      where: {
        roomId: req.room.id,
        userId: userId,
        status: 'pending'
      }
    });

    if (!member) {
      return res.status(404).json({
        success: false,
        message: 'Pending member not found'
      });
    }

    // Delete the pending member
    await prisma.roomMember.delete({
      where: { id: member.id }
    });

    // Notify the rejected user
    await NotificationService.createNotification({
      recipientId: userId,
      type: 'room_join_rejected',
      title: `Join Request Declined`,
      message: `Your request to join ${req.room.name} was declined`,
      roomId: req.room.id,
      data: {
        roomId: req.room.id,
        roomName: req.room.name,
        senderId: req.user.id,
      }
    });

    // Emit socket event
    const io = req.app.get('io');
    io.to(`user:${userId}`).emit('room:joinRejected', {
      roomId: req.room.id,
      roomName: req.room.name
    });
    io.to(req.room.id).emit('room:membersUpdated', { roomId: req.room.id });

    logger.info('Room join request rejected');
    res.json({
      success: true,
      message: 'Member request rejected'
    });
  } catch (error) {
    next(error);
  }
});

// @route   GET /api/rooms/:id/pending
// @desc    Get pending member requests
// @access  Private (owner or room admin)
router.get('/:id/pending', protect, isRoomAdmin, async (req, res, next) => {
  try {
    const pendingMembers = await prisma.roomMember.findMany({
      where: {
        roomId: req.room.id,
        status: 'pending'
      },
      include: {
        user: { select: { id: true, username: true, avatar: true, email: true } }
      }
    });

    const formatted = pendingMembers.map(m => ({
      _id: m.id,
      userId: m.user ? { ...m.user, _id: m.user.id } : m.userId,
      requestedAt: m.joinedAt
    }));

    res.json({
      success: true,
      count: formatted.length,
      pendingMembers: formatted
    });
  } catch (error) {
    next(error);
  }
});

// @route   PUT /api/rooms/:id/premium
// @desc    Activate or deactivate room premium
// @access  Private (owner only)
router.put('/:id/premium', protect, isRoomOwner, async (req, res, next) => {
  try {
    const { code, deactivate } = req.body;

    // Valid room premium codes
    const VALID_ROOM_CODES = ['ROOM-PREMIUM', 'ORBIT-ROOM-VIP', 'KRIOS-ROOM-ELITE'];

    if (deactivate) {
      // Deactivate premium
      const room = await prisma.room.update({
        where: { id: req.params.id },
        data: {
          isPremium: false,
          premiumActivatedAt: null
        },
        include: {
          owner: { select: { id: true, username: true } },
          members: {
            include: {
              user: { select: { id: true, username: true, displayName: true, avatar: true } }
            }
          },
          tasks: true
        }
      });

      // Emit socket event to all members
      const io = req.app.get('io');
      io.to(room.id).emit('room:premiumUpdated', { 
        roomId: room.id, 
        isPremium: false 
      });

      logger.info('Room premium deactivated');
      return res.json({
        success: true,
        message: 'Room premium deactivated',
        room: formatRoomResponse(room, req.user?.id)
      });
    }

    // Activate premium - validate code
    const upperCode = code?.toUpperCase()?.trim();
    if (!VALID_ROOM_CODES.includes(upperCode)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid room premium code'
      });
    }

    const room = await prisma.room.update({
      where: { id: req.params.id },
      data: {
        isPremium: true,
        premiumActivatedAt: new Date()
      },
      include: {
        owner: { select: { id: true, username: true } },
        members: {
          include: {
            user: { select: { id: true, username: true, avatar: true } }
          }
        },
        tasks: true
      }
    });

    // Emit socket event to all members
    const io = req.app.get('io');
    io.to(room.id).emit('room:premiumUpdated', { 
      roomId: room.id, 
      isPremium: true,
      premiumActivatedAt: room.premiumActivatedAt
    });

    logger.info('Room premium activated');
    res.json({
      success: true,
      message: 'Room premium activated!',
      room: formatRoomResponse(room, req.user?.id)
    });
  } catch (error) {
    next(error);
  }
});

// @route   PUT /api/rooms/:id/settings
// @desc    Update room settings
// @access  Private (owner or room admin)
router.put('/:id/settings', protect, isRoomAdmin, async (req, res, next) => {
  try {
    const { isPublic, chatRetentionDays, requireApproval, showJoinCode } = req.body;

    const updateData = {};
    if (typeof isPublic === 'boolean') {
      updateData.isPrivate = !isPublic;
    }
    if (typeof requireApproval === 'boolean') {
      updateData.requireApproval = requireApproval;
    }
    if (typeof showJoinCode === 'boolean') {
      updateData.showJoinCode = showJoinCode;
    }

    if (chatRetentionDays !== undefined) {
      const days = Number(chatRetentionDays);
      if (!Number.isInteger(days) || days < 1 || days > 5) {
        return res.status(400).json({
          success: false,
          message: 'chatRetentionDays must be a number between 1 and 5'
        });
      }
      updateData.chatRetentionDays = days;
    }

    const retentionChanged = updateData.chatRetentionDays !== undefined
      && updateData.chatRetentionDays !== req.room.chatRetentionDays;
    const room = await prisma.$transaction(async tx => {
      if (retentionChanged) {
        const changesInLastDay = await tx.roomRetentionChange.count({
          where: {
            roomId: req.room.id,
            changedAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
          },
        });
        if (changesInLastDay >= 3) {
          const rateLimitError = new Error('Room retention can only be changed three times in 24 hours');
          rateLimitError.status = 429;
          throw rateLimitError;
        }
      }

      const updatedRoom = await tx.room.update({
        where: { id: req.params.id },
        data: updateData,
        include: {
          owner: { select: { id: true, username: true } },
          members: {
            include: {
              user: { select: { id: true, username: true, avatar: true } }
            }
          },
          tasks: true
        }
      });
      let retentionMessage = null;
      if (retentionChanged) {
        await tx.roomRetentionChange.create({
          data: {
            roomId: req.room.id,
            changedById: req.user.id,
            previousDays: req.room.chatRetentionDays,
            newDays: updateData.chatRetentionDays,
          },
        });
        retentionMessage = await tx.chatMessage.create({
          data: {
            roomId: req.room.id,
            userId: req.user.id,
            content: `${req.user.username} changed room chat retention from ${req.room.chatRetentionDays} to ${updateData.chatRetentionDays} days. This applies to new messages only.`,
            type: 'system',
            ...getRoomRecordTimestamps(updateData.chatRetentionDays),
          },
          include: { user: { select: { id: true, username: true, displayName: true, avatar: true } } },
        });
      }
      return { room: updatedRoom, retentionMessage };
    });
    const { room: updatedRoom, retentionMessage } = room;

    // Emit socket event
    const io = req.app.get('io');
    const roomEvent = formatRoomEvent(updatedRoom, req.user?.id);
    io.to(updatedRoom.id).emit('room:updated', roomEvent);
    io.to(updatedRoom.id).emit('room:settingsUpdated', roomEvent);
    if (retentionMessage) {
      io.to(updatedRoom.id).emit('chat:message', {
        message: {
          ...retentionMessage,
          _id: retentionMessage.id,
          message: retentionMessage.content,
          messageType: retentionMessage.type,
        },
      });
    }

    logger.info('Room settings updated');
    res.json({
      success: true,
      room: formatRoomResponse(updatedRoom, req.user?.id)
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
