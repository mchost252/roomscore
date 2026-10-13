import realtimeEvents from './realtimeEvents';
import AsyncStorage from '@react-native-async-storage/async-storage';

type Listener = (roomIds: Set<string>) => void;
type ThreadListener = (taskIds: Set<string>) => void;
type NavigationListener = (hasActivity: boolean) => void;

const unreadRoomIds = new Set<string>();
const listeners = new Set<Listener>();
const threadListeners = new Set<ThreadListener>();
const unreadTaskIds = new Set<string>();
const unreadChatRoomIds = new Set<string>();
type ChatListener = (roomIds: Set<string>) => void;
const chatListeners = new Set<ChatListener>();
const navigationListeners = new Set<NavigationListener>();
const taskRoomIds = new Map<string, string>();
let navigationUnread = false;
let initialized = false;
let userScope: string | null = null;
let activeUnsubscribers: Array<() => void> = [];

const STORAGE_PREFIX = '@roomscore/room-activity/';

type PersistedActivity = {
  rooms: string[];
  chatRooms: string[];
  tasks: string[];
  taskRooms: Array<[string, string]>;
  navigationUnread: boolean;
};

function roomIdFromPayload(payload: any): string | null {
  const message = payload?.message;
  const roomId = payload?.roomId
    || payload?.room?.id
    || payload?.room?._id
    || payload?.task?.roomId
    || payload?.thread?.roomId
    || message?.roomId
    || message?.room?.id
    || message?.room?._id;
  return roomId ? String(roomId) : null;
}

function taskIdFromPayload(payload: any): string | null {
  const taskId = payload?.taskId
    || payload?.task?.id
    || payload?.task?._id
    || payload?.threadId
    || payload?.thread?.taskId
    || payload?.message?.taskId;
  return taskId ? String(taskId) : null;
}

function actorIdFromPayload(payload: any): string | null {
  const raw = payload?.userId
    || payload?.senderId
    || payload?.message?.userId
    || payload?.node?.userId;
  const id = raw && typeof raw === 'object' ? raw._id || raw.id : raw;
  return id ? String(id) : null;
}

function notify() {
  const snapshot = new Set(unreadRoomIds);
  listeners.forEach(listener => listener(snapshot));
  threadListeners.forEach(listener => listener(new Set(unreadTaskIds)));
  chatListeners.forEach(listener => listener(new Set(unreadChatRoomIds)));
  navigationListeners.forEach(listener => listener(navigationUnread));
}

function storageKey() {
  return userScope ? `${STORAGE_PREFIX}${userScope}` : null;
}

async function persist() {
  const key = storageKey();
  if (!key) return;

  const state: PersistedActivity = {
    rooms: [...unreadRoomIds],
    chatRooms: [...unreadChatRoomIds],
    tasks: [...unreadTaskIds],
    taskRooms: [...taskRoomIds.entries()],
    navigationUnread,
  };
  await AsyncStorage.setItem(key, JSON.stringify(state));
}

async function hydrate(scope: string) {
  const key = `${STORAGE_PREFIX}${scope}`;
  const raw = await AsyncStorage.getItem(key);
  if (!raw) return;
  if (userScope !== scope) return;

  const state = JSON.parse(raw) as Partial<PersistedActivity>;
  (state.rooms || []).forEach(id => unreadRoomIds.add(String(id)));
  (state.chatRooms || []).forEach(id => unreadChatRoomIds.add(String(id)));
  (state.tasks || []).forEach(id => unreadTaskIds.add(String(id)));
  (state.taskRooms || []).forEach(([taskId, roomId]) => {
    taskRoomIds.set(String(taskId), String(roomId));
  });
  navigationUnread = state.navigationUnread === true;
  notify();
}

export const roomActivityService = {
  initialize(userId?: string) {
    if (!userId) return () => {};
    const scope = String(userId);
    if (initialized && userScope === scope) return () => {};
    if (initialized && userScope !== scope) this.reset();

    userScope = scope;
    initialized = true;
    hydrate(scope).catch(error => {
      console.warn('[RoomActivity] Failed to restore activity state:', error);
    });
    const events = [
      'task:completed',
      'task:uncompleted',
      'task:updated',
      'chat:message',
      'thread:message',
      'thread:node_created',
      'thread:node_updated',
    ];
    const handlers = events.map(eventName => realtimeEvents.on(eventName, payload => {
      if (actorIdFromPayload(payload) === userScope) return;
      if (eventName.startsWith('thread:') && payload?.node?.type === 'SYSTEM_ALERT') return;
      const roomId = roomIdFromPayload(payload);
      if (!roomId) return;
      unreadRoomIds.add(roomId);
      if (eventName === 'chat:message') unreadChatRoomIds.add(roomId);
      const taskId = taskIdFromPayload(payload);
      if (taskId) {
        unreadTaskIds.add(taskId);
        taskRoomIds.set(taskId, roomId);
      }
      navigationUnread = true;
      notify();
      persist().catch(error => {
        console.warn('[RoomActivity] Failed to persist activity state:', error);
      });
    }));
    handlers.push(realtimeEvents.on('chat:read', payload => {
      if (String(payload?.userId || '') !== userScope) return;
      const roomId = roomIdFromPayload(payload);
      if (roomId) this.clearChat(roomId);
    }));
    activeUnsubscribers = handlers;
    return () => handlers.forEach(unsubscribe => unsubscribe());
  },
  subscribe(listener: Listener) {
    listeners.add(listener);
    listener(new Set(unreadRoomIds));
    return () => {
      listeners.delete(listener);
    };
  },
  subscribeNavigation(listener: NavigationListener) {
    navigationListeners.add(listener);
    listener(navigationUnread);
    return () => {
      navigationListeners.delete(listener);
    };
  },
  subscribeThreads(listener: ThreadListener) {
    threadListeners.add(listener);
    listener(new Set(unreadTaskIds));
    return () => {
      threadListeners.delete(listener);
    };
  },
  subscribeChat(listener: ChatListener) {
    chatListeners.add(listener);
    listener(new Set(unreadChatRoomIds));
    return () => {
      chatListeners.delete(listener);
    };
  },
  clear(roomId: string) {
    const normalized = String(roomId);
    const changed = unreadRoomIds.delete(normalized);
    if (changed) {
      notify();
      persist().catch(error => {
        console.warn('[RoomActivity] Failed to persist cleared activity state:', error);
      });
    }
  },
  clearChat(roomId: string) {
    const changed = unreadChatRoomIds.delete(String(roomId));
    if (changed) {
      notify();
      persist().catch(error => {
        console.warn('[RoomActivity] Failed to persist cleared chat activity state:', error);
      });
    }
  },
  clearTask(taskId: string) {
    const normalized = String(taskId);
    taskRoomIds.delete(normalized);
    if (unreadTaskIds.delete(normalized)) {
      notify();
      persist().catch(error => {
        console.warn('[RoomActivity] Failed to persist cleared task activity:', error);
      });
    }
  },
  clearAll() {
    if (unreadRoomIds.size === 0 && unreadChatRoomIds.size === 0 && unreadTaskIds.size === 0 && !navigationUnread) return;
    unreadRoomIds.clear();
    unreadChatRoomIds.clear();
    unreadTaskIds.clear();
    taskRoomIds.clear();
    navigationUnread = false;
    notify();
    persist().catch(error => {
      console.warn('[RoomActivity] Failed to persist cleared activity state:', error);
    });
  },
  acknowledgeNavigation() {
    if (!navigationUnread) return;
    navigationUnread = false;
    navigationListeners.forEach(listener => listener(false));
    persist().catch(error => {
      console.warn('[RoomActivity] Failed to persist navigation state:', error);
    });
  },
  reset() {
    activeUnsubscribers.forEach(unsubscribe => unsubscribe());
    activeUnsubscribers = [];
    unreadRoomIds.clear();
    unreadChatRoomIds.clear();
    unreadTaskIds.clear();
    taskRoomIds.clear();
    navigationUnread = false;
    initialized = false;
    userScope = null;
    notify();
  },
};

export default roomActivityService;
