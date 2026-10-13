import { ThreadMessage } from './threadService';

const isWeb = typeof document !== 'undefined';
let SQLiteModule: any = null;
if (!isWeb) {
  SQLiteModule = require('expo-sqlite');
}

// ═══════════════════════════════════════════════════════════
// Types for DM tables
// ═══════════════════════════════════════════════════════════
export interface LocalDirectMessage {
  id: string;
  local_id: string;
  from_user_id: string;
  to_user_id: string;
  content: string;
  status: 'sending' | 'sent' | 'delivered' | 'read' | 'failed';
  reply_to_id: string | null;
  reply_to_text: string | null;
  /** Set when the quoted message was media, so the preview can say "Photo". */
  reply_to_media_type?: 'image' | 'file' | null;
  reply_to_media_name?: string | null;
  /**
   * Cloudinary URL of an attached photo or document, if the message has one.
   * Optional so every existing construction site and cached row still
   * satisfies the type; `null` simply means "no attachment".
   */
  media_url?: string | null;
  media_type?: 'image' | 'file' | null;
  media_name?: string | null;
  media_size?: number | null;
  /** Mirrors the server flag so restarts keep the "Forwarded" label. */
  forwarded?: number | null;
  /** Times the message was forwarded. Drives a "Forwarded many times" label. */
  forward_count?: number | null;
  created_at: number;
  synced: number;
}

export interface LocalConversation {
  friend_id: string;
  username: string;
  avatar: string | null;
  last_message: string;
  last_message_at: number;
  unread_count: number;
  is_online: number;
  updated_at: number;
  /** 'none' = already friends, 'pending_sent' = I sent request, 'pending_received' = they sent, 'accepted' */
  request_status: string;
  request_id: string | null;
  is_pinned: number;
  is_muted: number;
}

export interface LocalFriend {
  id: string;
  user_id: string;
  username: string;
  avatar: string | null;
  status: string;
  created_at: number;
}

export interface LocalBlockedUser {
  user_id: string;
  username: string;
  avatar: string | null;
  created_at: number;
}

class SQLiteService {
  private db: any = null;
  private initialized = false;
  private initializationPromise: Promise<void> | null = null;
  
  // In-memory storage for web platform when SQLite is unavailable
  private webConversations: LocalConversation[] = [];
  private webMessages: LocalDirectMessage[] = [];
  private webReactions = new Map<string, Array<{ emoji: string; userId: string }>>();
  private webBlockedUsers: LocalBlockedUser[] = [];

  async initialize(): Promise<void> {
    if (this.initialized) return;
    if (this.initializationPromise) return this.initializationPromise;
    this.initializationPromise = this.initializeInternal();
    try {
      await this.initializationPromise;
    } finally {
      this.initializationPromise = null;
    }
  }

  private async initializeInternal(): Promise<void> {
    if (isWeb) {
      console.log('ℹ️ SQLite skipped on web — using in-memory cache');
      this.initialized = true;
      return;
    }
    try {
      this.db = await SQLiteModule.openDatabaseAsync('krios.db');
      await this.createTables();
      this.initialized = true;
      console.log('✅ SQLite initialized');
    } catch (error) {
      console.error('❌ SQLite initialization failed:', error);
      this.db = null;
      // Fall back to in-memory storage on mobile if SQLite fails
      console.log('⚠️ Falling back to in-memory storage');
      this.initialized = true;
    }
  }

  // Check if using SQLite or in-memory
  private isUsingSQLite(): boolean {
    return !!this.db;
  }

  private async createTables(): Promise<void> {
    if (!this.db) return;

    // Existing tables
    await this.db.execAsync(`
      CREATE TABLE IF NOT EXISTS thread_messages (
        id TEXT PRIMARY KEY,
        task_id INTEGER NOT NULL,
        text TEXT NOT NULL,
        sender TEXT NOT NULL,
        timestamp INTEGER NOT NULL,
        metadata TEXT,
        synced INTEGER DEFAULT 0,
        created_at INTEGER DEFAULT (strftime('%s', 'now'))
      );
      CREATE INDEX IF NOT EXISTS idx_thread_messages_task_id ON thread_messages(task_id);
      CREATE INDEX IF NOT EXISTS idx_thread_messages_timestamp ON thread_messages(timestamp);
    `);

    // Personal tasks table
    await this.db.execAsync(`
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY NOT NULL,
        title TEXT NOT NULL,
        description TEXT DEFAULT '',
        task_type TEXT DEFAULT 'daily',
        room_id TEXT DEFAULT 'local',
        points INTEGER DEFAULT 10,
        is_active INTEGER DEFAULT 1,
        is_completed INTEGER DEFAULT 0,
        completed_at TEXT,
        due_date TEXT,
        days_of_week TEXT,
        all_day INTEGER DEFAULT 0,
        priority TEXT DEFAULT 'medium',
        bucket TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tasks_due_date ON tasks(due_date);
      CREATE INDEX IF NOT EXISTS idx_tasks_is_completed ON tasks(is_completed);
      CREATE INDEX IF NOT EXISTS idx_tasks_priority ON tasks(priority);
    `);
    for (const statement of [
      `ALTER TABLE tasks ADD COLUMN days_of_week TEXT`,
      `ALTER TABLE tasks ADD COLUMN all_day INTEGER DEFAULT 0`,
      `ALTER TABLE tasks ADD COLUMN completed_at TEXT`,
    ]) {
      try { await this.db.execAsync(statement); } catch { /* Existing installs already have the column. */ }
    }

    await this.db.execAsync(`
      CREATE TABLE IF NOT EXISTS sync_queue (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        action TEXT NOT NULL,
        data TEXT NOT NULL,
        created_at INTEGER DEFAULT (strftime('%s', 'now'))
      );
      CREATE INDEX IF NOT EXISTS idx_sync_queue_entity ON sync_queue(entity_type, entity_id);
    `);

    // ═══════════════════════════════════════════════════════════
    // NEW: Direct Messages tables
    // ═══════════════════════════════════════════════════════════

    await this.db.execAsync(`
      CREATE TABLE IF NOT EXISTS direct_messages (
        id TEXT PRIMARY KEY,
        local_id TEXT,
        from_user_id TEXT NOT NULL,
        to_user_id TEXT NOT NULL,
        content TEXT NOT NULL,
        status TEXT DEFAULT 'sending',
        reply_to_id TEXT,
        reply_to_text TEXT,
        media_url TEXT,
        media_type TEXT,
        media_name TEXT,
        media_size INTEGER,
        forwarded INTEGER DEFAULT 0,
        forward_count INTEGER DEFAULT 0,
        created_at INTEGER NOT NULL,
        synced INTEGER DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_dm_from ON direct_messages(from_user_id);
      CREATE INDEX IF NOT EXISTS idx_dm_to ON direct_messages(to_user_id);
      CREATE INDEX IF NOT EXISTS idx_dm_created ON direct_messages(created_at);
      CREATE INDEX IF NOT EXISTS idx_dm_synced ON direct_messages(synced);
      CREATE INDEX IF NOT EXISTS idx_dm_local_id ON direct_messages(local_id);
    `);

    // Existing installs already have direct_messages without the media columns;
    // CREATE TABLE IF NOT EXISTS cannot add them, so patch in place.
    for (const [column, ddl] of [
      ['media_url', 'ALTER TABLE direct_messages ADD COLUMN media_url TEXT'],
      ['media_type', 'ALTER TABLE direct_messages ADD COLUMN media_type TEXT'],
      ['media_name', 'ALTER TABLE direct_messages ADD COLUMN media_name TEXT'],
      ['media_size', 'ALTER TABLE direct_messages ADD COLUMN media_size INTEGER'],
      ['forwarded', 'ALTER TABLE direct_messages ADD COLUMN forwarded INTEGER DEFAULT 0'],
      ['forward_count', 'ALTER TABLE direct_messages ADD COLUMN forward_count INTEGER DEFAULT 0'],
    ] as const) {
      try { await this.db.execAsync(ddl); } catch { /* already present */ }
      void column;
    }

    await this.db.execAsync(`
      CREATE TABLE IF NOT EXISTS conversations (
        friend_id TEXT PRIMARY KEY,
        username TEXT,
        avatar TEXT,
        last_message TEXT,
        last_message_at INTEGER,
        unread_count INTEGER DEFAULT 0,
        is_online INTEGER DEFAULT 0,
        updated_at INTEGER,
        request_status TEXT DEFAULT 'none',
        request_id TEXT,
        is_pinned INTEGER DEFAULT 0,
        is_muted INTEGER DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_conversations_last_message_at ON conversations(last_message_at DESC);
      CREATE INDEX IF NOT EXISTS idx_conversations_updated_at ON conversations(updated_at DESC);
    `);

    // Add preference columns for databases created before pinning and muting existed.
    try { await this.db.execAsync('ALTER TABLE conversations ADD COLUMN is_pinned INTEGER DEFAULT 0'); } catch {}
    try { await this.db.execAsync('ALTER TABLE conversations ADD COLUMN is_muted INTEGER DEFAULT 0'); } catch {}

    await this.db.execAsync(`
      CREATE TABLE IF NOT EXISTS message_reactions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        message_id TEXT NOT NULL,
        emoji TEXT NOT NULL,
        user_id TEXT NOT NULL,
        count INTEGER DEFAULT 1,
        created_at INTEGER DEFAULT (strftime('%s', 'now')),
        UNIQUE(message_id, emoji, user_id)
      );
      CREATE INDEX IF NOT EXISTS idx_reactions_message ON message_reactions(message_id);
      CREATE INDEX IF NOT EXISTS idx_reactions_user ON message_reactions(user_id);
    `);

    await this.db.execAsync(`
      CREATE TABLE IF NOT EXISTS friends (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        username TEXT,
        avatar TEXT,
        status TEXT,
        created_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_friends_user_id ON friends(user_id);
    `);
    await this.db.execAsync(`
      CREATE TABLE IF NOT EXISTS blocked_users (
        user_id TEXT PRIMARY KEY NOT NULL,
        username TEXT NOT NULL DEFAULT '',
        avatar TEXT,
        created_at INTEGER NOT NULL
      );
    `);
  }

  async saveBlockedUser(user: LocalBlockedUser): Promise<void> {
    if (!this.db) {
      this.webBlockedUsers = [...this.webBlockedUsers.filter(u => u.user_id !== user.user_id), user];
      return;
    }
    await this.db.runAsync('INSERT OR REPLACE INTO blocked_users (user_id, username, avatar, created_at) VALUES (?, ?, ?, ?)', [user.user_id, user.username, user.avatar, user.created_at]);
  }

  async removeBlockedUser(userId: string): Promise<void> {
    if (!this.db) { this.webBlockedUsers = this.webBlockedUsers.filter(u => u.user_id !== userId); return; }
    await this.db.runAsync('DELETE FROM blocked_users WHERE user_id = ?', [userId]);
  }

  async getBlockedUsers(): Promise<LocalBlockedUser[]> {
    if (!this.db) return [...this.webBlockedUsers];
    return await this.db.getAllAsync('SELECT * FROM blocked_users ORDER BY created_at DESC') as LocalBlockedUser[];
  }

  // ═══════════════════════════════════════════════════════════
  // THREAD MESSAGES (existing)
  // ═══════════════════════════════════════════════════════════
  async getThreadMessages(taskId: number): Promise<ThreadMessage[]> {
    if (!this.db) return [];
    const result = await this.db.getAllAsync(
      'SELECT * FROM thread_messages WHERE task_id = ? ORDER BY timestamp ASC',
      [taskId]
    ) as any[];
    return result.map((row: any) => ({
      id: row.id,
      taskId: row.task_id,
      text: row.text,
      sender: row.sender as 'user' | 'ai' | 'system',
      timestamp: new Date(row.timestamp),
      metadata: row.metadata ? JSON.parse(row.metadata) : undefined,
    }));
  }

  async addThreadMessage(message: ThreadMessage): Promise<void> {
    if (!this.db) return;
    await this.db.runAsync(
      `INSERT INTO thread_messages (id, task_id, text, sender, timestamp, metadata)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [message.id, message.taskId, message.text, message.sender,
       message.timestamp.getTime(), message.metadata ? JSON.stringify(message.metadata) : null]
    );
  }

  async deleteThreadMessages(taskId: number): Promise<void> {
    if (!this.db) return;
    await this.db.runAsync('DELETE FROM thread_messages WHERE task_id = ?', [taskId]);
  }

  // ═══════════════════════════════════════════════════════════
  // DIRECT MESSAGES
  // ═══════════════════════════════════════════════════════════
  async saveDirectMessage(msg: LocalDirectMessage): Promise<void> {
    if (!this.db) {
      // In-memory storage for web
      const duplicate = this.webMessages.findIndex(existing =>
        existing.id === msg.id ||
        (!!msg.local_id && existing.local_id === msg.local_id) ||
        (existing.from_user_id === msg.from_user_id &&
          existing.to_user_id === msg.to_user_id &&
          existing.content === msg.content &&
          Math.abs(existing.created_at - msg.created_at) < 5000)
      );
      if (duplicate >= 0) this.webMessages[duplicate] = { ...this.webMessages[duplicate], ...msg };
      else this.webMessages.push(msg);
      console.log('[SQLite] Saved message to in-memory:', msg.id || msg.local_id);
      return;
    }
    try {
      await this.db.runAsync(
        `INSERT OR REPLACE INTO direct_messages
         (id, local_id, from_user_id, to_user_id, content, status, reply_to_id, reply_to_text,
media_url, media_type, media_name, media_size, forwarded, forward_count, created_at, synced)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [msg.id, msg.local_id, msg.from_user_id, msg.to_user_id, msg.content,
         msg.status, msg.reply_to_id, msg.reply_to_text,
         msg.media_url ?? null, msg.media_type ?? null, msg.media_name ?? null, msg.media_size ?? null,
         msg.forwarded ?? 0, msg.forward_count ?? 0,
         msg.created_at, msg.synced]
      );
    } catch (error) {
      this.db = null;
      this.webMessages.push(msg);
      console.warn('[SQLite] Message write failed; using in-memory fallback:', error);
    }
  }

  async getDirectMessages(userId: string, friendId: string, limit = 50, before?: number): Promise<LocalDirectMessage[]> {
    if (!this.db) {
      // In-memory storage for web
      const filtered = this.webMessages.filter(m =>
        (m.from_user_id === userId && m.to_user_id === friendId) ||
        (m.from_user_id === friendId && m.to_user_id === userId)
      );
      // Sort by created_at ASCENDING (oldest first) to match SQLite behavior
      const sorted = filtered.sort((a, b) => a.created_at - b.created_at);
      return sorted.slice(0, limit);
    }
    const query = before
      ? `SELECT * FROM direct_messages
         WHERE ((from_user_id = ? AND to_user_id = ?) OR (from_user_id = ? AND to_user_id = ?))
         AND created_at < ?
         ORDER BY created_at DESC LIMIT ?`
      : `SELECT * FROM direct_messages
         WHERE ((from_user_id = ? AND to_user_id = ?) OR (from_user_id = ? AND to_user_id = ?))
         ORDER BY created_at DESC LIMIT ?`;
    const params = before
      ? [userId, friendId, friendId, userId, before, limit]
      : [userId, friendId, friendId, userId, limit];
    let rows: any[];
    try {
      rows = await this.db.getAllAsync(query, params) as any[];
    } catch (error) {
      this.db = null;
      console.warn('[SQLite] Message read failed; using in-memory fallback:', error);
      return this.webMessages
        .filter(m => (m.from_user_id === userId && m.to_user_id === friendId) ||
          (m.from_user_id === friendId && m.to_user_id === userId))
        .sort((a, b) => a.created_at - b.created_at)
        .slice(0, limit);
    }
    // Reverse to get ASCENDING order (oldest first, newest last)
    return rows.reverse();
  }

  async getDirectMessagePeer(messageId: string, userId: string): Promise<string | null> {
    if (!this.db) {
      const message = this.webMessages.find(
        item => (item.id === messageId || item.local_id === messageId) &&
          (item.from_user_id === userId || item.to_user_id === userId)
      );
      if (!message) return null;
      return message.from_user_id === userId ? message.to_user_id : message.from_user_id;
    }

    const row = await this.db.getFirstAsync(
      `SELECT from_user_id, to_user_id FROM direct_messages
       WHERE id = ? OR local_id = ? LIMIT 1`,
      [messageId, messageId]
    ) as { from_user_id: string; to_user_id: string } | null;
    if (!row) return null;
    return row.from_user_id === userId ? row.to_user_id : row.from_user_id;
  }

  async getUnsyncedMessages(): Promise<LocalDirectMessage[]> {
    if (!this.db) return [];
    return this.db.getAllAsync(
      `SELECT * FROM direct_messages WHERE synced = 0 AND status = 'sending' ORDER BY created_at ASC`
    ) as Promise<LocalDirectMessage[]>;
  }

  async updateMessageStatus(id: string, status: string, synced?: number): Promise<void> {
    if (!this.db) return;
    if (synced !== undefined) {
      await this.db.runAsync(
        'UPDATE direct_messages SET status = ?, synced = ? WHERE id = ? OR local_id = ?',
        [status, synced, id, id]
      );
    } else {
      await this.db.runAsync(
        'UPDATE direct_messages SET status = ? WHERE id = ? OR local_id = ?',
        [status, id, id]
      );
    }
  }

  async updateMessageId(
    localId: string,
    serverId: string,
    serverMessage?: {
      content?: string;
      mediaUrl?: string | null;
      mediaType?: 'image' | 'file' | null;
      mediaName?: string | null;
      mediaSize?: number | null;
      forwarded?: boolean;
      forwardCount?: number;
    },
  ): Promise<void> {
    if (!this.db) {
      const local = this.webMessages.find(m => m.local_id === localId || m.id === localId);
      if (!local) return;
      const existing = this.webMessages.find(m => m.id === serverId && m !== local);
      if (existing) this.webMessages = this.webMessages.filter(m => m !== local);
      else Object.assign(local, {
        id: serverId,
        synced: 1,
        status: 'sent',
        ...(serverMessage && {
          content: serverMessage.content ?? local.content,
          media_url: serverMessage.mediaUrl ?? local.media_url ?? null,
          media_type: serverMessage.mediaType ?? local.media_type ?? null,
          media_name: serverMessage.mediaName ?? local.media_name ?? null,
          media_size: serverMessage.mediaSize ?? local.media_size ?? null,
          forwarded: serverMessage.forwarded ? 1 : 0,
          forward_count: serverMessage.forwardCount ?? local.forward_count ?? 0,
        }),
      });
      return;
    }
    await this.db.runAsync('DELETE FROM direct_messages WHERE id = ? AND local_id != ?', [serverId, localId]);
    await this.db.runAsync(
      `UPDATE direct_messages
       SET id = ?, synced = 1, status = ?,
           content = COALESCE(?, content),
           media_url = COALESCE(?, media_url),
           media_type = COALESCE(?, media_type),
           media_name = COALESCE(?, media_name),
           media_size = COALESCE(?, media_size),
           forwarded = COALESCE(?, forwarded),
           forward_count = COALESCE(?, forward_count)
       WHERE local_id = ?`,
      [
        serverId, 'sent',
        serverMessage?.content ?? null,
        serverMessage?.mediaUrl ?? null,
        serverMessage?.mediaType ?? null,
        serverMessage?.mediaName ?? null,
        serverMessage?.mediaSize ?? null,
        serverMessage?.forwarded === undefined ? null : (serverMessage.forwarded ? 1 : 0),
        serverMessage?.forwardCount ?? null,
        localId,
      ]
    );
  }

  /**
   * Mark all messages FROM a friend TO the current user as 'read'.
   * This is idempotent — already-read messages are skipped.
   * Status promotion: only upgrades status, never downgrades.
   */
  async markMessagesReadFrom(friendId: string, myUserId: string): Promise<void> {
    if (!this.db) return;
    await this.db.runAsync(
      `UPDATE direct_messages SET status = 'read' WHERE from_user_id = ? AND to_user_id = ? AND status != 'read'`,
      [friendId, myUserId]
    );
  }

  /**
   * Mark all messages FROM the current user TO a friend as 'read' (when friend reads them).
   * Status promotion only — never downgrades.
   */
  async markMyMessagesReadBy(myUserId: string, friendId: string): Promise<void> {
    if (!this.db) return;
    await this.db.runAsync(
      `UPDATE direct_messages SET status = 'read' WHERE from_user_id = ? AND to_user_id = ? AND status != 'read'`,
      [myUserId, friendId]
    );
  }

  /**
   * Update message status with promotion-only semantics.
   * Status can only move forward: sending -> sent -> delivered -> read
   * Never downgrades (e.g. if local is 'read', server returning 'sent' is ignored).
   */
  async promoteMessageStatus(id: string, newStatus: string, synced?: number): Promise<void> {
    if (!this.db) return;
    const STATUS_ORDER: Record<string, number> = { sending: 0, sent: 1, delivered: 2, read: 3, failed: -1 };
    const newOrder = STATUS_ORDER[newStatus] ?? 0;
    
    // For 'failed', always allow (it's a special case)
    if (newStatus === 'failed') {
      if (synced !== undefined) {
        await this.db.runAsync(
          'UPDATE direct_messages SET status = ?, synced = ? WHERE (id = ? OR local_id = ?) AND status = \'sending\'',
          [newStatus, synced, id, id]
        );
      } else {
        await this.db.runAsync(
          'UPDATE direct_messages SET status = ? WHERE (id = ? OR local_id = ?) AND status = \'sending\'',
          [newStatus, id, id]
        );
      }
      return;
    }

    // For normal promotions: only upgrade
    const validPrevStatuses = Object.entries(STATUS_ORDER)
      .filter(([, order]) => order >= 0 && order < newOrder)
      .map(([status]) => `'${status}'`)
      .join(',');
    
    if (!validPrevStatuses) return;

    if (synced !== undefined) {
      await this.db.runAsync(
        `UPDATE direct_messages SET status = ?, synced = ? WHERE (id = ? OR local_id = ?) AND status IN (${validPrevStatuses})`,
        [newStatus, synced, id, id]
      );
    } else {
      await this.db.runAsync(
        `UPDATE direct_messages SET status = ? WHERE (id = ? OR local_id = ?) AND status IN (${validPrevStatuses})`,
        [newStatus, id, id]
      );
    }
  }

  async deleteConversationMessages(userId: string, friendId: string): Promise<void> {
    if (!this.db) {
      // In-memory storage for web
      this.webMessages = this.webMessages.filter(m => 
        !((m.from_user_id === userId && m.to_user_id === friendId) || 
          (m.from_user_id === friendId && m.to_user_id === userId))
      );
      return;
    }
    await this.db.runAsync(
      `DELETE FROM direct_messages
       WHERE (from_user_id = ? AND to_user_id = ?) OR (from_user_id = ? AND to_user_id = ?)`,
      [userId, friendId, friendId, userId]
    );
  }

  /** Remove one direct message locally, whether it still has a local ID or has synced. */
  async deleteDirectMessage(messageId: string): Promise<void> {
    if (!this.db) {
      this.webMessages = this.webMessages.filter(
        message => message.id !== messageId && message.local_id !== messageId,
      );
      this.webReactions.delete(messageId);
      return;
    }

    await this.db.runAsync(
      'DELETE FROM direct_messages WHERE id = ? OR local_id = ?',
      [messageId, messageId],
    );
    await this.db.runAsync(
      'DELETE FROM message_reactions WHERE message_id = ?',
      [messageId],
    );
  }

  // ═══════════════════════════════════════════════════════════
  // CONVERSATIONS
  // ═══════════════════════════════════════════════════════════
  async saveConversation(conv: LocalConversation): Promise<void> {
    if (!this.db) {
      // In-memory storage for web
      const existingIndex = this.webConversations.findIndex(c => c.friend_id === conv.friend_id);
      if (existingIndex >= 0) {
        this.webConversations[existingIndex] = conv;
      } else {
        this.webConversations.push(conv);
      }
      console.log('[SQLite] Saved conversation to in-memory:', conv.friend_id);
      return;
    }
    try {
      await this.db.runAsync(
        `INSERT OR REPLACE INTO conversations
         (friend_id, username, avatar, last_message, last_message_at, unread_count, is_online, updated_at, request_status, request_id, is_pinned, is_muted)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [conv.friend_id, conv.username, conv.avatar, conv.last_message,
         conv.last_message_at, conv.unread_count, conv.is_online, conv.updated_at,
         conv.request_status || 'none', conv.request_id || null, conv.is_pinned || 0, conv.is_muted || 0]
      );
    } catch (error) {
      this.db = null;
      const index = this.webConversations.findIndex(c => c.friend_id === conv.friend_id);
      if (index >= 0) this.webConversations[index] = conv;
      else this.webConversations.push(conv);
      console.warn('[SQLite] Conversation write failed; using in-memory fallback:', error);
    }
  }

  async getConversations(): Promise<LocalConversation[]> {
    if (!this.db) {
      console.log('[SQLite] Using in-memory conversations:', this.webConversations.length);
      return [...this.webConversations].sort((a, b) => (b.last_message_at || 0) - (a.last_message_at || 0));
    }
    try {
      return await this.db.getAllAsync(
        'SELECT * FROM conversations ORDER BY is_pinned DESC, last_message_at DESC'
      ) as LocalConversation[];
    } catch (error) {
      this.db = null;
      console.warn('[SQLite] Conversation read failed; using in-memory fallback:', error);
      return [...this.webConversations].sort((a, b) => (b.last_message_at || 0) - (a.last_message_at || 0));
    }
  }

  /**
   * Total unread badge count, aggregated in SQL.
   *
   * The tab bar refreshes this on every conversation:list event, and doing it by
   * loading every conversation row and reducing in JS meant deserialising the
   * whole table just to produce one integer.
   */
  async getUnreadTotal(): Promise<number> {
    if (!this.db) {
      return this.webConversations.reduce(
        (sum, c) => sum + (c.unread_count || 0) + (c.request_status === 'pending_received' ? 1 : 0),
        0,
      );
    }
    const row = await this.db.getFirstAsync(
      `SELECT COALESCE(SUM(unread_count), 0)
              + COALESCE(SUM(CASE WHEN request_status = 'pending_received' THEN 1 ELSE 0 END), 0) AS total
       FROM conversations`,
    ) as { total: number } | null;
    return row?.total ?? 0;
  }

  async getConversationByFriendId(friendId: string): Promise<LocalConversation | null> {
    if (!this.db) {
      return this.webConversations.find(c => c.friend_id === friendId) ?? null;
    }
    const row = await this.db.getFirstAsync(
      'SELECT * FROM conversations WHERE friend_id = ?',
      [friendId]
    ) as LocalConversation | null;
    return row ?? null;
  }

  async updateConversationOnline(friendId: string, isOnline: boolean): Promise<void> {
    if (!this.db) {
      // In-memory storage for web
      const conv = this.webConversations.find(c => c.friend_id === friendId);
      if (conv) {
        conv.is_online = isOnline ? 1 : 0;
      }
      return;
    }
    await this.db.runAsync(
      'UPDATE conversations SET is_online = ? WHERE friend_id = ?',
      [isOnline ? 1 : 0, friendId]
    );
  }

  async setConversationsOffline(): Promise<void> {
    if (!this.db) {
      this.webConversations.forEach(conversation => {
        conversation.is_online = 0;
      });
      return;
    }
    await this.db.runAsync('UPDATE conversations SET is_online = 0');
  }

  async clearConversationUnread(friendId: string): Promise<void> {
    if (!this.db) {
      // In-memory storage for web
      const conv = this.webConversations.find(c => c.friend_id === friendId);
      if (conv) {
        conv.unread_count = 0;
      }
      return;
    }
    await this.db.runAsync(
      'UPDATE conversations SET unread_count = 0 WHERE friend_id = ?',
      [friendId]
    );
  }

  async deleteConversation(friendId: string): Promise<void> {
    if (!this.db) {
      // In-memory storage for web
      this.webConversations = this.webConversations.filter(c => c.friend_id !== friendId);
      return;
    }
    await this.db.runAsync('DELETE FROM conversations WHERE friend_id = ?', [friendId]);
  }

  async updateConversationRequestStatus(friendId: string, status: string, requestId?: string | null): Promise<void> {
    if (!this.db) {
      // In-memory storage for web
      const conv = this.webConversations.find(c => c.friend_id === friendId);
      if (conv) {
        conv.request_status = status;
        conv.request_id = requestId || null;
      }
      return;
    }
    await this.db.runAsync(
      'UPDATE conversations SET request_status = ?, request_id = ? WHERE friend_id = ?',
      [status, requestId || null, friendId]
    );
  }

  async updateConversationPreferences(friendId: string, preferences: { isPinned?: boolean; isMuted?: boolean }): Promise<void> {
    const conversation = await this.getConversationByFriendId(friendId);
    if (!conversation) return;

    const updated = {
      ...conversation,
      is_pinned: preferences.isPinned === undefined ? conversation.is_pinned : preferences.isPinned ? 1 : 0,
      is_muted: preferences.isMuted === undefined ? conversation.is_muted : preferences.isMuted ? 1 : 0,
      updated_at: Date.now(),
    };

    await this.saveConversation(updated);
  }

  async getTotalUnreadCount(): Promise<number> {
    if (!this.db) {
      // In-memory storage for web
      return this.webConversations.reduce((sum, c) => sum + (c.unread_count || 0), 0);
    }
    const r = await this.db.getFirstAsync(
      'SELECT COALESCE(SUM(unread_count), 0) as total FROM conversations'
    ) as { total: number } | null;
    return r?.total || 0;
  }

  // ═══════════════════════════════════════════════════════════
  // FRIENDS
  // ═══════════════════════════════════════════════════════════
  async saveFriend(f: LocalFriend): Promise<void> {
    if (!this.db) return;
    await this.db.runAsync(
      `INSERT OR REPLACE INTO friends (id, user_id, username, avatar, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [f.id, f.user_id, f.username, f.avatar, f.status, f.created_at]
    );
  }

  async getFriends(): Promise<LocalFriend[]> {
    if (!this.db) return [];
    return this.db.getAllAsync(
      `SELECT * FROM friends WHERE status = 'accepted' ORDER BY username ASC`
    ) as Promise<LocalFriend[]>;
  }

  // ═══════════════════════════════════════════════════════════
  // PERSONAL TASKS
  // ═══════════════════════════════════════════════════════════
  async savePersonalTask(task: {
    id: string;
    title: string;
    description?: string;
    taskType?: string;
    roomId?: string;
    points?: number;
    isActive?: boolean;
    isCompleted?: boolean;
    completedAt?: string;
    dueDate?: string;
    daysOfWeek?: number[];
    allDay?: boolean;
    priority?: string;
    bucket?: string;
    createdAt: string;
  }): Promise<void> {
    if (!this.db) return;
    await this.db.runAsync(
      `INSERT OR REPLACE INTO tasks
       (id, title, description, task_type, room_id, points, is_active, is_completed, completed_at, due_date, days_of_week, all_day, priority, bucket, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        task.id,
        task.title,
        task.description || '',
        task.taskType || 'daily',
        task.roomId || 'local',
        task.points ?? 10,
        task.isActive !== false ? 1 : 0,
        task.isCompleted ? 1 : 0,
        task.completedAt || null,
        task.dueDate || null,
        task.daysOfWeek?.join(',') || null,
        task.allDay ? 1 : 0,
        task.priority || 'medium',
        task.bucket || null,
        task.createdAt,
      ]
    );
  }

  async getAllPersonalTasks(): Promise<any[]> {
    if (!this.db) return [];
    return this.db.getAllAsync(
      `SELECT * FROM tasks WHERE room_id = 'local' ORDER BY created_at DESC`
    ) as Promise<any[]>;
  }

  async deleteAllPersonalTasks(): Promise<void> {
    if (!this.db) return;
    await this.db.runAsync(`DELETE FROM tasks WHERE room_id = 'local'`);
  }

  async updatePersonalTask(id: string, patch: Record<string, any>): Promise<void> {
    if (!this.db) return;
    // Build SET clause dynamically from the patch keys
    const columnMap: Record<string, string> = {
      title: 'title',
      description: 'description',
      taskType: 'task_type',
      points: 'points',
      isActive: 'is_active',
      isCompleted: 'is_completed',
      completedAt: 'completed_at',
      dueDate: 'due_date',
      daysOfWeek: 'days_of_week',
      allDay: 'all_day',
      priority: 'priority',
      bucket: 'bucket',
    };
    const sets: string[] = [];
    const values: any[] = [];
    for (const [key, value] of Object.entries(patch)) {
      const col = columnMap[key];
      if (!col) continue;
      sets.push(`${col} = ?`);
      // Convert booleans to integers for SQLite
      if (typeof value === 'boolean') {
        values.push(value ? 1 : 0);
      } else {
        values.push(value ?? null);
      }
    }
    if (sets.length === 0) return;
    values.push(id);
    await this.db.runAsync(
      `UPDATE tasks SET ${sets.join(', ')} WHERE id = ?`,
      values
    );
  }

  async deletePersonalTask(id: string): Promise<void> {
    if (!this.db) return;
    await this.db.runAsync('DELETE FROM tasks WHERE id = ?', [id]);
  }

  // ═══════════════════════════════════════════════════════════
  // MESSAGE REACTIONS
  // ═══════════════════════════════════════════════════════════
  async addReaction(messageId: string, emoji: string, userId: string): Promise<void> {
    if (!this.db) {
      const current = this.webReactions.get(messageId) || [];
      const existing = current.find(reaction => reaction.userId === userId);
      if (existing?.emoji === emoji) return;
      this.webReactions.set(messageId, [
        ...current.filter(reaction => reaction.userId !== userId),
        { emoji, userId },
      ]);
      return;
    }
    await this.db.runAsync(
      `DELETE FROM message_reactions WHERE message_id = ? AND user_id = ?`,
      [messageId, userId]
    );
    await this.db.runAsync(
      `INSERT INTO message_reactions (message_id, emoji, user_id, count) VALUES (?, ?, ?, 1)`,
      [messageId, emoji, userId]
    );
  }

  async removeReaction(messageId: string, emoji: string, userId: string): Promise<void> {
    if (!this.db) {
      this.webReactions.set(
        messageId,
        (this.webReactions.get(messageId) || []).filter(
          reaction => !(reaction.emoji === emoji && reaction.userId === userId)
        )
      );
      return;
    }
    await this.db.runAsync(
      `DELETE FROM message_reactions WHERE message_id = ? AND emoji = ? AND user_id = ?`,
      [messageId, emoji, userId]
    );
  }

  async getReactions(messageId: string, currentUserId?: string): Promise<{ emoji: string; count: number; userReacted: boolean }[]> {
    if (!this.db) {
      const grouped = new Map<string, { count: number; userReacted: boolean }>();
      for (const reaction of this.webReactions.get(messageId) || []) {
        const current = grouped.get(reaction.emoji) || { count: 0, userReacted: false };
        grouped.set(reaction.emoji, {
          count: current.count + 1,
          userReacted: current.userReacted || reaction.userId === currentUserId,
        });
      }
      return [...grouped.entries()].map(([emoji, value]) => ({ emoji, ...value }));
    }
    const uid = currentUserId || '';
    const rows = await this.db.getAllAsync(
      `SELECT emoji, COUNT(*) as count, SUM(CASE WHEN user_id = ? THEN 1 ELSE 0 END) as user_reacted
       FROM message_reactions WHERE message_id = ? GROUP BY emoji`,
      [uid, messageId]
    ) as any[];
    return rows.map(r => ({ emoji: r.emoji, count: r.count || 0, userReacted: (r.user_reacted || 0) > 0 }));
  }

  async replaceReactions(messageId: string, reactions: Array<{ emoji: string; userId: string }>): Promise<void> {
    if (!this.db) {
      this.webReactions.set(messageId, reactions);
      return;
    }
    await this.db.runAsync('DELETE FROM message_reactions WHERE message_id = ?', [messageId]);
    for (const reaction of reactions) {
      await this.addReaction(messageId, reaction.emoji, reaction.userId);
    }
  }

  // ═══════════════════════════════════════════════════════════
  // MIGRATION & UTILITY
  // ═══════════════════════════════════════════════════════════
  async migrateFromAsyncStorage(threads: { taskId: number; messages: ThreadMessage[] }[]): Promise<void> {
    if (!this.db) return;
    console.log(`🔄 Migrating ${threads.length} threads to SQLite...`);
    for (const { messages } of threads) {
      for (const message of messages) {
        await this.addThreadMessage(message);
      }
    }
    console.log('✅ Migration complete');
  }

  async clearAllData(options: { preserveTasks?: boolean } = {}): Promise<void> {
    if (!this.db) return;
    const statements = [
      'DELETE FROM thread_messages;',
      options.preserveTasks ? '' : 'DELETE FROM tasks;',
      'DELETE FROM sync_queue;',
      'DELETE FROM direct_messages;',
      'DELETE FROM conversations;',
      'DELETE FROM friends;',
      'DELETE FROM message_reactions;',
      'DELETE FROM blocked_users;',
    ].filter(Boolean);
    await this.db.execAsync(statements.join('\n'));
    console.log('🗑️ All data cleared');
  }

  async getStats(): Promise<any> {
    if (!this.db) return { messages: 0, tasks: 0, syncQueue: 0, dms: 0, conversations: 0, reactions: 0 };
    const [messages, tasks, queue, dms, convs, reactions] = await Promise.all([
      this.db.getFirstAsync('SELECT COUNT(*) as count FROM thread_messages') as Promise<{count: number} | null>,
      this.db.getFirstAsync('SELECT COUNT(*) as count FROM tasks') as Promise<{count: number} | null>,
      this.db.getFirstAsync('SELECT COUNT(*) as count FROM sync_queue') as Promise<{count: number} | null>,
      this.db.getFirstAsync('SELECT COUNT(*) as count FROM direct_messages') as Promise<{count: number} | null>,
      this.db.getFirstAsync('SELECT COUNT(*) as count FROM conversations') as Promise<{count: number} | null>,
      this.db.getFirstAsync('SELECT COUNT(*) as count FROM message_reactions') as Promise<{count: number} | null>,
    ]);
    return {
      messages: messages?.count || 0,
      tasks: tasks?.count || 0,
      syncQueue: queue?.count || 0,
      dms: dms?.count || 0,
      conversations: convs?.count || 0,
      reactions: reactions?.count || 0,
    };
  }
}

export default new SQLiteService();
