import { io, Socket } from 'socket.io-client';
import NetInfo from '@react-native-community/netinfo';
import AsyncStorage from '@react-native-async-storage/async-storage';
import realtimeEvents from './realtimeEvents';

/**
 * PHASE 3: Real-Time Sync Engine
 * 
 * WhatsApp-style real-time synchronization:
 * - WebSocket for instant updates (rooms, tasks, messages)
 * - Offline queue for changes made without internet
 * - Optimistic UI (show changes instantly, sync in background)
 * - Conflict resolution (last-write-wins with timestamps)
 * - Automatic reconnection with exponential backoff
 */

export interface SyncQueueItem {
  id: string;
  entityType: 'task' | 'room' | 'thread_message' | 'appreciation';
  entityId: string;
  action: 'create' | 'update' | 'delete';
  data: any;
  timestamp: number;
  retries: number;
}

type SyncEventHandler = (data: any) => void;

class SyncEngine {
  private socket: Socket | null = null;
  private isOnline = true;
  private syncQueue: SyncQueueItem[] = [];
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 10;
  private eventHandlers: Map<string, SyncEventHandler[]> = new Map();
  private userId: string | null = null;
  private token: string | null = null;
  private joinedRoomIds = new Set<string>();
  private subscribedUserStatusIds = new Set<string>();
  private pendingRealtimeEmits: Array<{ event: string; data: any }> = [];
  private networkUnsubscribe: (() => void) | null = null;

  /**
   * Initialize sync engine
   */
  async initialize(userId: string, token: string): Promise<void> {
    // The API client can refresh an expired access token while restoring a
    // cached session. Recreate the socket when its auth token changes so the
    // app does not require a manual relogin to resume realtime sync.
    if (this.socket && this.token && this.token !== token) {
      this.socket.disconnect();
      this.socket = null;
    }

    this.userId = userId;
    this.token = token;

    // Load offline queue from storage
    await this.loadSyncQueue();

    // Keep exactly one NetInfo subscription for the app lifetime. Reinitializing
    // after token refresh must not multiply reconnect attempts and queue flushes.
    this.setupNetworkMonitoring();

    // Connect to WebSocket
    this.connect();

    console.log('âœ… Sync Engine initialized');
  }

  /**
   * Connect to WebSocket server
   */
  private connect(): void {
    if (this.socket?.connected) return;

    // Use configured socket URL (falls back to Railway in production)
    const { SOCKET_URL } = require('../constants/config');
    const API_URL = SOCKET_URL || process.env.EXPO_PUBLIC_SOCKET_URL || process.env.EXPO_PUBLIC_API_URL || 'http://192.168.1.145:5000';
    
    this.socket = io(API_URL, {
      auth: { token: this.token },
      transports: ['websocket', 'polling'],
      upgrade: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 10000,
      timeout: 30000, // 30 seconds for Railway/Neon cold starts
    });

    // Connection events
    this.socket.on('connect', () => {
      console.log('ðŸ”Œ WebSocket connected');
      this.reconnectAttempts = 0;
      this.handleEvent('socket:connected', undefined);
      // Request fresh online list (helps after reconnects)
      try { this.socket?.emit('users:getOnline'); } catch {}
      this.joinedRoomIds.forEach((roomId) => {
        try { this.socket?.emit('room:join', roomId); } catch {}
      });
      this.subscribedUserStatusIds.forEach((userId) => {
        try { this.socket?.emit('dm:subscribe', userId); } catch {}
      });
      const pending = this.pendingRealtimeEmits.splice(0);
      pending.forEach(({ event, data }) => {
        try { this.socket?.emit(event, data); } catch {}
      });
      this.processSyncQueue(); // Sync any offline changes
    });

    this.socket.on('disconnect', (reason) => {
      console.log('ðŸ”Œ WebSocket disconnected:', reason);
      this.handleEvent('socket:disconnected', { reason });
    });

    this.socket.on('connect_error', (error) => {
      console.error('âŒ WebSocket connection error:', error.message);
      // If authentication error (JWT expired), don't blindly retry â€” let the auth flow handle it
      if (error.message === 'Authentication error') {
        console.log('Token likely expired, waiting for AuthContext to refresh and re-initialize');
        return;
      }
      // Otherwise, schedule reconnect for network drops
      this.scheduleReconnect();
    });

    // Real-time event listeners
    this.setupEventListeners();
  }

  /**
   * Schedule reconnection only when internet is available
   */
  private scheduleReconnect(): void {
    if (this.reconnectAttempts > 0) return; // Already scheduled
    
    this.reconnectAttempts = 1;
    let attempts = 0;
    const maxAttempts = 12; // Stop trying after 1 minute
    
    // Use setInterval to check connection periodically (works on web & mobile)
    const checkInterval = setInterval(async () => {
      attempts++;
      
      if (!this.socket?.connected && attempts < maxAttempts) {
        const netState = await NetInfo.fetch();
        if (netState.isConnected) {
          console.log('ðŸŒ Internet available, reconnecting...');
          clearInterval(checkInterval);
          this.reconnectAttempts = 0;
          this.connect();
        }
      } else if (attempts >= maxAttempts) {
        // Stop trying after 1 minute
        clearInterval(checkInterval);
        console.log('â° Stopped reconnect attempts');
      }
    }, 5000); // Check every 5 seconds
  }

  /**
   * Setup real-time event listeners (like WhatsApp)
   */
  private setupEventListeners(): void {
    if (!this.socket) return;

    // Room events
    this.socket.on('chat:message', (data) => this.handleEvent('chat:message', data));
    this.socket.on('chat:read', (data) => this.handleEvent('chat:read', data));
    this.socket.on('chat:deleted', (data) => this.handleEvent('chat:deleted', data));
    this.socket.on('chat:reaction', (data) => this.handleEvent('chat:reaction', data));
    this.socket.on('room:chat:reaction', (data) => this.handleEvent('room:chat:reaction', data));
    this.socket.on('room:created', (data) => this.handleEvent('room:created', data));
    this.socket.on('room:updated', (data) => this.handleEvent('room:updated', data));
    this.socket.on('room:chatLockChanged', (data) => this.handleEvent('room:chatLockChanged', data));
    this.socket.on('room:deleted', (data) => this.handleEvent('room:deleted', data));
    this.socket.on('room:expired', (data) => this.handleEvent('room:expired', data));
    this.socket.on('room:joinApproved', (data) => this.handleEvent('room:joinApproved', data));
    this.socket.on('room:joinRejected', (data) => this.handleEvent('room:joinRejected', data));
    this.socket.on('room:joinRequest', (data) => this.handleEvent('room:joinRequest', data));
    this.socket.on('member:joined', (data) => this.handleEvent('member:joined', data));
    this.socket.on('member:left', (data) => this.handleEvent('member:left', data));
    this.socket.on('member:kicked', (data) => this.handleEvent('member:kicked', data));
    this.socket.on('member:roleChanged', (data) => this.handleEvent('member:roleChanged', data));
    this.socket.on('room:roleChanged', (data) => this.handleEvent('room:roleChanged', data));
    this.socket.on('room:premiumUpdated', (data) => this.handleEvent('room:premiumUpdated', data));
    this.socket.on('room:task:created', (data) => this.handleEvent('task:created', data));
    this.socket.on('room:task:updated', (data) => this.handleEvent('task:updated', data));
    this.socket.on('room:task:deleted', (data) => this.handleEvent('task:deleted', data));
    
    // Task events
    this.socket.on('task:created', (data) => this.handleEvent('task:created', data));
    this.socket.on('task:updated', (data) => this.handleEvent('task:updated', data));
    this.socket.on('task:deleted', (data) => this.handleEvent('task:deleted', data));
    this.socket.on('task:completed', (data) => this.handleEvent('task:completed', data));
    this.socket.on('task:uncompleted', (data) => this.handleEvent('task:uncompleted', data));
    this.socket.on('task:joined', (data) => this.handleEvent('task:joined', data));
    this.socket.on('task:left', (data) => this.handleEvent('task:left', data));
    this.socket.on('task:assigned', (data) => this.handleEvent('task:assigned', data));
    this.socket.on('task:assignment_updated', (data) => this.handleEvent('task:assignment_updated', data));

    // Personal task events (same user on another device)
    this.socket.on('personal_task:created', (data) => this.handleEvent('personal_task:created', data));
    this.socket.on('personal_task:updated', (data) => this.handleEvent('personal_task:updated', data));
    this.socket.on('personal_task:deleted', (data) => this.handleEvent('personal_task:deleted', data));
    this.socket.on('intention:created', (data) => this.handleEvent('intention:created', data));
    this.socket.on('intention:updated', (data) => this.handleEvent('intention:updated', data));
    this.socket.on('intention:deleted', (data) => this.handleEvent('intention:deleted', data));
    this.socket.on('radar:created', (data) => this.handleEvent('radar:created', data));
    this.socket.on('radar:updated', (data) => this.handleEvent('radar:updated', data));
    
    // Thread events
    this.socket.on('thread:message', (data) => this.handleEvent('thread:message', data));
    this.socket.on('thread:node_created', (data) => this.handleEvent('thread:node_created', data));
    this.socket.on('thread:node_updated', (data) => this.handleEvent('thread:node_updated', data));
    this.socket.on('thread:node_deleted', (data) => this.handleEvent('thread:node_deleted', data));
    this.socket.on('node:created', (data) => this.handleEvent('node:created', data));
    this.socket.on('node:updated', (data) => this.handleEvent('node:updated', data));
    
    // Appreciation events
    this.socket.on('appreciation:received', (data) => this.handleEvent('appreciation:received', data));

    // Direct Message events
    this.socket.on('new_direct_message', (data) => this.handleEvent('new_direct_message', data));
    this.socket.on('dm:typing', (data) => this.handleEvent('dm:typing', data));
    this.socket.on('dm:reaction', (data) => this.handleEvent('dm:reaction', data));
    this.socket.on('dm:message_deleted', (data) => this.handleEvent('dm:message_deleted', data));
    this.socket.on('dm:read', (data) => this.handleEvent('dm:read', data));
    this.socket.on('dm:delivered', (data) => this.handleEvent('dm:delivered', data));
    this.socket.on('notification:counts', (data) => this.handleEvent('notification:counts', data));
    this.socket.on('notification:new', (data) => this.handleEvent('notification:new', data));
    this.socket.on('notification:read', (data) => this.handleEvent('notification:read', data));
    this.socket.on('notification:readAll', (data) => this.handleEvent('notification:readAll', data));
    this.socket.on('notification:deleted', (data) => this.handleEvent('notification:deleted', data));
    this.socket.on('notification:clearedRead', (data) => this.handleEvent('notification:clearedRead', data));
    this.socket.on('streak:updated', (data) => this.handleEvent('streak:updated', data));
    this.socket.on('trophy:unlocked', (data) => this.handleEvent('trophy:unlocked', data));
    this.socket.on('user:status', (data) => this.handleEvent('user:status', data));
    this.socket.on('users:online', (data) => this.handleEvent('users:online', data));
    this.socket.on('user:blocked', (data) => this.handleEvent('user:blocked', data));
    this.socket.on('user:unblocked', (data) => this.handleEvent('user:unblocked', data));

    // Friend events
    this.socket.on('friend:request', (data) => this.handleEvent('friend:request', data));
    this.socket.on('friend:request_sent', (data) => this.handleEvent('friend:request_sent', data));
    this.socket.on('friend:accepted', (data) => this.handleEvent('friend:accepted', data));
    this.socket.on('friend:removed', (data) => this.handleEvent('friend:removed', data));
  }

  /**
   * Handle incoming real-time events
   */
  private handleEvent(eventType: string, data: any): void {
    console.log('[SyncEngine] Real-time event received:', eventType, data);
    realtimeEvents.emit(eventType, data);
    realtimeEvents.emit('realtime:any', { type: eventType, data });
    if (eventType.startsWith('room:') || eventType.startsWith('member:')) {
      realtimeEvents.emit('rooms:changed', { type: eventType, data });
    }
    if (eventType.startsWith('task:') || eventType.startsWith('personal_task:')) {
      realtimeEvents.emit('tasks:changed', { type: eventType, data });
    }
    
    // Call all registered handlers for this event
    const handlers = this.eventHandlers.get(eventType) || [];
    handlers.forEach(handler => handler(data));
  }

  /**
   * Subscribe to real-time events
   * Usage: syncEngine.on('room:task:created', (task) => { ... })
   */
  on(eventType: string, handler: SyncEventHandler): () => void {
    const handlers = this.eventHandlers.get(eventType) || [];
    handlers.push(handler);
    this.eventHandlers.set(eventType, handlers);

    // Return unsubscribe function
    return () => {
      const currentHandlers = this.eventHandlers.get(eventType) || [];
      const filtered = currentHandlers.filter(h => h !== handler);
      this.eventHandlers.set(eventType, filtered);
    };
  }

  /**
   * Queue a change for syncing (optimistic update)
   */
  async queueChange(item: Omit<SyncQueueItem, 'id' | 'timestamp' | 'retries'>): Promise<void> {
    const queueItem: SyncQueueItem = {
      ...item,
      id: `sync_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      timestamp: Date.now(),
      retries: 0,
    };

    this.syncQueue.push(queueItem);
    await this.saveSyncQueue();

    // Try to sync immediately if online
    if (this.isOnline && this.socket?.connected) {
      await this.processSyncQueue();
    }
  }

  /**
   * Process sync queue (send offline changes to server)
   */
  private async processSyncQueue(): Promise<void> {
    if (this.syncQueue.length === 0) return;
    if (!this.socket?.connected) return;

    console.log(`ðŸ”„ Processing ${this.syncQueue.length} queued changes...`);

    const itemsToSync = [...this.syncQueue];
    const successIds: string[] = [];

    for (const item of itemsToSync) {
      try {
        // Emit to server via WebSocket
        await this.syncItem(item);
        successIds.push(item.id);
      } catch (error) {
        console.error('Failed to sync item:', item.id, error);
        item.retries++;
        
        // Remove after 5 failed attempts
        if (item.retries >= 5) {
          console.warn('âš ï¸ Removing item after 5 failed attempts:', item.id);
          successIds.push(item.id);
        }
      }
    }

    // Remove successfully synced items
    this.syncQueue = this.syncQueue.filter(item => !successIds.includes(item.id));
    await this.saveSyncQueue();

    console.log(`âœ… Synced ${successIds.length} items, ${this.syncQueue.length} remaining`);
  }

  /**
   * Sync a single item to server
   */
  private async syncItem(item: SyncQueueItem): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!this.socket) {
        reject(new Error('Socket not connected'));
        return;
      }

      const event = `${item.entityType}:${item.action}`;
      
      this.socket.emit(event, item.data, (response: any) => {
        if (response?.success) {
          resolve();
        } else {
          reject(new Error(response?.error || 'Sync failed'));
        }
      });

      // Timeout after 10 seconds
      setTimeout(() => reject(new Error('Sync timeout')), 10000);
    });
  }

  /**
   * Network monitoring (detect online/offline)
   */
  private setupNetworkMonitoring(): void {
    if (this.networkUnsubscribe) return;
    this.networkUnsubscribe = NetInfo.addEventListener(state => {
      const wasOnline = this.isOnline;
      this.isOnline = state.isConnected ?? false;

      if (!wasOnline && this.isOnline) {
        console.log('ðŸ“¡ Back online - syncing...');
        this.connect();
        this.processSyncQueue();
      } else if (wasOnline && !this.isOnline) {
        console.log('ðŸ“¡ Offline - queueing changes');
      }
    });
  }

  /**
   * Save sync queue to persistent storage
   */
  private async saveSyncQueue(): Promise<void> {
    try {
      await AsyncStorage.setItem('sync_queue', JSON.stringify(this.syncQueue));
    } catch (error) {
      console.error('Failed to save sync queue:', error);
    }
  }

  /**
   * Load sync queue from persistent storage
   */
  private async loadSyncQueue(): Promise<void> {
    try {
      const stored = await AsyncStorage.getItem('sync_queue');
      if (stored) {
        this.syncQueue = JSON.parse(stored);
        console.log(`ðŸ“¥ Loaded ${this.syncQueue.length} queued changes`);
      }
    } catch (error) {
      console.error('Failed to load sync queue:', error);
    }
  }

  /**
   * Disconnect (cleanup)
   */
  disconnect(clearQueue = false): void {
    this.socket?.disconnect();
    this.socket = null;
    this.networkUnsubscribe?.();
    this.networkUnsubscribe = null;
    this.joinedRoomIds.clear();
    this.subscribedUserStatusIds.clear();
    this.pendingRealtimeEmits = [];
    this.eventHandlers.clear();
    if (clearQueue) {
      this.syncQueue = [];
      void this.saveSyncQueue();
    }
    console.log('âœ… Sync Engine disconnected');
  }

  /**
   * Emit a socket event directly (used by messageService for typing, delivery confirmation, etc.)
   */
  emit(event: string, data: any): void {
    if (this.socket?.connected) {
      this.socket.emit(event, data);
    } else if (event === 'dm:reaction' || event === 'chat:reaction') {
      const duplicate = this.pendingRealtimeEmits.some(
        pending => pending.event === event
          && pending.data?.messageId === data?.messageId
          && pending.data?.userId === data?.userId
          && pending.data?.emoji === data?.emoji
      );
      if (!duplicate) {
        this.pendingRealtimeEmits.push({ event, data });
      }
    }
  }

  joinRoom(roomId: string): void {
    if (!roomId) return;
    this.joinedRoomIds.add(roomId);
    if (this.socket?.connected) {
      try { this.socket.emit('room:join', roomId); } catch {}
    }
  }

  joinRooms(roomIds: string[]): void {
    roomIds.filter(Boolean).forEach((roomId) => this.joinRoom(roomId));
  }

  leaveRoom(roomId: string): void {
    if (!roomId) return;
    this.joinedRoomIds.delete(roomId);
    if (this.socket?.connected) {
      try { this.socket.emit('room:leave', roomId); } catch {}
    }
  }

  /**
   * Ask server for a fresh snapshot of online users.
   * Used by the Messages screen so presence is always up to date on focus.
   */
  refreshOnlineUsers(): void {
    console.log('[SyncEngine] refreshOnlineUsers called');
    if (this.socket?.connected) {
      console.log('[SyncEngine] Socket connected, emitting users:getOnline');
      try {
        this.socket.emit('users:getOnline');
      } catch (e) {
        console.warn('[SyncEngine] Error emitting users:getOnline:', e);
      }
    } else {
      console.log('[SyncEngine] Socket NOT connected, cannot refresh online users');
    }
  }

  /**
   * Subscribe to a user's online status (when opening DM chat)
   */
  subscribeToUserStatus(userId: string): void {
    if (!userId) return;
    this.subscribedUserStatusIds.add(userId);
    if (this.socket?.connected) {
      this.socket.emit('dm:subscribe', userId);
    }
  }

  /**
   * Unsubscribe from a user's online status (when closing DM chat)
   */
  unsubscribeFromUserStatus(userId: string): void {
    if (!userId) return;
    this.subscribedUserStatusIds.delete(userId);
    if (this.socket?.connected) {
      this.socket.emit('dm:unsubscribe', userId);
    }
  }

  /**
   * Get the underlying socket for direct event binding (DM events)
   */
  getSocket(): Socket | null {
    return this.socket;
  }

  /**
   * Check if currently connected
   */
  get connected(): boolean {
    return this.socket?.connected ?? false;
  }

  /**
   * Get sync status (for debugging)
   */
  getStatus() {
    return {
      connected: this.socket?.connected || false,
      online: this.isOnline,
      queueLength: this.syncQueue.length,
      reconnectAttempts: this.reconnectAttempts,
    };
  }
}

export default new SyncEngine();
