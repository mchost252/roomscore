import api, { subscribeNetworkStatus } from './api';
import sqliteService, { LocalDirectMessage, LocalConversation } from './sqliteService';
import syncEngine from './syncEngine';
import NetInfo from '@react-native-community/netinfo';

// Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
// Types
// Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â

export interface ServerMessage {
  /** Attachment fields; absent on messages sent before attachments existed. */
  mediaUrl?: string | null;
  mediaType?: 'image' | 'file' | null;
  mediaName?: string | null;
  mediaSize?: number | null;
  /** Server-derived: true when the content originated with someone else. */
  forwarded?: boolean;
  forwardCount?: number;
  replyToMediaType?: 'image' | 'file' | null;
  replyToMediaName?: string | null;
  id: string;
  _id: string;
  content: string;
  message: string;
  fromUserId: string;
  toUserId: string;
  sender: { id: string; _id: string; username: string };
  recipient: { id: string; _id: string; username: string };
  isRead: boolean;
  replyTo: { _id: string; message: string } | null;
  replyToId: string | null;
  replyToText: string | null;
  createdAt: string;
}

export interface FriendUser {
  id: string;
  username: string;
  avatar: string | null;
  bio?: string | null;
  isFriend?: boolean;
  requestStatus?: 'none' | 'pending_sent' | 'pending_received' | 'accepted';
  requestId?: string | null;
}

export interface FriendProfile {
  id: string;
  username: string;
  avatar: string | null;
  coverImage: string | null;
  bio: string | null;
  streak: number;
  longestStreak: number;
  totalTasksCompleted: number;
  lastActive: string;
  createdAt: string;
  mutualRooms: { id: string; name: string; description?: string | null }[];
  mutualRoomMembers: { id: string; username: string; avatar: string | null }[];
  mutualRoomsCount: number;
  tasksTogether: number;
  friendsSince: string;
}

export interface MessageRequest {
  id: string;
  friendId: string;
  username: string;
  avatar: string | null;
  lastMessage: string;
  createdAt: number;
}

// Status promotion order Ã¢â‚¬â€ status can only move forward, never backwards
const STATUS_ORDER: Record<string, number> = {
  failed: -1,
  sending: 0,
  sent: 1,
  delivered: 2,
  read: 3,
};

function shouldPromote(current: string, next: string): boolean {
  const cur = STATUS_ORDER[current] ?? 0;
  const nxt = STATUS_ORDER[next] ?? 0;
  // 'failed' is special Ã¢â‚¬â€ only 'sending' can become 'failed'
  if (next === 'failed') return current === 'sending';
  return nxt > cur;
}

// Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
// MessageService Ã¢â‚¬â€ Offline-First, SQLite-Only, WhatsApp-Style
// Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â

class MessageService {
  // Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ Event Bus Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  private listeners = new Map<string, Set<Function>>();

  on(event: string, handler: Function): () => void {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event)!.add(handler);
    return () => { this.listeners.get(event)?.delete(handler); };
  }

  off(event: string, handler: Function): void {
    this.listeners.get(event)?.delete(handler);
  }

  emit(event: string, data?: any): void {
    // Use debug-level logging to avoid flooding release logs; handlers still run.
    if (console.debug) console.debug && console.debug(`[MsgService] Emitting event: ${event}`, data ? 'with data' : '');
    this.listeners.get(event)?.forEach(h => {
      try { h(data); } catch (e) { console.warn(`[MsgService] Event handler error (${event}):`, e); }
    });
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ State Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  private isInitialized = false;
  private currentUserId: string | null = null;
  private unsubscribers: (() => void)[] = [];
  private deletedByMe = new Set<string>(); // Track friends user has deleted (initiated)
  private pendingMessageDeletions = new Map<string, 'me' | 'everyone'>();
  private blockedUsers = new Set<string>();

  // Friendship cache Ã¢â‚¬â€ avoids API calls for every message send
  private friendshipCache = new Map<string, { isFriend: boolean; requestId?: string; requestStatus: string }>();

  // Typing debounce
  private typingTimeout: ReturnType<typeof setTimeout> | null = null;
  private lastTypingEmit = 0;

  // Read receipt batching
  private readReceiptBatch = new Set<string>();
  private readReceiptTimeout: ReturnType<typeof setTimeout> | null = null;

  // Conversations fetch debounce
  private conversationsFetchPromise: Promise<void> | null = null;
  private lastConversationsFetch = 0;
  private readonly CONVERSATIONS_FETCH_COOLDOWN = 5000;

  // Delta sync dedup
  private fetchMessagesPromises = new Map<string, Promise<void>>();

  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
  // Lifecycle
  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â

  async initialize(userId: string): Promise<void> {
    if (this.isInitialized && this.currentUserId === userId) return;
    await sqliteService.initialize();
    this.currentUserId = userId;
    this.setupSocketListeners();
    this.isInitialized = true;
    const localBlocks = await sqliteService.getBlockedUsers();
    this.blockedUsers = new Set(localBlocks.map(block => block.user_id));
    try {
      const response = await api.get('/blocks');
      if (response.data.success) {
        for (const block of response.data.blocks || []) {
          const user = block.user || {};
          if (user.id) {
            this.blockedUsers.add(user.id);
            await sqliteService.saveBlockedUser({ user_id: user.id, username: user.username || 'User', avatar: user.avatar || null, created_at: new Date(block.createdAt).getTime() });
          }
        }
      }
    } catch (error) {
      console.warn('[MsgService] Failed to load blocked users:', error);
    }

    // Load friendship cache so sendMessage can check inline
    try {
      await this.loadFriendshipCache();
    } catch (err) {
      console.warn('[MsgService] Failed to load friendship cache:', err);
    }
    this.unsubscribers.push(subscribeNetworkStatus((offline) => {
      if (!offline) {
        void this.flushQueue().catch(error =>
          console.warn('[MsgService] Failed to flush messages after reconnect:', error),
        );
      }
    }));
    // Flush any queued offline messages
    try {
      await this.flushQueue();
    } catch (err) {
      console.warn('[MsgService] Failed to flush offline queue:', err);
    }
    console.log('[MsgService] Initialized for user:', userId);
  }

  disconnect(): void {
    this.unsubscribers.forEach(unsub => unsub());
    this.unsubscribers = [];
    this.listeners.clear();
    this.friendshipCache.clear();
    this.blockedUsers.clear();
    this.pendingMessageDeletions.clear();
    if (this.typingTimeout) {
      clearTimeout(this.typingTimeout);
      this.typingTimeout = null;
    }
    if (this.readReceiptTimeout) {
      clearTimeout(this.readReceiptTimeout);
      this.readReceiptTimeout = null;
    }
    this.readReceiptBatch.clear();
    this.fetchMessagesPromises.clear();
    this.conversationsFetchPromise = null;
    this.isInitialized = false;
    this.currentUserId = null;
    console.log('[MsgService] Disconnected and cleaned up');
  }

  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
  // Socket Listeners Ã¢â‚¬â€ consolidated, using targeted events
  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â

  private setupSocketListeners(): void {
    // Clear old listeners
    this.unsubscribers.forEach(unsub => unsub());
    this.unsubscribers = [];

    // Ã¢â€â‚¬Ã¢â€â‚¬ New incoming message Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    this.unsubscribers.push(
      syncEngine.on('new_direct_message', async (data: ServerMessage) => {
        console.log('[MsgService] Socket event: new_direct_message received', data);
        const senderId = data.fromUserId || data.sender?._id || data.sender?.id;
        const recipientId = data.toUserId || data.recipient?._id || data.recipient?.id;
        const content = data.content || data.message;
        if (senderId && recipientId && this.currentUserId && this.blockedUsers.has(senderId === this.currentUserId ? recipientId : senderId)) return;

        const localMsg: LocalDirectMessage = {
          id: data.id || data._id,
          local_id: data.id || data._id,
          from_user_id: senderId,
          to_user_id: recipientId,
          content,
          status: 'delivered',
          reply_to_id: data.replyToId || data.replyTo?._id || null,
          reply_to_text: data.replyToText || data.replyTo?.message || null,
          reply_to_media_type: data.replyToMediaType || null,
          reply_to_media_name: data.replyToMediaName || null,
          media_url: data.mediaUrl || null,
          media_type: data.mediaType || null,
          media_name: data.mediaName || null,
          media_size: typeof data.mediaSize === 'number' ? data.mediaSize : null,
          forwarded: data.forwarded === true ? 1 : 0,
          forward_count: typeof data.forwardCount === 'number' ? data.forwardCount : 0,
          created_at: new Date(data.createdAt).getTime(),
          synced: 1,
        };
        const isFromMe = senderId === this.currentUserId;
        const friendId = isFromMe ? recipientId : senderId;
        const existingMessages = this.currentUserId
          ? await sqliteService.getDirectMessages(this.currentUserId, friendId, 500)
          : [];
        const duplicate = existingMessages.find(message =>
          message.id === localMsg.id ||
          (message.from_user_id === localMsg.from_user_id &&
            message.to_user_id === localMsg.to_user_id &&
            message.content === localMsg.content &&
            Math.abs(message.created_at - localMsg.created_at) < 5000)
        );
        if (!duplicate) await sqliteService.saveDirectMessage(localMsg);

        // Determine friend context
        const friendUsername = isFromMe
          ? (data.recipient?.username || 'User')
          : (data.sender?.username || 'User');

        // Ensure conversation exists
        await this.ensureConversation(
          friendId, friendUsername, null, content, localMsg.created_at,
          !isFromMe, // increment unread only for incoming
        );

        // Emit targeted event
        this.emit('message:new', localMsg);
        this.emit('conversation:list');

        if (!isFromMe && localMsg.id) {
          void api.post('/direct-messages/delivered', { messageIds: [localMsg.id] })
            .catch(error => console.warn('[MsgService] Failed to acknowledge DM delivery:', error));
        }
      })
    );

    // Ã¢â€â‚¬Ã¢â€â‚¬ Typing indicator Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    this.unsubscribers.push(
      syncEngine.on('dm:typing', (data: { userId: string; username: string; isTyping: boolean }) => {
        if (this.blockedUsers.has(data.userId)) return;
        this.emit('typing:changed', data);
      })
    );
    this.unsubscribers.push(syncEngine.on('user:blocked', async (data: { blockedUserId: string; userId: string }) => {
      const isBlocker = data.userId === this.currentUserId;
      const target = isBlocker ? data.blockedUserId : data.userId;
      if (!target) return;
      this.blockedUsers.add(target);
      if (isBlocker) {
        await sqliteService.saveBlockedUser({ user_id: target, username: 'User', avatar: null, created_at: Date.now() });
      }
      await sqliteService.deleteConversation(target);
      if (this.currentUserId) await sqliteService.deleteConversationMessages(this.currentUserId, target);
      this.emit('conversation:list');
      this.emit('user:blocked', { userId: target });
    }));
    this.unsubscribers.push(syncEngine.on('user:unblocked', (data: { blockedUserId: string; userId: string }) => {
      const target = data.userId === this.currentUserId ? data.blockedUserId : data.userId;
      if (!target) return;
      this.blockedUsers.delete(target);
      sqliteService.removeBlockedUser(target).catch(error => console.warn('[MsgService] Failed to remove local block:', error));
      this.emit('user:unblocked', data);
    }));

    // Ã¢â€â‚¬Ã¢â€â‚¬ Reaction events Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    this.unsubscribers.push(
      syncEngine.on('dm:reaction', async (data: any) => {
        const msgId: string = data?.messageId || data?.message_id;
        const emoji: string = data?.emoji;
        const action: string = data?.action;
        const userId: string = data?.userId || 'unknown';
        if (!msgId || !emoji || !action) return;
        if (action === 'add') {
          await sqliteService.addReaction(msgId, emoji, userId);
        } else if (action === 'remove') {
          await sqliteService.removeReaction(msgId, emoji, userId);
        }
        this.emit('message:reaction', { messageId: msgId, emoji, action, userId });
      })
    );

    // Ã¢â€â‚¬Ã¢â€â‚¬ Single-message deletion Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    this.unsubscribers.push(
      syncEngine.on('dm:message_deleted', async (data: { messageId?: string; scope?: 'me' | 'everyone'; userId?: string }) => {
        const messageId = data?.messageId;
        if (!messageId) return;
        if (data.scope === 'me' && data.userId && data.userId !== this.currentUserId) return;
        await sqliteService.deleteDirectMessage(messageId);
        this.emit('message:deleted', { messageId, scope: data.scope || 'everyone' });
        this.emit('conversation:list');
      })
    );

    // Ã¢â€â‚¬Ã¢â€â‚¬ Read receipts (friend read my messages) Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    this.unsubscribers.push(
      syncEngine.on('dm:read', async (data: { readBy: string; readAt: string }) => {
        if (this.currentUserId) {
          // Mark MY messages TO this friend as 'read' (status promotion)
          await sqliteService.markMyMessagesReadBy(this.currentUserId, data.readBy);
        }
        this.emit('message:status', { type: 'read', friendId: data.readBy });
      })
    );

    // Ã¢â€â‚¬Ã¢â€â‚¬ Delivery confirmations Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    this.unsubscribers.push(
      syncEngine.on('dm:delivered', async (data: { messageIds: string[]; deliveredAt: string }) => {
        for (const id of data.messageIds) {
          await sqliteService.promoteMessageStatus(id, 'delivered', 1);
        }
        this.emit('message:status', { type: 'delivered', messageIds: data.messageIds });
      })
    );

    // Ã¢â€â‚¬Ã¢â€â‚¬ User online/offline Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    this.unsubscribers.push(
      syncEngine.on('user:status', (data: { userId: string; isOnline: boolean }) => {
        sqliteService.updateConversationOnline(data.userId, data.isOnline).catch((err) => {
          console.warn('[MsgService] updateConversationOnline failed:', err);
        });
        this.emit('presence:changed', data);
      })
    );

    // Ã¢â€â‚¬Ã¢â€â‚¬ Bulk online users Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    this.unsubscribers.push(
      syncEngine.on('users:online', (userIds: string[]) => {
        this.emit('presence:bulk', userIds);
      })
    );

    this.unsubscribers.push(
      syncEngine.on('socket:disconnected', () => {
        sqliteService.setConversationsOffline().catch((error) => {
          console.warn('[MsgService] Failed to clear cached presence:', error);
        });
        this.emit('presence:bulk', []);
      })
    );

    // Ã¢â€â‚¬Ã¢â€â‚¬ Friend request received Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    this.unsubscribers.push(
      syncEngine.on('friend:request', async (data: { request: any; requester: any; message?: string }) => {
        console.log('[MsgService] Socket event: friend:request received', data);
        const requesterId = data.requester?._id || data.requester?.id;
        const username = data.requester?.username || 'User';
        const requestId = data.request?._id || data.request?.id;
        const messageContent = data.message || 'Sent you a message request';

        await this.ensureConversation(
          requesterId, username, null, messageContent, Date.now(),
          true, 'pending_received', requestId,
        );

        this.friendshipCache.set(requesterId, { isFriend: false, requestId, requestStatus: 'pending_received' });
        this.emit('message_request', { friendId: requesterId, username, requestId, message: messageContent });
        this.emit('conversation:list');
      })
    );

    // Ã¢â€â‚¬Ã¢â€â‚¬ Friend request sent confirmation Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    this.unsubscribers.push(
      syncEngine.on('friend:request_sent', async (data: { request: any; recipientId: string; recipientUsername: string }) => {
        console.log('[MsgService] Socket event: friend:request_sent received', data);
        const recipientId = data.recipientId;
        const requestId = data.request?._id || data.request?.id;

        this.friendshipCache.set(recipientId, { isFriend: false, requestId, requestStatus: 'pending_sent' });
        await this.ensureConversation(
          recipientId, data.recipientUsername, null,
          'Waiting for acceptance...', Date.now(),
          false, 'pending_sent', requestId,
        );

        this.emit('conversation:list');
      })
    );

    // Ã¢â€â‚¬Ã¢â€â‚¬ Friend request accepted Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    this.unsubscribers.push(
      syncEngine.on('friend:accepted', async (data: { friend: any }) => {
        const friendId = data.friend?._id || data.friend?.id;
        const username = data.friend?.username || 'User';
        if (!friendId) return;

        this.friendshipCache.set(friendId, { isFriend: true, requestStatus: 'accepted' });
        await sqliteService.updateConversationRequestStatus(friendId, 'none');

        // Flush any queued messages for this friend
        this.flushQueueForFriend(friendId).catch((err) => {
          console.warn('[MsgService] flushQueueForFriend failed:', err);
        });
        this.emit('request_accepted', friendId);
        this.emit('conversation:list');
      })
    );

    // Ã¢â€â‚¬Ã¢â€â‚¬ Friend removed (someone unfriended us) Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    this.unsubscribers.push(
      syncEngine.on('friend:removed', async (data: { friendId: string; removedBy?: string }) => {
        const { friendId } = data;
        const removedBy = data.removedBy; // Who initiated the removal
        
        console.log('[MsgService] friend:removed event:', { friendId, removedBy, currentUserId: this.currentUserId });

        this.friendshipCache.delete(friendId);

        // Determine if I initiated the removal by comparing removedBy with currentUserId
        // If removedBy equals my ID, I was the one who removed them
        const iInitiated = removedBy === this.currentUserId;
        console.log('[MsgService] friend:removed - iInitiated:', iInitiated);

        if (iInitiated) {
          // I removed them - clear my local history (WhatsApp style: initiator loses history)
          console.log('[MsgService] Deleting my messages (I initiated removal)');
          // Track that I deleted this friend so sync doesn't re-create
          this.deletedByMe.add(friendId);
          await sqliteService.deleteConversationMessages(this.currentUserId!, friendId);
          await sqliteService.deleteConversation(friendId);
        } else {
          // They removed me - keep history but mark as 'removed'
          console.log('[MsgService] Keeping messages, marking as removed (they removed me)');
          const convs = await sqliteService.getConversations();
          const conv = convs.find(c => c.friend_id === friendId);
          if (conv) {
            await this.ensureConversation(
              friendId, conv.username, conv.avatar,
              conv.last_message || 'This conversation is no longer available', 
              conv.last_message_at || Date.now(), 
              false, 'removed', null,
            );
          }
        }

        // Notify UI
        this.emit('friend_removed', { friendId, initiatedByMe: iInitiated });
        this.emit('conversation:list');
      })
    );
  }

  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
  // Conversation Persistence
  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â

  private async ensureConversation(
    friendId: string,
    username: string,
    avatar: string | null,
    lastMessage: string,
    timestamp: number,
    incrementUnread: boolean,
    requestStatus?: string,
    requestId?: string | null,
  ): Promise<void> {
    const existing = await sqliteService.getConversationByFriendId(friendId);

    const finalStatus = requestStatus !== undefined
      ? requestStatus
      : (existing?.request_status || 'none');

    if (existing) {
      const updatedConv: LocalConversation = {
        ...existing,
        username: username || existing.username,
        avatar: avatar || existing.avatar,
        last_message: lastMessage,
        last_message_at: timestamp,
        unread_count: incrementUnread ? existing.unread_count + 1 : existing.unread_count,
        updated_at: timestamp,
        request_status: finalStatus,
        request_id: requestId !== undefined ? (requestId ?? null) : existing.request_id,
      };
      await sqliteService.saveConversation(updatedConv);
      return;
    }

    // Create new conversation
    const newConv: LocalConversation = {
      friend_id: friendId,
      username,
      avatar,
      last_message: lastMessage,
      last_message_at: timestamp,
      unread_count: incrementUnread ? 1 : 0,
      is_online: 0,
      updated_at: timestamp,
      request_status: finalStatus,
      request_id: requestId || null,
      is_pinned: 0,
      is_muted: 0,
    };
    await sqliteService.saveConversation(newConv);
  }

  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
  // Friendship
  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â

  private async loadFriendshipCache(): Promise<void> {
    try {
      const friends = await this.getFriends();
      for (const f of friends) {
        this.friendshipCache.set(f.id, {
          isFriend: f.requestStatus === 'accepted' || f.isFriend === true,
          requestId: f.requestId || undefined,
          requestStatus: f.requestStatus || 'accepted',
        });
      }
    } catch {}
  }

  async checkFriendship(friendId: string, forceRefresh = false): Promise<{ isFriend: boolean; requestStatus: string; requestId?: string }> {
    // Check cache first (fast path)
    const cached = this.friendshipCache.get(friendId);
    if (cached && !forceRefresh) return cached;

    // Fall back to server
    try {
      const friends = await this.getFriends();
      const friend = friends.find(f => f.id === friendId);
      if (friend && (friend.isFriend || friend.requestStatus === 'accepted')) {
        const result = { isFriend: true, requestStatus: 'accepted' as string };
        this.friendshipCache.set(friendId, result);
        return result;
      }

      // Check pending requests
      const [sentRes, receivedRes] = await Promise.all([
        api.get('/friends/requests/sent').catch(() => ({ data: { requests: [] } })),
        api.get('/friends/requests').catch(() => ({ data: { requests: [] } })),
      ]);

      const sent = (sentRes.data.requests || []).find((r: any) => (r.recipientId || r.toUserId) === friendId);
      if (sent) {
        const result = { isFriend: false, requestStatus: 'pending_sent', requestId: sent._id || sent.id };
        this.friendshipCache.set(friendId, result);
        return result;
      }

      const received = (receivedRes.data.requests || []).find((r: any) => {
        const reqId = r.requester?._id || r.requester?.id || r.fromUserId;
        return reqId === friendId;
      });
      if (received) {
        const result = { isFriend: false, requestStatus: 'pending_received', requestId: received._id || received.id };
        this.friendshipCache.set(friendId, result);
        return result;
      }

      const result = { isFriend: false, requestStatus: 'none' as string };
      this.friendshipCache.set(friendId, result);
      return result;
    } catch {
      return { isFriend: false, requestStatus: 'none' };
    }
  }

  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
  // Send Message Ã¢â‚¬â€ Offline-First + WhatsApp-style Requests
  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â

  async sendMessage(
    friendId: string,
    content: string,
    friendUsername: string,
    friendAvatar: string | null,
    replyTo?: { id: string; text: string; mediaType?: 'image' | 'file'; mediaName?: string },
    attachment?: {
      mediaUrl: string;
      mediaType: 'image' | 'file';
      mediaName?: string;
      mediaSize?: number;
    },
    /** Source message to forward. The server copies its body, media and label. */
    forwardId?: string,
  ): Promise<LocalDirectMessage> {
    if (!this.currentUserId) throw new Error('MessageService not initialized');
if (this.blockedUsers.has(friendId)) throw new Error('You cannot message a blocked user');

  // An attachment may stand in for text, so only reject when all three are empty.
  // A forward also legitimately sends empty text: the server copies the body and
  // media from the source message. Without the forwardId exemption every forward to
  // a DM failed here, before the request was ever made.
  const text = (content || '').trim();
  if (!text && !attachment && !forwardId) {
    throw new Error('Message content cannot be empty');
  }

    const localId = `local_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    const now = Date.now();

    // 1. Write to SQLite IMMEDIATELY (optimistic)
    const localMsg: LocalDirectMessage = {
      id: localId,
      local_id: localId,
      from_user_id: this.currentUserId,
      to_user_id: friendId,
      content: text,
      status: 'sending',
      reply_to_id: replyTo?.id || null,
      reply_to_text: replyTo?.text || null,
      // Carried locally too, so the quote reads "Photo" immediately rather than
      // only after the server copy comes back.
      reply_to_media_type: replyTo?.mediaType || null,
      reply_to_media_name: replyTo?.mediaName || null,
      media_url: attachment?.mediaUrl || null,
      media_type: attachment?.mediaType || null,
      media_name: attachment?.mediaName || null,
      media_size: attachment?.mediaSize ?? null,
      created_at: now,
      synced: 0,
    };

    await sqliteService.saveDirectMessage(localMsg);

    // 2. Check friendship and set conversation status
    const friendship = await this.checkFriendship(friendId);
    const isPending = !friendship.isFriend && friendship.requestStatus !== 'accepted';

    // A forward has no local text, so the preview would otherwise read as empty
    // until the server copy arrives. "Forwarded" matches what the recipient sees.
    const previewText = text || (forwardId ? 'Forwarded message' : 'Sent a photo');

    await this.ensureConversation(
      friendId, friendUsername, friendAvatar, previewText, now, false,
      isPending ? 'pending_sent' : undefined,
    );

    // 3. Notify UI immediately
    this.emit('message:new', localMsg);
    this.emit('conversation:list');

    // 4. Send to server in background (don't block UI)
    this.sendToServer(localMsg, friendId, text, replyTo, attachment, forwardId).catch((err) => {
      console.warn('[MsgService] sendToServer failed:', err);
    });

    return localMsg;
  }

  private async sendToServer(
    localMsg: LocalDirectMessage,
    friendId: string,
    content: string,
    replyTo?: { id: string; text: string; mediaType?: 'image' | 'file'; mediaName?: string },
    attachment?: {
      mediaUrl: string;
      mediaType: 'image' | 'file';
      mediaName?: string;
      mediaSize?: number;
    },
    // Carried through offline retries: without it a queued forward would resend
    // as an empty message once the connection came back.
    forwardId?: string,
  ): Promise<void> {
    try {
      const response = await api.post(`/direct-messages/${friendId}`, {
        message: content,
        replyTo: replyTo?.id || undefined,
        // Forwarding: only the source id is sent. The server copies the body and
        // media and decides the "Forwarded" label, so it cannot be forged.
        ...(forwardId ? { forwardId } : {}),
        ...(attachment && {
          mediaUrl: attachment.mediaUrl,
          mediaType: attachment.mediaType,
          ...(attachment.mediaName ? { mediaName: attachment.mediaName } : {}),
          ...(typeof attachment.mediaSize === 'number' ? { mediaSize: attachment.mediaSize } : {}),
        }),
      }, { skipOfflineQueue: true } as any);

      if (response.data.success) {
        const srv = response.data.message;
        const serverId = srv.id || srv._id;
        await sqliteService.updateMessageId(localMsg.local_id, serverId, {
          content: srv.content ?? srv.message,
          mediaUrl: srv.mediaUrl,
          mediaType: srv.mediaType,
          mediaName: srv.mediaName,
          mediaSize: srv.mediaSize,
          forwarded: srv.forwarded === true,
          forwardCount: srv.forwardCount,
        });
        this.emit('message:status', {
          type: 'synced',
          localId: localMsg.local_id,
          serverId,
          serverMessage: {
            content: srv.content ?? srv.message,
            mediaUrl: srv.mediaUrl,
            mediaType: srv.mediaType,
            mediaName: srv.mediaName,
            mediaSize: srv.mediaSize,
            forwarded: srv.forwarded === true,
            forwardCount: srv.forwardCount,
          },
        });
        const deleteScope = this.pendingMessageDeletions.get(localMsg.local_id);
        if (deleteScope) {
          this.pendingMessageDeletions.delete(localMsg.local_id);
          void this.syncDirectMessageDeletion(serverId, deleteScope);
        }
      }
    } catch (error: any) {
      if (error?.isOffline) return;
      const status = error?.response?.status;
      const code = error?.response?.data?.code;

      if (status === 403 && code === 'PENDING_LIMIT') {
        await sqliteService.promoteMessageStatus(localMsg.local_id, 'failed');
        this.emit('pending_limit_reached', { friendId });
        this.emit('message:status', { type: 'failed', localId: localMsg.local_id });
        return;
      }

      if (status === 403 && code === 'WAITING_FOR_YOU_TO_ACCEPT') {
        await sqliteService.promoteMessageStatus(localMsg.local_id, 'failed');
        this.emit('request_required_before_reply', { friendId });
        this.emit('message:status', { type: 'failed', localId: localMsg.local_id });
        return;
      }

      await sqliteService.promoteMessageStatus(localMsg.local_id, 'failed');
      this.emit('message:status', { type: 'failed', localId: localMsg.local_id });
    }
  }

  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
  // Retry Failed Message
  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â

  async retryMessage(
    localId: string,
    friendId: string,
    content: string,
    replyToId?: string | null,
    // Read back from the local row so a retried attachment is not silently
    // resent as a bare text message.
    attachment?: {
      mediaUrl: string;
      mediaType: 'image' | 'file';
      mediaName?: string;
      mediaSize?: number;
    },
  ): Promise<void> {
    if (this.blockedUsers.has(friendId)) {
      await sqliteService.promoteMessageStatus(localId, 'failed');
      throw new Error('You cannot message a blocked user');
    }
    await sqliteService.updateMessageStatus(localId, 'sending');
    this.emit('message:status', { type: 'retry', localId });

    try {
      const response = await api.post(`/direct-messages/${friendId}`, {
        message: content,
        replyTo: replyToId || undefined,
        ...(attachment && {
          mediaUrl: attachment.mediaUrl,
          mediaType: attachment.mediaType,
          ...(attachment.mediaName ? { mediaName: attachment.mediaName } : {}),
          ...(typeof attachment.mediaSize === 'number' ? { mediaSize: attachment.mediaSize } : {}),
        }),
      }, { skipOfflineQueue: true } as any);

      if (response.data.success) {
        const srv = response.data.message;
        const serverId = srv.id || srv._id;
        await sqliteService.updateMessageId(localId, serverId);
        this.emit('message:status', { type: 'synced', localId, serverId });
      }
    } catch (error: any) {
      if (error?.isOffline) return;
      await sqliteService.promoteMessageStatus(localId, 'failed');
      this.emit('message:status', { type: 'failed', localId });
    }
  }

  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
  // Get Messages Ã¢â‚¬â€ Cache-first, Background Delta Sync
  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â

  async getMessages(friendId: string, before?: number, opts?: { skipSync?: boolean }): Promise<LocalDirectMessage[]> {
    if (!this.currentUserId) return [];
    if (this.blockedUsers.has(friendId)) return [];

    // Skip if we've deleted this friend - don't fetch from server
    if (this.deletedByMe.has(friendId)) {
      console.log('[MsgService] Skipping message fetch for deleted friend:', friendId);
      return [];
    }

    // ALWAYS read from SQLite first Ã¢â‚¬â€ never block on network
    const cached = await sqliteService.getDirectMessages(this.currentUserId, friendId, 50, before);

    // Background delta sync only when not paginating and not explicitly skipped
    if (!before && !opts?.skipSync) {
      this.fetchAndMergeMessages(friendId).catch((err) => {
        console.warn('[MsgService] fetchAndMergeMessages failed:', err);
      });
    }

    return cached;
  }

  private async fetchAndMergeMessages(friendId: string): Promise<void> {
    // Dedup concurrent fetches for the same friend
    if (this.fetchMessagesPromises.has(friendId)) {
      return this.fetchMessagesPromises.get(friendId);
    }

    const promise = (async () => {
      try {
        // Find newest synced server message ID for delta cursor
        let lastId: string | undefined;
        if (this.currentUserId) {
          const localMessages = await sqliteService.getDirectMessages(this.currentUserId, friendId, 20);
          const lastServerMsg = [...localMessages]
            .reverse()
            .find(m => m.synced === 1 && !!m.id && !String(m.id).startsWith('local_'));
          if (lastServerMsg?.id) lastId = lastServerMsg.id;
        }

        const response = await api.get(`/direct-messages/${friendId}`, {
          params: lastId ? { last_id: lastId } : undefined,
        });

        if (response.data.success && response.data.messages) {
          let hasNewMessages = false;

          // Fetch local messages ONCE before the loop and index by id for O(1) lookups.
          // This eliminates the N+1 query pattern (previously one full fetch per server message).
          const existingLocalMessages = this.currentUserId
            ? await sqliteService.getDirectMessages(this.currentUserId, friendId, 500)
            : [];
          const existingById = new Map<string, LocalDirectMessage>(
            existingLocalMessages.map(m => [m.id, m])
          );

          for (const msg of response.data.messages) {
            const fromId = msg.sender?._id || msg.fromUserId;
            const toId = msg.recipient?._id || msg.toUserId;

            // Determine status with promotion: if server says 'sent' but we already have 'read', keep 'read'
            const serverStatus: string = msg.isRead ? 'read' : 'sent';

            const localMsg: LocalDirectMessage = {
              id: msg.id || msg._id,
              local_id: msg.id || msg._id,
              from_user_id: fromId,
              to_user_id: toId,
              content: msg.content || msg.message,
              status: serverStatus as any,
              reply_to_id: msg.replyToId || msg.replyTo?._id || null,
              reply_to_text: msg.replyToText || msg.replyTo?.message || null,
reply_to_media_type: msg.replyToMediaType || null,
              reply_to_media_name: msg.replyToMediaName || null,
              media_url: msg.mediaUrl || null,
              media_type: msg.mediaType || null,
              media_name: msg.mediaName || null,
              media_size: typeof msg.mediaSize === 'number' ? msg.mediaSize : null,
              // Both flags must be persisted here as well as on the socket path.
              // This history path only had media fields, so a forwarded message lost
              // its label the moment the chat was reopened.
              forwarded: msg.forwarded === true ? 1 : 0,
              forward_count: typeof msg.forwardCount === 'number' ? msg.forwardCount : 0,
              created_at: new Date(msg.createdAt).getTime(),
              synced: 1,
            };
            const serverReactions = Array.isArray(msg.reactions) ? msg.reactions : [];
            await sqliteService.replaceReactions(
              localMsg.id,
              serverReactions.filter((reaction: any) => reaction?.emoji && reaction?.userId)
            );

            // saveDirectMessage uses INSERT OR REPLACE Ã¢â‚¬â€ but we need promotion semantics.
            // Check if the message already exists locally with a higher status (O(1) Map lookup).
            const existing = existingById.get(localMsg.id) || existingLocalMessages.find(existingMessage =>
              existingMessage.from_user_id === localMsg.from_user_id &&
              existingMessage.to_user_id === localMsg.to_user_id &&
              existingMessage.content === localMsg.content &&
              Math.abs(existingMessage.created_at - localMsg.created_at) < 5000
            );
            if (existing) {
              if (existing.id !== localMsg.id && existing.local_id.startsWith('local_')) {
                await sqliteService.updateMessageId(existing.local_id, localMsg.id);
              }
              // Only update if the new status is a promotion
              if (shouldPromote(existing.status, localMsg.status)) {
                await sqliteService.promoteMessageStatus(localMsg.id, localMsg.status, 1);
              }
              // Skip saving the full message (would overwrite other fields)
              continue;
            }

            await sqliteService.saveDirectMessage(localMsg);
            hasNewMessages = true;
          }

          // Reactions are synchronized alongside existing messages, so a delta
          // can change message metadata without adding a new message row.
          if (hasNewMessages || response.data.messages.length > 0) {
            this.emit('messages_synced', friendId);
          }

          const undeliveredIds = response.data.messages
            .filter((message: any) =>
              (message.toUserId || message.recipient?._id) === this.currentUserId &&
              !message.deliveredAt &&
              !message.isRead
            )
            .map((message: any) => message.id || message._id)
            .filter((id: unknown): id is string => typeof id === 'string' && id.length > 0);
          if (undeliveredIds.length > 0) {
            void api.post('/direct-messages/delivered', { messageIds: undeliveredIds })
              .catch(error => console.warn('[MsgService] Failed to acknowledge synced DM delivery:', error));
          }
        }
      } catch (err: any) {
        if (err.response?.status !== 403) {
          console.log('[MsgService] fetchAndMerge error:', err.message);
        }
      }
    })();

    this.fetchMessagesPromises.set(friendId, promise);
    try {
      await promise;
    } finally {
      this.fetchMessagesPromises.delete(friendId);
    }
  }

  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
  // Conversations Ã¢â‚¬â€ SQLite-first, Background Server Sync
  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â

  async getConversations(): Promise<LocalConversation[]> {
    // SQLite is the single source of truth
    const cached = await sqliteService.getConversations();
    console.log('[MsgService] getConversations: returning', cached.length, 'cached conversations');

    // Background sync from server (debounced)
    this.fetchAndMergeConversationsDebounced();

    return cached;
  }

  private fetchAndMergeConversationsDebounced(): void {
    const now = Date.now();
    if (now - this.lastConversationsFetch < this.CONVERSATIONS_FETCH_COOLDOWN) {
      console.log('[MsgService] Debouncing conversation fetch, cooldown active');
      return;
    }
    this.lastConversationsFetch = now;
    console.log('[MsgService] Starting conversation fetch...');
    this.fetchAndMergeConversations().catch((err) => {
      console.warn('[MsgService] fetchAndMergeConversations failed:', err);
    });
  }

  async fetchAndMergeConversations(): Promise<void> {
    if (this.conversationsFetchPromise) return this.conversationsFetchPromise;

    this.conversationsFetchPromise = (async () => {
      try {
        console.log('[MsgService] Fetching conversations from server...');
        const response = await api.get('/direct-messages/conversations');
        console.log('[MsgService] Conversations response:', response.data);
        
        if (response.data.success && response.data.conversations) {
          const seenFriendIds = new Set<string>();

          // Fetch all local conversations ONCE upfront so we can look up existing
          // entries by friend_id without re-querying inside the loop (was 2 full
          // fetches per sync: one inside the loop, one for the cleanup pass).
          const allLocalConvs = await sqliteService.getConversations();
          const localConvMap = new Map<string, LocalConversation>(
            allLocalConvs.map(c => [c.friend_id, c])
          );

          for (const conv of response.data.conversations as any[]) {
            const friendId = conv.friend?.id || conv.friend?._id;
            if (!friendId || seenFriendIds.has(friendId)) continue;

            // Skip if I deleted this friend - don't re-create conversation
            if (this.deletedByMe.has(friendId)) {
              console.log('[MsgService] Skipping sync for deleted friend:', friendId);
              seenFriendIds.add(friendId);
              continue;
            }

            seenFriendIds.add(friendId);

            // O(1) lookup instead of a second getConversations() call
            const existing = localConvMap.get(friendId);

            const localConv: LocalConversation = {
              friend_id: friendId,
              username: conv.friend.username,
              avatar: conv.friend.avatar || null,
              last_message: conv.lastMessage?.content || conv.lastMessage?.message || '',
              last_message_at: conv.lastMessage ? new Date(conv.lastMessage.createdAt).getTime() : 0,
              unread_count: conv.unreadCount || 0,
              is_online: existing?.is_online || 0, // Preserve local presence data
              updated_at: Date.now(),
              request_status: conv.requestStatus || existing?.request_status || 'none',
              request_id: conv.requestId || existing?.request_id || null,
              is_pinned: conv.isPinned ? 1 : 0,
              is_muted: conv.isMuted ? 1 : 0,
            };
            await sqliteService.saveConversation(localConv);
            if (conv.requestMessage && localConv.request_id) {
              const requestMessageId = `request_${localConv.request_id}`;
              const requestFromId = localConv.request_status === 'pending_sent'
                ? this.currentUserId
                : friendId;
              const requestToId = localConv.request_status === 'pending_sent'
                ? friendId
                : this.currentUserId;
              if (requestFromId && requestToId) {
                await sqliteService.saveDirectMessage({
                  id: requestMessageId,
                  local_id: requestMessageId,
                  from_user_id: requestFromId,
                  to_user_id: requestToId,
                  content: conv.requestMessage,
                  status: 'sent',
                  reply_to_id: null,
                  reply_to_text: null,
                  created_at: new Date(conv.createdAt || Date.now()).getTime(),
                  synced: 1,
                });
              }
            }
            this.friendshipCache.set(friendId, {
              isFriend: localConv.request_status === 'none' || localConv.request_status === 'accepted',
              requestStatus: localConv.request_status === 'accepted' ? 'accepted' : localConv.request_status,
              requestId: localConv.request_id || undefined,
            });
          }

          // Clean up stale pending conversations not in server response.
          // Reuse the already-fetched local list Ã¢â‚¬â€ no second DB call needed.
          const freshFriendIds = seenFriendIds;
          for (const oldConv of allLocalConvs) {
            if (!freshFriendIds.has(oldConv.friend_id)) {
              if (oldConv.request_status?.startsWith('pending_')) {
                await sqliteService.deleteConversation(oldConv.friend_id);
              }
            }
          }

          console.log('[MsgService] Conversations synced, count:', seenFriendIds.size);
          this.emit('conversation:list');
        } else {
          console.log('[MsgService] No conversations in server response or success=false');
        }
      } catch (err: any) {
        console.error('[MsgService] fetchAndMergeConversations failed:', err?.message || err);
      }
    })();

    try {
      await this.conversationsFetchPromise;
    } finally {
      this.conversationsFetchPromise = null;
    }
  }

  async updateConversationPreferences(friendId: string, preferences: { pinned?: boolean; muted?: boolean }): Promise<void> {
    await sqliteService.updateConversationPreferences(friendId, {
      isPinned: preferences.pinned,
      isMuted: preferences.muted,
    });
    this.emit('conversation:list');

    try {
      const response = await api.put(`/direct-messages/conversations/${friendId}/preferences`, preferences);
      if (!response.data?.success) throw new Error(response.data?.message || 'Could not save conversation preference');

      await sqliteService.updateConversationPreferences(friendId, {
        isPinned: response.data.preference.pinned,
        isMuted: response.data.preference.muted,
      });
      this.emit('conversation:list');
    } catch (error) {
      console.warn('[MsgService] updateConversationPreferences failed:', error);
      await this.fetchAndMergeConversations();
      throw error;
    }
  }

  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
  // Mark as Read Ã¢â‚¬â€ Batched, Idempotent, Permanent
  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â

  async markAsRead(friendId: string): Promise<void> {
    // Check if there are actually unread messages
    const convs = await sqliteService.getConversations();
    const conv = convs.find(c => c.friend_id === friendId);

    // If no conversation or already 0 unread, skip entirely
    if (!conv || conv.unread_count === 0) return;

    // Clear unread in SQLite immediately (permanent)
    await sqliteService.clearConversationUnread(friendId);

    // Mark all messages from friend as read locally (permanent Ã¢â‚¬â€ never downgraded)
    if (this.currentUserId) {
      await sqliteService.markMessagesReadFrom(friendId, this.currentUserId);
    }

    this.emit('conversation:list');

    // Batch the server-side read receipt
    this.readReceiptBatch.add(friendId);
    if (this.readReceiptTimeout) clearTimeout(this.readReceiptTimeout);
    this.readReceiptTimeout = setTimeout(() => {
      this.flushReadReceipts();
    }, 2000);
  }

  private async flushReadReceipts(): Promise<void> {
    const batch = Array.from(this.readReceiptBatch);
    this.readReceiptBatch.clear();
    if (batch.length === 0) return;

    await Promise.allSettled(
      batch.map(friendId =>
        api.put(`/direct-messages/read/${friendId}`).catch((err) => {
          console.warn('[MsgService] flushReadReceipts failed for', friendId, err);
        })
      )
    );
  }

  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
  // Friend Request Actions
  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â

  async sendFriendRequest(recipientId: string, content?: string): Promise<{ success: boolean; requestId?: string; error?: string }> {
    if (this.blockedUsers.has(recipientId)) return { success: false, error: 'This user is blocked' };
    try {
      const response = await api.post('/friends/request', { recipientId, message: content });
      if (response.data.success) {
        const requestId = response.data.friendRequest?._id || response.data.friendRequest?.id;
        this.friendshipCache.set(recipientId, { isFriend: false, requestId, requestStatus: 'pending_sent' });
        // Clear from deleted list so sync will work properly
        this.deletedByMe.delete(recipientId);
        
        const requestText = content?.trim();
        if (requestText && this.currentUserId && requestId) {
          await sqliteService.saveDirectMessage({
            id: `request_${requestId}`,
            local_id: `request_${requestId}`,
            from_user_id: this.currentUserId,
            to_user_id: recipientId,
            content: requestText,
            status: 'sent',
            reply_to_id: null,
            reply_to_text: null,
            created_at: Date.now(),
            synced: 1,
          });
        }
        // Create local conversation immediately (pending_sent status)
        await this.ensureConversation(
          recipientId, 
          'User', // Will be updated when server responds
          null, 
          'Waiting for acceptance...', 
          Date.now(), 
          false, 
          'pending_sent', 
          requestId
        );
        this.emit('conversation:list');
        
        return { success: true, requestId };
      }
      return { success: false, error: response.data.message };
    } catch (error: any) {
      const msg = error.response?.data?.message || 'Failed to send request';
      if (msg.includes('Already friends')) {
        this.friendshipCache.set(recipientId, { isFriend: true, requestStatus: 'accepted' });
        // Create conversation as accepted
        await this.ensureConversation(
          recipientId, 
          'User', 
          null, 
          '', 
          Date.now(), 
          false, 
          'accepted'
        );
        this.emit('conversation:list');
        return { success: true };
      }
      if (msg.includes('already sent') || msg.includes('already exists')) {
        return { success: true };
      }
      return { success: false, error: msg };
    }
  }

  async acceptRequest(requestId: string, friendId: string): Promise<boolean> {
    try {
      const res = await api.put(`/friends/accept/${requestId}`);
      if (res.data.success) {
        this.friendshipCache.set(friendId, { isFriend: true, requestStatus: 'accepted' });
        await sqliteService.updateConversationRequestStatus(friendId, 'none');
        this.emit('conversation:list');
        return true;
      }
      return false;
    } catch { return false; }
  }

  async declineRequest(requestId: string, friendId: string): Promise<boolean> {
    try {
      const res = await api.put(`/friends/reject/${requestId}`);
      if (res.data.success) {
        this.friendshipCache.delete(friendId);
        await sqliteService.deleteConversation(friendId);
        if (this.currentUserId) {
          await sqliteService.deleteConversationMessages(this.currentUserId, friendId);
        }
        this.emit('conversation:list');
        return true;
      }
      return false;
    } catch { return false; }
  }

  async blockUser(friendId: string): Promise<boolean> {
    const user = (await sqliteService.getConversations()).find(c => c.friend_id === friendId);
    try {
      const response = await api.post('/blocks', { userId: friendId });
      if (!response.data.success) return false;
      this.blockedUsers.add(friendId);
      await sqliteService.saveBlockedUser({ user_id: friendId, username: user?.username || 'User', avatar: user?.avatar || null, created_at: Date.now() });
    } catch (error) {
      console.warn('[MsgService] Block request failed:', error);
      return false;
    }
    const conv = user;
    if (conv?.request_id) {
      await this.declineRequest(conv.request_id, friendId);
    }
    await sqliteService.deleteConversation(friendId);
    if (this.currentUserId) {
      await sqliteService.deleteConversationMessages(this.currentUserId, friendId);
    }
    this.friendshipCache.delete(friendId);
    this.emit('conversation:list');
    return true;
  }

  async unblockUser(friendId: string): Promise<boolean> {
    if (!friendId) return false;
    try {
      const response = await api.delete(`/blocks/${friendId}`);
      if (response.data?.success !== true) return false;
      this.blockedUsers.delete(friendId);
      await sqliteService.removeBlockedUser(friendId);
      this.emit('conversation:list');
      return true;
    } catch (error) {
      console.warn('[MsgService] Unblock request failed:', error);
      return false;
    }
  }

  async getBlockedUsers(): Promise<any[]> {
    const local = await sqliteService.getBlockedUsers();
    try {
      const response = await api.get('/blocks');
      if (response.data.success) {
        const blocks = response.data.blocks || [];
        for (const block of blocks) {
          const user = block.user || block;
          if (user.id) {
            this.blockedUsers.add(user.id);
            await sqliteService.saveBlockedUser({ user_id: user.id, username: user.username || 'User', avatar: user.avatar || null, created_at: new Date(block.createdAt).getTime() });
          }
        }
        return blocks.map((block: any) => {
          const user = block.user || block;
          return { ...user, id: user.id || user._id || user.user_id };
        }).filter((user: any) => Boolean(user.id));
      }
    } catch (error) {
      console.warn('[MsgService] Fetch blocked users failed:', error);
    }
    return local.map(u => ({ id: u.user_id, username: u.username, avatar: u.avatar }));
  }

  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
  // Delete / Unfriend
  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â

  async deleteFriend(friendId: string): Promise<boolean> {
    try {
      await api.delete(`/friends/${friendId}`);
    } catch (err) {
      const status = (err as any)?.response?.status;
      if (status && status !== 404) {
        console.warn('[MsgService] Backend unfriend failed:', err);
      }
    }
    // Clear local data for this friend (initiator clears their side)
    await sqliteService.deleteConversation(friendId);
    if (this.currentUserId) {
      await sqliteService.deleteConversationMessages(this.currentUserId, friendId);
    }
    this.friendshipCache.delete(friendId);
    this.emit('conversation:list');
    this.emit('friend_removed', { friendId, initiatedByMe: true });
    return true;
  }

  async deleteConversation(friendId: string): Promise<void> {
    if (!this.currentUserId) return;
    await sqliteService.deleteConversationMessages(this.currentUserId, friendId);
    await sqliteService.deleteConversation(friendId);
    this.emit('conversation:list');

    try {
      await api.delete(`/direct-messages/${friendId}`);
    } catch {}
  }

  async clearConversationHistory(friendId: string): Promise<void> {
    if (!this.currentUserId) return;

    // Clear the server first so the next background sync cannot restore stale rows.
    await api.delete(`/direct-messages/${friendId}`);
    await sqliteService.deleteConversationMessages(this.currentUserId, friendId);

    const conversation = await sqliteService.getConversationByFriendId(friendId);
    if (conversation) {
      await sqliteService.saveConversation({
        ...conversation,
        last_message: '',
        last_message_at: Date.now(),
        unread_count: 0,
      });
    }
    this.emit('conversation:list');
  }

  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
  // Message Requests
  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â

  async getMessageRequests(): Promise<MessageRequest[]> {
    const convs = await sqliteService.getConversations();
    return convs
      .filter(c => c.request_status === 'pending_received')
      .map(c => ({
        id: c.request_id || c.friend_id,
        friendId: c.friend_id,
        username: c.username,
        avatar: c.avatar,
        lastMessage: c.last_message,
        createdAt: c.last_message_at,
      }));
  }

  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
  // Typing Indicator
  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â

  emitTyping(recipientId: string, isTyping: boolean): void {
    const now = Date.now();
    if (isTyping && now - this.lastTypingEmit < 3000) return;
    this.lastTypingEmit = now;

    if (this.typingTimeout) clearTimeout(this.typingTimeout);
    syncEngine.emit('dm:typing', { recipientId, isTyping });
    if (isTyping) {
      this.typingTimeout = setTimeout(() => {
        syncEngine.emit('dm:typing', { recipientId, isTyping: false });
      }, 4000);
    }
  }

  // Public method to notify conversation list updates
  notifyConversationUpdate(): void {
    this.emit('conversation:list');
  }

  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
  // Unread Count
  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â

  async getUnreadCount(): Promise<number> {
    return sqliteService.getUnreadTotal();
  }

  async getServerUnreadCount(): Promise<number> {
    try {
      const r = await api.get('/direct-messages/unread-count');
      return r.data.success ? r.data.unreadCount : 0;
    } catch { return 0; }
  }

  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
  // Presence
  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â

  requestOnlineSnapshot(): void {
    // Request fresh online users list via syncEngine
    console.log('[MsgService] requestOnlineSnapshot called');
    try {
      const sync = syncEngine as any;
      if (sync.refreshOnlineUsers) {
        console.log('[MsgService] Calling syncEngine.refreshOnlineUsers');
        sync.refreshOnlineUsers();
      } else {
        console.log('[MsgService] refreshOnlineUsers not found on syncEngine');
      }
    } catch (err) {
      console.warn('[MsgService] requestOnlineSnapshot failed:', err);
    }
  }

  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
  // Friends / Search
  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â

  async getFriends(): Promise<FriendUser[]> {
    try {
      const response = await api.get('/friends');
      if (response.data.success) {
        const raw = response.data.friends || response.data.data || [];
        return raw.map((f: any) => ({
          id: f._id || f.id,
          username: f.username,
          avatar: f.avatar || null,
          bio: f.bio || null,
          isFriend: true,
          requestStatus: 'accepted' as const,
        }));
      }
      return [];
    } catch { return []; }
  }

  async searchUsers(query: string): Promise<FriendUser[]> {
    if (!query.trim() || query.trim().length < 2) return [];
    try {
      const response = await api.get('/friends/search', { params: { query } });
      if (response.data.success) {
        const users = (response.data.users || []).map((u: any) => ({
          id: u._id || u.id,
          username: u.username,
          avatar: u.avatar || null,
        }));

        // Enrich with friendship status from cache
        return users.map((u: FriendUser) => {
          const cached = this.friendshipCache.get(u.id);
          return {
            ...u,
            isFriend: cached?.isFriend || false,
            requestStatus: cached?.requestStatus || 'none',
            requestId: cached?.requestId || null,
          };
        });
      }
      return [];
    } catch { return []; }
  }

  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
  // Friend Profile (for chat dropdown)
  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â

  async getFriendProfile(friendId: string): Promise<FriendProfile | null> {
    try {
      const response = await api.get(`/friends/${friendId}/profile`);
      if (response.data.success) {
        const profile = response.data.profile || response.data.user;
        if (profile) {
          return {
            ...profile,
            id: profile.id || profile._id,
            avatar: profile.avatar || null,
            coverImage: profile.coverImage || profile.cover || profile.banner || null,
            bio: profile.bio || null,
          } as FriendProfile;
        }
      }
      console.warn('[MsgService] Friend profile response did not include a profile:', response.data);
      return null;
    } catch (error) {
      console.warn('[MsgService] Friend profile request failed:', error);
      return null;
    }
  }

  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
  // Offline Queue Flush
  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â

  async flushQueue(): Promise<void> {
    const pending = await sqliteService.getUnsyncedMessages();
    if (pending.length === 0) return;

    const net = await NetInfo.fetch();
    if (!net.isConnected) return;

    for (const msg of pending) {
      const friendship = this.friendshipCache.get(msg.to_user_id);
      if (this.blockedUsers.has(msg.to_user_id) || !friendship?.isFriend) continue;

      try {
        const response = await api.post(`/direct-messages/${msg.to_user_id}`, {
          message: msg.content,
          replyTo: msg.reply_to_id || undefined,
        }, { skipOfflineQueue: true } as any);

        if (response.data.success) {
          const srv = response.data.message;
          const serverId = srv.id || srv._id;
          await sqliteService.updateMessageId(msg.local_id, serverId);
          this.emit('message:status', { type: 'synced', localId: msg.local_id, serverId });
        }
      } catch {
        if (!(await NetInfo.fetch()).isConnected) continue;
        await sqliteService.promoteMessageStatus(msg.local_id, 'failed');
      }
    }
    this.emit('conversation:list');
  }

  private async flushQueueForFriend(friendId: string): Promise<void> {
    const pending = await sqliteService.getUnsyncedMessages();
    const forFriend = pending.filter(m => m.to_user_id === friendId);
    if (this.blockedUsers.has(friendId)) return;
    if (forFriend.length === 0) return;

    for (const msg of forFriend) {
      try {
        const response = await api.post(`/direct-messages/${friendId}`, {
          message: msg.content,
          replyTo: msg.reply_to_id || undefined,
        }, { skipOfflineQueue: true } as any);

        if (response.data.success) {
          const srv = response.data.message;
          const serverId = srv.id || srv._id;
          await sqliteService.updateMessageId(msg.local_id, serverId);
          this.emit('message:status', { type: 'synced', localId: msg.local_id, serverId });
        }
      } catch {
        if (!(await NetInfo.fetch()).isConnected) continue;
        await sqliteService.promoteMessageStatus(msg.local_id, 'failed');
      }
    }
    this.emit('conversation:list');
  }

  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â
  // Message Reactions
  // Ã¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢ÂÃ¢â€¢Â

  async addMessageReaction(messageId: string, emoji: string, userId?: string): Promise<void> {
    const uid = userId || this.currentUserId || 'unknown';
    const existing = (await sqliteService.getReactions(messageId, uid)).find(reaction => reaction.userReacted);
    if (existing?.emoji === emoji) return;
    await sqliteService.addReaction(messageId, emoji, uid);
    if (existing) {
      this.emit('message:reaction', { messageId, emoji: existing.emoji, action: 'remove', userId: uid });
    }
    this.emit('message:reaction', { messageId, emoji, action: 'add', userId: uid });
    // Emit to socket for real-time visibility to others
    const recipientId = this.currentUserId
      ? await sqliteService.getDirectMessagePeer(messageId, this.currentUserId)
      : null;
    try { syncEngine.emit('dm:reaction', { messageId, emoji, action: 'add', userId: uid, recipientId }); } catch {}
  }

  async removeMessageReaction(messageId: string, emoji: string, userId?: string): Promise<void> {
    const uid = userId || this.currentUserId || 'unknown';
    await sqliteService.removeReaction(messageId, emoji, uid);
    this.emit('message:reaction', { messageId, emoji, action: 'remove', userId: uid });
    const recipientId = this.currentUserId
      ? await sqliteService.getDirectMessagePeer(messageId, this.currentUserId)
      : null;
    try { syncEngine.emit('dm:reaction', { messageId, emoji, action: 'remove', userId: uid, recipientId }); } catch {}
  }

  async getMessageReactions(messageId: string): Promise<{ emoji: string; count: number; userReacted: boolean }[]> {
    return sqliteService.getReactions(messageId, this.currentUserId || undefined);
  }

  /**
   * Remove a direct message from the current device immediately, then let the
   * shared durable API queue sync the selected deletion scope in the background.
   */
  async deleteMessage(message: LocalDirectMessage, scope: 'me' | 'everyone'): Promise<void> {
    const messageId = message.id || message.local_id;
    if (!messageId) return;

    await sqliteService.deleteDirectMessage(messageId);
    this.emit('message:deleted', { messageId, localId: message.local_id, scope });
    this.emit('conversation:list');

    if (messageId.startsWith('local_')) {
      // The send request may still be in flight. Once it receives a server ID,
      // send the pending delete immediately so recipients do not retain it.
      this.pendingMessageDeletions.set(message.local_id || messageId, scope);
      return;
    }

    void this.syncDirectMessageDeletion(messageId, scope);
  }

  private async syncDirectMessageDeletion(messageId: string, scope: 'me' | 'everyone'): Promise<void> {
    try {
      await api.delete(`/direct-messages/message/${messageId}`, { params: { scope } });
    } catch (error) {
      // Offline requests remain pending in the durable API queue. Reaching this
      // branch means the server definitively rejected the operation.
      console.warn('[MsgService] Direct-message deletion failed:', error);
      this.emit('message:delete_failed', { messageId, scope, error });
    }
  }
}

export default new MessageService();
