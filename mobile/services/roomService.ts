import api from './api';
import { RoomDetail, RoomMember, AuraTier } from '../types/room';

function mapAura(raw: string | undefined): AuraTier {
  const v = (raw || '').toLowerCase();
  if (v === 'silver' || v === 'gold' || v === 'platinum') return v as AuraTier;
  return 'bronze';
}

function mapRoom(raw: any): RoomDetail {
  const id = raw._id || raw.id;
  const ownerId =
    typeof raw.ownerId === 'object' && raw.ownerId
      ? raw.ownerId._id || raw.ownerId.id
      : raw.ownerId || raw.owner?._id || raw.owner?.id || '';

  return {
    id,
    name: raw.name,
    description: raw.description ?? '',
    joinCode: raw.joinCode ?? '',
    isPrivate: raw.isPrivate !== false && !raw.isPublic,
    isPublic: raw.isPublic ?? !raw.isPrivate,
    maxMembers: raw.maxMembers ?? 20,
    chatRetentionDays: raw.chatRetentionDays ?? 3,
    isPremium: !!raw.isPremium,
    streak: raw.streak ?? 0,
    ownerId,
    isActive: raw.isActive !== false,
    requireApproval: raw.requireApproval,
    showJoinCode: raw.showJoinCode ?? false,
    coverImage: raw.coverImage ?? null,
    roomDp: raw.roomDp ?? raw.room_image ?? raw.dp ?? null,
    createdAt: raw.createdAt || new Date().toISOString(),
    updatedAt: raw.updatedAt || new Date().toISOString(),
    doomClockExpiry: raw.doomClockExpiry,
    userRole: raw.userRole,
    groupAura: raw.groupAura,
    onlineCount: raw.onlineCount,
    weeklyPoints: raw.weeklyPoints,
    viewerMembershipStatus: raw.viewerMembershipStatus ?? null,
    viewerIsPinned: raw.viewerIsPinned === true,
    viewerIsMuted: raw.viewerIsMuted === true,
    membersCanInvite: raw.membersCanInvite === true,
    unreadCount: typeof raw.unreadCount === 'number' ? raw.unreadCount : 0,
    chatLocked: raw.chatLocked === true,
    lastMessage: raw.lastMessage ?? null,
  };
}

function mapMember(m: any): RoomMember {
  const userObj = m.userId?.username != null ? m.userId : m.user;
  const username = userObj?.username ?? 'Member';
  const avatar = userObj?.avatar;

  // Extract the actual user ID — may be a populated object or plain string
  const userId =
    typeof m.userId === 'object' && m.userId
      ? m.userId._id || m.userId.id
      : typeof m.userId === 'string'
        ? m.userId
        : m.user_id || userObj?._id || userObj?.id || undefined;

  return {
    id: m._id || m.id,
    userId,
    username,
    avatar,
    isOnline: !!m.isOnline,
    aura: mapAura(userObj?.aura),
    hasHeat: !!m.hasHeat,
    role: m.role === 'owner' || m.role === 'admin' ? m.role : 'member',
  };
}

// ── Pending member type (returned by GET /rooms/:id/pending) ──────────────
export interface PendingMember {
  id: string;
  userId: string;
  username: string;
  avatar?: string;
  email?: string;
  requestedAt: string;
}

function mapPendingMember(raw: any): PendingMember {
  const userObj =
    typeof raw.userId === 'object' && raw.userId ? raw.userId : raw.user;
  return {
    id: raw._id || raw.id,
    userId: userObj?._id || userObj?.id || raw.userId || '',
    username: userObj?.username ?? 'Member',
    avatar: userObj?.avatar,
    email: userObj?.email,
    requestedAt: raw.requestedAt || raw.joinedAt || new Date().toISOString(),
  };
}

// ── Settings payload ──────────────────────────────────────────────────────
export interface RoomSettingsPayload {
  isPublic?: boolean;
  chatRetentionDays?: number;
  requireApproval?: boolean;
  showJoinCode?: boolean;
}

export interface RoomInviteFriend {
  id: string;
  username: string;
  avatar: string | null;
  status: 'available' | 'invited' | 'member' | 'join_requested' | 'removed';
  inviteOnly: boolean;
}

export interface RoomInvitation {
  id: string;
  roomId: string;
  room: { id: string; name: string; roomDp: string | null };
  inviter: { id: string; username: string; avatar: string | null };
  createdAt: string;
}

// ── Room Chat ─────────────────────────────────────────────────────────────
export interface RoomChatMessage {
  id: string;
  roomId: string;
  userId: string | null;
  username: string;
  avatar: string | null;
  content: string;
  type: 'user' | 'system';
  replyToId?: string | null;
  replyToText?: string | null;
  /** Set when the quoted message was media, so the preview can say "Photo". */
  replyToMediaType?: 'image' | 'file' | null;
  replyToMediaName?: string | null;
  createdAt: string;
  reactions?: Array<{ emoji: string; userId: string }>;
  mediaUrl?: string | null;
  mediaType?: 'image' | 'file' | null;
  mediaName?: string | null;
  mediaSize?: number | null;
  /** Server-derived: true when the content originated with another member. */
  forwarded?: boolean;
  /** Times this message has been forwarded. Unused for now; see ChatBubble. */
  forwardCount?: number;
  /** True only once every other active member has a read receipt. */
  readByAll?: boolean;
  readByCount?: number;
  readerCount?: number;
  deliveredByAll?: boolean;
  deliveredByCount?: number;
}

function mapChatMessage(raw: any): RoomChatMessage {
  const userObj = typeof raw.userId === 'object' && raw.userId ? raw.userId : null;
  return {
    id: raw._id || raw.id,
    roomId: raw.roomId,
    userId: typeof raw.userId === 'object' ? raw.userId?._id || raw.userId?.id : raw.userId,
    username: userObj?.username ?? raw.username ?? 'Member',
    avatar: userObj?.avatar ?? raw.avatar ?? null,
    content: raw.content ?? '',
    type: raw.type || 'user',
    replyToId: raw.replyToId,
    replyToText: raw.replyToText,
    replyToMediaType: raw.replyToMediaType || null,
    replyToMediaName: raw.replyToMediaName || null,
    createdAt: raw.createdAt || new Date().toISOString(),
    reactions: Array.isArray(raw.reactions) ? raw.reactions : [],
    mediaUrl: raw.mediaUrl || null,
    mediaType: raw.mediaType || null,
    mediaName: raw.mediaName || null,
    mediaSize: typeof raw.mediaSize === 'number' ? raw.mediaSize : null,
    forwarded: raw.forwarded === true,
    forwardCount: typeof raw.forwardCount === 'number' ? raw.forwardCount : 0,
    readByAll: raw.readByAll === true,
    readByCount: typeof raw.readByCount === 'number' ? raw.readByCount : 0,
    readerCount: typeof raw.readerCount === 'number' ? raw.readerCount : 0,
    deliveredByAll: raw.deliveredByAll === true,
    deliveredByCount: typeof raw.deliveredByCount === 'number' ? raw.deliveredByCount : 0,
  };
}

export const RoomService = {
  async getRooms(): Promise<RoomDetail[]> {
    const res = await api.get('/rooms');
    return (res.data.rooms || []).map(mapRoom);
  },

  async getRoom(roomId: string): Promise<RoomDetail> {
    const res = await api.get(`/rooms/${roomId}`);
    return mapRoom(res.data.room);
  },

  async getRoomSnapshot(roomId: string): Promise<{ room: RoomDetail; members: RoomMember[] }> {
    const res = await api.get(`/rooms/${roomId}`);
    const rawRoom = res.data.room;
    const room = mapRoom(rawRoom);
    const members = Array.isArray(rawRoom?.members) ? rawRoom.members.map(mapMember) : [];
    return { room, members };
  },

  async getRoomMembers(roomId: string): Promise<RoomMember[]> {
    const res = await api.get(`/rooms/${roomId}`);
    const room = res.data.room;
    const members = room?.members || [];
    return members.map(mapMember);
  },

  // ── Core Update (owner only) ─────────────────────────────────────────────
  async updateRoom(
    roomId: string,
    data: { name?: string; description?: string; isPublic?: boolean; maxMembers?: number; coverImage?: string | null; roomDp?: string | null }
  ): Promise<RoomDetail> {
    const res = await api.put(`/rooms/${roomId}`, data);
    return mapRoom(res.data.room);
  },

  async updateRoomDp(roomId: string, roomDp: string | null): Promise<RoomDetail> {
    const res = await api.put(`/rooms/${roomId}/dp`, { roomDp });
    return mapRoom(res.data.room);
  },

  // ── Settings (owner only) ────────────────────────────────────────────────
  async updateSettings(
    roomId: string,
    settings: RoomSettingsPayload,
  ): Promise<RoomDetail> {
    const res = await api.put(`/rooms/${roomId}/settings`, settings);
    return mapRoom(res.data.room);
  },

  async setInvitePolicy(roomId: string, membersCanInvite: boolean): Promise<void> {
    await api.put(`/rooms/${roomId}/invite-policy`, { membersCanInvite });
  },

  async setChatLock(roomId: string, locked: boolean): Promise<void> {
    await api.put(`/rooms/${roomId}/chat-lock`, { locked });
  },

  async getRoomInviteOptions(roomId: string): Promise<RoomInviteFriend[]> {
    const res = await api.get(`/rooms/${roomId}/invitation-options`);
    return (res.data?.friends || []).map((friend: any) => ({
      id: String(friend.id),
      username: String(friend.username || 'Friend'),
      avatar: friend.avatar || null,
      status: friend.status || 'available',
      inviteOnly: friend.inviteOnly === true,
    }));
  },

  async inviteFriend(roomId: string, inviteeId: string): Promise<'invited' | 'join_requested' | 'member'> {
    const res = await api.post(`/rooms/${roomId}/invitations`, { inviteeId });
    return res.data?.status || 'invited';
  },

  async getUnreadRoomCount(): Promise<number> {
    const res = await api.get('/rooms/unread-count');
    return typeof res.data?.unreadCount === 'number' ? res.data.unreadCount : 0;
  },

  async getPendingRoomInvitations(): Promise<RoomInvitation[]> {
    const res = await api.get('/rooms/invitations');
    return res.data?.invitations || [];
  },

  async respondToRoomInvitation(invitationId: string, response: 'accept' | 'decline'): Promise<{ roomId?: string; roomName?: string }> {
    const res = await api.put(`/rooms/invitations/${invitationId}/respond`, { response });
    return { roomId: res.data?.roomId, roomName: res.data?.roomName };
  },

  // ── Delete room (owner only, cascade) ────────────────────────────────────
  async deleteRoom(roomId: string): Promise<void> {
    await api.delete(`/rooms/${roomId}`);
  },

  // ── Leave room (members only, owner cannot leave) ────────────────────────
  async leaveRoom(roomId: string): Promise<void> {
    await api.delete(`/rooms/${roomId}/leave`);
  },

  async updateRoomPreferences(
    roomId: string,
    preferences: { pinned?: boolean; muted?: boolean },
  ): Promise<{ pinned: boolean; muted: boolean }> {
    const res = await api.put(`/rooms/${roomId}/preferences`, preferences);
    if (!res.data?.success || !res.data?.preference) {
      throw new Error(res.data?.message || 'Could not save room preferences');
    }
    return res.data.preference;
  },

  // ── Pending members (owner only) ─────────────────────────────────────────
  async getPendingMembers(roomId: string): Promise<PendingMember[]> {
    const res = await api.get(`/rooms/${roomId}/pending`);
    const pending = res.data.pendingMembers || [];
    return pending.map(mapPendingMember);
  },

  // ── Approve pending member (owner only) ──────────────────────────────────
  async approveMember(roomId: string, userId: string): Promise<void> {
    await api.put(`/rooms/${roomId}/members/${userId}/approve`);
  },

  // ── Reject pending member (owner only) ───────────────────────────────────
  async rejectMember(roomId: string, userId: string): Promise<void> {
    await api.delete(`/rooms/${roomId}/members/${userId}/reject`);
  },

  // ── Remove an active member (owner only) ─────────────────────────────────
  async removeMember(roomId: string, userId: string): Promise<void> {
    await api.delete(`/rooms/${roomId}/members/${userId}`);
  },

  // ── Promote to admin / demote to member (owner only) ─────────────────────
  async updateMemberRole(roomId: string, userId: string, role: 'admin' | 'member'): Promise<void> {
    await api.put(`/rooms/${roomId}/members/${userId}/role`, { role });
  },

  // ── Room Chat ──────────────────────────────────────────────────────────
  async getRoomChat(
    roomId: string,
    opts?: { limit?: number; before?: string; lastId?: string },
  ): Promise<RoomChatMessage[]> {
    const params: Record<string, string> = {};
    if (opts?.limit) params.limit = String(opts.limit);
    if (opts?.before) params.before = opts.before;
    if (opts?.lastId) params.last_id = opts.lastId;
    const res = await api.get(`/rooms/${roomId}/chat`, { params });
    const messages: RoomChatMessage[] = (res.data.messages || []).map((raw: any) => mapChatMessage(raw));
    const messageIds = messages
      .filter((message: RoomChatMessage) => message.type === 'user')
      .map((message: RoomChatMessage) => message.id)
      .filter((id: string): id is string => Boolean(id));
    if (messageIds.length > 0) {
      void this.markRoomChatDelivered(roomId, messageIds).catch(error => {
        console.warn('[RoomService] Failed to acknowledge room-message delivery:', error);
      });
    }
    return messages;
  },

  async markRoomChatDelivered(roomId: string, messageIds: string[]): Promise<number> {
    if (messageIds.length === 0) return 0;
    const res = await api.post(`/rooms/${roomId}/chat/delivered`, { messageIds });
    return typeof res.data?.delivered === 'number' ? res.data.delivered : 0;
  },

  /** Report that the caller has seen a message, so senders' ticks can turn blue. */
  async markRoomChatRead(roomId: string, messageId: string): Promise<number> {
    const res = await api.post(`/rooms/${roomId}/chat/read`, { messageId });
    return typeof res.data?.marked === 'number' ? res.data.marked : 0;
  },

  async sendRoomChat(
    roomId: string,
    content: string,
    replyTo?: { id: string; text: string },
attachment?: {
      mediaUrl: string;
      mediaType: 'image' | 'file';
      mediaName?: string;
      mediaSize?: number;
    },
    /**
     * Source message to forward. The server copies its body, media and label, so
     * only the id travels; it is mutually exclusive with `attachment`.
     */
    forwardId?: string,
  ): Promise<RoomChatMessage> {
    const body: Record<string, any> = { message: content };
    if (replyTo) {
      body.replyToId = replyTo.id;
      if (replyTo.text) body.replyToText = replyTo.text;
    }
    if (forwardId) {
      body.forwardId = forwardId;
    } else if (attachment) {
      body.mediaUrl = attachment.mediaUrl;
      body.mediaType = attachment.mediaType;
      if (attachment.mediaName) body.mediaName = attachment.mediaName;
      if (typeof attachment.mediaSize === 'number') body.mediaSize = attachment.mediaSize;
    }
    const res = await api.post(`/rooms/${roomId}/chat`, body);
    return mapChatMessage(res.data.message);
  },

  async deleteRoomChat(
    roomId: string,
    messageId: string,
    scope: 'me' | 'everyone',
  ): Promise<void> {
    await api.delete(`/rooms/${roomId}/chat/${messageId}`, { params: { scope } });
  },
};

export default RoomService;
