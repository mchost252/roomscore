/**
 * Room Chat — Expanded room chat screen with ChatBubble, reactions, light mode.
 */
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  View, Text, StyleSheet, TouchableOpacity, Image, Pressable, Modal, Alert,
  StatusBar, Platform, Keyboard,
} from 'react-native';
import { useRouter, useLocalSearchParams, Stack, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import KeyboardAwareComposer from '../../components/messaging/KeyboardAwareComposer';
import { useKeyboardInset } from '../../hooks/useKeyboardInset';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { FlashList } from '@shopify/flash-list';
import * as Clipboard from 'expo-clipboard';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { useToast } from '../../context/ToastContext';
import { RoomService, RoomChatMessage } from '../../services/roomService';
import type { RoomDetail } from '../../types/room';
import syncEngine from '../../services/syncEngine';
import { isNetworkOffline } from '../../services/api';
import MessageInput from '../../components/messaging/MessageInput';
import ChatBubble from '../../components/messaging/ChatBubble';
import SwipeableRow from '../../components/messaging/SwipeableRow';
import { LocalDirectMessage } from '../../services/sqliteService';
import { Reaction } from '../../components/messaging/MessageRow';
import MessageActionSheet from '../../components/messaging/MessageActionSheet';
import ForwardSheet from '../../components/messaging/ForwardSheet';
import ForwardConfirmation from '../../components/messaging/ForwardConfirmation';
import {
  forwardToTargets,
  ForwardResult,
  ForwardTarget,
} from '../../services/forwardService';
import AttachmentSheet, { PendingAttachment } from '../../components/messaging/AttachmentSheet';
import { canDeleteForEveryone } from '../../utils/deleteWindow';
import {
  enqueuePendingMedia,
  resumePendingMediaForConversation,
} from '../../services/pendingMediaQueue';
import { saveAttachmentToAppStorage, shareAttachment } from '../../services/shareService';
import RoomInviteModal from '../../components/rooms/RoomInviteModal';
import ConfirmationModal from '../../components/ConfirmationModal';
import roomActivityService from '../../services/roomActivityService';

const ACCENT = '#7c3aed';
const ACCENT_LIGHT = '#a78bfa';
const roomChatCache = new Map<string, RoomChatMessage[]>();

function mapToDirectMessage(msg: RoomChatMessage): LocalDirectMessage {
  return {
    id: msg.id,
    local_id: msg.id,
    from_user_id: msg.userId || '',
    to_user_id: '',
    content: msg.content,
    // Blue only once every other member has a read receipt, never on send.
    status: (msg.readByAll ? 'read' : 'sent') as 'read' | 'sent',
    reply_to_id: msg.replyToId || null,
    reply_to_text: msg.replyToText || null,
    reply_to_media_type: msg.replyToMediaType || null,
    reply_to_media_name: msg.replyToMediaName || null,
    media_url: msg.mediaUrl || null,
    media_type: msg.mediaType || null,
    media_name: msg.mediaName || null,
    media_size: msg.mediaSize ?? null,
    forwarded: msg.forwarded ? 1 : 0,
    forward_count: msg.forwardCount ?? 0,
    created_at: new Date(msg.createdAt).getTime(),
    synced: 1,
  };
}

function mergeMessages(current: RoomChatMessage[], incoming: RoomChatMessage[]) {
  const byId = new Map(current.map(message => [message.id, message]));
  incoming.forEach(message => byId.set(message.id, { ...byId.get(message.id), ...message }));
  return Array.from(byId.values()).sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  );
}

export default function RoomChatScreen() {
  const { user } = useAuth();
  const { isDark } = useTheme();
  const { showToast } = useToast();
  const insets = useSafeAreaInsets();
  const keyboardInset = useKeyboardInset();
  const router = useRouter();
  const { roomId, roomName, roomDp: roomDpParam } = useLocalSearchParams<{
    roomId: string;
    roomName: string;
    roomDp?: string;
  }>();

  const [messages, setMessages] = useState<RoomChatMessage[]>(() => roomChatCache.get(roomId) || []);
  const [roomDp, setRoomDp] = useState<string | null>(roomDpParam || null);
  const [roomDpPreviewOpen, setRoomDpPreviewOpen] = useState(false);
  const [roomMenuVisible, setRoomMenuVisible] = useState(false);
  const [showRoomChatLockConfirm, setShowRoomChatLockConfirm] = useState(false);
  const [savingRoomChatLock, setSavingRoomChatLock] = useState(false);
  const [roomControls, setRoomControls] = useState<RoomDetail | null>(null);
  const [inviteModalVisible, setInviteModalVisible] = useState(false);
  const [reactions, setReactions] = useState<Record<string, Reaction[]>>({});
  const [replyTo, setReplyTo] = useState<{
  id: string;
  text: string;
  username?: string;
  mediaType?: 'image' | 'file' | null;
  mediaName?: string | null;
} | null>(null);
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(true);
  const [scrollDate, setScrollDate] = useState<string | null>(null);
  // WhatsApp keeps the date pill up while you scroll and hides it shortly after
  // you stop. Clearing it only at the bottom of the list left it stuck on screen
  // for as long as you were reading history.
  const datePillTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isUserScrollingRef = useRef(false);

  const dismissScrollDate = useCallback(() => {
    if (datePillTimeoutRef.current) clearTimeout(datePillTimeoutRef.current);
    datePillTimeoutRef.current = setTimeout(() => {
      isUserScrollingRef.current = false;
      setScrollDate(null);
    }, 850);
  }, []);

  useEffect(() => () => {
    if (datePillTimeoutRef.current) clearTimeout(datePillTimeoutRef.current);
  }, []);
  const [showScrollDown, setShowScrollDown] = useState(false);
  const [composerHeight, setComposerHeight] = useState(64);
  const [messageActionTarget, setMessageActionTarget] = useState<RoomChatMessage | null>(null);
  const [attachmentActionTarget, setAttachmentActionTarget] = useState<RoomChatMessage | null>(null);
  // Held separately from the action-sheet target so closing one modal does not
  // clear the other.
  const [forwardSource, setForwardSource] = useState<RoomChatMessage | null>(null);
  const [forwardResults, setForwardResults] = useState<ForwardResult[]>([]);
  const [forwardVisible, setForwardVisible] = useState(false);
  const listRef = useRef<FlashList<RoomChatMessage>>(null);
  const atEndRef = useRef(true);
  const lastAtEndRef = useRef(true);
  const pinOnKeyboardOpenRef = useRef(false);

  // WhatsApp-style pinning: when the keyboard opens while already at the
  // bottom, stay pinned to the latest message instead of being covered.
  useEffect(() => {
    const willShow = Keyboard.addListener('keyboardWillShow', () => {
      pinOnKeyboardOpenRef.current = atEndRef.current;
    });
    const didShow = Keyboard.addListener('keyboardDidShow', () => {
      if (!pinOnKeyboardOpenRef.current && !lastAtEndRef.current) return;
      requestAnimationFrame(() => {
        listRef.current?.scrollToEnd({ animated: false });
        setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 60);
      });
    });
    return () => {
      willShow.remove();
      didShow.remove();
    };
  }, []);

  const myId = user?.id || '';

  useEffect(() => {
    if (!roomId) return;
    let active = true;
    RoomService.getRoom(roomId)
      .then(room => {
        if (!active) return;
        setRoomControls(room);
        if (!room.chatLocked) void resumePendingMediaForConversation(roomId);
      })
      .catch(error => console.warn('[RoomChat] Unable to load room posting controls:', error));
    return () => { active = false; };
  }, [roomId]);

  useEffect(() => {
    const applyRoomUpdate = (event: any) => {
      if (event?.roomId !== roomId || !event?.room) return;
      setRoomControls(previous => ({ ...previous, ...event.room }));
    };
    const applyLockUpdate = (event: any) => {
      if (event?.roomId !== roomId) return;
      setRoomControls(previous => previous ? { ...previous, chatLocked: event.locked } : previous);
    };
    const unsubscribeUpdated = syncEngine.on('room:updated', applyRoomUpdate);
    const unsubscribeSettings = syncEngine.on('room:settingsUpdated', applyRoomUpdate);
    const unsubscribeLock = syncEngine.on('room:chatLockChanged', applyLockUpdate);
    return () => {
      unsubscribeUpdated();
      unsubscribeSettings();
      unsubscribeLock();
    };
  }, [roomId]);

  const isRoomManager = roomControls?.ownerId === myId || roomControls?.userRole === 'admin';
  const canInviteFriends = roomControls?.ownerId === myId
    || roomControls?.userRole === 'admin'
    || roomControls?.membersCanInvite === true;
  const lockedForMember = roomControls?.chatLocked === true && !isRoomManager;

  useFocusEffect(useCallback(() => {
    if (roomId) roomActivityService.clearChat(roomId);
  }, [roomId]));

  const persistRoomChatLock = useCallback(async (locked: boolean) => {
    if (savingRoomChatLock) return;
    setSavingRoomChatLock(true);
    try {
      await RoomService.setChatLock(roomId, locked);
      setRoomControls(previous => previous ? { ...previous, chatLocked: locked } : previous);
    } catch (error: any) {
      Alert.alert('Could not update room chat', error?.response?.data?.message || 'Please try again.');
    } finally {
      setSavingRoomChatLock(false);
    }
  }, [roomId, savingRoomChatLock]);

  const setRoomChatLock = useCallback((locked: boolean) => {
    setRoomMenuVisible(false);
    if (locked) {
      setShowRoomChatLockConfirm(true);
    } else {
      void persistRoomChatLock(false);
    }
  }, [persistRoomChatLock]);

  const confirmRoomChatLock = useCallback(() => {
    setShowRoomChatLockConfirm(false);
    void persistRoomChatLock(true);
  }, [persistRoomChatLock]);

  useEffect(() => {
    if (!roomId || roomDp) return;
    let active = true;
    RoomService.getRoom(roomId)
      .then(room => {
        if (active) setRoomDp(room.roomDp || null);
      })
      .catch(error => console.warn('[RoomChat] Unable to load room profile image:', error));
    return () => { active = false; };
  }, [roomId, roomDp]);

  const BG = isDark ? '#050510' : '#f8f9fc';
  const HEADER_BG = isDark ? 'rgba(5,5,16,0.95)' : 'rgba(248,249,252,0.95)';
  const INPUT_BG = isDark ? '#050510' : '#f8f9fc';
  const TEXT_PRIMARY = isDark ? '#e2d9f3' : '#1e293b';
  const TEXT_SECONDARY = isDark ? 'rgba(167,139,250,0.5)' : 'rgba(100,100,120,0.6)';
  const DIVIDER_COLOR = isDark ? 'rgba(124,58,237,0.25)' : 'rgba(124,58,237,0.15)';

  const removeRoomMessage = useCallback((messageId: string) => {
    setMessages(prev => {
      const next = prev.filter(message => message.id !== messageId);
      roomChatCache.set(roomId, next);
      return next;
    });
    setReactions(prev => {
      if (!prev[messageId]) return prev;
      const next = { ...prev };
      delete next[messageId];
      return next;
    });
    setReplyTo(prev => prev?.id === messageId ? null : prev);
  }, [roomId]);

  const openRoomDetails = useCallback(() => {
    setRoomMenuVisible(false);
    if (roomId) {
      router.push({ pathname: '/(home)/room-detail', params: { roomId: String(roomId) } });
    }
  }, [roomId, router]);

  useEffect(() => {
    if (!roomId) return;
    let active = true;
    RoomService.getRoomChat(roomId, { limit: 50 })
      .then((msgs) => {
        if (active) {
          const hydrated: Record<string, Reaction[]> = {};
          for (const message of msgs) {
            const grouped = new Map<string, Reaction>();
            for (const reaction of message.reactions || []) {
              const current = grouped.get(reaction.emoji);
              grouped.set(reaction.emoji, {
                emoji: reaction.emoji,
                count: (current?.count || 0) + 1,
                reacted: current?.reacted || reaction.userId === myId,
              });
            }
            if (grouped.size) hydrated[message.id] = [...grouped.values()];
          }
          setReactions(hydrated);
          setMessages(prev => {
            const next = mergeMessages(prev, msgs);
            roomChatCache.set(roomId, next);
            return next;
          });
          setLoading(false);
        }
      })
      .catch(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [roomId]);

  useEffect(() => {
    if (!roomId) return;

    const handleMessage = (data: any) => {
      const msg = data?.message;
      if (!msg || msg.roomId !== roomId) return;
      const senderId = typeof msg.userId === 'object' ? msg.userId?._id || msg.userId?.id : msg.userId;
      if (msg.type === 'user' && senderId && senderId !== myId) {
        void RoomService.markRoomChatDelivered(roomId, [msg._id || msg.id]).catch(error => {
          console.warn('[RoomChat] Failed to acknowledge room-message delivery:', error);
        });
      }
      setMessages((prev) => {
        const serverId = msg._id || msg.id;
        if (prev.some((m) => m.id === serverId)) return prev;
        const mapped: RoomChatMessage = {
          id: serverId,
          roomId: msg.roomId,
          userId: typeof msg.userId === 'object' ? msg.userId?._id : msg.userId,
          username: msg.userId?.username ?? msg.username ?? 'Member',
          avatar: msg.userId?.avatar ?? msg.avatar ?? null,
          content: msg.content ?? '',
          type: msg.type || 'user',
          replyToId: msg.replyToId,
          replyToText: msg.replyToText,
          replyToMediaType: msg.replyToMediaType,
          replyToMediaName: msg.replyToMediaName,
          createdAt: msg.createdAt || new Date().toISOString(),
          mediaUrl: msg.mediaUrl ?? null,
          mediaType: msg.mediaType ?? null,
          mediaName: msg.mediaName ?? null,
          mediaSize: msg.mediaSize ?? null,
          forwarded: msg.forwarded === true,
        };
        const isOwnMessage = mapped.userId === myId;
        const optimistic = isOwnMessage
          ? prev.find(message =>
              message.id.startsWith('local-room-') &&
              message.userId === myId &&
              message.content === mapped.content &&
              (message.mediaUrl ?? null) === (mapped.mediaUrl ?? null) &&
              (message.mediaType ?? null) === (mapped.mediaType ?? null) &&
              Math.abs(new Date(message.createdAt).getTime() - new Date(mapped.createdAt).getTime()) < 30_000
            )
          : undefined;
        const next = mergeMessages(
          optimistic ? prev.filter(message => message.id !== optimistic.id) : prev,
          [mapped],
        );
        roomChatCache.set(roomId, next);
        return next;
      });
    };

    const handleReaction = (data: any) => {
      const messageId = data?.messageId || data?.message_id;
      const emoji = data?.emoji;
      if (!messageId || !emoji) return;
      setReactions(prev => {
        const current = [...(prev[messageId] || [])];
        const index = current.findIndex(reaction => reaction.emoji === emoji);
        const action = data?.action === 'remove' || data?.action === 'removed' ? 'remove' : 'add';
        if (action === 'remove') {
          if (index >= 0) {
            const nextCount = current[index].count - 1;
            nextCount > 0 ? current.splice(index, 1, { ...current[index], count: nextCount }) : current.splice(index, 1);
          }
        } else if (index >= 0) {
          current[index] = { ...current[index], count: current[index].count + 1 };
        } else {
          current.push({ emoji, count: 1, reacted: data?.userId === myId });
        }
        return { ...prev, [messageId]: current };
      });
    };

    const handleDeleted = (data: { roomId?: string; messageId?: string; scope?: 'me' | 'everyone'; userId?: string }) => {
      if (data.roomId !== roomId || !data.messageId) return;
      if (data.scope === 'me' && data.userId && data.userId !== myId) return;
      removeRoomMessage(data.messageId);
    };

    // A member reported reading up to some point. Re-evaluate rather than
    // guessing, since "seen by all" depends on the full member set.
    const handleReadReceipt = (data: { roomId?: string; userId?: string; upToMessageId?: string }) => {
      if (data?.roomId !== roomId) return;
      if (data?.userId === myId) return;
      void RoomService.getRoomChat(roomId, { limit: 60 })
        .then(fetched => {
          setMessages(prev => {
            const merged = mergeMessages(prev, fetched);
            roomChatCache.set(roomId, merged);
            return merged;
          });
        })
        .catch(() => { /* offline; the next fetch will settle it */ });
    };

    const handleDeliveryReceipt = (data: { roomId?: string; userId?: string }) => {
      if (data?.roomId !== roomId || data?.userId === myId) return;
      void RoomService.getRoomChat(roomId, { limit: 60 })
        .then(fetched => {
          setMessages(prev => {
            const merged = mergeMessages(prev, fetched);
            roomChatCache.set(roomId, merged);
            return merged;
          });
        })
        .catch(() => { /* offline; the next fetch will settle it */ });
    };

    syncEngine.joinRoom(roomId);
    const unsubscribeMessage = syncEngine.on('chat:message', handleMessage);
    const unsubscribeReaction = syncEngine.on('chat:reaction', handleReaction);
    const unsubscribeRoomReaction = syncEngine.on('room:chat:reaction', handleReaction);
    const unsubscribeDeleted = syncEngine.on('chat:deleted', handleDeleted);
    const unsubscribeRead = syncEngine.on('chat:read', handleReadReceipt);
    const unsubscribeDelivery = syncEngine.on('chat:delivered', handleDeliveryReceipt);
    return () => {
      unsubscribeMessage();
      unsubscribeReaction();
      unsubscribeRoomReaction();
      unsubscribeDeleted();
      unsubscribeRead();
      unsubscribeDelivery();
      syncEngine.leaveRoom(roomId);
    };
  }, [roomId, myId, removeRoomMessage]);

  // Report what we have seen so other members' ticks can turn blue. Only the
  // newest non-mine message counts, and only while the screen is open.
  const reportRoomChatRead = useCallback((messageId: string) => {
    void RoomService.markRoomChatRead(roomId, messageId).catch(error => {
      console.warn('[RoomChat] Failed to mark messages as read:', error);
    });
  }, [roomId]);

  useFocusEffect(useCallback(() => {
    if (!roomId || !myId) return;
    const newestIncoming = [...messages].reverse().find(
      message => message.userId && message.userId !== myId && message.type === 'user',
    );
    if (newestIncoming) reportRoomChatRead(newestIncoming.id);
  }, [messages, myId, reportRoomChatRead, roomId]));

  const markVisibleMessagesRead = useCallback(() => {
    if (!roomId || !myId) return;
    const newest = [...messages].reverse().find(m => m.userId && m.userId !== myId && m.type === 'user');
    if (!newest) return;
    reportRoomChatRead(newest.id);
  }, [roomId, myId, messages, reportRoomChatRead]);

  // ─── Typing indicator (WhatsApp-style: show who is typing) ────────────────
  // The backend already broadcasts userId/username with chat:typing; the client
  // keeps one entry per person and drops it on the stop signal or a timeout so
  // a client that disappears mid-typing cannot leave a ghost indicator.
  const [typingUsers, setTypingUsers] = useState<Record<string, { username: string; avatar: string | null; at: number }>>({});

  const handleTyping = useCallback((isTyping: boolean) => {
    if (!roomId) return;
    syncEngine.emit('chat:typing', { roomId, isTyping });
  }, [roomId]);

  useEffect(() => {
    const unsubscribeTyping = syncEngine.on(
      'chat:typing',
      (data: { roomId?: string; userId?: string; username?: string; avatar?: string | null; isTyping?: boolean }) => {
        if (data?.roomId !== roomId || !data.userId || data.userId === myId) return;
        const id = String(data.userId);
        setTypingUsers(prev => {
          if (data.isTyping) {
            return {
              ...prev,
              [id]: {
                username: data.username || 'Someone',
                avatar: data.avatar || null,
                at: Date.now(),
              },
            };
          }
          const { [id]: _gone, ...rest } = prev;
          return rest;
        });
      },
    );

    // Safety net: expire anyone who never sent the stop signal.
    const sweeper = setInterval(() => {
      setTypingUsers(prev => {
        const cutoff = Date.now() - 6000;
        const entries = Object.entries(prev).filter(([, v]) => v.at > cutoff);
        if (entries.length === Object.keys(prev).length) return prev;
        return Object.fromEntries(entries);
      });
    }, 3000);

    return () => {
      unsubscribeTyping();
      clearInterval(sweeper);
    };
  }, [roomId, myId]);

  const typingList = useMemo(
    () => Object.values(typingUsers).slice(0, 3),
    [typingUsers],
  );

  const handleReply = useCallback((msg: RoomChatMessage) => {
setReplyTo({
  id: msg.id,
  // Media messages have no text; label them so the reply preview is readable.
  text: msg.content?.trim() || (msg.mediaType === 'image' ? 'Photo' : msg.mediaType === 'file' ? (msg.mediaName || 'Document') : ''),
  mediaType: msg.mediaType,
  mediaName: msg.mediaName,
  username: msg.userId === myId ? 'You' : (msg.username || 'Member'),
});
  }, [myId]);

  // ─── Jump to the message a reply quotes ─────────────────────────────────────
// WhatsApp behaviour: tapping the quoted strip scrolls to that message and
// flashes it. The message body itself stays inert on tap.
const [flashId, setFlashId] = useState<string | null>(null);
const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

const handleJumpToReply = useCallback((replyToId: string) => {
  const index = messages.findIndex(m => m.id === replyToId);
  if (index < 0) return;

  try {
    listRef.current?.scrollToIndex({ index, animated: true, viewPosition: 0.08 });
  } catch {
    // scrollToIndex throws when the row has not been measured yet; fall back
    // to whatever the list can show.
    listRef.current?.scrollToEnd({ animated: false });
    return;
  }

  if (flashTimer.current) clearTimeout(flashTimer.current);
  setFlashId(replyToId);
  flashTimer.current = setTimeout(() => setFlashId(null), 1400);
}, [messages]);

useEffect(() => () => {
  if (flashTimer.current) clearTimeout(flashTimer.current);
}, []);

const handleDeleteMessage = useCallback((message: RoomChatMessage, scope: 'me' | 'everyone') => {
    removeRoomMessage(message.id);
    void RoomService.deleteRoomChat(roomId, message.id, scope).catch(error => {
      console.warn('[RoomChat] Message deletion failed:', error);
    });
  }, [roomId, removeRoomMessage]);

  // A pending attachment is sent with whatever text is in the composer, then
  // both are cleared. Typed text is optional: a bare photo is a valid message.
  const [pendingAttachment, setPendingAttachment] = useState<PendingAttachment | null>(null);
  const [showAttachmentSheet, setShowAttachmentSheet] = useState(false);
  const [sendingAttachment, setSendingAttachment] = useState(false);

  // ─── Deferred (offline) attachments ───────────────────────────────────────
  // Renders the message locally with the normal clock icon, then persists the
  // upload so it completes when the device reconnects.
  const queueDeferredMedia = useCallback(
    async (body: string, attachment: PendingAttachment) => {
      const localId = `local-room-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const optimistic: RoomChatMessage = {
        id: localId,
        roomId,
        userId: myId,
        username: user?.username || 'You',
        avatar: user?.avatar || null,
        content: body,
        type: 'user',
        mediaUrl: attachment.uri || null,
        mediaType: attachment.mediaType,
        mediaName: attachment.mediaName ?? null,
        mediaSize: attachment.mediaSize ?? null,
        createdAt: new Date().toISOString(),
      };
      setMessages(prev => {
        const next = mergeMessages(prev, [optimistic]);
        roomChatCache.set(roomId, next);
        return next;
      });
      await enqueuePendingMedia({
        localId,
        kind: 'room',
        conversationId: roomId,
        fileUri: attachment.uri,
        mediaType: attachment.mediaType,
        mediaName: attachment.mediaName,
        mediaSize: attachment.mediaSize,
        caption: body,
        replyToId: replyTo?.id ?? null,
        folder: `krios/chat/rooms/${roomId}`,
      });
      setReplyTo(null);
    },
    [roomId, myId, user?.avatar, user?.username, replyTo?.id],
  );

  const sendMessage = useCallback(
    async (content: string, attachment: PendingAttachment | null) => {
      if (!roomId) return;
      if (!content && !attachment) return;

      const outgoingReply = replyTo;
      setReplyTo(null);
      const localId = `local-room-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const optimistic: RoomChatMessage = {
        id: localId,
        roomId,
        userId: myId,
        username: user?.username || 'You',
        avatar: user?.avatar || null,
        content,
        type: 'user',
        replyToId: outgoingReply?.id,
        replyToText: outgoingReply?.text,
        // Optimistic reply context: a media reply has no text, so carry the label.
        replyToMediaType: outgoingReply?.mediaType ?? null,
        replyToMediaName: outgoingReply?.mediaName ?? null,
        mediaUrl: attachment?.mediaUrl ?? null,
        mediaType: attachment?.mediaType ?? null,
        mediaName: attachment?.mediaName ?? null,
        mediaSize: attachment?.mediaSize ?? null,
        createdAt: new Date().toISOString(),
      };
      setMessages(prev => {
        const next = mergeMessages(prev, [optimistic]);
        roomChatCache.set(roomId, next);
        return next;
      });
      try {
        const sent = await RoomService.sendRoomChat(
          roomId,
          content,
          outgoingReply ? { id: outgoingReply.id, text: outgoingReply.text } : undefined,
          attachment
            ? {
                mediaUrl: attachment.mediaUrl,
                mediaType: attachment.mediaType,
                mediaName: attachment.mediaName,
                mediaSize: attachment.mediaSize,
              }
            : undefined,
        );
        setMessages(prev => {
          const next = mergeMessages(prev.filter(message => message.id !== localId), [sent]);
          roomChatCache.set(roomId, next);
          return next;
        });
      } catch (error: any) {
        console.error('[RoomChat] Failed to send message:', error);
        if (error?.response?.data?.code === 'ROOM_CHAT_LOCKED') {
          setRoomControls(previous => previous ? { ...previous, chatLocked: true } : previous);
          Alert.alert(
            'Room chat is locked',
            error.response.data.message || 'Only the room owner and admins can send messages right now.',
          );
        }
        if (!isNetworkOffline()) {
          setMessages(prev => {
            const next = prev.filter(message => message.id !== localId);
            roomChatCache.set(roomId, next);
            return next;
          });
        }
      }
    },
    [roomId, replyTo, myId, user?.avatar, user?.username, setMessages],
  );

  const handleSend = useCallback(async () => {
    const content = text.trim();
    const attachment = pendingAttachment;
    if (!content && !attachment) return;
    setText('');
    setPendingAttachment(null);
    await sendMessage(content, attachment);
  }, [text, pendingAttachment, sendMessage]);

  const handleAttachmentPicked = useCallback(
async (attachment: PendingAttachment) => {
  setShowAttachmentSheet(false);
  setSendingAttachment(true);
  try {
  const body = attachment.caption?.trim() || '';
  setText('');

  // Offline: render the message now with its clock icon and queue the upload,
  // instead of surfacing a fetch error and losing the photo.
  if (attachment.deferred) {
  await queueDeferredMedia(body, attachment);
  return;
  }

  await sendMessage(body, { ...attachment, caption: undefined });
  } finally {
  setSendingAttachment(false);
  }
  },
  [sendMessage, queueDeferredMedia],
  );

  const handleInputChange = useCallback((value: string) => {
    setText(value);
  }, [reactions, roomId]);

  const handleReaction = useCallback((messageId: string, emoji: string) => {
    const existing = reactions[messageId] || [];
    const current = existing.find((reaction) => reaction.emoji === emoji);
    const action = current?.reacted ? 'remove' : 'add';
    syncEngine.emit('chat:reaction', { roomId, messageId, emoji, action });
    setReactions((prev) => {
      let existing = prev[messageId] || [];
      const selected = existing.find((r) => r.reacted);
      if (action === 'add' && selected && selected.emoji !== emoji) {
        existing = selected.count <= 1
          ? existing.filter((r) => r.emoji !== selected.emoji)
          : existing.map((r) => r.emoji === selected.emoji
            ? { ...r, count: r.count - 1, reacted: false }
            : r);
      }
      const idx = existing.findIndex((r) => r.emoji === emoji);
      let updated: Reaction[];
      if (idx >= 0) {
        const r = existing[idx];
        if (r.reacted) {
          if (r.count <= 1) {
            updated = existing.filter((_, i) => i !== idx);
          } else {
            updated = existing.map((x, i) => i === idx ? { ...x, count: x.count - 1, reacted: false } : x);
          }
        } else {
          updated = existing.map((x, i) => i === idx ? { ...x, count: x.count + 1, reacted: true } : x);
        }
      } else {
        updated = [...existing, { emoji, count: 1, reacted: true }];
      }
      return { ...prev, [messageId]: updated };
    });
  }, []);

  const renderMessage = useCallback(({ item, index }: { item: RoomChatMessage; index: number }) => {
    const isMine = item.userId === myId;
    const isSystem = item.type === 'system';
    const itemDate = new Date(item.createdAt);
    const previousDate = index > 0 ? new Date(messages[index - 1].createdAt) : null;
    const showDateDivider = !previousDate || itemDate.toDateString() !== previousDate.toDateString();
    const today = new Date();
    const yesterday = new Date();
    yesterday.setDate(today.getDate() - 1);
    const dateLabel = itemDate.toDateString() === today.toDateString()
      ? 'Today'
      : itemDate.toDateString() === yesterday.toDateString()
        ? 'Yesterday'
        : itemDate.toLocaleDateString(undefined, {
            weekday: 'long',
            month: 'short',
            day: 'numeric',
            year: itemDate.getFullYear() !== today.getFullYear() ? 'numeric' : undefined,
          });
    const dateDivider = showDateDivider ? (
      <View style={styles.dateDivider}>
        <View style={[styles.dividerLine, { backgroundColor: DIVIDER_COLOR }]} />
        <Text style={[styles.dateDividerText, { color: ACCENT_LIGHT }]}>{dateLabel}</Text>
        <View style={[styles.dividerLine, { backgroundColor: DIVIDER_COLOR }]} />
      </View>
    ) : null;

    if (isSystem) {
      return (
        <View>
          {dateDivider}
          <View style={[styles.systemWrap, { backgroundColor: BG }]}>
            <Text style={[styles.systemText, { color: TEXT_SECONDARY }]}>{item.content}</Text>
          </View>
        </View>
      );
    }

    // WhatsApp-style grouping: consecutive messages from the same sender form
    // one visual group — name once at the top, avatar once at the bottom.
    const prev = messages[index - 1];
    const next = messages[index + 1];
    const sameAsPrev = !!prev && prev.type !== 'system' && prev.userId === item.userId;
    const sameAsNext = !!next && next.type !== 'system' && next.userId === item.userId;
    const showName = !isMine && !sameAsPrev;
    const showAvatar = !isMine && !sameAsNext;

    const dmMsg = mapToDirectMessage(item);
    const msgReactions: Reaction[] = reactions[item.id] || [];

    return (
      <View>
      {dateDivider}
      <View style={[styles.msgRow, { marginTop: sameAsPrev ? 2 : 10 }]}>
        {!isMine && (
          showAvatar ? (
            <View style={styles.avatarCol}>
              {item.avatar ? (
                <Image source={{ uri: item.avatar }} style={styles.avatar} />
              ) : (
                <View style={[styles.avatar, styles.avatarFallback]}>
                  <Text style={styles.avatarText}>{(item.username || '?')[0].toUpperCase()}</Text>
                </View>
              )}
            </View>
          ) : <View style={styles.avatarCol} />
        )}
        <View style={styles.bubbleCol}>
          <SwipeableRow onReply={() => handleReply(item)}>
            <ChatBubble
              message={dmMsg}
              isMine={isMine}
              reactions={msgReactions}
              onReaction={(emoji) => handleReaction(item.id, emoji)}
              onLongPress={() => setMessageActionTarget(item)}
              onAttachmentLongPress={() => setAttachmentActionTarget(item)}
              onJumpToReply={handleJumpToReply}
              highlighted={flashId === item.id}
              senderName={showName ? item.username : undefined}
              senderAvatar={showName ? item.avatar : undefined}
            />
          </SwipeableRow>
        </View>
      </View>
      </View>
    );
  }, [myId, messages, reactions, BG, TEXT_SECONDARY, DIVIDER_COLOR, handleReaction, handleReply, handleJumpToReply, flashId]);

  const keyExtractor = useCallback((item: RoomChatMessage) => item.id, []);
  const scrollToLatest = useCallback(() => {
    listRef.current?.scrollToEnd({ animated: true });
    setShowScrollDown(false);
  }, []);
  const actionTarget = attachmentActionTarget || messageActionTarget;

  // Android: the OS already resizes the window (app.json adjustResize), so KAV
  // behavior stays undefined — 'height' compensated twice and left a gap.
  // iOS: padding with zero offset (full-screen KAV, no native header).
  return (
    <View style={[styles.root, { backgroundColor: BG }]}>
      <MessageActionSheet
        visible={!!actionTarget}
        attachmentOnly={!!attachmentActionTarget}
        canDeleteForEveryone={
          actionTarget?.userId === myId &&
          canDeleteForEveryone({ createdAt: actionTarget?.createdAt })
        }
        onClose={() => {
          setMessageActionTarget(null);
          setAttachmentActionTarget(null);
        }}
        onReply={() => actionTarget && handleReply(actionTarget)}
        onCopy={() => { if (actionTarget) void Clipboard.setStringAsync(actionTarget.content); }}
        onForward={actionTarget ? () => setForwardSource(actionTarget) : undefined}
        onDeleteForMe={() => actionTarget && handleDeleteMessage(actionTarget, 'me')}
        onDeleteForEveryone={() => actionTarget && handleDeleteMessage(actionTarget, 'everyone')}
        onReaction={actionTarget ? emoji => handleReaction(actionTarget.id, emoji) : undefined}
        onShare={() => {
          const target = attachmentActionTarget;
          if (!target?.mediaUrl) return;
          void shareAttachment(target.mediaUrl, target.mediaType, target.mediaName).catch(error => {
            console.warn('[RoomChat] Failed to share attachment:', error);
            Alert.alert('Unable to share attachment', 'Please try again.');
          });
        }}
        onSave={() => {
          const target = attachmentActionTarget;
          if (!target?.mediaUrl) return;
          void saveAttachmentToAppStorage(target.mediaUrl, target.mediaName).then(() => {
            showToast({ message: 'Saved to Krios storage on this device', type: 'success' });
          }).catch(error => {
            console.warn('[RoomChat] Failed to save attachment:', error);
            Alert.alert('Unable to save attachment', 'Please try again.');
          });
        }}
      />

      {/* Forwarding. The current room is excluded from the picker: sending a
          message back into the room it came from is never what the user means. */}
      <ForwardSheet
        visible={!!forwardSource}
        sourceId={forwardSource?.id || ''}
        excludeRoomId={roomId}
        onClose={() => setForwardSource(null)}
        onForward={async (targets: ForwardTarget[]) => {
          const source = forwardSource;
          setForwardSource(null);
          if (!source) return;
          // Same dedicated confirmation as the DM screen, so feedback for a
          // forward is consistent wherever it was triggered.
          const results = await forwardToTargets(source.id, targets);
          setForwardResults(results);
          setForwardVisible(true);
        }}
      />

      <ForwardConfirmation
        visible={forwardVisible}
        results={forwardResults}
        onDismiss={() => setForwardVisible(false)}
      />
      <Modal
        visible={roomDpPreviewOpen}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setRoomDpPreviewOpen(false)}
      >
        <Pressable
          onPress={() => setRoomDpPreviewOpen(false)}
          style={styles.profileImageOverlay}
          accessibilityRole="button"
          accessibilityLabel="Close room profile photo"
        >
          {roomDp && (
            <Image
              source={{ uri: roomDp }}
              style={styles.profileImagePreview}
              resizeMode="contain"
              accessibilityLabel={`${roomName || 'Room'} profile photo`}
            />
          )}
          <View style={[styles.profileImageClose, { top: insets.top + 16 }]}>
            <Ionicons name="close" size={24} color="#ffffff" />
          </View>
        </Pressable>
      </Modal>
      <Stack.Screen options={{ headerShown: false }} />
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} />

      {/* Glow line — top */}
      <View style={[styles.glowLine, { top: 0, paddingTop: insets.top }]} />

      {/* ── Header ── */}
      <View style={[styles.header, { paddingTop: insets.top + 12, backgroundColor: HEADER_BG }]}>
        <TouchableOpacity
          onPress={() => router.back()}
          style={styles.backBtn}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <Ionicons name="chevron-back" size={26} color={isDark ? '#fff' : '#1e293b'} />
        </TouchableOpacity>

        <View style={styles.headerInfo}>
          <TouchableOpacity
            onPress={() => roomDp && setRoomDpPreviewOpen(true)}
            activeOpacity={roomDp ? 0.8 : 1}
            accessibilityRole={roomDp ? 'button' : undefined}
            accessibilityLabel={roomDp ? `View ${roomName || 'room'} profile photo` : undefined}
            disabled={!roomDp}
          >
            {roomDp ? (
              <Image source={{ uri: roomDp }} style={styles.headerRoomAvatar} />
            ) : (
              <View style={styles.headerRoomAvatarFallback}>
                <Ionicons name="people" size={17} color={ACCENT_LIGHT} />
              </View>
            )}
          </TouchableOpacity>
          <TouchableOpacity
            onPress={openRoomDetails}
            style={styles.headerText}
            activeOpacity={0.75}
            accessibilityRole="button"
            accessibilityLabel={`View ${roomName || 'room'} details`}
          >
            <Text style={[styles.headerName, { color: TEXT_PRIMARY }]} numberOfLines={1}>
              {roomName || 'Room'}
            </Text>
            <Text style={[styles.headerSubtitle, { color: TEXT_SECONDARY }]} numberOfLines={1}>
              Group chat
            </Text>
          </TouchableOpacity>
        </View>

        <TouchableOpacity
          onPress={() => setRoomMenuVisible(true)}
          style={styles.headerMenuButton}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel="Room chat menu"
        >
          <Ionicons name="ellipsis-vertical" size={20} color={TEXT_PRIMARY} />
        </TouchableOpacity>
      </View>

      <Modal
        visible={roomMenuVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setRoomMenuVisible(false)}
      >
        <Pressable
          style={[styles.headerMenuOverlay, { paddingTop: insets.top + 52 }]}
          onPress={() => setRoomMenuVisible(false)}
        >
          <Pressable
            style={[styles.headerMenuContent, { backgroundColor: isDark ? '#1e1e2e' : '#ffffff' }]}
            onPress={event => event.stopPropagation()}
          >
            <TouchableOpacity
              style={styles.headerMenuItem}
              onPress={openRoomDetails}
              accessibilityRole="button"
              accessibilityLabel="Open room details"
            >
              <Ionicons name="people-outline" size={20} color={TEXT_PRIMARY} />
              <Text style={[styles.headerMenuText, { color: TEXT_PRIMARY }]}>Room info</Text>
            </TouchableOpacity>
            {canInviteFriends && (
              <TouchableOpacity
                style={styles.headerMenuItem}
                onPress={() => {
                  setRoomMenuVisible(false);
                  setInviteModalVisible(true);
                }}
                accessibilityRole="button"
                accessibilityLabel="Invite friends to this room"
              >
                <Ionicons name="person-add-outline" size={20} color={TEXT_PRIMARY} />
                <Text style={[styles.headerMenuText, { color: TEXT_PRIMARY }]}>Add friends</Text>
              </TouchableOpacity>
            )}
            {isRoomManager && (
              <TouchableOpacity
                style={styles.headerMenuItem}
                onPress={() => setRoomChatLock(!roomControls?.chatLocked)}
                accessibilityRole="button"
                accessibilityLabel={roomControls?.chatLocked ? 'Unlock room chat' : 'Lock room chat'}
              >
                <Ionicons
                  name={roomControls?.chatLocked ? 'lock-open-outline' : 'lock-closed-outline'}
                  size={20}
                  color={TEXT_PRIMARY}
                />
                <Text style={[styles.headerMenuText, { color: TEXT_PRIMARY }]}>
                  {roomControls?.chatLocked ? 'Unlock chat' : 'Lock chat'}
                </Text>
              </TouchableOpacity>
            )}
          </Pressable>
        </Pressable>
      </Modal>
      <ConfirmationModal
        visible={showRoomChatLockConfirm}
        title="Lock room chat?"
        message="Regular members can still see messages, but only the owner and admins can send messages."
        confirmText="Lock chat"
        cancelText="Cancel"
        isDark={isDark}
        destructive={true}
        onConfirm={confirmRoomChatLock}
        onCancel={() => setShowRoomChatLockConfirm(false)}
      />
      <RoomInviteModal
        visible={inviteModalVisible}
        roomId={roomId}
        roomName={roomName || 'Room'}
        onClose={() => setInviteModalVisible(false)}
      />

      {/* ── Messages ── */}
      <View style={styles.messageList} onLayout={markVisibleMessagesRead}>
      <FlashList
        ref={listRef}
        data={messages}
        renderItem={renderMessage}
        keyExtractor={keyExtractor}
        estimatedItemSize={64}
        extraData={reactions}
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={16}
        onScrollBeginDrag={() => {
          isUserScrollingRef.current = true;
        }}
        onScrollEndDrag={dismissScrollDate}
        onMomentumScrollEnd={dismissScrollDate}
        onScroll={(e) => {
          const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
          const distanceFromEnd = contentSize.height - (contentOffset.y + layoutMeasurement.height);
          lastAtEndRef.current = atEndRef.current;
          atEndRef.current = distanceFromEnd < 120;
          setShowScrollDown(distanceFromEnd >= 180);
          if (distanceFromEnd < 120) setScrollDate(null);
        }}
        contentContainerStyle={styles.listContent}
        onContentSizeChange={() => {
          // Guard: scrollToEnd on an empty/unlaid-out list crashes
          // recyclerlistview (reads .x of undefined).
          if (messages.length === 0) return;
          if (atEndRef.current) {
            try { listRef.current?.scrollToEnd({ animated: false }); } catch {}
          }
        }}
        ListFooterComponent={<View style={{ height: composerHeight + insets.bottom + keyboardInset + 20 }} />}
        onViewableItemsChanged={({ viewableItems }) => {
          // Only update while the user is actively scrolling; otherwise the pill
          // reappears after it has already faded out.
          if (!isUserScrollingRef.current) return;
          const visible = viewableItems.find(item => item.item?.createdAt);
          if (visible) {
            const date = new Date(visible.item.createdAt);
            setScrollDate(date.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' }));
            if (datePillTimeoutRef.current) clearTimeout(datePillTimeoutRef.current);
          }
          // Reporting on viewable items (not just on mount) is what makes the
          // tick turn blue as soon as a member actually scrolls to it.
          const newestVisible = viewableItems
            .filter(item => item.item?.createdAt && item.item.userId !== myId)
            .sort((a, b) => new Date(b.item.createdAt).getTime() - new Date(a.item.createdAt).getTime())[0];
          if (newestVisible?.item) {
            reportRoomChatRead(newestVisible.item.id);
          }
        }}
      />
      </View>

      {/* ── Typing indicator — names the members who are typing ── */}
      {typingList.length > 0 && (
        <View pointerEvents="none" style={styles.typingWrap}>
          <View style={[styles.typingBubble, { backgroundColor: isDark ? 'rgba(30,30,45,0.95)' : 'rgba(255,255,255,0.97)' }]}>
            <View style={styles.typingAvatars}>
              {typingList.slice(0, 2).map(t => (
                <View
                  key={t.username}
                  style={[
                    styles.typingAvatar,
                    { backgroundColor: isDark ? 'rgba(124,58,237,0.35)' : 'rgba(124,58,237,0.16)' },
                  ]}
                >
                  {t.avatar ? (
                    <Image source={{ uri: t.avatar }} style={styles.typingAvatarImage} />
                  ) : (
                    <Text style={[styles.typingAvatarText, { color: ACCENT_LIGHT }]}>
                      {t.username.charAt(0).toUpperCase()}
                    </Text>
                  )}
                </View>
              ))}
            </View>
            <Text style={[styles.typingText, { color: isDark ? '#e9e5ff' : '#3b2f63' }]} numberOfLines={1}>
              {typingList.map(t => t.username).join(', ')}
              {typingList.length > 1 ? ' are typing…' : ' is typing…'}
            </Text>
          </View>
        </View>
      )}

      {/* ── Input ── */}
      {scrollDate && (
        <View pointerEvents="none" style={styles.floatingDateContainer}>
          <View style={[styles.floatingDateBadge, { backgroundColor: BG }]}>
            <Text style={[styles.floatingDateText, { color: TEXT_PRIMARY }]}>{scrollDate}</Text>
          </View>
        </View>
      )}
      {showScrollDown && (
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Jump to latest messages"
          onPress={scrollToLatest}
          style={[styles.scrollDownButton, {
            backgroundColor: ACCENT,
            bottom: composerHeight + insets.bottom + keyboardInset + 14,
          }]}
        >
          <Ionicons name="chevron-down" size={16} color="#fff" />
        </TouchableOpacity>
      )}
      {lockedForMember ? (
        <View
          style={[
            styles.lockNotice,
            {
              backgroundColor: isDark ? '#171625' : '#ffffff',
              borderColor: isDark ? 'rgba(167,139,250,0.24)' : 'rgba(124,58,237,0.16)',
            },
          ]}
          onLayout={event => setComposerHeight(event.nativeEvent.layout.height)}
          accessibilityRole="text"
          accessibilityLabel="Room chat is locked. Only the owner and admins can send messages."
        >
          <Ionicons name="lock-closed" size={18} color={ACCENT_LIGHT} />
          <View style={styles.lockNoticeText}>
            <Text style={[styles.lockNoticeTitle, { color: TEXT_PRIMARY }]}>Chat is locked</Text>
            <Text style={[styles.lockNoticeSubtitle, { color: TEXT_SECONDARY }]}>
              Only the room owner and admins can send messages right now.
            </Text>
          </View>
        </View>
      ) : (
        <KeyboardAwareComposer
          guardColor={BG}
          onLayout={event => setComposerHeight(event.nativeEvent.layout.height)}
          style={[styles.inputBar, { backgroundColor: 'transparent' }]}
        >
          <MessageInput
            value={text}
            onChangeText={handleInputChange}
            onSend={handleSend}
            onPlusPress={() => setShowAttachmentSheet(true)}
            onTyping={handleTyping}
            placeholder="Enter message..."
            replyTo={replyTo}
            onCancelReply={() => setReplyTo(null)}
          />
        </KeyboardAwareComposer>
      )}

      <AttachmentSheet
        visible={showAttachmentSheet}
        onClose={() => setShowAttachmentSheet(false)}
        onPicked={handleAttachmentPicked}
        folder={`krios/chat/rooms/${roomId}`}
      />

      {/* Glow line — bottom */}
      <View style={styles.glowLineBottom} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  messageList: { flex: 1 },

  glowLine: {
    position: 'absolute', top: 0, left: 0, right: 0, height: 2,
    backgroundColor: ACCENT,
    shadowColor: ACCENT, shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.8, shadowRadius: 12, elevation: 8,
    zIndex: 10,
  },
  glowLineBottom: {
    position: 'absolute', bottom: 0, left: 0, right: 0, height: 2,
    backgroundColor: ACCENT,
    shadowColor: ACCENT, shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.8, shadowRadius: 12, elevation: 8,
    zIndex: 10,
  },

  // Sits directly above the composer, mirroring WhatsApp's placement.
  typingWrap: {
    position: 'absolute',
    left: 12,
    bottom: 0,
    zIndex: 11,
  },
  typingBubble: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 7,
    paddingHorizontal: 11,
    borderRadius: 16,
    maxWidth: 260,
  },
  typingAvatars: {
    flexDirection: 'row',
  },
  typingAvatar: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: -6,
    borderWidth: 1.5,
    borderColor: 'rgba(124,58,237,0.35)',
  },
  typingAvatarImage: {
    width: '100%',
    height: '100%',
    borderRadius: 11,
  },
  typingAvatarText: {
    fontSize: 10.5,
    fontWeight: '700',
  },
  typingText: {
    fontSize: 12.5,
    fontWeight: '500',
    flexShrink: 1,
  },

  header: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: 12, paddingBottom: 12,
    gap: 8,
  },
  backBtn: { width: 40, height: 44, alignItems: 'center', justifyContent: 'center' },
  headerInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    gap: 12,
    minWidth: 0,
  },
  headerRoomAvatar: { width: 44, height: 44, borderRadius: 22 },
  headerRoomAvatarFallback: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(124,58,237,0.16)',
  },
  headerText: { flex: 1, minWidth: 0, justifyContent: 'center' },
  headerName: { fontSize: 17, fontWeight: '700', letterSpacing: -0.3 },
  headerSubtitle: { fontSize: 11, fontWeight: '500', marginTop: 2 },
  headerMenuButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 2,
  },
  headerMenuOverlay: {
    flex: 1,
    alignItems: 'flex-end',
    paddingRight: 12,
    backgroundColor: 'rgba(0,0,0,0.12)',
  },
  headerMenuContent: {
    width: 190,
    borderRadius: 12,
    overflow: 'hidden',
    elevation: 8,
    shadowColor: '#000',
    shadowOpacity: 0.18,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
  },
  headerMenuItem: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
  },
  headerMenuText: { fontSize: 15, fontWeight: '600' },
  lockNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 18,
    paddingVertical: 13,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  lockNoticeText: { flex: 1 },
  lockNoticeTitle: { fontSize: 14, fontWeight: '800' },
  lockNoticeSubtitle: { fontSize: 12, marginTop: 2, lineHeight: 16 },
  profileImageOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.96)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  profileImagePreview: { width: '100%', height: '75%' },
  profileImageClose: {
    position: 'absolute',
    right: 18,
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.16)',
  },

  listContent: { paddingHorizontal: 14, paddingTop: 4 },

  dateDivider: {
    flexDirection: 'row', alignItems: 'center',
    marginVertical: 14, gap: 10,
  },
  dividerLine: {
    flex: 1, height: StyleSheet.hairlineWidth,
  },
  dateDividerText: {
    fontSize: 11, fontWeight: '800', letterSpacing: 1,
  },

  msgRow: { flexDirection: 'row', alignItems: 'flex-end', marginBottom: 1 },
  avatarCol: { width: 30, marginRight: 6, alignItems: 'center', justifyContent: 'flex-end' },
  avatar: { width: 30, height: 30, borderRadius: 15 },
  avatarFallback: {
    backgroundColor: 'rgba(124,58,237,0.15)',
    borderWidth: 1, borderColor: 'rgba(139,92,246,0.4)',
    alignItems: 'center', justifyContent: 'center',
  },
  avatarText: { color: ACCENT_LIGHT, fontSize: 12, fontWeight: '700' },
  bubbleCol: { flex: 1, flexShrink: 1 },

  systemWrap: { alignItems: 'center', marginVertical: 8, paddingHorizontal: 14 },
  systemText: {
    fontSize: 12, fontWeight: '500', fontStyle: 'italic',
  },

  inputBar: {
    paddingTop: 0,
    paddingHorizontal: 0,
  },
  floatingDateContainer: {
    position: 'absolute',
    top: 104,
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 15,
  },
  floatingDateBadge: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
  },
  floatingDateText: { fontSize: 11, fontWeight: '700' },
  scrollDownButton: {
    position: 'absolute',
    right: 16,
    bottom: 94,
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 30,
    elevation: 6,
  },
});
